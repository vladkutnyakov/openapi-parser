import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PluginRuntime } from '@qapi/plugin-runtime';
import type { HostBridge, HostRequest } from '@qapi/plugin-sdk';
import { authProviders } from '@qapi/auth-standard';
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
