<script setup lang="ts">
import { computed, ref } from 'vue';
import SpecSourceBar from './components/SpecSourceBar.vue';
import EndpointList from './components/EndpointList.vue';
import EndpointTabs from './components/EndpointTabs.vue';
import OperationView from './components/OperationView.vue';
import PluginManager from './components/PluginManager.vue';
import AuthManager from './components/AuthManager.vue';
import PluginSurfaces from './components/PluginSurfaces.vue';
import PluginFeedback from './components/PluginFeedback.vue';
import {
  activePanel, blocks, hostStorage, invoke, overlays, toolbar, useAuth, useWorkspace, visiblePanels,
} from '@qapi/platform';
import type { QapiPlugin } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

const props = defineProps<{ plugins?: readonly QapiPlugin[] }>();
const {
  source, spec, sessionSource, endpoints, loading, error, authPrompt, recent,
  load, loadRecent, forgetRecent, renameRecent, saveCookieAndRetry,
  search, method, selectedId, selected, tagOrder, tabEntries, pinned,
  selectEndpoint, closeTab, reorderTabs, onTabAction, managerOpen, setPanel, closePanel,
} = useWorkspace(props.plugins);

const { editor: authEditor, open: openAuth } = useAuth();

function specOrigin(source: string): string {
  const base = /^https?:\/\//i.test(source) ? source : undefined;
  const server = spec.value?.servers?.[0]?.url;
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
// сетку, и прокручивался бы не он, а страница.
const columns = computed(() => `${columnWidth.value}px minmax(0, 1fr)`);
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
      @open-auth="openAuthManager"
    />
    <div class="content" :style="{ gridTemplateColumns: columns }">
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
          <OperationView :spec="spec" :entry="selected" :blocks="blocks" :session-source="sessionSource" />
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
  font-family: var(--font-ui);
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
  font: 700 9.5px/1 var(--font-mono);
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
