/**
 * Общий контракт ChatGPT через Codex App Server: каналы Electron IPC и типы
 * событий/инструментов. Без зависимостей от Node и Electron — файл читают
 * preload, main и renderer (в том числе плагин в браузере).
 */

export const CODEX_CHANNELS = {
  status: 'desktop:codexStatus',
  login: 'desktop:codexLogin',
  logout: 'desktop:codexLogout',
  chat: 'desktop:codexChat',
  cancel: 'desktop:codexCancel',
  toolResult: 'desktop:codexToolResult',
  event: 'desktop:codexEvent',
} as const;

export type CodexTurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress';

export interface CodexAccount {
  type: string;
  email?: string;
  planType?: string;
}

export interface CodexStatus {
  available: boolean;
  account: CodexAccount | null;
  requiresOpenaiAuth: boolean;
  error?: string;
}

export interface CodexToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type CodexToolContentItem = { type: 'inputText'; text: string };

export type CodexToolResult =
  | { success: true; contentItems?: CodexToolContentItem[]; structuredContent?: unknown }
  | { success: false; errorMessage?: string };

export type CodexEvent =
  | { type: 'loginCompleted'; loginId: string | null; success: boolean; error?: string }
  | { type: 'accountUpdated' }
  | { type: 'delta'; requestId: string; threadId: string; turnId: string; itemId: string; delta: string }
  | {
      type: 'toolCall';
      requestId: string;
      callId: string;
      threadId: string;
      turnId: string;
      namespace?: string;
      tool: string;
      arguments: unknown;
    }
  | {
      type: 'turnCompleted';
      requestId: string;
      threadId: string;
      turnId: string;
      status: CodexTurnStatus;
      error?: string;
    }
  | { type: 'error'; requestId?: string; threadId?: string; turnId?: string; message: string };

export interface CodexChatResult {
  threadId: string;
  turnId: string;
  status: CodexTurnStatus;
  error?: string;
}

export interface CodexChatOptions {
  threadId?: string;
  tools?: CodexToolSpec[];
  model?: string;
}

export interface CodexService {
  status(): Promise<CodexStatus>;
  login(): Promise<CodexLoginResult>;
  logout(): Promise<void>;
  chat(requestId: string, text: string, options: CodexChatOptions): Promise<CodexChatResult>;
  cancel(requestId: string): Promise<void>;
  toolResult(callId: string, result: CodexToolResult): Promise<boolean>;
  subscribe(fn: (event: CodexEvent) => void): () => void;
}

export interface CodexLoginResult {
  loginId: string;
  authUrl: string;
}
