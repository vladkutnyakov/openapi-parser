import type { EndpointEntry } from './endpoint-index';
import type { GeneratorHooks } from './hooks';
import type { OpenApiSpec } from './openapi-types';

/**
 * Плагинная подсистема в духе Cordis из DeepSeek Harness: плагин объявляет
 * зависимости через `inject`, получает `ctx` с сервисами, событиями и эффектами,
 * а всё зарегистрированное отзывается при выгрузке.
 *
 * Здесь нет DOM и Vue: ядро переносимо и тестируется напрямую.
 */

export interface PluginStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** События приложения, которые видят плагины. */
export interface PluginEvents {
  'spec/loaded': { spec: OpenApiSpec; source: string };
  'spec/cleared': { source: string };
  'endpoint/selected': { endpoint: EndpointEntry | null };
}

export type PluginEventPayload<K extends string> = K extends keyof PluginEvents
  ? PluginEvents[K]
  : unknown;

export type PluginListener<K extends string> = (payload: PluginEventPayload<K>) => void;

export interface PluginCommand {
  id: string;
  title: string;
  description?: string;
  run: () => void | Promise<void>;
}

const HOOK_NAMES: readonly (keyof GeneratorHooks)[] = [
  'field',
  'scalar',
  'typeName',
  'declaration',
  'docs',
];

/**
 * Собирает несколько наборов хуков в один. Порядок источников — приоритет:
 * первый вернувший не `undefined` побеждает.
 */
export function composeHooks(sources: readonly GeneratorHooks[]): GeneratorHooks {
  const result: Record<string, (arg: never) => unknown> = {};

  for (const name of HOOK_NAMES) {
    const callbacks = sources
      .map((source) => source[name])
      .filter((fn): fn is NonNullable<typeof fn> => typeof fn === 'function');
    if (!callbacks.length) continue;

    result[name] = (arg: never) => {
      for (const callback of callbacks) {
        const value = (callback as (value: never) => unknown)(arg);
        if (value !== undefined) return value;
      }
      return undefined;
    };
  }

  return result as GeneratorHooks;
}

/**
 * Сервис `hooks`: плагины регистрируют свои правила генерации.
 * Возвращённая функция отзывают регистрацию — при выгрузке плагина это делает runtime.
 */
export class HookRegistry {
  private sources: { hooks: GeneratorHooks }[] = [];
  private listeners = new Set<() => void>();
  private composed: GeneratorHooks | null = null;

  register(hooks: GeneratorHooks): () => void {
    if (!hooks || typeof hooks !== 'object') {
      throw new TypeError('Hooks must be an object');
    }

    const copy: GeneratorHooks = {};
    for (const name of HOOK_NAMES) {
      const value = hooks[name];
      if (value === undefined) continue;
      if (typeof value !== 'function') {
        throw new TypeError(`Hook "${name}" must be a function`);
      }
      (copy as Record<string, unknown>)[name] = value;
    }

    const source = { hooks: copy };
    this.sources.push(source);
    this.changed();

    return () => {
      const at = this.sources.indexOf(source);
      if (at < 0) return;
      this.sources.splice(at, 1);
      this.changed();
    };
  }

  snapshot(): GeneratorHooks {
    if (!this.composed) {
      this.composed = composeHooks(this.sources.map((source) => source.hooks));
    }
    return this.composed;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.composed = null;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // подписчик интерфейса не должен ломать регистрацию хука
      }
    }
  }
}

/** Сервис `commands`: именованные действия, которые плагин показывает пользователю. */
export class CommandRegistry {
  private commands = new Map<string, PluginCommand>();
  private listeners = new Set<() => void>();

  register(command: PluginCommand): () => void {
    if (!command || typeof command !== 'object') {
      throw new TypeError('Command must be an object');
    }
    if (typeof command.id !== 'string' || !command.id.trim()) {
      throw new TypeError('Command id must be a non-empty string');
    }
    if (typeof command.title !== 'string' || !command.title.trim()) {
      throw new TypeError('Command title must be a non-empty string');
    }
    if (typeof command.run !== 'function') {
      throw new TypeError('Command run must be a function');
    }
    if (this.commands.has(command.id)) {
      throw new Error(`Command "${command.id}" is already registered`);
    }

    const stored: PluginCommand = {
      id: command.id,
      title: command.title,
      description: command.description,
      run: command.run,
    };
    this.commands.set(stored.id, stored);
    this.changed();

    return () => {
      if (this.commands.get(stored.id) !== stored) return;
      this.commands.delete(stored.id);
      this.changed();
    };
  }

  list(): PluginCommand[] {
    return [...this.commands.values()];
  }

  async run(id: string): Promise<void> {
    const command = this.commands.get(id);
    if (!command) throw new Error(`Command "${id}" is not registered`);
    await command.run();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // ошибка подписчика интерфейса не должна ломать реестр команд
      }
    }
  }
}

export interface PluginContext {
  readonly pluginId: string;
  readonly storage: PluginStorage;
  readonly hooks?: Pick<HookRegistry, 'register'>;
  readonly commands?: Pick<CommandRegistry, 'register'>;
  effect(setup: () => void | (() => void)): () => void;
  on<K extends string>(name: K, listener: PluginListener<K>): () => void;
  emit<K extends string>(name: K, payload?: PluginEventPayload<K>): void;
  provide(name: string, value: unknown): () => void;
  get<T = unknown>(name: string): T | undefined;
  [service: string]: unknown;
}

/** Фабрика получает контекст потребителя, а не владельца сервиса. */
export class ScopedService<T> {
  constructor(readonly create: (ctx: PluginContext) => T) {}
}

export interface CompiledPlugin {
  inject: string[];
  apply: (ctx: PluginContext) => unknown;
}

export const ALL_PLUGIN_COMPILE_ERROR_CODES = [
  'plugins.compileFailed',
  'plugins.invalidDefinition',
  'plugins.missingApply',
  'plugins.badInject',
] as const;

export type PluginCompileErrorCode = (typeof ALL_PLUGIN_COMPILE_ERROR_CODES)[number];

export interface PluginCompileError {
  code: PluginCompileErrorCode;
  params?: Record<string, string>;
}

export interface CompilePluginResult {
  plugin: CompiledPlugin | null;
  error: PluginCompileError | null;
}

/**
 * Код плагина — выражение-объект (как у хуков) или функция:
 * `({ inject: ['hooks'], apply(ctx) { ... } })`. `export` писать не нужно:
 * исходник исполняется в изолированной функции, а не как ES-модуль.
 */
export function compilePlugin(source: string): CompilePluginResult {
  const trimmed = source.trim();
  if (!trimmed) {
    return { plugin: null, error: { code: 'plugins.invalidDefinition' } };
  }

  let value: unknown;
  try {
    value = new Function(`"use strict"; return (${trimmed});`)();
  } catch (e) {
    return {
      plugin: null,
      error: {
        code: 'plugins.compileFailed',
        params: { message: e instanceof Error ? e.message : String(e) },
      },
    };
  }

  let apply: unknown;
  let inject: unknown = [];
  let receiver: unknown;

  if (typeof value === 'function') {
    apply = value;
  } else if (typeof value === 'object' && value !== null) {
    const object = value as Record<string, unknown>;
    apply = object.apply;
    inject = object.inject ?? [];
    receiver = value;
    if (typeof apply !== 'function') {
      return { plugin: null, error: { code: 'plugins.missingApply' } };
    }
  } else {
    return { plugin: null, error: { code: 'plugins.invalidDefinition' } };
  }

  if (
    !Array.isArray(inject) ||
    inject.some((item) => typeof item !== 'string' || !item.trim())
  ) {
    return { plugin: null, error: { code: 'plugins.badInject' } };
  }

  const fn = apply as (this: unknown, ctx: PluginContext) => unknown;
  return {
    plugin: {
      inject: [...new Set(inject as string[])],
      apply: (ctx: PluginContext) => fn.call(receiver, ctx),
    },
    error: null,
  };
}

export type PluginState = 'idle' | 'starting' | 'active' | 'waiting' | 'failed';

export interface PluginStatus {
  state: PluginState;
  missing: string[];
  error?: string;
}

export interface PluginRuntimeOptions {
  /** Хранилище конкретного плагина; по умолчанию — память процесса. */
  storage?: (pluginId: string) => PluginStorage;
  /** Ошибки слушателей событий и очистки, которые не роняют остальные плагины. */
  onError?: (pluginId: string, message: string) => void;
}

interface CleanupEntry {
  fn: () => void;
  done: boolean;
}

interface PluginRecord {
  id: string;
  plugin: CompiledPlugin;
  phase: 'idle' | 'starting' | 'active' | 'failed';
  error?: string;
  token: number;
  cleanups: CleanupEntry[];
  status: PluginStatus;
}

interface ServiceEntry {
  value: unknown;
}

interface EventEntry {
  owner: string;
  fn: (payload: unknown) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) {
    return false;
  }
  return 'then' in value && typeof value.then === 'function';
}

/**
 * Микроядро: сервисы, инъекция зависимостей, события и обратимые эффекты.
 * Плагин стартует, когда все сервисы из `inject` доступны, и останавливается,
 * когда зависимость исчезает; при повторной загрузке он стартует снова.
 */
export class PluginRuntime {
  private records = new Map<string, PluginRecord>();
  private services = new Map<string, ServiceEntry>();
  private listeners = new Map<string, Set<EventEntry>>();
  private statusListeners = new Set<(id: string, status: PluginStatus) => void>();
  private fallbackStorage = new Map<string, Map<string, string>>();
  private reconciling = false;
  private pending = false;

  constructor(private readonly options: PluginRuntimeOptions = {}) {}

  /** Зарегистрировать сервис приложения (например, `hooks` или `commands`). */
  provide(name: string, value: unknown): () => void {
    if (!name) throw new TypeError('Service name must be a non-empty string');
    if (this.services.has(name)) {
      throw new Error(`Service "${name}" is already provided`);
    }

    const entry: ServiceEntry = { value };
    this.services.set(name, entry);
    this.scheduleReconcile();

    return () => {
      if (this.services.get(name) !== entry) return;
      this.services.delete(name);
      this.scheduleReconcile();
    };
  }

  getService<T = unknown>(name: string): T | undefined {
    return this.services.get(name)?.value as T | undefined;
  }

  load(id: string, plugin: CompiledPlugin): void {
    if (!id || !id.trim()) throw new TypeError('Plugin id must be a non-empty string');
    if (this.records.has(id)) this.unload(id);

    this.records.set(id, {
      id,
      plugin,
      phase: 'idle',
      token: 0,
      cleanups: [],
      status: { state: 'idle', missing: [] },
    });
    this.reconcile();
  }

  unload(id: string): void {
    const record = this.records.get(id);
    if (!record) return;
    this.records.delete(id);
    record.token++;
    record.phase = 'idle';
    this.cleanup(record);
    this.emitStatus(id, { state: 'idle', missing: [] });
    this.scheduleReconcile();
  }

  getStatus(id: string): PluginStatus | undefined {
    return this.records.get(id)?.status;
  }

  subscribe(listener: (id: string, status: PluginStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  on<K extends string>(name: K, listener: PluginListener<K>): () => void {
    const entry: EventEntry = { owner: '', fn: listener as (payload: unknown) => void };
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    set.add(entry);
    return () => {
      set!.delete(entry);
      if (!set!.size && this.listeners.get(name) === set) this.listeners.delete(name);
    };
  }

  emit(name: string, payload?: unknown): void {
    const set = this.listeners.get(name);
    if (!set) return;
    for (const entry of [...set]) {
      try {
        const result: unknown = entry.fn(payload);
        if (isPromiseLike(result)) {
          void Promise.resolve(result).catch((error) => this.reportError(entry.owner, error));
        }
      } catch (e) {
        if (entry.owner) this.reportError(entry.owner, e);
      }
    }
  }

  dispose(): void {
    const records = this.records;
    this.records = new Map();
    for (const record of records.values()) {
      record.token++;
      record.phase = 'idle';
      this.cleanup(record);
    }
    this.services.clear();
    this.listeners.clear();
    this.statusListeners.clear();
  }

  private reconcile(): void {
    if (this.reconciling) {
      this.pending = true;
      return;
    }

    this.reconciling = true;
    try {
      let guard = 0;
      do {
        this.pending = false;
        this.reconcileOnce();
        guard++;
      } while (this.pending && guard < 1000);
    } finally {
      this.reconciling = false;
    }
  }

  private scheduleReconcile(): void {
    if (this.reconciling) {
      this.pending = true;
      return;
    }
    this.reconcile();
  }

  private reconcileOnce(): void {
    // Сначала снимаем тех, кто потерял зависимость: их очистка тоже меняет сервисы.
    let stopped = true;
    while (stopped) {
      stopped = false;
      for (const record of [...this.records.values()]) {
        if (record.phase !== 'active' && record.phase !== 'starting') continue;
        if (!this.missingDeps(record).length) continue;
        this.stop(record);
        stopped = true;
      }
    }

    for (const record of [...this.records.values()]) {
      if (record.phase !== 'idle') continue;
      const missing = this.missingDeps(record);
      if (missing.length) {
        this.setStatus(record, { state: 'waiting', missing });
        continue;
      }
      this.start(record);
    }
  }

  private start(record: PluginRecord): void {
    record.phase = 'starting';
    record.error = undefined;
    const token = ++record.token;
    this.setStatus(record, { state: 'starting', missing: [] });

    const ctx = this.createContext(record, token);
    let result: unknown;
    try {
      result = record.plugin.apply(ctx);
    } catch (e) {
      this.fail(record, token, e);
      return;
    }

    if (isPromiseLike(result)) {
      void Promise.resolve(result).then(
        () => this.finishStart(record, token),
        (e) => this.fail(record, token, e),
      );
    } else {
      this.finishStart(record, token);
    }
  }

  private finishStart(record: PluginRecord, token: number): void {
    if (
      record.token !== token ||
      this.records.get(record.id) !== record ||
      record.phase !== 'starting'
    ) {
      return;
    }
    record.phase = 'active';
    this.setStatus(record, { state: 'active', missing: [] });
    this.scheduleReconcile();
  }

  private fail(record: PluginRecord, token: number, error: unknown): void {
    if (record.token !== token || this.records.get(record.id) !== record) return;
    record.phase = 'failed';
    record.error = errorMessage(error);
    record.token++;
    this.cleanup(record);
    this.setStatus(record, { state: 'failed', missing: [], error: record.error });
    this.scheduleReconcile();
  }

  private stop(record: PluginRecord): void {
    record.phase = 'idle';
    record.token++;
    this.cleanup(record);
    const missing = this.missingDeps(record);
    this.setStatus(
      record,
      missing.length ? { state: 'waiting', missing } : { state: 'idle', missing: [] },
    );
  }

  private cleanup(record: PluginRecord): void {
    for (let i = record.cleanups.length - 1; i >= 0; i--) {
      const entry = record.cleanups[i];
      if (entry.done) continue;
      entry.done = true;
      try {
        entry.fn();
      } catch (e) {
        this.reportError(record.id, e);
      }
    }
    record.cleanups.length = 0;
  }

  private missingDeps(record: PluginRecord): string[] {
    return record.plugin.inject.filter((name) => !this.services.has(name));
  }

  private setStatus(record: PluginRecord, next: PluginStatus): void {
    const prev = record.status;
    const same =
      prev.state === next.state &&
      prev.error === next.error &&
      prev.missing.length === next.missing.length &&
      prev.missing.every((item, index) => item === next.missing[index]);
    if (same) return;
    record.status = next;
    this.emitStatus(record.id, next);
  }

  private emitStatus(id: string, status: PluginStatus): void {
    for (const listener of [...this.statusListeners]) {
      try {
        listener(id, status);
      } catch {
        // подписчик интерфейса не должен ронять жизненный цикл плагинов
      }
    }
  }

  private addCleanup(record: PluginRecord, token: number, fn: () => void): () => void {
    if (record.token !== token || !this.records.has(record.id)) return () => {};
    const entry: CleanupEntry = { fn, done: false };
    record.cleanups.push(entry);

    return () => {
      if (entry.done) return;
      entry.done = true;
      try {
        entry.fn();
      } catch (e) {
        this.reportError(record.id, e);
      }
    };
  }

  private storageFor(id: string): PluginStorage {
    if (this.options.storage) return this.options.storage(id);

    let data = this.fallbackStorage.get(id);
    if (!data) {
      data = new Map();
      this.fallbackStorage.set(id, data);
    }
    return {
      get: (key) => data!.get(key) ?? null,
      set: (key, value) => {
        data!.set(key, value);
      },
      remove: (key) => {
        data!.delete(key);
      },
    };
  }

  private reportError(pluginId: string, error: unknown): void {
    this.options.onError?.(pluginId, errorMessage(error));
  }

  private createContext(record: PluginRecord, token: number): PluginContext {
    const live = () => record.token === token && this.records.get(record.id) === record;
    const storage = this.storageFor(record.id);
    const scopedServices = new Map<object, unknown>();
    const addCleanup = (fn: () => void) => this.addCleanup(record, token, fn);

    // Сервисы-реестры привязывают регистрацию к плагину автоматически: в Cordis
    // эффект принадлежит волокну плагина, поэтому явный ctx.effect не нужен.
    const scopeService = (value: unknown): unknown => {
      if (value instanceof ScopedService) {
        if (!live()) return undefined;
        if (!scopedServices.has(value)) scopedServices.set(value, value.create(context));
        return scopedServices.get(value);
      }
      if (!(value instanceof HookRegistry) && !(value instanceof CommandRegistry)) return value;
      const cached = scopedServices.get(value);
      if (cached) return cached;

      const scoped = {
        register: (item: GeneratorHooks & PluginCommand) => {
          if (!live()) return () => {};
          if (value instanceof CommandRegistry && item?.id?.startsWith('builtin:') && !record.id.startsWith('builtin:')) {
            throw new Error('Reserved command id');
          }
          return addCleanup(value.register(item));
        },
      };
      scopedServices.set(value, scoped);
      return scoped;
    };

    const target = {
      pluginId: record.id,
      storage,
      effect: (setup: () => void | (() => void)): (() => void) => {
        if (typeof setup !== 'function') {
          throw new TypeError('ctx.effect expects a function');
        }
        if (!live()) return () => {};
        const cleanup = setup();
        return this.addCleanup(
          record,
          token,
          typeof cleanup === 'function' ? cleanup : () => {},
        );
      },
      on: <K extends string>(name: K, listener: PluginListener<K>): (() => void) => {
        if (typeof listener !== 'function') {
          throw new TypeError('Event listener must be a function');
        }
        if (!live()) return () => {};

        let set = this.listeners.get(name);
        if (!set) {
          set = new Set();
          this.listeners.set(name, set);
        }
        const entry: EventEntry = {
          owner: record.id,
          fn: listener as (payload: unknown) => void,
        };
        set.add(entry);

        const listeners = set;
        return this.addCleanup(record, token, () => {
          listeners.delete(entry);
          if (!listeners.size && this.listeners.get(name) === listeners) {
            this.listeners.delete(name);
          }
        });
      },
      emit: <K extends string>(name: K, payload?: PluginEventPayload<K>): void => {
        if (live()) this.emit(name, payload);
      },
      provide: (name: string, value: unknown): (() => void) => {
        if (!live()) return () => {};
        if (typeof name !== 'string' || !name.trim()) {
          throw new TypeError('Service name must be a non-empty string');
        }
        if (this.services.has(name)) {
          throw new Error(`Service "${name}" is already provided`);
        }

        const entry: ServiceEntry = { value };
        this.services.set(name, entry);
        this.scheduleReconcile();

        return this.addCleanup(record, token, () => {
          if (this.services.get(name) !== entry) return;
          this.services.delete(name);
          this.scheduleReconcile();
        });
      },
      get: <T = unknown>(name: string): T | undefined => {
        const value = this.services.get(name)?.value;
        if (value === undefined) return undefined;
        return scopeService(value) as T;
      },
    };

    const context: PluginContext = new Proxy(target as PluginContext, {
      get: (object, property, receiver) => {
        if (typeof property === 'string' && !(property in object)) {
          const value = this.services.get(property)?.value;
          return value === undefined ? undefined : scopeService(value);
        }
        return Reflect.get(object, property, receiver);
      },
      has: (object, property) => {
        if (typeof property === 'string' && !(property in object)) {
          return this.services.has(property);
        }
        return Reflect.has(object, property);
      },
    });
    return context;
  }
}

/** Готовый код для кнопки «Новый плагин»: показывает оба основных расширения. */
export const PLUGIN_EXAMPLE = `({
  // Add a service name here to wait for it before apply(ctx) runs.
  // Services: ui, spec, endpoint, generator, hooks, commands, settings,
  // theme, files, clipboard, notifications and (with Try it) request.
  inject: ['hooks'],

  apply(ctx) {
    // Hide JSDoc in generated types.
    ctx.hooks.register({ docs() { return []; } });

    // Subscribe to app events; listeners are removed when the plugin unloads.
    // Events: spec/loaded, spec/cleared, endpoint/selected.
    ctx.on('endpoint/selected', ({ endpoint }) => {
      if (endpoint) ctx.storage.set('lastEndpoint', endpoint.id);
    });

    // Add a view next to Overview and Types in the web app.
    ctx.ui?.registerTab({
      id: ctx.pluginId + '/operation',
      title: 'OpenAPI JSON',
      render({ endpoint }) {
        return JSON.stringify(endpoint.operation, null, 2);
      },
    });
  },
})`;
