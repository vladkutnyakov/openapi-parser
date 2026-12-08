import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { technicalError } from '@openapi-parser/core';
import { loadSpecFromSource, type LoadOutcome } from '@openapi-parser/core/node';
import { sendHttpRequest, type HttpRequestInput } from '@openapi-parser/core/request-sender';
import type { SpecLoadResult } from '@openapi-parser/ui';
import { CHANNELS } from './ipc';

// Имя до любого обращения к путям: от него зависит папка состояния (userData),
// и без этого она называлась бы по имени npm-пакета — @openapi-parser/desktop.
app.setName('OpenAPI Types Tools');

/** Кука на origin живёт в памяти процесса — как Map у middleware дев-сервера веб-версии. */
const authCookies = new Map<string, string>();
/** Отменяемые загрузки: id приходит от страницы, AbortSignal через IPC не переносится. */
const inflight = new Map<string, AbortController>();

/** Исход загрузчика → результат для UI. Тот же перевод делает middleware в вебе. */
function toSpecResult(outcome: LoadOutcome): SpecLoadResult {
  if (outcome.kind === 'ok') return { ok: true, spec: outcome.spec };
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
  ipcMain.handle(CHANNELS.loadSpec, async (_event, id: string, source: string) => {
    const controller = new AbortController();
    inflight.set(id, controller);
    try {
      // путь резолвится здесь: загрузчик ждёт готовый абсолютный путь
      const target = /^https?:\/\//i.test(source.trim()) ? source.trim() : resolve(source.trim());
      return toSpecResult(
        await loadSpecFromSource(target, {
          getCookie: (origin) => authCookies.get(origin),
          signal: controller.signal,
        }),
      );
    } catch (e) {
      return { ok: false, ...technicalError(e) } satisfies SpecLoadResult;
    } finally {
      inflight.delete(id);
    }
  });

  ipcMain.on(CHANNELS.cancel, (_event, id: string) => inflight.get(id)?.abort());

  ipcMain.handle(CHANNELS.saveAuthCookie, async (_event, origin: string, cookie: string) => {
    const value = cookie.trim();
    if (value) authCookies.set(origin, value);
    else authCookies.delete(origin);
    return { ok: true };
  });

  ipcMain.handle(CHANNELS.sendRequest, async (_event, req: HttpRequestInput) => {
    try {
      // та же Map, что у загрузки: кука сохранена один раз на origin
      return await sendHttpRequest(req, { getCookie: (origin) => authCookies.get(origin) });
    } catch (e) {
      return {
        ok: false,
        code: 'request.network',
        params: { message: e instanceof Error ? e.message : String(e) },
      };
    }
  });

  ipcMain.handle(CHANNELS.copyText, async (_event, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle(CHANNELS.openExternal, async (_event, url: string) => {
    // только http(s): file:// и кастомные схемы из чужой спеки запускать нельзя
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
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
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: 'OpenAPI Types Tools',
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
