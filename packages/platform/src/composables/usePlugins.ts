import { ref } from 'vue';
import {
  ScopedService,
  compilePlugin,
  PluginRuntime,
  type PluginCompileError,
  type PluginEvents,
  type PluginStatus,
  type PluginStorage,
} from '@vladkutnyakov/qapi-plugin-runtime';
import { CommandRegistry, type PluginCommand } from '@vladkutnyakov/qapi-plugin-sdk';
import { hostStorage } from '../host';

import { inspectPackage, runtimeId, withManifest, type StoredPlugin } from '../plugin-package';

const PLUGINS_KEY = 'openapi-parser:plugins';
const PLUGIN_DATA_PREFIX = 'openapi-parser:plugin-data:';

const commandRegistry = new CommandRegistry();

const plugins = ref<StoredPlugin[]>([]);
const runtimeStatuses = ref<Record<string, PluginStatus>>({});
const compileErrors = ref<Record<string, PluginCompileError>>({});
const commands = ref<PluginCommand[]>([]);
const runtimeErrors = ref<string[]>([]);
const updates = ref<Record<string, string>>({});
const managerOpen = ref(false);

let runtime: PluginRuntime | null = null;
let initialized = false;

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

function loadPlugin(plugin: StoredPlugin): void {
  const { issue, manifest } = inspectPackage(plugin.code, plugins.value, plugin);
  if (issue) {
    runtime!.unload(plugin.id);
    setRuntimeStatus(plugin.id, null);
    return;
  }
  const result = compilePlugin(plugin.code);
  setCompileError(plugin.id, result.error);
  if (!result.plugin) {
    runtime!.unload(plugin.id);
    setRuntimeStatus(plugin.id, null);
    return;
  }
  runtime!.load(plugin.id, withManifest(result.plugin, manifest));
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
  runtime.load('builtin:commands', {
    inject: [],
    apply: (ctx) => ctx.provide('commands', new ScopedService(consumer => commandRegistry.scoped(consumer))),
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
    const seen = new Set<string>();
    return parsed.filter(isStoredPlugin).filter(plugin => {
      if (seen.has(plugin.id)) return false;
      seen.add(plugin.id);
      return true;
    });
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

  const updateError = ref<PluginCompileError | null>(null);

  function savePlugin(name: string, code: string, editingId?: string): StoredPlugin | null {
    const current = plugins.value.find(item => item.id === editingId);
    const { issue, manifest, update } = inspectPackage(code, plugins.value, current);
    if (issue || update || (editingId && !current)) return null;
    updateError.value = null;
    // Не заменяем рабочую версию повреждённым бандлом. Отключённый код не вычисляем.
    const checked = current?.enabled && updates.value[current.id] === code ? compilePlugin(code) : null;
    if (checked?.error) {
      updateError.value = checked.error;
      return null;
    }
    const next = {
      id: current?.id ?? (manifest ? runtimeId(manifest.id) : newPluginId()),
      name: manifest?.name ?? name.trim(), code, enabled: current?.enabled ?? true,
    };
    plugins.value = current ? plugins.value.map(item => item === current ? next : item) : [...plugins.value, next];
    persist();
    if (checked?.plugin) runtime!.load(next.id, withManifest(checked.plugin, manifest));
    else if (next.enabled && current?.code !== code) loadPlugin(next);
    return next;
  }

  // Непроверенный JS не попадает в постоянное хранилище до явного принятия обновления.
  function stageUpdate(code: string): string | null {
    const { update, manifest } = inspectPackage(code, plugins.value);
    if (!update || !manifest) return null;
    updates.value = { ...updates.value, [update.id]: code };
    return update.id;
  }

  function dismissUpdate(id: string) {
    delete updates.value[id];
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
    dismissUpdate(id);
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
    runtimeStatuses,
    compileErrors,
    commands,
    runtimeErrors,
    managerOpen,
    startPlugins,
    savePlugin, updateError, updates, stageUpdate, dismissUpdate,
    setEnabled,
    deletePlugin,
    runCommand,
    runtime: runtime!,
    emit,
  };
}
