import { onBeforeUnmount, shallowRef } from 'vue';
import type { QapiPlugin } from '@vladkutnyakov/qapi-plugin-sdk';
import { compatible, withManifest } from '../plugin-package';
import { hostStorage } from '../host';
import { usePlugins } from './usePlugins';

interface Builtin {
  manifest: QapiPlugin['manifest'];
  id: string;
  title: () => string;
  enabled: boolean;
  toggle(): void;
}

export const builtins = shallowRef<Builtin[]>([]);

/** Встроенный плагин живёт не дольше экрана, состояние включения — между сеансами. */
export function useBuiltin(plugin: QapiPlugin) {
  const { id, title, manifest } = plugin;
  const supported = !manifest || compatible(manifest);
  const compiled = withManifest(plugin, manifest);
  const { runtime } = usePlugins();
  const key = `openapi-parser:${id}`;
  const item: Builtin = {
    id, title, manifest, enabled: hostStorage.get(key) !== '0',
    toggle() {
      item.enabled = !item.enabled;
      hostStorage.set(key, item.enabled ? '1' : '0');
      if (item.enabled && supported) runtime.load(id, compiled);
      else runtime.unload(id);
      builtins.value = [...builtins.value];
    },
  };
  builtins.value = [...builtins.value, item];
  if (item.enabled && supported) runtime.load(id, compiled);
  onBeforeUnmount(() => {
    runtime.unload(id);
    builtins.value = builtins.value.filter(entry => entry !== item);
  });
}
