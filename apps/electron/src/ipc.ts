import type { ErrorParams, SpecErrorCode } from '@vladkutnyakov/qapi-core';
import type { CodexService, McpService } from '@vladkutnyakov/qapi-plugin-sdk';
import type { BrowserProfile, BrowserSessions, HostRequest, HostRequestResult, PickedFile, RequestFile, SpecLoadResult } from '@vladkutnyakov/qapi-plugin-sdk/host';

/**
 * Контракт между preload и обеими половинами оболочки. Единственное место, где
 * названы каналы: preload их регистрирует, main обрабатывает, renderer вызывает.
 */
export interface DesktopApi {
  readonly codex: CodexService;
  readonly mcp: McpService;
  streamPost(id: string, url: string, token: string, body: string, onText: (chunk: string) => void): Promise<void>;
  /** `id` нужен отмене: AbortSignal через IPC не переносится. */
  loadSpec(id: string, source: string): Promise<SpecLoadResult>;
  cancel(id: string): void;
  saveAuthCookie(
    origin: string,
    cookie: string,
    source: string,
  ): Promise<{ ok: boolean; code?: SpecErrorCode; params?: ErrorParams }>;
  sendRequest(req: HostRequest, source: string, profile?: BrowserProfile): Promise<HostRequestResult>;
  browser: BrowserSessions;
  readonly authVaultAvailable: boolean;
  authVaultLoad(): Promise<string | null>;
  authVaultSave(data: string): Promise<void>;
  readonly secretsAvailable: boolean;
  secretsGet(pluginId: string, key: string): Promise<string | null>;
  secretsSet(pluginId: string, key: string, value: string): Promise<void>;
  secretsRemove(pluginId: string, key: string): Promise<void>;
  login(source: string, url: string): Promise<boolean>;
  logout(source: string): Promise<void>;
  oauthLogin(url: string, redirectUri: string): Promise<string>;
  copyText(text: string): Promise<void>;
  openExternal(url: string): void;
  pickFile(): Promise<RequestFile | null>;
  pickTextFile(): Promise<PickedFile | null>;
  saveTextFile(suggestedName: string, text: string): Promise<void>;
  saveFile(suggestedName: string, data: string, mime: string): Promise<void>;
}

export const CHANNELS = {
  mcpStart: 'desktop:mcpStart',
  mcpStop: 'desktop:mcpStop',
  mcpCall: 'desktop:mcpCall',
  mcpResult: 'desktop:mcpResult',
  mcpCancel: 'desktop:mcpCancel',
  streamPost: 'desktop:streamPost',
  streamText: 'desktop:streamText',
  loadSpec: 'desktop:loadSpec',
  cancel: 'desktop:cancel',
  saveAuthCookie: 'desktop:saveAuthCookie',
  sendRequest: 'desktop:sendRequest',
  authVaultAvailable: 'desktop:authVaultAvailable',
  authVaultLoad: 'desktop:authVaultLoad',
  authVaultSave: 'desktop:authVaultSave',
  secretsAvailable: 'desktop:secretsAvailable',
  secretsGet: 'desktop:secretsGet',
  secretsSet: 'desktop:secretsSet',
  secretsRemove: 'desktop:secretsRemove',
  profileLogin: 'desktop:profileLogin',
  profileLogout: 'desktop:profileLogout',
  profileCookies: 'desktop:profileCookies',
  login: 'desktop:login',
  logout: 'desktop:logout',
  oauthLogin: 'desktop:oauthLogin',
  copyText: 'desktop:copyText',
  openExternal: 'desktop:openExternal',
  pickTextFile: 'desktop:pickTextFile',
  pickFile: 'desktop:pickFile',
  saveTextFile: 'desktop:saveTextFile',
  saveFile: 'desktop:saveFile',
} as const;
