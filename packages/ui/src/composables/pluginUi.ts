import * as vue from 'vue';
import { computed, shallowRef } from 'vue';
import type { PluginContext } from '@openapi-parser/core';
import { overlays, panels, tabs, type Panel, type Tab } from './pluginTabs';

// Скомпилированные SFC используют и внутренние хелперы Vue. Экземпляр общий с оболочкой.
const blockProvider = shallowRef<() => unknown[]>();
export const blocks = computed(() => blockProvider.value?.() ?? []);

interface Contribution {
  id: string;
  title: string;
}
interface Button extends Contribution {
  icon: string;
  run(): unknown;
}
interface TypeAction extends Contribution {
  run(type: { name: string; code: string }): unknown;
}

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

export interface PluginUi {
  readonly vue: typeof vue;
  registerTab(item: Tab): () => void;
  openTab(id: string): void;
  openPanel(id: string): boolean;
  showDialog(title: string, text: string): void;
  registerButton(item: Button): () => void;
  registerPanel(item: Panel): () => void;
  registerOverlay(item: Panel): () => void;
  provideBlocks(provider: () => unknown[]): () => void;
  registerTypeAction(item: TypeAction): () => void;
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
    registerPanel: item => panels.register(ctx, item),
    registerOverlay: item => overlays.register(ctx, item),
    provideBlocks(provider) {
      if (typeof provider !== 'function' || blockProvider.value) throw new Error('Expected a unique block provider');
      return ctx.effect(() => {
        blockProvider.value = provider;
        return () => { blockProvider.value = undefined; };
      });
    },
    openPanel: panels.open,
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
