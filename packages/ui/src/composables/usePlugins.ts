import { computed, ref } from 'vue';
import {
  CommandRegistry,
  compilePlugin,
  HookRegistry,
  PluginRuntime,
  type CompiledPlugin,
  type GeneratorHooks,
  type PluginCommand,
  type PluginCompileError,
  type PluginEvents,
  type PluginStatus,
  type PluginStorage,
} from '@openapi-parser/core';
import { hostStorage } from '../host';

export interface StoredPlugin {
  id: string;
  name: string;
  code: string;
  enabled: boolean;
}

const PLUGINS_KEY = 'openapi-parser:plugins';
const PLUGIN_DATA_PREFIX = 'openapi-parser:plugin-data:';

const hooksRegistry = new HookRegistry();
const commandRegistry = new CommandRegistry();

const plugins = ref<StoredPlugin[]>([]);
const runtimeStatuses = ref<Record<string, PluginStatus>>({});
const compileErrors = ref<Record<string, PluginCompileError>>({});
const commands = ref<PluginCommand[]>([]);
const runtimeErrors = ref<string[]>([]);
const managerOpen = ref(false);
const hooksRevision = ref(0);

let runtime: PluginRuntime | null = null;
let initialized = false;

const pluginHooks = computed<GeneratorHooks>(() => {
  void hooksRevision.value;
  return hooksRegistry.snapshot();
});

function setRuntimeStatus(id: string, status: PluginStatus | null): void {
  if (status) {
    runtimeStatuses.value = { ...runtimeStatuses.value, [id]: status };
    return;
  }
  if (!(id in runtimeStatuses.value)) return;
  const next = { ...runtimeStatuses.value };
  delete next[id];
  runtimeStatuses.value = next;
}

function setCompileError(id: string, error: PluginCompileError | null): void {
  if (error) {
    compileErrors.value = { ...compileErrors.value, [id]: error };
    return;
  }
  if (!(id in compileErrors.value)) return;
  const next = { ...compileErrors.value };
  delete next[id];
  compileErrors.value = next;
}

function compileFor(plugin: StoredPlugin): CompiledPlugin | null {
  const result = compilePlugin(plugin.code);
  setCompileError(plugin.id, result.error);
  return result.plugin;
}

function loadPlugin(plugin: StoredPlugin): void {
  const compiled = compileFor(plugin);
  if (!compiled) {
    runtime?.unload(plugin.id);
    setRuntimeStatus(plugin.id, null);
    return;
  }
  runtime!.load(plugin.id, compiled);
}


function init(): void {
  if (initialized) return;
  initialized = true;

  runtime = new PluginRuntime({
    storage: pluginStorage,
    onError: (pluginId, message) => {
      runtimeErrors.value = [...runtimeErrors.value.slice(-19), `${pluginId}: ${message}`];
    },
  });
  runtime.load('builtin:hooks', {
    inject: [],
    apply: (ctx) => ctx.provide('hooks', hooksRegistry),
  });
  runtime.load('builtin:commands', {
    inject: [],
    apply: (ctx) => ctx.provide('commands', commandRegistry),
  });

  hooksRegistry.subscribe(() => {
    hooksRevision.value++;
  });
  commandRegistry.subscribe(() => {
    commands.value = commandRegistry.list().filter((command) => !command.id.startsWith('builtin:'));
  });
  runtime.subscribe((id, status) => setRuntimeStatus(id, status));

  plugins.value = readPlugins();
}

// Сохранённый код должен видеть тот же набор сервисов, что и новый плагин в редакторе.
function startPlugins() {
  for (const plugin of plugins.value) {
    if (plugin.enabled) loadPlugin(plugin);
  }
  return () => {
    for (const plugin of plugins.value) runtime!.unload(plugin.id);
  };
}

function newPluginId(): string {
  return `plugin:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function persist(): void {
  hostStorage.set(PLUGINS_KEY, JSON.stringify(plugins.value));
}

function isStoredPlugin(item: unknown): item is StoredPlugin {
  if (!item || typeof item !== 'object') return false;
  return (
    'id' in item &&
    typeof item.id === 'string' &&
    item.id.startsWith('plugin:') &&
    'name' in item &&
    typeof item.name === 'string' &&
    'code' in item &&
    typeof item.code === 'string' &&
    'enabled' in item &&
    typeof item.enabled === 'boolean'
  );
}

function readPlugins(): StoredPlugin[] {
  try {
    const raw = hostStorage.get(PLUGINS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredPlugin);
  } catch {
    return [];
  }
}

function readPluginData(key: string): Record<string, string> {
  try {
    const raw = hostStorage.get(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

function writePluginData(key: string, data: Record<string, string>): void {
  hostStorage.set(key, JSON.stringify(data));
}

function pluginStorage(pluginId: string): PluginStorage {
  const key = `${PLUGIN_DATA_PREFIX}${pluginId}`;
  return {
    get(name) {
      const value = readPluginData(key)[name];
      return typeof value === 'string' ? value : null;
    },
    set(name, value) {
      const data = readPluginData(key);
      data[name] = String(value);
      writePluginData(key, data);
    },
    remove(name) {
      const data = readPluginData(key);
      if (!(name in data)) return;
      delete data[name];
      writePluginData(key, data);
    },
  };
}

export function usePlugins() {
  init();

  function createPlugin(name: string, code: string, enabled = true): StoredPlugin {
    const plugin: StoredPlugin = {
      id: newPluginId(),
      name: name.trim(),
      code,
      enabled,
    };
    plugins.value = [...plugins.value, plugin];
    persist();
    if (enabled) loadPlugin(plugin);
    return plugin;
  }

  function updatePlugin(id: string, patch: { name?: string; code?: string }): void {
    const index = plugins.value.findIndex((plugin) => plugin.id === id);
    if (index < 0) return;
    const current = plugins.value[index];
    const next: StoredPlugin = {
      ...current,
      name: patch.name !== undefined ? patch.name : current.name,
      code: patch.code !== undefined ? patch.code : current.code,
    };
    const list = [...plugins.value];
    list[index] = next;
    plugins.value = list;
    persist();

    const codeChanged = next.code !== current.code;
    if (next.enabled && codeChanged) loadPlugin(next);
  }

  function setEnabled(id: string, enabled: boolean): void {
    const index = plugins.value.findIndex((plugin) => plugin.id === id);
    if (index < 0) return;
    const current = plugins.value[index];
    if (current.enabled === enabled) return;

    const next: StoredPlugin = { ...current, enabled };
    const list = [...plugins.value];
    list[index] = next;
    plugins.value = list;
    persist();

    if (enabled) {
      loadPlugin(next);
      return;
    }
    runtime?.unload(id);
    setRuntimeStatus(id, null);
    setCompileError(id, null);
  }

  function deletePlugin(id: string): void {
    runtime?.unload(id);
    setRuntimeStatus(id, null);
    setCompileError(id, null);
    plugins.value = plugins.value.filter((plugin) => plugin.id !== id);
    persist();
    hostStorage.set(`${PLUGIN_DATA_PREFIX}${id}`, '{}');
  }

  async function runCommand(id: string): Promise<void> {
    await commandRegistry.run(id);
  }

  function emit<K extends keyof PluginEvents>(name: K, payload: PluginEvents[K]): void {
    runtime?.emit(name, payload);
  }

  return {
    plugins,
    pluginHooks,
    runtimeStatuses,
    compileErrors,
    commands,
    runtimeErrors,
    managerOpen,
    startPlugins,
    createPlugin,
    updatePlugin,
    setEnabled,
    deletePlugin,
    runCommand,
    runtime: runtime!,
    emit,
  };
}
