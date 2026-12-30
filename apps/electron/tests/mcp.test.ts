import { expect, it, vi } from 'vitest';
import { listenMcp } from '../src/mcp';

it('serves only authenticated native MCP clients until stopped', async () => {
  const invoke = vi.fn(async () => 'users');
  const tools = [{ name: 'search', description: 'lookup', inputSchema: { type: 'object' } }];
  const server = await listenMcp(tools, invoke);
  const post = (method: string, params = {}, headers = {}) => fetch(server.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${server.token}`, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  try {
    expect((await post('tools/list', {}, { Authorization: 'Bearer invalid' })).status).toBe(401);
    expect((await post('tools/list', {}, { Origin: 'https://example.org' })).status).toBe(403);
    expect(await (await post('initialize')).json()).toMatchObject({ result: { capabilities: { tools: {} } } });
    expect(await (await post('tools/list')).json()).toMatchObject({ result: { tools } });
    expect(await (await post('tools/call', { name: 'unknown' })).json()).toMatchObject({ error: { code: -32602 } });
    expect(invoke).not.toHaveBeenCalled();
    expect(await (await post('tools/call', { name: 'search' })).json()).toMatchObject({ result: { content: [{ text: 'users' }] } });
    expect(invoke).toHaveBeenCalledOnce();
  } finally { server.close(); }
  await expect(post('ping')).rejects.toThrow();
});
