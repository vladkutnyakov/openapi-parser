<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import type { EndpointEntry, OpenApiSpec } from '@qapi/core';
import { t } from '@qapi/plugin-sdk/i18n';
import { getHost, activeTab, openTab, visibleTabs } from '@qapi/platform';
import { useOperationCopy } from '@qapi/plugin-sdk/vue';
import PluginSurfaces from './PluginSurfaces.vue';

const props = defineProps<{
  spec: OpenApiSpec | null;
  entry: EndpointEntry | null;
  blocks: unknown[];
  sessionSource?: string;
}>();

const { copied, copy } = useOperationCopy(text => getHost().copyText(text));
const serverUrl = computed(() => props.spec?.servers?.[0]?.url);
const endpointUrl = computed(() => `${serverUrl.value ?? ''}${props.entry?.path ?? ''}`);
const tabActions = computed(() => visibleTabs.value.filter(tab => tab.actionTitle));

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
    <p v-if="!entry" class="empty">{{ t('docs.empty') }}</p>
    <template v-else>
      <!--
        Шапка общая для всех трёх режимов: чей это эндпоинт — вопрос, не зависящий
        от того, что сейчас показано. Путь копируется целиком, вместе с {параметрами}.
      -->
      <header class="head">
        <div v-if="entry.tags.length" class="op-tag">{{ entry.tags[0] }}</div>
        <h2 v-if="entry.summary" class="op-title" :title="entry.summary">{{ entry.summary }}</h2>
        <div class="endpoint-bar">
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
            @click="openTab(tab.id)"
          >
            {{ tab.actionTitle?.() }}
          </button>
        </div>
        <div v-if="entry.operationId || entry.operation.deprecated" class="head-sub">
          <span v-if="entry.operationId" class="op-id">
            {{ t('docs.operationId') }}: <code>{{ entry.operationId }}</code>
            <button
              class="path-copy"
              type="button"
              :title="t('docs.copyOperationId')"
              :aria-label="t('docs.copyOperationId')"
              @click="copy(entry.operationId!, 'operationId')"
            >
              <svg v-if="copied === 'operationId'" class="icon icon--ok" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-6" />
              </svg>
              <svg v-else class="icon" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
                <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
              </svg>
            </button>
          </span>
          <span v-if="entry.operation.deprecated" class="badge-deprecated">{{ t('docs.deprecated') }}</span>
        </div>
      </header>

      <div class="modes" role="group" :aria-label="t('docs.views')">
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
  margin: 0;
  padding: 12px 16px;
  color: var(--muted);
  font-size: 14px;
}
.head {
  flex: none;
  padding: 12px 16px 10px;
  border-bottom: 1px solid var(--border);
}
.op-tag {
  margin-bottom: 2px;
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.op-title {
  margin: 0 0 8px;
  font-size: 18px;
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
  padding: 5px 6px 5px 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.endpoint-url {
  display: flex;
  flex: 1;
  align-items: baseline;
  gap: 4px;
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
  font: 12px/1.5 ui-monospace, Consolas, monospace;
}
/* Путь крупнее текста: {фигурные скобки} и слеши читаются только моноширинным */
.path {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 600 13px/1.5 ui-monospace, Consolas, monospace;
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
  margin-top: 6px;
}
.op-id {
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
  color: var(--text);
  font: 12px/1.5 ui-monospace, Consolas, monospace;
}
.op-id .path-copy {
  width: 18px;
  height: 18px;
}
/* Главное действие обзора: видно сразу, без перехода в отдельную вкладку */
.try-btn {
  flex: none;
  margin-left: auto;
  padding: 5px 14px;
  border: none;
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.try-btn:hover {
  opacity: 0.9;
}
.badge-deprecated {
  flex: none;
  padding: 1px 6px;
  border: 1px solid var(--warning);
  border-radius: 4px;
  color: var(--warning);
  font-size: 11px;
}
.modes {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 4px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--border);
}
.mode {
  padding: 4px 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: 4px 4px 0 0;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}
.mode:hover {
  background: var(--hover);
  color: var(--text);
}
/* Активный режим — заливкой и нижней границей: одного цвета мало, чтобы отличить его от hover */
.mode--active {
  background: var(--selected);
  border-bottom-color: var(--accent);
  color: var(--text);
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
