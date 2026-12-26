<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import SpecSourceBar from './components/SpecSourceBar.vue';
import EndpointList from './components/EndpointList.vue';
import EndpointTabs from './components/EndpointTabs.vue';
import TypeOutput from './components/TypeOutput.vue';
import OperationView from './components/OperationView.vue';
import HooksEditor from './components/HooksEditor.vue';
import PluginManager from './components/PluginManager.vue';
import SpecDiffView from './components/SpecDiffView.vue';
import SchemaPanel from './components/SchemaPanel.vue';
import PluginSurfaces from './components/PluginSurfaces.vue';
import PluginFeedback from './components/PluginFeedback.vue';
import { invoke, notificationsService, toolbar, uiService, type PluginUi } from './composables/pluginUi';
import { activePanel, activePanelId, visiblePanels } from './composables/pluginTabs';
import { useOperationPlugins } from './composables/useOperationPlugins';
import { requestService } from './composables/pluginRequest';
import { settingsService, themeService } from './composables/pluginPreferences';
import { useSpec } from './composables/useSpec';
import { useUrlState } from './composables/useUrlState';
import { useHooks } from './composables/useHooks';
import { useHooksEditor } from './composables/useHooksEditor';
import { useLocale } from './composables/useLocale';
import { usePlugins } from './composables/usePlugins';
import { builtins, useBuiltin } from './composables/useBuiltin';
import {
  closeEndpointTab,
  closeEndpointTabs,
  generateBlocksWithErrors,
  resolveJsonPointer,
  ScopedService,
  stripComments,
  openEndpointTab,
  orderEndpointTabs,
  parseOpenTabs,
  pruneEndpointTabs,
  serializeOpenTabs,
  type EndpointEntry,
  type EndpointTabAction,
  type GeneratedBlock,
} from '@openapi-parser/core';
import { getHost, hostStorage } from './host';
import { t } from './i18n';

// Веб-версия показывает документацию операции, панель VSCode — прежний экран типов.
const props = defineProps<{ docs?: boolean }>();

// Корень зовёт useLocale первым, хотя тоггл рисует SpecSourceBar: ленивая
// инициализация должна отработать до того, как кто-то позовёт t() — в том числе
// computed blocks ниже.
useLocale();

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

const tagOrder = computed(() =>
  (spec.value?.tags ?? []).map((tag) => tag.name).filter((name): name is string => Boolean(name)),
);

// правила генерации задаёт пользователь (пресеты хуков)
const { hooks } = useHooks();
// открытость редактора правил и менеджера плагинов лежит в composable: о них знает
// и TypeOutput — он не должен перехватывать Ctrl+F, пока модалка поверх всего
const { open: hooksEditorOpen } = useHooksEditor();
const { emit: emitPluginEvent, managerOpen, runtime, runCommand, startPlugins } = usePlugins();
const diffOpen = ref(false);

const SCHEMA_PANEL_KEY = 'openapi-parser:schema-panel-open';
const schemaId = 'builtin:schemas';

function closePanel() {
  setPanel('');
}

function setPanel(id: string) {
  activePanelId.value = id;
  hostStorage.set(SCHEMA_PANEL_KEY, id === schemaId ? '1' : '0');
}

watch(spec, (current) => {
  if (current) emitPluginEvent('spec/loaded', { spec: current, source: source.value });
  else emitPluginEvent('spec/cleared', { source: source.value });
});

watch(selected, (endpoint) => emitPluginEvent('endpoint/selected', { endpoint }));

const blocks = computed<GeneratedBlock[]>(() => {
  if (!spec.value || !selected.value) return [];
  try {
    return generateBlocksWithErrors(spec.value, selected.value, hooks.value).blocks;
  } catch (e) {
    // В отличие от комментариев в сгенерированном коде, это сообщение никуда
    // из панели не уезжает — поэтому переводится вместе с интерфейсом.
    return [
      {
        name: null,
        code: t('output.generationError', { message: e instanceof Error ? e.message : String(e) }),
      },
    ];
  }
});

const host = getHost();
const services = {
  spec: {
    get current() { return spec.value; },
    get source() { return source.value; },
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
  generator: {
    get blocks() { return blocks.value; },
    generate(id = selectedId.value) {
      const entry = endpointsById.value.get(id);
      if (!entry || !spec.value) throw new Error(`Unknown endpoint: ${id}`);
      return generateBlocksWithErrors(spec.value, entry, hooks.value);
    },
    stripComments,
  },
  clipboard: { writeText: (text: string) => host.copyText(text) },
  files: {
    open: () => host.pickTextFile(),
    save: (name: string, text: string) => host.saveTextFile(name, text),
  },
  ui: new ScopedService(uiService),
  notifications: new ScopedService(notificationsService),
  settings: new ScopedService(settingsService),
  theme: new ScopedService(themeService),
  ...(host.sendRequest ? { request: new ScopedService(requestService) } : {}),
};

for (const [name, service] of Object.entries(services)) {
  runtime.load(`builtin:${name}`, {
    inject: [],
    apply: ctx => ctx.provide(name, service),
  });
}

const appActions = [
  { id: 'builtin:diff', title: 'specdiff.open', icon: '⇄', run() { diffOpen.value = true; } },
  { id: 'builtin:rules', title: 'rules.open', icon: '⚙', run() { hooksEditorOpen.value = true; } },
] as const;
for (const action of appActions) {
  useBuiltin(action.id, () => t(action.title), {
    inject: ['commands', 'ui'],
    apply(ctx) {
      ctx.commands!.register(action);
      ctx.effect(() => () => {
        if (action.id === 'builtin:diff') diffOpen.value = false;
        else hooksEditorOpen.value = false;
      });
      ctx.get<PluginUi>('ui')!.registerButton({
        id: action.id, icon: action.icon,
        get title() { return t(action.title); },
        run: () => runCommand(action.id),
      });
    },
  });
}

if (props.docs) useOperationPlugins();

useBuiltin(schemaId, () => t('docs.schemas'), {
  inject: ['ui', 'spec'],
  apply(ctx) {
    ctx.get<PluginUi>('ui')!.registerPanel({
      id: schemaId,
      get title() { return t('docs.schemas'); },
      visible: () => Object.keys(services.spec.schemas).length > 0,
      frameless: true,
      render: ({ spec, close }) => h(SchemaPanel, { spec: spec!, onClose: close }),
    });
  },
});
if (hostStorage.get(SCHEMA_PANEL_KEY) !== '0') activePanelId.value = schemaId;

// Сначала регистрируем сервисы и встроенные действия, затем пользовательский код.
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

// ------------------------------------------------------------ ресайз сайдбара

const SIDEBAR_KEY = 'openapi-parser:sidebar-width';
const SIDEBAR_COLLAPSED_KEY = 'openapi-parser:sidebar-collapsed';
const MIN_SIDEBAR = 220;
const MAX_SIDEBAR = 800;
// Ширина свёрнутой полосы: узкая кнопка разворота с запасом по бокам.
const RAIL_WIDTH = 28;
// Ручку, утянутую левее, схлопываем, как сайдбар VSCode: между полосой и
// минимальной шириной промежуточных состояний нет.
const COLLAPSE_AT = MIN_SIDEBAR / 2;

const sidebarWidth = ref(readSidebarWidth());
// Ширина при сворачивании не трогается — разворот возвращает список к прежней.
const sidebarCollapsed = ref(hostStorage.get(SIDEBAR_COLLAPSED_KEY) === '1');
const columnWidth = computed(() => (sidebarCollapsed.value ? RAIL_WIDTH : sidebarWidth.value));

function readSidebarWidth(): number {
  const saved = Number(hostStorage.get(SIDEBAR_KEY));
  return saved >= MIN_SIDEBAR && saved <= MAX_SIDEBAR ? saved : 340;
}

function setSidebarCollapsed(on: boolean) {
  sidebarCollapsed.value = on;
  hostStorage.set(SIDEBAR_COLLAPSED_KEY, on ? '1' : '0');
}

function startResize(e: PointerEvent) {
  const handle = e.currentTarget as HTMLElement;
  // Ширина — от левого края области, а не приращением к стартовой: из свёрнутого
  // состояния стартовой ширины списка нет, есть только полоса.
  const left = handle.parentElement!.getBoundingClientRect().left;
  const restoreWidth = sidebarWidth.value;
  handle.setPointerCapture(e.pointerId);

  const onMove = (ev: PointerEvent) => {
    const raw = ev.clientX - left;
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

// Экран операции живёт в правой колонке: max-content широкого кода иначе распирал бы
// сетку, и прокручивался бы не он, а страница. Экран типов VSCode не трогаем.
const columns = computed(() => `${columnWidth.value}px ${props.docs ? 'minmax(0, 1fr)' : '1fr'}`);
</script>

<template>
  <div class="app">
    <SpecSourceBar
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
    />
    <SpecDiffView
      v-if="diffOpen"
      :source="source"
      :recent="recent"
      :hooks="hooks"
      @close="diffOpen = false"
    />
    <div v-else class="content" :style="{ gridTemplateColumns: columns }">
      <!--
        Свёрнутый список — полоса с кнопкой, а не нулевая колонка: вернуть его надо
        и тогда, когда эндпоинт не выбран и шапки вывода с кнопками нет вовсе.
        v-if, а не v-show: виртуальный список мерил бы строки в колонке шириной в полосу.
      -->
      <div v-if="sidebarCollapsed" class="rail">
        <button
          class="rail-btn"
          type="button"
          :title="t('endpoints.expand')"
          :aria-label="t('endpoints.expand')"
          @click="setSidebarCollapsed(false)"
        >
          <svg class="rail-icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 4l4 4-4 4M7.5 4l4 4-4 4" />
          </svg>
        </button>
      </div>
      <EndpointList
        v-else
        v-model:search="search"
        v-model:method="method"
        :endpoints="endpoints"
        :selected-id="selectedId"
        :loading="loading"
        :tag-order="tagOrder"
        @select="(e) => selectEndpoint(e.id)"
        @collapse="setSidebarCollapsed(true)"
      />
      <div
        class="resizer"
        :style="{ left: `${columnWidth}px` }"
        :title="t('output.resize')"
        @pointerdown.prevent="startResize"
      />
      <div class="main">
        <!-- Вкладки эндпоинтов; панель схем — спековая, поэтому её кнопка вынесена в отдельную строку с линией и отступом -->
        <div class="main-head">
          <EndpointTabs
            :tabs="tabEntries"
            :active-id="selectedId"
            :pinned-ids="pinned"
            @select="selectEndpoint"
            @close="closeTab"
            @reorder="reorderTabs"
            @action="onTabAction"
          />
          <div v-if="visiblePanels.length" class="schemas-bar">
            <button
              v-for="panel in visiblePanels"
              :key="panel.id"
              class="schemas-toggle"
              :class="{ 'schemas-toggle--active': activePanel === panel }"
              type="button"
              :aria-pressed="activePanel === panel"
              :title="panel.title"
              @click="setPanel(activePanel === panel ? '' : panel.id)"
            >
              {{ panel.title }}
            </button>
          </div>
        </div>
        <div class="workspace">
          <OperationView v-if="docs" :spec="spec" :entry="selected" :blocks="blocks" :session-source="sessionSource" />
          <TypeOutput v-else :blocks="blocks" />
          <div
            v-if="activePanel"
            :key="activePanel.key"
            :class="activePanel.frameless ? 'panel-contents' : 'plugin-panel'"
          >
            <header v-if="!activePanel.frameless">
              <strong>{{ activePanel.title }}</strong>
              <button type="button" :aria-label="t('docs.closePanel')" @click="setPanel('')">×</button>
            </header>
            <PluginSurfaces
              :view="activePanel"
              :spec="spec"
              :endpoint="selected"
              :blocks="blocks"
              :active="true"
              :close="closePanel"
            />
          </div>
        </div>
      </div>
    </div>
    <HooksEditor v-if="hooksEditorOpen" :spec="spec" :entry="selected" @close="hooksEditorOpen = false" />
    <PluginManager v-if="managerOpen" @close="managerOpen = false">
      <template #builtin>
        <details class="builtin-plugins">
          <summary>{{ t('plugins.builtin') }}</summary>
          <label v-for="item in builtins" :key="item.id">
            <input type="checkbox" :checked="item.enabled" @change="item.toggle()" />
            {{ item.title() }}
          </label>
        </details>
      </template>
    </PluginManager>
    <PluginFeedback />
  </div>
</template>

<style>
:root {
  --bg: #0d1117;
  --panel: #161b22;
  --border: #30363d;
  --text: #e6edf3;
  --muted: #8b949e;
  --accent: #2f81f7;
  --danger: #f85149;
  --success: #3fb950;
  --warning: #d29922;
  --diff-add-bg: rgba(63, 185, 80, 0.17);
  --diff-del-bg: rgba(248, 81, 73, 0.17);
  --hover: #1f2733;
  --selected: #26334a;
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
  --panel: #f6f8fa;
  --border: #d0d7de;
  --text: #1f2328;
  --muted: #59636e;
  --accent: #0969da;
  --danger: #cf222e;
  --success: #1a7f37;
  --warning: #9a6700;
  --diff-add-bg: #e6ffec;
  --diff-del-bg: #ffebe9;
  --hover: #eaeef2;
  --selected: #ddf4ff;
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
  font-family: -apple-system, 'Segoe UI', Roboto, sans-serif;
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
 * Подсветка совпадений поиска по типам. Рисуется CSS Custom Highlight API поверх
 * существующих текстовых узлов, поэтому разметка hljs не трогается вовсе и
 * совпадение спокойно пересекает границы <span> токенов.
 *
 * Правила обязаны жить в глобальном блоке: scoped-стили работают через дописывание
 * атрибута [data-v-*], а подсветка — не элемент, дописывать не к чему, и такое
 * правило не совпало бы никогда.
 *
 * Только background-color: ::highlight() поддерживает узкий набор свойств, и
 * text-decoration с text-shadow из него Firefox игнорирует — различие активного
 * совпадения и остальных должно держаться на фоне.
 */
::highlight(openapi-find) {
  background-color: var(--find-match-bg);
}
::highlight(openapi-find-active) {
  background-color: var(--find-match-active-bg);
}

/*
 * Бейдж HTTP-метода — общий для сайдбара, вкладок и шапок вывода, поэтому глобальный:
 * геометрия и цвет обязаны совпадать везде. Ширина фиксированная, чтобы GET и DELETE
 * занимали одинаковое место и столбцы методов выравнивались. От темы цвет намеренно
 * не зависит — он несёт смысл метода, и белый текст читается на любом фоне.
 */
.method-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 17px;
  border-radius: 3px;
  color: #fff;
  font: 700 9.5px/1 ui-monospace, Consolas, monospace;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  white-space: nowrap;
  background: #6b7280;
}
.method-badge[data-method='GET'] {
  background: #2563eb;
}
.method-badge[data-method='POST'] {
  background: #16a34a;
}
.method-badge[data-method='PUT'] {
  background: #d97706;
}
.method-badge[data-method='PATCH'] {
  background: #9333ea;
}
.method-badge[data-method='DELETE'] {
  background: #dc2626;
}
</style>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.content {
  display: grid;
  position: relative;
  flex: 1;
  min-height: 0;
}
/* правая колонка: полоса вкладок сверху, экран под ней забирает остаток высоты */
.main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.main-head {
  display: flex;
  flex: none;
  flex-direction: column;
  min-width: 0;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}
/* Кнопка панели схем — отдельной строкой под вкладками, с горизонтальной линией и отступом */
.builtin-plugins {
  padding: 8px;
  color: var(--text);
  font-size: 12px;
}
.builtin-plugins summary, .builtin-plugins label { cursor: pointer; }
.builtin-plugins label { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
.builtin-plugins input { accent-color: var(--accent); }
.schemas-bar {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  justify-content: safe flex-end;
  padding: 6px 8px;
  border-top: 1px solid var(--border);
}
.schemas-toggle {
  flex: none;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.schemas-toggle:hover,
.schemas-toggle--active {
  border-color: var(--accent);
}
.schemas-toggle--active {
  background: var(--selected);
}
.panel-contents { display: contents; }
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
/*
 * Ручка — накладка поверх границы сайдбара, а не своя колонка грида: колонка
 * раздвигала бы панели на свою ширину, и плашка вывода не примыкала бы к списку.
 * Отсюда же отрицательный сдвиг — полоса захвата шире линии и центрируется на ней.
 */
.resizer {
  position: absolute;
  /* выше липких заголовков секций вывода, иначе при прокрутке они накрыли бы ручку */
  z-index: 3;
  top: 0;
  bottom: 0;
  width: 5px;
  margin-left: -2px;
  cursor: col-resize;
  background: transparent;
  transition: background 0.15s;
}
.resizer:hover,
.resizer:active {
  background: var(--accent);
}
.rail {
  display: flex;
  justify-content: center;
  padding-top: 10px;
  border-right: 1px solid var(--border);
  background: var(--panel);
}
/* иконка рисуется currentColor, поэтому color обязателен — иначе чёрная в тёмной теме */
/* в пару кнопке сворачивания в шапке списка: узкая, без рамки */
.rail-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: var(--control-height);
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.rail-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.rail-icon {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
