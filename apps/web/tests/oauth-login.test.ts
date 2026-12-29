import { describe, expect, it } from 'vitest';
import { oauthCallbackHtml } from '../oauth-callback';
import { WEB_OAUTH_CALLBACK_PATH, oauthLoginWeb, type OAuthLoginEnv, type OAuthPopup } from '../src/oauth-login';

const ORIGIN = 'http://127.0.0.1:5173';
const REDIRECT = 'http://127.0.0.1:43821/callback';
const AUTHORIZE = `https://id.example.test/authorize?response_type=code&client_id=web&redirect_uri=${encodeURIComponent(
  REDIRECT,
)}&state=s3cr3t`;
const CALLBACK = `${ORIGIN}${WEB_OAUTH_CALLBACK_PATH}?code=abc&state=s3cr3t`;

function setup(overrides: Partial<OAuthLoginEnv> = {}) {
  let listener: ((data: unknown, origin: string, source: unknown) => void) | undefined;
  let timeoutFn: (() => void) | undefined;
  let pollFn: (() => void) | undefined;
  const opened: string[] = [];
  const popup: OAuthPopup & { closed: boolean } = {
    closed: false,
    close() {
      this.closed = true;
    },
  };
  const env: OAuthLoginEnv = {
    origin: ORIGIN,
    openPopup: (url) => {
      opened.push(url);
      return popup;
    },
    prompt: () => null,
    onMessage: (handler) => {
      listener = handler;
      return () => {
        listener = undefined;
      };
    },
    setTimeout: (fn) => {
      timeoutFn = fn;
      return 1;
    },
    clearTimeout: () => {
      timeoutFn = undefined;
    },
    setInterval: (fn) => {
      pollFn = fn;
      return 2;
    },
    clearInterval: () => {
      pollFn = undefined;
    },
    ...overrides,
  };
  return {
    env,
    popup,
    opened,
    emit: (data: unknown, origin = ORIGIN, source: unknown = popup) => listener?.(data, origin, source),
    hasListener: () => listener !== undefined,
    timeout: () => timeoutFn?.(),
    poll: () => pollFn?.(),
  };
}

describe('oauthLoginWeb', () => {
  it('переписывает redirect_uri на same-origin callback и принимает только свой origin, окно и state', async () => {
    const state = setup();
    const login = oauthLoginWeb(AUTHORIZE, REDIRECT, state.env);
    const target = new URL(state.opened[0]);
    expect(target.searchParams.get('redirect_uri')).toBe(`${ORIGIN}${WEB_OAUTH_CALLBACK_PATH}`);
    expect(target.searchParams.get('state')).toBe('s3cr3t');

    state.emit({ type: 'qapi:oauth-callback', href: CALLBACK }, 'https://evil.example.test');
    state.emit({ type: 'qapi:oauth-callback', href: CALLBACK }, ORIGIN, {});
    state.emit({ type: 'qapi:oauth-callback', href: CALLBACK.replace('s3cr3t', 'other') });
    await Promise.resolve();
    expect(state.hasListener()).toBe(true);

    state.emit({ type: 'qapi:oauth-callback', href: CALLBACK });
    await expect(login).resolves.toBe(CALLBACK);
    expect(state.popup.closed).toBe(true);
    expect(state.hasListener()).toBe(false);
  });

  it('отклоняет не-HTTPS URL и чужой redirect_uri', async () => {
    const state = setup();
    await expect(oauthLoginWeb('http://id.example.test/authorize?state=s', REDIRECT, state.env)).rejects.toThrow();
    await expect(
      oauthLoginWeb(AUTHORIZE.replace(encodeURIComponent(REDIRECT), encodeURIComponent('https://evil.example/cb')), REDIRECT, state.env),
    ).rejects.toThrow();
    expect(state.opened).toHaveLength(0);
  });

  it('при заблокированном popup принимает вставленный callback только своего origin и state', async () => {
    const prompt = setup({ openPopup: () => null, prompt: () => ` ${CALLBACK} ` });
    await expect(oauthLoginWeb(AUTHORIZE, REDIRECT, prompt.env)).resolves.toBe(CALLBACK);

    const evil = setup({ openPopup: () => null, prompt: () => 'https://evil.example/__oauth/callback?state=s3cr3t' });
    await expect(oauthLoginWeb(AUTHORIZE, REDIRECT, evil.env)).rejects.toThrow(/did not match/i);
  });

  it('закрытие popup и таймаут завершают ожидание и снимают слушатель', async () => {
    const cancelled = setup();
    const cancelledLogin = oauthLoginWeb(AUTHORIZE, REDIRECT, cancelled.env);
    const cancelledAssertion = expect(cancelledLogin).rejects.toThrow(/cancelled/i);
    cancelled.popup.closed = true;
    cancelled.poll();
    await cancelledAssertion;
    expect(cancelled.hasListener()).toBe(false);

    const timedOut = setup();
    const timedOutLogin = oauthLoginWeb(AUTHORIZE, REDIRECT, timedOut.env);
    const timedOutAssertion = expect(timedOutLogin).rejects.toThrow(/timed out/i);
    timedOut.timeout();
    await timedOutAssertion;
    expect(timedOut.hasListener()).toBe(false);
    expect(timedOut.popup.closed).toBe(true);
  });
});

describe('oauthCallbackHtml', () => {
  it('пересылает callback только opener того же origin с exact targetOrigin', () => {
    const html = oauthCallbackHtml('n0nce');
    expect(html).toContain("opener.location.origin === window.location.origin");
    expect(html).toContain('window.location.origin');
    expect(html).not.toContain('*');
    expect(html).not.toContain('code=');
  });
});
