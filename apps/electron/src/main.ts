import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { technicalError } from '@vladkutnyakov/qapi-core';
import { loadSpecFromSource, type LoadOutcome } from '@qapi/node';
import { oauthLogin } from '@qapi/node/oauth-login';
import { sendHttpRequest, type HttpRequestInput } from '@qapi/node/request-sender';
import type { BrowserProfile, RequestFile, SpecLoadResult } from '@vladkutnyakov/qapi-plugin-sdk/host';
import { isAuthVaultAvailable, loadAuthVault, saveAuthVault } from './auth-vault';
import { CHANNELS } from './ipc';
import { registerCodex } from './codex';
import { registerMcp } from './mcp-ipc';
import {
  getPluginSecret,
  isPluginSecretsAvailable,
  removePluginSecret,
  setPluginSecret,
} from './plugin-secrets';
import { streamPost } from '@vladkutnyakov/qapi-plugin-sdk/stream-post';
import { clearLogin, loginProfile, logoutProfile, openLogin, profileCookieNames, profileFetch, sessionFetch } from './request-sessions';

app.setName('Qapi');
// Сохраняем плагины, историю и сессии Chromium при обновлении без копирования профиля.
const previousProfile = join(app.getPath('appData'), 'OpenAPI Types Tools');
if (existsSync(previousProfile)) {
  app.setPath('userData', previousProfile);
  app.setPath('sessionData', previousProfile);
}

/** Ручной ввод для закрытой спеки: не делится между спеками с одним origin. */
const authCookies = new Map<string, { origin: string; value: string }>();
/** Отменяемые загрузки: id приходит от страницы, AbortSignal через IPC не переносится. */
const inflight = new Map<string, AbortController>();

function sourceKey(source: string): string {
  const value = source.trim();
  if (!/^https?:\/\//i.test(value)) return resolve(value);
  const url = new URL(value);
  url.hash = '';
  return url.href;
}

/** Исход загрузчика → результат для UI. Тот же перевод делает middleware в вебе. */
function toSpecResult(outcome: LoadOutcome, source: string): SpecLoadResult {
  if (outcome.kind === 'ok') return { ok: true, spec: outcome.spec, sessionSource: source };
  if (outcome.kind === 'needs-auth') {
    return {
      ok: false,
      needsAuth: true,
      code: outcome.code,
      params: outcome.params,
      loginUrl: outcome.loginUrl,
      origin: outcome.origin,
    };
  }
  return { ok: false, code: outcome.code, params: outcome.params };
}

function registerIpc() {
  registerCodex();
  registerMcp();
  ipcMain.handle(CHANNELS.loadSpec, async (_event, id: string, source: string) => {
    const controller = new AbortController();
    inflight.set(id, controller);
    try {
      const target = sourceKey(source);
      const manualCookie = authCookies.get(target);
      return toSpecResult(
        await loadSpecFromSource(target, {
          getCookie: (origin) => manualCookie?.origin === origin ? manualCookie.value : undefined,
          fetchImpl: manualCookie ? undefined : sessionFetch(target),
          signal: controller.signal,
        }),
        target,
      );
    } catch (e) {
      return { ok: false, ...technicalError(e) } satisfies SpecLoadResult;
    } finally {
      inflight.delete(id);
    }
  });

  ipcMain.on(CHANNELS.cancel, (_event, id: string) => inflight.get(id)?.abort());

  ipcMain.handle(CHANNELS.streamPost, async (event, id: string, url: string, token: string, body: string) => {
    if (inflight.has(id)) throw new Error('Duplicate request');
    const controller = new AbortController();
    const stop = () => controller.abort();
    inflight.set(id, controller);
    event.sender.once('destroyed', stop);
    const navigate = (details: Electron.WebContentsDidStartNavigationEventParams) => {
      if (details.isMainFrame && !details.isSameDocument) stop();
    };
    event.sender.on('did-start-navigation', navigate);
    try {
      await streamPost(url, token, body, text => event.senderFrame?.send(CHANNELS.streamText, id, text), controller.signal);
    } finally {
      event.sender.off('destroyed', stop);
      event.sender.off('did-start-navigation', navigate);
      inflight.delete(id);
    }
  });

  ipcMain.handle(CHANNELS.saveAuthCookie, (_event, origin: string, cookie: string, source: string) => {
    if (!source || !URL.canParse(origin)) return { ok: false, code: 'source.cookieSaveFailed' };
    const key = sourceKey(source);
    // У HTTP-источника спеки запросы загрузчика всегда идут на один origin.
    const value = cookie.trim();
    if (value) authCookies.set(key, { origin: new URL(origin).origin, value });
    else authCookies.delete(key);
    return { ok: true };
  });

  ipcMain.handle(CHANNELS.profileLogin, (event, profile: BrowserProfile) => loginProfile(profile, event.sender));
  ipcMain.handle(CHANNELS.profileLogout, (_event, profile: BrowserProfile) => logoutProfile(profile));
  ipcMain.handle(CHANNELS.profileCookies, (_event, profile: BrowserProfile) => profileCookieNames(profile));
  ipcMain.handle(CHANNELS.login, (event, source: string, url: string) => openLogin(source, url, event.sender));
  ipcMain.handle(CHANNELS.logout, async (_event, source: string) => {
    authCookies.delete(source);
    await clearLogin(source);
  });
  ipcMain.handle(CHANNELS.oauthLogin, (_event, url: string, redirectUri: string) =>
    oauthLogin(url, redirectUri, { openBrowser: (target) => shell.openExternal(target) }),
  );

  ipcMain.handle(CHANNELS.sendRequest, async (_event, req: HttpRequestInput, source: string, profile?: BrowserProfile) => {
    try {
      const fetch = profile ? await profileFetch(profile) : sessionFetch(source, req.omitCookies === true);
      const manualCookie = authCookies.get(source);
      const result = await sendHttpRequest(req, {
        fetch,
        getCookie: (origin) => !fetch && manualCookie?.origin === origin ? manualCookie.value : undefined,
      });
      if (result.ok) delete result.headers['set-cookie'];
      return result;
    } catch (e) {
      return {
        ok: false,
        code: 'request.network',
        params: { message: e instanceof Error ? e.message : String(e) },
      };
    }
  });

  ipcMain.on(CHANNELS.authVaultAvailable, (event) => {
    event.returnValue = isAuthVaultAvailable();
  });
  ipcMain.handle(CHANNELS.authVaultLoad, () => loadAuthVault());
  ipcMain.handle(CHANNELS.authVaultSave, (_event, data: unknown) => {
    if (typeof data !== 'string') throw new TypeError('auth vault data must be a string');
    return saveAuthVault(data);
  });

  ipcMain.on(CHANNELS.secretsAvailable, (event) => {
    event.returnValue = isPluginSecretsAvailable();
  });
  ipcMain.handle(CHANNELS.secretsGet, (_event, pluginId: string, key: string) => getPluginSecret(pluginId, key));
  ipcMain.handle(CHANNELS.secretsSet, (_event, pluginId: string, key: string, value: string) =>
    setPluginSecret(pluginId, key, value));
  ipcMain.handle(CHANNELS.secretsRemove, (_event, pluginId: string, key: string) =>
    removePluginSecret(pluginId, key));

  ipcMain.handle(CHANNELS.copyText, async (_event, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle(CHANNELS.openExternal, async (_event, url: string) => {
    // только http(s): file:// и кастомные схемы из чужой спеки запускать нельзя
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
  });

  ipcMain.handle(CHANNELS.pickFile, async () => {
    const picked = await dialog.showOpenDialog({ properties: ['openFile'] });
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (!file) return null;
    try {
      const data: RequestFile = {
        name: basename(file),
        type: '',
        data: (await readFile(file)).toString('base64'),
      };
      return data;
    } catch {
      return null;
    }
  });

  ipcMain.handle(CHANNELS.pickTextFile, async () => {
    const picked = await dialog.showOpenDialog({ properties: ['openFile'] });
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (!file) return null;
    try {
      return { name: basename(file), text: await readFile(file, 'utf-8') };
    } catch {
      return null; // контракт хоста: отмена и сбой чтения молчат
    }
  });

  ipcMain.handle(CHANNELS.saveTextFile, async (_event, suggestedName: string, text: string) => {
    const target = await dialog.showSaveDialog({ defaultPath: suggestedName });
    if (target.canceled || !target.filePath) return;
    try {
      await writeFile(target.filePath, text, 'utf-8');
    } catch {
      // контракт хоста: отмена и сбой записи молчат
    }
  });
  ipcMain.handle(CHANNELS.saveFile, async (_event, suggestedName: string, data: string) => {
    const target = await dialog.showSaveDialog({ defaultPath: suggestedName });
    if (target.canceled || !target.filePath) return;
    try {
      await writeFile(target.filePath, Buffer.from(data, 'base64'));
    } catch {
      // контракт хоста: отмена и сбой записи молчат
    }
  });
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: app.getName(),
    // иконка окна и панели задач: тот же файл, что vite кладёт из public/ в dist/
    icon: join(__dirname, '..', 'dist', 'icon.png'),
    autoHideMenuBar: true, // меню нужно редко; Alt возвращает его обратно
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  void window.loadFile(join(__dirname, '..', 'dist', 'index.html'));
}

void app.whenReady().then(() => {
  registerIpc();
  createWindow();
  // macOS: окно возвращается из дока, когда других окон не осталось
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
