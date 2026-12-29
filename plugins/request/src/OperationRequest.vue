<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { buildQueryString, mediaExampleValue, parameterExampleValue, substitutePath, type EndpointEntry, type OpenApiSpec } from '@vladkutnyakov/qapi-core';
import type { AuthService, HostBridge, HostRequest, HostRequestResult, HostStorage, RequestAuth as RequestAuthContext } from '@vladkutnyakov/qapi-plugin-sdk';
import { t, type MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { useOperationCopy, useOperationData } from '@vladkutnyakov/qapi-plugin-sdk/vue';
import { getRequestMemory, setRequestMemory } from './useRequestMemory';
import RequestAuth from './RequestAuth.vue';
import RequestDiagnostics from './RequestDiagnostics.vue';
import RequestEnvironment from './RequestEnvironment.vue';
import RequestJsonEditor from './RequestJsonEditor.vue';
import RequestSession from './RequestSession.vue';
import { isAnonymousRequest } from './requestAuth';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  endpoint: EndpointEntry;
  spec: OpenApiSpec | null;
  active: boolean;
  sessionSource?: string;
  getSource: () => string;
  auth: AuthService;
  sendRequest: (request: HostRequest, sessionSource?: string, auth?: RequestAuthContext) => Promise<HostRequestResult>;
  requestSession?: HostBridge['requestSession'];
  storage: HostStorage;
  writeText: (text: string) => Promise<void>;
}>();
const { copied, copy } = useOperationCopy((text) => props.writeText(text));
const { parameters, orderedParameters, overviewContentTypes } = useOperationData(props);
const authSource = computed(() => props.sessionSource || props.getSource() || '');
const servers = computed(() =>
  (props.spec?.servers ?? []).flatMap((server) =>
    typeof server.url === 'string' && server.url
      ? [{ url: server.url, description: server.description }]
      : [],
  ),
);
const serverKey = computed(() => `openapi-parser:request-server:${authSource.value}`);
const selectedServer = ref('');
const serverUrl = computed(() => selectedServer.value || undefined);
watch(
  [servers, authSource],
  () => {
    const urls = servers.value.map((server) => server.url);
    const saved = authSource.value ? props.storage.get(serverKey.value) : null;
    selectedServer.value = saved && urls.includes(saved) ? saved : (urls[0] ?? '');
  },
  { immediate: true },
);
function selectServer(url: string) {
  selectedServer.value = url;
  if (authSource.value) props.storage.set(serverKey.value, url);
}
const anonymous = computed(() => isAnonymousRequest(props.spec, props.endpoint));
const authId = computed(() => props.auth.selection(authSource.value, props.endpoint.id)
  || (anonymous.value ? 'none' : props.auth.selection(authSource.value)) || 'session');
const browserId = computed(() => props.auth.list(authSource.value)
  .find(p => p.id === authId.value && p.providerId === 'browser' && p.available)?.id);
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
const section = ref<'params' | 'body' | 'auth'>('params');
const showHeaders = ref(false);
const requestUrl = computed(() =>
  selectedServer.value + substitutePath(props.endpoint.path, valuesOf('path')) + buildQueryString(valuesOf('query')),
);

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
  showHeaders.value = false;
  section.value = orderedParameters.value.length ? 'params' : contentType.value ? 'body' : 'auth';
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
    if (!props.active || !serverUrl.value || !props.endpoint) return '';
    const method = props.endpoint.method;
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
  [() => props.endpoint?.id, () => props.spec],
  ([id, spec], previous) => {
    const oldId = previous?.[0];
    const oldSpec = previous?.[1];
    if (oldId && oldSpec) saveState(oldSpec, oldId);
    restoreState(spec, id);
  },
  { immediate: true },
);
onBeforeUnmount(() => saveState(props.spec, props.endpoint.id));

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
  if (!props.endpoint || !serverUrl.value || sending.value) return;
  const targetId = props.endpoint.id;
  const targetSpec = props.spec;
  const targetSource = authSource.value;
  const isAnonymous = anonymous.value;
  const method = props.endpoint.method;
  const withBody = method !== 'GET' && method !== 'HEAD' && bodyText.value !== '';
  const headers = valuesOf('header');
  if (withBody && contentType.value) headers['content-type'] = contentType.value;

  sending.value = true;
  result.value = null;
  showHeaders.value = false;
  try {
    const response = await props.sendRequest(
      {
        url: requestUrl.value,
        method,
        headers,
        body: withBody ? bodyText.value : undefined,
      },
      props.sessionSource,
      { source: targetSource, endpoint: targetId, anonymous: isAnonymous },
    );
    // пока запрос летел, пользователь мог переключить эндпоинт — чужой ответ не показываем
    if (props.spec === targetSpec && props.endpoint.id === targetId) result.value = response;
  } finally {
    sending.value = false;
  }
}
</script>

<template>
    <div class="pane-inner pane-inner--form" @keydown="onFormKeydown">
      <section v-if="serverUrl" class="docs-section">
        <RequestEnvironment
          :servers="servers"
          :model-value="selectedServer"
          @update:model-value="selectServer"
        />
        <div class="request-line">
          <span class="method-badge" :data-method="endpoint.method">{{ endpoint.method }}</span>
          <code>{{ requestUrl }}</code>
          <button
            class="btn"
            type="button"
            :title="t('output.copyPathTitle')"
            :aria-label="t('output.copyPathTitle')"
            @click="copy(endpoint.path, 'path')"
          >
            <svg v-if="copied === 'path'" class="copy-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8.5l3 3 6-6" />
            </svg>
            <svg v-else class="copy-icon" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
              <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
            </svg>
          </button>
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
        </div>
        <div class="switches">
          <button v-if="orderedParameters.length" :aria-pressed="section === 'params'" @click="section = 'params'">
            {{ t('request.params') }} · {{ orderedParameters.length }}
          </button>
          <button v-if="overviewContentTypes.length" :aria-pressed="section === 'body'" @click="section = 'body'">
            {{ t('request.body') }}
          </button>
          <button v-if="authSource" :aria-pressed="section === 'auth'" @click="section = 'auth'">
            {{ t('authManager.open') }}
          </button>
        </div>
        <div v-show="section === 'auth'">
        <RequestAuth
          v-if="authSource"
          :source="authSource"
          :endpoint="endpoint"
          :spec="spec"
          :server-url="serverUrl"
          :auth="auth"
        />
        <RequestSession
          v-if="sessionSource && authId === 'session'"
          :key="sessionSource"
          :source="sessionSource"
          :session="requestSession"
          :storage="storage"
        />
        </div>
        <div v-show="section === 'params'">
        <div v-for="p in orderedParameters" :key="`f-${p.in}:${p.name}`" class="field param">
          <label>
            <span class="field-name">{{ p.in }} · {{ p.name }}<b v-if="p.required"> *</b></span>
            <input
              v-model="values[`${p.in}:${p.name}`]"
              type="text"
              :placeholder="p.name"
              :required="p.required"
            />
          </label>
        </div>
        </div>
        <div v-if="overviewContentTypes.length" v-show="section === 'body'" class="body-editor">
        <div class="field">
          <label>
            <span class="field-name">{{ t('request.contentType') }}</span>
            <select v-model="contentType">
              <option v-for="media in overviewContentTypes" :key="media.type" :value="media.type">
                {{ media.type }}
              </option>
            </select>
          </label>
        </div>
        <div class="field field--body">
          <!--
            JSON-формат получает редактор с подсветкой и подсказками по схеме,
            остальные — прежнее поле ввода. Ключ закрывает старые подсказки при
            смене эндпоинта или типа тела.
          -->
          <RequestJsonEditor
            v-if="jsonBody && active"
            :key="`${endpoint.id}:${contentType}`"
            v-model="bodyText"
            :schema="selectedMedia?.schema"
            :spec="spec"
          />
          <label v-else-if="!jsonBody">
            <span class="field-name">{{ t('request.body') }}</span>
            <textarea v-model="bodyText" rows="6" spellcheck="false"></textarea>
          </label>
        </div>
        </div>
        <div class="result">
          <h3>{{ t('request.response') }}</h3>
          <p v-if="!result" class="hint">{{ sending ? t('request.sending') : t('request.awaiting') }}</p>
          <template v-else-if="result.ok">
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
            <RequestDiagnostics
              :result="result"
              :browser-id="browserId"
              :source="authSource"
              :spec="spec"
              :endpoint="endpoint"
              :server-url="serverUrl"
              :auth="auth"
            />
            <div class="switches">
              <button :aria-pressed="!showHeaders" @click="showHeaders = false">{{ t('request.body') }}</button>
              <button :aria-pressed="showHeaders" @click="showHeaders = true">
                {{ t('request.headers') }} · {{ responseHeaders.length }}
              </button>
            </div>
            <pre v-if="showHeaders" class="resp-body">{{ responseHeaders.join('\n') }}</pre>
            <template v-else>
              <p v-if="result.truncated" class="hint">{{ t('request.truncated') }}</p>
              <pre v-if="formattedBody" class="resp-body">{{ formattedBody }}</pre>
              <p v-else class="hint">{{ t('request.emptyBody') }}</p>
            </template>
          </template>
          <p v-else class="error">{{ errorText }}</p>
        </div>
      </section>
      <p v-else class="hint">{{ t('request.noServer') }}</p>
    </div>
</template>

<style scoped src="@vladkutnyakov/qapi-plugin-sdk/operation-pane.css"></style>
<style scoped>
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
.body-editor,
.field--body,
.field--body > label {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.body-editor { min-height: 220px; }
/* min-height — низ формы при множестве параметров: ниже него поле не сжимается */
.field--body textarea {
  flex: 1;
  min-height: 120px;
}
.result-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}
.field {
  margin-bottom: 10px;
}
.field span {
  display: block;
  margin-bottom: 4px;
  color: var(--muted);
  font-size: 12px;
}
.field input,
.field select,
.field textarea {
  width: 100%;
  min-height: var(--control-height, 30px);
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: 12px var(--font-mono);
}
.field textarea {
  padding: 8px 10px;
  resize: vertical;
}
.request-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 5px 5px 5px 10px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
}
.request-line .method-badge {
  width: auto;
  height: 26px;
  padding: 0 9px;
  border-radius: 5px;
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.request-line code {
  flex: 1 1 130px;
  min-width: 0;
  overflow-wrap: anywhere;
  font: 12px/1.5 var(--font-mono);
}
.switches {
  display: flex;
  flex: none;
  overflow-x: auto;
  margin: 10px 0 12px;
  border-bottom: 1px solid var(--border);
}
.switches button {
  white-space: nowrap;
  padding: 8px 12px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--muted);
  font: 13px var(--font-ui);
  cursor: pointer;
}
.switches button:hover { background: var(--hover); }
.switches button[aria-pressed='true'] {
  border-color: var(--accent);
  color: var(--accent);
}
.param label {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  align-items: center;
  gap: 8px;
}
.param .field-name { margin: 0; overflow-wrap: anywhere; font-size: 12px; }
.param b { color: var(--danger); }
.send {
  align-self: flex-start;
  padding: 8px 20px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--selected);
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.send:hover:not(:disabled) { border-color: var(--accent); }
.send:disabled {
  opacity: 0.6;
  cursor: default;
}
.result {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.result h3 { margin: 0 0 12px; font-size: 15px; }
.result-line .btn { margin-left: auto; }
.status {
  font: 600 12px var(--font-mono);
}
.status--ok {
  color: var(--success);
}
.status--fail {
  color: var(--danger);
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font: 12px var(--font-ui);
  cursor: pointer;
}
.copy-icon {
  display: block;
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.btn:hover {
  background: var(--hover);
  color: var(--text);
}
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
