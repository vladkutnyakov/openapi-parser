import { randomUUID } from 'node:crypto';
import { ipcMain, type IpcMainEvent, type WebContents } from 'electron';
import type { McpTool } from '@vladkutnyakov/qapi-plugin-sdk/host';
import { CHANNELS } from './ipc';
import { listenMcp } from './mcp';

export function registerMcp() {
  const sessions = new Map<WebContents, () => void>();
  ipcMain.handle(CHANNELS.mcpStop, ({ sender }) => sessions.get(sender)?.());
  ipcMain.handle(CHANNELS.mcpStart, async ({ sender, senderFrame }, tools: McpTool[]) => {
    if (!senderFrame || senderFrame !== sender.mainFrame || sessions.has(sender)) throw new Error('Cannot start MCP');
    if (!Array.isArray(tools) || tools.length > 64 || JSON.stringify(tools).length > 128000
      || tools.some(t => !t || typeof t.name !== 'string' || typeof t.description !== 'string' || !t.inputSchema)) {
      throw new Error('Invalid tools');
    }
    let close: (() => void) | undefined;
    const navigate = (event: Electron.WebContentsDidStartNavigationEventParams) => {
      if (event.isMainFrame && !event.isSameDocument) stop();
    };
    function stop() {
      if (sessions.get(sender) !== stop) return;
      sessions.delete(sender);
      sender.off('destroyed', stop);
      sender.off('did-start-navigation', navigate);
      close?.();
    }
    sessions.set(sender, stop);
    sender.once('destroyed', stop);
    sender.on('did-start-navigation', navigate);
    try {
      const server = await listenMcp(tools, (name, args, signal) => new Promise<string>((resolve, reject) => {
        const id = randomUUID();
        function cleanup() {
          ipcMain.off(CHANNELS.mcpResult, receive);
          signal.removeEventListener('abort', abort);
        }
        function abort() {
          cleanup();
          reject(new Error('Cancelled'));
          if (!sender.isDestroyed()) sender.send(CHANNELS.mcpCancel);
        }
        function receive(event: IpcMainEvent, key: string, value: unknown) {
          if (event.sender !== sender || key !== id) return;
          cleanup();
          if (typeof value === 'string') resolve(value);
          else reject(new Error('Tool failed'));
        }
        ipcMain.on(CHANNELS.mcpResult, receive);
        signal.addEventListener('abort', abort, { once: true });
        sender.send(CHANNELS.mcpCall, id, name, args);
      }));
      close = server.close;
      if (sessions.get(sender) !== stop) { close(); throw new Error('Session closed'); }
      return { url: server.url, token: server.token };
    } catch (error) { stop(); throw error; }
  });
}
