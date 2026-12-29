import { BrowserWindow, session, type Session, type WebContents } from 'electron';
import { once } from 'node:events';

const sessions = new Map<string, { browser: Session; window?: BrowserWindow }>();
let nextPartition = 0;

function httpUrl(value: string): URL | undefined {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
    return url;
  }
}

export function sessionFetch(source: string, omitCookies = false): typeof fetch | undefined {
  const browser = sessions.get(source)?.browser;
  if (browser) {
    return (input, init) => browser.fetch(input instanceof URL ? input.href : input, {
      ...init,
      credentials: omitCookies ? 'omit' : 'include',
    });
  }
}

export async function openLogin(source: string, address: string, sender: WebContents): Promise<boolean> {
  const url = httpUrl(address);
  if (!url || !source) return false;

  let state = sessions.get(source);
  if (!state) {
    // Без `persist:`. Новый раздел после выхода не получит даже куки запоздавшего запроса.
    const browser = session.fromPartition(`request-auth-${++nextPartition}`, { cache: false });
    browser.setPermissionCheckHandler(() => false);
    browser.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    browser.on('will-download', (event) => event.preventDefault());
    state = { browser };
    sessions.set(source, state);
  }
  if (state.window) {
    state.window.focus();
    return false;
  }

  const parent = BrowserWindow.fromWebContents(sender) ?? undefined;
  const window = new BrowserWindow({
    parent,
    modal: parent !== undefined,
    width: 920,
    height: 720,
    autoHideMenuBar: true,
    webPreferences: {
      session: state.browser,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  state.window = window;
  // Окно показывает чужой сайт: без preload, внешних протоколов и дочерних окон.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const allowNavigation = (event: Electron.Event & { url: string }) => {
    if (!httpUrl(event.url)) event.preventDefault();
  };
  window.webContents.on('will-frame-navigate', allowNavigation);
  window.webContents.on('will-redirect', allowNavigation);
  const closed = once(window, 'closed');
  try {
    await window.loadURL(url.href);
    await closed;
    return true;
  } catch {
    if (!window.isDestroyed()) window.destroy();
    return false;
  } finally {
    state.window = undefined;
  }
}

export async function clearLogin(source: string): Promise<void> {
  const state = sessions.get(source);
  if (!state) return;
  sessions.delete(source);
  state.window?.destroy();
  await state.browser.closeAllConnections();
  await state.browser.clearStorageData();
}
