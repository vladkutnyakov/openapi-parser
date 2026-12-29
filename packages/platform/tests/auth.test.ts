import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { compilePlugin, PluginRuntime, ScopedService } from '@vladkutnyakov/qapi-plugin-runtime';
import { readFileSync } from 'node:fs';
import type { HostBridge, HostRequest } from '@vladkutnyakov/qapi-plugin-sdk';
import { authProviders, authStandardPlugin } from '@qapi/auth-standard';
import { authService, useAuth } from '../src/auth';
import { requestService, sendRequest } from '../src/composables/pluginRequest';
import { setHost } from '../src/host';

const source = 'https://spec.test/docs';
const origin = 'https://api.test';
const auth = { source, endpoint: 'GET /', anonymous: false };
const req = { url: origin + '/', headers: {}, method: 'GET' };
const send = vi.fn(async (_req: HostRequest) => ({ ok: false, code: 'request.network' }));
let runtime: PluginRuntime;
const seen: HostRequest[] = [];

beforeEach(() => {
  setHost({ sendRequest: send } as unknown as HostBridge);
  send.mockClear();
  seen.length = 0;
  runtime = new PluginRuntime();
  runtime.load('standard', { inject: [], apply(ctx) {
    for (const p of authProviders) authService(ctx).registerProvider(p);
    requestService(ctx).before(r => { seen.push(r); });
    requestService(ctx).after((_, r) => { seen.push(r); });
  } });
  useAuth().select(source, '', auth.endpoint);
});
afterEach(() => runtime.dispose());

it('изолирует браузерные профили и не передаёт сессию загрузчика', async () => {
  runtime.dispose();
  const browser = { login: vi.fn(async () => true), logout: vi.fn(), names: vi.fn() };
  setHost({ sendRequest: send, requestSession: { browser } } as unknown as HostBridge);
  runtime = new PluginRuntime();
  runtime.provide('auth', new ScopedService(authService));
  runtime.load(authStandardPlugin.id, authStandardPlugin);
  const manager = useAuth();
  const values = { loginUrl: origin + '/login', csrfCookie: 'CSRF', csrfHeader: 'X-CSRF' };
  const account = { origin, providerId: 'browser', values, name: 'SSO' };
  const key = 'sso.json';
  await manager.save(key, { ...account, id: 'alice' });
  await manager.save(key, { ...account, id: 'bob' });
  const request = { ...req, headers: { Cookie: 'wrong=1', Authorization: 'stale' } };
  await sendRequest(request, key, { ...auth, source: key });
  expect(send).toHaveBeenLastCalledWith(req, undefined, { ...values, id: 'bob', origin, remember: false });
  manager.select(key, 'alice', auth.endpoint);
  await sendRequest(request, key, { ...auth, source: key });
  expect(send).toHaveBeenLastCalledWith(req, undefined, { ...values, id: 'alice', origin, remember: false });
  await manager.remove(key, 'alice');
  expect(browser.logout).toHaveBeenCalledWith(expect.objectContaining({ id: 'alice' }));
  await sendRequest(request, key, { ...auth, source: key });
  expect(send).toHaveBeenCalledTimes(2);
});

it('провайдер Client Credentials получает токен вне перехватчиков запроса', async () => {
  const script = process.env.QAPI_OAUTH_PLUGIN
    ? readFileSync(process.env.QAPI_OAUTH_PLUGIN, 'utf8')
    : `({
        inject: ['auth'],
        apply(ctx) {
          ctx.auth.registerProvider({
            id: 'oauth.client_credentials', tokenFlow: 'client_credentials',
            name: 'Client Credentials', fields: [],
            rules: [{ target: 'header', name: 'Authorization', value: 'Bearer {{token}}' }],
          });
        },
      })`;
  const compiled = compilePlugin(script);
  expect(compiled.error).toBeNull();
  runtime.provide('auth', new ScopedService(authService));
  runtime.provide('app', { locale: 'ru' });
  runtime.load('qapi.oauth', compiled.plugin!);
  const transport = vi.fn(async (request: HostRequest) => ({
    ok: true, status: 200, body: request.url === origin + '/' ? '{}' : '{"access_token":"issued"}',
    headers: {}, statusText: 'OK', truncated: false, durationMs: 1,
  }));
  setHost({ sendRequest: transport } as unknown as HostBridge);
  save('oauth.client_credentials', { clientId: 'client', clientSecret: 'private', tokenUrl: 'https://id.test/token' });
  await sendRequest(req, source, auth);
  expect(transport.mock.calls[0][0].omitCookies).toBe(true);
  expect(transport.mock.calls[1][0].headers.Authorization).toBe('Bearer issued');
  expect(seen).toEqual([req, req]);
});

function save(providerId: string, values: Record<string, string>) {
  useAuth().save(source, { id: 'one', name: 'Test', origin, providerId, values });
}

it('секрет попадает только в копию для хоста, без сессионных cookies', async () => {
  save('bearer', { token: 'Bearer private' });
  await sendRequest(req, source, auth);
  expect(send).toHaveBeenCalledWith({ ...req, headers: { Authorization: 'Bearer private' }, omitCookies: true });
  expect(seen).toEqual([req, req]);
});

it('анонимная операция и явное исключение не наследуют профиль', async () => {
  save('basic', { username: 'admin', password: 'pass' });
  await sendRequest(req, source, { ...auth, anonymous: true });
  useAuth().select(source, 'none', auth.endpoint);
  await sendRequest({ ...req, headers: { AUTHORIZATION: 'abc', Cookie: 'sid=1' } }, source, auth);
  expect(send.mock.calls).toEqual([[{ ...req, omitCookies: true }], [{ ...req, omitCookies: true }]]);
  useAuth().select(source, '', auth.endpoint);
  await sendRequest(req, source, auth);
  expect(send.mock.calls[2][0].headers.Authorization).toBe('Basic YWRtaW46cGFzcw==');
});

it.each(['query', 'header', 'cookie'])('API key: %s', async location => {
  save('apiKey', { name: 'key', value: 'a+b', location });
  await sendRequest(req, source, auth);
  const sent = send.mock.calls[0][0];
  if (location === 'query') expect(sent.url).toBe(origin + '/?key=a%2Bb');
  else expect(sent.headers).toEqual(location === 'cookie' ? { Cookie: 'key=a+b' } : { key: 'a+b' });
});

it('блокирует другой origin, инъекцию заголовка и отключённый провайдер', async () => {
  save('bearer', { token: 'private' });
  await sendRequest({ ...req, url: origin + '.evil/' }, source, auth);
  save('custom', { name: 'X-Token', value: 'a\r\nX: b' });
  await sendRequest(req, source, auth);
  save('bearer', { token: 'private' });
  runtime.dispose();
  await sendRequest(req, source, auth);
  expect(send).not.toHaveBeenCalled();
});
