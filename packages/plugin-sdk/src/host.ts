/**
 * Контракт между UI и оболочкой, в которой он запущен (веб-страница или webview VSCode).
 * UI не знает, где работает: он вызывает эти методы, а реализацию получает извне.
 */

import type { ErrorParams, RequestErrorCode, RequestFile, RequestMultipartPart, SpecErrorCode } from '@vladkutnyakov/qapi-core';
import type { Locale } from './i18n/types';
import type { CodexService } from './codex';

/**
 * Результат загрузки спеки; `needsAuth` — источник закрыт авторизацией.
 *
 * Ошибка описывается кодом и параметрами, а не готовым текстом: оболочки
 * (middleware дев-сервера, extension host) работают в Node и словаря не видят.
 * Текст собирает useSpec — единственное место, где код превращается в сообщение.
 */
export interface SpecLoadResult {
  ok: boolean;
  spec?: unknown;
  /** Канонический источник загруженной спеки для изолированной сессии Electron. */
  sessionSource?: string;
  code?: SpecErrorCode;
  params?: ErrorParams;
  needsAuth?: boolean;
  loginUrl?: string;
  origin?: string;
}

/**
 * Хранилище синхронное намеренно: useTheme и useHooks читают его на этапе выполнения
 * модуля, до монтирования приложения, — асинхронный вызов туда не встанет.
 * В расширении снапшот состояния приезжает в HTML заранее, поэтому геттер остаётся
 * синхронным и там.
 */
export interface HostStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** Асинхронное хранилище секретов плагина: оболочка изолирует его по pluginId. */
export interface PluginSecrets {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Транспорт для платформы: pluginId приходит из контекста потребителя, не от плагина. */
export interface HostSecrets {
  get(pluginId: string, key: string): Promise<string | null>;
  set(pluginId: string, key: string, value: string): Promise<void>;
  remove(pluginId: string, key: string): Promise<void>;
}

/** Выбранный пользователем текстовый файл */
export interface PickedFile {
  /** Имя файла без пути — из него берётся имя пресета */
  name: string;
  text: string;
}

/** Параметры запроса Try it. Относительный url резолвит оболочка. */
export interface HostRequest {
  omitCookies?: boolean;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  /** Части multipart/form-data; Content-Type с boundary формирует отправитель. */
  multipart?: RequestMultipartPart[];
}

export type { RequestFile };

export type HostRequestResult =
  | {
      ok: true;
      status: number;
      statusText: string;
      headers: Record<string, string>;
      body: string;
      /** Ответ-файл для скачивания: бинарное тело или вложение. */
      file?: RequestFile;
      truncated: boolean;
      durationMs: number;
    }
  | { ok: false; code: RequestErrorCode; params?: ErrorParams };

/** Значения cookies остаются в оболочке. */
export interface BrowserProfile {
  id: string;
  origin: string;
  remember: boolean;
  loginUrl: string;
  successUrl?: string;
  cookieName?: string;
  csrfCookie?: string;
  csrfHeader?: string;
}

export interface BrowserSessions {
  login(profile: BrowserProfile): Promise<boolean>;
  logout(profile: BrowserProfile): Promise<void>;
  names(profile: BrowserProfile): Promise<string[]>;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpService {
  start(tools: McpTool[], invoke: (name: string, args: Record<string, unknown>) => Promise<string>,
    cancel: () => void): Promise<{ url: string; token: string }>;
  stop(): Promise<void>;
}

export interface HostBridge {
  codex?: CodexService;
  mcp?: McpService;
  /** Поток UTF-8 без cookies и перенаправлений, если оболочка поддерживает. */
  streamPost?(url: string, token: string, body: string, onText: (chunk: string) => void, signal: AbortSignal): Promise<void>;
  authVault?: { load(): Promise<string | null>; save(data: string): Promise<void> };
  /** Защищённое хранилище секретов плагинов; отсутствует, если оболочка его не поддерживает. */
  secrets?: HostSecrets;
  readonly oauthRedirectUri?: string;
  oauthLogin?(url: string, redirectUri: string): Promise<string>;
  readonly kind: 'web' | 'vscode';
  /**
   * Язык окружения: navigator.language в вебе, vscode.env.language в расширении.
   * Оболочка приводит BCP-47 к нашим двум локалям, поэтому ui тега не видит.
   * Это только предположение — сохранённый выбор пользователя важнее.
   */
  readonly locale: Locale;
  /**
   * `signal` необязателен: реализация вправе его игнорировать, и вызов без него
   * остаётся валидным. Нужен, чтобы смена источника обрывала предыдущую загрузку,
   * а не оставляла её тянуть спеку в пустоту.
   */
  loadSpec(source: string, signal?: AbortSignal): Promise<SpecLoadResult>;
  saveAuthCookie(
    origin: string,
    cookie: string,
    source?: string,
  ): Promise<{ ok: boolean; code?: SpecErrorCode; params?: ErrorParams }>;
  /**
   * Try it: отправить запрос на целевой сервер через оболочку (браузеру мешает CORS).
   * Без этого метода платформа не регистрирует сервис отправки запросов.
   */
  sendRequest?(req: HostRequest, sessionSource?: string, profile?: BrowserProfile): Promise<HostRequestResult>;
  requestSession?: {
    browser?: BrowserSessions;
    login(source: string, url: string): Promise<boolean>;
    logout(source: string): Promise<void>;
  };
  copyText(text: string): Promise<void>;
  openExternal(url: string): void;
  /** Выбор любого файла для multipart-тела; `null` — отмена или сбой чтения. */
  pickFile?(): Promise<RequestFile | null>;
  /**
   * Диалог выбора файла; `null` — пользователь отменил.
   * Не бросает: отмена не ошибка, а сбой чтения оболочка глушит сама.
   */
  pickTextFile(): Promise<PickedFile | null>;
  /** Предложить сохранить текст файлом. Тоже не бросает — отмена молчит. */
  saveTextFile(suggestedName: string, text: string): Promise<void>;
  /** Сохранить файл из ответа запроса; data — base64. */
  saveFile?(suggestedName: string, data: string, mime: string): Promise<void>;
  storage: HostStorage;
}
