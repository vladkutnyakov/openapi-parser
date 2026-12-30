import { describe, expect, it, vi } from 'vitest';
import { streamPost, StreamPostInputError } from '../src/stream-post';

const encoder = new TextEncoder();

function streamResponse(chunks: Uint8Array[], init: { status?: number } = {}) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(body, { status: init.status ?? 200 });
}

describe('streamPost', () => {
  it('локальные модели без ключа: только известные адреса без переадресации', async () => {
    const fetchMock = vi.fn(async (_url: URL, init: RequestInit) => {
      expect(init.redirect).toBe('error');
      expect(init.headers).not.toHaveProperty('Authorization');
      return streamResponse([]);
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const send = (url: string) => streamPost(url, '', '{}', () => {}, new AbortController().signal);
      for (const port of [1234, 11434]) await send(`http://127.0.0.1:${port}/v1/chat/completions`);
      await expect(send('http://127.0.0.1:1234/admin')).rejects.toThrow('Expected HTTPS');
      await expect(send('http://127.0.0.1:8080/v1/chat/completions')).rejects.toThrow('Expected HTTPS');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('отклоняет не-HTTPS, учётные данные в URL, большое тело и токен до сети', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const signal = new AbortController().signal;
      await expect(streamPost('http://api.example.test', 'k', '{}', () => {}, signal)).rejects.toBeInstanceOf(StreamPostInputError);
      await expect(streamPost('https://u:p@api.example.test', 'k', '{}', () => {}, signal)).rejects.toThrow('Expected HTTPS');
      await expect(streamPost('not a url', 'k', '{}', () => {}, signal)).rejects.toThrow('Invalid URL');
      await expect(streamPost('https://api.example.test', 'k', 'x'.repeat(1024 * 1024 + 1), () => {}, signal)).rejects.toThrow('Request too large');
      await expect(streamPost('https://api.example.test', '', '{}', () => {}, signal)).rejects.toThrow('Invalid token');
      await expect(streamPost('https://api.example.test', 'k'.repeat(8193), '{}', () => {}, signal)).rejects.toThrow('Invalid token');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('отправляет POST без cookies и редиректов и склеивает многобайтовый UTF-8', async () => {
    const text = 'Привет, мир';
    const bytes = encoder.encode(text);
    const fetchMock = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      expect(init).toMatchObject({
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        body: '{"q":1}',
        headers: {
          Authorization: 'Bearer secret-key',
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
      });
      return streamResponse([bytes.slice(0, 2), bytes.slice(2, 5), bytes.slice(5)]);
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const chunks: string[] = [];
      await streamPost('https://api.example.test/v1/chat', 'secret-key', '{"q":1}', (c) => chunks.push(c), new AbortController().signal);
      expect(chunks.join('')).toBe(text);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('отдаёт ошибку HTTP без утечки токена', async () => {
    const fetchMock = vi.fn(async () => new Response('denied', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const failure = streamPost('https://api.example.test/v1/chat', 'secret-key', '{}', () => {}, new AbortController().signal);
      await expect(failure).rejects.toThrow('HTTP 403');
      await failure.catch((e: Error) => expect(e.message).not.toContain('secret-key'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('обрывает чтение при превышении лимита ответа', async () => {
    const fetchMock = vi.fn(async () => streamResponse([new Uint8Array(4 * 1024 * 1024 + 1)]));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        streamPost('https://api.example.test/v1/chat', 'k', '{}', () => {}, new AbortController().signal),
      ).rejects.toThrow('Response too large');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('передаёт отмену в fetch', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const fetchMock = vi.fn(
      (_url: URL | RequestInfo, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          seen = init?.signal ?? undefined;
          seen?.addEventListener(
            'abort',
            () => reject(seen?.reason instanceof Error ? seen.reason : new Error('aborted')),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending = streamPost('https://api.example.test/v1/chat', 'k', '{}', () => {}, controller.signal);
      controller.abort(new Error('cancelled'));
      await expect(pending).rejects.toThrow('cancelled');
      expect(seen?.aborted).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
