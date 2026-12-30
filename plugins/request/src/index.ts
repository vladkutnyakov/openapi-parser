import { h } from 'vue';
import { definePlugin, type ViewData } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import OperationRequest from './OperationRequest.vue';

export const requestPlugin = definePlugin({
  id: 'builtin:tab-request',
  manifest: {
    name: 'Request', author: 'Qapi', version: '0.1.0', engines: { qapi: '^1.0.0' },
    permissions: ['ui', 'spec', 'request', 'clipboard', 'app', 'auth', 'files'], dependencies: {},
  },
  title: () => t('request.title'),
  inject: ['ui', 'spec', 'request', 'clipboard', 'app', 'auth', 'files'],
  apply(ctx) {
    ctx.ui.registerTab({
      id: 'builtin:request',
      get title() { return t('request.title'); },
      actionTitle: () => t('docs.tryIt'),
      order: -1,
      component: ({ spec, endpoint, active, sessionSource }: ViewData) => h(OperationRequest, {
        endpoint, spec, active, sessionSource,
        registerForm: (form: unknown) => ctx.provide('requestForm', form),
        getSource: () => ctx.spec.source,
        auth: ctx.auth,
        sendRequest: ctx.request.send,
        requestSession: ctx.request.session,
        storage: ctx.app.storage,
        pickFile: ctx.files.pick,
        saveFile: ctx.files.saveFile,
        writeText: ctx.clipboard.writeText,
      }),
    });
  },
});
