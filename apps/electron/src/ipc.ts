import type { ErrorParams, SpecErrorCode } from '@openapi-parser/core';
import type { HostRequest, HostRequestResult, PickedFile, SpecLoadResult } from '@openapi-parser/ui';

/**
 * Контракт между preload и обеими половинами оболочки. Единственное место, где
 * названы каналы: preload их регистрирует, main обрабатывает, renderer вызывает.
 */
export interface DesktopApi {
  /** `id` нужен отмене: AbortSignal через IPC не переносится. */
  loadSpec(id: string, source: string): Promise<SpecLoadResult>;
  cancel(id: string): void;
  saveAuthCookie(
    origin: string,
    cookie: string,
    source: string,
  ): Promise<{ ok: boolean; code?: SpecErrorCode; params?: ErrorParams }>;
  sendRequest(req: HostRequest, source: string): Promise<HostRequestResult>;
  login(source: string, url: string): Promise<boolean>;
  logout(source: string): Promise<void>;
  copyText(text: string): Promise<void>;
  openExternal(url: string): void;
  pickTextFile(): Promise<PickedFile | null>;
  saveTextFile(suggestedName: string, text: string): Promise<void>;
}

export const CHANNELS = {
  loadSpec: 'desktop:loadSpec',
  cancel: 'desktop:cancel',
  saveAuthCookie: 'desktop:saveAuthCookie',
  sendRequest: 'desktop:sendRequest',
  login: 'desktop:login',
  logout: 'desktop:logout',
  copyText: 'desktop:copyText',
  openExternal: 'desktop:openExternal',
  pickTextFile: 'desktop:pickTextFile',
  saveTextFile: 'desktop:saveTextFile',
} as const;
