<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue';
import {
  parameterExampleValue, resolveDocumentedObject, schemaSummary,
  type EndpointEntry, type OpenApiSpec, type ResolvedParameter, type SchemaObject,
} from '@vladkutnyakov/qapi-core';
import type { HostStorage } from '@vladkutnyakov/qapi-plugin-sdk';
import { renderMarkdown } from '@vladkutnyakov/qapi-plugin-sdk/helpers';
import { t, type MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import {
  requestEnvironment, overviewMedia, useOperationCopy, useOperationData,
  type OverviewMedia,
} from '@vladkutnyakov/qapi-plugin-sdk/vue';
import { buildRequestSample, formatExampleValue, highlightJson } from './overview-sample';
import FieldTable from './FieldTable.vue';
import SchemaFieldTable from './SchemaFieldTable.vue';
import { schemaEnumValues, schemaIsComplex, schemaLinkName, type FieldRow } from './schema-fields';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  endpoint: EndpointEntry;
  spec: OpenApiSpec | null;
  active: boolean;
  writeText: (text: string) => Promise<void>;
  storage?: HostStorage;
  openSchema?: (name: string) => void;
}>();
const { copied, copy } = useOperationCopy((text) => props.writeText(text));
const { orderedParameters, overviewRequestBody, overviewContentTypes } = useOperationData(props);
const environment = inject(requestEnvironment, null);
const serverUrl = computed(() => environment?.selectedServer.value || props.spec?.servers?.[0]?.url || '');

const SPLIT_KEY = 'openapi-parser:overview-split';
const DEFAULT_SHARE = 50;
const MIN_SHARE = 40;
const MAX_SHARE = 60;

function readShare(): number {
  const raw = Number(props.storage?.get(SPLIT_KEY));
  return Number.isFinite(raw) && raw > 0 ? Math.min(MAX_SHARE, Math.max(MIN_SHARE, raw)) : DEFAULT_SHARE;
}

const share = ref(readShare());
const columns = ref<HTMLElement | null>(null);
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

function parameterRow(p: ResolvedParameter, example: string | undefined): FieldRow {
  const schemaName = p.schema && props.spec ? schemaLinkName(p.schema, props.spec) : undefined;
  return {
    key: `${p.in}:${p.name}`,
    name: p.name,
    required: p.required,
    service: false,
    type: schemaSummary(p.schema, props.spec ?? {}),
    ...(schemaName ? { schemaName } : {}),
    enumValues: p.schema ? schemaEnumValues(p.schema, props.spec ?? {}) : [],
    ...(example !== undefined && !(p.schema && schemaIsComplex(p.schema, props.spec ?? {}))
      ? { example: example === '' ? '""' : example }
      : {}),
    ...(p.description ? { description: p.description } : {}),
    children: [],
  };
}

const parameterSections = computed(() => parameterGroups.value.map(group => ({
  ...group,
  rows: group.params.map((p, index) => parameterRow(p, group.examples?.[index])),
})));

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
const selectedStatus = ref('');
const requestMode = ref<'schema' | 'example' | 'curl'>('schema');
const responseMode = ref<'schema' | 'example'>('schema');

watch(() => [props.endpoint?.id, props.spec] as const, () => {
  selectedStatus.value = defaultStatus.value;
  requestMode.value = 'schema';
  responseMode.value = 'schema';
}, { immediate: true });

const selectedResponse = computed(() =>
  overviewResponses.value.find(item => item.status === selectedStatus.value) ?? overviewResponses.value[0],
);
const responseHasMedia = computed(() => (selectedResponse.value?.media.length ?? 0) > 0);
const responseHasSchemaContent = computed(() => responseHasMedia.value || Boolean(selectedResponse.value?.unresolvedRef));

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
const responseMedia = computed(() => pickSampleMedia(selectedResponse.value?.media ?? []));
const requestSample = computed(() => buildRequestSample({
  method: props.endpoint.method,
  path: props.endpoint.path,
  serverUrl: serverUrl.value,
  parameters: orderedParameters.value,
  spec: props.spec,
  body: requestBody.value,
  acceptedType: responseMedia.value?.type,
}));
const requestExampleText = computed(() => requestSample.value.bodyText);
const hasRequestExample = computed(() => requestExampleText.value !== null);
const requestTokens = computed(() => (requestExampleText.value !== null ? highlightJson(requestExampleText.value) : []));
const requestCopyText = computed(() => (
  requestMode.value === 'curl' ? requestSample.value.curl : requestExampleText.value ?? ''
));
const requestCopyKey = computed(() => `overview-request:${requestMode.value}`);
const responseExampleText = computed(() => (
  responseMedia.value ? formatExampleValue(responseMedia.value.exampleValue, responseMedia.value.type) : null
));
const responseTokens = computed(() => (responseExampleText.value !== null ? highlightJson(responseExampleText.value) : []));
const responseCopyKey = computed(() => `overview-response:${selectedStatus.value}:${responseMode.value}`);
const requestEmpty = computed(
  () => !orderedParameters.value.length && !overviewContentTypes.value.length && !bodyUnresolved.value,
);

function copyRequest() {
  void copy(requestCopyText.value, requestCopyKey.value);
}

function copyResponse() {
  if (responseExampleText.value !== null) void copy(responseExampleText.value, responseCopyKey.value);
}

function schemaTitle(schema: SchemaObject | boolean): string {
  return typeof schema === 'boolean' ? String(schema) : schemaSummary(schema, props.spec ?? {});
}

function openLinkedSchema(name: string) {
  props.openSchema?.(name);
}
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
      <section class="overview-request" :aria-label="t('docs.requestSample')">
        <div class="pane-head">
          <h2>{{ t('docs.requestSample') }}</h2>
          <div class="view-switch" role="group" :aria-label="t('docs.views')">
            <button
              class="view-tab"
              :class="{ 'view-tab--active': requestMode === 'schema' }"
              type="button"
              :aria-pressed="requestMode === 'schema'"
              @click="requestMode = 'schema'"
            >{{ t('docs.schema') }}</button>
            <button
              v-if="hasRequestExample"
              class="view-tab"
              :class="{ 'view-tab--active': requestMode === 'example' }"
              type="button"
              :aria-pressed="requestMode === 'example'"
              @click="requestMode = 'example'"
            >{{ t('docs.example') }}</button>
            <button
              class="view-tab"
              :class="{ 'view-tab--active': requestMode === 'curl' }"
              type="button"
              :aria-pressed="requestMode === 'curl'"
              @click="requestMode = 'curl'"
            >{{ t('docs.curl') }}</button>
          </div>
        </div>

        <div class="pane-body">
          <template v-if="requestMode === 'schema'">
            <details
              v-for="group in parameterSections"
              :key="`${endpoint.id}:${group.in}`"
              class="schema-block"
              open
            >
              <summary>{{ group.title }}</summary>
              <FieldTable :rows="group.rows" @open-schema="openLinkedSchema" />
            </details>

            <p v-if="bodyUnresolved" class="hint">
              {{ t('docs.schemaUnresolved') }} <code>{{ bodyRef }}</code>
            </p>

            <details
              v-for="media in overviewContentTypes"
              :key="`body:${media.type}`"
              class="schema-block"
              open
            >
              <summary>
                {{ t('docs.requestBody')
                }}<span v-if="overviewRequestBody?.required" class="section-meta"> · {{ t('docs.required') }}</span>
                <small>{{ media.type }}</small>
              </summary>
              <SchemaFieldTable
                v-if="media.schema !== undefined"
                :schema="media.schema"
                :spec="spec ?? {}"
                :example="media.exampleValue"
                @open-schema="openLinkedSchema"
              />
              <p v-else class="hint">{{ t('docs.schemaMissing') }}</p>
            </details>

            <p v-if="requestEmpty" class="empty-state">{{ t('docs.emptyRequest') }}</p>
          </template>

          <template v-else-if="requestMode === 'example'">
            <div class="sample-head">
              <h3 class="sample-title">{{ t('docs.requestBody') }}</h3>
              <button
                v-if="hasRequestExample"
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
            <pre v-if="requestExampleText !== null" class="sample-pre"><code><span v-for="(token, index) in requestTokens" :key="index" :class="token.cls">{{ token.text }}</span></code></pre>
            <p v-else class="hint">{{ t('docs.noExample') }}</p>
          </template>

          <template v-else>
            <div class="sample-head">
              <h3 class="sample-title">{{ t('docs.curl') }}</h3>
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
            <pre class="sample-pre"><code>{{ requestSample.curl }}</code></pre>
          </template>
        </div>
      </section>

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

      <section class="overview-response" :aria-label="t('docs.responseTitle')">
        <div class="pane-head">
          <h2>{{ t('docs.responseTitle') }}</h2>
          <div v-if="responseHasSchemaContent" class="view-switch" role="group" :aria-label="t('docs.views')">
            <button
              class="view-tab"
              :class="{ 'view-tab--active': responseMode === 'schema' }"
              type="button"
              :aria-pressed="responseMode === 'schema'"
              @click="responseMode = 'schema'"
            >{{ t('docs.schema') }}</button>
            <button
              v-if="responseHasMedia"
              class="view-tab"
              :class="{ 'view-tab--active': responseMode === 'example' }"
              type="button"
              :aria-pressed="responseMode === 'example'"
              @click="responseMode = 'example'"
            >{{ t('docs.example') }}</button>
          </div>
        </div>

        <div class="pane-body">
          <template v-if="overviewResponses.length">
            <div class="status-tabs" role="group" :aria-label="t('docs.responses')">
              <button
                v-for="r in overviewResponses"
                :key="r.status"
                class="status-tab"
                :class="`status-tab--${r.tone}`"
                type="button"
                :aria-pressed="r.status === selectedStatus"
                :title="r.description"
                @click="selectedStatus = r.status"
              >{{ r.status }}</button>
            </div>

            <p
              v-if="selectedResponse?.description"
              class="response-description"
              v-html="renderMarkdown(selectedResponse.description)"
            ></p>

            <template v-if="selectedResponse">
              <p v-if="selectedResponse.unresolvedRef" class="hint">
                {{ t('docs.schemaUnresolved') }} <code>{{ selectedResponse.unresolvedRef }}</code>
              </p>

              <template v-else-if="responseHasSchemaContent">
                <template v-if="responseMode === 'schema'">
                  <details
                    v-for="media in selectedResponse.media"
                    :key="`${selectedResponse.status}:${media.type}`"
                    class="schema-block"
                    open
                  >
                    <summary>
                      {{ media.schema !== undefined ? schemaTitle(media.schema) : t('docs.schema') }}
                      <small>{{ media.type }}</small>
                    </summary>
                    <SchemaFieldTable
                      v-if="media.schema !== undefined"
                      :schema="media.schema"
                      :spec="spec ?? {}"
                      :example="media.exampleValue"
                      @open-schema="openLinkedSchema"
                    />
                    <p v-else class="hint">{{ t('docs.schemaMissing') }}</p>
                  </details>
                </template>

                <template v-else>
                  <div class="sample-head">
                    <h3 class="sample-title">{{ t('docs.example') }}</h3>
                    <button
                      v-if="responseExampleText !== null"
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
                  <pre v-if="responseExampleText !== null" class="sample-pre"><code><span v-for="(token, index) in responseTokens" :key="index" :class="token.cls">{{ token.text }}</span></code></pre>
                  <p v-else class="hint">{{ t('docs.noExample') }}</p>
                </template>
              </template>

              <p v-else class="empty-state">{{ t('docs.noContentStatus', { status: selectedResponse.status }) }}</p>
            </template>
          </template>

          <p v-else class="empty-state">{{ t('docs.noResponses') }}</p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped src="@vladkutnyakov/qapi-plugin-sdk/operation-pane.css"></style>
<style scoped>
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
  container-name: overview-shell;
}
.overview-head {
  flex: none;
}
.overview-columns {
  display: grid;
  grid-template-columns: clamp(345px, var(--overview-share), calc(100% - 355px)) 12px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  margin-top: 20px;
}
.overview-request,
.overview-response {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-width: thin;
  padding: 0 10px 12px 0;
  container-type: inline-size;
  container-name: field-pane;
}
.overview-response {
  padding: 0 10px 12px;
}
.pane-head {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 12px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}
.pane-head h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.3;
}
.view-switch {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.view-tab {
  padding: 6px 12px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font: 12px var(--font-ui);
  cursor: pointer;
}
.view-tab:hover {
  background: var(--hover);
  color: var(--text);
}
.view-tab--active {
  background: var(--selected);
  color: var(--accent);
  font-weight: 600;
}
.pane-body {
  padding-top: 16px;
}
.schema-block {
  margin-top: 20px;
}
.schema-block:first-child {
  margin-top: 0;
}
.schema-block > summary {
  margin-bottom: 10px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
}
.schema-block > summary::marker {
  color: var(--muted);
}
.schema-block > summary small {
  float: right;
  margin-left: 10px;
  color: var(--muted);
  font: 400 11px/1.6 var(--font-mono);
}
.schema-block:not([open]) > summary {
  margin-bottom: 0;
}
.section-meta {
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
}
.hint {
  margin: 10px 0;
}
.empty-state {
  margin: 18px 0 0;
  padding: 24px 12px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}
.status-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}
.status-tab {
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font: 600 12px/1.5 var(--font-mono);
  cursor: pointer;
}
.status-tab:hover {
  background: var(--hover);
}
.status-tab--ok {
  color: var(--success);
}
.status-tab--redirect {
  color: var(--accent);
}
.status-tab--client {
  color: var(--warning);
}
.status-tab--server {
  color: var(--danger);
}
.status-tab--other {
  color: var(--muted);
}
.status-tab[aria-pressed='true'] {
  border-color: currentColor;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.response-description {
  margin: 12px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
  word-break: break-word;
}
.response-description :deep(p) {
  margin: 4px 0;
}
.response-description :deep(a) {
  color: var(--accent);
}
.response-description :deep(code) {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--panel);
  font-size: 11px;
}
.sample-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.sample-title {
  margin: 0 auto 0 0;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}
.sample-copy {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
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
.description {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text);
  word-break: break-word;
}
/* markdown приходит готовой разметкой — стилизуем её теги только здесь */
.description :deep(p) {
  margin: 4px 0;
}
.description :deep(a) {
  color: var(--accent);
}
.description :deep(code) {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--panel);
  font-family: var(--font-mono);
  font-size: 11px;
}
.description :deep(pre) {
  margin: 6px 0;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: auto;
  font-size: 12px;
}
@container overview-shell (max-width: 900px) {
  .overview-columns {
    display: block;
    overflow: auto;
    margin-top: 16px;
  }
  .overview-grip {
    display: none;
  }
  .overview-request,
  .overview-response {
    overflow: visible;
    padding: 0;
  }
  .overview-response {
    margin-top: 20px;
    padding: 20px 10px 0 0;
    border-top: 1px solid var(--border);
  }
  .pane-head {
    position: static;
    background: transparent;
  }
}
</style>
