import { definePlugin, type AuthProvider } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

/**
 * Встроенные схемы авторизации. Имена провайдеров и полей — ключи словаря
 * `authProvider.*`: AuthManager резолвит их через t() при отображении, поэтому
 * смена языка не требует перерегистрации провайдеров.
 */
export const authProviders: readonly AuthProvider[] = [
  {
    id: 'bearer',
    name: 'authProvider.bearer.name',
    fields: [{ key: 'token', label: 'authProvider.token', secret: true }],
    rules: [{ target: 'header', name: 'Authorization', value: 'Bearer {{token}}' }],
  },
  {
    id: 'basic',
    name: 'authProvider.basic.name',
    fields: [
      { key: 'username', label: 'authProvider.username' },
      { key: 'password', label: 'authProvider.password', secret: true },
    ],
    rules: [{ target: 'header', name: 'Authorization', value: '{{username}}:{{password}}', basic: true }],
  },
  {
    id: 'apiKey',
    name: 'authProvider.apiKey.name',
    fields: [
      { key: 'name', label: 'authProvider.name' },
      { key: 'value', label: 'authProvider.value', secret: true },
      { key: 'location', label: 'authProvider.location', options: ['header', 'query', 'cookie'] },
    ],
    rules: [{ target: '{{location}}', name: '{{name}}', value: '{{value}}' }],
  },
  {
    id: 'cookie',
    name: 'authProvider.cookie.name',
    fields: [
      { key: 'name', label: 'authProvider.name' },
      { key: 'value', label: 'authProvider.value', secret: true },
    ],
    rules: [{ target: 'cookie', name: '{{name}}', value: '{{value}}' }],
  },
  {
    id: 'custom',
    name: 'authProvider.custom.name',
    fields: [
      { key: 'name', label: 'authProvider.name' },
      { key: 'value', label: 'authProvider.value', secret: true },
    ],
    rules: [{ target: 'header', name: '{{name}}', value: '{{value}}' }],
  },
];

export const authStandardPlugin = definePlugin({
  id: 'builtin:auth-standard',
  manifest: {
    name: 'Standard auth', author: 'Qapi', version: '0.1.0', engines: { qapi: '^1.0.0' },
    permissions: ['auth'], dependencies: {},
  },
  title: () => t('authProvider.plugin.title'),
  inject: ['auth'],
  apply(ctx) {
    for (const provider of authProviders) {
      ctx.auth.registerProvider(provider);
    }
    if (ctx.auth.browserAvailable) {
      ctx.auth.registerProvider({
        id: 'browser',
        name: 'browser.name',
        fields: [
          { key: 'loginUrl', label: 'browser.loginUrl' },
          { key: 'successUrl', label: 'browser.successUrl', optional: true },
          { key: 'cookieName', label: 'browser.cookieName', optional: true },
          { key: 'csrfCookie', label: 'browser.csrfCookie', optional: true, defaultValue: 'XSRF-TOKEN' },
          { key: 'csrfHeader', label: 'browser.csrfHeader', optional: true, defaultValue: 'X-XSRF-TOKEN' },
        ],
        rules: [],
      });
    }
  },
});
