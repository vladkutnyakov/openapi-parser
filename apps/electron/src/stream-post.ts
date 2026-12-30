export async function streamPost(url: string, token: string, body: string, onText: (chunk: string) => void, signal: AbortSignal) {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password) throw new Error('Expected HTTPS');
  if (typeof body !== 'string' || Buffer.byteLength(body) > 1024 * 1024) throw new Error('Request too large');
  if (typeof token !== 'string' || !token || token.length > 8192) throw new Error('Invalid token');
  const response = await fetch(target, {
    method: 'POST', redirect: 'error', credentials: 'omit', body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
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
      if (bytes > 4 * 1024 * 1024) throw new Error('Response too large');
      const text = decoder.decode(value, { stream: true });
      if (text) onText(text);
    }
    const tail = decoder.decode();
    if (tail) onText(tail);
  } finally {
    await reader.cancel();
  }
}
