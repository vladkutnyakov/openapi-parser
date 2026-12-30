<script setup lang="ts">
import { computed } from 'vue';
import { parameterExampleValue, resolveDocumentedObject, schemaSummary, type EndpointEntry, type OpenApiSpec } from '@vladkutnyakov/qapi-core';
import { renderMarkdown } from '@vladkutnyakov/qapi-plugin-sdk/helpers';
import { t, type MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { SchemaTree, overviewMedia, useOperationCopy, useOperationData, type OverviewMedia } from '@vladkutnyakov/qapi-plugin-sdk/vue';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  endpoint: EndpointEntry;
  spec: OpenApiSpec | null;
  active: boolean;
  writeText: (text: string) => Promise<void>;
}>();
const { copied, copy } = useOperationCopy((text) => props.writeText(text));
const { orderedParameters, overviewRequestBody, overviewContentTypes } = useOperationData(props);
const PARAM_GROUPS: Record<string, MessageKey> = {
  path: 'docs.pathParams',
  query: 'docs.queryParams',
  header: 'docs.headerParams',
  cookie: 'docs.cookieParams',
};

/** Параметры по местам: у OpenAPI это path, query, header и cookie. */
const parameterGroups = computed(() => {
  const groups = new Map<string, typeof orderedParameters.value>();
  for (const p of orderedParameters.value) {
    const list = groups.get(p.in);
    if (list) list.push(p);
    else groups.set(p.in, [p]);
  }
  return [...groups].map(([location, params]) => {
    const examples = params.map(p => props.spec ? parameterExampleValue(p, props.spec) : undefined);
    return {
      in: location,
      title: PARAM_GROUPS[location] ? t(PARAM_GROUPS[location]) : location,
      params,
      examples: examples.some(value => value !== undefined) ? examples : null,
    };
  });
});

const responses = computed(() => Object.entries(props.endpoint?.operation.responses ?? {}));
const bodyRef = computed(() => props.endpoint?.operation.requestBody?.$ref);
const bodyUnresolved = computed(() => Boolean(bodyRef.value) && !overviewRequestBody.value);

function statusTone(status: string): 'ok' | 'redirect' | 'client' | 'server' | 'other' {
  if (status === '2XX') return 'ok';
  const code = /^\d{3}$/.test(status) ? Number(status) : NaN;
  if (code >= 200 && code < 300) return 'ok';
  if (code >= 300 && code < 400) return 'redirect';
  if (code >= 400 && code < 500) return 'client';
  if (code >= 500) return 'server';
  return 'other';
}

const overviewResponses = computed(() =>
  responses.value.map(([status, raw]) => {
    const resolved = props.spec ? resolveDocumentedObject(raw, props.spec) : undefined;
    return {
      status,
      tone: statusTone(status),
      description: raw.description ?? resolved?.description,
      // неразрешённая ссылка на ответ — сломанный контракт, а не «без тела»
      unresolvedRef: raw.$ref && !resolved ? raw.$ref : undefined,
      media: overviewMedia(resolved?.content, props.spec),
    };
  }),
);

const firstSuccess = computed(() => overviewResponses.value.find(r => r.tone === 'ok'));
const overviewEmpty = computed(
  () =>
    !props.endpoint?.operation.description &&
    !orderedParameters.value.length &&
    !overviewContentTypes.value.length &&
    !bodyUnresolved.value &&
    !responses.value.length,
);

function exampleText(media: OverviewMedia): string {
  const value = media.exampleValue;
  if (value === undefined) return '';
  if (media.type.toLowerCase().includes('json') || typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return String(value);
}
</script>

<template>
    <div class="pane-inner">
      <!-- description из спеки — чужой текст; HTML в нём экранирован рендерером -->
      <div
        v-if="endpoint.operation.description"
        class="description"
        v-html="renderMarkdown(endpoint.operation.description)"
      ></div>

      <details v-for="group in parameterGroups" :key="`${endpoint.id}:${group.in}`" class="docs-section" open>
        <summary>{{ group.title }}</summary>
        <!-- Своя полоса прокрутки: широкая таблица не должна тянуть за собой всю панель -->
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>{{ t('docs.columnName') }}</th>
                <th>{{ t('docs.columnType') }}</th>
                <th v-if="group.examples">{{ t('docs.example') }}</th>
                <th>{{ t('docs.columnDescription') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(p, index) in group.params" :key="`${p.in}:${p.name}`">
                <td>
                  <code>{{ p.name }}</code>
                  <span
                    v-if="p.required"
                    class="required"
                    role="img"
                    :aria-label="t('docs.required')"
                    :title="t('docs.required')"
                    >*</span
                  >
                </td>
                <td><code>{{ schemaSummary(p.schema, spec ?? {}) }}</code></td>
                <td v-if="group.examples">
                  <code v-if="group.examples[index] !== undefined">{{ group.examples[index] === '' ? '""' : group.examples[index] }}</code>
                </td>
                <!--
                  Описание — одной строкой с многоточием: блочный Markdown делал строку
                  выше соседних. Полный текст доступен подсказкой браузера по title.
                -->
                <td class="desc">
                  <span class="desc-line" :title="p.description">{{ p.description }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>

      <details v-if="overviewContentTypes.length || bodyUnresolved" :key="endpoint.id" class="docs-section" open>
        <summary>
          {{ t('docs.requestBody')
          }}<span v-if="overviewRequestBody?.required" class="section-meta">
            · {{ t('docs.required') }}</span
          >
        </summary>
        <p v-if="bodyUnresolved" class="hint">
          {{ t('docs.schemaUnresolved') }} <code>{{ bodyRef }}</code>
        </p>
        <div
          v-for="media in overviewContentTypes"
          :key="`body:${media.type}`"
          class="content-type"
        >
          <span class="content-type-name">{{ media.type }}</span>
          <!-- Дерево монтируется только на видимой вкладке: при возврате корень снова открыт -->
          <div v-if="active && spec" class="content-schema">
            <SchemaTree
              v-if="media.schema !== undefined"
              :key="`${endpoint.id}:body:${media.type}`"
              :schema="media.schema"
              :spec="spec"
            />
            <p v-else class="hint">{{ t('docs.schemaMissing') }}</p>
          </div>
          <details v-if="media.exampleValue !== undefined" class="example">
            <summary>
              <svg class="example-caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4.5 6l3.5 4 3.5-4" />
              </svg>
              {{ t('docs.example') }}
            </summary>
            <div class="example-content">
              <button
                class="copy-example"
                :class="{ 'copy-example--done': copied === `body:${media.type}` }"
                type="button"
                @click="copy(exampleText(media), `body:${media.type}`)"
              >
                {{ copied === `body:${media.type}` ? t('output.copied') : t('docs.copyExample') }}
              </button>
              <pre>{{ exampleText(media) }}</pre>
            </div>
          </details>
        </div>
      </details>

      <section v-if="overviewResponses.length" class="docs-section">
        <h3>{{ t('docs.responses') }}</h3>
        <details v-for="r in overviewResponses" :key="`${endpoint.id}:${r.status}`" class="response" :open="r === firstSuccess">
          <summary class="response-head">
            <span class="status-pill" :class="`status-pill--${r.tone}`">{{ r.status }}</span>
            <!-- description ответа приходит из спеки и не переводится -->
            <div v-if="r.description" class="response-text" v-html="renderMarkdown(r.description)"></div>
            <span class="response-types">{{ r.media.map(media => media.type).join(', ') }}</span>
          </summary>
          <p v-if="r.unresolvedRef" class="hint">
            {{ t('docs.schemaUnresolved') }} <code>{{ r.unresolvedRef }}</code>
          </p>
          <div
            v-for="media in r.media"
            :key="`${r.status}:${media.type}`"
            class="content-type"
          >
            <span v-if="r.media.length > 1" class="content-type-name">{{ media.type }}</span>
            <div v-if="active && spec" class="content-schema">
              <SchemaTree
                v-if="media.schema !== undefined"
                :key="`${endpoint.id}:${r.status}:${media.type}`"
                :schema="media.schema"
                :spec="spec"
              />
              <p v-else class="hint">{{ t('docs.schemaMissing') }}</p>
            </div>
            <details v-if="media.exampleValue !== undefined" class="example">
              <summary>
                <svg class="example-caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4.5 6l3.5 4 3.5-4" />
                </svg>
                {{ t('docs.example') }}
              </summary>
              <div class="example-content">
                <button
                  class="copy-example"
                  :class="{ 'copy-example--done': copied === `response:${r.status}:${media.type}` }"
                  type="button"
                  @click="copy(exampleText(media), `response:${r.status}:${media.type}`)"
                >
                  {{
                    copied === `response:${r.status}:${media.type}`
                      ? t('output.copied')
                      : t('docs.copyExample')
                  }}
                </button>
                <pre>{{ exampleText(media) }}</pre>
              </div>
            </details>
          </div>
          <p v-if="!r.unresolvedRef && !r.media.length" class="muted">{{ t('docs.noContent') }}</p>
        </details>
      </section>

      <p v-if="overviewEmpty" class="muted">{{ t('docs.emptyOverview') }}</p>
    </div>
</template>

<style scoped src="@vladkutnyakov/qapi-plugin-sdk/operation-pane.css"></style>
<style scoped>
/* Секции разделяются линией, а не карточкой каждая: описаний и ответов бывает много.
   Поля формы — не секции: линия между ними резала бы одну форму на куски. */
.pane-inner > .docs-section:not(:first-child) {
  margin-top: 20px;
  padding-top: 18px;
  border-top: 1px solid var(--border);
}
.description {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text);
  word-break: break-word;
}
/* markdown приходит готовой разметкой — стилизуем её теги только здесь */
.description :deep(p),
.response-text :deep(p) {
  margin: 4px 0;
}
.description :deep(a),
.response-text :deep(a) {
  color: var(--accent);
}
.description :deep(code),
.response-text :deep(code),
.table code {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--panel);
  font-family: var(--font-mono);
  font-size: 11px;
}
.description :deep(pre),
.response-text :deep(pre) {
  margin: 6px 0;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: auto;
  font-size: 12px;
}
.docs-section h3, .docs-section > summary {
  margin: 0 0 12px;
  color: var(--text);
  font-size: 15px;
  font-weight: 600;
}
.section-meta {
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
}
.table-wrap {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.table th,
.table td {
  padding: 0 8px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  vertical-align: middle;
  white-space: nowrap;
}
/* Строки одной высоты: описание однострочное, полный текст живёт под таблицей */
.table tbody td {
  height: 34px;
  line-height: 16px;
}
.table tbody tr:last-child td { border-bottom: none; }
.table th {
  padding: 8px;
  background: var(--bg);
  color: var(--muted);
  font-weight: 500;
}
/* Две постоянные колонки (имя, тип) жмутся под содержимое, описание забирает остаток */
.table th:nth-child(-n + 2),
.table td:nth-child(-n + 2) {
  width: 1%;
}
.table th:last-child,
.table td:last-child {
  min-width: 120px;
}
.desc {
  padding: 0;
}
/*
 * Описание не участвует в intrinsic width ячейки (width: 0 + min-width: 100%): иначе
 * длинный текст раздувал бы таблицу вместо многоточия. Кликать нечего — это текст.
 */
.desc-line {
  display: block;
  width: 0;
  min-width: 100%;
  padding: 0 8px;
  line-height: 16px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* Обязательность — красной звёздочкой, как в Swagger UI: слово занимало строку */
.required {
  margin-left: 4px;
  color: var(--danger);
  font-weight: 600;
}
.content-type {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}
.content-type-name {
  color: var(--muted);
  font: 11px/1.5 var(--font-mono);
}
/* Дерево схемы — отдельной строкой под бейджем Content-Type, а не в его flex-строке */
.content-schema {
  flex: 1 0 100%;
  min-width: 0;
}
.response {
  margin-bottom: 14px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
}
.response-types {
  margin-left: auto;
  color: var(--muted);
  font: 11px var(--font-mono);
  overflow-wrap: anywhere;
}
.docs-section > summary {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
}
.docs-section:not([open]) > summary { margin-bottom: 0; }
.docs-section > summary::before,
.response-head::before {
  content: '';
  width: 6px;
  height: 6px;
  flex: none;
  border: solid var(--muted);
  border-width: 1.5px 1.5px 0 0;
  transform: rotate(45deg);
}
.docs-section[open] > summary::before,
.response[open] > summary::before { transform: rotate(135deg); }
.response-head {
  display: flex;
  flex-wrap: wrap;
  cursor: pointer;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.status-pill {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font: 600 11px/1.6 var(--font-mono);
}
.status-pill--ok {
  border-color: var(--success);
  color: var(--success);
}
.status-pill--redirect {
  border-color: var(--accent);
  color: var(--accent);
}
.status-pill--client {
  border-color: var(--warning);
  color: var(--warning);
}
.status-pill--server {
  border-color: var(--danger);
  color: var(--danger);
}
.status-pill--other {
  color: var(--muted);
}
.response-head .response-text {
  margin: 0;
}
.response-text {
  margin: 2px 0;
  font-size: 12px;
  word-break: break-word;
}
.response .content-type {
  margin-top: 8px;
}
.response .content-type + .content-type {
  margin-top: 10px;
}
.example {
  flex: 1 0 100%;
  min-width: 0;
  margin-top: 6px;
  font-size: 12px;
}
/* Пример — тихий раскрывающийся блок: рамка остаётся только у карточки ответа */
.example summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: max-content;
  padding: 4px 2px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  list-style: none;
  cursor: pointer;
  user-select: none;
}
.example summary::-webkit-details-marker {
  display: none;
}
.example-caret {
  width: 12px;
  height: 12px;
  flex: none;
  color: var(--accent);
}
.example[open] .example-caret {
  transform: rotate(180deg);
}
.example summary:hover,
.example[open] summary {
  color: var(--text);
}
.example-content {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-top: 4px;
  padding: 10px;
  border-radius: 6px;
  background: var(--panel);
}
.copy-example {
  padding: 4px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--accent);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.copy-example:hover {
  background: var(--hover);
}
.copy-example--done {
  color: var(--success);
}
.example pre {
  width: 100%;
  margin: 0;
  padding: 0;
  max-height: 240px;
  overflow: auto;
  border: 0;
  background: transparent;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
