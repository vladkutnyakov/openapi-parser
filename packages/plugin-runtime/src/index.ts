import { satisfiesVersion } from './versions';
export * from './versions';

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

/**
 * События приложения, которые видят плагины. Приложение расширяет интерфейс
 * объявлением модуля `declare module '@vladkutnyakov/qapi-plugin-runtime'`, поэтому рантайм
 * не знает о его типах.
 */
export interface PluginEvents {}

export type PluginEventPayload<K extends string> = K extends keyof PluginEvents
  ? PluginEvents[K]
  : unknown;

export type PluginListener<K extends string> = (payload: PluginEventPayload<K>) => void;

export interface PluginContext {
  readonly pluginId: string;
  readonly storage: PluginStorage;
  effect(setup: () => void | (() => void)): () => void;
  on<K extends string>(name: K, listener: PluginListener<K>): () => void;
  emit<K extends string>(name: K, payload?: PluginEventPayload<K>): void;
  provide(name: string, value: unknown): () => void;
  provideScoped(name: string, create: (consumer: PluginContext) => unknown): () => void;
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
  /** Версия плагина для проверки зависимостей других плагинов. */
  version?: string;
  /** Зависимости от других плагинов: runtime id -> диапазон версий. */
  dependencies?: Record<string, string>;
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
 * Код плагина — выражение-объект или функция:
 * `({ inject: ['service'], apply(ctx) { ... } })`. `export` писать не нужно:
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
  /** Отсутствующие или несовместимые плагины (их runtime id). */
  missingPlugins?: string[];
  /** Runtime id плагинов, образующих цикл зависимостей. */
  cycle?: string[];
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

function sameStatusList(left: string[] | undefined, right: string[] | undefined): boolean {
  if (left === right) return true;
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((item, index) => item === b[index]);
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

  /** Зарегистрировать сервис приложения. */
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
        if (
          !this.missingServiceDeps(record).length &&
          !this.missingPluginDeps(record).length
        ) {
          continue;
        }
        this.stop(record);
        stopped = true;
      }
    }

    for (const record of [...this.records.values()]) {
      if (record.phase !== 'idle') continue;
      const missing = this.missingServiceDeps(record);
      const missingPlugins = this.missingPluginDeps(record);
      if (missing.length || missingPlugins.length) {
        this.setStatus(record, this.waitingStatus(record, missing, missingPlugins));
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
    const missing = this.missingServiceDeps(record);
    const missingPlugins = this.missingPluginDeps(record);
    this.setStatus(
      record,
      missing.length || missingPlugins.length
        ? this.waitingStatus(record, missing, missingPlugins)
        : { state: 'idle', missing: [] },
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

  private missingServiceDeps(record: PluginRecord): string[] {
    return record.plugin.inject.filter((name) => !this.services.has(name));
  }

  private versionMatches(provider: PluginRecord, range: string): boolean {
    const version = provider.plugin.version;
    return version === undefined ? range === '*' : satisfiesVersion(version, range);
  }

  private missingPluginDeps(record: PluginRecord): string[] {
    const dependencies = record.plugin.dependencies;
    if (!dependencies) return [];
    const missing: string[] = [];
    for (const [id, range] of Object.entries(dependencies)) {
      const provider = this.records.get(id);
      if (!provider || provider.phase !== 'active' || !this.versionMatches(provider, range)) {
        missing.push(id);
      }
    }
    return missing;
  }

  /** Плагины, которые одновременно достижимы из record и могут вернуться к нему. */
  private findCycle(record: PluginRecord): string[] | undefined {
    if (record.phase !== 'idle') return undefined;
    const graph = new Map<string, string[]>();
    for (const current of this.records.values()) {
      if (current.phase !== 'idle' || !current.plugin.dependencies) continue;
      const edges: string[] = [];
      for (const id of Object.keys(current.plugin.dependencies)) {
        const target = this.records.get(id);
        if (target && target.phase === 'idle') edges.push(id);
      }
      if (edges.length) graph.set(current.id, edges);
    }
    if (!graph.has(record.id)) return undefined;

    const forward = new Set<string>();
    const forwardStack = [...(graph.get(record.id) ?? [])];
    while (forwardStack.length) {
      const id = forwardStack.pop()!;
      if (forward.has(id)) continue;
      forward.add(id);
      if (id === record.id) continue;
      const next = graph.get(id);
      if (next) forwardStack.push(...next);
    }
    if (!forward.has(record.id)) return undefined;

    const reverse = new Map<string, string[]>();
    for (const [from, edges] of graph) {
      for (const to of edges) {
        let list = reverse.get(to);
        if (!list) {
          list = [];
          reverse.set(to, list);
        }
        list.push(from);
      }
    }
    const backward = new Set<string>();
    const backwardStack = [...(reverse.get(record.id) ?? [])];
    while (backwardStack.length) {
      const id = backwardStack.pop()!;
      if (id === record.id || backward.has(id)) continue;
      backward.add(id);
      const prev = reverse.get(id);
      if (prev) backwardStack.push(...prev);
    }

    const members = [...forward].filter((id) => id === record.id || backward.has(id));
    return members.sort();
  }

  private waitingStatus(record: PluginRecord, missing: string[], missingPlugins: string[]): PluginStatus {
    const status: PluginStatus = { state: 'waiting', missing };
    if (missingPlugins.length) {
      status.missingPlugins = missingPlugins;
      const cycle = this.findCycle(record);
      if (cycle) status.cycle = cycle;
    }
    return status;
  }

  private setStatus(record: PluginRecord, next: PluginStatus): void {
    const prev = record.status;
    const same =
      prev.state === next.state &&
      prev.error === next.error &&
      sameStatusList(prev.missing, next.missing) &&
      sameStatusList(prev.missingPlugins, next.missingPlugins) &&
      sameStatusList(prev.cycle, next.cycle);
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

    // ScopedService создаёт отдельный экземпляр на каждого потребителя: его
    // регистрации живут через effect потребительского контекста.
    const scopeService = (value: unknown): unknown => {
      if (value instanceof ScopedService) {
        if (!live()) return undefined;
        if (!scopedServices.has(value)) scopedServices.set(value, value.create(context));
        return scopedServices.get(value);
      }
      return value;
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
      provideScoped: (name: string, create: (consumer: PluginContext) => unknown) =>
        context.provide(name, new ScopedService(create)),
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
