import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { resolveJsonPointer, type EndpointEntry } from '@vladkutnyakov/qapi-core';
import { ScopedService } from '@vladkutnyakov/qapi-plugin-runtime';
import { SDK_VERSION, type QapiPlugin, type QapiServices } from '@vladkutnyakov/qapi-plugin-sdk';
import { authStandardPlugin } from '@qapi/auth-standard';
import { aiPlugin } from '@qapi/ai';
import { overviewPlugin } from '@qapi/overview';
import { requestPlugin } from '@qapi/request';
import { schemasPlugin } from '@qapi/schemas';
import { getHost, hostStorage } from './host';
import {
  closeEndpointTab, closeEndpointTabs, openEndpointTab, orderEndpointTabs, parseOpenTabs,
  pruneEndpointTabs, serializeOpenTabs, type EndpointTabAction,
} from './endpoint-tabs';
import { useBuiltin } from './composables/useBuiltin';
import { usePlugins } from './composables/usePlugins';
import { useUrlState } from './composables/useUrlState';
import { useLocale } from './composables/useLocale';
import { specErrorMessage, useSpec } from './composables/useSpec';
import { activeDockId, activePanelId, panels } from './composables/pluginTabs';
import { invoke, notificationsService, typeActions, uiService } from './composables/pluginUi';
import { requestService } from './composables/pluginRequest';
import { authService } from './auth';
import { secretsService } from './secrets';
import { settingsService, themeService } from './composables/pluginPreferences';

// Сохраняем ключ прежней панели при переходе к регистрируемым представлениям.
const PANEL_KEY = 'openapi-parser:schema-panel-open';
const DOCK_KEY = 'openapi-parser:docked-panel-open';

export function useWorkspace(extraPlugins: readonly QapiPlugin[] = []) {
  const { locale } = useLocale();

  const {
    source,
    spec,
    sessionSource,
    endpoints,
    loading,
    error,
    authPrompt,
    recent,
    load,
    loadRecent,
    forgetRecent,
    renameRecent,
    saveCookieAndRetry,
  } = useSpec();

  // выбранный эндпоинт и фильтры списка живут в URL — переживают F5 и шарятся ссылкой
  const { endpointId: selectedId, search, method } = useUrlState();

  const endpointsById = computed(() => new Map(endpoints.value.map((e) => [e.id, e])));

  const TABS_KEY = 'openapi-parser:endpoint-tabs';
  const PINNED_KEY = 'openapi-parser:endpoint-pinned-tabs';
  const tabs = ref<string[]>(parseOpenTabs(hostStorage.get(TABS_KEY)));
  /** Закреплённые вкладки: в полосе всегда идут слева. */
  const pinned = ref<string[]>(parseOpenTabs(hostStorage.get(PINNED_KEY)));

  function saveTabs() {
    hostStorage.set(TABS_KEY, serializeOpenTabs(tabs.value));
  }

  function savePinned() {
    hostStorage.set(PINNED_KEY, serializeOpenTabs(pinned.value));
  }

  function prunePinned(remaining: string[]) {
    const next = pinned.value.filter((id) => remaining.includes(id));
    if (next.length === pinned.value.length) return;
    pinned.value = next;
    savePinned();
  }

  /** Порядок полосы: закреплённые слева, остальные после; чужие спеки отфильтрованы. */
  const orderedTabIds = computed(() =>
    orderEndpointTabs(
      tabs.value.filter((id) => endpointsById.value.has(id)),
      pinned.value,
    ),
  );

  function reorderTabs(ids: string[]) {
    tabs.value = orderEndpointTabs(ids, pinned.value);
    saveTabs();
  }

  function selectEndpoint(id: string) {
    if (!id) return;
    if (!tabs.value.includes(id)) {
      tabs.value = openEndpointTab(tabs.value, id);
      saveTabs();
    }
    selectedId.value = id;
  }

  function closeTab(id: string) {
    const next = closeEndpointTab(orderedTabIds.value, id, selectedId.value);
    tabs.value = next.ids;
    saveTabs();
    prunePinned(next.ids);
    if (selectedId.value !== next.activeId) selectedId.value = next.activeId;
  }

  function pinTab(id: string) {
    if (pinned.value.includes(id)) return;
    pinned.value = [...pinned.value, id];
    savePinned();
  }

  function unpinTab(id: string) {
    pinned.value = pinned.value.filter((item) => item !== id);
    savePinned();
  }

  function onTabAction(action: EndpointTabAction, id: string) {
    if (action === 'pin') return pinTab(id);
    if (action === 'unpin') return unpinTab(id);
    if (action === 'close') return closeTab(id);
    const scope = action === 'closeOthers' ? 'others' : action === 'closeRight' ? 'right' : 'all';
    const remaining = closeEndpointTabs(orderedTabIds.value, id, scope);
    tabs.value = remaining;
    saveTabs();
    prunePinned(remaining);
    if (!remaining.length) selectedId.value = '';
    else if (!remaining.includes(selectedId.value)) selectedId.value = id;
  }

  const tabEntries = computed(() =>
    orderedTabIds.value
      .map((id) => endpointsById.value.get(id))
      .filter((e): e is EndpointEntry => Boolean(e)),
  );

  const selected = computed<EndpointEntry | null>(() => endpointsById.value.get(selectedId.value) ?? null);

  const favorites = ref(new Set<string>());
  let favoritesKey = '';
  const visits = ref<string[]>([]);
  const recentEndpoints = computed(() => visits.value.flatMap(id => endpointsById.value.get(id) ?? []));

  watch([spec, selected], ([current, entry], [previous]) => {
    if (current !== previous) {
      // Берём источник успешной загрузки, а не редактируемое поле source.
      const suffix = current ? recent.value[0].source : '';
      const key = suffix ? `openapi-parser:endpoint-favorites:${suffix}` : '';
      if (key !== favoritesKey) visits.value = [];
      favoritesKey = key;
      const stored = key
        ? hostStorage.get(key) ?? hostStorage.get(`qapi:endpoint-favorites:${suffix}`)
        : null;
      favorites.value = new Set(stored ? parseOpenTabs(stored) : []);
    }
    if (!entry || visits.value[0] === entry.id) return;
    visits.value = [entry.id, ...visits.value.filter(id => id !== entry.id)].slice(0, 30);
  });

  function toggleFavorite(id: string) {
    if (!favorites.value.delete(id)) favorites.value.add(id);
    hostStorage.set(favoritesKey, serializeOpenTabs([...favorites.value]));
  }

  const tagOrder = computed(() =>
    (spec.value?.tags ?? []).map((tag) => tag.name).filter((name): name is string => Boolean(name)),
  );

  const { emit: emitPluginEvent, managerOpen, runtime, startPlugins } = usePlugins();

  function setPanel(id: string) {
    activePanelId.value = id;
    hostStorage.set(PANEL_KEY, id || '0');
  }

  function closePanel() { setPanel(''); }

  function setDock(id: string) {
    activeDockId.value = id || '0';
    hostStorage.set(DOCK_KEY, activeDockId.value);
  }
  function closeDock() { setDock(''); }

  watch(spec, (current) => {
    if (current) emitPluginEvent('spec/loaded', { spec: current, source: source.value });
    else emitPluginEvent('spec/cleared', { source: source.value });
  });

  watch(selected, (endpoint) => emitPluginEvent('endpoint/selected', { endpoint }));

  const host = getHost();
  const services = {
    app: {
      sdkVersion: SDK_VERSION,
      streamPost: host.streamPost,
      codex: host.codex,
      mcp: host.mcp,
      get locale() { return locale.value; },
      get managerOpen() { return managerOpen.value; },
      get typeActions() { return typeActions.value; },
      storage: hostStorage,
      invoke,
    },
    spec: {
      get current() { return spec.value; },
      get source() { return source.value; },
      get recent() { return recent.value; },
      load: (path: string, signal?: AbortSignal) => host.loadSpec(path, signal),
      errorMessage: specErrorMessage,
      get schemas() { return spec.value?.components?.schemas ?? {}; },
      resolve: (pointer: string) => resolveJsonPointer(spec.value, pointer),
      reload: load,
    },
    endpoint: {
      get current() { return selected.value; },
      get list() { return endpoints.value; },
      select(id: string) {
        if (!endpointsById.value.has(id)) return false;
        selectEndpoint(id);
        return true;
      },
    },
    clipboard: { writeText: (text: string) => host.copyText(text) },
    files: {
      open: () => host.pickTextFile(),
      save: (name: string, text: string) => host.saveTextFile(name, text),
      pick: () => host.pickFile?.() ?? Promise.resolve(null),
      saveFile: (name: string, data: string, mime: string) => host.saveFile?.(name, data, mime) ?? Promise.resolve(),
    },
    ui: new ScopedService(uiService),
    notifications: new ScopedService(notificationsService),
    settings: new ScopedService(settingsService),
    theme: new ScopedService(themeService),
    auth: new ScopedService(authService),
    ...(host.secrets ? { secrets: new ScopedService(secretsService) } : {}),
    ...(host.sendRequest ? { request: new ScopedService(requestService) } : {}),
  } satisfies { [K in keyof QapiServices]?: QapiServices[K] | ScopedService<QapiServices[K]> };

  for (const [name, service] of Object.entries(services)) {
    runtime.load(`builtin:${name}`, {
      inject: [],
      apply: ctx => ctx.provide(name, service),
    });
  }

  const bundled = host.sendRequest
    ? [overviewPlugin, authStandardPlugin, requestPlugin, schemasPlugin, aiPlugin]
    : [overviewPlugin, authStandardPlugin, schemasPlugin, aiPlugin];
  for (const plugin of [...bundled, ...extraPlugins]) {
    useBuiltin(plugin);
  }

  // Сначала регистрируем сервисы и встроенные действия, затем пользовательский код.
  const savedPanel = hostStorage.get(PANEL_KEY);
  activeDockId.value = hostStorage.get(DOCK_KEY) ?? '';
  // До загрузки спеки панель по умолчанию ещё невидима.
  activePanelId.value = savedPanel === '0' ? '' : savedPanel && savedPanel !== '1'
    ? savedPanel : panels.items.value.find(panel => panel.defaultOpen)?.id ?? '';
  const stopPlugins = startPlugins();
  onBeforeUnmount(() => {
    stopPlugins();
    for (const name of Object.keys(services)) runtime.unload(`builtin:${name}`);
  });

  // после перезагрузки спеки выбранный эндпоинт мог исчезнуть, а вкладки — устареть.
  // Чистим только когда список непустой, иначе затёрли бы восстановленные id до загрузки спеки
  watch(endpoints, (list) => {
    if (!list.length) return;
    const known = list.map((e) => e.id);
    const pruned = pruneEndpointTabs(tabs.value, known);
    if (pruned.length !== tabs.value.length) {
      tabs.value = pruned;
      saveTabs();
    }
    prunePinned(tabs.value);
    if (selectedId.value && !known.includes(selectedId.value)) selectedId.value = '';
    if (selectedId.value) {
      if (!tabs.value.includes(selectedId.value)) {
        tabs.value = openEndpointTab(tabs.value, selectedId.value);
        saveTabs();
      }
    } else if (tabs.value.length) {
      selectedId.value = orderedTabIds.value[0] ?? '';
    }
  });

  // переход по hash/истории на эндпоинт, которого ещё нет во вкладках, открывает её
  watch(selectedId, (id) => {
    if (!id || tabs.value.includes(id) || !endpointsById.value.has(id)) return;
    tabs.value = openEndpointTab(tabs.value, id);
    saveTabs();
  });

  onMounted(() => {
    if (source.value) load();
  });

  return {
    source, spec, sessionSource, endpoints, loading, error, authPrompt, recent,
    load, loadRecent, forgetRecent, renameRecent, saveCookieAndRetry,
    search, method, selectedId, selected, tagOrder, tabEntries, pinned,
    favorites, toggleFavorite, recentEndpoints,
    selectEndpoint, closeTab, reorderTabs, onTabAction, managerOpen, setPanel, closePanel, setDock, closeDock,
  };
}
