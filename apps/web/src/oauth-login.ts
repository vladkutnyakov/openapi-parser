export const WEB_OAUTH_CALLBACK_PATH = '/__oauth/callback';
const CALLBACK_MESSAGE_TYPE = 'qapi:oauth-callback';
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const POLL_MS = 400;

export interface OAuthPopup {
  readonly closed: boolean;
  close(): void;
}

export interface OAuthLoginEnv {
  origin: string;
  openPopup(url: string): OAuthPopup | null;
  prompt(message: string, defaultValue?: string): string | null;
  onMessage(handler: (data: unknown, origin: string, source: unknown) => void): () => void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
  timeoutMs?: number;
}

interface ParsedAuthorize {
  url: URL;
  state: string;
}

function parseAuthorizeUrl(authorizeUrl: string, redirectUri: string, origin: string): ParsedAuthorize {
  let url: URL;
  try {
    url = new URL(authorizeUrl);
  } catch {
    throw new Error('OAuth authorize URL is invalid');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('OAuth authorize URL must be HTTPS');
  }
  const redirects = url.searchParams.getAll('redirect_uri');
  if (redirects.length !== 1 || redirects[0] !== redirectUri) {
    throw new Error('OAuth redirect URI does not match');
  }
  const states = url.searchParams.getAll('state');
  if (states.length !== 1 || !states[0]) {
    throw new Error('OAuth authorize URL is missing state');
  }
  let sameOrigin: URL;
  try {
    sameOrigin = new URL(WEB_OAUTH_CALLBACK_PATH, origin);
  } catch {
    throw new Error('OAuth web origin is invalid');
  }
  if (sameOrigin.origin !== origin) {
    throw new Error('OAuth web origin is invalid');
  }
  return { url, state: states[0] };
}

/**
 * Веб-версия не может слушать loopback-порт: OAuth идёт через popup на тот же
 * origin с выделенным callback-маршрутом. Если popup заблокирован, пользователь
 * вставляет полный callback URL вручную. Callback принимается только с нашего
 * origin, от открытого нами окна и с ожидаемым state.
 */
export function oauthLoginWeb(
  authorizeUrl: string,
  redirectUri: string,
  env: OAuthLoginEnv,
): Promise<string> {
  let parsed: ParsedAuthorize;
  try {
    parsed = parseAuthorizeUrl(authorizeUrl, redirectUri, env.origin);
  } catch (e) {
    return Promise.reject(e);
  }

  const timeoutMs = env.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new Error('OAuth timeout is invalid'));
  }

  const callbackOrigin = env.origin;
  const target = new URL(parsed.url.href);
  target.searchParams.set('redirect_uri', `${callbackOrigin}${WEB_OAUTH_CALLBACK_PATH}`);

  const matchCallback = (value: string): string | undefined => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return;
    }
    if (url.origin !== callbackOrigin || url.pathname !== WEB_OAUTH_CALLBACK_PATH) return;
    const states = url.searchParams.getAll('state');
    if (states.length !== 1 || states[0] !== parsed.state) return;
    return url.href;
  };

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let popup: OAuthPopup | null = null;
    let offMessage: (() => void) | undefined;
    let timer: unknown;
    let poll: unknown;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      offMessage?.();
      env.clearTimeout(timer);
      env.clearInterval(poll);
      try {
        popup?.close();
      } catch {
        // окно могло уже закрыться или быть недоступно
      }
      fn();
    };
    const succeed = (href: string) => finish(() => resolve(href));
    const fail = (message: string) => finish(() => reject(new Error(message)));

    try {
      popup = env.openPopup(target.href);
    } catch {
      popup = null;
    }

    if (!popup) {
      let pasted: string | null = null;
      try {
        pasted = env.prompt(
          'Popup was blocked. Open the sign-in URL, then paste the full callback URL here:',
          target.href,
        );
      } catch {
        pasted = null;
      }
      if (!pasted?.trim()) return fail('OAuth login was cancelled');
      const href = matchCallback(pasted.trim());
      if (!href) return fail('OAuth callback did not match this login');
      return succeed(href);
    }

    const activePopup = popup;
    offMessage = env.onMessage((data, origin, source) => {
      if (origin !== callbackOrigin || source !== activePopup) return;
      if (!data || typeof data !== 'object') return;
      const message = data as { type?: unknown; href?: unknown };
      if (message.type !== CALLBACK_MESSAGE_TYPE || typeof message.href !== 'string') return;
      const href = matchCallback(message.href);
      if (href) succeed(href);
    });

    timer = env.setTimeout(() => fail('OAuth login timed out'), timeoutMs);
    poll = env.setInterval(() => {
      if (activePopup.closed) fail('OAuth login was cancelled');
    }, POLL_MS);
  });
}
