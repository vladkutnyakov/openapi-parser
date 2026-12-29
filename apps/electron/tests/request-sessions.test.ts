import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserProfile } from '@vladkutnyakov/qapi-plugin-sdk/host';

const state = vi.hoisted(() => ({
  userData: '',
  available: true,
  backend: 'gnome_libsecret',
  partitions: new Map<string, any>(),
  partitionCalls: [] as Array<{ partition: string; options: any }>,
  windows: [] as any[],
  sessions: [] as any[],
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');

  const domainMatches = (cookieDomain: string | undefined, host: string): boolean => {
    if (!cookieDomain) return false;
    const domain = cookieDomain.replace(/^\./, '').toLowerCase();
    const target = host.toLowerCase();
    return target === domain || target.endsWith(`.${domain}`);
  };
  const pathMatches = (cookiePath: string, pathname: string): boolean => {
    if (cookiePath === '/' || !cookiePath) return true;
    return pathname === cookiePath || pathname.startsWith(`${cookiePath}/`);
  };
  const key = (cookie: any) => `${cookie.name}|${cookie.domain}|${cookie.path}`;

  class FakeCookies extends EventEmitter {
    items = new Map<string, any>();

    async get(filter: any = {}) {
      let list = [...this.items.values()];
      if (filter.url) {
        const url = new URL(filter.url);
        list = list.filter(
          (cookie) => domainMatches(cookie.domain, url.hostname) && pathMatches(cookie.path, url.pathname),
        );
      }
      if (filter.name !== undefined) list = list.filter((cookie) => cookie.name === filter.name);
      if (filter.domain !== undefined) {
        list = list.filter((cookie) => domainMatches(cookie.domain, filter.domain));
      }
      return list.map((cookie) => ({ ...cookie }));
    }

    async set(details: any) {
      const url = new URL(details.url);
      const domain = details.domain ?? url.hostname;
      const cookie = {
        name: details.name ?? '',
        value: details.value ?? '',
        domain,
        hostOnly: !details.domain,
        path: details.path ?? '/',
        secure: details.secure === true,
        httpOnly: details.httpOnly === true,
        sameSite: details.sameSite ?? 'lax',
        session: details.expirationDate === undefined,
        ...(details.expirationDate !== undefined ? { expirationDate: details.expirationDate } : {}),
      };
      this.items.set(key(cookie), cookie);
      this.emit('changed', {}, { ...cookie }, 'explicit', false);
    }

    async remove(url: string, name: string) {
      const parsed = new URL(url);
      for (const [id, cookie] of [...this.items.entries()]) {
        if (
          cookie.name === name &&
          domainMatches(cookie.domain, parsed.hostname) &&
          pathMatches(cookie.path, parsed.pathname)
        ) {
          this.items.delete(id);
          this.emit('changed', {}, { ...cookie }, 'explicit', true);
        }
      }
    }

    clear() {
      this.items.clear();
    }
  }

  class FakeSession extends EventEmitter {
    cookies = new FakeCookies();
    fetchCalls: Array<{ input: any; init: any }> = [];
    cleared = false;
    closedConnections = false;

    constructor(
      readonly partition: string,
      readonly options: any,
    ) {
      super();
    }

    setPermissionCheckHandler() {}
    setPermissionRequestHandler() {}

    async fetch(input: any, init: any) {
      this.fetchCalls.push({ input, init });
      return new Response('ok', { status: 200 });
    }

    async closeAllConnections() {
      this.closedConnections = true;
    }

    async clearStorageData() {
      this.cleared = true;
      this.cookies.clear();
    }
  }

  class FakeWebContents extends EventEmitter {
    currentUrl = '';
    openHandler: ((details: any) => any) | null = null;

    setWindowOpenHandler(handler: (details: any) => any) {
      this.openHandler = handler;
    }

    getURL() {
      return this.currentUrl;
    }
  }

  class FakeBrowserWindow extends EventEmitter {
    webContents = new FakeWebContents();
    destroyed = false;
    focused = false;
    closeCalls = 0;
    destroyCalls = 0;

    constructor(readonly options: any) {
      super();
      state.windows.push(this);
    }

    static fromWebContents() {
      return null;
    }

    focus() {
      this.focused = true;
    }

    isDestroyed() {
      return this.destroyed;
    }

    async loadURL(url: string) {
      if (url.includes('fail-load')) throw new Error('load failed');
      this.webContents.currentUrl = url;
      this.webContents.emit('did-navigate', {}, url);
    }

    close() {
      this.closeCalls++;
      this.destroy();
    }

    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.destroyCalls++;
      this.emit('closed');
    }
  }

  const encode = (data: string) => Buffer.from(`ENC!${[...data].reverse().join('')}`, 'utf8');

  return {
    app: { getPath: () => state.userData },
    safeStorage: {
      isEncryptionAvailable: () => state.available,
      getSelectedStorageBackend: () => state.backend,
      encryptString: (data: string) => encode(data),
      decryptString: (data: Buffer) => {
        const value = data.toString('utf8');
        if (!value.startsWith('ENC!')) throw new Error('corrupt snapshot');
        return [...value.slice(4)].reverse().join('');
      },
    },
    session: {
      fromPartition: (partition: string, options: any) => {
        state.partitionCalls.push({ partition, options });
        let existing = state.partitions.get(partition);
        if (!existing) {
          existing = new FakeSession(partition, options);
          state.partitions.set(partition, existing);
          state.sessions.push(existing);
        }
        return existing;
      },
    },
    BrowserWindow: FakeBrowserWindow,
  };
});

type RequestSessionsModule = typeof import('../src/request-sessions');
let mod: RequestSessionsModule;

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let seq = 0;

function makeProfile(overrides: Partial<BrowserProfile> = {}): BrowserProfile {
  return {
    id: uuid(++seq),
    origin: 'https://api.example.com',
    remember: false,
    loginUrl: 'https://api.example.com/login',
    ...overrides,
  };
}

function sessionFor(profile: BrowserProfile) {
  return state.sessions.findLast((s: { partition: string }) => s.partition.startsWith(`request-profile-${profile.id}-`));
}

async function seedCookie(
  profile: BrowserProfile,
  details: { name: string; value: string; domain?: string; path?: string; httpOnly?: boolean },
) {
  const session = sessionFor(profile);
  await session.cookies.set({
    url: `${profile.origin}${details.path ?? '/'}`,
    domain: details.domain,
    ...details,
  });
}

async function startLogin(profile: BrowserProfile) {
  const promise = mod.loginProfile(profile, {} as any);
  await vi.waitFor(() => expect(state.windows.length).toBeGreaterThan(0));
  const win = state.windows[state.windows.length - 1];
  return { promise, win };
}

function navigate(win: any, url: string) {
  win.webContents.currentUrl = url;
  win.webContents.emit('did-navigate', {}, url);
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function decodeSnapshot(raw: string): any[] {
  const value = Buffer.from(raw, 'base64').toString('utf8');
  if (!value.startsWith('ENC!')) throw new Error('snapshot is not encrypted');
  return JSON.parse([...value.slice(4)].reverse().join(''));
}

function encodeSnapshot(value: unknown): string {
  return Buffer.from(`ENC!${[...JSON.stringify(value)].reverse().join('')}`, 'utf8').toString('base64');
}

async function snapshotFile(profile: BrowserProfile): Promise<string> {
  return join(state.userData, `request-session-${profile.id}.bin`);
}

describe('request sessions', () => {
  beforeEach(async () => {
    state.userData = await mkdtemp(join(tmpdir(), 'qapi-request-sessions-'));
    state.available = true;
    state.backend = 'gnome_libsecret';
    state.partitions.clear();
    state.partitionCalls.length = 0;
    state.windows.length = 0;
    state.sessions.length = 0;
    vi.resetModules();
    mod = await import('../src/request-sessions');
  });

  afterEach(async () => {
    await rm(state.userData, { recursive: true, force: true });
  });

  describe('profile validation', () => {
    it.each([
      ['non-uuid id', { id: '../escape' }],
      ['origin with path', { origin: 'https://api.example.com/' }],
      ['origin with credentials', { origin: 'https://user:pass@api.example.com' }],
      ['non-http origin', { origin: 'ftp://api.example.com' }],
      ['unsafe login url', { loginUrl: 'javascript:alert(1)' }],
      ['login url with credentials', { loginUrl: 'https://u:p@idp.example.com/login' }],
      ['success url on another origin', { successUrl: 'https://evil.example/callback' }],
      ['bad cookie name', { cookieName: 'bad name' }],
      ['bad csrf cookie', { csrfCookie: 'bad\nname' }],
      ['bad csrf header', { csrfHeader: 'bad header' }],
    ])('rejects profile with %s', async (_label, overrides) => {
      const profile = makeProfile(overrides as Partial<BrowserProfile>);
      expect(await mod.loginProfile(profile, {} as any)).toBe(false);
      expect(await mod.profileCookieNames(profile)).toEqual([]);
      await expect(mod.profileFetch(profile)).rejects.toThrow();
      await mod.logoutProfile(profile);
      expect(state.partitions.size).toBe(0);
      expect(state.windows).toHaveLength(0);
    });

    it('rejects a profile whose origin changes for an existing session id', async () => {
      const profile = makeProfile();
      await mod.profileFetch(profile);
      await expect(
        mod.profileFetch({ ...profile, origin: 'https://other.example.com' }),
      ).rejects.toThrow();
    });
  });

  describe('isolated sessions and cookie names', () => {
    it('uses a separate non-persistent partition per profile and returns names only', async () => {
      const first = makeProfile();
      const second = makeProfile();
      await mod.profileFetch(first);
      await mod.profileFetch(second);

      expect(sessionFor(first)).not.toBe(sessionFor(second));
      expect(state.partitionCalls.every((call) => !call.partition.startsWith('persist:'))).toBe(true);
      expect(state.partitionCalls[0].options).toEqual({ cache: false });

      await seedCookie(first, { name: 'JSESSIONID', value: 'first-secret', httpOnly: true });
      await seedCookie(second, { name: 'JSESSIONID', value: 'second-secret', httpOnly: true });
      await seedCookie(first, { name: 'OTHER', value: 'x' });

      expect(await mod.profileCookieNames(first)).toEqual(['JSESSIONID', 'OTHER']);
      expect(await mod.profileCookieNames(first)).not.toContain('first-secret');
    });

    it('keeps cookies with parent domain and ignores unrelated domains in names', async () => {
      const profile = makeProfile();
      await mod.profileFetch(profile);
      await seedCookie(profile, { name: 'APP', value: '1', domain: '.example.com' });
      await seedCookie(profile, { name: 'FOREIGN', value: '1', domain: 'example.org' });

      expect(await mod.profileCookieNames(profile)).toEqual(['APP']);
    });
  });

  describe('profileFetch', () => {
    it('sends credentials and manual redirects, and adds CSRF only to unsafe same-origin requests', async () => {
      const profile = makeProfile();
      const fetchImpl = await mod.profileFetch(profile);
      const session = sessionFor(profile);
      await seedCookie(profile, { name: 'XSRF-TOKEN', value: 'csrf-value' });

      await fetchImpl(`${profile.origin}/items`, { method: 'POST', headers: { 'X-Test': '1' } });
      const post = session.fetchCalls.at(-1)!;
      expect(post.init.credentials).toBe('include');
      expect(post.init.redirect).toBe('manual');
      expect(new Headers(post.init.headers).get('X-XSRF-TOKEN')).toBe('csrf-value');
      expect(new Headers(post.init.headers).get('X-Test')).toBe('1');

      for (const method of ['GET', 'HEAD', 'OPTIONS', 'TRACE']) {
        await fetchImpl(`${profile.origin}/items`, { method });
        expect(new Headers(session.fetchCalls.at(-1)!.init.headers).has('X-XSRF-TOKEN')).toBe(false);
      }

      await fetchImpl(`${profile.origin}/items`, { method: 'plus' });
      expect(new Headers(session.fetchCalls.at(-1)!.init.headers).get('X-XSRF-TOKEN')).toBe('csrf-value');
    });

    it('supports custom CSRF cookie/header and keeps an explicit caller header', async () => {
      const profile = makeProfile({ csrfCookie: 'CSRF', csrfHeader: 'X-CSRF' });
      const fetchImpl = await mod.profileFetch(profile);
      const session = sessionFor(profile);
      await seedCookie(profile, { name: 'CSRF', value: 'custom' });

      await fetchImpl(`${profile.origin}/items`, { method: 'DELETE' });
      expect(new Headers(session.fetchCalls.at(-1)!.init.headers).get('X-CSRF')).toBe('custom');

      await fetchImpl(`${profile.origin}/items`, {
        method: 'PATCH',
        headers: { 'x-csrf': 'caller' },
      });
      expect(new Headers(session.fetchCalls.at(-1)!.init.headers).get('x-csrf')).toBe('caller');
    });

    it('never puts an HttpOnly CSRF cookie into the header', async () => {
      const profile = makeProfile();
      const fetchImpl = await mod.profileFetch(profile);
      const session = sessionFor(profile);
      await seedCookie(profile, { name: 'XSRF-TOKEN', value: 'http-only-secret', httpOnly: true });

      await fetchImpl(`${profile.origin}/items`, { method: 'POST' });
      expect(new Headers(session.fetchCalls.at(-1)!.init.headers).has('X-XSRF-TOKEN')).toBe(false);
    });

    it('rejects non-exact destinations without sending anything', async () => {
      const profile = makeProfile();
      const fetchImpl = await mod.profileFetch(profile);
      const session = sessionFor(profile);

      await expect(fetchImpl('https://sub.api.example.com/items', { method: 'POST' })).rejects.toThrow();
      await expect(fetchImpl('http://api.example.com/items', { method: 'POST' })).rejects.toThrow();
      await expect(fetchImpl('https://api.example.com.evil.test/items', { method: 'POST' })).rejects.toThrow();
      await expect(fetchImpl('https://u:p@api.example.com/items', { method: 'POST' })).rejects.toThrow();
      expect(session.fetchCalls).toHaveLength(0);
    });

    it('accepts URL input and defaults to GET', async () => {
      const profile = makeProfile();
      const fetchImpl = await mod.profileFetch(profile);
      const session = sessionFor(profile);
      await fetchImpl(new URL(`${profile.origin}/health`));

      const call = session.fetchCalls.at(-1)!;
      expect(call.input).toBe(`${profile.origin}/health`);
      expect(call.init.method).toBe('GET');
      expect(call.init.credentials).toBe('include');
      expect(call.init.redirect).toBe('manual');
    });
  });

  describe('loginProfile', () => {
    it('auto-closes by default after cross-origin SSO returns with a new API cookie', async () => {
      const profile = makeProfile({ loginUrl: 'https://idp.example.com/login' });
      const { promise, win } = await startLogin(profile);
      const session = sessionFor(profile);
      expect(win.options.webPreferences.session).toBe(session);

      await session.cookies.set({
        url: `${profile.origin}/`,
        name: 'JSESSIONID',
        value: 'new-session',
        httpOnly: true,
      });
      navigate(win, `${profile.origin}/home`);

      await vi.waitFor(() => expect(win.destroyed).toBe(true));
      expect(win.closeCalls).toBe(1);
      await expect(promise).resolves.toBe(true);
    });

    it('does not auto-close when only the CSRF cookie changed', async () => {
      const profile = makeProfile({ loginUrl: 'https://idp.example.com/login' });
      const { promise, win } = await startLogin(profile);
      const session = sessionFor(profile);

      await session.cookies.set({ url: `${profile.origin}/`, name: 'XSRF-TOKEN', value: 'csrf' });
      navigate(win, `${profile.origin}/home`);
      await flush();
      expect(win.destroyed).toBe(false);

      win.close();
      await expect(promise).resolves.toBe(false);
    });

    it('does not auto-close when the API cookie is unchanged', async () => {
      const profile = makeProfile({ loginUrl: 'https://idp.example.com/login' });
      await mod.profileFetch(profile);
      // seed before login so the baseline already has it
      await seedCookie(profile, { name: 'JSESSIONID', value: 'same' });
      const { promise, win } = await startLogin(profile);
      const session = sessionFor(profile);
      await session.cookies.set({ url: `${profile.origin}/`, name: 'JSESSIONID', value: 'same' });
      navigate(win, `${profile.origin}/home`);
      await flush();
      expect(win.destroyed).toBe(false);
      win.close();
      await expect(promise).resolves.toBe(false);
    });

    it('requires return from cross-origin by default, but manual close still confirms a changed cookie', async () => {
      const profile = makeProfile({ loginUrl: 'https://api.example.com/login' });
      const { promise, win } = await startLogin(profile);
      const session = sessionFor(profile);

      await session.cookies.set({ url: `${profile.origin}/`, name: 'JSESSIONID', value: 'created' });
      navigate(win, `${profile.origin}/home`);
      await flush();
      expect(win.destroyed).toBe(false);

      win.close();
      await expect(promise).resolves.toBe(true);
    });

    it('accepts a named cookie for confirmation even when it was already present', async () => {
      const profile = makeProfile({
        loginUrl: 'https://idp.example.com/login',
        cookieName: 'JSESSIONID',
        remember: false,
      });
      await mod.profileFetch(profile);
      await seedCookie(profile, { name: 'JSESSIONID', value: 'existing' });
      await mod.logoutProfile(profile);
      // logout deleted state and snapshot; create a fresh remembered baseline by seeding after session recreation
      const { promise, win } = await startLogin(profile);
      const current = sessionFor(profile);
      await current.cookies.set({ url: `${profile.origin}/`, name: 'JSESSIONID', value: 'existing' });
      navigate(win, `${profile.origin}/home`);

      await vi.waitFor(() => expect(win.destroyed).toBe(true));
      await expect(promise).resolves.toBe(true);
    });

    it('uses successUrl exact origin and path before auto-closing', async () => {
      const profile = makeProfile({
        loginUrl: 'https://idp.example.com/login',
        successUrl: `${'https://api.example.com'}/callback`,
      });
      const { promise, win } = await startLogin(profile);
      const session = sessionFor(profile);

      await session.cookies.set({ url: `${profile.origin}/`, name: 'JSESSIONID', value: 'value' });
      navigate(win, `${profile.origin}/other`);
      await flush();
      expect(win.destroyed).toBe(false);

      navigate(win, `${profile.origin}/callback?code=1`);
      await vi.waitFor(() => expect(win.destroyed).toBe(true));
      await expect(promise).resolves.toBe(true);
    });

    it('manual close is a fallback for a changed cookie when successUrl does not match', async () => {
      const profile = makeProfile({
        loginUrl: 'https://idp.example.com/login',
        successUrl: `${'https://api.example.com'}/callback`,
      });
      const { promise, win } = await startLogin(profile);
      const session = sessionFor(profile);

      await session.cookies.set({ url: `${profile.origin}/`, name: 'JSESSIONID', value: 'value' });
      navigate(win, `${profile.origin}/other`);
      await flush();
      expect(win.destroyed).toBe(false);

      win.close();
      await expect(promise).resolves.toBe(true);
    });

    it('returns false on manual close without a confirmed session', async () => {
      const profile = makeProfile({ loginUrl: 'https://idp.example.com/login' });
      const { promise, win } = await startLogin(profile);
      navigate(win, `${profile.origin}/home`);
      win.close();
      await expect(promise).resolves.toBe(false);
    });

    it('focuses an already open login window and returns false', async () => {
      const profile = makeProfile({ loginUrl: 'https://idp.example.com/login' });
      const first = await startLogin(profile);
      expect(await mod.loginProfile(profile, {} as any)).toBe(false);
      expect(first.win.focused).toBe(true);
      expect(state.windows).toHaveLength(1);
      first.win.close();
      await expect(first.promise).resolves.toBe(false);
    });

    it('returns false when the login URL fails to load and destroys the window', async () => {
      const profile = makeProfile({ loginUrl: 'https://idp.example.com/fail-load' });
      expect(await mod.loginProfile(profile, {} as any)).toBe(false);
      expect(state.windows[0].destroyed).toBe(true);
      expect(state.windows[0].destroyCalls).toBe(1);
      expect(await mod.profileCookieNames(profile)).toEqual([]);
    });

    it('blocks non-http navigation in the login window', async () => {
      const profile = makeProfile({ loginUrl: 'https://idp.example.com/login' });
      const { promise, win } = await startLogin(profile);
      const blocked = vi.fn();
      win.webContents.emit('will-frame-navigate', { url: 'file:///etc/passwd', preventDefault: blocked });
      expect(blocked).toHaveBeenCalledTimes(1);

      const allowed = vi.fn();
      win.webContents.emit('will-frame-navigate', { url: 'https://idp.example.com/ok', preventDefault: allowed });
      expect(allowed).not.toHaveBeenCalled();

      win.close();
      await promise;
    });
  });

  describe('remembered sessions', () => {
    it('stores API session cookies encrypted and restores session-only JSESSIONID across restart', async () => {
      const profile = makeProfile({ remember: true });
      await mod.profileFetch(profile);
      const session = sessionFor(profile);
      await session.cookies.set({
        url: `${profile.origin}/`,
        name: 'JSESSIONID',
        value: 'session-secret',
        httpOnly: true,
      });
      await session.cookies.set({ url: `${profile.origin}/`, name: 'XSRF-TOKEN', value: 'csrf' });
      await session.cookies.set({ url: 'https://idp.example.com/', name: 'IDP', value: 'idp-secret' });

      const file = await snapshotFile(profile);
      await vi.waitFor(async () => {
        const raw = await readFile(file, 'utf8');
        const saved = decodeSnapshot(raw);
        expect(saved.map((cookie) => cookie.name)).toEqual(expect.arrayContaining(['JSESSIONID', 'XSRF-TOKEN']));
      });
      const raw = await readFile(file, 'utf8');
      expect(raw).not.toContain('session-secret');
      expect(raw).not.toContain('JSESSIONID');
      expect(raw).not.toContain('idp-secret');
      expect(decodeSnapshot(raw).some((cookie) => cookie.name === 'IDP')).toBe(false);

      // Simulate a process restart: in-memory non-persistent partition is gone.
      state.partitions.clear();
      state.sessions.length = 0;
      state.windows.length = 0;
      vi.resetModules();
      mod = await import('../src/request-sessions');

      expect(await mod.profileCookieNames(profile)).toEqual(['JSESSIONID', 'XSRF-TOKEN']);
      const restored = sessionFor(profile);
      const cookies = [...restored.cookies.items.values()];
      const jsession = cookies.find((cookie) => cookie.name === 'JSESSIONID');
      expect(jsession.value).toBe('session-secret');
      expect(jsession.session).toBe(true);
      expect(jsession.httpOnly).toBe(true);
      expect(cookies.some((cookie) => cookie.name === 'IDP')).toBe(false);
    });

    it('does not write a snapshot when safeStorage is unavailable', async () => {
      state.available = false;
      const profile = makeProfile({ remember: true });
      await mod.profileFetch(profile);
      const session = sessionFor(profile);
      await session.cookies.set({ url: `${profile.origin}/`, name: 'JSESSIONID', value: 'secret' });
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(await readdir(state.userData)).toEqual([]);
    });

    it('removes a stale snapshot and does not restore it when remember is off', async () => {
      const profile = makeProfile({ remember: false });
      const file = await snapshotFile(profile);
      await writeFile(
        file,
        encodeSnapshot([
          {
            name: 'JSESSIONID',
            value: 'stale',
            domain: 'api.example.com',
            path: '/',
            secure: true,
            httpOnly: true,
            sameSite: 'lax',
          },
        ]),
        'utf8',
      );

      expect(await mod.profileCookieNames(profile)).toEqual([]);
      await vi.waitFor(async () => {
        await expect(readFile(file, 'utf8')).rejects.toThrow();
      });
      expect([...sessionFor(profile).cookies.items.values()]).toEqual([]);
    });

    it('logout removes the snapshot, clears storage and cookies', async () => {
      const profile = makeProfile({ remember: true });
      await mod.profileFetch(profile);
      const session = sessionFor(profile);
      await session.cookies.set({ url: `${profile.origin}/`, name: 'JSESSIONID', value: 'secret' });
      const file = await snapshotFile(profile);
      await vi.waitFor(async () => {
        await expect(readFile(file, 'utf8')).resolves.toBeTruthy();
      });

      await mod.logoutProfile(profile);
      await expect(readFile(file, 'utf8')).rejects.toThrow();
      expect(session.cleared).toBe(true);
      expect(session.closedConnections).toBe(true);
      expect([...session.cookies.items.values()]).toEqual([]);
      await session.cookies.set({ url: `${profile.origin}/`, name: 'late', value: 'old' });
      expect(await mod.profileCookieNames(profile)).toEqual([]);
    });

    it('ignores corrupt snapshots and skips cookies for foreign domains', async () => {
      const profile = makeProfile({ remember: true });
      const file = await snapshotFile(profile);
      await writeFile(file, 'not-valid-base64', 'utf8');
      expect(await mod.profileCookieNames(profile)).toEqual([]);

      await mod.logoutProfile(profile);
      await writeFile(
        file,
        encodeSnapshot([
          { name: 'GOOD', value: '1', domain: '.example.com', path: '/', secure: true, httpOnly: false, sameSite: 'lax' },
          { name: 'EVIL', value: '1', domain: 'evil.example', path: '/', secure: true, httpOnly: false, sameSite: 'lax' },
          { name: 'OLD', value: '1', domain: 'api.example.com', expirationDate: 1 },
          { name: 'HOST_ONLY', value: '1', domain: 'example.com' },
        ]),
        'utf8',
      );
      expect(await mod.profileCookieNames(profile)).toEqual(['GOOD']);
    });
  });

  describe('legacy helpers stay available', () => {
    it('sessionFetch returns undefined for a source without a login window', async () => {
      expect(mod.sessionFetch('https://api.example.com')).toBeUndefined();
      await expect(mod.openLogin('', 'https://api.example.com', {} as any)).resolves.toBe(false);
    });
  });
});
