import { describe, expect, it } from 'vitest';
import type { EndpointEntry, OpenApiSpec } from '@vladkutnyakov/qapi-core';
import type { AuthService, HostRequestResult } from '@vladkutnyakov/qapi-plugin-sdk';
import { authSuggestions, isAnonymousRequest, mayNeedLogin, openAuthEditor, responseToken } from '../src/requestAuth';

function endpoint(): EndpointEntry {
  return {
    id: 'get /users',
    method: 'GET',
    path: '/users',
    pathItem: {},
    operation: {},
    tags: [],
  };
}

function spec(security?: OpenApiSpec['security'], schemes?: NonNullable<OpenApiSpec['components']>['securitySchemes']): OpenApiSpec {
  return {
    openapi: '3.0.0',
    info: { title: 'test', version: '1' },
    paths: {},
    ...(security ? { security } : {}),
    components: { securitySchemes: schemes ?? {} },
  };
}

function ok(body: string, status = 200): Extract<HostRequestResult, { ok: true }> {
  return { ok: true, status, statusText: '', headers: {}, body, truncated: false, durationMs: 1 };
}

describe('подсказки авторизации из OpenAPI', () => {
  it('строит подсказки для bearer, basic и apiKey со scopes', () => {
    const current = spec(
      [{ bearer: [] }, { apiKey: ['read'], basic: [] }],
      {
        bearer: { type: 'http', scheme: 'bearer' },
        basic: { type: 'http', scheme: 'basic' },
        apiKey: { type: 'apiKey', name: 'X-Key', in: 'header' },
      },
    );
    expect(authSuggestions(current, endpoint())).toEqual([
      { scheme: 'bearer', providerId: 'bearer', values: {}, scopes: [], schemeType: 'http' },
      { scheme: 'apiKey', providerId: 'apiKey', values: { name: 'X-Key', location: 'header' }, scopes: ['read'], schemeType: 'apiKey' },
      { scheme: 'basic', providerId: 'basic', values: {}, scopes: [], schemeType: 'http' },
    ]);
  });

  it('считает анонимными явное отключение и пустую альтернативу', () => {
    expect(isAnonymousRequest(spec([]), endpoint())).toBe(true);
    expect(isAnonymousRequest(spec([{}, { bearer: [] }]), endpoint())).toBe(true);
    expect(isAnonymousRequest(spec([{ bearer: [] }]), endpoint())).toBe(false);
    expect(isAnonymousRequest(spec(undefined), endpoint())).toBe(false);
    expect(isAnonymousRequest(spec([{ bearer: [] }]), { ...endpoint(), operation: { security: [] } })).toBe(true);
  });
});

it('предлагает повторный вход при отказе и редиректе на SSO, но не на обычный ресурс', () => {
  expect(mayNeedLogin(ok('', 401))).toBe(true);
  expect(mayNeedLogin(ok('', 403))).toBe(true);
  expect(mayNeedLogin({ ...ok('', 302), headers: { Location: 'https://id.test/realms/corp/protocol/openid-connect/auth' } })).toBe(true);
  expect(mayNeedLogin({ ...ok('', 302), headers: { location: '/login?next=/' } })).toBe(true);
  expect(mayNeedLogin({ ...ok('', 302), headers: { location: '/users/1' } })).toBe(false);
  expect(mayNeedLogin(ok('', 200))).toBe(false);
});

describe('токен из JSON-ответа', () => {
  it('достаёт access_token и не падает на не-JSON', () => {
    expect(responseToken(ok('{"access_token":"abc"}'))).toEqual({ key: 'access_token', value: 'abc' });
    expect(responseToken(ok('plain'))).toBeUndefined();
    expect(responseToken(ok('[]'))).toBeUndefined();
    expect(responseToken(ok('{"token":"   "}'))).toBeUndefined();
    expect(responseToken({ ok: false, code: 'request.network' })).toBeUndefined();
  });

  it('открывает редактор профиля с токеном и подсказками', () => {
    const calls: unknown[] = [];
    const auth = {
      open: (...args: unknown[]) => calls.push(args),
    } as unknown as AuthService;
    const current = spec(
      [{ apiKey: ['read'] }],
      { apiKey: { type: 'apiKey', name: 'X-Key', in: 'query' } },
    );
    openAuthEditor(auth, 'spec.json', current, endpoint(), 'https://api.test/v1', 'secret');
    expect(calls).toEqual([[
      'spec.json',
      'https://api.test',
      'apiKey',
      { name: 'X-Key', location: 'query', scopes: 'read', value: 'secret' },
    ]]);
  });
});
