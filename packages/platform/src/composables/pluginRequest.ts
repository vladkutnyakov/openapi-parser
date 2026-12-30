import type { PluginContext } from '@vladkutnyakov/qapi-plugin-runtime';
import type { HostRequest, HostRequestResult, RequestBefore, RequestAfter, RequestInput, RequestService } from '@vladkutnyakov/qapi-plugin-sdk';
import type { RequestFile, RequestMultipartPart } from '@vladkutnyakov/qapi-core';
import { getHost } from '../host';
import { authorize } from '../auth';
import type { RequestAuth } from '@vladkutnyakov/qapi-plugin-sdk';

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

function cloneMultipart(parts: unknown): RequestMultipartPart[] | undefined {
  if (!Array.isArray(parts)) return undefined;
  const out: RequestMultipartPart[] = [];
  for (const raw of parts) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    const part = raw as Record<string, unknown>;
    if (typeof part.name !== 'string') continue;
    const next: RequestMultipartPart = { name: part.name };
    if (typeof part.value === 'string') next.value = part.value;
    if (typeof part.file === 'object' && part.file !== null && !Array.isArray(part.file)) {
      const file = part.file as Record<string, unknown>;
      if (typeof file.name === 'string' && typeof file.type === 'string' && typeof file.data === 'string') {
        next.file = { name: file.name, type: file.type, data: file.data };
      }
    }
    out.push(next);
  }
  return out;
}

function cloneRequest(request: HostRequest): HostRequest {
  const copy: HostRequest = {
    url: request.url,
    method: request.method,
    headers: cloneHeaders(request.headers),
  };
  if (request.body !== undefined) copy.body = request.body;
  if (request.multipart !== undefined) copy.multipart = cloneMultipart(request.multipart);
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
  if ('multipart' in source) {
    const multipart = cloneMultipart(source.multipart);
    if (multipart) next.multipart = multipart;
    else delete next.multipart;
  }
  return next;
}

function cloneFile(value: unknown): RequestFile | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const file = value as Record<string, unknown>;
  if (typeof file.name !== 'string' || typeof file.type !== 'string' || typeof file.data !== 'string') return undefined;
  return { name: file.name, type: file.type, data: file.data };
}

function cloneResult(result: HostRequestResult): HostRequestResult {
  if (result.ok) {
    return {
      ...result,
      headers: { ...result.headers },
      ...(result.file ? { file: cloneFile(result.file) } : {}),
    };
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
    const file = cloneFile(source.file);
    return cloneResult({
      ok: true,
      status: source.status,
      statusText: source.statusText,
      headers: cloneHeaders(source.headers),
      body: source.body,
      ...(file ? { file } : {}),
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
    get session() { return getHost().requestSession; },
    before(fn) {
      return registerTransform(beforeTransforms, fn, ctx);
    },
    after(fn) {
      return registerTransform(afterTransforms, fn, ctx);
    },
    send(req, sessionSource, auth) {
      return sendRequest(req, sessionSource, auth);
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
  auth?: RequestAuth,
): Promise<HostRequestResult> {
  const { sessionSource: embedded, approval, ...hostRequest } = req;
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

    if (session || auth) {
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

  if (approval && (!approval() || (current !== hostRequest && (
    current.method !== hostRequest.method || current.url !== hostRequest.url || current.body !== hostRequest.body
    || JSON.stringify(current.headers) !== JSON.stringify(hostRequest.headers)
    || JSON.stringify(current.multipart) !== JSON.stringify(hostRequest.multipart)
  )))) throw new Error('Request changed after approval');

  let response: HostRequestResult;
  try {
    const outgoing = cloneRequest(current);
    const profile = auth && await authorize(outgoing, auth);
    if (approval && !approval()) throw new Error('Request approval expired');
    if (profile) response = await host.sendRequest(outgoing, undefined, profile);
    else if (session && !outgoing.omitCookies) response = await host.sendRequest(outgoing, session);
    else response = await host.sendRequest(outgoing);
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
