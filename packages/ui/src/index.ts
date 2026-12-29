import { createApp } from 'vue';
import type { HostBridge, QapiPlugin } from '@vladkutnyakov/qapi-plugin-sdk';
import { setHost } from '@qapi/platform';
import App from './App.vue';

// Настройки читаются лениво в setup, после регистрации оболочки.
export function createQapiApp({ host, plugins }: { host: HostBridge; plugins?: readonly QapiPlugin[] }) {
  const ids = new Set<string>();
  for (const { id } of plugins ?? []) {
    if (!id.trim() || /^(?:builtin|plugin):/.test(id) || ids.has(id)) throw new Error(`Invalid plugin id: ${id}`);
    ids.add(id);
  }
  setHost(host);
  return createApp(App, { plugins });
}
