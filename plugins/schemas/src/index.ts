import { h } from 'vue';
import { definePlugin } from '@qapi/plugin-sdk';
import { t } from '@qapi/plugin-sdk/i18n';
import SchemaPanel from './SchemaPanel.vue';

export const schemasPlugin = definePlugin({
  id: 'builtin:schemas',
  title: () => t('docs.schemas'),
  inject: ['ui', 'spec', 'app'],
  apply(ctx) {
    ctx.ui.registerPanel({
      id: 'builtin:schemas',
      get title() { return t('docs.schemas'); },
      visible: () => Object.keys(ctx.spec.schemas ?? {}).length > 0,
      frameless: true,
      defaultOpen: true,
      render: ({ spec, close }) => h(SchemaPanel, {
        spec, storage: ctx.app.storage, onClose: close,
      }),
    });
  },
});
