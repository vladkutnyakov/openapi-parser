import { getHost } from '../host';
import { t } from '../i18n';
import OperationOverview from '../components/OperationOverview.vue';
import OperationRequest from '../components/OperationRequest.vue';
import type { PluginUi } from './pluginUi';
import { useBuiltin } from './useBuiltin';

const views = [
  { name: 'overview', title: 'docs.overview', component: OperationOverview },
  { name: 'request', title: 'request.title', component: OperationRequest },
] as const;

export function useOperationPlugins() {
  for (const [index, view] of views.entries()) {
    if (view.name === 'request' && !getHost().sendRequest) continue;
    useBuiltin(`builtin:tab-${view.name}`, () => t(view.title), {
      inject: ['ui'],
      apply(ctx) {
        ctx.get<PluginUi>('ui')!.registerTab({
          id: `builtin:${view.name}`,
          get title() { return t(view.title); },
          order: index - views.length,
          component: view.component,
        });
      },
    });
  }
}
