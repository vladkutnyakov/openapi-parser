import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from './ipc';
import type { McpService } from '@vladkutnyakov/qapi-plugin-sdk/host';

let detach: (() => void) | undefined;
const mcp: McpService = {
  async start(tools, invoke, cancel) {
    if (detach) throw new Error('Already running');
    const call = async (_event: unknown, id: string, name: string, args: Record<string, unknown>) => {
      try { ipcRenderer.send(CHANNELS.mcpResult, id, await invoke(name, args)); }
      catch { ipcRenderer.send(CHANNELS.mcpResult, id, null); }
    };
    const abort = () => cancel();
    ipcRenderer.on(CHANNELS.mcpCall, call);
    ipcRenderer.on(CHANNELS.mcpCancel, abort);
    detach = () => {
      ipcRenderer.off(CHANNELS.mcpCall, call);
      ipcRenderer.off(CHANNELS.mcpCancel, abort);
      detach = undefined;
    };
    try { return await ipcRenderer.invoke(CHANNELS.mcpStart, tools); }
    catch (error) { detach?.(); throw error; }
  },
  async stop() {
    detach?.();
    await ipcRenderer.invoke(CHANNELS.mcpStop);
  },
};
import { CODEX_CHANNELS as codex, type CodexEvent, type CodexService } from '@vladkutnyakov/qapi-plugin-sdk/codex';

// contextIsolation: страница видит только этот объект — Node и ipcRenderer ей недоступны,
// поэтому все привилегированные операции идут через main.
contextBridge.exposeInMainWorld('desktop', {
  mcp,
  codex: {
    status: () => ipcRenderer.invoke(codex.status),
    login: () => ipcRenderer.invoke(codex.login),
    logout: () => ipcRenderer.invoke(codex.logout),
    chat: (id, text, options) => ipcRenderer.invoke(codex.chat, id, text, options),
    cancel: id => ipcRenderer.invoke(codex.cancel, id),
    toolResult: (id, result) => ipcRenderer.invoke(codex.toolResult, id, result),
    subscribe(fn) {
      const receive = (_event: unknown, data: CodexEvent) => fn(data);
      ipcRenderer.on(codex.event, receive);
      return () => { ipcRenderer.off(codex.event, receive); };
    },
  } satisfies CodexService,
  async streamPost(id: string, url: string, token: string, body: string, onText: (text: string) => void) {
    const receive = (_event: unknown, key: string, text: string) => {
      if (key === id) onText(text);
    };
    ipcRenderer.on(CHANNELS.streamText, receive);
    try {
      await ipcRenderer.invoke(CHANNELS.streamPost, id, url, token, body);
    } finally {
      ipcRenderer.off(CHANNELS.streamText, receive);
    }
  },
  loadSpec: (id: string, source: string) => ipcRenderer.invoke(CHANNELS.loadSpec, id, source),
  cancel: (id: string) => ipcRenderer.send(CHANNELS.cancel, id),
  saveAuthCookie: (origin: string, cookie: string, source: string) =>
    ipcRenderer.invoke(CHANNELS.saveAuthCookie, origin, cookie, source),
  sendRequest: (req: unknown, source: string, profile?: unknown) =>
    ipcRenderer.invoke(CHANNELS.sendRequest, req, source, profile),
  browser: {
    login: (profile: unknown) => ipcRenderer.invoke(CHANNELS.profileLogin, profile),
    logout: (profile: unknown) => ipcRenderer.invoke(CHANNELS.profileLogout, profile),
    names: (profile: unknown) => ipcRenderer.invoke(CHANNELS.profileCookies, profile),
  },
  authVaultAvailable: ipcRenderer.sendSync(CHANNELS.authVaultAvailable) as boolean,
  authVaultLoad: () => ipcRenderer.invoke(CHANNELS.authVaultLoad),
  authVaultSave: (data: string) => ipcRenderer.invoke(CHANNELS.authVaultSave, data),
  secretsAvailable: ipcRenderer.sendSync(CHANNELS.secretsAvailable) as boolean,
  secretsGet: (pluginId: string, key: string) => ipcRenderer.invoke(CHANNELS.secretsGet, pluginId, key),
  secretsSet: (pluginId: string, key: string, value: string) =>
    ipcRenderer.invoke(CHANNELS.secretsSet, pluginId, key, value),
  secretsRemove: (pluginId: string, key: string) => ipcRenderer.invoke(CHANNELS.secretsRemove, pluginId, key),
  login: (source: string, url: string) => ipcRenderer.invoke(CHANNELS.login, source, url),
  logout: (source: string) => ipcRenderer.invoke(CHANNELS.logout, source),
  oauthLogin: (url: string, redirectUri: string) =>
    ipcRenderer.invoke(CHANNELS.oauthLogin, url, redirectUri),
  copyText: (text: string) => ipcRenderer.invoke(CHANNELS.copyText, text),
  openExternal: (url: string) => ipcRenderer.invoke(CHANNELS.openExternal, url),
  pickTextFile: () => ipcRenderer.invoke(CHANNELS.pickTextFile),
  pickFile: () => ipcRenderer.invoke(CHANNELS.pickFile),
  saveTextFile: (suggestedName: string, text: string) =>
    ipcRenderer.invoke(CHANNELS.saveTextFile, suggestedName, text),
  saveFile: (suggestedName: string, data: string, mime: string) =>
    ipcRenderer.invoke(CHANNELS.saveFile, suggestedName, data, mime),
});
