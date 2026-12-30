import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebContents } from 'electron';
import {
  CODEX_CHANNELS,
  CodexAppServer,
  registerCodex,
  type CodexEvent,
  type CodexToolResult,
  type CodexToolSpec,
} from '../src/codex';

const electronState = vi.hoisted(() => ({
  ipcHandlers: new Map<string, (...args: any[]) => any>(),
  opened: [] as string[],
  appListeners: new Map<string, Array<(...args: any[]) => void>>(),
}));

vi.mock('electron', () => ({
  app: {
    once(event: string, listener: (...args: any[]) => void) {
      const list = electronState.appListeners.get(event) ?? [];
      list.push(listener);
      electronState.appListeners.set(event, list);
    },
    removeListener(event: string, listener: (...args: any[]) => void) {
      const list = electronState.appListeners.get(event) ?? [];
      electronState.appListeners.set(event, list.filter((item) => item !== listener));
    },
  },
  ipcMain: {
    handle(channel: string, handler: (...args: any[]) => any) {
      electronState.ipcHandlers.set(channel, handler);
    },
    removeHandler(channel: string) {
      electronState.ipcHandlers.delete(channel);
    },
  },
  shell: {
    async openExternal(url: string) {
      electronState.opened.push(url);
    },
  },
}));

const FAKE_SERVER = String.raw`
import { appendFileSync, readFileSync } from 'node:fs';
const [logPath, configPath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath, 'utf8'));
let loggedIn = false;
let activeTurn = null;
let pendingTool = null;
let turnCounter = 0;
let nextServerRequest = 1000;
let buffer = '';
function send(message) { process.stdout.write(JSON.stringify(message) + '\n'); }
function log(value) { appendFileSync(logPath, JSON.stringify(value) + '\n'); }
function finishTurn(turn) {
  if (!activeTurn || activeTurn.turnId !== turn.turnId) return;
  activeTurn = null;
  send({ method: 'item/agentMessage/delta', params: { threadId: turn.threadId, turnId: turn.turnId, itemId: 'item-1', delta: ' done' } });
  send({ method: 'turn/completed', params: { threadId: turn.threadId, turn: { id: turn.turnId, status: 'completed', error: null } } });
}
function handle(message) {
  if (message.method === undefined) {
    if (pendingTool && message.id === pendingTool.id) {
      const pending = pendingTool;
      pendingTool = null;
      finishTurn(pending.turn);
    }
    return;
  }
  const params = message.params || {};
  switch (message.method) {
    case 'initialize':
      send({ id: message.id, result: { userAgent: 'fake-codex', codexHome: '/tmp/codex', platformFamily: 'unix', platformOs: 'linux' } });
      break;
    case 'initialized':
      break;
    case 'account/read':
      send({ id: message.id, result: { account: loggedIn ? { type: 'chatgpt', email: 'user@example.com', planType: 'plus' } : null, requiresOpenaiAuth: !loggedIn } });
      break;
    case 'account/login/start':
      send({ id: message.id, result: { type: 'chatgpt', loginId: 'login-1', authUrl: 'https://auth.example.test/login' } });
      setTimeout(() => {
        loggedIn = true;
        send({ method: 'account/login/completed', params: { loginId: 'login-1', success: true, error: null } });
      }, 20);
      break;
    case 'account/logout':
      loggedIn = false;
      send({ id: message.id, result: {} });
      send({ method: 'account/updated', params: { authMode: null, planType: null, reason: null } });
      break;
    case 'thread/start':
      send({
        id: message.id,
        result: config.isolated === false
          ? { thread: { id: 'thread-1' } }
          : { thread: { id: 'thread-1' }, isolatedDynamicTools: true },
      });
      break;
    case 'turn/start': {
      turnCounter += 1;
      const turnId = 'turn-' + turnCounter;
      const threadId = params.threadId;
      const text = params.input[0].text;
      send({ id: message.id, result: { turn: { id: turnId, status: 'inProgress' } } });
      activeTurn = { threadId, turnId, text };
      setTimeout(() => {
        if (!activeTurn || activeTurn.turnId !== turnId) return;
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'item-1', delta: 'Hel' } });
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'item-1', delta: 'lo' } });
        if (text.includes('[tool]')) {
          const id = nextServerRequest++;
          pendingTool = { id, turn: activeTurn };
          send({ id, method: 'item/tool/call', params: { threadId, turnId, callId: 'call-1', tool: 'qapi_lookup', arguments: { method: 'GET' } } });
          send({ id: nextServerRequest++, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, command: ['ls'] } });
        } else if (!text.includes('[cancel]')) {
          finishTurn(activeTurn);
        }
      }, 15);
      break;
    }
    case 'turn/interrupt': {
      send({ id: message.id, result: {} });
      if (activeTurn) {
        const turn = activeTurn;
        activeTurn = null;
        pendingTool = null;
        send({ method: 'turn/completed', params: { threadId: turn.threadId, turn: { id: turn.turnId, status: 'interrupted', error: { message: 'interrupted' } } } });
      }
      break;
    }
    default:
      send({ id: message.id, error: { code: -32601, message: 'unknown method ' + message.method } });
  }
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (;;) {
    const index = buffer.indexOf('\n');
    if (index < 0) break;
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    log({ kind: 'in', message });
    handle(message);
  }
});
`;

interface LogEntry {
  kind: 'in';
  message: any;
}

const tool: CodexToolSpec = {
  name: 'qapi_lookup',
  description: 'Look up an OpenAPI operation',
  inputSchema: { type: 'object', properties: { method: { type: 'string' } }, required: ['method'] },
};

let dir = '';
let fakePath = '';
let logPath = '';
let configPath = '';
const cleanups: Array<() => Promise<void>> = [];

async function readLog(): Promise<LogEntry[]> {
  const text = await readFile(logPath, 'utf8');
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as LogEntry);
}

async function waitFor<T>(
  probe: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeout = 5000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error('waitFor timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function configure(config: Record<string, unknown> = {}): Promise<void> {
  await writeFile(configPath, JSON.stringify(config));
}

async function makeClient(
  config: Record<string, unknown> = {},
  hooks: Partial<ConstructorParameters<typeof CodexAppServer>[0]> = {},
): Promise<CodexAppServer> {
  await configure(config);
  const client = new CodexAppServer({
    command: process.execPath,
    args: [fakePath, logPath, configPath],
    openExternal: (url) => {
      electronState.opened.push(url);
    },
    ...hooks,
  });
  cleanups.push(() => client.close());
  return client;
}

function fakeSender(id = 1) {
  const events: CodexEvent[] = [];
  const listeners = new Map<string, Array<() => void>>();
  let destroyed = false;
  const sender = {
    id,
    isDestroyed: () => destroyed,
    send(channel: string, event: CodexEvent) {
      expect(channel).toBe(CODEX_CHANNELS.event);
      if (!destroyed) events.push(event);
    },
    once(event: string, listener: () => void) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
  } as unknown as WebContents;
  return {
    sender,
    events,
    destroy() {
      destroyed = true;
      for (const listener of listeners.get('destroyed') ?? []) listener();
    },
  };
}

function invoke(channel: string, sender: WebContents, ...args: unknown[]): Promise<any> {
  const handler = electronState.ipcHandlers.get(channel);
  if (!handler) throw new Error(`no ipc handler for ${channel}`);
  return handler({ sender }, ...args);
}

async function registerFake(config: Record<string, unknown> = {}) {
  await configure(config);
  const registration = registerCodex({
    createClient: (options) =>
      new CodexAppServer({
        ...options,
        command: process.execPath,
        args: [fakePath, logPath, configPath],
      }),
  });
  cleanups.push(() => registration.dispose());
  return registration;
}

describe('Codex App Server', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'qapi-codex-'));
    fakePath = join(dir, 'fake-codex.mjs');
    logPath = join(dir, 'log.jsonl');
    configPath = join(dir, 'config.json');
    await writeFile(fakePath, FAKE_SERVER);
    await writeFile(logPath, '');
    await configure();
    electronState.ipcHandlers.clear();
    electronState.opened.length = 0;
    electronState.appListeners.clear();
  });

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });

  it('initializes, reads account status, logs in through the browser and logs out', async () => {
    const events: Array<{ type: string; [key: string]: any }> = [];
    const client = await makeClient({}, { onEvent: (event) => events.push(event as any) });
    try {
      expect(await client.accountStatus()).toEqual({
        available: true,
        account: null,
        requiresOpenaiAuth: true,
      });

      expect(await client.startLogin()).toEqual({
        loginId: 'login-1',
        authUrl: 'https://auth.example.test/login',
      });
      expect(electronState.opened).toEqual(['https://auth.example.test/login']);
      await waitFor(() => events.find((event) => event.type === 'loginCompleted' && event.success));

      const loggedIn = await client.accountStatus();
      expect(loggedIn).toEqual({
        available: true,
        account: { type: 'chatgpt', email: 'user@example.com', planType: 'plus' },
        requiresOpenaiAuth: false,
      });

      await client.logout();
      await waitFor(() => events.find((event) => event.type === 'accountUpdated'));
      expect((await client.accountStatus()).account).toBeNull();

      const log = await readLog();
      const init = log.find((entry) => entry.message.method === 'initialize')!.message;
      expect(init).toMatchObject({
        method: 'initialize',
        params: {
          clientInfo: { name: 'qapi_desktop', title: 'QAPI Desktop', version: '0.1.0' },
          capabilities: { experimentalApi: true },
        },
      });
      expect('jsonrpc' in init).toBe(false);
      expect(log.filter((entry) => entry.message.method === 'initialized')).toHaveLength(1);
      expect(log.find((entry) => entry.message.method === 'account/read')!.message.params).toEqual({
        refreshToken: false,
      });
      expect(log.find((entry) => entry.message.method === 'account/login/start')!.message.params).toEqual({
        type: 'chatgpt',
      });
      const logout = log.find((entry) => entry.message.method === 'account/logout')!.message;
      expect(logout.params).toBeUndefined();
      expect(log.findIndex((entry) => entry.message.method === 'initialize')).toBeLessThan(
        log.findIndex((entry) => entry.message.method === 'account/read'),
      );
    } finally {
      await client.close();
    }
  });

  it('requires the official isolated dynamic-tool thread and sends only standalone tools', async () => {
    const client = await makeClient();
    try {
      expect(await client.startThread({ tools: [tool], model: 'gpt-test' })).toBe('thread-1');
      const log = await readLog();
      const params = log.find((entry) => entry.message.method === 'thread/start')!.message.params;
      expect(params).toMatchObject({
        ephemeral: true,
        isolatedDynamicTools: true,
        environments: [],
        model: 'gpt-test',
        approvalPolicy: 'never',
        sandbox: 'read-only',
        baseInstructions: expect.any(String),
        developerInstructions: expect.any(String),
        dynamicTools: [
          {
            type: 'function',
            name: 'qapi_lookup',
            description: 'Look up an OpenAPI operation',
            inputSchema: tool.inputSchema,
          },
        ],
      });
      expect(params).not.toHaveProperty('config');
      await client.close();
    } catch (error) {
      await client.close();
      throw error;
    }

    const unisolated = await makeClient({ isolated: false });
    await expect(unisolated.startThread({ tools: [] })).rejects.toThrow(/изоляц/i);
  });

  it('streams deltas, forwards dynamic tool calls and returns results; rejects other server requests', async () => {
    const events: Array<{ type: string; [key: string]: any }> = [];
    const calls: any[] = [];
    const client = await makeClient(
      {},
      {
        onEvent: (event) => events.push(event as any),
        onToolCall: async (params): Promise<CodexToolResult> => {
          calls.push(params);
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { success: true, contentItems: [{ type: 'inputText', text: '{"items":[]}' }] };
        },
      },
    );
    try {
      const threadId = await client.startThread({ tools: [tool] });
      const turnId = await client.startTurn(threadId, 'use the [tool] please');
      expect(turnId).toBe('turn-1');
      const completed = await waitFor(() => events.find((event) => event.type === 'turnCompleted'));
      expect(completed).toMatchObject({ threadId: 'thread-1', turnId: 'turn-1', status: 'completed' });
      expect(events.filter((event) => event.type === 'delta').map((event) => event.delta)).toEqual([
        'Hel',
        'lo',
        ' done',
      ]);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        threadId: 'thread-1',
        turnId: 'turn-1',
        callId: 'call-1',
        tool: 'qapi_lookup',
        arguments: { method: 'GET' },
      });

      const log = await readLog();
      const toolReply = log.find((entry) => entry.message.method === undefined && entry.message.id === 1000);
      expect(toolReply!.message.result).toEqual({
        success: true,
        contentItems: [{ type: 'inputText', text: '{"items":[]}' }],
      });
      const denied = log.find((entry) => entry.message.method === undefined && entry.message.id === 1001);
      expect(denied!.message.error).toMatchObject({ code: -32601 });
      expect(denied!.message.result).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it('interrupts an active turn and closes without leaving pending requests', async () => {
    const events: Array<{ type: string; [key: string]: any }> = [];
    const client = await makeClient({}, { onEvent: (event) => events.push(event as any) });
    try {
      const threadId = await client.startThread({ tools: [] });
      await client.startTurn(threadId, 'wait [cancel]');
      await waitFor(() => events.find((event) => event.type === 'delta'));
      await client.interruptTurn(threadId, 'turn-1');
      const completed = await waitFor(() => events.find((event) => event.type === 'turnCompleted'));
      expect(completed).toMatchObject({ status: 'interrupted', error: 'interrupted' });
      const log = await readLog();
      expect(log.find((entry) => entry.message.method === 'turn/interrupt')!.message.params).toEqual({
        threadId: 'thread-1',
        turnId: 'turn-1',
      });
    } finally {
      await client.close();
    }

    const restarted = await makeClient();
    try {
      expect((await restarted.accountStatus()).available).toBe(true);
      await restarted.close();
      expect((await restarted.accountStatus()).available).toBe(true);
      const log = await readLog();
      expect(log.filter((entry) => entry.message.method === 'initialize')).toHaveLength(3);
    } finally {
      await restarted.close();
    }
  });

  it('wires registerCodex IPC: status, login, chat, tools, cancel and dispose', async () => {
    const registration = await registerFake();
    const box = fakeSender();
    try {
      expect(await invoke(CODEX_CHANNELS.status, box.sender)).toEqual({
        available: true,
        account: null,
        requiresOpenaiAuth: true,
      });

      expect(await invoke(CODEX_CHANNELS.login, box.sender)).toEqual({
        loginId: 'login-1',
        authUrl: 'https://auth.example.test/login',
      });
      expect(electronState.opened).toEqual(['https://auth.example.test/login']);
      await waitFor(() => box.events.find((event) => event.type === 'loginCompleted' && event.success));
      expect((await invoke(CODEX_CHANNELS.status, box.sender)).account.email).toBe('user@example.com');

      const chat = invoke(CODEX_CHANNELS.chat, box.sender, 'r1', 'please [tool]', { tools: [tool] });
      const toolCall = await waitFor(() => box.events.find((event) => event.type === 'toolCall'));
      expect(toolCall).toMatchObject({
        requestId: 'r1',
        callId: 'call-1',
        threadId: 'thread-1',
        turnId: 'turn-1',
        tool: 'qapi_lookup',
        arguments: { method: 'GET' },
      });
      expect(await invoke(CODEX_CHANNELS.toolResult, box.sender, 'call-1', { success: 'yes' })).toBe(false);
      expect(await invoke(CODEX_CHANNELS.toolResult, box.sender, 'missing', { success: true })).toBe(false);
      expect(
        await invoke(CODEX_CHANNELS.toolResult, box.sender, 'call-1', {
          success: true,
          contentItems: [{ type: 'inputText', text: '{"items":[]}' }],
        }),
      ).toBe(true);
      expect(await chat).toMatchObject({ threadId: 'thread-1', turnId: 'turn-1', status: 'completed' });
      expect(box.events.filter((event) => event.type === 'delta').map((event) => event.delta)).toEqual([
        'Hel',
        'lo',
        ' done',
      ]);
      expect(box.events.some((event) => event.type === 'turnCompleted' && event.requestId === 'r1')).toBe(true);

      const followUp = await invoke(CODEX_CHANNELS.chat, box.sender, 'r2', 'follow up', { threadId: 'thread-1' });
      expect(followUp).toMatchObject({ threadId: 'thread-1', turnId: 'turn-2', status: 'completed' });
      await expect(
        invoke(CODEX_CHANNELS.chat, box.sender, 'r3', 'change tools', { threadId: 'thread-1', tools: [] }),
      ).rejects.toThrow(/Инструменты/);

      const cancelChat = invoke(CODEX_CHANNELS.chat, box.sender, 'r4', 'wait [cancel]', { threadId: 'thread-1' });
      await waitFor(() => box.events.find((event) => event.type === 'delta' && event.requestId === 'r4'));
      await invoke(CODEX_CHANNELS.cancel, box.sender, 'r4');
      expect(await cancelChat).toMatchObject({ status: 'interrupted', turnId: 'turn-3' });

      const toolChat = invoke(CODEX_CHANNELS.chat, box.sender, 'r5', 'again [tool]', { threadId: 'thread-1' });
      const secondCall = await waitFor(() =>
        box.events.find((event) => event.type === 'toolCall' && event.requestId === 'r5'),
      );
      await invoke(CODEX_CHANNELS.cancel, box.sender, 'r5');
      expect(await toolChat).toMatchObject({ status: 'interrupted', turnId: 'turn-4' });
      expect(await invoke(CODEX_CHANNELS.toolResult, box.sender, secondCall.callId, { success: true })).toBe(false);

      const log = await readLog();
      expect(log.findIndex((entry) => entry.message.method === 'initialize')).toBeLessThan(
        log.findIndex((entry) => entry.message.method === 'account/read'),
      );
      const threadStart = log.find((entry) => entry.message.method === 'thread/start')!.message.params;
      expect(threadStart).toMatchObject({
        isolatedDynamicTools: true,
        ephemeral: true,
        environments: [],
        dynamicTools: [{ type: 'function', name: 'qapi_lookup' }],
      });
      expect(log.filter((entry) => entry.message.method === 'thread/start')).toHaveLength(1);
      expect(log.find((entry) => entry.message.method === 'account/logout')).toBeUndefined();
      const toolReply = log.find((entry) => entry.message.method === undefined && entry.message.id === 1000);
      expect(toolReply!.message.result).toEqual({
        success: true,
        contentItems: [{ type: 'inputText', text: '{"items":[]}' }],
      });
      const denied = log.find((entry) => entry.message.method === undefined && entry.message.id === 1001);
      expect(denied!.message.error).toMatchObject({ code: -32601 });
      await waitFor(async () =>
        (await readLog()).find((entry) => entry.message.method === undefined && entry.message.id === 1002),
      );
      const finalLog = await readLog();
      expect(finalLog.find((entry) => entry.message.method === undefined && entry.message.id === 1002)!.message.result)
        .toMatchObject({ success: false });
      expect(finalLog.filter((entry) => entry.message.method === 'turn/interrupt')).toHaveLength(2);
    } finally {
      await registration.dispose();
    }
    expect(electronState.ipcHandlers.size).toBe(0);
    expect(electronState.appListeners.get('before-quit') ?? []).toHaveLength(0);
    await registration.dispose();
  });

  it('cleans up a destroyed window, logout and unavailable Codex', async () => {
    const registration = await registerFake();
    const box = fakeSender(7);
    const chat = invoke(CODEX_CHANNELS.chat, box.sender, 'destroy-1', 'wait [cancel]', { tools: [] });
    await waitFor(() => box.events.find((event) => event.type === 'delta'));
    box.destroy();
    expect(await chat).toMatchObject({ status: 'interrupted', threadId: 'thread-1' });
    const log = await readLog();
    expect(log.find((entry) => entry.message.method === 'turn/interrupt')!.message.params).toEqual({
      threadId: 'thread-1',
      turnId: 'turn-1',
    });
    await expect(
      invoke(CODEX_CHANNELS.chat, fakeSender(8).sender, 'destroy-2', 'reuse', { threadId: 'thread-1' }),
    ).rejects.toThrow(/Неизвестный тред/);
    await registration.dispose();

    const missing = registerCodex({
      createClient: (options) =>
        new CodexAppServer({
          ...options,
          command: join(dir, 'missing-codex'),
          args: [],
        }),
    });
    cleanups.push(() => missing.dispose());
    const unavailable = await invoke(CODEX_CHANNELS.status, fakeSender(9).sender);
    expect(unavailable).toMatchObject({ available: false, account: null, requiresOpenaiAuth: true });
    expect(unavailable.error).toEqual(expect.any(String));
    await missing.dispose();
  });
});
