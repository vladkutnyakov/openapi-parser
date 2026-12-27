import { h } from 'vue';
import { definePlugin, type ViewData } from '@qapi/plugin-sdk';
import { t } from '@qapi/plugin-sdk/i18n';
import OperationRequest from './OperationRequest.vue';

export const requestPlugin = definePlugin({
  id: 'builtin:tab-request',
  title: () => t('request.title'),
  inject: ['ui', 'request', 'clipboard', 'app'],
  apply(ctx) {
    ctx.ui.registerTab({
      id: 'builtin:request',
      get title() { return t('request.title'); },
      actionTitle: () => t('docs.tryIt'),
      order: -1,
      component: ({ spec, endpoint, active, sessionSource }: ViewData) => h(OperationRequest, {
        endpoint, spec, active, sessionSource,
        sendRequest: ctx.request.send,
        requestSession: ctx.request.session,
        storage: ctx.app.storage,
        writeText: ctx.clipboard.writeText,
      }),
    });
  },
});
