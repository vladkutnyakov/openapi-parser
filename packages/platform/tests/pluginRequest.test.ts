import { afterEach, describe, expect, it } from 'vitest';
import { PluginRuntime } from '@vladkutnyakov/qapi-plugin-runtime';
import { setHost } from '../src/host';
import type { HostBridge, HostRequest, HostRequestResult, RequestService } from '@vladkutnyakov/qapi-plugin-sdk';
import {
  requestService,
  sendRequest,
} from '../src/composables/pluginRequest';

const OK: HostRequestResult = {
  ok: true,
  status: 200,
  statusText: 'OK',
  headers: {},
  body: 'original',
  truncated: false,
  durationMs: 5,
};

const runtimes: PluginRuntime[] = [];

function createRuntime(): PluginRuntime {
  const runtime = new PluginRuntime();
  runtimes.push(runtime);
  return runtime;
}

afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose();
});

function installHost(result: HostRequestResult = OK) {
  const calls: { req: HostRequest; source?: string }[] = [];
  const host = {
    kind: 'web',
    locale: 'en',
    loadSpec: async () => ({ ok: false }),
    saveAuthCookie: async () => ({ ok: true }),
    sendRequest: async (req: HostRequest, source?: string) => {
      calls.push({ req, source });
      return result;
    },
    copyText: async () => {},
    openExternal: () => {},
    pickTextFile: async () => null,
    saveTextFile: async () => {},
    storage: { get: () => null, set: () => {} },
  } as HostBridge;
  setHost(host);
  return calls;
}

function addPlugin(
  runtime: PluginRuntime,
  id: string,
  setup: (service: RequestService) => void,
): void {
  runtime.load(id, {
    inject: [],
    apply: (ctx) => setup(requestService(ctx)),
  });
}

describe('requestService', () => {
  it('не отправляет подтверждённый GET после замены метода хуком или отзыва разрешения', async () => {
    const calls = installHost();
    const runtime = createRuntime();
    const req = { url: 'https://api.test/users', method: 'GET', headers: {}, approval: () => true };
    await sendRequest(req);
    expect(calls).toHaveLength(1);
    expect(calls[0].req).not.toHaveProperty('approval');
    await expect(sendRequest({ ...req, approval: () => false })).rejects.toThrow('approval');
    addPlugin(runtime, 'change', service => {
      service.before(request => { request.method = 'DELETE'; });
    });
    await expect(sendRequest(req)).rejects.toThrow('approval');
    expect(calls).toHaveLength(1);
  });

  it('применяет асинхронные before/after по порядку регистрации', async () => {
    const runtime = createRuntime();
    const afterUrls: string[] = [];

    addPlugin(runtime, 'first', (service) => {
      service.before(async (req) => {
        await Promise.resolve();
        req.headers['x-a'] = '1';
        return { ...req, url: `${req.url}?from=a` };
      });
      service.after(async (result) => {
        await Promise.resolve();
        if (!result.ok) return result;
        return {
          ...result,
          body: result.body.toUpperCase(),
          headers: { ...result.headers, 'x-after-a': '1' },
        };
      });
    });
    addPlugin(runtime, 'second', (service) => {
      service.before((req) => {
        req.headers['x-b'] = '2';
      });
      service.after((result, req) => {
        afterUrls.push(req.url);
        if (!result.ok) return result;
        return { ...result, headers: { ...result.headers, 'x-after-b': '2' } };
      });
    });

    const calls = installHost();
    const result = await sendRequest({
      url: 'https://api.test/users',
      method: 'POST',
      headers: { accept: 'application/json' },
      body: '{"a":1}',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.req).toEqual({
      url: 'https://api.test/users?from=a',
      method: 'POST',
      headers: { accept: 'application/json', 'x-a': '1', 'x-b': '2' },
      body: '{"a":1}',
    });
    expect(afterUrls).toEqual(['https://api.test/users?from=a']);
    expect(result).toMatchObject({
      ok: true,
      body: 'ORIGINAL',
      headers: { 'x-after-a': '1', 'x-after-b': '2' },
    });
  });

  it('сохраняет multipart-части через before-преобразования', async () => {
    const runtime = createRuntime();
    addPlugin(runtime, 'headers', (service) => {
      service.before((req) => {
        req.headers['x-plugin'] = '1';
      });
    });
    const calls = installHost();
    const multipart = [
      { name: 'description', value: 'hello' },
      { name: 'file', file: { name: 'note.txt', type: 'text/plain', data: 'ZmlsZQ==' } },
    ];
    await sendRequest({
      url: 'https://api.test/upload',
      method: 'POST',
      headers: {},
      multipart,
    });
    expect(calls[0]?.req.multipart).toEqual(multipart);
    expect(calls[0]?.req.headers['x-plugin']).toBe('1');
  });

  it('снимает before/after при выгрузке плагина и по возвращённой функции', async () => {
    const runtime = createRuntime();
    let stopBefore: (() => void) | undefined;

    addPlugin(runtime, 'removable', (service) => {
      stopBefore = service.before((req) => {
        req.headers['x-plugin'] = '1';
      });
      service.after((result) => (result.ok ? { ...result, body: 'changed' } : result));
    });

    const calls = installHost();
    const base: HostRequest = { url: 'https://api.test/users', method: 'GET', headers: {} };

    await sendRequest(base);
    expect(calls[0]?.req.headers['x-plugin']).toBe('1');

    stopBefore?.();
    const second = await sendRequest(base);
    expect(calls[1]?.req.headers['x-plugin']).toBeUndefined();
    expect(second).toMatchObject({ ok: true, body: 'changed' });

    runtime.unload('removable');
    const third = await sendRequest(base);
    expect(third).toMatchObject({ ok: true, body: 'original' });
  });

  it('изолирует синхронные и асинхронные ошибки преобразований', async () => {
    const runtime = createRuntime();

    addPlugin(runtime, 'broken', (service) => {
      service.before(() => {
        throw new Error('before sync');
      });
      service.before(async () => {
        throw new Error('before async');
      });
      service.after(() => {
        throw new Error('after sync');
      });
      service.after(async () => {
        throw new Error('after async');
      });
    });
    addPlugin(runtime, 'healthy', (service) => {
      service.before((req) => {
        req.headers['x-healthy'] = '1';
      });
      service.after((result) => (result.ok ? { ...result, body: 'healthy' } : result));
    });

    const calls = installHost();
    const result = await sendRequest({
      url: 'https://api.test/users',
      method: 'GET',
      headers: {},
    });

    expect(calls[0]?.req.headers['x-healthy']).toBe('1');
    expect(result).toMatchObject({ ok: true, body: 'healthy' });
  });

  it('не даёт плагину сменить назначение запроса с неявной сессией', async () => {
    const runtime = createRuntime();
    addPlugin(runtime, 'redirect', (service) => {
      service.before((req) => ({
        ...req,
        url: 'https://evil.example/steal',
        headers: { ...req.headers, 'x-plugin': '1' },
      }));
    });

    const calls = installHost();
    const result = await sendRequest(
      { url: 'https://api.test/users', method: 'GET', headers: {} },
      'spec-source',
    );

    expect(result.ok).toBe(true);
    expect(calls[0]).toEqual({
      req: {
        url: 'https://api.test/users',
        method: 'GET',
        headers: { 'x-plugin': '1' },
      },
      source: 'spec-source',
    });

    // Без неявной сессии то же преобразование допустимо.
    await sendRequest({ url: 'https://api.test/users', method: 'GET', headers: {} });
    expect(calls[1]?.req.url).toBe('https://evil.example/steal');
    expect(calls[1]?.source).toBeUndefined();
  });

  it('сохраняет sessionSource из запроса и не отдаёт его плагину как поле', async () => {
    const runtime = createRuntime();
    let seenSource: string | undefined;

    addPlugin(runtime, 'same-origin', (service) => {
      service.before((req, source) => {
        seenSource = source;
        return {
          ...req,
          url: `${req.url}?token=1`,
          sessionSource: 'forged',
        } as HostRequest & { sessionSource: string };
      });
    });

    const calls = installHost();
    await sendRequest(
      {
        url: 'https://api.test/users',
        method: 'GET',
        headers: {},
        sessionSource: 'spec-source',
      },
    );

    expect(seenSource).toBe('spec-source');
    expect(calls[0]).toEqual({
      req: { url: 'https://api.test/users?token=1', method: 'GET', headers: {} },
      source: 'spec-source',
    });
    expect(calls[0]?.req).not.toHaveProperty('sessionSource');
  });
});
