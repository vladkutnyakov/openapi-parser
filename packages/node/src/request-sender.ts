import type { ErrorParams, RequestErrorCode } from '@vladkutnyakov/qapi-core/errors';
import { guessMimeType, hasAttachment, isLikelyText, isTextualContentType, responseFile, type RequestFile, type RequestMultipartPart } from '@vladkutnyakov/qapi-core';

/**
 * Отправка запроса на целевой сервер (Try it). Живёт в пакете node, а не в оболочке:
 * нужна и дев-серверу Vite, и тестам без поднятия сети — fetch внедряется.
 *
 * Импорт идёт через подпуть ядра: package exports указывает прямо на .ts-файл,
 * поэтому vite.config.ts загружает цепочку в strip-only режиме без баррелей.
 */

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** Лимит ответа: чужой эндпоинт может отдать гигабайт, а показать его всё равно нечем. */
export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Статический список методов. Record, а не Set: ключи известны на этапе компиляции. */
const METHODS: Record<string, true> = {
  GET: true,
  POST: true,
  PUT: true,
  PATCH: true,
  DELETE: true,
  HEAD: true,
  OPTIONS: true,
};

export interface HttpRequestInput {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  multipart?: RequestMultipartPart[];
  /** Не подставлять сохранённую куку origin (явный заголовок Cookie остаётся). */
  omitCookies?: boolean;
}

export interface HttpRequestDeps {
  fetch?: typeof fetch;
  /** Кука для origin, если она сохранена пользователем (в вебе — Map дев-сервера). */
  getCookie?(origin: string): string | undefined | PromiseLike<string | undefined>;
  timeoutMs?: number;
  maxBodyBytes?: number;
}

export type HttpRequestOutcome =
  | {
      ok: true;
      status: number;
      statusText: string;
      headers: Record<string, string>;
      body: string;
      /** Ответ-файл: бинарное тело или вложение Content-Disposition. */
      file?: RequestFile;
      truncated: boolean;
      durationMs: number;
    }
  | { ok: false; code: RequestErrorCode; params?: ErrorParams };

export async function sendHttpRequest(
  input: HttpRequestInput,
  deps: HttpRequestDeps = {},
): Promise<HttpRequestOutcome> {
  const target = safeUrl(input.url);
  const method = input.method.toUpperCase();
  if (!target || !METHODS[method]) return { ok: false, code: 'request.badRequest' };

  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const maxBodyBytes = deps.maxBodyBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  const headers: Record<string, string> = { ...(input.headers ?? {}) };
  const hasCookie = Object.keys(headers).some((name) => name.toLowerCase() === 'cookie');
  const cookie = input.omitCookies ? undefined : await deps.getCookie?.(target.origin);
  if (cookie && !hasCookie) headers.cookie = cookie;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();

  try {
    const init: RequestInit = { method, headers, redirect: 'manual', signal: controller.signal };
    // тело у GET/HEAD запрещено самим fetch — не даём ему бросить на входной ошибке
    if (method !== 'GET' && method !== 'HEAD' && input.multipart?.length) {
      const form = new FormData();
      for (const part of input.multipart) {
        if (!part.name) continue;
        if (part.file) {
          const bytes = Buffer.from(part.file.data, 'base64');
          const type = part.file.type || guessMimeType(part.file.name);
          form.append(part.name, new Blob([bytes], { type }), part.file.name || 'file');
        } else {
          form.append(part.name, part.value ?? '');
        }
      }
      // boundary добавляет сам fetch; ручной multipart/form-data без него сервер не разберёт
      for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === 'content-type') delete headers[name];
      }
      init.body = form;
    } else if (input.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      init.body = input.body;
    }

    const res = await doFetch(target.toString(), init);
    // тело тоже под таймаутом: сервер может отдать заголовки и замолчать
    const raw = typeof res.arrayBuffer === 'function'
      ? new Uint8Array(await race(res.arrayBuffer(), controller.signal))
      : new TextEncoder().encode(await race(res.text(), controller.signal));
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, name) => (responseHeaders[name] = value));
    const bytes = raw.length > maxBodyBytes ? raw.subarray(0, maxBodyBytes) : raw;
    const truncated = raw.length > maxBodyBytes;
    const contentType = Object.entries(responseHeaders)
      .find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
    const textual = contentType.trim() ? isTextualContentType(contentType) : isLikelyText(bytes);
    const binary = !textual;
    // Обрезанный файл нельзя предлагать как готовый: пользователь получил бы битые данные.
    const file = !truncated && (binary || hasAttachment(responseHeaders))
      ? responseFile(bytes, contentType, responseHeaders, target.toString())
      : undefined;

    return {
      ok: true,
      status: res.status,
      statusText: res.statusText,
      headers: responseHeaders,
      body: binary ? '' : new TextDecoder().decode(bytes),
      ...(file ? { file } : {}),
      truncated,
      durationMs: Date.now() - started,
    };
  } catch (e) {
    // отмену отличаем от прочих сбоев: у неё есть внятная причина, а у остальных —
    // сообщение движка, которое перевести нельзя
    if (controller.signal.aborted) {
      return { ok: false, code: 'request.timeout', params: { seconds: Math.round(timeoutMs / 1000) } };
    }
    return {
      ok: false,
      code: 'request.network',
      params: { message: e instanceof Error ? e.message : String(e) },
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Только http(s) и без встроенных учётных данных: иначе fetch ушёл бы куда угодно. */
function safeUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (url.username || url.password) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

/** Промис против сигнала отмены: сам text() про отмену не знает. */
function race<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  let onAbort: () => void;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    }),
  ]).finally(() => signal.removeEventListener('abort', onAbort));
}
