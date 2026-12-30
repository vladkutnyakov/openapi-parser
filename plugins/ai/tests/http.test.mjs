import { test } from 'vitest';
import assert from 'node:assert/strict';
import * as vue from 'vue';
import { createHttpTools, expandHttpContext } from '../src/http.ts';

function fixtureSpec() {
  const user = { $ref: '#/components/schemas/User' };
  return {
    openapi: '3.0.0',
    info: { title: 'Test API', version: '1' },
    servers: [{ url: 'https://api.test' }],
    paths: {
      '/users': {
        post: {
          operationId: 'createUser',
          requestBody: {
            content: {
              'application/json': {
                schema: { type: 'object', properties: { name: { type: 'string' } } },
              },
              'text/plain': { schema: { type: 'string' } },
            },
          },
          responses: {
            201: { description: 'Created', content: { 'application/json': { schema: user } } },
            400: {
              description: 'Bad request',
              content: { 'application/json': { schema: { type: 'object', required: ['message'], properties: { message: { type: 'string' } } } } },
            },
          },
        },
        get: {
          operationId: 'listUsers',
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer' } },
            { name: 'X-Trace', in: 'header', schema: { type: 'string' } },
          ],
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: { type: 'array', items: user } } } },
          },
        },
      },
    },
    components: {
      schemas: {
        User: {
          type: 'object',
          required: ['id', 'name'],
          properties: {
            id: { type: 'integer' },
            name: { type: 'string' },
          },
        },
      },
    },
  };
}

function fixtureEndpoint(spec, method = 'POST', path = '/users') {
  const pathItem = spec.paths[path];
  const operation = pathItem[method.toLowerCase()];
  return {
    id: `${method.toLowerCase()} ${path}`,
    method,
    path,
    pathItem,
    operation,
    operationId: operation.operationId,
    tags: operation.tags ?? [],
  };
}

function makeBridge(overrides = {}) {
  const { result: initialResult = null, ...initialOverrides } = overrides;
  const initial = {
    endpointId: 'post /users',
    method: 'POST',
    url: 'https://api.test/users',
    path: '/users',
    serverUrl: 'https://api.test',
    headers: { 'content-type': 'application/json' },
    query: {},
    pathParams: {},
    contentType: 'application/json',
    body: '{"name":"Иван"}',
    multipart: [],
    auth: { id: 'none', name: 'none', anonymous: true },
    fingerprint: '',
    sending: false,
    ...initialOverrides,
  };
  let state = initial;
  let lastResult = initialResult;
  const sent = [];
  const bridge = {
    draft() {
      if (state === null) return null;
      return {
        ...state,
        headers: { ...state.headers },
        query: { ...state.query },
        pathParams: { ...state.pathParams },
        multipart: (state.multipart ?? []).map(part => ({ ...part })),
        auth: state.auth ? { ...state.auth } : undefined,
        fingerprint: JSON.stringify({ ...state, fingerprint: '' }),
      };
    },
    edit(patch) {
      state = {
        ...state,
        ...patch,
        headers: patch.headers ? { ...state.headers, ...patch.headers } : state.headers,
        query: patch.query ? { ...state.query, ...patch.query } : state.query,
      };
      state.fingerprint = JSON.stringify({ ...state, fingerprint: '' });
      return bridge.draft();
    },
    async send() {
      sent.push(JSON.parse(JSON.stringify(state)));
      const response = typeof lastResult === 'function'
        ? lastResult(state)
        : lastResult ?? {
            ok: true,
            status: 201,
            statusText: 'Created',
            headers: { 'content-type': 'application/json' },
            body: '{"id":42,"name":"Иван"}',
            truncated: false,
            durationMs: 12,
          };
      lastResult = response;
      return response;
    },
    result() {
      return lastResult;
    },
  };
  return {
    bridge,
    sent,
    mutate(patch) {
      state = { ...state, ...patch, fingerprint: JSON.stringify({ ...state, ...patch, fingerprint: '' }) };
    },
    setResult(value) {
      lastResult = value;
    },
  };
}

function makeContext({ spec = fixtureSpec(), endpoint, bridge, source = 'https://spec.test/openapi.json', create = true } = {}) {
  const activeEndpoint = endpoint ?? fixtureEndpoint(spec, 'POST', '/users');
  let overlay;
  let disposed = false;
  const ctx = {
    spec: {
      current: spec,
      source,
      recent: [],
      resolve(pointer) {
        if (!pointer.startsWith('#/')) return undefined;
        let current = spec;
        for (const raw of pointer.slice(2).split('/')) {
          const key = decodeURIComponent(raw.replace(/~1/g, '/').replace(/~0/g, '~'));
          current = current && typeof current === 'object' ? current[key] : undefined;
        }
        return current;
      },
    },
    endpoint: { current: activeEndpoint, list: [activeEndpoint] },
    ui: {
      vue,
      registerOverlay(item) {
        if (overlay) throw new Error('Duplicate overlay id');
        overlay = item;
        disposed = false;
        return () => {
          if (overlay === item) overlay = undefined;
          disposed = true;
        };
      },
    },
    app: {},
    get(name) {
      return name === 'requestForm' ? bridge : undefined;
    },
    effect(fn) {
      fn();
      return () => {};
    },
  };
  function createTools(signal = new AbortController().signal) {
    const tools = createHttpTools(ctx, signal);
    return {
      tools,
      tool(name) {
        return tools.find(item => item.name === name);
      },
    };
  }
  const instance = create ? createTools() : null;
  return {
    ctx,
    tools: instance?.tools ?? [],
    tool(name) {
      return instance?.tool(name) ?? createTools().tool(name);
    },
    create: createTools,
    overlay: () => overlay,
    disposed: () => disposed,
  };
}

function collectText(vnode) {
  if (typeof vnode === 'string' || typeof vnode === 'number') return String(vnode);
  if (!vnode || typeof vnode !== 'object') return '';
  if (Array.isArray(vnode)) return vnode.map(collectText).join('\n');
  if (Array.isArray(vnode.children)) return vnode.children.map(collectText).join('\n');
  if (typeof vnode.children === 'string') return vnode.children;
  return '';
}

function findAction(vnode, action) {
  if (!vnode || typeof vnode !== 'object') return null;
  if (vnode.props?.['data-action'] === action) return vnode;
  if (Array.isArray(vnode.children)) {
    for (const child of vnode.children) {
      const found = findAction(child, action);
      if (found) return found;
    }
  }
  return null;
}

async function clickOverlay(env, action) {
  const overlay = env.overlay();
  assert.ok(overlay, 'approval overlay should be registered');
  assert.equal(overlay.visible(), true);
  const vnode = overlay.render();
  const button = findAction(vnode, action);
  assert.ok(button, `button ${action} should exist`);
  button.props.onClick();
}

test('create then read by returned id requires two independent approvals, server change invalidates GET', async () => {
  const spec = fixtureSpec();
  spec.paths['/users/{id}'] = { get: { responses: { 200: spec.paths['/users'].post.responses[201] } } };
  const form = makeBridge();
  const env = makeContext({ spec, bridge: form.bridge });
  const send = () => env.tool('http_send').run({});
  const create = send();
  await clickOverlay(env, 'approve');
  const id = JSON.parse(JSON.parse(await create).response.body).id;
  env.ctx.endpoint.current = fixtureEndpoint(spec, 'GET', '/users/{id}');
  const url = `https://api.test/users/${id}`;
  form.mutate({ endpointId:env.ctx.endpoint.current.id, method:'GET', body:null, url });
  const stale = send();
  form.mutate({ url:'https://other.invalid/users/42' });
  await clickOverlay(env, 'approve');
  assert.equal(JSON.parse(await stale).cancelled, true);
  form.mutate({ url });
  form.setResult({ok:true,status:200,body:'{"id":42,"name":"Иван"}',headers:{'content-type':'application/json'}});
  const read = send();
  assert.equal(form.sent.length,1);
  await clickOverlay(env, 'approve');
  assert.equal(JSON.parse(await read).schema.valid,true);
  assert.deepEqual(form.sent.map(s => s.url), ['https://api.test/users','https://api.test/users/42']);
});

test('abort between actions removes approval UI and blocks another send', async () => {
  const form = makeBridge();
  const env = makeContext({bridge:form.bridge,create:false});
  const controller = new AbortController();
  const tools = env.create(controller.signal);
  const post = tools.tool('http_send').run({});
  await clickOverlay(env,'approve');
  await post;
  controller.abort();
  assert.equal(env.disposed(),true);
  assert.equal(JSON.parse(await tools.tool('http_send').run({})).cancelled,true);
  assert.equal(form.sent.length,1);
});

test('draft and edit touch the live form, survive sanitization and reject secrets', async () => {
  const form = makeBridge({
    headers: { Authorization: 'Bearer supersecret', 'X-Trace': 't1', 'content-type': 'application/json' },
    auth: { id: 'profile-1', name: 'Main profile', anonymous: false },
  });
  const env = makeContext({ bridge: form.bridge });

  const draft = JSON.parse(await env.tool('http_draft').run({}));
  assert.equal(draft.ok, true);
  assert.equal(draft.request.method, 'POST');
  assert.equal(draft.request.url, 'https://api.test/users');
  assert.equal(draft.request.headers.Authorization, '[redacted]');
  assert.equal(draft.request.headers['X-Trace'], 't1');
  assert.equal(draft.request.auth.name, 'Main profile');
  assert.equal(draft.request.auth.id, 'profile-1');
  assert.doesNotMatch(JSON.stringify(draft), /supersecret/);

  const invalidHeader = JSON.parse(await env.tool('http_edit').run({ headers: { Authorization: 'Bearer x' } }));
  assert.equal(invalidHeader.ok, false);
  assert.match(invalidHeader.error, /нельзя менять/);
  assert.equal(form.sent.length, 0);

  const edited = JSON.parse(await env.tool('http_edit').run({
    body: '{"name":"Пётр"}',
    query: { limit: '10' },
    pathParams: { id: '7' },
  }));
  assert.equal(edited.ok, true);
  assert.equal(edited.request.body, '{"name":"Пётр"}');
  assert.equal(edited.request.query.limit, '10');
  assert.match(edited.note, /Подтверждение отменено/);

  const preview = JSON.parse(await env.tool('http_preview').run({}));
  assert.equal(preview.ok, true);
  assert.match(preview.preview, /^POST https:\/\/api\.test\/users/m);
  assert.match(preview.preview, /Профиль: Main profile \(profile-1\)/);
  assert.match(preview.preview, /\{"name":"Пётр"\}/);
  assert.doesNotMatch(preview.preview, /supersecret/);

  const unknown = JSON.parse(await env.tool('http_edit').run({ url: 'https://evil.test' }));
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Неизвестное поле/);
});

test('POST waits for approval, shows exact preview, then sends once and sanitizes response', async () => {
  const form = makeBridge({
    auth: { id: 'profile-1', name: 'Main profile', anonymous: false },
    result: {
      ok: true,
      status: 201,
      statusText: 'Created',
      headers: {
        'content-type': 'application/json',
        'set-cookie': 'SESSION=secret',
        Authorization: 'Bearer topsecret',
      },
      body: JSON.stringify({
        id: 42,
        name: 'Иван',
        access_token: 'token-value',
        nested: { password: 'parol' },
      }),
      truncated: false,
      durationMs: 10,
    },
  });
  const env = makeContext({ bridge: form.bridge });
  const running = env.tool('http_send').run({});
  assert.equal(form.sent.length, 0, 'no HTTP before user approval');
  assert.equal(env.overlay().visible(), true);
  const dialogText = collectText(env.overlay().render());
  assert.match(dialogText, /POST https:\/\/api\.test\/users/);
  assert.match(dialogText, /Профиль: Main profile \(profile-1\)/);
  assert.match(dialogText, /\{"name":"Иван"\}/);

  await clickOverlay(env, 'approve');
  const result = JSON.parse(await running);
  assert.equal(result.ok, true);
  assert.equal(result.sent, true);
  assert.equal(form.sent.length, 1);
  assert.equal(form.sent[0].body, '{"name":"Иван"}');
  assert.equal(result.response.status, 201);
  assert.equal(result.response.headers['set-cookie'], undefined);
  assert.doesNotMatch(JSON.stringify(result.response), /SESSION=secret|topsecret|token-value|parol/);
  const body = JSON.parse(result.response.body);
  assert.equal(body.id, 42);
  assert.equal(body.name, 'Иван');
  assert.equal(body.access_token, '[redacted]');
  assert.equal(body.nested.password, '[redacted]');
  assert.equal(result.schema.checked, true);
  assert.equal(result.schema.valid, true);
  assert.equal(env.overlay().visible(), false);
});

test('GET requires approval and any edit cancels the pending confirmation', async () => {
  const spec = fixtureSpec();
  const endpoint = fixtureEndpoint(spec, 'GET', '/users');
  const form = makeBridge({
    endpointId: 'get /users',
    method: 'GET',
    body: null,
    headers: {},
    url: 'https://api.test/users?limit=10',
    query: { limit: '10' },
    result: {
      ok: true, status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' },
      body: '[{"id":1,"name":"Иван"}]', truncated: false, durationMs: 4,
    },
  });
  const env = makeContext({ spec, endpoint, bridge: form.bridge });

  const pending = env.tool('http_send').run({});
  assert.equal(form.sent.length, 0);
  await env.tool('http_edit').run({ query: { limit: '20' } });
  const cancelled = JSON.parse(await pending);
  assert.equal(cancelled.cancelled, true);
  assert.equal(form.sent.length, 0, 'edit must cancel approval without sending');

  const second = env.tool('http_send').run({});
  assert.equal(form.sent.length, 0);
  await clickOverlay(env, 'approve');
  const result = JSON.parse(await second);
  assert.equal(result.ok, true);
  assert.equal(form.sent.length, 1);
  assert.equal(form.sent[0].method, 'GET');
  assert.equal(result.schema.valid, true);
});

test('external draft mutation while dialog is open cancels sending', async () => {
  const form = makeBridge();
  const env = makeContext({ bridge: form.bridge });
  const pending = env.tool('http_send').run({});
  form.mutate({ body: '{"name":"Другой"}' });
  await clickOverlay(env, 'approve');
  const result = JSON.parse(await pending);
  assert.equal(result.cancelled, true);
  assert.match(result.error, /изменился/);
  assert.equal(form.sent.length, 0);
});

test('cancel button and AbortSignal both cancel before HTTP', async () => {
  const form = makeBridge();
  const env = makeContext({ bridge: form.bridge });
  const pending = env.tool('http_send').run({});
  await clickOverlay(env, 'cancel');
  const cancelled = JSON.parse(await pending);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.error, 'Отменено пользователем');
  assert.equal(form.sent.length, 0);
  await env.tool('http_edit').run({ query: {} });

  const controller = new AbortController();
  const abortEnv = makeContext({ bridge: form.bridge, create: false });
  const abortTools = abortEnv.create(controller.signal).tools;
  const running = abortTools.find(item => item.name === 'http_send').run({});
  assert.equal(form.sent.length, 0);
  controller.abort();
  const aborted = JSON.parse(await running);
  assert.equal(aborted.cancelled, true);
  assert.equal(form.sent.length, 0);
  assert.equal(abortEnv.overlay(), undefined);
  assert.equal(abortEnv.disposed(), true);

  // Следующий ход с тем же ctx и новым signal не должен конфликтовать по id overlay.
  const next = abortEnv.create(new AbortController().signal);
  assert.ok(next.tool('http_send'));
  assert.ok(abortEnv.overlay());
});

test('origin is restricted to servers declared in the specification', async () => {
  const form = makeBridge({ url: 'https://evil.test/users' });
  const env = makeContext({ bridge: form.bridge });

  const preview = JSON.parse(await env.tool('http_preview').run({}));
  assert.equal(preview.ok, false);
  assert.match(preview.error, /Origin https:\/\/evil\.test не разрешён/);

  const send = JSON.parse(await env.tool('http_send').run({}));
  assert.equal(send.ok, false);
  assert.equal(form.sent.length, 0);
  assert.equal(env.overlay().visible(), false);

  form.mutate({ url: 'https://user:pass@api.test/users' });
  const credentials = JSON.parse(await env.tool('http_send').run({}));
  assert.equal(credentials.ok, false);
  assert.match(credentials.error, /логин или пароль/);
  assert.equal(form.sent.length, 0);

  form.mutate({ url: 'https://api.test/users' });
  const serverEdit = JSON.parse(await env.tool('http_edit').run({ serverUrl: 'https://other.test' }));
  assert.equal(serverEdit.ok, false);
  assert.match(serverEdit.error, /серверов спецификации/);
});

test('redirect responses are not followed and location cookies are sanitized', async () => {
  const form = makeBridge({
    result: {
      ok: true,
      status: 302,
      statusText: 'Found',
      headers: {
        Location: 'https://evil.test/steal?token=abc123',
        'set-cookie': 'SESSION=leak',
        'content-type': 'text/plain',
      },
      body: '',
      truncated: false,
      durationMs: 1,
    },
  });
  const env = makeContext({ bridge: form.bridge });
  const response = JSON.parse(await env.tool('http_response').run({}));
  assert.equal(response.ok, true);
  assert.equal(response.response.status, 302);
  assert.equal(response.response.headers['set-cookie'], undefined);
  assert.equal(response.response.headers.Location, 'https://evil.test/steal?token=[redacted]');
  assert.doesNotMatch(JSON.stringify(response), /abc123|SESSION=leak/);
  assert.equal(response.schema.checked, false);
  assert.equal(form.sent.length, 0, 'reading a response must not perform another request');
});

test('schema check reports missing required fields and invalid types', async () => {
  const form = makeBridge({
    result: {
      ok: true,
      status: 201,
      statusText: 'Created',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: '42', extra: true }),
      truncated: false,
      durationMs: 3,
    },
  });
  const env = makeContext({ bridge: form.bridge });
  const result = JSON.parse(await env.tool('http_response').run({}));
  assert.equal(result.schema.checked, true);
  assert.equal(result.schema.valid, false);
  assert.ok(result.schema.errors.some(error => error.includes('id')));
  assert.ok(result.schema.errors.some(error => error.includes('name')));
});

test('context expansion uses sanitized live draft and response only for real tokens', async () => {
  const form = makeBridge({
    headers: { Authorization: 'Bearer secret', 'content-type': 'application/json' },
    auth: { id: 'profile-1', name: 'Main profile', anonymous: false },
    result: {
      ok: true,
      status: 201,
      statusText: 'Created',
      headers: { 'content-type': 'application/json', 'set-cookie': 'SESSION=secret' },
      body: JSON.stringify({ id: 42, name: 'Иван', access_token: 'secret-token' }),
      truncated: false,
      durationMs: 5,
    },
  });
  const env = makeContext({ bridge: form.bridge });
  const expanded = expandHttpContext(
    env.ctx,
    'Запрос: @request\nОтвет: @response\nНе трогать: @requested a@request.test',
  );
  assert.match(expanded, /POST https:\/\/api\.test\/users/);
  assert.match(expanded, /Профиль: Main profile \(profile-1\)/);
  assert.match(expanded, /HTTP 201 Created/);
  assert.match(expanded, /"id": 42/);
  assert.match(expanded, /"access_token": "\[redacted\]"/);
  assert.doesNotMatch(expanded, /Bearer secret|SESSION=secret|secret-token/);
  assert.match(expanded, /@requested a@request\.test/);

  const unavailable = makeContext({ bridge: null });
  const plain = expandHttpContext(unavailable.ctx, '@request / @response');
  assert.equal(plain, '[черновик запроса недоступен] / [последний ответ недоступен]');
});
