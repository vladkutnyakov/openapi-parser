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
  try {
    const response = await props.sendRequest(
      {
        url:
          serverUrl.value +
          substitutePath(props.endpoint.path, valuesOf('path')) +
          buildQueryString(valuesOf('query')),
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
            <RequestDiagnostics
              :result="result"
              :browser-id="browserId"
              :source="authSource"
              :spec="spec"
              :endpoint="endpoint"
              :server-url="serverUrl"
              :auth="auth"
            />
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
.result-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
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
  font-family: var(--font-mono);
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
