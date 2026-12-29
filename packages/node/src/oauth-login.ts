import { spawn } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';

/**
 * Loopback-редирект OAuth для десктопных оболочек. Сервер слушает только
 * 127.0.0.1:43821 и только /callback, сверяет state и возвращает полный
 * callback URL вызывающей стороне. Ни URL, ни query, ни code/state не логируются.
 */

export const LOOPBACK_REDIRECT_URI = 'http://127.0.0.1:43821/callback';

const LOOPBACK_HOST = '127.0.0.1';
const LOOPBACK_PORT = 43821;
const CALLBACK_PATH = '/callback';
const DEFAULT_TIMEOUT_MS = 5 * 60_000;

export interface OAuthLoginOptions {
  /** Лимит ожидания callback, после которого сервер закрывается. */
  timeoutMs?: number;
  /** Подменяемо в тестах; вызывается только после успешного bind. */
  openBrowser?(url: string): void | Promise<void>;
}

function parseAuthorizeUrl(authorizeUrl: string, redirectUri: string): string {
  if (redirectUri !== LOOPBACK_REDIRECT_URI) {
    throw new Error('OAuth redirect URI is not supported');
  }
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
  if (redirects.length !== 1 || redirects[0] !== LOOPBACK_REDIRECT_URI) {
    throw new Error('OAuth redirect URI does not match');
  }
  const states = url.searchParams.getAll('state');
  if (states.length !== 1 || !states[0]) {
    throw new Error('OAuth authorize URL is missing state');
  }
  return states[0];
}

function openInSystemBrowser(url: string): Promise<void> {
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    child.once('error', () => reject(new Error('OAuth browser could not be opened')));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function respond(
  res: ServerResponse,
  status: number,
  body: string,
  contentType: string,
  onFlushed?: () => void,
): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'",
    Connection: 'close',
  });
  res.end(body, onFlushed);
}

/**
 * Открывает authorize URL в браузере и ждёт callback на фиксированном loopback.
 * Браузер открывается только после bind; таймаут и любой исход закрывают сервер.
 */
export function oauthLogin(
  authorizeUrl: string,
  redirectUri: string = LOOPBACK_REDIRECT_URI,
  options: OAuthLoginOptions = {},
): Promise<string> {
  let state: string;
  try {
    state = parseAuthorizeUrl(authorizeUrl, redirectUri);
  } catch (e) {
    return Promise.reject(e);
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new Error('OAuth timeout is invalid'));
  }
  const openBrowser = options.openBrowser ?? openInSystemBrowser;

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (server.listening) {
        server.close();
        server.closeAllConnections?.();
      }
      fn();
    };
    const fail = (message: string) => finish(() => reject(new Error(message)));
    const succeed = (href: string) => finish(() => resolve(href));

    const server = createServer((req, res) => {
      if (settled) {
        res.statusCode = 404;
        res.end();
        return;
      }
      if (req.method !== 'GET') {
        respond(res, 405, 'Method Not Allowed', 'text/plain; charset=utf-8');
        return;
      }
      let target: URL;
      try {
        target = new URL(req.url ?? '/', 'http://127.0.0.1');
      } catch {
        respond(res, 400, 'Bad Request', 'text/plain; charset=utf-8');
        return;
      }
      if (target.pathname !== CALLBACK_PATH) {
        respond(res, 404, 'Not Found', 'text/plain; charset=utf-8');
        return;
      }
      if (target.searchParams.get('state') !== state) {
        respond(res, 400, 'Bad Request', 'text/plain; charset=utf-8');
        return;
      }

      // Собираем callback на фиксированном адресе: абсолютная строка запроса
      // не должна подменять host в возвращаемом URL.
      const callback = new URL(LOOPBACK_REDIRECT_URI);
      callback.search = target.search;

      respond(
        res,
        200,
        '<!doctype html><meta charset="utf-8"><title>Qapi</title><p>Authentication complete. You can close this window.</p>',
        'text/html; charset=utf-8',
        () => succeed(callback.href),
      );
    });

    server.on('error', () => fail('OAuth loopback server failed'));
    server.listen(LOOPBACK_PORT, LOOPBACK_HOST, () => {
      if (settled) {
        server.close();
        return;
      }
      timer = setTimeout(() => fail('OAuth login timed out'), timeoutMs);
      Promise.resolve()
        .then(() => openBrowser(authorizeUrl))
        .catch(() => fail('OAuth browser could not be opened'));
    });
  });
}
