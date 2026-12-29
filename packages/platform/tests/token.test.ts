import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthProfile, HostBridge, HostRequest, HostRequestResult } from '@vladkutnyakov/qapi-plugin-sdk';
import { accessToken, clearTokenCache, LOOPBACK_REDIRECT_URI } from '../src/token';

function ok(body: unknown): HostRequestResult {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: {},
    body: text ?? '',
    truncated: false,
    durationMs: 1,
  };
}

function profile(id: string, values: Record<string, string>): AuthProfile {
  return { id, name: id, origin: 'https://api.test', providerId: 'oauth', values };
}

interface MockHost {
  host: HostBridge;
  calls: HostRequest[];
  extraArgs: number;
}

function createHost(
  send: (req: HostRequest) => HostRequestResult | Promise<HostRequestResult>,
  oauthLogin?: (url: string, redirectUri: string) => Promise<string>,
): MockHost {
  const calls: HostRequest[] = [];
  let extraArgs = 0;
  const host = {
    sendRequest: async function (this: unknown, req: HostRequest, ...rest: unknown[]) {
      calls.push({ ...req, headers: { ...req.headers } });
      extraArgs += rest.length;
      return send(req);
    },
    oauthLogin,
  } as unknown as HostBridge;
  return { host, calls, extraArgs };
}

function formOf(req: HostRequest): URLSearchParams {
  return new URLSearchParams(req.body);
}

afterEach(() => {
  vi.useRealTimers();
  clearTokenCache();
});

describe('accessToken: client_credentials', () => {
  it('отправляет form-запрос без cookies и сессии и кеширует токен', async () => {
    const { host, calls, extraArgs } = createHost(() => ok({ access_token: 'cc-token', expires_in: 3600 }));
    const p = profile('cc-basic', {
      flow: 'client_credentials',
      tokenUrl: 'https://auth.test/token',
      clientId: 'cid',
      clientSecret: 'secret',
      scope: 'read write',
    });

    expect(await accessToken(p, host)).toBe('cc-token');
    expect(await accessToken(p, host)).toBe('cc-token');

    expect(calls).toHaveLength(1);
    expect(extraArgs).toBe(0);
    expect(calls[0].url).toBe('https://auth.test/token');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].omitCookies).toBe(true);
    expect(formOf(calls[0]).get('grant_type')).toBe('client_credentials');
    expect(formOf(calls[0]).get('client_id')).toBe('cid');
    expect(formOf(calls[0]).get('client_secret')).toBe('secret');
    expect(formOf(calls[0]).get('scope')).toBe('read write');
  });

  it('находит token_endpoint через OIDC discovery', async () => {
    const { host, calls } = createHost((req) => {
      if (req.url.endsWith('/.well-known/openid-configuration')) {
        return ok({
          issuer: 'https://idp.test/realms/app',
          token_endpoint: 'https://idp.test/realms/app/token',
          authorization_endpoint: 'https://idp.test/auth',
        });
      }
      return ok({ access_token: 'discovered', expires_in: 3600 });
    });
    const p = profile('cc-discovery', {
      flow: 'client_credentials',
      issuer: 'https://idp.test/realms/app/',
      clientId: 'cid',
    });

    expect(await accessToken(p, host)).toBe('discovered');
    expect(calls.map(call => call.url)).toEqual([
      'https://idp.test/realms/app/.well-known/openid-configuration',
      'https://idp.test/realms/app/token',
    ]);
    expect(calls[0].method).toBe('GET');
    expect(calls[0].omitCookies).toBe(true);
  });

  it('отклоняет discovery с чужим issuer', async () => {
    const { host } = createHost(() => ok({
      issuer: 'https://evil.test/realms/app',
      token_endpoint: 'https://evil.test/token',
    }));
    const p = profile('cc-discovery-mismatch', {
      flow: 'client_credentials',
      issuer: 'https://idp.test/realms/app',
      clientId: 'cid',
    });

    await expect(accessToken(p, host)).rejects.toThrow(/issuer does not match/);
  });

  it('обновляет истёкший токен по истечении срока', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    let counter = 0;
    const { host, calls } = createHost(() => ok({ access_token: `token-${++counter}`, expires_in: 1000 }));
    const p = profile('cc-expiry', {
      flow: 'client_credentials',
      tokenUrl: 'https://auth.test/token',
      clientId: 'cid',
    });

    expect(await accessToken(p, host)).toBe('token-1');
    vi.advanceTimersByTime(969_000);
    expect(await accessToken(p, host)).toBe('token-1');
    vi.advanceTimersByTime(1_000);
    expect(await accessToken(p, host)).toBe('token-2');
    expect(calls).toHaveLength(2);
  });

  it('учитывает exp из JWT, когда expires_in не передан', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const jwt = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.sig`;
    let counter = 0;
    const { host, calls } = createHost(() => ok({ access_token: counter++ === 0 ? jwt : 'fresh' }));
    const p = profile('cc-jwt', {
      flow: 'client_credentials',
      tokenUrl: 'https://auth.test/token',
      clientId: 'cid',
    });

    expect(await accessToken(p, host)).toBe(jwt);
    expect(await accessToken(p, host)).toBe(jwt);
    expect(calls).toHaveLength(1);
  });

  it('объединяет параллельные вызовы в один запрос', async () => {
    const send = vi.fn(async () => {
      await Promise.resolve();
      return ok({ access_token: 'shared', expires_in: 3600 });
    });
    const { host } = createHost(send);
    const p = profile('cc-concurrent', {
      flow: 'client_credentials',
      tokenUrl: 'https://auth.test/token',
      clientId: 'cid',
    });

    const first = accessToken(p, host);
    const second = accessToken(p, host);
    expect(await Promise.all([first, second])).toEqual(['shared', 'shared']);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('после ошибки не залипает в in-flight состоянии', async () => {
    let fail = true;
    const { host } = createHost(() => {
      if (fail) throw new Error('network down');
      return ok({ access_token: 'recovered', expires_in: 3600 });
    });
    const p = profile('cc-retry', {
      flow: 'client_credentials',
      tokenUrl: 'https://auth.test/token',
      clientId: 'cid',
    });

    await expect(accessToken(p, host)).rejects.toThrow('network down');
    fail = false;
    expect(await accessToken(p, host)).toBe('recovered');
  });

  it('clearTokenCache сбрасывает выбранный профиль', async () => {
    const { host, calls } = createHost(() => ok({ access_token: 't', expires_in: 3600 }));
    const p = profile('cc-clear', {
      flow: 'client_credentials',
      tokenUrl: 'https://auth.test/token',
      clientId: 'cid',
    });
    await accessToken(p, host);
    clearTokenCache(p.id);
    await accessToken(p, host);
    expect(calls).toHaveLength(2);
  });

  it('инвалидированный in-flight запрос не перезаписывает кеш', async () => {
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    let count = 0;
    const send = vi.fn(async () => {
      const current = ++count;
      if (current === 1) {
        started.resolve();
        await gate.promise;
      }
      return ok({ access_token: `token-${current}`, expires_in: 3600 });
    });
    const { host } = createHost(send);
    const p = profile('cc-invalidate-inflight', {
      flow: 'client_credentials',
      tokenUrl: 'https://auth.test/token',
      clientId: 'cid',
    });

    const first = accessToken(p, host);
    await started.promise;
    clearTokenCache(p.id);
    const second = accessToken(p, host);
    expect(await second).toBe('token-2');
    gate.resolve();
    expect(await first).toBe('token-1');
    expect(await accessToken(p, host)).toBe('token-2');
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('accessToken: pkce', () => {
  it('строит S256 challenge и обменивает code с проверкой state', async () => {
    let authorizeUrl = '';
    const tokenReq = vi.fn(() => ok({ access_token: 'pkce-token', refresh_token: 'r1', expires_in: 3600 }));
    const { host, calls, extraArgs } = createHost(tokenReq, async (url, redirectUri) => {
      authorizeUrl = url;
      expect(redirectUri).toBe(LOOPBACK_REDIRECT_URI);
      const state = new URL(url).searchParams.get('state')!;
      return `${redirectUri}?code=code-123&state=${encodeURIComponent(state)}`;
    });
    const p = profile('pkce-basic', {
      flow: 'pkce',
      authorizationUrl: 'https://auth.test/authorize',
      tokenUrl: 'https://auth.test/token',
      clientId: 'public-client',
      scope: 'openid profile',
    });

    expect(await accessToken(p, host)).toBe('pkce-token');

    const authorize = new URL(authorizeUrl);
    expect(authorize.origin + authorize.pathname).toBe('https://auth.test/authorize');
    expect(authorize.searchParams.get('response_type')).toBe('code');
    expect(authorize.searchParams.get('client_id')).toBe('public-client');
    expect(authorize.searchParams.get('redirect_uri')).toBe(LOOPBACK_REDIRECT_URI);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('scope')).toBe('openid profile');
    expect(authorize.searchParams.get('state')).toBeTruthy();

    expect(calls).toHaveLength(1);
    expect(extraArgs).toBe(0);
    expect(calls[0].omitCookies).toBe(true);
    const form = formOf(calls[0]);
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('code-123');
    expect(form.get('redirect_uri')).toBe(LOOPBACK_REDIRECT_URI);
    const verifier = form.get('code_verifier')!;
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    expect(Buffer.from(digest).toString('base64url')).toBe(authorize.searchParams.get('code_challenge'));
  });

  it('обновляет токен по refresh_token и сохраняет прежний refresh_token при ротации', async () => {
    let step = 0;
    let loginCalls = 0;
    const { host, calls } = createHost(
      () => {
        step++;
        if (step === 1) return ok({ access_token: 'first', refresh_token: 'r1', expires_in: 0 });
        if (step === 2) return ok({ access_token: 'second', expires_in: 0 });
        return ok({ access_token: 'third', refresh_token: 'r2', expires_in: 3600 });
      },
      async (url, redirectUri) => {
        loginCalls++;
        const state = new URL(url).searchParams.get('state')!;
        return `${redirectUri}?code=abc&state=${encodeURIComponent(state)}`;
      },
    );
    const p = profile('pkce-refresh', {
      flow: 'pkce',
      authorizationUrl: 'https://auth.test/authorize',
      tokenUrl: 'https://auth.test/token',
      clientId: 'public-client',
      clientSecret: 'shh',
    });

    expect(await accessToken(p, host)).toBe('first');
    expect(await accessToken(p, host)).toBe('second');
    expect(await accessToken(p, host)).toBe('third');
    expect(loginCalls).toBe(1);
    expect(calls).toHaveLength(3);
    expect(formOf(calls[1]).get('grant_type')).toBe('refresh_token');
    expect(formOf(calls[1]).get('refresh_token')).toBe('r1');
    expect(formOf(calls[1]).get('client_secret')).toBe('shh');
    expect(formOf(calls[2]).get('refresh_token')).toBe('r1');
    expect(await accessToken(p, host)).toBe('third');
    expect(calls).toHaveLength(3);
  });

  it('отклоняет callback с чужим state и не обращается к token endpoint', async () => {
    const tokenReq = vi.fn(() => ok({ access_token: 'nope' }));
    const { host, calls } = createHost(tokenReq, async (_url, redirectUri) => (
      `${redirectUri}?code=abc&state=wrong`
    ));
    const p = profile('pkce-state', {
      flow: 'pkce',
      authorizationUrl: 'https://auth.test/authorize',
      tokenUrl: 'https://auth.test/token',
      clientId: 'public-client',
    });

    await expect(accessToken(p, host)).rejects.toThrow(/state mismatch/);
    expect(tokenReq).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it('отклоняет callback на чужой redirect URI', async () => {
    const { host, calls } = createHost(
      () => ok({ access_token: 'nope' }),
      async (url) => {
        const state = new URL(url).searchParams.get('state')!;
        return `https://evil.test/callback?code=abc&state=${encodeURIComponent(state)}`;
      },
    );
    const p = profile('pkce-callback-origin', {
      flow: 'pkce',
      authorizationUrl: 'https://auth.test/authorize',
      tokenUrl: 'https://auth.test/token',
      clientId: 'public-client',
    });

    await expect(accessToken(p, host)).rejects.toThrow(/does not match redirectUri/);
    expect(calls).toHaveLength(0);
  });

  it('требует поддержку oauthLogin от оболочки', async () => {
    const { host } = createHost(() => ok({ access_token: 'nope' }));
    const p = profile('pkce-no-login', {
      flow: 'pkce',
      authorizationUrl: 'https://auth.test/authorize',
      tokenUrl: 'https://auth.test/token',
      clientId: 'public-client',
    });

    await expect(accessToken(p, host)).rejects.toThrow(/oauthLogin/);
  });

  it('использует HTTPS redirectUri, если он задан', async () => {
    const { host, calls } = createHost(
      () => ok({ access_token: 'custom-redirect', expires_in: 3600 }),
      async (url, redirectUri) => {
        const state = new URL(url).searchParams.get('state')!;
        return `${redirectUri}?code=abc&state=${encodeURIComponent(state)}`;
      },
    );
    const p = profile('pkce-custom-redirect', {
      flow: 'pkce',
      authorizationUrl: 'https://auth.test/authorize',
      tokenUrl: 'https://auth.test/token',
      clientId: 'public-client',
      redirectUri: 'https://app.test/oauth/callback',
    });

    expect(await accessToken(p, host)).toBe('custom-redirect');
    expect(formOf(calls[0]).get('redirect_uri')).toBe('https://app.test/oauth/callback');
  });

  it('oauthRedirectUri оболочки важнее redirectUri профиля и участвует в обмене', async () => {
    let authorizeUrl = '';
    const hostRedirect = 'http://localhost:4173/__oauth/callback';
    const { host, calls } = createHost(
      () => ok({ access_token: 'host-redirect', expires_in: 3600 }),
      async (url, redirectUri) => {
        authorizeUrl = url;
        expect(redirectUri).toBe(hostRedirect);
        const state = new URL(url).searchParams.get('state')!;
        return `${redirectUri}?code=host-code&state=${encodeURIComponent(state)}`;
      },
    );
    const baseHost = host as HostBridge & { oauthRedirectUri?: string };
    baseHost.oauthRedirectUri = hostRedirect;
    const p = profile('pkce-host-redirect', {
      flow: 'pkce',
      authorizationUrl: 'https://auth.test/authorize',
      tokenUrl: 'https://auth.test/token',
      clientId: 'public-client',
      redirectUri: 'https://profile.test/callback',
    });

    expect(await accessToken(p, host)).toBe('host-redirect');
    expect(new URL(authorizeUrl).searchParams.get('redirect_uri')).toBe(hostRedirect);
    expect(formOf(calls[0]).get('redirect_uri')).toBe(hostRedirect);
    expect(formOf(calls[0]).get('code')).toBe('host-code');
  });

  it('отклоняет небезопасный oauthRedirectUri оболочки', async () => {
    const { host, calls } = createHost(
      () => ok({ access_token: 'nope' }),
      async (url, redirectUri) => `${redirectUri}?code=abc&state=${new URL(url).searchParams.get('state')}`,
    );
    (host as HostBridge & { oauthRedirectUri?: string }).oauthRedirectUri = 'http://evil.test/callback';
    const p = profile('pkce-bad-host-redirect', {
      flow: 'pkce',
      authorizationUrl: 'https://auth.test/authorize',
      tokenUrl: 'https://auth.test/token',
      clientId: 'public-client',
    });

    await expect(accessToken(p, host)).rejects.toThrow(/oauthRedirectUri/);
    expect(calls).toHaveLength(0);
  });
});

describe('accessToken: login', () => {
  it('выполняет JSON-логин, хранит refresh token по refreshPath и обновляет через refreshUrl', async () => {
    let refreshCount = 0;
    const { host, calls } = createHost((req) => {
      if (req.url === 'https://auth.test/login') {
        return ok({ data: { token: 'login-token', refreshToken: 'r1', expiresIn: 0 } });
      }
      refreshCount++;
      if (refreshCount === 1) return ok({ data: { token: 'refreshed-1', expiresIn: 0 } });
      if (refreshCount === 2) return ok({ data: { token: 'refreshed-2', refreshToken: 'r2', expiresIn: 0 } });
      return ok({ data: { token: 'refreshed-3', refreshToken: 'r3', expiresIn: 3600 } });
    });
    const p = profile('login-refresh', {
      flow: 'login',
      loginUrl: 'https://auth.test/login',
      loginBody: '{"user":"u","pass":"p"}',
      tokenPath: 'data.token',
      refreshPath: 'data.refreshToken',
      expiresPath: 'data.expiresIn',
      refreshUrl: 'https://auth.test/refresh',
    });

    expect(await accessToken(p, host)).toBe('login-token');
    expect(await accessToken(p, host)).toBe('refreshed-1');
    expect(await accessToken(p, host)).toBe('refreshed-2');
    expect(await accessToken(p, host)).toBe('refreshed-3');
    expect(await accessToken(p, host)).toBe('refreshed-3');

    expect(calls).toHaveLength(4);
    expect(calls[0].url).toBe('https://auth.test/login');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].omitCookies).toBe(true);
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(calls[0].body).toBe('{"user":"u","pass":"p"}');
    expect(calls[1].url).toBe('https://auth.test/refresh');
    expect(calls[1].headers['content-type']).toBe('application/json');
    expect(calls[1].body).toBe('{"refresh_token":"r1"}');
    expect(calls[2].url).toBe('https://auth.test/refresh');
    expect(calls[2].body).toBe('{"refresh_token":"r1"}');
    expect(calls[3].url).toBe('https://auth.test/refresh');
    expect(calls[3].body).toBe('{"refresh_token":"r2"}');
  });

  it('без refreshUrl повторно логинится после истечения срока', async () => {
    let counter = 0;
    const { host, calls } = createHost(() => ok({
      result: { accessToken: `session-${++counter}`, expiresAt: 0 },
    }));
    const p = profile('login-relogin', {
      flow: 'login',
      loginUrl: 'https://auth.test/login',
      loginBody: '{}',
      tokenPath: 'result.accessToken',
      expiresPath: 'result.expiresAt',
    });

    expect(await accessToken(p, host)).toBe('session-1');
    expect(await accessToken(p, host)).toBe('session-2');
    expect(calls).toHaveLength(2);
  });

  it('без tokenPath берёт access_token из JSON или сырое тело', async () => {
    const raw = createHost(() => ok('  raw-token  '));
    const json = createHost(() => ok({ access_token: 'json-token' }));
    const base = { flow: 'login', loginUrl: 'https://raw.test/login', loginBody: '{}' };

    expect(await accessToken(profile('login-raw', { ...base, loginUrl: 'https://raw.test/login' }), raw.host)).toBe('raw-token');
    expect(await accessToken(profile('login-json', { ...base, loginUrl: 'https://json.test/login' }), json.host)).toBe('json-token');
  });

  it('отклоняет невалидный loginBody до запроса', async () => {
    const { host, calls } = createHost(() => ok({ token: 'x' }));
    const p = profile('login-bad-json', {
      flow: 'login',
      loginUrl: 'https://auth.test/login',
      loginBody: '{oops',
    });

    await expect(accessToken(p, host)).rejects.toThrow(/valid JSON/);
    expect(calls).toHaveLength(0);
  });

  it('отклоняет ответ без токена по tokenPath', async () => {
    const { host } = createHost(() => ok({ data: { token: '' } }));
    const p = profile('login-bad-path', {
      flow: 'login',
      loginUrl: 'https://auth.test/login',
      loginBody: '{}',
      tokenPath: 'data.token',
    });

    await expect(accessToken(p, host)).rejects.toThrow(/tokenPath/);
  });
});

describe('accessToken: URL security', () => {
  const unsafeCases: [string, Record<string, string>][] = [
    ['http tokenUrl', { flow: 'client_credentials', tokenUrl: 'http://auth.test/token', clientId: 'c' }],
    ['http authorizationUrl', {
      flow: 'pkce',
      tokenUrl: 'https://auth.test/token',
      authorizationUrl: 'http://auth.test/authorize',
      clientId: 'c',
    }],
    ['http issuer', { flow: 'client_credentials', issuer: 'http://auth.test', clientId: 'c' }],
    ['url с credentials', { flow: 'client_credentials', tokenUrl: 'https://u:p@auth.test/token', clientId: 'c' }],
    ['javascript URL', { flow: 'client_credentials', tokenUrl: 'javascript:alert(1)', clientId: 'c' }],
    ['http redirectUri', {
      flow: 'pkce',
      tokenUrl: 'https://auth.test/token',
      authorizationUrl: 'https://auth.test/authorize',
      redirectUri: 'http://evil.test/callback',
      clientId: 'c',
    }],
    ['http localhost redirectUri', {
      flow: 'pkce',
      tokenUrl: 'https://auth.test/token',
      authorizationUrl: 'https://auth.test/authorize',
      redirectUri: 'http://localhost:4173/callback',
      clientId: 'c',
    }],
    ['http loginUrl', { flow: 'login', loginUrl: 'http://auth.test/login', loginBody: '{}' }],
    ['http refreshUrl', {
      flow: 'login',
      loginUrl: 'https://auth.test/login',
      loginBody: '{}',
      refreshUrl: 'http://auth.test/refresh',
    }],
  ];
  it.each(unsafeCases)('отклоняет %s до сетевого запроса', async (name, values) => {
    const { host, calls } = createHost(() => ok({ access_token: 'should-not-happen' }));
    const p = profile(`unsafe-${name}`, values);

    await expect(accessToken(p, host)).rejects.toThrow(/HTTPS|credentials|valid URL/);
    expect(calls).toHaveLength(0);
  });

  it('отклоняет HTTP-ответ token endpoint', async () => {
    const { host } = createHost(() => ({
      ok: true,
      status: 400,
      statusText: 'Bad Request',
      headers: {},
      body: '{"error":"invalid_client"}',
      truncated: false,
      durationMs: 1,
    }));
    const p = profile('cc-http-error', {
      flow: 'client_credentials',
      tokenUrl: 'https://auth.test/token',
      clientId: 'c',
    });

    await expect(accessToken(p, host)).rejects.toThrow(/HTTP 400/);
  });
});
