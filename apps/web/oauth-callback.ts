import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { WEB_OAUTH_CALLBACK_PATH } from './src/oauth-login.ts';

/**
 * Выделенный same-origin callback для веб-версии. Страница ничего не показывает
 * из query и не пересылает URL куда попало: только opener'у того же origin через
 * exact targetOrigin. Чужой opener (или iframe) ответа не получает.
 */
export function oauthCallbackHtml(nonce: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Qapi</title>
  </head>
  <body>
    <p>Authentication complete. You can close this window.</p>
    <script nonce="${nonce}">
      (() => {
        const opener = window.opener;
        if (!opener) return;
        const sameOrigin = (() => {
          try {
            return opener.location.origin === window.location.origin;
          } catch {
            return false;
          }
        })();
        if (!sameOrigin) return;
        opener.postMessage(
          { type: 'qapi:oauth-callback', href: window.location.href },
          window.location.origin,
        );
      })();
    </script>
  </body>
</html>`;
}

export function handleOAuthCallback(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== 'GET') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Method Not Allowed');
    return;
  }
  const nonce = randomBytes(16).toString('base64');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  });
  res.end(oauthCallbackHtml(nonce));
}

export { WEB_OAUTH_CALLBACK_PATH };
