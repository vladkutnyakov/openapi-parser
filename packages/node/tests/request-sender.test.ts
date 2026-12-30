import { describe, expect, it } from 'vitest';
import { sendHttpRequest } from '../src/request-sender';

function response(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return {
    status: init.status ?? 200,
    statusText: 'OK',
    headers: new Headers(init.headers ?? {}),
    text: () => Promise.resolve(body),
  } as Response;
}

function fetchReturning(res: Response, spy?: (url: string, init: RequestInit) => void) {
  return ((url: string, init: RequestInit) => {
    spy?.(url, init);
    return Promise.resolve(res);
  }) as unknown as typeof fetch;
}

describe('sendHttpRequest', () => {
  it('добавляет куку, если заголовок cookie не задан явно', async () => {
    let sent: Record<string, string> = {};
    await sendHttpRequest(
      { url: 'http://api.test/users', method: 'GET' },
      {
        fetch: fetchReturning(response('{}'), (_url, init) => {
          sent = init.headers as Record<string, string>;
        }),
        getCookie: () => 'SESSION=1',
      },
    );
    expect(sent.cookie).toBe('SESSION=1');
  });

  it('не перекрывает куку, заданную явно', async () => {
    let sent: Record<string, string> = {};
    await sendHttpRequest(
      { url: 'http://api.test/users', method: 'GET', headers: { Cookie: 'MINE=1' } },
      {
        fetch: fetchReturning(response('{}'), (_url, init) => {
          sent = init.headers as Record<string, string>;
        }),
        getCookie: () => 'SESSION=1',
      },
    );
    expect(sent.Cookie).toBe('MINE=1');
    expect(sent.cookie).toBeUndefined();
  });

  it('omitCookies не подставляет сохранённую куку и не спрашивает её', async () => {
    let sent: Record<string, string> = {};
    let asked = false;
    await sendHttpRequest(
      { url: 'http://api.test/users', method: 'GET', omitCookies: true },
      {
        fetch: fetchReturning(response('{}'), (_url, init) => {
          sent = init.headers as Record<string, string>;
        }),
        getCookie: () => {
          asked = true;
          return 'SESSION=1';
        },
      },
    );
    expect(asked).toBe(false);
    expect(sent.cookie).toBeUndefined();
  });

  it('omitCookies оставляет явный заголовок Cookie', async () => {
    let sent: Record<string, string> = {};
    await sendHttpRequest(
      { url: 'http://api.test/users', method: 'GET', headers: { Cookie: 'MINE=1' }, omitCookies: true },
      {
        fetch: fetchReturning(response('{}'), (_url, init) => {
          sent = init.headers as Record<string, string>;
        }),
        getCookie: () => 'SESSION=1',
      },
    );
    expect(sent.Cookie).toBe('MINE=1');
    expect(sent.cookie).toBeUndefined();
  });

  it('не следует за редиректами — иначе 302 вернулся бы как 200', async () => {
    let redirect: unknown;
    await sendHttpRequest(
      { url: 'http://api.test/users', method: 'GET' },
      {
        fetch: fetchReturning(response('', { status: 302 }), (_url, init) => {
          redirect = init.redirect;
        }),
        getCookie: () => undefined,
      },
    );
    expect(redirect).toBe('manual');
  });

  it('молчащий сервер даёт таймаут', async () => {
    const hanging = ((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }) as unknown as typeof fetch;
    const outcome = await sendHttpRequest(
      { url: 'http://api.test/slow', method: 'GET' },
      { fetch: hanging, timeoutMs: 10 },
    );
    expect(outcome).toEqual({ ok: false, code: 'request.timeout', params: { seconds: 0 } });
  });

  it('не-http протокол — badRequest', async () => {
    const outcome = await sendHttpRequest({ url: 'ftp://api.test/users', method: 'GET' }, {
      fetch: fetchReturning(response('{}')),
    });
    expect(outcome).toEqual({ ok: false, code: 'request.badRequest' });
  });

  it('тело больше лимита обрезается с пометкой', async () => {
    const outcome = await sendHttpRequest(
      { url: 'http://api.test/big', method: 'GET' },
      { fetch: fetchReturning(response('abcdefghij')), maxBodyBytes: 4 },
    );
    expect(outcome).toMatchObject({ ok: true, body: 'abcd', truncated: true });
  });

  it('бинарный ответ возвращает файл для скачивания', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1]);
    const binary = {
      status: 200,
      statusText: 'OK',
      headers: new Headers({
        'content-type': 'image/png',
        'content-disposition': 'attachment; filename="logo.png"',
      }),
      arrayBuffer: () => Promise.resolve(bytes.buffer),
    } as unknown as Response;
    const outcome = await sendHttpRequest(
      { url: 'http://api.test/logo', method: 'GET' },
      { fetch: fetchReturning(binary) },
    );
    expect(outcome).toMatchObject({
      ok: true,
      body: '',
      file: { name: 'logo.png', type: 'image/png' },
    });
    expect(outcome.ok && Buffer.from(outcome.file?.data ?? '', 'base64')).toEqual(Buffer.from(bytes));
  });

  it('бинарный ответ без Content-Disposition берёт имя из URL', async () => {
    const binary = {
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/pdf' }),
      arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer),
    } as unknown as Response;
    const outcome = await sendHttpRequest(
      { url: 'http://api.test/files/report.pdf', method: 'GET' },
      { fetch: fetchReturning(binary) },
    );
    expect(outcome).toMatchObject({ ok: true, body: '', file: { name: 'report.pdf', type: 'application/pdf' } });
  });

  it('текстовое вложение отдаёт и тело, и файл для скачивания', async () => {
    const outcome = await sendHttpRequest(
      { url: 'http://api.test/export', method: 'GET' },
      {
        fetch: fetchReturning(response('a,b\n1,2', {
          headers: {
            'content-type': 'text/csv',
            'content-disposition': 'attachment; filename="rows.csv"',
          },
        })),
      },
    );
    expect(outcome).toMatchObject({
      ok: true,
      body: 'a,b\n1,2',
      file: { name: 'rows.csv', type: 'text/csv' },
    });
  });

  it('обрезанный бинарный ответ не предлагается как файл', async () => {
    const binary = {
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/pdf' }),
      arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3, 4]).buffer),
    } as unknown as Response;
    const outcome = await sendHttpRequest(
      { url: 'http://api.test/file.pdf', method: 'GET' },
      { fetch: fetchReturning(binary), maxBodyBytes: 2 },
    );
    expect(outcome).toMatchObject({ ok: true, body: '', truncated: true });
    expect(outcome.ok && outcome.file).toBeUndefined();
  });

  it('заголовки ответа и статус попадают в результат', async () => {
    const outcome = await sendHttpRequest(
      { url: 'http://api.test/users', method: 'GET' },
      { fetch: fetchReturning(response('{"a":1}', { status: 201, headers: { 'content-type': 'application/json' } })) },
    );
    expect(outcome).toMatchObject({
      ok: true,
      status: 201,
      body: '{"a":1}',
      truncated: false,
    });
    expect(outcome.ok && outcome.headers['content-type']).toBe('application/json');
  });

  it('собирает multipart/form-data из текстовых и файловых частей', async () => {
    let sentHeaders: Record<string, string> = {};
    let sentBody: unknown;
    await sendHttpRequest(
      {
        url: 'http://api.test/upload',
        method: 'POST',
        headers: { 'Content-Type': 'multipart/form-data; boundary=manual' },
        multipart: [
          { name: 'description', value: 'hello' },
          { name: 'file', file: { name: 'note.txt', type: '', data: Buffer.from('file-body').toString('base64') } },
        ],
      },
      {
        fetch: fetchReturning(response('{}'), (_url, init) => {
          sentHeaders = init.headers as Record<string, string>;
          sentBody = init.body;
        }),
      },
    );
    expect(sentBody).toBeInstanceOf(FormData);
    const form = sentBody as FormData;
    expect(form.get('description')).toBe('hello');
    const file = form.get('file');
    expect(file).toBeInstanceOf(Blob);
    expect((file as Blob).size).toBe(9);
    expect((file as Blob).type).toBe('text/plain');
    expect(sentHeaders['Content-Type']).toBeUndefined();
    expect(sentHeaders['content-type']).toBeUndefined();
  });

  it('сетевой сбой отдаёт сообщение движка как есть', async () => {
    const failing = (() => Promise.reject(new Error('fetch failed'))) as unknown as typeof fetch;
    const outcome = await sendHttpRequest(
      { url: 'http://api.test/users', method: 'GET' },
      { fetch: failing },
    );
    expect(outcome).toEqual({ ok: false, code: 'request.network', params: { message: 'fetch failed' } });
  });
});
