import { h } from 'vue';
import { definePlugin, type ViewData } from '@qapi/plugin-sdk';
import { t } from '@qapi/plugin-sdk/i18n';
import OperationOverview from './OperationOverview.vue';

export const overviewPlugin = definePlugin({
  id: 'builtin:tab-overview',
  title: () => t('docs.overview'),
  inject: ['ui', 'clipboard'],
  apply(ctx) {
    ctx.ui.registerTab({
      id: 'builtin:overview',
      get title() { return t('docs.overview'); },
      order: -2,
      component: ({ spec, endpoint, active }: ViewData) => h(OperationOverview, {
        endpoint, spec, active, writeText: ctx.clipboard.writeText,
      }),
    });
  },
});
