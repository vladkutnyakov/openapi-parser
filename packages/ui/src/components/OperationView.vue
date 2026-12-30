<script setup lang="ts">
import { computed, inject, shallowRef, watch } from 'vue';
import UiIcon from './UiIcon.vue';
import type { EndpointEntry, OpenApiSpec } from '@vladkutnyakov/qapi-core';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { getHost, activeTab, openTab, visibleTabs } from '@qapi/platform';
import { requestEnvironment, useOperationCopy } from '@vladkutnyakov/qapi-plugin-sdk/vue';
import PluginSurfaces from './PluginSurfaces.vue';

const props = defineProps<{
  spec: OpenApiSpec | null;
  entry: EndpointEntry | null;
  favorite: boolean;
  blocks: unknown[];
  sessionSource?: string;
  loading?: boolean;
  recent?: readonly { source: string; name?: string }[];
}>();

const emit = defineEmits<{
  openSource: [];
  favorite: [id: string];
  pickRecent: [source: string];
}>();

const { copied, copy } = useOperationCopy(text => getHost().copyText(text));
const { selectedServer: serverUrl } = inject(requestEnvironment)!;
const endpointUrl = computed(() => `${serverUrl.value ?? ''}${props.entry?.path ?? ''}`);
const tabActions = computed(() => visibleTabs.value.filter(tab => tab.actionTitle));
// На вкладке запроса свою строку URL рисует форма, но низ шапки должен остаться
// тем же, что и с полосой обзора, иначе при переключении строка прыгает.
const showEndpointBar = computed(() => activeTab.value?.id !== 'builtin:request' || !serverUrl.value);

// Ленивый первый показ, затем v-show сохраняет форму, прокрутку и локальное состояние.
// При выгрузке регистрации её ключ и экземпляр компонента удаляются вместе.
const visited = shallowRef(new Set<symbol>());
watch([visibleTabs, activeTab], ([list, active]) => {
  const keys = new Set(list.filter(tab => visited.value.has(tab.key)).map(tab => tab.key));
  if (active) keys.add(active.key);
  visited.value = keys;
}, { immediate: true });
</script>

<template>
  <section class="operation">
    <div v-if="!entry && loading" class="empty empty--loading">{{ t('docs.loadingSpec') }}</div>
    <div v-else-if="!entry && !spec" class="empty">
      <div class="welcome-card">
        <span class="welcome-icon"><UiIcon name="layers" /></span>
        <h2>{{ t('docs.welcomeTitle') }}</h2>
        <p>{{ t('docs.welcomeText') }}</p>
        <ol class="welcome-steps">
          <li>{{ t('docs.welcomeStepSource') }}</li>
          <li>{{ t('docs.welcomeStepEndpoint') }}</li>
          <li>{{ t('docs.welcomeStepExplore') }}</li>
        </ol>
        <button class="welcome-primary" type="button" @click="emit('openSource')">
          {{ t('docs.welcomeOpen') }}
        </button>
        <div v-if="recent?.length" class="welcome-recent">
          <h3>{{ t('docs.recentSpecs') }}</h3>
          <button
            v-for="item in recent.slice(0, 5)"
            :key="item.source"
            class="recent-item"
            type="button"
            @click="emit('pickRecent', item.source)"
          >
            <strong>{{ item.name || item.source }}</strong>
            <span v-if="item.name">{{ item.source }}</span>
          </button>
        </div>
      </div>
    </div>
    <div v-else-if="!entry" class="empty">
      <div class="empty-card">
        <span class="welcome-icon"><UiIcon name="search" /></span>
        <p>{{ t('docs.empty') }}</p>
      </div>
    </div>
    <template v-else>
      <!--
        Шапка общая для всех трёх режимов: чей это эндпоинт — вопрос, не зависящий
        от того, что сейчас показано. Путь копируется целиком, вместе с {параметрами}.
      -->
      <div class="operation-tools">
      <div v-if="visibleTabs.length" class="modes" role="group" :aria-label="t('docs.views')">
        <button
          v-for="tab in visibleTabs"
          :key="tab.id"
          class="mode"
          :class="{ 'mode--active': tab === activeTab }"
          type="button"
          :aria-pressed="tab === activeTab"
          @click="openTab(tab.id)"
        >
          {{ tab.title }}
        </button>
      </div>
        <button class="tool star" :aria-pressed="favorite" :title="t(favorite ? 'endpoints.unstar' : 'endpoints.star')" @click="emit('favorite', entry.id)">
          <UiIcon name="favorites" />
        </button>
      </div>
      <header class="head" :class="{ 'head--no-bar': !showEndpointBar }">
        <div v-if="entry.tags.length || entry.operationId || entry.operation.deprecated" class="head-sub">
          <span v-if="entry.tags.length" class="op-tag">{{ entry.tags[0] }}</span>
          <button
            v-if="entry.operationId"
            class="op-id"
            type="button"
            :title="t('docs.copyOperationId')"
            @click="copy(entry.operationId!, 'operationId')"
          >
            <code>{{ entry.operationId }}</code>
            <svg v-if="copied === 'operationId'" class="icon icon--ok" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8.5l3 3 6-6" />
            </svg>
            <svg v-else class="icon" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
              <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
            </svg>
          </button>
          <span v-if="entry.operation.deprecated" class="badge-deprecated">{{ t('docs.deprecated') }}</span>
        </div>
        <h2 v-if="entry.summary" class="op-title" :title="entry.summary">{{ entry.summary }}</h2>
        <div v-if="showEndpointBar" class="endpoint-bar">
          <span class="method-badge" :data-method="entry.method">{{ entry.method }}</span>
          <span class="endpoint-url" :title="endpointUrl">
            <span v-if="serverUrl" class="server-url">{{ serverUrl }}</span>
            <code class="path">{{ entry.path }}</code>
          </span>
          <button
            class="path-copy"
            type="button"
            :title="t('output.copyPathTitle')"
            :aria-label="t('output.copyPathTitle')"
            @click="copy(entry.path, 'path')"
          >
            <svg v-if="copied === 'path'" class="icon icon--ok" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8.5l3 3 6-6" />
            </svg>
            <svg v-else class="icon" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
              <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
            </svg>
          </button>
          <span v-if="copied === 'path'" class="copied" role="status">{{ t('output.copied') }}</span>
          <button
            v-for="tab in tabActions"
            :key="tab.id"
            class="try-btn"
            type="button"
            :title="tab.actionTitle?.()"
            :aria-label="tab.actionTitle?.()"
            @click="openTab(tab.id)"
          >
            <svg v-if="tab.id === 'builtin:request'" class="icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 2l9 6-9 6Z" />
            </svg>
            <template v-else>{{ tab.actionTitle?.() }}</template>
          </button>
        </div>
      </header>

      <template v-for="tab in visibleTabs" :key="tab.key">
        <div v-if="visited.has(tab.key)" v-show="tab === activeTab" class="pane">
          <PluginSurfaces
            :view="tab"
            :spec="spec"
            :endpoint="entry"
            :blocks="blocks"
            :session-source="sessionSource"
            :active="tab === activeTab"
          />
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
/*
 * Экран целиком — колонка фиксированной высоты: шапка и переключатель режимов
 * стоят на месте, прокручивается только содержимое активного режима.
 */
.operation {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
.empty {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 0;
  margin: 0;
  padding: 32px 24px;
  overflow: auto;
  color: var(--text);
  font-size: 14px;
}
.empty > p { color: var(--muted); }
.empty--loading { color: var(--muted); }
.welcome-card,
.empty-card {
  width: min(560px, 100%);
  padding: 28px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--panel);
  text-align: left;
}
.empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  width: min(360px, 100%);
  padding: 24px;
  border-style: dashed;
  text-align: center;
}
.welcome-card h2 {
  margin: 0 0 8px;
  font-size: 24px;
  line-height: 1.25;
}
.welcome-card > p { margin: 0; color: var(--muted); line-height: 1.6; }
.welcome-icon {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  margin-bottom: 18px;
  border-radius: 12px;
  background: var(--selected);
  color: var(--accent);
}
.empty-card .welcome-icon { margin-bottom: 0; }
.welcome-icon :deep(svg) { width: 26px; height: 26px; }
.welcome-steps {
  display: grid;
  gap: 8px;
  margin: 20px 0 22px;
  padding-left: 20px;
  color: var(--text);
  font-size: 13px;
  line-height: 1.5;
}
.welcome-steps::marker,
.welcome-steps li::marker { color: var(--muted); }
.welcome-primary {
  padding: 9px 16px;
  border: 1px solid var(--accent);
  border-radius: 7px;
  background: var(--accent);
  color: var(--bg);
  font: 600 13px var(--font-ui);
  cursor: pointer;
}
.welcome-primary:hover { filter: brightness(1.08); }
.welcome-recent {
  display: grid;
  gap: 6px;
  margin-top: 24px;
  padding-top: 18px;
  border-top: 1px solid var(--border);
}
.welcome-recent h3 {
  margin: 0 0 4px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.recent-item {
  display: grid;
  gap: 3px;
  width: 100%;
  min-width: 0;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.recent-item:hover {
  border-color: var(--border);
  background: var(--hover);
}
.recent-item strong,
.recent-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.recent-item strong { font-size: 13px; }
.recent-item span {
  color: var(--muted);
  font: 11px/1.4 var(--font-mono);
}
.empty-card p { margin: 0; max-width: 280px; line-height: 1.55; }
@media (max-width: 520px) {
  .empty { padding: 16px 10px; }
  .welcome-card { padding: 20px; }
  .welcome-card h2 { font-size: 20px; }
}
 .head {
   flex: none;
   padding: 18px 20px 8px;
   max-height: 45%;
   overflow: auto;
 }
 .head--no-bar { padding-bottom: 0; }
.op-tag {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.op-title {
  margin: 0 0 12px;
  font-size: 25px;
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
/* Method + URL + действия — одной скруглённой плашкой, как в API reference Kurlo */
.endpoint-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
  padding: 7px 8px 7px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.endpoint-bar .method-badge {
  width: auto;
  height: 26px;
  padding: 0 9px;
  border-radius: 5px;
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.endpoint-url {
  display: flex;
  flex: 1 1 100px;
  align-items: baseline;
  min-width: 0;
  overflow: hidden;
}
.server-url {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font: 12px/1.5 var(--font-mono);
}
/* Путь крупнее текста: {фигурные скобки} и слеши читаются только моноширинным */
.path {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 600 13px/1.5 var(--font-mono);
}
/* иконка рисуется currentColor, поэтому color обязателен — иначе чёрная в тёмной теме */
.path-copy {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.path-copy:hover {
  border-color: var(--border);
  color: var(--text);
}
.path-copy:focus-visible,
.mode:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.icon {
  display: block;
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.icon--ok {
  color: var(--success);
  stroke-width: 1.8;
}
.copied {
  flex: none;
  color: var(--success);
  font-size: 11px;
  white-space: nowrap;
}
.head-sub {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin-bottom: 6px;
}
.op-id {
  background: transparent;
  border: none;
  padding: 2px 0;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: var(--muted);
  font-size: 12px;
}
.op-id code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 12px/1.5 var(--font-mono);
}
.op-id:hover { color: var(--text); }
.op-tag + .op-id::before { content: '/'; margin-right: 4px; }
/* Главное действие обзора: видно сразу, без перехода в отдельную вкладку */
.try-btn {
  flex: none;
  margin-left: auto;
  padding: 7px 14px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--selected);
  color: var(--accent);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.try-btn:hover {
  border-color: var(--accent);
}
.badge-deprecated {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--warning);
  border-radius: 4px;
  color: var(--warning);
  font-size: 11px;
}
.operation-tools {
  display: flex;
  align-items: center;
  margin: 12px 20px 0;
  gap: 4px;
}
.tool {
  display: grid;
  place-items: center;
  flex: none;
  padding: 7px;
  color: var(--muted);
  background: transparent;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}
.tool:hover { background: var(--hover); }
.star { margin-left: auto; }
.star[aria-pressed=true] svg { color: var(--warning); fill: currentColor; }
.try-btn:has(svg) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  white-space: nowrap;
}
.modes {
  display: flex;
  min-width: 0;
  overflow-x: auto;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.mode {
  padding: 6px 13px;
  white-space: nowrap;
  font-family: inherit;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}
.mode:hover {
  background: var(--hover);
  color: var(--text);
}
.mode--active {
  background: var(--selected);
  font-weight: 600;
  color: var(--accent);
}
.pane {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
}
</style>
