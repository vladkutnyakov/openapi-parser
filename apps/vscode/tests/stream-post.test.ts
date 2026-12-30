import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('createVscodeHost().streamPost', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', new EventTarget());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function setup() {
    const sent: Record<string, unknown>[] = [];
    const api = { postMessage: (message: Record<string, unknown>) => sent.push(message) };
    vi.stubGlobal('acquireVsCodeApi', () => api);
    const { createVscodeHost } = await import('../webview/src/host-vscode');
    const host = createVscodeHost();
    const emit = (data: unknown) => {
      (globalThis.window as unknown as EventTarget).dispatchEvent(new MessageEvent('message', { data }));
    };
    return { host, sent, emit };
  }

  it('шлёт streamPost в extension host, доставляет чанки и завершает по result', async () => {
    const { host, sent, emit } = await setup();
    const chunks: string[] = [];
    const pending = host.streamPost!('https://api.example.test/chat', 'secret', '{}', (c) => chunks.push(c), new AbortController().signal);
    const request = sent[0] as { id: string; type: string };
    expect(request).toMatchObject({ type: 'streamPost', url: 'https://api.example.test/chat', token: 'secret', body: '{}' });
    emit({ id: request.id, type: 'streamText', text: 'one' });
    emit({ id: request.id, type: 'streamText', text: 'two' });
    emit({ id: request.id, type: 'result', payload: { ok: true } });
    await expect(pending).resolves.toBeUndefined();
    expect(chunks.join('')).toBe('onetwo');
  });

  it('отмена шлёт cancel с тем же id и отклоняет ожидание', async () => {
    const { host, sent } = await setup();
    const controller = new AbortController();
    const pending = host.streamPost!('https://api.example.test/chat', 'secret', '{}', () => {}, controller.signal);
    const request = sent[0] as { id: string };
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(sent.some((m) => m.type === 'cancel' && m.cancelId === request.id)).toBe(true);
  });

  it('ошибка extension host отклоняет промис', async () => {
    const { host, sent, emit } = await setup();
    const pending = host.streamPost!('https://api.example.test/chat', 'secret', '{}', () => {}, new AbortController().signal);
    const request = sent[0] as { id: string };
    emit({ id: request.id, type: 'error', error: 'HTTP 500' });
    await expect(pending).rejects.toThrow('HTTP 500');
  });
});
