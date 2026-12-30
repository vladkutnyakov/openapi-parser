import { test } from 'vitest';
import assert from 'node:assert/strict';
import * as vue from 'vue';
import { streamPost } from '@vladkutnyakov/qapi-plugin-sdk/stream-post';
import applyAI from '../src/plugin.ts';
function memoryStorage() {
  const map = new Map();
  return { map, get: key => map.get(key) ?? null, set: (key, value) => map.set(key, value), remove: key => map.delete(key) };
}
function panel(streamPost, vault, codex, storage = memoryStorage()) {
  let view;
  const listeners = {};
  applyAI({ ui: { vue, registerButton() {}, registerTypeAction() {}, registerPanel(item) { view = item; } },
    app: { streamPost, codex }, spec: { current: {openapi:'3.0.0'} },
    endpoint: { current: { method: 'GET', path: '/users', operation: { description:'Attached documentation' } } },
    storage, get: () => vault, on(name, listener) { listeners[name] = listener; }, effect(fn) { fn(); } });
  function find(node, matches) {
    if (matches(node)) return node;
    if (Array.isArray(node?.children)) for (const child of node.children) {
      const found = find(child, matches);
      if (found) return found;
    }
  }
  const get = name => find(view.render(), node => node?.props?.['aria-label'] === name)
    ?? find(view.render(), node => node?.children === name);
  get.emit = (name, payload) => listeners[name]?.(payload);
  get('Настройки').props.onClick();
  get('API-ключ на время сеанса').props.onInput({ target: { value: 'private' } });
  get('Назад к чату').props.onClick();
  get('Добавить GET /users').props.onClick();
  return get;
}

test('split SSE, explicit endpoint, provider switch clears key and chat', async () => {
  let sent;
  const get = panel(async (url, token, body, receive) => {
    sent = { url, token, body };
    receive('data: {"choices":[{"delta":{"cont');
    receive('ent":"Привет"}}]}\r\n\r\ndata: [DONE]\n');
  });
  await get('Отправить').props.onClick();
  assert.equal(sent.token, 'private');
  assert.doesNotMatch(sent.body, /private/);
  assert.equal(JSON.parse(sent.body).messages[0].content, 'GET /users');
  await get('Отправить').props.onClick();
  get('Добавить GET /users').props.onClick();
  await get('Отправить').props.onClick();
  assert.equal(JSON.parse(sent.body).messages[1].content, 'Привет');
  get('Настройки').props.onClick();
  get('Провайдер').props.onChange({ target: { value: 'DeepSeek' } });
  assert.equal(get('API-ключ на время сеанса').props.value, '');
  get('Назад к чату').props.onClick();
  assert.equal(get('Сообщение').props.value, '');
});

test('vault is opt-in and bound to provider, not URL; probe does not send the draft', async () => {
  const keys = new Map();
  let probe;
  const get = panel(async (url, key, body, emit) => {
    probe = JSON.parse(body);
    emit('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n');
  }, { get: k => keys.get(k), set: (k,v) => keys.set(k,v), remove: k => keys.delete(k) });
  assert.equal(keys.size, 0);
  get('Настройки').props.onClick();
  await get('Проверить (1 запрос)').props.onClick();
  assert.deepEqual(probe.messages, [{role: 'user',content:'Reply with OK.'}]);
  get('Назад к чату').props.onClick();
  assert.equal(get('Сообщение').props.value, 'GET /users\n');
  get('Настройки').props.onClick();
  await get('Сохранить ключ').props.onClick();
  assert.deepEqual([...keys.keys()], ['provider:OpenAI']);
  get('Провайдер').props.onChange({target:{value:'OpenAI-compatible'}});
  const base = value => get('Base URL').props.onInput({target:{value}});
  get('API-ключ на время сеанса').props.onInput({target:{value:'compat-key'}});
  await get('Сохранить ключ').props.onClick();
  assert.equal(keys.get('provider:OpenAI-compatible'), 'compat-key');
  base('https://api.openai.com/v1');
  base('https://other.invalid/v1');
  assert.equal(get('API-ключ на время сеанса').props.value, 'compat-key');
  get('API-ключ на время сеанса').props.onInput({target:{value:''}});
  await get('Загрузить ключ').props.onClick();
  assert.equal(get('API-ключ на время сеанса').props.value, 'compat-key');
  get('Провайдер').props.onChange({target:{value:'OpenAI'}});
  assert.equal(get('API-ключ на время сеанса').props.value, 'private');
  get('Провайдер').props.onChange({target:{value:'DeepSeek'}});
  await get('Загрузить ключ').props.onClick();
  assert.equal(get('API-ключ на время сеанса').props.value, '');
  get('Провайдер').props.onChange({target:{value:'OpenAI-compatible'}});
  base('https://user:pass@example.org');
  assert.equal(get('Загрузить ключ').props.disabled, false);
  await get('Удалить ключ').props.onClick();
  assert.equal(keys.has('provider:OpenAI-compatible'), false);
  assert.equal(keys.get('provider:OpenAI'), 'private');
});

test('Codex uses managed login, blocks expired sessions and logs out without a provider key', async () => {
  let logged = false;
  const events = new Set();
  const codex = {
    subscribe(fn) { events.add(fn); return () => events.delete(fn); },
    async status() { return {available:true, account:logged ? {type:'chatgpt'} : null}; },
    async login() { logged = true; for (const fn of events) fn({type:'loginCompleted',success:true}); },
    async logout() { logged = false; },
    async chat(requestId,text) {
      assert.match(text,/GET \/users/);
      for (const fn of events) fn({type:'delta', requestId, delta:'connected'});
      return {status:'completed',threadId:'thread'};
    },
  };
  const get = panel(() => assert.fail('API key used'), null, codex);
  get('Настройки').props.onClick();
  get('Провайдер').props.onChange({target:{value:'ChatGPT (Codex)'}});
  await get('Войти через ChatGPT').props.onClick();
  get('Назад к чату').props.onClick();
  get('Добавить GET /users').props.onClick();
  await get('Отправить').props.onClick();
  assert.ok(get('Копировать'));
  assert.equal(events.size, 1);
  logged = false;
  get('Добавить GET /users').props.onClick();
  await get('Отправить').props.onClick();
  assert.ok(get('Войдите в ChatGPT'));
  get('Настройки').props.onClick();
  await get('Войти через ChatGPT').props.onClick();
  await get('Выйти из Codex').props.onClick();
  assert.equal(logged,false);
});

test('attached context is sent once, not displayed or replayed as user text', async () => {
  const turns = [];
  const get = panel(async (url,key,body,emit) => {
    turns.push(JSON.parse(body).messages);
    emit('data: {"choices":[{"delta":{"content":"OK"}}]}\ndata: [DONE]\n');
  });
  get('Сообщение').props.onInput({target:{value:'Explain @current'}});
  await get('Отправить').props.onClick();
  assert.match(turns[0][0].content,/Attached documentation/);
  assert.ok(get('Explain @current'));
  get('Сообщение').props.onInput({target:{value:'Next'}});
  await get('Отправить').props.onClick();
  assert.equal(turns[1][0].content,'Explain @current');
  assert.doesNotMatch(JSON.stringify(turns[1]),/Attached documentation/);
});

test('instructions persist globally across spec changes and plugin reloads', async () => {
  const saved = new Map();
  const storage = { get: key => saved.get(key) ?? null, set: (key, value) => saved.set(key, value), remove: key => saved.delete(key) };
  const turns = [];
  const send = (url, key, body, emit) => {
    turns.push(JSON.parse(body).messages);
    emit('data: {"choices":[{"delta":{"content":"OK"}}]}\ndata: [DONE]\n');
  };
  const first = panel(send, null, undefined, storage);
  first('Настройки').props.onClick();
  first('Инструкции').props.onInput({ target: { value: 'Always answer in Russian' } });
  assert.equal(saved.get('settings:instructions'), 'Always answer in Russian');
  first.emit('spec/cleared');
  assert.equal(first('Инструкции').props.value, 'Always answer in Russian');
  const reloaded = panel(send, null, undefined, storage);
  reloaded('Настройки').props.onClick();
  assert.equal(reloaded('Инструкции').props.value, 'Always answer in Russian');
  reloaded('Назад к чату').props.onClick();
  await reloaded('Отправить').props.onClick();
  assert.match(turns[0][0].content, /Always answer in Russian/);
  assert.equal(turns[0][0].role, 'system');
});

test('abort restores draft and suppresses late chunks', async () => {
  const get = panel((url, key, body, receive, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => { receive('data: [DONE]\n'); resolve(); });
  }));
  const sending = get('Отправить').props.onClick();
  get('Остановить').props.onClick();
  await sending;
  assert.equal(get('Сообщение').props.value, 'GET /users');
  assert.ok(get('Остановлено'));
});

test('typing @ filters context suggestions and Tab inserts the selected token', async () => {
  const get = panel(async () => {});
  get('Сообщение').props.onInput({ target: { value: 'Explain @r', selectionStart: 10 } });
  const list = get('Подсказки контекста');
  const tokens = list.children.map(button => button.children[0].children);
  assert.deepEqual(tokens, ['@request', '@response']);
  let prevented = false;
  get('Сообщение').props.onKeydown({ key: 'ArrowDown', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  get('Сообщение').props.onKeydown({ key: 'Tab', preventDefault() { prevented = true; } });
  assert.equal(get('Сообщение').props.value, 'Explain @response ');
  assert.equal(get('Подсказки контекста'), undefined);
});

test('successful turns auto-save and update the same chat in place', async () => {
  const storage = memoryStorage();
  const get = panel(async (url, key, body, emit) => {
    emit('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n');
  }, null, undefined, storage);
  await get('Отправить').props.onClick();
  let saved = [...storage.map.entries()].find(([key]) => key.startsWith('chats:'));
  assert.ok(saved);
  let chats = JSON.parse(saved[1]);
  assert.equal(chats.length, 1);
  assert.deepEqual(chats[0].messages.map(message => message.role), ['user', 'assistant']);
  get('Добавить GET /users').props.onClick();
  await get('Отправить').props.onClick();
  saved = [...storage.map.entries()].find(([key]) => key.startsWith('chats:'));
  chats = JSON.parse(saved[1]);
  assert.equal(chats.length, 1);
  assert.equal(chats[0].messages.length, 4);
});

test('transport rejects HTTP and decodes split UTF-8 without cookies or redirects', async () => {
  const signal = new AbortController().signal;
  await assert.rejects(streamPost('http://example.org', 'key', '{}', () => {}, signal), /HTTPS/);
  const bytes = new TextEncoder().encode('Я');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    return new Response(new ReadableStream({ start(c) { c.enqueue(bytes.slice(0, 1)); c.enqueue(bytes.slice(1)); c.close(); } }));
  };
  try {
    const chunks = [];
    await streamPost('https://example.org', 'key', '{}', text => chunks.push(text), signal);
    assert.deepEqual(chunks, ['Я']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
