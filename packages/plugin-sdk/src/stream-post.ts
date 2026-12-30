const TIMEOUT_MS = 300_000;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_TOKEN_LENGTH = 8192;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const encoder = new TextEncoder();

/** Ошибка входных данных запроса, а не внешнего сервиса. */
export class StreamPostInputError extends Error {}

/**
 * Потоковый POST к провайдеру модели без зависимостей от Node или DOM-обвязки:
 * годится и extension host, и Electron main, и браузеру (при CORS провайдера).
 * Cookies и редиректы отключены, ключ не логируется и в ответ не попадает.
 */
export async function streamPost(
  url: string,
  token: string,
  body: string,
  onText: (chunk: string) => void,
  signal: AbortSignal,
): Promise<void> {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new StreamPostInputError('Invalid URL');
  }
  const local = target.href === 'http://127.0.0.1:11434/v1/chat/completions'
    || target.href === 'http://127.0.0.1:1234/v1/chat/completions';
  if ((!local && target.protocol !== 'https:') || target.username || target.password) {
    throw new StreamPostInputError('Expected HTTPS');
  }
  if (typeof body !== 'string' || encoder.encode(body).byteLength > MAX_BODY_BYTES) {
    throw new StreamPostInputError('Request too large');
  }
  if (typeof token !== 'string' || (!local && !token) || token.length > MAX_TOKEN_LENGTH) {
    throw new StreamPostInputError('Invalid token');
  }

  // Ручная склейка отмены и таймаута: AbortSignal.any нет в Node 18 extension host.
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason);
  if (signal.aborted) controller.abort(signal.reason);
  else signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), TIMEOUT_MS);

  try {
    const response = await fetch(target, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      body,
      signal: controller.signal,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_RESPONSE_BYTES) throw new Error('Response too large');
        const text = decoder.decode(value, { stream: true });
        if (text) onText(text);
      }
      const tail = decoder.decode();
      if (tail) onText(tail);
    } finally {
      await reader.cancel().catch(() => {});
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
