import type { Button, TypeAction, PluginUi } from '@vladkutnyakov/qapi-plugin-sdk';
import * as vue from 'vue';
import { computed, shallowRef } from 'vue';
import type { PluginContext } from '@vladkutnyakov/qapi-plugin-runtime';
import { docks, overlays, panels, tabs } from './pluginTabs';

// Скомпилированные SFC используют и внутренние хелперы Vue. Экземпляр общий с оболочкой.
const blockProvider = shallowRef<() => unknown[]>();
export const blocks = computed(() => blockProvider.value?.() ?? []);
export const panelOpen = shallowRef(0);

function registry<T extends Button | TypeAction>() {
  const items = shallowRef<T[]>([]);
  function register(ctx: PluginContext, item: T) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || typeof item.title !== 'string' || !item.title.trim() || typeof item.run !== 'function') {
      throw new TypeError('Expected id, title and run()');
    }
    if (item.id.startsWith('builtin:') && !ctx.pluginId.startsWith('builtin:')) throw new Error('Reserved UI id');
    if (items.value.some(entry => entry.id === item.id)) throw new Error(`Duplicate UI id: ${item.id}`);
    return ctx.effect(() => {
      items.value = [...items.value, item];
      return () => {
        items.value = items.value.filter(entry => entry !== item);
      };
    });
  }
  return { items, register };
}

const buttons = registry<Button>();
const actions = registry<TypeAction>();
export const toolbar = buttons.items;
export const typeActions = actions.items;
export const modal = shallowRef<{ owner: string; title: string; text: string }>();
export const notice = shallowRef<{ owner: string; text: string }>();
let timer: ReturnType<typeof setTimeout>;

function notify(owner: string, text: string) {
  clearTimeout(timer);
  notice.value = { owner, text: String(text) };
  timer = setTimeout(() => { notice.value = undefined; }, 4000);
}

export async function invoke(action: () => unknown) {
  try { await action(); } catch (error) { notify('app', String(error)); }
}

export function notificationsService(ctx: PluginContext) {
  let active = true;
  ctx.effect(() => () => {
    active = false;
    if (notice.value?.owner === ctx.pluginId) {
      clearTimeout(timer);
      notice.value = undefined;
    }
  });
  return { show(text: string) { if (active) notify(ctx.pluginId, text); } };
}

export function uiService(ctx: PluginContext): PluginUi {
  let active = true;
  ctx.effect(() => () => {
    active = false;
    if (modal.value?.owner === ctx.pluginId) modal.value = undefined;
  });
  return {
    vue,
    registerTab: item => tabs.register(ctx, item),
    openTab: tabs.open,
    registerPanel: item => (item.dock ? docks : panels).register(ctx, item),
    registerOverlay: item => overlays.register(ctx, item),
    provideBlocks(provider) {
      if (typeof provider !== 'function' || blockProvider.value) throw new Error('Expected a unique block provider');
      return ctx.effect(() => {
        blockProvider.value = provider;
        return () => { blockProvider.value = undefined; };
      });
    },
    openPanel(id: string) {
      const opened = panels.open(id) || docks.open(id);
      if (opened) panelOpen.value++;
      return opened;
    },
    registerButton(item: Button) {
      if (typeof item?.icon !== 'string' || !item.icon.trim()) throw new TypeError('Expected button icon');
      return buttons.register(ctx, item);
    },
    registerTypeAction: (item: TypeAction) => actions.register(ctx, item),
    showDialog(title: string, text: string) {
      if (!active) return;
      modal.value = { owner: ctx.pluginId, title: String(title), text: String(text) };
    },
  };
}
