<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import {
  buildQueryString,
  collectParameters,
  mediaExampleValue,
  parameterExampleValue,
  renderMarkdown,
  resolveDocumentedObject,
  schemaSummary,
  substitutePath,
  type EndpointEntry,
  type ExampleObject,
  type GeneratedBlock,
  type MediaTypeObject,
  type OpenApiSpec,
  type SchemaObject,
} from '@openapi-parser/core';
import { getHost, hostStorage, type HostRequestResult } from '../host';
import { t } from '../i18n';
import { getRequestMemory, setRequestMemory } from '../composables/useRequestMemory';
import type { MessageKey } from '../i18n/types';
import SchemaTree from './SchemaTree.vue';
import TypeOutput from './TypeOutput.vue';
import RequestJsonEditor from './RequestJsonEditor.vue';
import RequestSession from './RequestSession.vue';
import SchemaPanel from './SchemaPanel.vue';

const props = defineProps<{
  spec: OpenApiSpec | null;
  entry: EndpointEntry | null;
  blocks: GeneratedBlock[];
  sessionSource?: string;
}>();

// Один раз на setup: без метода в хосте (панель VSCode) Try it не рисуется вовсе.
const send = getHost().sendRequest;

// Три задачи экрана разведены по режимам. Явный выбор живёт только в памяти — не в
// URL и не в хранилище: свежая загрузка всегда открывает «Обзор».
type Mode = 'overview' | 'types' | 'request';
const mode = ref<Mode>('overview');
// Вывод типов монтируется при первом открытии и дальше не уничтожается: иначе при
// переключении режимов терялись бы прокрутка, свёрнутые типы и сравнение операции.
const typesVisited = ref(false);
watch(mode, (m) => {
  if (m === 'types') typesVisited.value = true;
});

const parameters = computed(() =>
  props.entry && props.spec ? collectParameters(props.entry, props.spec) : [],
);

/** Порядок групп как в спецификации; пустых групп не бывает — рисуем плоский список. */
const GROUP_ORDER: Record<string, number> = { path: 0, query: 1, header: 2, cookie: 3 };
const orderedParameters = computed(() =>
  [...parameters.value].sort((a, b) => (GROUP_ORDER[a.in] ?? 4) - (GROUP_ORDER[b.in] ?? 4)),
);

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
  return [...groups].map(([in_, params]) => ({
    in: in_,
    title: PARAM_GROUPS[in_] ? t(PARAM_GROUPS[in_]) : in_,
    params,
  }));
});

const responses = computed(() => Object.entries(props.entry?.operation.responses ?? {}));
const serverUrl = computed(() => props.spec?.servers?.[0]?.url);
const endpointUrl = computed(() => `${serverUrl.value ?? ''}${props.entry?.path ?? ''}`);

const SCHEMA_PANEL_KEY = 'openapi-parser:schema-panel-open';
const schemaPanelOpen = ref(hostStorage.get(SCHEMA_PANEL_KEY) !== '0');
const hasSchemas = computed(() => Object.keys(props.spec?.components?.schemas ?? {}).length > 0);

function setSchemaPanel(open: boolean) {
  schemaPanelOpen.value = open;
  hostStorage.set(SCHEMA_PANEL_KEY, open ? '1' : '0');
}

// Обзор и форма берут тело из одного разрешённого описания: ссылка на requestBody
// не должна оставлять форму без Content-Type и без схемы для черновика.
const overviewRequestBody = computed(() =>
  props.spec ? resolveDocumentedObject(props.entry?.operation.requestBody, props.spec) : undefined,
);
const bodyRef = computed(() => props.entry?.operation.requestBody?.$ref);
const bodyUnresolved = computed(() => Boolean(bodyRef.value) && !overviewRequestBody.value);

interface OverviewMedia {
  type: string;
  /** undefined — схемы нет вовсе; `false` — валидная схема, поэтому сравниваем с undefined */
  schema?: SchemaObject | boolean;
  example?: unknown;
  examples?: Record<string, ExampleObject>;
  /** Готовый пример для показа: example/examples медиатипа, иначе черновик по схеме */
  exampleValue?: unknown;
}

function overviewMedia(
  content: Record<string, MediaTypeObject> | undefined,
  spec: OpenApiSpec | null,
): OverviewMedia[] {
  return Object.entries(content ?? {}).map(([type, media]) => {
    const schema = media.schema;
    const normalizedSchema =
      typeof schema === 'boolean' || (typeof schema === 'object' && schema !== null && !Array.isArray(schema))
        ? schema
        : undefined;
    return {
      type,
      schema: normalizedSchema,
      example: media.example,
      examples: media.examples,
      exampleValue: mediaExampleValue(
        { schema: normalizedSchema, example: media.example, examples: media.examples },
        spec ?? {},
      ),
    };
  });
}

const overviewContentTypes = computed(() => overviewMedia(overviewRequestBody.value?.content, props.spec));

function statusTone(status: string): 'ok' | 'redirect' | 'client' | 'server' | 'other' {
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

const overviewEmpty = computed(
  () =>
    !props.entry?.operation.description &&
    !orderedParameters.value.length &&
    !overviewContentTypes.value.length &&
    !bodyUnresolved.value &&
    !responses.value.length,
);

const values = ref<Record<string, string>>({});
/** Ручные правки тела по Content-Type: переключение формата и вкладки их не затирает. */
const drafts = reactive(new Map<string, string>());
const contentType = ref('');

const selectedMedia = computed(() =>
  overviewContentTypes.value.find((item) => item.type === contentType.value),
);
/** Формат без параметров: `application/json; charset=utf-8` — тоже JSON. */
const bodyFormat = computed(() => contentType.value.split(';')[0].trim().toLowerCase());
const jsonBody = computed(() => bodyFormat.value === 'application/json' || bodyFormat.value.endsWith('+json'));
const sending = ref(false);
const result = ref<HostRequestResult | null>(null);
/** Ключ того, что сейчас показано как скопированное: путь, тело, пример. */
const copied = ref<string | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

/** Начальные значения формы из примеров спеки: параметр заполняется, только если пример задан. */
function exampleValues(spec: OpenApiSpec | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!spec) return out;
  for (const p of parameters.value) {
    const example = parameterExampleValue(p, spec);
    if (example !== undefined && example !== '') out[`${p.in}:${p.name}`] = example;
  }
  return out;
}

function restoreState(spec: OpenApiSpec | null, id: string | undefined) {
  const saved = getRequestMemory(spec, id);
  values.value = saved ? { ...saved.values } : exampleValues(spec);
  drafts.clear();
  if (saved) for (const [key, value] of saved.drafts) drafts.set(key, value);
  const savedType = saved?.contentType;
  contentType.value =
    savedType && overviewContentTypes.value.some((m) => m.type === savedType)
      ? savedType
      : (overviewContentTypes.value[0]?.type ?? '');
  result.value = saved?.result ?? null;
  copied.value = null;
  clearTimeout(copiedTimer);
}

function saveState(spec: OpenApiSpec | null, id: string | undefined) {
  if (!spec || !id) return;
  setRequestMemory(spec, id, {
    values: { ...values.value },
    drafts: new Map(drafts),
    contentType: contentType.value,
    result: result.value,
  });
}

/**
 * Черновик тела для выбранного формата: example/examples медиатипа или пример
 * структуры по схеме для JSON и text/plain; остальные форматы (multipart, binary,
 * form-urlencoded) — только ручной ввод, подменять их JSON под чужим заголовком нельзя.
 */
function draftBody(): string {
  const value = mediaExampleValue(selectedMedia.value, props.spec ?? {});
  if (value === undefined) return '';
  if (jsonBody.value) return JSON.stringify(value, null, 2);
  if (
    bodyFormat.value === 'text/plain' &&
    (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
  ) {
    return String(value);
  }
  return '';
}

/**
 * Тело запроса: сохранённая правка приоритетнее, а черновик строится лениво и только
 * на активной вкладке — форма монтируется один раз на эндпоинт, а не на каждый кадр.
 */
const bodyText = computed<string>({
  get() {
    const stored = drafts.get(contentType.value);
    if (stored !== undefined) return stored;
    if (mode.value !== 'request' || !send || !serverUrl.value || !props.entry) return '';
    const method = props.entry.method;
    if (method === 'GET' || method === 'HEAD') return '';
    return draftBody();
  },
  set(value: string) {
    drafts.set(contentType.value, value);
  },
});

// Форма относится к эндпоинту: чужие значения при смене выбора отправлялись бы молча.
// Перед сменой запоминаем введённое и последний ответ — при возврате на эндпоинт
// форма и результат восстанавливаются (в памяти до перезагрузки страницы).
watch(
  [() => props.entry?.id, () => props.spec],
  ([id, spec], previous) => {
    const oldId = previous?.[0];
    const oldSpec = previous?.[1];
    if (oldId && oldSpec) saveState(oldSpec, oldId);
    restoreState(spec, id);
  },
  { immediate: true },
);

onBeforeUnmount(() => clearTimeout(copiedTimer));

const formattedBody = computed(() => {
  const r = result.value;
  if (!r?.ok) return '';
  try {
    return JSON.stringify(JSON.parse(r.body), null, 2);
  } catch {
    return r.body;
  }
});

const responseHeaders = computed(() => {
  const r = result.value;
  return r?.ok ? Object.entries(r.headers).map(([name, value]) => `${name}: ${value}`) : [];
});

// Ключ вычисляется в рантайме, поэтому вариативный кортеж t() здесь не работает —
// тот же приём приведения, что в useSpec.
const translate = t as (key: MessageKey, params?: Record<string, string | number>) => string;
const errorText = computed(() => {
  const r = result.value;
  return r && !r.ok ? translate(`error.${r.code}` as MessageKey, r.params) : '';
});

function valuesOf(group: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of orderedParameters.value) {
    if (p.in !== group) continue;
    const value = values.value[`${group}:${p.name}`] ?? '';
    // пустое значение не отправляем: за него спрашивать бэкенд незачем
    if (value) out[p.name] = value;
  }
  return out;
}

/**
 * Shift+Enter отправляет запрос из любого поля формы: в textarea это сочетание иначе
 * вставило бы перенос, и до кнопки пришлось бы дотягиваться мышью.
 */
function onFormKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  if (!event.repeat) void sendRequest();
}

async function sendRequest() {
  if (!props.entry || !serverUrl.value || !send || sending.value) return;
  const targetId = props.entry.id;
  const method = props.entry.method;
  const withBody = method !== 'GET' && method !== 'HEAD' && bodyText.value !== '';
  const headers = valuesOf('header');
  if (withBody && contentType.value) headers['content-type'] = contentType.value;

  sending.value = true;
  result.value = null;
  try {
    const response = await send(
      {
        url:
          serverUrl.value +
          substitutePath(props.entry.path, valuesOf('path')) +
          buildQueryString(valuesOf('query')),
        method,
        headers,
        body: withBody ? bodyText.value : undefined,
      },
      props.sessionSource,
    );
    // пока запрос летел, пользователь мог переключить эндпоинт — чужой ответ не показываем
    if (props.entry?.id === targetId) result.value = response;
  } finally {
    sending.value = false;
  }
}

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

async function copy(text: string, key: string) {
  await getHost().copyText(text);
  copied.value = key;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copied.value = null), 1500);
}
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
          <button v-if="send" class="try-btn" type="button" @click="mode = 'request'">
            {{ t('docs.tryIt') }}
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
          class="mode"
          :class="{ 'mode--active': mode === 'overview' }"
          type="button"
          :aria-pressed="mode === 'overview'"
          @click="mode = 'overview'"
        >
          {{ t('docs.overview') }}
        </button>
        <button
          class="mode"
          :class="{ 'mode--active': mode === 'types' }"
          type="button"
          :aria-pressed="mode === 'types'"
          @click="mode = 'types'"
        >
          {{ t('docs.types') }}
        </button>
        <!-- Кнопка запроса есть только там, где оболочка умеет отправлять запрос -->
        <button
          v-if="send"
          class="mode"
          :class="{ 'mode--active': mode === 'request' }"
          type="button"
          :aria-pressed="mode === 'request'"
          @click="mode = 'request'"
        >
          {{ t('request.title') }}
        </button>
        <button
          v-if="mode === 'overview' && hasSchemas"
          class="mode mode--end"
          :class="{ 'mode--active': schemaPanelOpen }"
          type="button"
          :aria-pressed="schemaPanelOpen"
          @click="setSchemaPanel(!schemaPanelOpen)"
        >
          {{ t('docs.schemas') }}
        </button>
      </div>

      <div v-show="mode === 'overview'" class="overview-layout">
        <div class="pane">
          <div class="pane-inner">
          <!-- description из спеки — чужой текст; HTML в нём экранирован рендерером -->
          <div
            v-if="entry.operation.description"
            class="description"
            v-html="renderMarkdown(entry.operation.description)"
          ></div>

          <section v-for="group in parameterGroups" :key="group.in" class="docs-section">
            <h3>{{ group.title }}</h3>
            <!-- Своя полоса прокрутки: широкая таблица не должна тянуть за собой всю панель -->
            <div class="table-wrap">
              <table class="table">
                <thead>
                  <tr>
                    <th>{{ t('docs.columnName') }}</th>
                    <th>{{ t('docs.columnType') }}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="p in group.params" :key="`${p.in}:${p.name}`">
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
          </section>

          <section v-if="overviewContentTypes.length || bodyUnresolved" class="docs-section">
            <h3>
              {{ t('docs.requestBody')
              }}<span v-if="overviewRequestBody?.required" class="section-meta">
                · {{ t('docs.required') }}</span
              >
            </h3>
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
              <div v-if="mode === 'overview' && spec" class="content-schema">
                <SchemaTree
                  v-if="media.schema !== undefined"
                  :key="`${entry.id}:body:${media.type}`"
                  :schema="media.schema"
                  :spec="spec"
                />
                <p v-else class="hint">{{ t('docs.schemaMissing') }}</p>
              </div>
              <details v-if="media.exampleValue !== undefined" class="example">
                <summary>{{ t('docs.example') }}</summary>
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
          </section>

          <section v-if="overviewResponses.length" class="docs-section">
            <h3>{{ t('docs.responses') }}</h3>
            <div v-for="r in overviewResponses" :key="r.status" class="response">
              <div class="response-head">
                <span class="status-pill" :class="`status-pill--${r.tone}`">{{ r.status }}</span>
                <!-- description ответа приходит из спеки и не переводится -->
                <div v-if="r.description" class="response-text" v-html="renderMarkdown(r.description)"></div>
              </div>
              <p v-if="r.unresolvedRef" class="hint">
                {{ t('docs.schemaUnresolved') }} <code>{{ r.unresolvedRef }}</code>
              </p>
              <div
                v-for="media in r.media"
                :key="`${r.status}:${media.type}`"
                class="content-type"
              >
                <span class="content-type-name">{{ media.type }}</span>
                <div v-if="mode === 'overview' && spec" class="content-schema">
                  <SchemaTree
                    v-if="media.schema !== undefined"
                    :key="`${entry.id}:${r.status}:${media.type}`"
                    :schema="media.schema"
                    :spec="spec"
                  />
                  <p v-else class="hint">{{ t('docs.schemaMissing') }}</p>
                </div>
                <details v-if="media.exampleValue !== undefined" class="example">
                  <summary>{{ t('docs.example') }}</summary>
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
            </div>
          </section>

          <p v-if="overviewEmpty" class="muted">{{ t('docs.emptyOverview') }}</p>
          </div>
        </div>
        <SchemaPanel v-if="schemaPanelOpen && hasSchemas && spec" :spec="spec" @close="setSchemaPanel(false)" />
      </div>

      <div v-show="mode === 'request'" class="pane">
        <div class="pane-inner pane-inner--form" @keydown="onFormKeydown">
          <section v-if="serverUrl" class="docs-section">
            <RequestSession v-if="sessionSource" :key="sessionSource" :source="sessionSource" />
            <div v-for="p in orderedParameters" :key="`f-${p.in}:${p.name}`" class="field">
              <label>
                <span class="field-name">{{ p.in }} · {{ p.name }}</span>
                <input
                  v-model="values[`${p.in}:${p.name}`]"
                  type="text"
                  :placeholder="p.name"
                  :required="p.required"
                />
              </label>
            </div>
            <div v-if="overviewContentTypes.length" class="field">
              <label>
                <span class="field-name">{{ t('request.contentType') }}</span>
                <select v-model="contentType">
                  <option v-for="media in overviewContentTypes" :key="media.type" :value="media.type">
                    {{ media.type }}
                  </option>
                </select>
              </label>
            </div>
            <div v-if="overviewContentTypes.length" class="field field--body">
              <!--
                JSON-формат получает редактор с подсветкой и подсказками по схеме,
                остальные — прежнее поле ввода. Ключ закрывает старые подсказки при
                смене эндпоинта или типа тела.
              -->
              <RequestJsonEditor
                v-if="jsonBody && mode === 'request'"
                :key="`${entry.id}:${contentType}`"
                v-model="bodyText"
                :schema="selectedMedia?.schema"
                :spec="spec"
              />
              <label v-else-if="!jsonBody">
                <span class="field-name">{{ t('request.body') }}</span>
                <textarea v-model="bodyText" rows="6" spellcheck="false"></textarea>
              </label>
            </div>
            <button
              class="send"
              type="button"
              :title="t('request.sendTitle')"
              aria-keyshortcuts="Shift+Enter"
              :disabled="sending"
              @click="sendRequest"
            >
              {{ sending ? t('request.sending') : t('request.send') }}
            </button>

            <div v-if="result" class="result">
              <template v-if="result.ok">
                <div class="result-line">
                  <span class="status" :class="result.status < 400 ? 'status--ok' : 'status--fail'">
                    {{ result.status }} {{ result.statusText }}
                  </span>
                  <span class="muted">{{ t('request.duration') }}: {{ result.durationMs }} ms</span>
                  <button
                    class="btn"
                    type="button"
                    :title="t('request.copyBodyTitle')"
                    @click="copy(formattedBody, 'body')"
                  >
                    {{ copied === 'body' ? t('output.copied') : t('request.copyBody') }}
                  </button>
                </div>
                <details class="resp-headers">
                  <summary>{{ t('request.headers') }}</summary>
                  <pre>{{ responseHeaders.join('\n') }}</pre>
                </details>
                <p v-if="result.truncated" class="hint">{{ t('request.truncated') }}</p>
                <!-- statusText и тело — данные сервера, не переводятся -->
                <pre v-if="formattedBody" class="resp-body">{{ formattedBody }}</pre>
                <p v-else class="hint">{{ t('request.emptyBody') }}</p>
              </template>
              <p v-else class="error">{{ errorText }}</p>
            </div>
          </section>
          <p v-else class="hint">{{ t('request.noServer') }}</p>
        </div>
      </div>

      <TypeOutput
        v-if="typesVisited"
        v-show="mode === 'types'"
        :blocks="blocks"
        embedded
        :active="mode === 'types'"
      />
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
/* Переключатель панели схем — у правого края полосы режимов */
.mode--end {
  margin-left: auto;
}
/* Обзор + панель схем справа: панель не скроллится вместе с обзором */
.overview-layout {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.overview-layout > .pane {
  min-width: 0;
}
.pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
}
/* Мера строки — общая для обзора и формы: на широком окне текст не расползается */
.pane-inner {
  max-width: 960px;
  margin-inline: auto;
  padding: 16px 20px 24px;
}
/* Секции разделяются линией, а не карточкой каждая: описаний и ответов бывает много.
   Поля формы — не секции: линия между ними резала бы одну форму на куски. */
.pane-inner > .docs-section:not(:first-child) {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
}
/*
 * Форма запроса занимает всю высоту панели: тело здесь главное поле, а не шесть
 * строк. flex-цепочка идёт до самого textarea через .field > label.
 */
.pane-inner--form {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}
.pane-inner--form > .docs-section {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.field--body,
.field--body > label {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
/* min-height — низ формы при множестве параметров: ниже него поле не сжимается */
.field--body textarea {
  flex: 1;
  min-height: 120px;
}
.description {
  font-size: 12px;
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
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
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
/* Подписи секций — мелким капсом, как в API reference Kurlo: заметно, но не спорит с контентом */
.docs-section h3 {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.section-meta {
  font-weight: 500;
}
.table-wrap {
  overflow-x: auto;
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
  height: 26px;
  line-height: 16px;
}
.table th {
  padding: 5px 8px;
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
.content-type,
.result-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}
.content-type-name {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
/* Дерево схемы — отдельной строкой под бейджем Content-Type, а не в его flex-строке */
.content-schema {
  flex: 1 0 100%;
  min-width: 0;
}
.response {
  margin-bottom: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
}
.response-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.status-pill {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font: 600 11px/1.6 ui-monospace, Consolas, monospace;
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
/* Тумблер примера — заметная кнопка-пилюля, а не серая подпись: пример легко пропустить */
.example summary {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: max-content;
  padding: 4px 11px 4px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--hover);
  color: var(--text);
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
.example summary::before {
  content: '▸';
  color: var(--accent);
  font-size: 10px;
  line-height: 1;
}
.example[open] summary::before {
  content: '▾';
}
.example summary:hover,
.example[open] summary {
  border-color: var(--accent);
}
.example[open] summary {
  background: var(--selected);
}
.example-content {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  margin-top: 6px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
}
.copy-example {
  padding: 4px 10px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: transparent;
  color: var(--accent);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.copy-example:hover {
  background: var(--selected);
}
.copy-example--done {
  border-color: var(--success);
  color: var(--success);
}
.example pre {
  width: 100%;
  margin: 0;
  padding: 8px;
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
.muted,
.hint {
  color: var(--muted);
  font-size: 12px;
}
.field {
  margin-bottom: 8px;
}
.field span {
  display: block;
  margin-bottom: 3px;
  color: var(--muted);
  font-size: 11px;
}
.field input,
.field select,
.field textarea {
  width: 100%;
  padding: 5px 7px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.field textarea {
  resize: vertical;
}
/* Главная кнопка формы — тот же вид, что у «Загрузить» в шапке: залитая акцентом,
   а не растянутая на всю ширину колонки полоса. */
.send {
  align-self: flex-start;
  padding: 8px 20px;
  border: none;
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.send:disabled {
  opacity: 0.6;
  cursor: default;
}
.result {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.status--ok {
  color: var(--success);
}
.status--fail {
  color: var(--danger);
}
.btn {
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.btn:hover {
  background: var(--hover);
  color: var(--text);
}
.resp-headers {
  margin-top: 6px;
  font-size: 12px;
}
.resp-headers summary {
  color: var(--muted);
  cursor: pointer;
}
.resp-headers pre,
.resp-body {
  margin: 4px 0 0;
  padding: 8px;
  max-height: 320px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
.error {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}
</style>
