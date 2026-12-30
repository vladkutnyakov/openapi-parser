import type { HostBridge, HostRequest, HostRequestResult } from './host';
import type { RequestAuth } from './auth';

type MaybePromise<T> = T | Promise<T>;

/**
 * Преобразование запроса перед отправкой. Вернуть новый объект или изменить
 * переданный и вернуть `undefined`.
 */
export type RequestBefore = (
  request: HostRequest,
  sessionSource?: string,
) => MaybePromise<HostRequest | void>;

/**
 * Преобразование ответа после отправки. Второй аргумент — запрос в том виде,
 * в котором он ушёл в оболочку.
 */
export type RequestAfter = (
  result: HostRequestResult,
  request: HostRequest,
  sessionSource?: string,
) => MaybePromise<HostRequestResult | void>;

/** Запрос Try it или плагина; `sessionSource` в оболочку отдельным аргументом. */
export interface RequestInput extends HostRequest {
  /** Если задано, отменить при изменении подтверждённого запроса хуками или пользователем. */
  approval?: () => boolean;
  sessionSource?: string;
}

export interface RequestService {
  readonly session?: HostBridge['requestSession'];
  before(fn: RequestBefore): () => void;
  after(fn: RequestAfter): () => void;
  send(req: RequestInput, sessionSource?: string, auth?: RequestAuth): Promise<HostRequestResult>;
}

