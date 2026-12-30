import { technicalError } from '@vladkutnyakov/qapi-core';
import type { HostBridge } from '@vladkutnyakov/qapi-plugin-sdk/host';
import type { DesktopApi } from './ipc';

declare global {
  /** Объект, который выставляет preload; до его загрузки страница о нём не знает. */
  interface Window {
    desktop?: DesktopApi;
  }
}

/**
 * Реализация хоста для окна Electron. Спека, запросы, буфер и диалоги живут в main:
 * странице недоступен Node, а браузеру мешали бы file:// и CORS.
 */
export function createElectronHost(): HostBridge {
  const api = window.desktop;
  if (!api) throw new Error('preload не загрузился: window.desktop отсутствует');

  let nextId = 0;

  return {
    // окно — обычная страница Chromium, поэтому навигация живёт в hash, как в вебе
    kind: 'web',
    codex: api.codex,
    mcp: api.mcp,

    // navigator.language бывает 'ru-RU', 'ru', 'en-GB' — приводим к нашим двум
    locale: navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en',

    async streamPost(url, token, body, onText, signal) {
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      const cancel = () => api.cancel(id);
      signal.addEventListener('abort', cancel, { once: true });
      try {
        await api.streamPost(id, url, token, body, onText);
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },

    async loadSpec(source, signal) {
      if (signal?.aborted) return { ok: false, code: 'source.aborted' };
      const id = `spec-${nextId++}`;
      // отмена уезжает отдельным сообщением: main обрывает загрузку у себя, а мы
      // перестаём ждать — тот же приём, что в webview расширения
      const cancel = () => api.cancel(id);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        return await api.loadSpec(id, source);
      } catch (e) {
        return { ok: false, ...technicalError(e) };
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },

    saveAuthCookie: (origin, cookie, source = '') => api.saveAuthCookie(origin, cookie, source),
    sendRequest: (req, source = '', profile) => api.sendRequest(req, source, profile),
    // Без защищённого backend не показываем «сохранять»: платформа считает vault доступным
    ...(api.authVaultAvailable
      ? {
          authVault: {
            load: () => api.authVaultLoad(),
            save: (data: string) => api.authVaultSave(data),
          },
        }
      : {}),
    ...(api.secretsAvailable
      ? {
          secrets: {
            get: (pluginId: string, key: string) => api.secretsGet(pluginId, key),
            set: (pluginId: string, key: string, value: string) => api.secretsSet(pluginId, key, value),
            remove: (pluginId: string, key: string) => api.secretsRemove(pluginId, key),
          },
        }
      : {}),
    requestSession: { login: api.login, logout: api.logout, browser: api.browser },
    oauthLogin: (url, redirectUri) => api.oauthLogin(url, redirectUri),
    copyText: api.copyText,
    openExternal: api.openExternal,
    pickTextFile: api.pickTextFile,
    pickFile: api.pickFile,
    saveTextFile: api.saveTextFile,
    saveFile: api.saveFile,

    // localStorage есть у самого окна и синхронен — геттер обязан быть таким,
    // поэтому обмена с main здесь нет. Ошибки глушим: без хранилища приложение
    // должно работать, как и в вебе с запрещённым localStorage.
    storage: {
      get(key: string) {
        try {
          return localStorage.getItem(key);
        } catch {
          return null;
        }
      },
      set(key: string, value: string) {
        try {
          localStorage.setItem(key, value);
        } catch {
          // file:// без хранилища и приватный режим: состояние просто не переживёт перезапуск
        }
      },
    },
  };
}
