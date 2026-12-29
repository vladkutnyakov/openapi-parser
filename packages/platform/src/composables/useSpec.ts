import { computed, ref } from 'vue';
import {
  type RecentSource,
  addRecentSource,
  parseRecentSources,
  removeRecentSource,
  renameRecentSource,
  serializeRecentSources,
} from '@vladkutnyakov/qapi-plugin-sdk/helpers';
import {
  buildEndpointIndex,
  SpecError,
  technicalError,
  type EndpointEntry,
  type OpenApiSpec,
  type SpecErrorPayload,
} from '@vladkutnyakov/qapi-core';
import { getHost, hostStorage } from '../host';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import type { MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

const STORAGE_KEY = 'openapi-parser:spec-source';
const RECENT_KEY = 'openapi-parser:recent-sources';

/** Источник закрыт авторизацией: показываем ссылку на вход и поле для куки. */
export type AuthPrompt = { loginUrl: string; origin: string; source: string };

/**
 * Единственное место, где код ошибки превращается в текст: ключи словаря
 * зеркалят коды (`error.${code}`).
 *
 * Ключ вычисляется в рантайме, поэтому вариативный кортеж t() здесь не работает —
 * зовём через сигнатуру с необязательными параметрами. Полноту набора ключей
 * (на каждый код есть свой) проверяет тест в packages/ui/tests.
 */
const translate = t as (key: MessageKey, params?: Record<string, string | number>) => string;

/** Код ошибки → текст. Экспортируется и для экрана сравнения версий спеки. */
export function specErrorMessage(payload: SpecErrorPayload): string {
  return translate(`error.${payload.code}` as MessageKey, payload.params);
}

export function useSpec() {
  const source = ref(readSavedSource());
  const spec = ref<OpenApiSpec | null>(null);
  const sessionSource = ref<string>();
  const endpoints = ref<EndpointEntry[]>([]);
  const loading = ref(false);
  // Храним код, а не готовую строку: иначе ошибка, уже показанная на экране,
  // осталась бы на старом языке после переключения — половина экрана по-русски.
  const errorPayload = ref<SpecErrorPayload | null>(null);
  const error = computed(() => (errorPayload.value ? specErrorMessage(errorPayload.value) : ''));
  const authPrompt = ref<AuthPrompt | null>(null);
  const recent = ref<RecentSource[]>(parseRecentSources(hostStorage.get(RECENT_KEY)));

  function saveRecent(list: RecentSource[]) {
    recent.value = list;
    hostStorage.set(RECENT_KEY, serializeRecentSources(list));
  }

  /*
   * Смена источника на полпути запускает вторую загрузку поверх первой (Enter в строке
   * ввода и выбор из истории кнопкой не блокируются). Без учёта поколений побеждала бы
   * та, что ответила последней, — то есть медленный прежний источник молча затирал бы
   * актуальный, и в списке оказывалась бы спека не того URL.
   *
   * Счётчик, а не сравнение с source.value: пользователь может вернуться к прежнему
   * адресу, и по строке два запроса стали бы неотличимы.
   */
  let generation = 0;
  // контроллер текущей загрузки: новый вызов обрывает предыдущую по-настоящему,
  // чтобы не держать соединение и не грузить бэкенд впустую
  let inFlight: AbortController | null = null;

  async function load() {
    const target = source.value.trim();
    if (!target) {
      errorPayload.value = { code: 'source.required' };
      return;
    }

    inFlight?.abort();
    const controller = new AbortController();
    inFlight = controller;
    const mine = ++generation;
    const stale = () => mine !== generation;

    loading.value = true;
    errorPayload.value = null;
    authPrompt.value = null;
    try {
      const result = await getHost().loadSpec(target, controller.signal);
      // нас обогнала более свежая загрузка — её результат уже на экране, молчим
      if (stale()) return;
      if (!result.ok) {
        if (result.needsAuth && result.loginUrl) {
          authPrompt.value = { loginUrl: result.loginUrl, origin: result.origin ?? '', source: target };
        }
        // код едет полем, а не через message: Error здесь только транспорт до catch
        throw new SpecError(result.code ?? 'technical', result.params);
      }
      const parsed = result.spec as OpenApiSpec;
      endpoints.value = buildEndpointIndex(parsed); // бросит понятную ошибку, если это не OpenAPI 3.x
      spec.value = parsed;
      sessionSource.value = result.sessionSource;
      hostStorage.set(STORAGE_KEY, target);
      // в историю пишем только то, что реально загрузилось: опечатки в ней не нужны
      saveRecent(addRecentSource(recent.value, target));
    } catch (e) {
      // Отменённая загрузка возвращается сюда же с кодом отмены или таймаута.
      // Показывать это нельзя: пользователь уже ушёл на другой источник, и ошибка
      // затёрла бы его результат.
      if (stale()) return;
      spec.value = null;
      sessionSource.value = undefined;
      endpoints.value = [];
      // сюда же приходит SpecError из buildEndpointIndex — форма payload у них общая
      errorPayload.value =
        e instanceof SpecError ? { code: e.code, params: e.params } : technicalError(e);
    } finally {
      // индикатор снимает только актуальная загрузка: иначе он погас бы на ответе
      // прежней, пока текущая ещё идёт
      if (!stale()) loading.value = false;
      if (inFlight === controller) inFlight = null;
    }
  }

  /** Сохранить куку на стороне хоста и сразу повторить загрузку. */
  async function saveCookieAndRetry(cookie: string) {
    const prompt = authPrompt.value;
    if (!prompt) return;
    const saved = await getHost().saveAuthCookie(prompt.origin || prompt.loginUrl, cookie, prompt.source);
    if (authPrompt.value !== prompt || source.value.trim() !== prompt.source) return;
    if (!saved.ok) {
      errorPayload.value = { code: saved.code ?? 'source.cookieSaveFailed', params: saved.params };
      return;
    }
    await load();
  }

  /** Выбор из истории: подставляем в строку ввода и сразу грузим. */
  async function loadRecent(value: string) {
    source.value = value;
    await load();
  }

  function forgetRecent(value: string) {
    saveRecent(removeRecentSource(recent.value, value));
  }

  function renameRecent(value: string, name: string) {
    saveRecent(renameRecentSource(recent.value, value, name));
  }

  return {
    source,
    spec,
    sessionSource,
    endpoints,
    loading,
    error,
    authPrompt,
    recent,
    load,
    loadRecent,
    forgetRecent,
    renameRecent,
    saveCookieAndRetry,
  };
}

function readSavedSource(): string {
  return hostStorage.get(STORAGE_KEY) ?? '';
}
