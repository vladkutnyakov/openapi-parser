import type { PluginContext } from '@openapi-parser/core';
import { getHost, type HostRequest, type HostRequestResult } from '../host';

type MaybePromise<T> = T | Promise<T>;

/**
 * Преобразование запроса перед отправкой. Вернуть новый объект или изменить
 * переданный и вернуть `undefined`.
 */
export type RequestBefore = (
  request: HostRequest,
  sessionSource?: string,
) => MaybePromise<HostRequest | void>;

/**
 * Преобразование ответа после отправки. Второй аргумент — запрос в том виде,
 * в котором он ушёл в оболочку.
 */
export type RequestAfter = (
  result: HostRequestResult,
  request: HostRequest,
  sessionSource?: string,
) => MaybePromise<HostRequestResult | void>;

/** Запрос Try it или плагина; `sessionSource` в оболочку отдельным аргументом. */
export interface RequestInput extends HostRequest {
  sessionSource?: string;
}

export interface RequestService {
  before(fn: RequestBefore): () => void;
  after(fn: RequestAfter): () => void;
  send(req: RequestInput, sessionSource?: string): Promise<HostRequestResult>;
}

interface TransformEntry<T> {
  fn: T;
}

const beforeTransforms: TransformEntry<RequestBefore>[] = [];
const afterTransforms: TransformEntry<RequestAfter>[] = [];

function cloneHeaders(headers: unknown): Record<string, string> {
  if (typeof headers !== 'object' || headers === null || Array.isArray(headers)) return {};
  const copy: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === 'string') copy[name] = value;
  }
  return copy;
}

function cloneRequest(request: HostRequest): HostRequest {
  const copy: HostRequest = {
    url: request.url,
    method: request.method,
    headers: cloneHeaders(request.headers),
  };
  if (request.body !== undefined) copy.body = request.body;
  return copy;
}

function requestFrom(value: unknown, fallback: HostRequest): HostRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const next = cloneRequest(fallback);
  const source = value as Record<string, unknown>;
  if (typeof source.url === 'string') next.url = source.url;
  if (typeof source.method === 'string') next.method = source.method;
  if (typeof source.headers === 'object' && source.headers !== null && !Array.isArray(source.headers)) {
    next.headers = cloneHeaders(source.headers);
  }
  if ('body' in source) {
    if (typeof source.body === 'string') next.body = source.body;
    else delete next.body;
  }
  return next;
}

function cloneResult(result: HostRequestResult): HostRequestResult {
  if (result.ok) {
    return { ...result, headers: { ...result.headers } };
  }
  return result.params ? { ...result, params: { ...result.params } } : { ...result };
}

function resultFrom(value: unknown): HostRequestResult | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (typeof source.ok !== 'boolean') return null;
  if (source.ok) {
    if (
      typeof source.status !== 'number' ||
      typeof source.statusText !== 'string' ||
      typeof source.body !== 'string' ||
      typeof source.truncated !== 'boolean' ||
      typeof source.durationMs !== 'number'
    ) {
      return null;
    }
    return cloneResult({
      ok: true,
      status: source.status,
      statusText: source.statusText,
      headers: cloneHeaders(source.headers),
      body: source.body,
      truncated: source.truncated,
      durationMs: source.durationMs,
    });
  }
  if (typeof source.code !== 'string') return null;
  const rawParams = source.params;
  const params =
    typeof rawParams === 'object' && rawParams !== null && !Array.isArray(rawParams)
      ? Object.fromEntries(
          Object.entries(rawParams).filter(
            (entry): entry is [string, string | number] =>
              typeof entry[1] === 'string' || typeof entry[1] === 'number',
          ),
        )
      : undefined;
  return cloneResult({
    ok: false,
    code: source.code as Extract<HostRequestResult, { ok: false }>['code'],
    ...(params ? { params } : {}),
  });
}

// Сравниваем и относительные адреса через URL: //host и обратные косые
// черты браузер может интерпретировать как смену сервера.
function sameDestination(a: string, b: string): boolean {
  try {
    const base = 'https://relative.invalid/';
    return new URL(a, base).origin === new URL(b, base).origin;
  } catch {
    return false;
  }
}

function registerTransform<T>(
  list: TransformEntry<T>[],
  fn: T,
  ctx: PluginContext,
): () => void {
  if (typeof fn !== 'function') {
    throw new TypeError('Request transform must be a function');
  }
  const entry: TransformEntry<T> = { fn };
  const remove = () => {
    const index = list.indexOf(entry);
    if (index >= 0) list.splice(index, 1);
  };
  return ctx.effect(() => {
    list.push(entry);
    return remove;
  });
}

/**
 * Сервис `request` для плагина. Регистрации живут в общем конвейере отправки
 * и снимаются вместе с плагином через `ctx.effect`; `send` использует его же,
 * поэтому Try it и плагины проходят через одни и те же преобразования.
 */
export function requestService(ctx: PluginContext): RequestService {
  return {
    before(fn) {
      return registerTransform(beforeTransforms, fn, ctx);
    },
    after(fn) {
      return registerTransform(afterTransforms, fn, ctx);
    },
    send(req, sessionSource) {
      return sendRequest(req, sessionSource);
    },
  };
}

/**
 * Отправляет запрос через конвейер плагинов и мост оболочки.
 *
 * Ошибка или исключение отдельного преобразования изолированы: запрос уходит
 * дальше без его результата, остальные плагины продолжают работать.
 *
 * Если запрос идёт с неявной сессией оболочки (`sessionSource`), назначение
 * (origin) менять нельзя: иначе плагин увёл бы аутентифицированный запрос на
 * чужой хост. Остальные поля запроса менять по-прежнему можно.
 */
export async function sendRequest(
  req: RequestInput,
  sessionSource?: string,
): Promise<HostRequestResult> {
  const { sessionSource: embedded, ...hostRequest } = req;
  const source = sessionSource !== undefined ? sessionSource : embedded;
  const session = typeof source === 'string' && source ? source : undefined;

  let current = hostRequest;
  const originalUrl = current.url;
  let lastAllowedUrl = current.url;

  for (const entry of [...beforeTransforms]) {
    const candidate = cloneRequest(current);
    let next: HostRequest | null;
    try {
      const transformed = await entry.fn(candidate, session);
      next = requestFrom(transformed ?? candidate, current);
    } catch {
      continue;
    }
    if (!next) continue;

    if (session) {
      const allowed = sameDestination(originalUrl, next.url) ? next.url : lastAllowedUrl;
      next.url = allowed;
      lastAllowedUrl = allowed;
    }
    current = next;
  }

  const host = getHost();
  if (!host.sendRequest) {
    throw new Error('Host bridge does not support sending requests');
  }

  let response: HostRequestResult;
  try {
    const outgoing = cloneRequest(current);
    response = session
      ? await host.sendRequest(outgoing, session)
      : await host.sendRequest(outgoing);
  } catch (error) {
    response = {
      ok: false,
      code: 'request.network',
      params: { message: error instanceof Error ? error.message : String(error) },
    };
  }

  let result = response;
  for (const entry of [...afterTransforms]) {
    const candidate = cloneResult(result);
    try {
      const transformed = await entry.fn(candidate, cloneRequest(current), session);
      const next = resultFrom(transformed ?? candidate);
      if (next) result = next;
    } catch {
      // сбой одного after-преобразования не отменяет ответ
    }
  }
  return result;
}
