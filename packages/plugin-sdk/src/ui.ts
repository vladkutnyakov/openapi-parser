import type * as vue from 'vue';
import type { Component, VNode } from 'vue';
import type { EndpointEntry, OpenApiSpec } from '@vladkutnyakov/qapi-core';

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

export type Tab = View<ViewData & { endpoint: EndpointEntry }> & { actionTitle?: () => string };
export type Panel = View<ViewData> & {
  frameless?: boolean;
  defaultOpen?: boolean;
  /** Постоянная правая колонка, независимая от обычных панелей. */
  dock?: boolean;
};

interface Contribution {
  id: string;
  title: string;
}
export interface Button extends Contribution {
  icon: string;
  run(): unknown;
}
export interface TypeAction extends Contribution {
  run(type: { name: string; code: string }): unknown;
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

