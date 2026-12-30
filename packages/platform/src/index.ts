export { useWorkspace } from './workspace';
export { useAuth } from './auth';
export { getHost, hostStorage, setHost } from './host';
export { moveEndpointTab, type EndpointTabAction } from './endpoint-tabs';
export { useLocale } from './composables/useLocale';
export { useTheme } from './composables/useTheme';
export type { AuthPrompt } from './composables/useSpec';
export { inspectPackage, compatible, runtimeId, type StoredPlugin } from './plugin-package';
export { usePlugins } from './composables/usePlugins';
export { builtins } from './composables/useBuiltin';
export { activeDockId, activePanel, activeTab, openTab, overlays, visibleDocks, visiblePanels, visibleTabs } from './composables/pluginTabs';
export { blocks, invoke, modal, notice, panelOpen, toolbar } from './composables/pluginUi';
export {
  pluginSettingsSections, pluginThemeOverrides, removePluginThemeOverride,
  resetPluginSettings, setPluginSetting,
} from './composables/pluginPreferences';
