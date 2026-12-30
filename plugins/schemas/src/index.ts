import { h, reactive } from 'vue';
import { definePlugin } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import SchemaPanel from './SchemaPanel.vue';

export const schemasPlugin = definePlugin({
  id: 'builtin:schemas',
  manifest: {
    name: 'Schemas', author: 'Qapi', version: '0.1.0', engines: { qapi: '^1.0.0' },
    permissions: ['ui', 'spec', 'app', 'endpoint'], dependencies: {},
  },
  title: () => t('docs.schemas'),
  inject: ['ui', 'spec', 'app', 'endpoint'],
  apply(ctx) {
    const openRequest = reactive({ name: '', version: 0 });
    let openVersion = 0;
    ctx.on('schema/open', ({ name }) => {
      if (!name || !ctx.spec.schemas?.[name]) return;
      openRequest.name = name;
      openRequest.version = ++openVersion;
      ctx.ui.openPanel('builtin:schemas');
    });
    ctx.ui.registerPanel({
      id: 'builtin:schemas',
      get title() { return t('docs.schemas'); },
      visible: () => Object.keys(ctx.spec.schemas ?? {}).length > 0,
      frameless: true,
      defaultOpen: false,
      render: ({ spec, endpoint, close }) => h(SchemaPanel, {
        spec, storage: ctx.app.storage, activeEndpointId: endpoint?.id, onClose: close,
        openRequest,
        onOpenHandled: () => { openRequest.name = ''; },
        onSelectEndpoint: (id: string) => {
          ctx.endpoint.select(id);
          // В узком окне панель перекрывает рабочую область; после выбора эндпоинта её надо убрать.
          if (typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches) close?.();
        },
      }),
    });
  },
});
