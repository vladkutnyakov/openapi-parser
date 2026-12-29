import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { LOOPBACK_REDIRECT_URI, oauthLogin } from '../src/oauth-login';

const AUTHORIZE = `https://id.example.test/authorize?response_type=code&client_id=cli&redirect_uri=${encodeURIComponent(
  LOOPBACK_REDIRECT_URI,
)}&state=s3cr3t`;

function callbackUrl(params: Record<string, string>): string {
  const url = new URL(LOOPBACK_REDIRECT_URI);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

/** Порт после завершения login должен быть снова свободен. */
async function portIsFree(): Promise<boolean> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const probe = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(43821, '127.0.0.1', resolve);
      });
      return true;
    } catch {
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      probe.close();
    }
  }
  return false;
}

describe('oauthLogin', () => {
  it('отклоняет не-HTTPS URL, чужой redirect_uri и отсутствие state', async () => {
    const openBrowser = () => {};
    await expect(oauthLogin('http://id.example.test/authorize?state=s', LOOPBACK_REDIRECT_URI, { openBrowser })).rejects.toThrow();
    await expect(
      oauthLogin(AUTHORIZE.replace(encodeURIComponent(LOOPBACK_REDIRECT_URI), encodeURIComponent('http://127.0.0.1:1/cb')), LOOPBACK_REDIRECT_URI, {
        openBrowser,
      }),
    ).rejects.toThrow();
    await expect(
      oauthLogin('https://id.example.test/authorize', LOOPBACK_REDIRECT_URI, { openBrowser }),
    ).rejects.toThrow();
    await expect(
      oauthLogin(AUTHORIZE, 'http://127.0.0.1:43822/callback', { openBrowser }),
    ).rejects.toThrow();
  });

  it('открывает браузер только после bind, сверяет state и возвращает полный callback', async () => {
    let opened: string | undefined;
    let finish!: (error?: unknown) => void;
    const done = new Promise<void>((resolve, reject) => {
      finish = (error) => (error ? reject(error) : resolve());
    });

    const login = oauthLogin(AUTHORIZE, LOOPBACK_REDIRECT_URI, {
      openBrowser: (url) => {
        opened = url;
        void (async () => {
          const wrong = await fetch(callbackUrl({ code: 'bad', state: 'wrong' }));
          expect(wrong.status).toBe(400);
          const answer = await fetch(callbackUrl({ code: 'ok code', state: 's3cr3t' }));
          expect(answer.status).toBe(200);
          expect(await answer.text()).not.toContain('ok code');
        })().then(() => finish(), (e) => finish(e));
      },
    });

    const result = await login;
    await done;
    expect(opened).toBe(AUTHORIZE);
    expect(result).toBe(callbackUrl({ code: 'ok code', state: 's3cr3t' }));
    expect(await portIsFree()).toBe(true);
  });

  it('не открывает браузер и не занимает порт, если bind не удался', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(43821, '127.0.0.1', resolve));
    let opened = false;
    try {
      await expect(
        oauthLogin(AUTHORIZE, LOOPBACK_REDIRECT_URI, {
          openBrowser: () => {
            opened = true;
          },
        }),
      ).rejects.toThrow();
      expect(opened).toBe(false);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
    expect(await portIsFree()).toBe(true);
  });

  it('таймаут закрывает loopback', async () => {
    vi.useFakeTimers();
    try {
      let started!: () => void;
      const listening = new Promise<void>((resolve) => (started = resolve));
      const login = oauthLogin(AUTHORIZE, LOOPBACK_REDIRECT_URI, {
        timeoutMs: 30_000,
        openBrowser: () => started(),
      });
      const assertion = expect(login).rejects.toThrow(/timed out/i);
      await listening;
      vi.runAllTimers();
      await assertion;
    } finally {
      vi.useRealTimers();
    }
    expect(await portIsFree()).toBe(true);
  });

  it('ошибка открытия браузера закрывает loopback', async () => {
    await expect(
      oauthLogin(AUTHORIZE, LOOPBACK_REDIRECT_URI, {
        openBrowser: () => {
          throw new Error('no browser');
        },
      }),
    ).rejects.toThrow(/browser/i);
    expect(await portIsFree()).toBe(true);
  });
});
