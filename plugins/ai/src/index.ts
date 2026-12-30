import { definePlugin } from '@vladkutnyakov/qapi-plugin-sdk';
import applyAI from './plugin.ts';
import panelCss from './panel.css?raw';

export const aiPlugin = definePlugin({
  id: 'builtin:ai',
  manifest: {
    name: 'QAPI AI', author: 'Qapi', version: '0.2.0',
    engines: { qapi: '^1.0.0' },
    permissions: ['ui', 'spec', 'endpoint', 'app', 'clipboard', 'secrets'],
    dependencies: {},
  },
  title: () => 'QAPI AI',
  inject: ['ui', 'app', 'endpoint', 'spec', 'clipboard'],
  apply(ctx) {
    ctx.effect(() => {
      if (typeof document === 'undefined') return;
      const style = document.createElement('style');
      style.textContent = panelCss;
      document.head.append(style);
      return () => style.remove();
    });
    applyAI(ctx);
  },
});
