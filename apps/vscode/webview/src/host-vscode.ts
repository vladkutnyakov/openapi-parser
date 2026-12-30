import { SpecError, technicalError } from '@vladkutnyakov/qapi-core';
import type {
  HostBridge,
  HostRequest,
  HostRequestResult,
  PickedFile,
  RequestFile,
  SpecLoadResult,
} from '@vladkutnyakov/qapi-plugin-sdk/host';
import {
  ENV_GLOBAL,
  LOAD_SPEC_TIMEOUT_MS,
  SEND_REQUEST_TIMEOUT_MS,
  STATE_GLOBAL,
  STREAM_POST_TIMEOUT_MS,
  type EnvSnapshot,
  type HostMessage,
  type LoadSpecPayload,
  type PickFilePayload,
  type PickTextFilePayload,
  type WebviewRequest,
  type WebviewRequestBody,
} from '../../shared/protocol';

interface VsCodeApi {
  postMessage(message: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

/** Ответ не пришёл — считаем запрос провалившимся, иначе UI навсегда останется в «Загрузка…» */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * У загрузки спеки ожидание своё и намеренно **больше** лимита самой загрузки
 * в Node: сработать должен таймаут загрузчика — он отменяет запрос и возвращает код
 * про источник. Это ожидание остаётся страховкой на случай молча упавшего
 * обработчика, и только тогда пользователь увидит «Расширение не ответило вовремя».
 */
const LOAD_SPEC_WAIT_MS = LOAD_SPEC_TIMEOUT_MS + 5_000;
const SEND_REQUEST_WAIT_MS = SEND_REQUEST_TIMEOUT_MS + 5_000;
const STREAM_POST_WAIT_MS = STREAM_POST_TIMEOUT_MS + 5_000;

/**
 * acquireVsCodeApi можно вызвать ровно один раз за жизнь webview —
 * держим результат в модульной переменной.
 */
let api: VsCodeApi | null = null;
function getApi(): VsCodeApi {
  if (!api) api = acquireVsCodeApi();
  return api;
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  onChunk?: (text: string) => void;
};

const pending = new Map<string, Pending>();
let nextId = 0;
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || !('id' in msg)) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    if (msg.type === 'streamText') {
      if (typeof msg.text === 'string') entry.onChunk?.(msg.text);
      return;
    }
    pending.delete(msg.id);
    if (msg.type === 'error') entry.reject(new Error(msg.error));
    else entry.resolve(msg.payload);
  });
}

/**
 * `timeoutMs = 0` — без таймаута. Нужно запросам, длительность которых задаёт
 * человек у нативного диалога: таймаут страхует от молча упавшего обработчика,
 * а здесь host отвечает в любом случае — весь dispatch обёрнут в try/catch.
 */
function request(
  message: WebviewRequestBody,
  timeoutMs = REQUEST_TIMEOUT_MS,
  signal?: AbortSignal,
  onChunk?: (text: string) => void,
): Promise<unknown> {
  listen();
  const id = String(nextId++);
  return new Promise((resolve, reject) => {
    const timer = timeoutMs
      ? setTimeout(() => {
          pending.delete(id);
          // код, а не текст: сообщение соберёт слой ui на языке интерфейса
          reject(new SpecError('host.timeout'));
        }, timeoutMs)
      : undefined;

    // Отмена уезжает отдельным сообщением: host обрывает загрузку у себя, а мы
    // перестаём ждать ответ. Слушатель снимается вместе с записью в pending.
    const onAbort = () => {
      pending.delete(id);
      clearTimeout(timer);
      getApi().postMessage({ type: 'cancel', cancelId: id, id: String(nextId++) } as WebviewRequest);
      reject(new SpecError('source.aborted'));
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });

    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    pending.set(id, {
      onChunk,
      resolve: (value) => {
        done();
        resolve(value);
      },
      reject: (reason) => {
        done();
        reject(reason);
      },
    });

    getApi().postMessage({ ...message, id } as WebviewRequest);
  });
}

/** Снапшот состояния приезжает в HTML — благодаря этому геттер остаётся синхронным */
function stateSnapshot(): Record<string, string> {
  const value = (window as unknown as Record<string, unknown>)[STATE_GLOBAL];
  return value && typeof value === 'object' ? (value as Record<string, string>) : {};
}

/** Язык редактора едет отдельным глобалом рядом со снапшотом состояния */
function envSnapshot(): EnvSnapshot {
  const value = (window as unknown as Record<string, unknown>)[ENV_GLOBAL];
  return value && typeof value === 'object' ? (value as EnvSnapshot) : { locale: 'en' };
}

/**
 * Отказ приходит либо от нашего таймаута (SpecError с кодом), либо из panel.ts
 * готовым техническим сообщением — второе показываем как есть.
 */
function toFailure(e: unknown): { ok: false; code: SpecLoadResult['code']; params?: SpecLoadResult['params'] } {
  if (e instanceof SpecError) return { ok: false, code: e.code, params: e.params };
  return { ok: false, ...technicalError(e) };
}

export function createVscodeHost(): HostBridge {
  const state = stateSnapshot();

  return {
    kind: 'vscode',

    locale: envSnapshot().locale,

    async loadSpec(source: string, signal?: AbortSignal): Promise<SpecLoadResult> {
      try {
        return (await request(
          { type: 'loadSpec', source },
          LOAD_SPEC_WAIT_MS,
          signal,
        )) as LoadSpecPayload as SpecLoadResult;
      } catch (e) {
        return toFailure(e);
      }
    },

    async sendRequest(req: HostRequest): Promise<HostRequestResult> {
      try {
        return (await request(
          { type: 'sendRequest', req },
          SEND_REQUEST_WAIT_MS,
        )) as HostRequestResult;
      } catch (e) {
        return {
          ok: false,
          code: 'request.network',
          params: { message: e instanceof Error ? e.message : String(e) },
        };
      }
    },

    async streamPost(url, token, body, onText, signal) {
      await request({ type: 'streamPost', url, token, body }, STREAM_POST_WAIT_MS, signal, onText);
    },

    async saveAuthCookie(origin: string, cookie: string) {
      try {
        await request({ type: 'saveAuthCookie', origin, cookie });
        return { ok: true };
      } catch (e) {
        return toFailure(e);
      }
    },

    authVault: {
      async load() {
        return ((await request({ type: 'authVaultLoad' })) as string | null) ?? null;
      },
      async save(data: string) {
        await request({ type: 'authVaultSave', data });
      },
    },

    async copyText(text: string) {
      // буфер обмена VSCode работает всегда, в отличие от navigator.clipboard,
      // которому нужен secure context
      await request({ type: 'copy', text }).catch(() => {});
    },

    openExternal(url: string) {
      void request({ type: 'openExternal', url }).catch(() => {});
    },

    oauthLogin(url: string, redirectUri: string): Promise<string> {
      // Сначала должен сработать пятиминутный таймаут loopback в extension host.
      return request({ type: 'oauthLogin', url, redirectUri }, 305_000) as Promise<string>;
    },

    async pickFile(): Promise<RequestFile | null> {
      const payload = await request({ type: 'pickFile' }, 0).catch(() => null);
      return (payload as PickFilePayload | null) ?? null;
    },

    async pickTextFile(): Promise<PickedFile | null> {
      // без таймаута: диалог открыт ровно столько, сколько нужно пользователю
      const payload = await request({ type: 'pickTextFile' }, 0).catch(() => null);
      return (payload as PickTextFilePayload | null) ?? null;
    },

    async saveTextFile(suggestedName: string, text: string) {
      await request({ type: 'saveTextFile', suggestedName, text }, 0).catch(() => {});
    },
    async saveFile(suggestedName: string, data: string, mime: string) {
      await request({ type: 'saveFile', suggestedName, data, mime }, 0).catch(() => {});
    },

    storage: {
      get(key) {
        return key in state ? state[key] : null;
      },
      set(key, value) {
        // пишем и в снапшот, и в globalState: снапшот нужен синхронному геттеру
        state[key] = value;
        void request({ type: 'storageSet', key, value }).catch(() => {});
      },
    },
  };
}
