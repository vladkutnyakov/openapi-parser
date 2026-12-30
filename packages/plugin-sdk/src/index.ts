import type { CompiledPlugin, PluginContext } from '@vladkutnyakov/qapi-plugin-runtime';
import type { EndpointEntry, OpenApiSpec, SpecErrorPayload } from '@vladkutnyakov/qapi-core';
import type { CommandRegistry } from './commands';
import type { HostBridge, HostStorage, RequestFile } from './host';
import type { PluginSecrets } from './host';
import type { Locale } from './i18n/types';
import type { SettingsService, ThemeService } from './preferences';
import type { RecentSource } from './recent-sources';
import type { RequestService } from './request';
import type { AuthService } from './auth';
import type { PluginUi, TypeAction } from './ui';
import './events';
import type { PluginManifest } from './manifest';

export * from './manifest';
export * from './auth';

export * from './commands';
export * from './host';
export type * from './codex';
export * from './preferences';
export * from './request';
export * from './request-form';
export * from './ui';
export type { Locale } from './i18n/types';
export type { PluginContext, PluginEvents, PluginStorage } from '@vladkutnyakov/qapi-plugin-runtime';

/** Плагины могут типизировать собственные сервисы через module augmentation. */
export interface QapiServices {
  ui: PluginUi;
  app: {
    readonly locale: Locale;
    readonly sdkVersion: string;
    readonly streamPost?: HostBridge['streamPost'];
    readonly codex?: HostBridge['codex'];
    readonly mcp?: HostBridge['mcp'];
    readonly managerOpen: boolean;
    readonly typeActions: TypeAction[];
    readonly storage: HostStorage;
    invoke(action: () => unknown): Promise<void>;
  };
  spec: {
    readonly current: OpenApiSpec | null;
    readonly source: string;
    readonly recent: RecentSource[];
    readonly schemas: NonNullable<NonNullable<OpenApiSpec['components']>['schemas']>;
    load: HostBridge['loadSpec'];
    errorMessage(error: SpecErrorPayload): string;
    resolve(pointer: string): unknown;
    reload(): Promise<void>;
  };
  endpoint: {
    readonly current: EndpointEntry | null;
    readonly list: EndpointEntry[];
    select(id: string): boolean;
  };
  clipboard: { writeText: HostBridge['copyText'] };
  files: {
    open: HostBridge['pickTextFile'];
    save: HostBridge['saveTextFile'];
    pick: () => Promise<RequestFile | null>;
    saveFile: (name: string, data: string, mime: string) => Promise<void>;
  };
  commands: Pick<CommandRegistry, 'register'>;
  notifications: { show(text: string): void };
  request: RequestService;
  auth: AuthService;
  secrets: PluginSecrets;
  settings: SettingsService;
  theme: ThemeService;
}

export type QapiContext<K extends keyof QapiServices> = PluginContext & Pick<QapiServices, K>;

export interface QapiPlugin extends CompiledPlugin {
  manifest?: PluginManifest;
  id: string;
  title(): string;
}

/** Runtime запускает apply только после появления всех сервисов из inject. */
export function definePlugin<K extends keyof QapiServices = never>(definition: {
  id: string;
  title(): string;
  inject: K[];
  manifest?: Omit<PluginManifest, 'id' | 'main'>;
  apply(ctx: QapiContext<K>): unknown;
}): QapiPlugin {
  return {
    id: definition.id,
    title: definition.title,
    inject: definition.inject,
    manifest: definition.manifest && { ...definition.manifest, id: definition.id, main: 'index.js' },
    apply: ctx => definition.apply(ctx as QapiContext<K>),
  };
}
