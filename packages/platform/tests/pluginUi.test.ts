import { describe, expect, it } from 'vitest';
import { PluginRuntime, ScopedService } from '@vladkutnyakov/qapi-plugin-runtime';
import type { PluginUi, SettingsService } from '@vladkutnyakov/qapi-plugin-sdk';
import { activeDockId, activePanel, activeTab, visibleDocks, visibleTabs } from '../src/composables/pluginTabs';
import { toolbar, uiService } from '../src/composables/pluginUi';
import { settingsService, pluginSettingsSections } from '../src/composables/pluginPreferences';

describe('вкладки и настройки плагинов', () => {
  it('при ошибке регистрации откатывает частичный UI, при выгрузке возвращает встроенную вкладку', () => {
    const runtime = new PluginRuntime();
    runtime.provide('ui', new ScopedService(uiService));
    try {
      runtime.load('custom', { inject: ['ui'], apply(ctx) {
        const ui = ctx.get<PluginUi>('ui')!;
        ui.registerTab({ id: 'json', title: 'JSON', render: ({ endpoint }) => endpoint.path });
        ui.registerPanel({ id: 'info', title: 'Info', render: ({ blocks }) => String(blocks.length) });
        ui.registerPanel({ id: 'assistant', title: 'AI', dock: true, defaultOpen: true, render: () => '' });
        ui.openPanel('info');
        ui.openPanel('assistant');
        ui.openTab('json');
      } });
      runtime.load('builtin:test', { inject: ['ui'], apply(ctx) {
        const ui = ctx.get<PluginUi>('ui')!;
        ui.registerTab({ id: 'builtin:types', order: -1, title: 'Types', component: {
          setup: () => () => ui.vue.h('div', 'Types'),
        } });
      } });
      runtime.load('conflict', { inject: ['ui'], apply(ctx) {
        const ui = ctx.get<PluginUi>('ui')!;
        ui.registerButton({ id: 'open', title: 'Open', icon: 'J', run: () => ui.openTab('json') });
        ui.registerTab({ id: 'json', title: 'Other', render: () => 'duplicate' });
      } });
      expect(runtime.getStatus('conflict')?.state).toBe('failed');
      expect(toolbar.value).toEqual([]);
      expect(visibleTabs.value.map(tab => tab.id)).toEqual(['builtin:types', 'json']);
      expect(activeTab.value?.id).toBe('json');
      expect(activePanel.value?.id).toBe('info');
      expect(visibleDocks.value.map(dock => dock.id)).toEqual(['assistant']);
      expect(activeDockId.value).toBe('assistant');
      runtime.unload('custom');
      expect(activeTab.value?.id).toBe('builtin:types');
      expect(activePanel.value).toBeUndefined();
      expect(activeDockId.value).toBe('');
    } finally { runtime.dispose(); }
  });

  it('одинаковые поля разных плагинов изолированы и переживают перезапуск', () => {
    const runtime = new PluginRuntime();
    runtime.provide('settings', new ScopedService(settingsService));
    const start = (id: string) => runtime.load(id, { inject: ['settings'], apply(ctx) {
      const section = ctx.get<SettingsService>('settings')!.register({
        title: 'Config', fields: [{ key: 'prefix', label: 'Prefix', default: 'API' }],
      });
      if (id === 'first' && section.get('prefix') === 'API') section.set('prefix', 'User');
    } });
    try {
      start('first');
      start('other');
      runtime.unload('first');
      expect(pluginSettingsSections.value.map(section => section.values.prefix)).toEqual(['API']);
      runtime.load('first', { inject: ['settings'], apply(ctx) {
        ctx.get<SettingsService>('settings')!.register({ title: 'Config', fields: [{ key: 'prefix', label: 'Prefix' }] });
      } });
      expect(pluginSettingsSections.value.map(section => section.values.prefix)).toEqual(['API', 'User']);
    } finally { runtime.dispose(); }
  });
});
