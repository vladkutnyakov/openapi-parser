import { randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpTool } from '@vladkutnyakov/qapi-plugin-sdk/host';

const version = '2025-11-25';
const host = '127.0.0.1';
type Invoke = (name: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<string>;

/** Stateless Streamable HTTP. No discovery, browser origins, cookies or unsolicited events. */
export async function listenMcp(tools: McpTool[], invoke: Invoke) {
  const token = randomBytes(32).toString('base64url');
  let address = '';
  let active: AbortController | undefined;
  const server = createServer({ headersTimeout: 5000, requestTimeout: 15000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const fail = (status: number) => { res.writeHead(status).end(); };
    if (req.headers.host !== address || req.headers.origin !== undefined) return fail(403);
    if (req.url !== '/mcp') return fail(404);
    if (req.headers.authorization !== `Bearer ${token}`) return fail(401);
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return fail(405); }
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') return fail(415);
    let input: Record<string, unknown>;
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 65536) return fail(413);
      }
      input = JSON.parse(body);
    } catch { return error(res, null, -32700, 'Parse error'); }
    if (!input || input.jsonrpc !== '2.0' || typeof input.method !== 'string') return error(res, null, -32600, 'Invalid request');
    const { method, id } = input;
    if (id === undefined) return fail(202);
    if (typeof id !== 'number' && typeof id !== 'string') return error(res, null, -32600, 'Invalid id');
    const result = (value: unknown) => json(res, { jsonrpc: '2.0', id, result: value });
    if (method === 'initialize') return result({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'QAPI', version: '1.0.0' } });
    if (method === 'ping') return result({});
    if (method === 'tools/list') return result({ tools });
    if (method !== 'tools/call') return error(res, id, -32601, 'Method not found');
    const params = input.params as Record<string, unknown> | undefined;
    const name = params?.name;
    const args = params?.arguments ?? {};
    if (typeof name !== 'string' || !tools.some(t => t.name === name) || typeof args !== 'object' || Array.isArray(args)) {
      return error(res, id, -32602, 'Invalid tool or arguments');
    }
    if (active) return error(res, id, -32000, 'QAPI busy');
    const controller = active = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    res.once('close', () => controller.abort());
    try {
      const text = await invoke(name, args as Record<string, unknown>, controller.signal);
      result({ content: [{ type: 'text', text }] });
    } catch {
      result({ isError: true, content: [{ type: 'text', text: 'Tool unavailable or cancelled' }] });
    } finally {
      clearTimeout(timer);
      active = undefined;
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  address = `${host}:${(server.address() as AddressInfo).port}`;
  return {
    url: `http://${address}/mcp`, token,
    close() { active?.abort(); server.close(); server.closeAllConnections(); },
  };
}

function json(res: ServerResponse, data: unknown) {
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
}
function error(res: ServerResponse, id: unknown, code: number, message: string) {
  json(res, { jsonrpc: '2.0', id, error: { code, message } });
}
