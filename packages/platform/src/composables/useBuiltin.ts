import { onBeforeUnmount, shallowRef } from 'vue';
import type { CompiledPlugin } from '@qapi/plugin-runtime';
import { hostStorage } from '../host';
import { usePlugins } from './usePlugins';

interface Builtin {
  id: string;
  title: () => string;
  enabled: boolean;
  toggle(): void;
}

export const builtins = shallowRef<Builtin[]>([]);

/** Встроенный плагин живёт не дольше экрана, состояние включения — между сеансами. */
export function useBuiltin(id: string, title: () => string, plugin: CompiledPlugin) {
  const { runtime } = usePlugins();
  const key = `openapi-parser:${id}`;
  const item: Builtin = {
    id, title, enabled: hostStorage.get(key) !== '0',
    toggle() {
      item.enabled = !item.enabled;
      hostStorage.set(key, item.enabled ? '1' : '0');
      if (item.enabled) runtime.load(id, plugin);
      else runtime.unload(id);
      builtins.value = [...builtins.value];
    },
  };
  builtins.value = [...builtins.value, item];
  if (item.enabled) runtime.load(id, plugin);
  onBeforeUnmount(() => {
    runtime.unload(id);
    builtins.value = builtins.value.filter(entry => entry !== item);
  });
}
