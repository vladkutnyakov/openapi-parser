import { technicalError, type ErrorParams, type RequestErrorCode, type SpecErrorCode } from '@vladkutnyakov/qapi-core';
import type { HostBridge, HostRequest, HostRequestResult, PickedFile, RequestFile, SpecLoadResult } from '@vladkutnyakov/qapi-plugin-sdk/host';
import { streamPost } from '@vladkutnyakov/qapi-plugin-sdk/stream-post';
import { oauthLoginWeb, WEB_OAUTH_CALLBACK_PATH } from './oauth-login';

function downloadBlob(suggestedName: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = suggestedName;
  link.style.position = 'fixed';
  link.style.left = '-9999px';
  document.body.append(link);
  link.click();
  link.remove();
  // отзыв сразу после click() успевает отменить ещё не начавшуюся загрузку
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Реализация хоста для веб-версии: спеку грузит через middleware /__spec дев-сервера,
 * состояние держит в localStorage.
 */
export function createWebHost(): HostBridge {
  return {
    kind: 'web',

    // navigator.language бывает 'ru-RU', 'ru', 'en-GB' — приводим к нашим двум
    locale: navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en',

    oauthRedirectUri: window.location.origin + WEB_OAUTH_CALLBACK_PATH,
    oauthLogin(url: string, redirectUri: string): Promise<string> {
      return oauthLoginWeb(url, redirectUri, {
        origin: location.origin,
        openPopup: (target) =>
          window.open(target, 'qapi-oauth', 'popup=yes,width=520,height=680'),
        prompt: (message, defaultValue) => window.prompt(message, defaultValue),
        onMessage: (handler) => {
          const listener = (event: MessageEvent) => handler(event.data, event.origin, event.source);
          window.addEventListener('message', listener);
          return () => window.removeEventListener('message', listener);
        },
        setTimeout: (fn, ms) => window.setTimeout(fn, ms),
        clearTimeout: (id) => window.clearTimeout(id as number),
        setInterval: (fn, ms) => window.setInterval(fn, ms),
        clearInterval: (id) => window.clearInterval(id as number),
      });
    },

    async loadSpec(source: string, signal?: AbortSignal): Promise<SpecLoadResult> {
      try {
        const res = await fetch(`/__spec?source=${encodeURIComponent(source)}`, { signal });
        // не res.json(): при 304/HTML-фоллбэке тело не JSON, и разбор упал бы
        // невнятным «Unexpected token '<'» вместо статуса ответа
        const raw = await res.text();
        let data: unknown;
        try {
          data = JSON.parse(raw);
        } catch {
          return {
            ok: false,
            // статус и statusText приходят от сервера — едут параметрами как есть
            ...(res.ok
              ? { code: 'source.notJsonResponse' as const }
              : {
                  code: 'source.httpError' as const,
                  params: { status: res.status, statusText: res.statusText },
                }),
          };
        }
        if (!res.ok) {
          const body = data as Partial<SpecLoadResult>;
          return {
            ok: false,
            code: body?.code ?? 'source.httpError',
            params: body?.params ?? { status: res.status, statusText: res.statusText },
            needsAuth: body?.needsAuth,
            loginUrl: body?.loginUrl,
            origin: body?.origin,
          };
        }
        return { ok: true, spec: data };
      } catch (e) {
        // отменённый fetch бросает — без этой ветки смена источника выглядела бы
        // техническим сбоем с сырым «The user aborted a request»
        if (signal?.aborted) return { ok: false, code: 'source.aborted' };
        return { ok: false, ...technicalError(e) };
      }
    },

    async saveAuthCookie(origin: string, cookie: string) {
      try {
        const res = await fetch('/__spec/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin, cookie }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            code?: SpecErrorCode;
            params?: ErrorParams;
          } | null;
          return { ok: false, code: body?.code ?? 'source.cookieSaveFailed', params: body?.params };
        }
        return { ok: true };
      } catch (e) {
        return { ok: false, ...technicalError(e) };
      }
    },

    async sendRequest(req: HostRequest): Promise<HostRequestResult> {
      // относительный servers[0].url резолвится от страницы: сам по себе он никуда не ведёт
      const url = new URL(req.url, location.origin).toString();
      try {
        const res = await fetch('/__request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...req, url }),
          ...(req.omitCookies ? { credentials: 'omit' as const } : {}),
        });
        // не res.json(): при неожиданном статусе тело может быть не JSON
        let data: { ok?: boolean; code?: RequestErrorCode; params?: ErrorParams };
        try {
          data = JSON.parse(await res.text());
        } catch {
          return {
            ok: false,
            code: 'request.network',
            params: { message: `HTTP ${res.status} ${res.statusText}` },
          };
        }
        if (data.ok) return data as HostRequestResult;
        return { ok: false, code: data.code ?? 'request.network', params: data.params };
      } catch (e) {
        return { ok: false, code: 'request.network', params: { message: e instanceof Error ? e.message : String(e) } };
      }
    },

    streamPost,

    async copyText(text: string) {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // clipboard может быть недоступен (не-secure context) — молча игнорируем
      }
    },

    openExternal(url: string) {
      window.open(url, '_blank', 'noopener,noreferrer');
    },

    pickTextFile(): Promise<PickedFile | null> {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.js,.mjs,.txt,text/javascript';
        // не display:none — скрытый так input в ряде браузеров игнорирует
        // программный click(), и диалог молча не открывается
        input.style.position = 'fixed';
        input.style.left = '-9999px';

        // отмена в старых движках события cancel не даёт — тогда input просто
        // останется висеть в DOM до перезагрузки, а промис не разрешится.
        // Это лучше ложного null: по нему UI решил бы, что пользователь отказался
        const done = (value: PickedFile | null) => {
          input.remove();
          resolve(value);
        };

        input.addEventListener('cancel', () => done(null));
        input.addEventListener('change', () => {
          const file = input.files?.[0];
          if (!file) return done(null);
          file
            .text()
            .then((text) => done({ name: file.name, text }))
            .catch(() => done(null));
        });

        document.body.append(input);
        input.click();
      });
    },

    pickFile(): Promise<RequestFile | null> {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.style.position = 'fixed';
        input.style.left = '-9999px';
        const done = (value: RequestFile | null) => {
          input.remove();
          resolve(value);
        };
        input.addEventListener('cancel', () => done(null));
        input.addEventListener('change', () => {
          const file = input.files?.[0];
          if (!file) return done(null);
          const reader = new FileReader();
          reader.onerror = () => done(null);
          reader.onload = () => {
            const result = typeof reader.result === 'string' ? reader.result : '';
            const comma = result.indexOf(',');
            done({
              name: file.name,
              type: file.type,
              data: comma >= 0 ? result.slice(comma + 1) : '',
            });
          };
          reader.readAsDataURL(file);
        });
        document.body.append(input);
        input.click();
      });
    },

    async saveTextFile(suggestedName: string, text: string) {
      downloadBlob(suggestedName, new Blob([text], { type: 'text/javascript' }));
    },

    async saveFile(suggestedName: string, data: string, mime: string) {
      const binary = atob(data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      downloadBlob(suggestedName, new Blob([bytes], { type: mime || 'application/octet-stream' }));
    },

    storage: {
      get(key) {
        try {
          return localStorage.getItem(key);
        } catch {
          // недоступный localStorage — не критично
          return null;
        }
      },
      set(key, value) {
        try {
          localStorage.setItem(key, value);
        } catch {
          // недоступный localStorage — не критично
        }
      },
    },
  };
}
