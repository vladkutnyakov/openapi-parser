<script setup lang="ts">
import { computed, inject, nextTick, ref, watch } from 'vue';
import { parameterExampleValue, resolveDocumentedObject, schemaSummary, type EndpointEntry, type OpenApiSpec } from '@vladkutnyakov/qapi-core';
import type { HostStorage } from '@vladkutnyakov/qapi-plugin-sdk';
import { renderMarkdown } from '@vladkutnyakov/qapi-plugin-sdk/helpers';
import { t, type MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import {
  requestEnvironment, SchemaTree, overviewMedia, useOperationCopy, useOperationData,
  type OverviewMedia,
} from '@vladkutnyakov/qapi-plugin-sdk/vue';
import { buildRequestSample, formatExampleValue, highlightJson } from './overview-sample';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  endpoint: EndpointEntry;
  spec: OpenApiSpec | null;
  active: boolean;
  writeText: (text: string) => Promise<void>;
  storage?: HostStorage;
}>();
const { copied, copy } = useOperationCopy((text) => props.writeText(text));
const { orderedParameters, overviewRequestBody, overviewContentTypes } = useOperationData(props);
const environment = inject(requestEnvironment, null);
const serverUrl = computed(() => environment?.selectedServer.value || props.spec?.servers?.[0]?.url || '');

const SPLIT_KEY = 'openapi-parser:overview-split';
const DEFAULT_SHARE = 58;
const MIN_SHARE = 42;
const MAX_SHARE = 65;

function readShare(): number {
  const raw = Number(props.storage?.get(SPLIT_KEY));
  return Number.isFinite(raw) && raw > 0 ? Math.min(MAX_SHARE, Math.max(MIN_SHARE, raw)) : DEFAULT_SHARE;
}

const share = ref(readShare());
const columns = ref<HTMLElement | null>(null);
const contract = ref<HTMLElement | null>(null);
let resizePointer: number | null = null;

function setShare(value: number) {
  share.value = Math.round(Math.min(MAX_SHARE, Math.max(MIN_SHARE, value)));
}

function resizeBy(clientX: number) {
  const rect = columns.value?.getBoundingClientRect();
  if (!rect || rect.width === 0) return;
  setShare(((clientX - rect.left) / rect.width) * 100);
}

function startResize(event: PointerEvent) {
  resizePointer = event.pointerId;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function moveResize(event: PointerEvent) {
  if (resizePointer === event.pointerId) resizeBy(event.clientX);
}

function endResize(event: PointerEvent) {
  if (resizePointer !== event.pointerId) return;
  resizePointer = null;
  const target = event.currentTarget as HTMLElement;
  if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
}

function resetShare() {
  setShare(DEFAULT_SHARE);
}

function onGripKey(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  setShare(share.value + (event.key === 'ArrowLeft' ? -2 : 2));
}

watch(share, value => props.storage?.set(SPLIT_KEY, String(value)));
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
const defaultStatus = computed(() => firstSuccess.value?.status ?? overviewResponses.value[0]?.status ?? '');
const sampleMode = ref<'json' | 'curl'>('json');
const selectedStatus = ref('');
const openStatuses = ref(new Set<string>());

function resetSampleState() {
  selectedStatus.value = defaultStatus.value;
  openStatuses.value = new Set(selectedStatus.value ? [selectedStatus.value] : []);
}

watch(() => [props.endpoint?.id, props.spec] as const, resetSampleState, { immediate: true });

function setSelectedStatus(status: string) {
  selectedStatus.value = status;
  openStatuses.value = new Set(openStatuses.value).add(status);
}

async function selectResponse(status: string) {
  setSelectedStatus(status);
  await nextTick();
  const card = Array.from(contract.value?.querySelectorAll<HTMLElement>('.response') ?? [])
    .find(item => item.dataset.status === status);
  card?.scrollIntoView({ block: 'nearest' });
}

function onResponseToggle(status: string, event: Event) {
  const details = event.target as HTMLDetailsElement;
  if (details.open) setSelectedStatus(status);
  else if (openStatuses.value.has(status)) {
    const next = new Set(openStatuses.value);
    next.delete(status);
    openStatuses.value = next;
  }
}

function pickSampleMedia(media: OverviewMedia[]): OverviewMedia | undefined {
  return media.find(item => item.type.toLowerCase().includes('json') && item.exampleValue !== undefined)
    ?? media.find(item => item.exampleValue !== undefined)
    ?? media[0];
}

const requestMedia = computed(() => pickSampleMedia(overviewContentTypes.value));
const requestBody = computed(() => (
  requestMedia.value && requestMedia.value.exampleValue !== undefined
    ? { type: requestMedia.value.type, value: requestMedia.value.exampleValue }
    : null
));
const responseMedia = computed(() => {
  const response = overviewResponses.value.find(item => item.status === selectedStatus.value)
    ?? overviewResponses.value[0];
  return pickSampleMedia(response?.media ?? []);
});
const requestSample = computed(() => buildRequestSample({
  method: props.endpoint.method,
  path: props.endpoint.path,
  serverUrl: serverUrl.value,
  parameters: orderedParameters.value,
  spec: props.spec,
  body: requestBody.value,
  acceptedType: responseMedia.value?.type,
}));
const requestJsonText = computed(() => requestSample.value.bodyText ?? `${props.endpoint.method} ${requestSample.value.url}`);
const requestCopyText = computed(() => sampleMode.value === 'curl' ? requestSample.value.curl : requestJsonText.value);
const requestCopyKey = computed(() => `overview-request:${sampleMode.value}`);
const requestLabel = computed(() => (
  sampleMode.value === 'json' && requestSample.value.bodyText !== null
    ? t('docs.requestBody')
    : t('docs.requestSample')
));
const requestTokens = computed(() => highlightJson(requestJsonText.value));
const responseText = computed(() => (
  responseMedia.value ? formatExampleValue(responseMedia.value.exampleValue, responseMedia.value.type) : null
));
const responseTokens = computed(() => (responseText.value ? highlightJson(responseText.value) : []));
const responseCopyKey = computed(() => `overview-response:${selectedStatus.value}`);

function copyRequest() {
  void copy(requestCopyText.value, requestCopyKey.value);
}

function copyResponse() {
  if (responseText.value) void copy(responseText.value, responseCopyKey.value);
}
const overviewEmpty = computed(
  () =>
    !props.endpoint?.operation.description &&
    !orderedParameters.value.length &&
    !overviewContentTypes.value.length &&
    !bodyUnresolved.value &&
    !responses.value.length,
);

</script>

<template>
  <div class="pane-inner" :style="{ '--overview-share': `${share}%` }">
    <!-- description из спеки — чужой текст; HTML в нём экранирован рендерером -->
    <div
      v-if="endpoint.operation.description"
      class="description overview-head"
      v-html="renderMarkdown(endpoint.operation.description)"
    ></div>

    <div ref="columns" class="overview-columns">
      <div ref="contract" class="overview-contract">
      <details v-for="group in parameterGroups" :key="`${endpoint.id}:${group.in}`" class="docs-section" open>
        <summary>{{ group.title }}</summary>
        <!-- Своя полоса прокрутки: широкая таблица не должна тянуть за собой всю панель -->
        <div class="table-wrap">
          <table class="table" :class="{ 'table--examples': group.examples }">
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
        </div>
      </details>

      <section v-if="overviewResponses.length" class="docs-section">
        <h3>{{ t('docs.responses') }}</h3>
        <details
          v-for="r in overviewResponses"
          :key="`${endpoint.id}:${r.status}`"
          class="response"
          :data-status="r.status"
          :class="{ 'response--selected': r.status === selectedStatus }"
          :open="openStatuses.has(r.status)"
          @toggle="onResponseToggle(r.status, $event)"
        >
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
          </div>
          <p v-if="!r.unresolvedRef && !r.media.length" class="muted">{{ t('docs.noContent') }}</p>
        </details>
      </section>

      <p v-if="overviewEmpty" class="muted">{{ t('docs.emptyOverview') }}</p>
      </div>

      <div
        class="overview-grip"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('docs.resizeOverview')"
        :aria-valuenow="share"
        :aria-valuemin="MIN_SHARE"
        :aria-valuemax="MAX_SHARE"
        tabindex="0"
        @pointerdown="startResize"
        @pointermove="moveResize"
        @pointerup="endResize"
        @pointercancel="endResize"
        @dblclick="resetShare"
        @keydown="onGripKey"
      ></div>

      <aside class="overview-samples" :aria-label="t('docs.samples')">
        <div class="sample-switch" role="group" :aria-label="t('docs.samples')">
          <button
            class="sample-tab"
            :class="{ 'sample-tab--active': sampleMode === 'json' }"
            type="button"
            :aria-pressed="sampleMode === 'json'"
            @click="sampleMode = 'json'"
          >JSON</button>
          <button
            class="sample-tab"
            :class="{ 'sample-tab--active': sampleMode === 'curl' }"
            type="button"
            :aria-pressed="sampleMode === 'curl'"
            @click="sampleMode = 'curl'"
          >cURL</button>
        </div>

        <section class="sample-block">
          <div class="sample-head">
            <h3 class="sample-title">{{ requestLabel }}</h3>
            <button
              class="sample-copy"
              type="button"
              :title="t('docs.copyExample')"
              :aria-label="t('docs.copyExample')"
              @click="copyRequest"
            >
              <svg v-if="copied === requestCopyKey" class="sample-icon sample-icon--ok" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-6" />
              </svg>
              <svg v-else class="sample-icon" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
                <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
              </svg>
            </button>
          </div>
          <pre v-if="sampleMode === 'curl'" class="sample-pre"><code>{{ requestSample.curl }}</code></pre>
          <pre v-else class="sample-pre"><code><span v-for="(token, index) in requestTokens" :key="index" :class="token.cls">{{ token.text }}</span></code></pre>
        </section>

        <section class="sample-block">
          <div class="sample-head">
            <h3 class="sample-title">{{ t('docs.responseSample') }}</h3>
            <div v-if="overviewResponses.length" class="sample-statuses" role="group" :aria-label="t('docs.responses')">
              <button
                v-for="r in overviewResponses"
                :key="r.status"
                class="sample-status"
                :class="`status-pill--${r.tone}`"
                type="button"
                :aria-pressed="r.status === selectedStatus"
                :title="r.description"
                @click="selectResponse(r.status)"
              >{{ r.status }}</button>
            </div>
            <button
              v-if="responseText"
              class="sample-copy"
              type="button"
              :title="t('docs.copyExample')"
              :aria-label="t('docs.copyExample')"
              @click="copyResponse"
            >
              <svg v-if="copied === responseCopyKey" class="sample-icon sample-icon--ok" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-6" />
              </svg>
              <svg v-else class="sample-icon" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
                <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
              </svg>
            </button>
          </div>
          <pre v-if="responseText" class="sample-pre"><code><span v-for="(token, index) in responseTokens" :key="index" :class="token.cls">{{ token.text }}</span></code></pre>
          <p v-else class="hint">{{ t('docs.noExample') }}</p>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped src="@vladkutnyakov/qapi-plugin-sdk/operation-pane.css"></style>
<style scoped>
/* Обзор занимает всю ширину рабочей области, как в мокапе. */
.pane-inner {
  flex: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  max-width: none;
  margin-inline: 0;
  padding: 16px 20px 20px;
  overflow: hidden;
  container-type: inline-size;
}
.overview-head {
  flex: none;
}
.overview-columns {
  display: grid;
  grid-template-columns: minmax(0, var(--overview-share)) 16px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  margin-top: 20px;
}
.overview-contract,
.overview-samples {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-width: thin;
  padding: 0 10px 12px 0;
}
.overview-samples {
  padding: 0 0 12px 10px;
}
.overview-contract > .docs-section:not(:first-child) {
  margin-top: 20px;
  padding-top: 18px;
  border-top: 1px solid var(--border);
}
.overview-contract .table th,
.overview-contract .table td,
.overview-contract .desc-line {
  white-space: normal;
  overflow-wrap: anywhere;
}
.overview-contract .table {
  table-layout: fixed;
}
.overview-contract .table th:nth-child(1),
.overview-contract .table td:nth-child(1) {
  width: 25%;
}
.overview-contract .table th:nth-child(2),
.overview-contract .table td:nth-child(2) {
  width: 40%;
}
.overview-contract .table th:nth-child(3),
.overview-contract .table td:nth-child(3) {
  width: 35%;
}
.overview-contract .table--examples th:nth-child(1),
.overview-contract .table--examples td:nth-child(1) {
  width: 22%;
}
.overview-contract .table--examples th:nth-child(2),
.overview-contract .table--examples td:nth-child(2) {
  width: 34%;
}
.overview-contract .table--examples th:nth-child(3),
.overview-contract .table--examples td:nth-child(3) {
  width: 16%;
}
.overview-contract .table--examples th:nth-child(4),
.overview-contract .table--examples td:nth-child(4) {
  width: 28%;
}
.overview-grip {
  display: grid;
  justify-items: center;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
}
.overview-grip::before {
  content: '';
  width: 1px;
  height: 100%;
  background: var(--border);
}
.overview-grip:hover::before,
.overview-grip:focus-visible::before,
.overview-grip:active::before {
  width: 3px;
  background: var(--accent);
}
.overview-grip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.sample-switch,
.sample-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.sample-switch {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.sample-tab,
.sample-status,
.sample-copy {
  border: 0;
  background: transparent;
  cursor: pointer;
}
.sample-tab {
  padding: 6px 12px;
  border-radius: 5px;
  color: var(--muted);
  font: 12px var(--font-ui);
}
.sample-tab:hover {
  background: var(--hover);
  color: var(--text);
}
.sample-tab--active {
  background: var(--selected);
  color: var(--accent);
  font-weight: 600;
}
.sample-block {
  margin-top: 18px;
}
.sample-head {
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.sample-title {
  margin: 0 auto 0 0;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}
.sample-statuses {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
}
.sample-status {
  padding: 4px 7px;
  border: 1px solid transparent;
  border-radius: 5px;
  font: 600 12px/1.5 var(--font-mono);
}
.sample-status:hover {
  background: var(--hover);
}
.sample-status[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--selected);
}
.sample-copy {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 5px;
  color: var(--muted);
}
.sample-copy:hover {
  background: var(--hover);
  color: var(--text);
}
.sample-icon {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.sample-icon--ok {
  color: var(--success);
  stroke-width: 1.8;
}
.sample-pre {
  margin: 0;
  padding: 14px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg);
  color: var(--text);
  font: 12px/1.6 var(--font-mono);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@container (max-width: 780px) {
  .overview-columns {
    display: block;
    overflow: auto;
  }
  .overview-grip {
    display: none;
  }
  .overview-contract,
  .overview-samples {
    overflow: visible;
    padding: 0;
  }
  .overview-samples {
    margin-top: 22px;
    padding-top: 18px;
    border-top: 1px solid var(--border);
  }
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
.response-text :deep(code) {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--panel);
  font-family: var(--font-mono);
  font-size: 11px;
}
.table code {
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
}
.table td:nth-child(2) {
  color: var(--hl-title);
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
  border-radius: 7px;
}
.table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.table th,
.table td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  vertical-align: middle;
  white-space: nowrap;
}
/* Описание однострочное, полный текст живёт в title */
.table tbody td {
  height: auto;
  line-height: 16px;
}
.table tbody tr:last-child td { border-bottom: none; }
.table th {
  padding: 10px 12px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  font-weight: 400;
}
.desc-line {
  display: block;
  line-height: 16px;
  white-space: nowrap;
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
  margin-bottom: 10px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
}
.response--selected {
  border-color: var(--accent);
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
  padding: 8px 4px;
  cursor: pointer;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 13px;
  font-weight: 400;
}
.status-pill {
  flex: none;
  font: 600 12px/1.6 var(--font-mono);
}
.status-pill--ok {
  color: var(--success);
}
.status-pill--redirect {
  color: var(--accent);
}
.status-pill--client {
  color: var(--warning);
}
.status-pill--server {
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
  margin: 4px 4px 8px;
}
.response .content-type + .content-type {
  margin-top: 10px;
}
</style>
