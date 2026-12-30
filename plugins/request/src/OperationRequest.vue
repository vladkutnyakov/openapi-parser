<script setup lang="ts">
import { computed, inject, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { buildQueryString, mediaExampleValue, parameterExampleValue, resolveDocumentedObject, substitutePath, type EndpointEntry, type OpenApiSpec, type RequestFile, type RequestMultipartPart } from '@vladkutnyakov/qapi-core';
import type { AuthService, HostBridge, HostRequestResult, HostStorage, RequestAuth as RequestAuthContext } from '@vladkutnyakov/qapi-plugin-sdk';
import { t, type MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { requestEnvironment, useOperationCopy, useOperationData } from '@vladkutnyakov/qapi-plugin-sdk/vue';
import { getRequestMemory, setRequestMemory, type MultipartDraft } from './useRequestMemory';
import type { RequestDraftPatch, RequestDraftSnapshot, RequestFormService, RequestInput } from '@vladkutnyakov/qapi-plugin-sdk';
import RequestAuth from './RequestAuth.vue';
import RequestDiagnostics from './RequestDiagnostics.vue';
import RequestEnvironment from './RequestEnvironment.vue';
import RequestJsonEditor from './RequestJsonEditor.vue';
import RequestSession from './RequestSession.vue';
import { isAnonymousRequest, mayNeedLogin, responseToken } from './requestAuth';

defineOptions({ inheritAttrs: false });
const props = defineProps<{
  endpoint: EndpointEntry;
  spec: OpenApiSpec | null;
  active: boolean;
  sessionSource?: string;
  getSource: () => string;
  registerForm: (form: RequestFormService) => () => void;
  auth: AuthService;
  sendRequest: (request: RequestInput, sessionSource?: string, auth?: RequestAuthContext) => Promise<HostRequestResult>;
  requestSession?: HostBridge['requestSession'];
  storage: HostStorage;
  writeText: (text: string) => Promise<void>;
  pickFile?: () => Promise<RequestFile | null>;
  saveFile?: (name: string, data: string, mime: string) => Promise<void>;
}>();
const { copied, copy } = useOperationCopy((text) => props.writeText(text));
const { parameters, orderedParameters, overviewContentTypes } = useOperationData(props);
const authSource = computed(() => props.sessionSource || props.getSource() || '');
const { servers, selectedServer: serverUrl, selectServer } = inject(requestEnvironment)!;
const anonymous = computed(() => isAnonymousRequest(props.spec, props.endpoint));
const authId = computed(() => props.auth.selection(authSource.value, props.endpoint.id)
  || (anonymous.value ? 'none' : props.auth.selection(authSource.value)) || 'session');
const browserId = computed(() => props.auth.list(authSource.value)
  .find(p => p.id === authId.value && p.providerId === 'browser' && p.available)?.id);
const authProfile = computed(() => props.auth.list(authSource.value).find(p => p.id === authId.value));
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
const isMultipart = computed(() => bodyFormat.value === 'multipart/form-data');
const sending = ref(false);
const result = ref<HostRequestResult | null>(null);
const SPLIT_KEY = 'openapi-parser:request-split';
const DEFAULT_SHARE = 50;
const MIN_SHARE = 40;
const MAX_SHARE = 60;

function readShare(): number {
  const raw = Number(props.storage.get(SPLIT_KEY));
  return Number.isFinite(raw) && raw > 0 ? Math.min(MAX_SHARE, Math.max(MIN_SHARE, raw)) : DEFAULT_SHARE;
}

const share = ref(readShare());
const split = ref<HTMLElement | null>(null);
let resizePointer: number | null = null;

function setShare(value: number) {
  share.value = Math.round(Math.min(MAX_SHARE, Math.max(MIN_SHARE, value)));
}

function resizeBy(clientX: number) {
  const el = split.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const padLeft = parseFloat(style.paddingLeft) || 0;
  const inner = rect.width - padLeft - (parseFloat(style.paddingRight) || 0);
  if (inner <= 0) return;
  setShare(((clientX - rect.left - padLeft) / inner) * 100);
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

watch(share, value => props.storage.set(SPLIT_KEY, String(value)));
const section = ref<'params' | 'body' | 'auth'>('params');
const responseTab = ref<'body' | 'headers' | 'diagnostics'>('body');
const mobileView = ref<'request' | 'response'>('request');
const responseRequestKey = ref('');
const requestUrl = computed(() =>
  serverUrl.value + substitutePath(props.endpoint.path, valuesOf('path')) + buildQueryString(valuesOf('query')),
);
const multipartDrafts = reactive(new Map<string, MultipartDraft[]>());
const multipartParts = computed(() => multipartDrafts.get(contentType.value) ?? []);

function multipartDefaults(): MultipartDraft[] {
  const spec = props.spec;
  const schema = spec ? resolveDocumentedObject(selectedMedia.value?.schema, spec) : undefined;
  if (!spec || !schema?.properties) return [];
  return Object.entries(schema.properties).map(([name, child]) => {
    const resolved = resolveDocumentedObject(child, spec) ?? child;
    const fileField = resolved.type === 'string' && (resolved.format === 'binary' || resolved.format === 'byte');
    const example = mediaExampleValue({ schema: child }, spec);
    const scalar = typeof example === 'string' || typeof example === 'number' || typeof example === 'boolean';
    return {
      name,
      kind: fileField ? 'file' : 'text',
      value: !fileField && scalar ? String(example) : '',
    };
  });
}

function ensureMultipart(): MultipartDraft[] {
  let parts = multipartDrafts.get(contentType.value);
  if (!parts) {
    parts = multipartDefaults();
    multipartDrafts.set(contentType.value, parts);
  }
  return parts;
}

function addMultipartPart() {
  ensureMultipart().push({ name: '', kind: 'text', value: '' });
}

function removeMultipartPart(index: number) {
  ensureMultipart().splice(index, 1);
}

async function chooseMultipartFile(part: MultipartDraft) {
  if (!props.pickFile) return;
  const file = await props.pickFile();
  if (file) part.file = file;
}

function multipartPayload(): RequestMultipartPart[] {
  const parts: RequestMultipartPart[] = [];
  for (const part of multipartParts.value) {
    const name = part.name.trim();
    if (!name) continue;
    if (part.kind === 'file') {
      if (part.file) parts.push({ name, file: part.file });
    } else {
      parts.push({ name, value: part.value });
    }
  }
  return parts;
}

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
  multipartDrafts.clear();
  if (saved?.multipart) {
    for (const [key, parts] of saved.multipart) {
      multipartDrafts.set(key, parts.map(part => ({
        ...part,
        file: part.file ? { ...part.file } : undefined,
      })));
    }
  }
  const savedType = saved?.contentType;
  contentType.value =
    savedType && overviewContentTypes.value.some((m) => m.type === savedType)
      ? savedType
      : (overviewContentTypes.value[0]?.type ?? '');
  result.value = saved?.result ?? null;
  copied.value = null;
  responseRequestKey.value = '';
  responseTab.value = 'body';
  mobileView.value = 'request';
  section.value = orderedParameters.value.length ? 'params' : contentType.value ? 'body' : 'auth';
  if (isMultipart.value) ensureMultipart();
}

watch(contentType, () => {
  if (isMultipart.value) ensureMultipart();
});

function saveState(spec: OpenApiSpec | null, id: string | undefined) {
  if (!spec || !id) return;
  setRequestMemory(spec, id, {
    values: { ...values.value },
    drafts: new Map(drafts),
    multipart: new Map([...multipartDrafts].map(([key, parts]) => [
      key,
      parts.map(part => ({ ...part, file: part.file ? { ...part.file } : undefined })),
    ])),
    contentType: contentType.value,
    result: result.value,
  });
}

/**
 * Черновик тела для выбранного формата: example/examples медиатипа или пример
 * структуры по схеме для JSON и text/plain. Multipart собирается отдельным
 * редактором частей, а binary/form-urlencoded остаются ручным вводом.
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
function currentBody(): string {
  const stored = drafts.get(contentType.value);
  if (stored !== undefined) return stored;
  if (!serverUrl.value || !props.endpoint) return '';
  const method = props.endpoint.method;
  if (method === 'GET' || method === 'HEAD') return '';
  return draftBody();
}

const bodyText = computed<string>({
  get() {
    const stored = drafts.get(contentType.value);
    if (stored !== undefined) return stored;
    if (!props.active) return '';
    return currentBody();
  },
  set(value: string) {
    drafts.set(contentType.value, value);
  },
});

const requestKey = computed(() => JSON.stringify({
  url: requestUrl.value,
  method: props.endpoint.method,
  headers: valuesOf('header'),
  body: bodyText.value,
  multipart: isMultipart.value
    ? multipartParts.value.map(part => ({
        name: part.name,
        kind: part.kind,
        value: part.kind === 'text' ? part.value : undefined,
        file: part.file ? { name: part.file.name, size: part.file.data.length } : undefined,
      }))
    : undefined,
  contentType: contentType.value,
  auth: authId.value,
}));
const staleResult = computed(() =>
  Boolean(result.value && responseRequestKey.value && requestKey.value !== responseRequestKey.value),
);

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

const responseSize = computed(() => {
  const r = result.value;
  if (!r?.ok) return 0;
  if (r.file) return Math.floor(r.file.data.length * 3 / 4) - (r.file.data.endsWith('==') ? 2 : r.file.data.endsWith('=') ? 1 : 0);
  return new TextEncoder().encode(r.body).length;
});

async function downloadResponse() {
  const r = result.value;
  if (!r?.ok || !r.file || !props.saveFile) return;
  await props.saveFile(r.file.name, r.file.data, r.file.type);
}
const hasDiagnostics = computed(() => {
  const r = result.value;
  if (!r?.ok) return false;
  if (r.status === 401 || r.status === 403) return true;
  if (browserId.value && mayNeedLogin(r)) return true;
  return Boolean(responseToken(r));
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
  if (document.querySelector('[aria-modal="true"], dialog[open]')) return;
  event.preventDefault();
  if (!event.repeat) void sendRequest();
}

function requestParts() {
  const method = props.endpoint.method;
  const multipart = isMultipart.value ? multipartPayload() : [];
  const hasMultipart = multipart.length > 0;
  const body = currentBody();
  const withBody = method !== 'GET' && method !== 'HEAD' && (hasMultipart || (!isMultipart.value && body !== ''));
  const headers = valuesOf('header');
  // У multipart загонять content-type вручную нельзя: fetch добавит boundary сам.
  if (withBody && contentType.value && !hasMultipart) headers['content-type'] = contentType.value;
  return { method, multipart, hasMultipart, body, withBody, headers };
}

function buildDraftSnapshot(): RequestDraftSnapshot {
  const parts = requestParts();
  const query: Record<string, string> = {};
  const pathParams: Record<string, string> = {};
  for (const p of orderedParameters.value) {
    const value = values.value[`${p.in}:${p.name}`] ?? '';
    if (!value) continue;
    if (p.in === 'query') query[p.name] = value;
    if (p.in === 'path') pathParams[p.name] = value;
  }
  const multipart = parts.hasMultipart
    ? parts.multipart.map(part => part.file
      ? {
          name: part.name,
          kind: 'file' as const,
          fileName: part.file.name,
          fileSize: part.file.data.length,
          fileType: part.file.type,
        }
      : { name: part.name, kind: 'text' as const, value: part.value ?? '' })
    : [];
  const auth = {
    id: authId.value,
    name: authProfile.value?.name ?? authId.value,
    anonymous: anonymous.value,
  };
  const snapshot: RequestDraftSnapshot = {
    endpointId: props.endpoint.id,
    method: props.endpoint.method,
    url: requestUrl.value,
    path: props.endpoint.path,
    serverUrl: serverUrl.value,
    headers: parts.headers,
    query,
    pathParams,
    contentType: contentType.value,
    body: parts.withBody && !parts.hasMultipart ? parts.body : null,
    multipart,
    auth,
    fingerprint: requestKey.value,
    sending: sending.value,
  };
  return snapshot;
}

function applyDraftPatch(patch: RequestDraftPatch): RequestDraftSnapshot {
  if (!patch || typeof patch !== 'object') throw new Error('Патч черновика должен быть объектом');
  if (patch.contentType !== undefined) {
    if (!overviewContentTypes.value.some(media => media.type === patch.contentType)) {
      throw new Error(`Формат ${patch.contentType} не описан у операции`);
    }
    contentType.value = patch.contentType;
    if (isMultipart.value) ensureMultipart();
  }
  if (patch.body !== undefined) {
    if (typeof patch.body !== 'string') throw new Error('Тело запроса должно быть строкой');
    if (props.endpoint.method === 'GET' || props.endpoint.method === 'HEAD') throw new Error('У GET/HEAD нет тела запроса');
    if (isMultipart.value) throw new Error('Multipart-тело редактируется по частям');
    if (!overviewContentTypes.value.length) throw new Error('У операции нет тела запроса');
    drafts.set(contentType.value, patch.body);
  }
  if (patch.headers) {
    for (const [name, value] of Object.entries(patch.headers)) {
      if (typeof value !== 'string') throw new Error(`Значение заголовка ${name} должно быть строкой`);
      const parameter = parameters.value.find(p => p.in === 'header'
        && (p.name === name || p.name.toLowerCase() === name.toLowerCase()));
      if (!parameter) throw new Error(`Заголовок ${name} не описан у операции`);
      values.value[`header:${parameter.name}`] = value;
    }
  }
  for (const group of ['query', 'pathParams'] as const) {
    const entries = patch[group];
    if (!entries) continue;
    const location = group === 'query' ? 'query' : 'path';
    for (const [name, value] of Object.entries(entries)) {
      if (typeof value !== 'string') throw new Error(`Значение параметра ${name} должно быть строкой`);
      const parameter = parameters.value.find(p => p.in === location && p.name === name);
      if (!parameter) throw new Error(`Параметр ${location} ${name} не описан у операции`);
      values.value[`${location}:${parameter.name}`] = value;
    }
  }
  if (patch.serverUrl !== undefined) {
    if (!servers.value.some(server => server.url === patch.serverUrl)) {
      throw new Error('Сервер не указан в спецификации');
    }
    selectServer(patch.serverUrl);
  }
  if (patch.multipart) {
    if (!isMultipart.value) throw new Error('Части multipart доступны только для multipart/form-data');
    if (!Array.isArray(patch.multipart)) throw new Error('multipart должен быть массивом');
    const parts = ensureMultipart();
    for (const item of patch.multipart) {
      if (!item || typeof item.name !== 'string' || !item.name.trim()) throw new Error('Имя части не может быть пустым');
      if (typeof item.value !== 'undefined' && typeof item.value !== 'string') throw new Error('Значение части должно быть строкой');
      if (item.kind === 'file') throw new Error('Файлы multipart нельзя изменить текстом');
      const existing = parts.find(part => part.name === item.name);
      if (existing) {
        if (existing.kind !== 'text') throw new Error(`Часть ${item.name} является файлом`);
        existing.value = item.value ?? '';
      } else {
        parts.push({ name: item.name, kind: 'text', value: item.value ?? '' });
      }
    }
  }
  return buildDraftSnapshot();
}

async function sendRequest(approval?: () => boolean): Promise<HostRequestResult | null> {
  if (!props.endpoint || !serverUrl.value || sending.value) return null;
  const targetId = props.endpoint.id;
  const targetSpec = props.spec;
  const targetSource = authSource.value;
  const isAnonymous = anonymous.value;
  const parts = requestParts();

  sending.value = true;
  result.value = null;
  const keyBeforeSend = requestKey.value;
  try {
    const response = await props.sendRequest(
      {
        url: requestUrl.value,
        method: parts.method,
        approval,
        headers: parts.headers,
        body: parts.withBody && !parts.hasMultipart ? parts.body : undefined,
        multipart: parts.hasMultipart ? parts.multipart : undefined,
      },
      props.sessionSource,
      { source: targetSource, endpoint: targetId, anonymous: isAnonymous },
    );
    // пока запрос летел, пользователь мог переключить эндпоинт — чужой ответ не показываем
    if (props.spec === targetSpec && props.endpoint.id === targetId) {
      result.value = response;
      responseRequestKey.value = keyBeforeSend;
      const diagnostics = response.ok && (
        response.status === 401 || response.status === 403
        || (browserId.value && mayNeedLogin(response))
      );
      responseTab.value = diagnostics ? 'diagnostics' : 'body';
      mobileView.value = 'response';
    }
    return response;
  } finally {
    sending.value = false;
  }
}

const unregisterRequestForm = props.registerForm({
  draft: buildDraftSnapshot,
  edit: applyDraftPatch,
  send: async signal => {
    if (sending.value) throw new Error('Запрос уже выполняется');
    if (!serverUrl.value) throw new Error('Не выбран сервер');
    const key = requestKey.value;
    const endpoint = props.endpoint.id;
    const spec = props.spec;
    const response = await sendRequest(() => !signal?.aborted && key === requestKey.value
      && props.endpoint.id === endpoint && props.spec === spec);
    if (!response) throw new Error('Запрос не отправлен');
    return response;
  },
  result: () => result.value,
});
onBeforeUnmount(() => {
  unregisterRequestForm();
  saveState(props.spec, props.endpoint.id);
});
</script>

<template>
    <div class="pane-inner pane-inner--form" @keydown="onFormKeydown">
      <template v-if="serverUrl">
        <div class="request-toolbar">
        <RequestEnvironment
          :servers="servers"
          :model-value="serverUrl"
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
            :title="sending ? t('request.sending') : t('request.sendTitle')"
            :aria-label="sending ? t('request.sending') : t('request.sendTitle')"
            aria-keyshortcuts="Shift+Enter"
            :disabled="sending"
            @click="sendRequest()"
          >
            <svg class="send-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 2l9 6-9 6Z" />
            </svg>
          </button>
        </div>
        </div>
        <div class="mobile-switch" role="group" :aria-label="t('docs.views')">
          <button
            type="button"
            :aria-pressed="mobileView === 'request'"
            @click="mobileView = 'request'"
          >{{ t('docs.requestSample') }}</button>
          <button
            type="button"
            :aria-pressed="mobileView === 'response'"
            @click="mobileView = 'response'"
          >{{ t('request.response') }}</button>
        </div>
        <div
          ref="split"
          class="request-split"
          :data-mobile-view="mobileView"
          :style="{ '--request-share': `${share}%` }"
        >
          <section class="request-pane" :aria-label="t('docs.requestSample')">
            <div class="pane-head">
              <h2>{{ t('docs.requestSample') }}</h2>
              <div class="switches" role="group" :aria-label="t('docs.requestSample')">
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
            </div>
            <div class="request-pane-body">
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
          <div v-else-if="isMultipart" class="multipart-editor">
            <div class="multipart-table">
              <div class="multipart-row multipart-row--head">
                <span>{{ t('request.partName') }}</span>
                <span>{{ t('request.partType') }}</span>
                <span>{{ t('request.partValue') }}</span>
                <span />
              </div>
              <div v-for="(part, index) in multipartParts" :key="index" class="multipart-row">
                <input
                  v-model="part.name"
                  :aria-label="`${t('request.partName')} ${index + 1}`"
                  :placeholder="t('request.partName')"
                />
                <select v-model="part.kind" :aria-label="`${t('request.partType')} ${index + 1}`">
                  <option value="text">{{ t('request.partText') }}</option>
                  <option value="file">{{ t('request.partFile') }}</option>
                </select>
                <template v-if="part.kind === 'text'">
                  <input
                    v-model="part.value"
                    :aria-label="`${t('request.partValue')} ${index + 1}`"
                    :placeholder="t('request.partValue')"
                  />
                </template>
                <div v-else class="multipart-file">
                  <button
                    type="button"
                    class="btn multipart-file-btn"
                    :class="{ 'multipart-file-btn--has-file': part.file }"
                    :disabled="!pickFile"
                    :title="part.file ? t('request.replaceFile') : t('request.chooseFile')"
                    @click="chooseMultipartFile(part)"
                  >
                    {{ part.file ? part.file.name : t('request.chooseFile') }}
                  </button>
                  <button
                    v-if="part.file"
                    type="button"
                    class="btn"
                    :title="t('request.removeFile')"
                    :aria-label="t('request.removeFile')"
                    @click="part.file = undefined"
                  >
                    ×
                  </button>
                </div>
                <button
                  type="button"
                  class="btn multipart-remove"
                  :title="t('request.removePart')"
                  :aria-label="t('request.removePart')"
                  @click="removeMultipartPart(index)"
                >
                  ×
                </button>
              </div>
            </div>
            <button type="button" class="btn multipart-add" @click="addMultipartPart">
              ＋ {{ t('request.addPart') }}
            </button>
            <p class="hint">{{ t('request.multipartHint') }}</p>
          </div>
          <label v-else-if="!jsonBody">
            <span class="field-name">{{ t('request.body') }}</span>
            <textarea v-model="bodyText" rows="6" spellcheck="false"></textarea>
          </label>
        </div>
        </div>
        </div>
          </section>
          <div
            class="pane-grip"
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
          <section class="response-pane" :aria-label="t('request.response')">
            <div class="pane-head">
              <h2>{{ t('request.response') }}</h2>
              <div v-if="result?.ok" class="switches" role="group" :aria-label="t('request.response')">
                <button :aria-pressed="responseTab === 'body'" @click="responseTab = 'body'">
                  {{ t('request.body') }}
                </button>
                <button :aria-pressed="responseTab === 'headers'" @click="responseTab = 'headers'">
                  {{ t('request.headers') }} · {{ responseHeaders.length }}
                </button>
                <button :aria-pressed="responseTab === 'diagnostics'" @click="responseTab = 'diagnostics'">
                  {{ t('request.diagnostics') }}
                </button>
              </div>
            </div>
            <div class="response-pane-body">
              <p v-if="!result" class="pane-empty">
                {{ sending ? t('request.sending') : t('request.awaiting') }}
              </p>
              <template v-else-if="result.ok">
                <div class="result-line">
                  <span class="status" :class="result.status < 400 ? 'status--ok' : 'status--fail'">
                    {{ result.status }} {{ result.statusText }}
                  </span>
                  <span class="muted">{{ t('request.duration') }}: {{ result.durationMs }} ms</span>
                  <span class="muted">{{ t('request.size') }}: {{ responseSize }} B</span>
                  <button
                    class="btn"
                    type="button"
                    :title="t('request.copyBodyTitle')"
                    @click="copy(formattedBody, 'body')"
                  >
                    {{ copied === 'body' ? t('output.copied') : t('request.copyBody') }}
                  </button>
                  <button
                    v-if="result.file && saveFile"
                    class="btn"
                    type="button"
                    :title="t('request.downloadTitle', { name: result.file.name })"
                    @click="downloadResponse"
                  >
                    {{ t('request.download') }}
                  </button>
                </div>
                <p v-if="staleResult" class="stale" role="status">{{ t('request.stale') }}</p>
                <template v-if="responseTab === 'body'">
                  <p v-if="result.truncated" class="hint">{{ t('request.truncated') }}</p>
                  <pre v-if="formattedBody" class="resp-body">{{ formattedBody }}</pre>
                  <p v-else-if="result.file" class="hint">{{ t('request.binaryResponse') }}</p>
                  <p v-else class="hint">{{ t('request.emptyBody') }}</p>
                </template>
                <template v-else-if="responseTab === 'headers'">
                  <pre v-if="responseHeaders.length" class="resp-body">{{ responseHeaders.join('\n') }}</pre>
                  <p v-else class="hint">{{ t('request.noHeaders') }}</p>
                </template>
                <template v-else>
                  <RequestDiagnostics
                    v-if="hasDiagnostics"
                    :result="result"
                    :browser-id="browserId"
                    :source="authSource"
                    :spec="spec"
                    :endpoint="endpoint"
                    :server-url="serverUrl"
                    :auth="auth"
                  />
                  <p v-else class="hint">{{ t('request.diagnosticsEmpty') }}</p>
                </template>
              </template>
              <p v-else class="error">{{ errorText }}</p>
            </div>
          </section>
        </div>
      </template>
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
  flex: 1;
  flex-direction: column;
  width: 100%;
  max-width: none;
  height: 100%;
  min-height: 0;
  margin: 0;
  padding: 0 20px;
  overflow: hidden;
  container-type: inline-size;
  container-name: request-shell;
}
/* Отступ под строкой запроса тот же, что между строкой обзора и колонками. */
.request-toolbar {
  display: flex;
  flex: none;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 43px;
}
.request-toolbar .request-line {
  flex: 1 1 320px;
  min-width: 0;
}
.mobile-switch {
  display: none;
  flex: none;
  gap: 2px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border);
}
.mobile-switch button {
  padding: 6px 11px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font: 12px var(--font-ui);
  cursor: pointer;
}
.mobile-switch button[aria-pressed='true'] {
  background: var(--selected);
  color: var(--accent);
  font-weight: 600;
}
/* padding — те же поля, что у .overview-columns: проценты делят ширину без них,
 * поэтому ручка и колонки совпадают с обзором на любой доле. */
.request-split {
  display: grid;
  flex: 1;
  grid-template-columns: clamp(345px, var(--request-share), calc(100% - 355px)) 12px minmax(0, 1fr);
  min-height: 0;
  margin: 0 -20px;
  padding: 0 20px;
  border-top: 1px solid var(--border);
}
.request-pane,
.response-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.request-pane { padding: 0 10px 0 0; }
.response-pane { padding: 0 10px; }
.pane-head .switches {
  margin: 0;
  border-bottom: 0;
  align-self: flex-end;
}
.pane-head .switches button {
  padding: 8px 10px;
}
.request-pane-body,
.response-pane-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
  padding: 14px 0 16px;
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
.multipart-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  overflow: auto;
}
.multipart-table {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}
.multipart-row {
  display: grid;
  grid-template-columns: minmax(80px, 1fr) 86px minmax(100px, 1.4fr) 32px;
  align-items: center;
  gap: 6px;
  padding: 7px 8px;
}
.multipart-row + .multipart-row { border-top: 1px solid var(--border); }
.multipart-row--head {
  background: var(--bg);
  color: var(--muted);
  font-size: 11px;
}
.multipart-row input,
.multipart-row select {
  width: 100%;
  min-width: 0;
  min-height: var(--control-height, 30px);
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: var(--bg);
  color: var(--text);
  font: 12px var(--font-mono);
}
.multipart-row input:focus,
.multipart-row select:focus {
  border-color: var(--accent);
  outline: none;
}
.multipart-file {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.multipart-file-btn {
  flex: 1;
  justify-content: flex-start;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-style: dashed;
}
.multipart-file-btn--has-file {
  color: var(--text);
  border-style: solid;
}
.multipart-file-btn:disabled { opacity: 0.45; cursor: default; }
.multipart-remove {
  width: 28px;
  padding: 0;
  font-size: 16px;
}
.multipart-add {
  align-self: flex-start;
  color: var(--accent);
}
@container request-shell (max-width: 520px) {
  .multipart-row {
    grid-template-columns: minmax(0, 1fr) 78px 30px;
  }
  .multipart-row--head { display: none; }
  .multipart-row > :nth-child(3) { grid-column: 1 / -1; grid-row: 2; }
  .multipart-row > .multipart-remove { grid-column: 3; grid-row: 1; }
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
/* Геометрия совпадает с .endpoint-bar обзора: переключение вкладок не двигает строку. */
.request-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 7px 8px 7px 12px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
}
.request-line .btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  min-height: 0;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
}
.request-line .btn:hover {
  border-color: var(--border);
  background: transparent;
  color: var(--text);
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
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--selected);
  color: var(--accent);
  cursor: pointer;
}
.send:hover:not(:disabled) { border-color: var(--accent); }
.send:disabled { opacity: 0.6; cursor: default; }
.send-icon {
  display: block;
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pane-empty {
  margin: 24px 0;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}
.result-line .btn { margin-left: auto; }
.status {
  padding: 2px 7px;
  border-radius: 5px;
  background: color-mix(in srgb, currentColor 10%, transparent);
  font: 600 12px var(--font-mono);
}
.stale {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-left: 3px solid var(--accent);
  border-radius: 4px;
  background: var(--panel);
  color: var(--muted);
  font-size: 12px;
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
  margin: 10px 0 0;
  padding: 12px;
  max-height: none;
  overflow: visible;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  font: 12px/1.55 var(--font-mono);
  white-space: pre-wrap;
  word-break: break-word;
}
.error {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}
@container request-shell (max-width: 850px) {
  .request-toolbar { margin-bottom: 12px; }
  .request-split {
    display: flex;
    flex-direction: column;
  }
  .pane-grip { display: none; }
  .request-split[data-mobile-view='request'] .response-pane { display: none; }
  .request-split[data-mobile-view='response'] .request-pane { display: none; }
  .request-pane,
  .response-pane { flex: 1; padding: 0; }
  .mobile-switch { display: flex; }
}
</style>
