import { computed, shallowRef, type Component, type VNode } from 'vue';
import type { EndpointEntry, OpenApiSpec, PluginContext } from '@openapi-parser/core';

export interface ViewData {
  spec: OpenApiSpec | null;
  endpoint: EndpointEntry | null;
  blocks: unknown[];
  active: boolean;
  sessionSource?: string;
  close?: () => void;
}

type View<T> = {
  id: string;
  title: string;
  order?: number;
  visible?(): boolean;
} & (
  | { component: Component; render?: never }
  | { render(data: T): string | VNode; component?: never }
);

export type Tab = View<ViewData & { endpoint: EndpointEntry }>;
export type Panel = View<ViewData> & { frameless?: boolean };

function views<T extends Tab | Panel>(autoSelect: boolean) {
  // При перезагрузке кода тот же id означает новый экземпляр и новое состояние Vue.
  const items = shallowRef<Array<T & { key: symbol }>>([]);
  const selected = shallowRef('');
  const visible = computed(() => items.value.filter(item => {
    try { return !item.visible || item.visible(); } catch { return false; }
  }).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)));
  const active = computed(() => visible.value.find(item => item.id === selected.value)
    ?? (autoSelect ? visible.value[0] : undefined));

  function register(ctx: PluginContext, item: T) {
    if (typeof item?.id !== 'string' || !item.id.trim() || typeof item.title !== 'string' || !item.title.trim()) {
      throw new TypeError('Expected view id and title');
    }
    if (item.id.startsWith('builtin:') && !ctx.pluginId.startsWith('builtin:')) throw new Error('Reserved UI id');
    if (items.value.some(view => view.id === item.id)) throw new Error(`Duplicate view: ${item.id}`);
    const component = item.component;
    if ((component === undefined) === (item.render === undefined)) {
      throw new TypeError('Expected either component or render');
    }
    if (component === undefined) {
      if (typeof item.render !== 'function') throw new TypeError('Expected render function');
    } else if (typeof component !== 'function' && (!component || typeof component !== 'object' ||
      !('setup' in component && typeof component.setup === 'function') &&
      !('render' in component && typeof component.render === 'function'))) {
      throw new TypeError('Expected Vue component with setup or render');
    }
    if (item.order !== undefined && !Number.isFinite(item.order)) throw new TypeError('Expected numeric order');
    return ctx.effect(() => {
      const view = { ...item, key: Symbol(item.id), get title() { return item.title; } };
      items.value = [...items.value, view];
      return () => {
        items.value = items.value.filter(other => other !== view);
        if (selected.value === view.id) selected.value = '';
      };
    });
  }
  function open(id: string) {
    if (!visible.value.some(view => view.id === id)) return false;
    selected.value = id;
    return true;
  }
  return { register, open, selected, active, visible };
}

export const tabs = views<Tab>(true);
export const panels = views<Panel>(false);
export const overlays = views<Panel>(false);
export const { active: activeTab, visible: visibleTabs, open: openTab } = tabs;
export const { active: activePanel, visible: visiblePanels, selected: activePanelId } = panels;
