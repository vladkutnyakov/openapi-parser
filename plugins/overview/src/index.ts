import { h } from 'vue';
import { definePlugin, type ViewData } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import OperationOverview from './OperationOverview.vue';

export const overviewPlugin = definePlugin({
  id: 'builtin:tab-overview',
  manifest: {
    name: 'Overview', author: 'Qapi', version: '0.1.0', engines: { qapi: '^1.0.0' },
    permissions: ['ui', 'spec', 'clipboard'], dependencies: {},
  },
  title: () => t('docs.overview'),
  inject: ['ui', 'clipboard', 'app'],
  apply(ctx) {
    ctx.ui.registerTab({
      id: 'builtin:overview',
      get title() { return t('docs.overview'); },
      order: -2,
      component: ({ spec, endpoint, active }: ViewData) => h(OperationOverview, {
        endpoint, spec, active, writeText: ctx.clipboard.writeText, storage: ctx.app.storage,
        openSchema: (name: string) => ctx.emit('schema/open', { name }),
      }),
    });
  },
});
