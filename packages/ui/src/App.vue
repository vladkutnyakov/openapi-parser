<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { requestEnvironment } from '@vladkutnyakov/qapi-plugin-sdk/vue';
import UiIcon from './components/UiIcon.vue';
import SpecSourceBar from './components/SpecSourceBar.vue';
import EndpointList from './components/EndpointList.vue';
import EndpointTabs from './components/EndpointTabs.vue';
import OperationView from './components/OperationView.vue';
import PluginManager from './components/PluginManager.vue';
import AuthManager from './components/AuthManager.vue';
import PluginSurfaces from './components/PluginSurfaces.vue';
import PluginFeedback from './components/PluginFeedback.vue';
import {
  activeDockId, activePanel, blocks, hostStorage, invoke, overlays, panelOpen, toolbar, useAuth, usePlugins, useWorkspace,
  visibleDocks, visiblePanels,
} from '@qapi/platform';
import type { QapiPlugin } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

const props = defineProps<{ plugins?: readonly QapiPlugin[] }>();
const {
  source, spec, sessionSource, endpoints, loading, error, authPrompt, recent,
  load, loadRecent, forgetRecent, renameRecent, saveCookieAndRetry,
  search, method, selectedId, selected, tagOrder, tabEntries, pinned,
  favorites, toggleFavorite, recentEndpoints,
  selectEndpoint, closeTab, reorderTabs, onTabAction, managerOpen, setPanel, setDock, closeDock,
} = useWorkspace(props.plugins);

const { editor: authEditor, open: openAuth } = useAuth();
const specBar = ref<InstanceType<typeof SpecSourceBar>>();
const { commands, runCommand } = usePlugins();

function openSource() {
  specBar.value?.focusSource();
}

const servers = computed(() => (spec.value?.servers ?? []).flatMap(s =>
  typeof s.url === 'string' && s.url ? [{ url: s.url, description: s.description }] : [],
));
let serverKey = '';
const selectedServer = ref('');
watch(spec, current => {
  // Источник привязываем к загрузке, а не к черновику в строке ввода.
  const key = sessionSource.value || recent.value[0]?.source;
  serverKey = current && key ? `openapi-parser:request-server:${key}` : '';
  const saved = serverKey ? hostStorage.get(serverKey) : null;
  selectedServer.value = servers.value.find(s => s.url === saved)?.url ?? servers.value[0]?.url ?? '';
}, { immediate: true });

function selectServer(url: string) {
  selectedServer.value = url;
  if (serverKey) hostStorage.set(serverKey, url);
}
provide(requestEnvironment, { servers, selectedServer: computed(() => selectedServer.value), selectServer });

function specOrigin(source: string): string {
  const base = /^https?:\/\//i.test(source) ? source : undefined;
  const server = selectedServer.value;
  try {
    if (server) return new URL(server, base).origin;
    return base ? new URL(base).origin : '';
  } catch {
    return '';
  }
}

function openAuthManager() {
  const key = sessionSource.value || source.value;
  openAuth(key, specOrigin(key));
}

// ------------------------------------------------------------ ресайз сайдбара

const SIDEBAR_KEY = 'openapi-parser:sidebar-width';
const SIDEBAR_COLLAPSED_KEY = 'openapi-parser:sidebar-collapsed';
const MIN_SIDEBAR = 220;
const MAX_SIDEBAR = 800;
const DOCK_WIDTH_KEY = 'openapi-parser:dock-width';
const MIN_DOCK = 240;
const MAX_DOCK = 700;
const DEFAULT_DOCK = 360;
// Ручку, утянутую левее, схлопываем, как сайдбар VSCode: между полосой и
// минимальной шириной промежуточных состояний нет.
const COLLAPSE_AT = MIN_SIDEBAR / 2;

const sidebarWidth = ref(readSidebarWidth());
const dockWidth = ref(readDockWidth());
// Ширина при сворачивании не трогается — разворот возвращает список к прежней.
const sidebarCollapsed = ref(hostStorage.get(SIDEBAR_COLLAPSED_KEY) === '1');
// В узком окне панели открываются по одной, не меняя сохранённую раскладку.
const media = window.matchMedia('(max-width: 900px)');
const compact = ref(media.matches);
const drawer = ref<'list' | 'panel' | null>(null);
const drawerPanel = ref('');
const listVisible = computed(() => compact.value ? drawer.value === 'list' : !sidebarCollapsed.value);
const shownPanel = computed(() => compact.value
  ? drawer.value === 'panel' && visiblePanels.value.find(panel => panel.id === drawerPanel.value)
  : activePanel.value);
const shownDock = computed(() => {
  if (activeDockId.value === '0') return undefined;
  return visibleDocks.value.find(dock => dock.id === activeDockId.value)
    ?? visibleDocks.value.find(dock => dock.defaultOpen);
});
const drawerOpen = computed(() => compact.value && !!(shownPanel.value || listVisible.value));
const columnWidth = computed(() => sidebarCollapsed.value || compact.value ? '0px' : `min(${sidebarWidth.value}px, 100% - 480px)`);
// Островок — отдельная карточка рядом с рабочей областью: не шире половины места
// справа от списка (с учётом зазоров 10px), в компактном режиме — карточка поверх неё.
const dockColumnWidth = computed(() => {
  if (compact.value) return `min(${dockWidth.value}px, calc(100% - 22px))`;
  const gaps = columnWidth.value === '0px' ? 10 : 20;
  return `min(${dockWidth.value}px, calc((100% - ${columnWidth.value} - ${gaps}px) / 2))`;
});

// В компактном режиме панель перекрывает рабочую область; выбор эндпоинта из неё
// должен сразу показать результат, а не оставлять открытым drawer.
watch(selectedId, () => {
  if (compact.value && drawer.value === 'panel') drawer.value = null;
});
// Плагин может открыть панель поверх рабочей области в компактном режиме.
watch(panelOpen, () => {
  if (!compact.value || !activePanel.value) return;
  drawer.value = 'panel';
  drawerPanel.value = activePanel.value.id;
});
function updateLayout() {
  compact.value = media.matches;
  drawer.value = null;
}

function togglePanel(id: string) {
  if (!compact.value) {
    setPanel(activePanel.value?.id === id ? '' : id);
    return;
  }
  drawer.value = shownPanel.value && shownPanel.value.id === id ? null : 'panel';
  drawerPanel.value = id;
}

function closePanel() {
  if (compact.value) drawer.value = null;
  else setPanel('');
}
function toggleDock(id: string) {
  setDock(shownDock.value?.id === id ? '' : id);
}

function navigate(id: string) {
  if (palette.value?.open) palette.value.close();
  selectEndpoint(id);
  drawer.value = null;
}

function readSidebarWidth(): number {
  const saved = Number(hostStorage.get(SIDEBAR_KEY));
  return saved >= MIN_SIDEBAR && saved <= MAX_SIDEBAR ? saved : 280;
}

function readDockWidth(): number {
  const saved = Number(hostStorage.get(DOCK_WIDTH_KEY));
  return saved >= MIN_DOCK && saved <= MAX_DOCK ? saved : DEFAULT_DOCK;
}

function startDockResize(e: PointerEvent) {
  const handle = e.currentTarget as HTMLElement;
  const content = handle.parentElement!.parentElement!;
  const right = handle.parentElement!.getBoundingClientRect().right;
  try { handle.setPointerCapture(e.pointerId); } catch { /* synthetic input may not support capture */ }
  const onMove = (ev: PointerEvent) => {
    const sidebar = content.querySelector<HTMLElement>(':scope > .endpoint-list')?.getBoundingClientRect().width ?? 0;
    const gaps = sidebar > 0 ? 20 : 10;
    const cap = Math.min(MAX_DOCK, Math.max(MIN_DOCK, Math.floor((content.clientWidth - sidebar - gaps) / 2)));
    dockWidth.value = Math.min(cap, Math.max(MIN_DOCK, right - ev.clientX));
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    hostStorage.set(DOCK_WIDTH_KEY, String(dockWidth.value));
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

function setSidebarCollapsed(on: boolean) {
  if (compact.value) {
    drawer.value = on ? null : 'list';
    return;
  }
  sidebarCollapsed.value = on;
  hostStorage.set(SIDEBAR_COLLAPSED_KEY, on ? '1' : '0');
}

const activities = [
  { mode: 'all', title: 'workspace.endpoints' },
  { mode: 'favorites', title: 'endpoints.favorites' },
  { mode: 'recent', title: 'endpoints.recent' },
] as const;
type ListMode = typeof activities[number]['mode'];
const listMode = ref<ListMode>('all');

function toggleActivity(mode: ListMode) {
  if (!listVisible.value || listMode.value === mode) setSidebarCollapsed(listVisible.value);
  listMode.value = mode;
}
const palette = ref<HTMLDialogElement>();
const paletteInput = ref<HTMLInputElement>();
const query = ref('');
const activeIndex = ref(0);
const actions = computed(() => [
  { title: t('workspace.open'), run: openSource },
  { title: t('plugins.settings'), run: () => specBar.value?.openSettings() },
  { title: t('plugins.open'), run: () => { managerOpen.value = true; } },
  { title: t('authManager.title'), run: openAuthManager },
  ...activities.map(a => ({ title: t(a.title), run: () => toggleActivity(a.mode) })),
  ...visiblePanels.value.map(p => ({ title: p.title, run: () => togglePanel(p.id) })),
  ...toolbar.value.map(b => ({ title: b.title, run: b.run })),
  ...commands.value.map(c => ({ title: c.title, run: () => runCommand(c.id) })),
]);
const matches = computed(() => {
  const text = query.value.trim().toLowerCase();
  const onlyActions = text.startsWith('>');
  const needle = onlyActions ? text.slice(1).trim() : text;
  const results = [];
  for (const entry of onlyActions ? [] : endpoints.value) {
    if (needle && !`${entry.method} ${entry.path} ${entry.operationId ?? ''} ${entry.summary ?? ''}`.toLowerCase().includes(needle)) continue;
    results.push(entry);
    if (results.length === 50) break;
  }
  const matchingActions = actions.value.filter(a => a.title.toLowerCase().includes(needle));
  return [...results, ...matchingActions];
});
const activeId = computed(() => matches.value[activeIndex.value] ? `palette-option-${activeIndex.value}` : undefined);

watch(query, () => {
  activeIndex.value = matches.value.length ? 0 : -1;
});
watch(matches, list => {
  activeIndex.value = !list.length ? -1 : activeIndex.value < list.length ? activeIndex.value : 0;
});

function movePalette(delta: number) {
  if (!matches.value.length) return;
  const count = matches.value.length;
  activeIndex.value = (activeIndex.value + delta + count) % count;
  nextTick(() => palette.value?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }));
}

function chooseActive(index = activeIndex.value) {
  const item = matches.value[index];
  if (!item) return;
  if ('id' in item) return navigate(item.id);
  palette.value?.close();
  void invoke(item.run);
}

function openSearch() {
  query.value = '';
  activeIndex.value = matches.value.length ? 0 : -1;
  palette.value?.showModal();
  nextTick(() => paletteInput.value?.focus());
}

function onShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  if (managerOpen.value || authEditor.value || document.querySelector('dialog[open], [aria-modal="true"]')) return;
  if (event.key === 'Escape' && drawer.value) {
    drawer.value = null;
    return;
  }
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
  if (event.code === 'KeyK') openSearch();
  else if (event.code === 'KeyB') setSidebarCollapsed(listVisible.value);
  else return;
  event.preventDefault();
}

onMounted(() => {
  media.addEventListener('change', updateLayout);
  document.addEventListener('keydown', onShortcut);
});
onBeforeUnmount(() => {
  media.removeEventListener('change', updateLayout);
  document.removeEventListener('keydown', onShortcut);
});

function startResize(e: PointerEvent) {
  const handle = e.currentTarget as HTMLElement;
  // Ширина — от левого края области, а не приращением к стартовой: из свёрнутого
  // состояния стартовой ширины списка нет, есть только полоса.
  const left = handle.parentElement!.getBoundingClientRect().left;
  // Ручка занимает весь зазор: при развёрнутом списке она правее его края,
  // поэтому тянем от точки захвата, а не от курсора — иначе ширина прыгнет на 5px.
  const grab = sidebarCollapsed.value ? 0 : e.clientX - handle.getBoundingClientRect().left;
  const restoreWidth = sidebarWidth.value;
  handle.setPointerCapture(e.pointerId);

  const onMove = (ev: PointerEvent) => {
    const raw = ev.clientX - left - grab;
    if (raw < COLLAPSE_AT) {
      sidebarCollapsed.value = true;
      // по пути к сворачиванию ширина дошла до минимума — разворот вернёт исходную
      sidebarWidth.value = restoreWidth;
    } else {
      sidebarCollapsed.value = false;
      sidebarWidth.value = Math.min(MAX_SIDEBAR, Math.max(MIN_SIDEBAR, raw));
    }
  };
  const onUp = () => {
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    hostStorage.set(SIDEBAR_KEY, String(sidebarWidth.value));
    setSidebarCollapsed(sidebarCollapsed.value);
  };
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
}
</script>

<template>
  <div class="app">
    <SpecSourceBar
      ref="specBar"
      v-model="source"
      :loading="loading"
      :error="error"
      :spec="spec"
      :auth-prompt="authPrompt"
      :recent="recent"
      @load="load"
      @pick-recent="loadRecent"
      @forget-recent="forgetRecent"
      @rename-recent="renameRecent"
      @submit-cookie="saveCookieAndRetry"
      :actions="toolbar"
      @run="invoke"
      @open-plugins="managerOpen = true"
      @open-auth="openAuthManager"
      @search="openSearch"
    />
    <dialog ref="palette" class="palette" :aria-label="t('workspace.search')" @click.self="palette?.close()">
      <form method="dialog" @submit.prevent="chooseActive()">
        <div class="palette-head">
          <input
            ref="paletteInput"
            v-model="query"
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-controls="palette-results"
            :aria-expanded="matches.length > 0"
            :aria-activedescendant="activeId"
            :placeholder="t('workspace.query')"
            :aria-label="t('workspace.search')"
            @keydown.down.prevent="movePalette(1)"
            @keydown.up.prevent="movePalette(-1)"
            @keydown.enter.prevent="chooseActive()"
          />
        </div>
        <div id="palette-results" class="palette-results" role="listbox" :aria-label="t('workspace.search')">
          <button
            v-for="(item, index) in matches"
            :id="`palette-option-${index}`"
            :key="'id' in item ? item.id : `action:${index}`"
            type="button"
            role="option"
            :aria-selected="index === activeIndex"
            @pointerenter="activeIndex = index"
            @click="chooseActive(index)"
          >
            <template v-if="'id' in item">
              <span class="method-badge" :data-method="item.method">{{ item.method }}</span>
              {{ item.path }}
            </template>
            <template v-else><span class="command-mark" aria-hidden="true">&gt;</span> {{ item.title }}</template>
          </button>
        </div>
        <p v-if="!matches.length" class="palette-empty" role="status">{{ t('endpoints.notFound') }}</p>
      </form>
    </dialog>
    <div class="shell" :class="{ compact }">
      <nav class="rail">
        <button
          class="rail-btn"
          v-for="activity in activities"
          :key="activity.mode"
          :aria-pressed="listVisible && listMode === activity.mode"
          :title="t(activity.title)"
          :aria-label="t(activity.title)"
          @click="toggleActivity(activity.mode)"
        >
          <UiIcon :name="activity.mode" class="rail-icon" />
        </button>
        <button
          class="rail-btn"
          :title="t('workspace.search')"
          :aria-label="t('workspace.search')"
          @click="openSearch"
        >
          <UiIcon name="search" class="rail-icon" />
        </button>
        <button
          v-for="panel in visiblePanels"
          :key="panel.id"
          class="rail-btn"
          :aria-pressed="shownPanel === panel"
          :title="panel.title"
          :aria-label="panel.title"
          @click="togglePanel(panel.id)"
        >
          <UiIcon v-if="visiblePanels.length === 1" name="layers" class="rail-icon" />
          <template v-else>{{ panel.title.slice(0, 2) }}</template>
        </button>
        <button
          v-for="dock in visibleDocks"
          :key="`dock:${dock.id}`"
          class="rail-btn"
          :aria-pressed="shownDock === dock"
          :title="dock.title"
          :aria-label="dock.title"
          @click="toggleDock(dock.id)"
        >
          {{ dock.title.slice(0, 2) }}
        </button>
        <button
          class="rail-btn rail-plugins"
          :title="t('plugins.open')"
          :aria-label="t('plugins.open')"
          @click="managerOpen = true"
        >
          <UiIcon name="plugins" class="rail-icon" />
        </button>
      </nav>
      <div class="content">
      <div v-if="drawerOpen" class="scrim" @click="drawer = null" />
      <EndpointList
        v-if="listVisible"
        :style="compact ? undefined : { width: columnWidth }"
        v-model:search="search"
        v-model:mode="listMode"
        :favorites="favorites"
        :recent="recentEndpoints"
        @favorite="toggleFavorite"
        v-model:method="method"
        :endpoints="endpoints"
        :selected-id="selectedId"
        :loading="loading"
        :tag-order="tagOrder"
        @select="(e) => navigate(e.id)"
      />
      <div
        v-if="!compact"
        class="resizer"
        :style="{ left: sidebarCollapsed ? '-10px' : columnWidth }"
        :title="t('output.resize')"
        @pointerdown.prevent="startResize"
      />
      <div class="main">
        <div class="main-head" :inert="drawerOpen">
          <EndpointTabs
            :tabs="tabEntries"
            :active-id="selectedId"
            :pinned-ids="pinned"
            @select="selectEndpoint"
            @close="closeTab"
            @reorder="reorderTabs"
            @action="onTabAction"
          />
          <button class="rail-btn new-tab" :title="t('workspace.search')" :aria-label="t('workspace.search')" @click="openSearch">
            <UiIcon name="add" />
          </button>
        </div>
        <div class="workspace">
          <OperationView
            :favorite="favorites.has(selectedId)"
            @favorite="toggleFavorite"
            :inert="drawerOpen"
            :spec="spec"
            :entry="selected"
            :blocks="blocks"
            :session-source="sessionSource"
            :loading="loading"
            :recent="recent"
            @open-source="openSource"
            @pick-recent="loadRecent"
          />
          <div
            v-if="shownPanel"
            :key="shownPanel.key"
            :class="shownPanel.frameless ? 'panel-contents' : 'plugin-panel'"
          >
            <header v-if="!shownPanel.frameless">
              <strong>{{ shownPanel.title }}</strong>
              <button type="button" :aria-label="t('docs.closePanel')" @click="closePanel"><UiIcon name="close" /></button>
            </header>
            <PluginSurfaces
              :view="shownPanel"
              :spec="spec"
              :endpoint="selected"
              :blocks="blocks"
              :active="true"
              :close="closePanel"
            />
          </div>
        </div>
      </div>
      <div
        v-if="shownDock"
        :key="shownDock.key"
        class="dock-panel"
        :style="{ width: dockColumnWidth }"
      >
        <div v-if="!compact" class="dock-resizer" :title="t('output.resize')" @pointerdown.prevent="startDockResize" />
        <div class="dock-card">
          <header v-if="!shownDock.frameless">
            <strong>{{ shownDock.title }}</strong>
            <button type="button" :aria-label="t('docs.closePanel')" @click="closeDock"><UiIcon name="close" /></button>
          </header>
          <PluginSurfaces
            :view="shownDock"
            :spec="spec"
            :endpoint="selected"
            :blocks="blocks"
            :active="true"
            :close="closeDock"
          />
        </div>
      </div>
    </div>
    </div>
    <footer v-if="!error && !authPrompt && (loading || spec)" class="status" role="status">
      <template v-if="loading">{{ t('load.status', { source }) }}</template>
      <template v-else-if="spec">
        {{ spec.info?.title ?? t('spec.untitled') }}<template v-if="spec.info?.version"> v{{ spec.info.version }}</template>
        · OpenAPI {{ spec.openapi }} · {{ t('workspace.endpoints') }}: {{ endpoints.length }}
      </template>
    </footer>
    <PluginSurfaces
      v-for="overlay in overlays.visible.value"
      :key="overlay.key"
      :view="overlay"
      :spec="spec"
      :endpoint="selected"
      :blocks="blocks"
      :active="true"
    />
    <PluginManager v-if="managerOpen" @close="managerOpen = false" />
    <AuthManager v-if="authEditor" />
    <PluginFeedback />
  </div>
</template>

<style>
:root {
  --font-ui: -apple-system, 'Segoe UI', Roboto, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --bg: #20242d;
  --panel: #181b22;
  --border: #343944;
  --text: #e4e9f2;
  --muted: #9ba6b9;
  --accent: #91bbff;
  --danger: #ff8c95;
  --success: #73d5ad;
  --warning: #edbc75;
  --diff-add-bg: rgba(63, 185, 80, 0.17);
  --diff-del-bg: rgba(248, 81, 73, 0.17);
  --hover: #2b3140;
  --selected: #2c405e;
  /* тень общая для островков: тулбар, rail, список, рабочая область, док */
  --island-shadow: 0 4px 16px color-mix(in srgb, #000 18%, transparent);
  /*
   * Высота элементов управления в шапках. Размер, а не цвет, поэтому живёт только
   * здесь и в темах не переопределяется. Нужен, чтобы шапка сайдбара (поиск,
   * фильтр) и шапка вывода (кнопка «Копировать всё») совпадали по высоте: у них
   * разный шрифт, и на одних отступах горизонтальные границы расходились бы.
   */
  --control-height: 30px;
  /* поиск по типам: фон полупрозрачный, чтобы цвета токенов hljs просвечивали сквозь него */
  --find-match-bg: rgba(255, 214, 0, 0.28);
  --find-match-active-bg: rgba(255, 145, 0, 0.55);
  /* токены подсветки кода (в духе github-dark) */
  --hl-keyword: #ff7b72;
  --hl-string: #a5d6ff;
  --hl-number: #79c0ff;
  --hl-comment: #8b949e;
  --hl-title: #d2a8ff;
  --hl-attr: #79c0ff;
  --hl-builtin: #ffa657;
}
:root[data-theme='light'] {
  --bg: #ffffff;
  --panel: #edf0f5;
  --border: #dce1ea;
  --text: #202938;
  --muted: #59677c;
  --accent: #245ec0;
  --danger: #be3145;
  --success: #087856;
  --warning: #975400;
  --diff-add-bg: #e6ffec;
  --diff-del-bg: #ffebe9;
  --hover: #e9edf5;
  --selected: #dceaff;
  --island-shadow: 0 4px 16px color-mix(in srgb, #27456e 9%, transparent);
  /* здесь наоборот непрозрачные: полупрозрачный жёлтый на белом фоне выцветает */
  --find-match-bg: #fff2a8;
  --find-match-active-bg: #ffab40;
  /* токены подсветки (в духе github-light) */
  --hl-keyword: #cf222e;
  --hl-string: #0a3069;
  --hl-number: #0550ae;
  --hl-comment: #6e7781;
  --hl-title: #8250df;
  --hl-attr: #0550ae;
  --hl-builtin: #953800;
}
* {
  box-sizing: border-box;
}
html,
body,
#app {
  height: 100%;
  margin: 0;
}
body {
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-ui);
}
:where(button, input, select, textarea) {
  font-family: var(--font-ui);
  accent-color: var(--accent);
}
:where(button, summary, a, [tabindex]):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
@media (prefers-reduced-motion: no-preference) {
  :where(button) { transition: background-color 120ms, border-color 120ms, color 120ms; }
}
/* подсветка highlight.js на CSS-переменных — переключается вместе с темой */
.hljs {
  color: var(--text);
}
.hljs-keyword {
  color: var(--hl-keyword);
}
.hljs-string {
  color: var(--hl-string);
}
.hljs-number,
.hljs-literal {
  color: var(--hl-number);
}
.hljs-comment {
  color: var(--hl-comment);
  font-style: italic;
}
.hljs-title,
.hljs-title.class_ {
  color: var(--hl-title);
}
.hljs-attr {
  color: var(--hl-attr);
}
.hljs-built_in {
  color: var(--hl-builtin);
}

/*
 * HTTP-метод — общий для сайдбара, вкладок и шапок вывода, поэтому глобальный.
 * Цвет несёт смысл метода и берётся из переменных темы; ширина фиксированная,
 * чтобы строки списков выравнивались. В плашках URL и запроса вокруг метода
 * добавляется лёгкая подложка.
 */
.method-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 17px;
  border-radius: 3px;
  color: var(--muted);
  font: 700 10px/1 var(--font-ui);
  letter-spacing: 0.02em;
  text-transform: uppercase;
  white-space: nowrap;
  background: transparent;
}
.method-badge[data-method='GET'] { color: var(--success); }
.method-badge[data-method='POST'] { color: var(--accent); }
.method-badge[data-method='PUT'] { color: var(--warning); }
.method-badge[data-method='PATCH'] { color: var(--hl-title); }
.method-badge[data-method='DELETE'] { color: var(--danger); }
</style>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  padding: 10px;
  background: var(--panel);
}
.palette::backdrop {
  background: color-mix(in srgb, var(--bg) 75%, transparent);
}
.palette {
  width: min(540px, 92vw);
  max-height: 65vh;
  padding: 0;
  overflow: hidden;
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 10px;
}
.palette form {
  display: flex;
  flex-direction: column;
  max-height: 65vh;
}
.palette-head {
  flex: none;
  padding: 10px 10px 6px;
  background: var(--panel);
}
.palette-results {
  display: grid;
  gap: 2px;
  min-height: 0;
  overflow-y: auto;
  padding: 0 10px 10px;
}
.palette-empty {
  margin: 0;
  padding: 4px 10px 12px;
  color: var(--muted);
}
.palette input, .palette button {
  width: 100%;
  padding: 10px;
  color: inherit;
  background: var(--bg);
  border: none;
  border-radius: 6px;
  text-align: left;
  overflow-wrap: anywhere;
}
.command-mark { color: var(--accent); margin-right: 8px; }
.palette input { width: 100%; }
.palette button { cursor: pointer; background: transparent; }
.palette button:hover,
.palette button:focus-visible,
.palette button[aria-selected='true'] { background: var(--selected); }
.shell {
  display: flex;
  flex: 1;
  min-height: 0;
  gap: 10px;
}
.status {
  flex: none;
  padding: 0 4px;
  font-size: 11px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.content {
  display: flex;
  gap: 10px;
  min-width: 0;
  position: relative;
  flex: 1;
  min-height: 0;
}
.content > .endpoint-list { flex: none; }
/* правая колонка: полоса вкладок сверху, экран под ней забирает остаток высоты */
.main {
  flex: 1;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
  box-shadow: var(--island-shadow);
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.main-head {
  display: flex;
  flex: none;
  align-items: center;
  min-width: 0;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}
.new-tab { margin: 0 4px; }
.panel-contents { display: contents; }
/* Островок отделён от рабочей области: зазор 10px даёт gap у .content.
 * Ручка живёт в этом зазоре, поэтому у слота нет overflow — клипует карточка. */
.dock-panel {
  position: relative;
  flex: none;
  min-width: 0;
  min-height: 0;
  display: flex;
}
.dock-card {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  box-shadow: var(--island-shadow);
}
.dock-card > :not(header) { flex: 1; min-height: 0; min-width: 0; width: 100%; }
.dock-card > header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 12px;
  border-bottom: 1px solid var(--border);
}
.dock-card > header button { border: 0; background: transparent; color: var(--text); cursor: pointer; }
.dock-resizer {
  position: absolute;
  z-index: 3;
  top: 8px;
  bottom: 8px;
  left: -10px;
  width: 10px;
  cursor: col-resize;
  background: transparent;
}
.dock-resizer::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 0;
  bottom: 0;
  width: 2px;
  border-radius: 2px;
  background: transparent;
  transition: background 0.15s;
}
.dock-resizer:hover::before,
.dock-resizer:active::before { background: var(--accent); }
.shell:not(.compact) .content:has(> .dock-panel) .workspace > .panel-contents > * { max-width: 34%; }
.shell:not(.compact) .content:has(> .dock-panel) .workspace > .plugin-panel { width: min(300px, 32%); }
.scrim {
  position: absolute;
  inset: 0;
  z-index: 4;
  background: color-mix(in srgb, var(--bg) 70%, transparent);
}
/* В компактном режиме островок плавает над рабочей областью; z-index ниже scrim,
 * чтобы открытый список или панель перекрывали его вместе с затемнением. */
.compact .dock-panel {
  position: absolute;
  z-index: 3;
  top: 0;
  right: 0;
  bottom: 0;
  margin: 0;
}
.compact .dock-card { box-shadow: 0 10px 40px color-mix(in srgb, #000 35%, transparent); }
.compact .endpoint-list {
  position: absolute;
  inset: 0 auto 0 0;
  width: min(340px, 100%);
  z-index: 5;
  box-shadow: 0 10px 40px color-mix(in srgb, #000 35%, transparent);
}
.compact .workspace > .plugin-panel,
.compact .panel-contents {
  display: flex;
  position: absolute;
  inset: 0 0 0 auto;
  width: min(420px, 100%);
  z-index: 5;
  flex-direction: column;
  background: var(--panel);
  border-left: 1px solid var(--border);
}
.compact .panel-contents { overflow: auto; }
.plugin-panel {
  width: min(360px, 42%);
  overflow: auto;
  padding: 12px;
  background: var(--panel);
  border-left: 1px solid var(--border);
  overflow-wrap: anywhere;
}
.plugin-panel > header { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.plugin-panel > header button { color: var(--text); background: transparent; border: none; cursor: pointer; font-size: 18px; }
.plugin-panel > pre { white-space: pre-wrap; }
.workspace {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.workspace > :first-child {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
/* OperationView задаёт height: 100% для одиночной колонки — во flex-строке с вкладками мешает */
.workspace > .operation {
  height: auto;
}
/* Ручка занимает весь зазор между списком и рабочей областью (10px), у свёрнутого
 * списка — зазор между rail и контентом; линия по центру, как у островка дока. */
.resizer {
  position: absolute;
  /* выше липких заголовков секций вывода, иначе при прокрутке они накрыли бы ручку */
  z-index: 3;
  top: 8px;
  bottom: 8px;
  width: 10px;
  cursor: col-resize;
  background: transparent;
}
.resizer::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 0;
  bottom: 0;
  width: 2px;
  border-radius: 2px;
  background: transparent;
  transition: background 0.15s;
}
.resizer:hover::before,
.resizer:active::before {
  background: var(--accent);
}
.rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  flex: none;
  width: 48px;
  gap: 5px;
  padding: 9px 0;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
  box-shadow: var(--island-shadow);
}
/* иконка рисуется currentColor, поэтому color обязателен — иначе чёрная в тёмной теме */
.rail-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.rail-plugins { margin-top: auto; }
.rail-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.rail-btn[aria-pressed='true'] {
  background: var(--selected);
  color: var(--accent);
}
.rail-icon {
  width: 19px;
  height: 19px;
}
</style>
