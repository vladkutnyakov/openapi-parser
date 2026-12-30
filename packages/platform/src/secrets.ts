import type { PluginContext } from '@vladkutnyakov/qapi-plugin-runtime';
import type { PluginSecrets } from '@vladkutnyakov/qapi-plugin-sdk';
import { getHost } from './host';

/** Сервис привязан к контексту потребителя: плагин видит только свои секреты. */
export function secretsService(ctx: PluginContext): PluginSecrets {
  const secrets = getHost().secrets;
  if (!secrets) throw new Error('Secret storage is not available');
  return {
    get: (key) => secrets.get(ctx.pluginId, key),
    set: (key, value) => secrets.set(ctx.pluginId, key, value),
    remove: (key) => secrets.remove(ctx.pluginId, key),
  };
}
