import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const encoder = new TextEncoder();

function streamResponse(chunks: Uint8Array[]) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

describe('createWebHost().streamPost', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5173' } });
    vi.stubGlobal('navigator', { language: 'en-US' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ходит напрямую на HTTPS-провайдера без cookies и редиректов, без dev-сервера', async () => {
    const bytes = encoder.encode('Привет');
    const signal = new AbortController().signal;
    const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.example.test/chat');
      expect(init).toMatchObject({
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        headers: {
          Authorization: 'Bearer secret-key',
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
      });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return streamResponse([bytes.slice(0, 2), bytes.slice(2)]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { createWebHost } = await import('../src/host-web');
    const host = createWebHost();
    const chunks: string[] = [];
    await host.streamPost!('https://api.example.test/chat', 'secret-key', '{"stream":true}', (c) => chunks.push(c), signal);
    expect(chunks.join('')).toBe('Привет');
  });

  it('отказывает HTTP-провайдеру до сети', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { createWebHost } = await import('../src/host-web');
    const host = createWebHost();
    await expect(
      host.streamPost!('http://api.example.test/chat', 'secret-key', '{}', () => {}, new AbortController().signal),
    ).rejects.toThrow('Expected HTTPS');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
