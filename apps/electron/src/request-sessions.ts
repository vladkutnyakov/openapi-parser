import { app, BrowserWindow, safeStorage, session, type Cookie, type CookiesSetDetails, type Session, type WebContents } from 'electron';
import { once } from 'node:events';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { BrowserProfile } from '@vladkutnyakov/qapi-plugin-sdk/host';
import { isAuthVaultAvailable } from './auth-vault';

const sessions = new Map<string, { browser: Session; window?: BrowserWindow }>();
let nextPartition = 0;

function httpUrl(value: string): URL | undefined {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
    return url;
  }
}

export function sessionFetch(source: string, omitCookies = false): typeof fetch | undefined {
  const browser = sessions.get(source)?.browser;
  if (browser) {
    return (input, init) => browser.fetch(input instanceof URL ? input.href : input, {
      ...init,
      credentials: omitCookies ? 'omit' : 'include',
    });
  }
}

export async function openLogin(source: string, address: string, sender: WebContents): Promise<boolean> {
  const url = httpUrl(address);
  if (!url || !source) return false;

  let state = sessions.get(source);
  if (!state) {
    // Без `persist:`. Новый раздел после выхода не получит даже куки запоздавшего запроса.
    const browser = session.fromPartition(`request-auth-${++nextPartition}`, { cache: false });
    browser.setPermissionCheckHandler(() => false);
    browser.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    browser.on('will-download', (event) => event.preventDefault());
    state = { browser };
    sessions.set(source, state);
  }
  if (state.window) {
    state.window.focus();
    return false;
  }

  const parent = BrowserWindow.fromWebContents(sender) ?? undefined;
  const window = new BrowserWindow({
    parent,
    modal: parent !== undefined,
    width: 920,
    height: 720,
    autoHideMenuBar: true,
    webPreferences: {
      session: state.browser,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  state.window = window;
  // Окно показывает чужой сайт: без preload, внешних протоколов и дочерних окон.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const allowNavigation = (event: Electron.Event & { url: string }) => {
    if (!httpUrl(event.url)) event.preventDefault();
  };
  window.webContents.on('will-frame-navigate', allowNavigation);
  window.webContents.on('will-redirect', allowNavigation);
  const closed = once(window, 'closed');
  try {
    await window.loadURL(url.href);
    await closed;
    return true;
  } catch {
    if (!window.isDestroyed()) window.destroy();
    return false;
  } finally {
    state.window = undefined;
  }
}

export async function clearLogin(source: string): Promise<void> {
  const state = sessions.get(source);
  if (!state) return;
  sessions.delete(source);
  state.window?.destroy();
  await state.browser.closeAllConnections();
  await state.browser.clearStorageData();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9a-zA-Z]+$/;
const SAFE_METHODS: Record<string, true> = { GET: true, HEAD: true, OPTIONS: true, TRACE: true };
const SAME_SITE: Record<string, true> = {
  unspecified: true,
  no_restriction: true,
  lax: true,
  strict: true,
};

interface ProfileSessionState {
  browser: Session;
  window?: BrowserWindow;
  profile: BrowserProfile;
  ready: Promise<void>;
  saving: Promise<void>;
  disposed: boolean;
  restoring: boolean;
}

interface SavedCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: Cookie['sameSite'];
  expirationDate?: number;
}

const profileSessions = new Map<string, ProfileSessionState>();

function validProfile(profile: BrowserProfile): boolean {
  if (!profile || typeof profile !== 'object') return false;
  if (typeof profile.id !== 'string' || !UUID_RE.test(profile.id)) return false;
  if (typeof profile.origin !== 'string') return false;
  const origin = httpUrl(profile.origin);
  if (!origin || origin.origin !== profile.origin) return false;
  if (typeof profile.remember !== 'boolean') return false;
  if (typeof profile.loginUrl !== 'string' || !httpUrl(profile.loginUrl)) return false;
  if (profile.successUrl !== undefined) {
    const success = typeof profile.successUrl === 'string' ? httpUrl(profile.successUrl) : undefined;
    if (!success || success.origin !== origin.origin) return false;
  }
  if (profile.cookieName !== undefined && (typeof profile.cookieName !== 'string' || !TOKEN_RE.test(profile.cookieName))) {
    return false;
  }
  if (profile.csrfCookie !== undefined && profile.csrfCookie !== '' && (typeof profile.csrfCookie !== 'string' || !TOKEN_RE.test(profile.csrfCookie))) {
    return false;
  }
  if (profile.csrfHeader !== undefined && profile.csrfHeader !== '' && (typeof profile.csrfHeader !== 'string' || !TOKEN_RE.test(profile.csrfHeader))) {
    return false;
  }
  return true;
}

function hostMatches(cookieDomain: string | undefined, host: string): boolean {
  if (!cookieDomain) return false;
  const domain = cookieDomain.replace(/^\./, '').toLowerCase();
  const target = host.toLowerCase();
  return target === domain || (cookieDomain.startsWith('.') && target.endsWith(`.${domain}`));
}

function apiCookies(cookies: Cookie[], origin: string): Cookie[] {
  const url = new URL(origin);
  return cookies.filter(cookie => (!cookie.secure || url.protocol === 'https:') && hostMatches(cookie.domain, url.hostname));
}

function cookieKey(cookie: Cookie): string {
  return `${cookie.name}\0${cookie.domain ?? ''}\0${cookie.path ?? '/'}`;
}

function sessionConfirmed(profile: BrowserProfile, before: Cookie[], current: Cookie[]): boolean {
  if (profile.cookieName) {
    return current.some((cookie) => cookie.name === profile.cookieName && cookie.value !== '');
  }
  // CSRF-cookie меняется от любого ответа и не подтверждает вход.
  const csrfCookie = profile.csrfCookie ?? 'XSRF-TOKEN';
  const previous = new Map(before.map((cookie) => [cookieKey(cookie), cookie.value]));
  return current.some((cookie) => (
    cookie.name !== csrfCookie &&
    cookie.value !== '' &&
    previous.get(cookieKey(cookie)) !== cookie.value
  ));
}

function snapshotPath(id: string): string {
  return join(app.getPath('userData'), `request-session-${id}.bin`);
}

function scheduleSnapshotSave(state: ProfileSessionState): void {
  if (state.disposed || !state.profile.remember) return;
  state.saving = state.saving.then(async () => {
    if (state.disposed || !state.profile.remember) return;
    // Без системного шифрования не сохраняем ничего: plaintext на диске недопустим.
    if (!isAuthVaultAvailable()) return;
    const cookies = apiCookies(await state.browser.cookies.get({}), state.profile.origin);
    const path = snapshotPath(state.profile.id);
    if (!cookies.length) {
      await rm(path, { force: true });
      return;
    }
    const saved: SavedCookie[] = cookies.map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain ?? '',
      path: cookie.path ?? '/',
      secure: cookie.secure === true,
      httpOnly: cookie.httpOnly === true,
      sameSite: cookie.sameSite,
      ...(cookie.session || cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    }));
    const encrypted = safeStorage.encryptString(JSON.stringify(saved)).toString('base64');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, encrypted, 'utf8');
  }).catch(() => {});
}

async function restoreSnapshot(profile: BrowserProfile, state: ProfileSessionState): Promise<void> {
  const path = snapshotPath(profile.id);
  if (!profile.remember) {
    await rm(path, { force: true }).catch(() => {});
    return;
  }
  if (!isAuthVaultAvailable()) return;
  let raw: string;
  try {
    raw = (await readFile(path, 'utf8')).trim();
  } catch {
    return;
  }
  if (!raw) return;
  let saved: unknown;
  try {
    saved = JSON.parse(safeStorage.decryptString(Buffer.from(raw, 'base64')));
  } catch {
    return;
  }
  if (!Array.isArray(saved)) return;
  const origin = new URL(profile.origin);
  state.restoring = true;
  try {
    for (const item of saved as Partial<SavedCookie>[]) {
      if (!item || typeof item.name !== 'string' || typeof item.value !== 'string') continue;
      const domain = typeof item.domain === 'string' ? item.domain : '';
      if (!hostMatches(domain, origin.hostname)) continue;
      if (item.expirationDate !== undefined && !(item.expirationDate > Date.now() / 1000)) continue;
      const cookiePath = typeof item.path === 'string' && item.path.startsWith('/') ? item.path : '/';
      const details: CookiesSetDetails = {
        url: `${origin.protocol}//${origin.host}${cookiePath}`,
        name: item.name,
        value: item.value,
        path: cookiePath,
        secure: item.secure === true,
        httpOnly: item.httpOnly === true,
      };
      if (domain.startsWith('.')) details.domain = domain;
      if (item.sameSite && SAME_SITE[item.sameSite]) details.sameSite = item.sameSite;
      if (typeof item.expirationDate === 'number') {
        details.expirationDate = item.expirationDate;
      }
      try {
        await state.browser.cookies.set(details);
      } catch {
        // повреждённая или неприменимая кука не должна ломать восстановление остальных
      }
    }
  } finally {
    state.restoring = false;
  }
}

function createProfileState(profile: BrowserProfile): ProfileSessionState {
  // Поздний ответ после выхода не должен установить cookie в новую сессию того же профиля.
  const browser = session.fromPartition(`request-profile-${profile.id}-${++nextPartition}`, { cache: false });
  browser.setPermissionCheckHandler(() => false);
  browser.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  browser.on('will-download', (event) => event.preventDefault());
  const state: ProfileSessionState = {
    browser,
    profile,
    ready: Promise.resolve(),
    saving: Promise.resolve(),
    disposed: false,
    restoring: false,
  };
  browser.cookies.on('changed', (_event, cookie) => {
    if (state.restoring || !state.profile.remember) return;
    const host = new URL(state.profile.origin).hostname;
    if (!hostMatches(cookie.domain, host)) return;
    scheduleSnapshotSave(state);
  });
  state.ready = restoreSnapshot(profile, state).catch(() => {});
  return state;
}

async function ensureState(profile: BrowserProfile): Promise<ProfileSessionState> {
  let state = profileSessions.get(profile.id);
  if (state) {
    if (state.disposed || state.profile.origin !== profile.origin) {
      throw new Error('browser profile does not match active session');
    }
    const wasRemember = state.profile.remember;
    state.profile = profile;
    if (wasRemember && !profile.remember) {
      await state.saving;
      await rm(snapshotPath(profile.id), { force: true });
    } else if (!wasRemember && profile.remember) {
      scheduleSnapshotSave(state);
    }
  } else {
    state = createProfileState(profile);
    profileSessions.set(profile.id, state);
  }
  await state.ready;
  return state;
}

async function readApiCookies(browser: Session, profile: BrowserProfile): Promise<Cookie[]> {
  return apiCookies(await browser.cookies.get({}), profile.origin);
}

export async function profileCookieNames(profile: BrowserProfile): Promise<string[]> {
  if (!validProfile(profile)) return [];
  const state = await ensureState(profile);
  const cookies = await readApiCookies(state.browser, profile);
  return [...new Set(cookies.map((cookie) => cookie.name))].sort();
}

export async function logoutProfile(profile: BrowserProfile): Promise<void> {
  if (!validProfile(profile)) return;
  const state = profileSessions.get(profile.id);
  profileSessions.delete(profile.id);
  if (state) {
    state.disposed = true;
    state.profile = { ...state.profile, remember: false };
    state.window?.destroy();
    await state.browser.closeAllConnections();
    await state.browser.clearStorageData();
    await state.saving.catch(() => {});
  }
  await rm(snapshotPath(profile.id), { force: true });
}

export async function loginProfile(profile: BrowserProfile, sender: WebContents): Promise<boolean> {
  if (!validProfile(profile)) return false;
  let state: ProfileSessionState;
  try {
    state = await ensureState(profile);
  } catch {
    return false;
  }
  if (state.window) {
    state.window.focus();
    return false;
  }

  const origin = new URL(profile.origin);
  const loginUrl = httpUrl(profile.loginUrl);
  if (!loginUrl) return false;
  const successPath = profile.successUrl ? new URL(profile.successUrl).pathname : undefined;
  const before = await readApiCookies(state.browser, profile);

  const parent = BrowserWindow.fromWebContents(sender) ?? undefined;
  const window = new BrowserWindow({
    parent,
    modal: parent !== undefined,
    width: 920,
    height: 720,
    autoHideMenuBar: true,
    webPreferences: {
      session: state.browser,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  state.window = window;
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const allowNavigation = (event: Electron.Event & { url: string }) => {
    if (!httpUrl(event.url)) event.preventDefault();
  };
  window.webContents.on('will-frame-navigate', allowNavigation);

  let leftOrigin = false;
  let autoClosed = false;
  let closing = false;

  const record = (raw: string) => {
    const dest = httpUrl(raw);
    if (!dest) return;
    if (dest.origin !== origin.origin) leftOrigin = true;
  };

  const tryAutoClose = async () => {
    if (closing || state.window !== window || window.isDestroyed()) return;
    const url = httpUrl(window.webContents.getURL());
    if (!url || url.origin !== origin.origin) return;
    if (successPath !== undefined ? url.pathname !== successPath : !leftOrigin) return;
    const current = await readApiCookies(state.browser, profile);
    if (!sessionConfirmed(profile, before, current)) return;
    if (closing || state.window !== window || window.isDestroyed()) return;
    closing = true;
    autoClosed = true;
    window.close();
  };

  const onNavigate = (_event: Electron.Event, url: string) => {
    record(url);
    void tryAutoClose().catch(() => {});
  };
  const onRedirect = (event: Electron.Event & { url: string; isMainFrame: boolean }) => {
    allowNavigation(event);
    if (event.isMainFrame) record(event.url);
  };
  const onCookieChanged = (_event: Electron.Event, cookie: Cookie) => {
    if (!hostMatches(cookie.domain, origin.hostname)) return;
    void tryAutoClose().catch(() => {});
  };

  window.webContents.on('will-redirect', onRedirect);
  window.webContents.on('did-navigate', onNavigate);
  window.webContents.on('did-navigate-in-page', onNavigate);
  state.browser.cookies.on('changed', onCookieChanged);

  const cleanup = () => {
    state.browser.cookies.removeListener('changed', onCookieChanged);
  };
  const closed = once(window, 'closed');
  let loadFailed = false;
  try {
    await window.loadURL(loginUrl.href);
  } catch {
    loadFailed = true;
  }
  // Закрытие на did-navigate прерывает loadURL до завершения загрузки ресурсов.
  if (loadFailed && !autoClosed && !window.isDestroyed()) {
    window.destroy();
    cleanup();
    state.window = undefined;
    return false;
  }
  await closed;
  cleanup();
  state.window = undefined;
  await state.saving;
  if (autoClosed) return true;
  const current = await readApiCookies(state.browser, profile).catch(() => [] as Cookie[]);
  return sessionConfirmed(profile, before, current);
}

export async function profileFetch(profile: BrowserProfile): Promise<typeof fetch> {
  if (!validProfile(profile)) throw new Error('invalid browser profile');
  const state = await ensureState(profile);
  const origin = new URL(profile.origin);
  const csrfCookie = profile.csrfCookie ?? 'XSRF-TOKEN';
  const csrfHeader = profile.csrfHeader ?? 'X-XSRF-TOKEN';
  const fetchImpl = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const dest = httpUrl(raw);
    if (!dest || dest.origin !== origin.origin) {
      throw new TypeError('request destination does not match profile origin');
    }
    const request = typeof input === 'object' && input !== null && !(input instanceof URL) ? input : undefined;
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers ?? request?.headers);
    if (csrfCookie && csrfHeader && !SAFE_METHODS[method] && !headers.has(csrfHeader)) {
      const cookies = await state.browser.cookies.get({ url: dest.href, name: csrfCookie });
      const csrf = cookies.find((cookie) => !cookie.httpOnly && cookie.value);
      if (csrf) headers.set(csrfHeader, csrf.value);
    }
    return state.browser.fetch(input instanceof URL ? input.href : input, {
      ...init,
      method,
      headers,
      credentials: 'include',
      redirect: 'manual',
    }) as Promise<Response>;
  };
  return fetchImpl as typeof fetch;
}
