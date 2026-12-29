<script setup lang="ts">
import UiIcon from './UiIcon.vue';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useAuth } from '@qapi/platform';
import type { AuthProfile, AuthProvider } from '@vladkutnyakov/qapi-plugin-sdk';
import { en, locale, ru, t, type MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { jwtInfo, type JwtInfo } from '../jwt-info';

const {
  providers, profiles, editor, persistent, vaultError, selection, select, save, remove, open,
  browser, browserProfile,
} = useAuth();

const BROWSER = 'browser';
const source = computed(() => editor.value?.source ?? '');
const origin = computed(() => editor.value?.origin ?? '');

const formOpen = ref(false);
const editingId = ref<string | null>(null);
const profileName = ref('');
const providerId = ref('');
const values = ref<Record<string, string>>({});
const remember = ref(false);
const headers = ref<{ name: string; value: string }[]>([]);
const revealed = ref<Record<string, boolean>>({});
const deletingId = ref<string | null>(null);
const saving = ref(false);
const formError = ref(false);
const removingId = ref<string | null>(null);
const browserOrigin = ref('');
const busy = reactive<Record<string, 'login' | 'logout' | undefined>>({});
type StatusKey =
  | 'browser.unavailable' | 'browser.failed'
  | 'browser.loggingIn' | 'browser.loginDone'
  | 'browser.loggingOut' | 'browser.logoutDone';
const statuses = reactive<Record<string, { kind: 'info' | 'ok' | 'error'; key: StatusKey }>>({});
const cookieNames = reactive<Record<string, { loading: boolean; names?: string[]; error?: boolean }>>({});
const nameRequests = new Map<string, number>();

const provider = computed(() => providers.value.find((item) => item.id === providerId.value));
const missingProvider = computed(() => Boolean(providerId.value) && !provider.value);
const currentSelection = computed(() => selection(source.value) || 'session');
const effectiveOrigin = computed(() =>
  providerId.value === BROWSER ? normalizeOrigin(browserOrigin.value) : origin.value,
);
const jwtByField = computed(() => {
  const result: Record<string, JwtInfo> = {};
  for (const field of provider.value?.fields ?? []) {
    const info = jwtInfo(values.value[field.key] ?? '');
    if (info) result[field.key] = info;
  }
  return result;
});

// Внешний провайдер может передать готовую подпись вместо ключа словаря.
function localize(text: string, key = text): string {
  return key in ru && key in en ? t(key as MessageKey) : text;
}

function providerName(id: string): string {
  const item = providers.value.find((entry) => entry.id === id);
  return item ? localize(item.name) : id;
}

function isBrowser(profile: AuthProfile): boolean {
  return profile.providerId === BROWSER;
}

function normalizeOrigin(value: string): string {
  try {
    const url = new URL(value.trim());
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.origin : '';
  } catch {
    return '';
  }
}

function setStatus(id: string, kind: 'info' | 'ok' | 'error', key: StatusKey) {
  statuses[id] = { kind, key };
}

function busyWith(profile: AuthProfile): boolean {
  return Boolean(busy[profile.id]) || removingId.value === profile.id;
}

async function refreshCookies(profile: AuthProfile) {
  if (!browser || !isBrowser(profile)) return;
  const seq = (nameRequests.get(profile.id) ?? 0) + 1;
  nameRequests.set(profile.id, seq);
  cookieNames[profile.id] = { loading: true, names: cookieNames[profile.id]?.names };
  try {
    const names = await browser.names(browserProfile(profile));
    if (nameRequests.get(profile.id) !== seq) return;
    if (!profiles.value.some((item) => item.id === profile.id)) {
      delete cookieNames[profile.id];
      return;
    }
    cookieNames[profile.id] = { loading: false, names };
  } catch {
    if (nameRequests.get(profile.id) !== seq) return;
    if (!profiles.value.some((item) => item.id === profile.id)) {
      delete cookieNames[profile.id];
      return;
    }
    cookieNames[profile.id] = { loading: false, error: true };
  }
}

function cookieText(id: string): string {
  if (!browser) return t('browser.unavailable');
  const state = cookieNames[id];
  if (!state || (state.loading && !state.names)) return t('browser.loadingCookies');
  if (state.error) return t('browser.cookiesError');
  return state.names?.length
    ? t('browser.cookieNames', { names: state.names.join(', ') })
    : t('browser.noCookies');
}

async function loginProfile(profile: AuthProfile) {
  if (!isBrowser(profile) || busy[profile.id]) return;
  if (!browser) {
    setStatus(profile.id, 'error', 'browser.unavailable');
    return;
  }
  busy[profile.id] = 'login';
  setStatus(profile.id, 'info', 'browser.loggingIn');
  try {
    const ok = await browser.login(browserProfile(profile));
    setStatus(profile.id, ok ? 'ok' : 'error', ok ? 'browser.loginDone' : 'browser.failed');
  } catch {
    setStatus(profile.id, 'error', 'browser.failed');
  } finally {
    delete busy[profile.id];
    await refreshCookies(profile);
  }
}

async function logoutProfile(profile: AuthProfile) {
  if (!isBrowser(profile) || busy[profile.id]) return;
  if (!browser) {
    setStatus(profile.id, 'error', 'browser.unavailable');
    return;
  }
  busy[profile.id] = 'logout';
  setStatus(profile.id, 'info', 'browser.loggingOut');
  try {
    await browser.logout(browserProfile(profile));
    setStatus(profile.id, 'ok', 'browser.logoutDone');
  } catch {
    setStatus(profile.id, 'error', 'browser.failed');
  } finally {
    delete busy[profile.id];
    await refreshCookies(profile);
  }
}

function defaultsFor(item: AuthProvider | undefined, current: Record<string, string>): Record<string, string> {
  const next = { ...current };
  for (const field of item?.fields ?? []) {
    if (next[field.key] !== undefined) continue;
    if (field.defaultValue !== undefined) next[field.key] = field.defaultValue;
    else if (field.options?.length) next[field.key] = field.options[0];
  }
  return next;
}

watch(editor, (ed) => {
  if (!ed) return;
  deletingId.value = null;
  editingId.value = null;
  formOpen.value = Boolean(ed.providerId || ed.values);
  providerId.value = ed.providerId ?? providers.value[0]?.id ?? '';
  values.value = defaultsFor(provider.value, { ...(ed.values ?? {}) });
  profileName.value = '';
  remember.value = false;
  headers.value = [];
  revealed.value = {};
  browserOrigin.value = origin.value;
  formError.value = false;
  saving.value = false;
}, { immediate: true, flush: 'sync' });

watch(providers, (list) => {
  if (!formOpen.value || providerId.value || !list.length) return;
  providerId.value = list[0].id;
  values.value = defaultsFor(provider.value, values.value);
});

watch(profiles, (list) => {
  const ids = new Set(list.map((profile) => profile.id));
  for (const id of Object.keys(cookieNames)) {
    if (ids.has(id)) continue;
    delete cookieNames[id];
    delete statuses[id];
    delete busy[id];
    nameRequests.delete(id);
  }
  for (const profile of list) if (isBrowser(profile)) void refreshCookies(profile);
}, { immediate: true });

function close() {
  editor.value = null;
}

const manager = ref<HTMLDialogElement>();
const providerSelect = ref<HTMLSelectElement>();
const newButton = ref<HTMLButtonElement>();

onMounted(() => manager.value?.showModal());
watch(formOpen, editing => {
  (editing ? providerSelect : newButton).value?.focus();
}, { flush: 'post' });

function startNew() {
  deletingId.value = null;
  editingId.value = null;
  formOpen.value = true;
  providerId.value = providers.value[0]?.id ?? '';
  values.value = defaultsFor(provider.value, {});
  profileName.value = '';
  remember.value = false;
  headers.value = [];
  revealed.value = {};
  browserOrigin.value = origin.value;
  formError.value = false;
}

function startEdit(profile: AuthProfile) {
  open(source.value, profile.origin || origin.value, profile.providerId, profile.values);
  editingId.value = profile.id;
  formOpen.value = true;
  profileName.value = profile.name;
  remember.value = profile.remember ?? false;
  headers.value = (profile.headers ?? []).map((header) => ({ ...header }));
  deletingId.value = null;
  delete statuses[profile.id];
  browserOrigin.value = profile.origin || origin.value;
  formError.value = false;
}

function cancelEdit() {
  editingId.value = null;
  formOpen.value = false;
  formError.value = false;
}

function onProviderChange() {
  const allowed = new Set(provider.value?.fields.map((field) => field.key));
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(values.value)) {
    if (allowed.has(key)) next[key] = value;
  }
  values.value = defaultsFor(provider.value, next);
  revealed.value = {};
  formError.value = false;
  if (providerId.value === BROWSER && !browserOrigin.value) browserOrigin.value = origin.value;
}

async function saveProfile() {
  const current = provider.value;
  const chosenOrigin = effectiveOrigin.value;
  if (!current || !source.value || !chosenOrigin || saving.value) return;
  const wasNew = !editingId.value;
  formError.value = false;
  saving.value = true;
  try {
    const ok = await save(source.value, {
      id: editingId.value ?? '',
      name: profileName.value.trim() || localize(current.name),
      origin: chosenOrigin,
      providerId: current.id,
      values: { ...values.value },
      remember: persistent.value ? remember.value : false,
      headers: headers.value
        .map((header) => ({ name: header.name.trim(), value: header.value }))
        .filter((header) => header.name),
    });
    if (!ok) {
      formError.value = true;
      return;
    }
    const selected = profiles.value.find((profile) => profile.id === selection(source.value));
    editingId.value = null;
    formOpen.value = false;
    if (wasNew && selected && isBrowser(selected)) void loginProfile(selected);
  } catch {
    formError.value = true;
  } finally {
    saving.value = false;
  }
}

async function removeProfile(profile: AuthProfile) {
  if (deletingId.value !== profile.id) {
    deletingId.value = profile.id;
    return;
  }
  if (removingId.value) return;
  removingId.value = profile.id;
  delete statuses[profile.id];
  try {
    const ok = await remove(source.value, profile.id);
    if (!ok) {
      setStatus(profile.id, 'error', 'browser.failed');
      deletingId.value = null;
      return;
    }
    deletingId.value = null;
    if (editingId.value === profile.id) {
      editingId.value = null;
      formOpen.value = false;
    }
  } catch {
    setStatus(profile.id, 'error', 'browser.failed');
    deletingId.value = null;
  } finally {
    removingId.value = null;
  }
}

function choose(value: string) {
  if (!source.value) return;
  select(source.value, value);
}
</script>

<template>
  <dialog ref="manager" class="manager" :aria-label="t('authManager.title')" @cancel.prevent="close" @mousedown.left.self="close">
      <header class="head">
        <span class="title">{{ t('authManager.title') }}</span>
        <button v-if="source && !formOpen" ref="newButton" class="btn btn--primary" type="button" @click="startNew">
          <UiIcon name="add" /> {{ t('authManager.new') }}
        </button>
        <button class="close-btn" type="button" :title="t('authManager.close')" :aria-label="t('authManager.close')" @click="close">
          <UiIcon name="close" />
        </button>
      </header>
      <div class="body">
        <p v-if="vaultError" class="error">{{ t('authManager.vaultError') }}</p>
        <template v-if="source">
          <dl class="meta">
            <dt>{{ t('authManager.source') }}</dt>
            <dd>{{ source }}</dd>
            <template v-if="origin">
              <dt>{{ t('authManager.origin') }}</dt>
              <dd>{{ origin }}</dd>
            </template>
          </dl>

          <section v-if="!formOpen" class="section modes">
            <h3>{{ t('authManager.mode') }}</h3>
            <label class="mode">
              <input type="radio" name="auth-manager-mode" :checked="currentSelection === 'session'" @change="choose('session')" />
              {{ t('authManager.modeSession') }}
            </label>
            <label class="mode">
              <input type="radio" name="auth-manager-mode" :checked="currentSelection === 'none'" @change="choose('none')" />
              {{ t('authManager.modeNone') }}
            </label>
          </section>

          <section v-if="!formOpen" class="section">
            <h3>{{ t('authManager.profiles') }} <span class="count">{{ profiles.length }}</span></h3>
            <p v-if="!profiles.length" class="hint empty">{{ t('authManager.empty') }}</p>
            <ul v-else class="profiles">
              <li v-for="profile in profiles" :key="profile.id" class="profile">
                <div class="profile-row">
                  <label class="profile-main">
                    <input type="radio" name="auth-manager-mode" :checked="currentSelection === profile.id" @change="choose(profile.id)" />
                    <span class="profile-info">
                      <span class="profile-name">{{ profile.name }}</span>
                      <span class="profile-provider">{{ providerName(profile.providerId) }}</span>
                    </span>
                  </label>
                  <button class="btn btn--small" type="button" :disabled="busyWith(profile)" @click="startEdit(profile)">
                    {{ t('authManager.edit') }}
                  </button>
                  <button class="btn btn--small btn--danger" type="button" :disabled="busyWith(profile)" @click="removeProfile(profile)">
                    {{ deletingId === profile.id ? t('authManager.confirmDelete') : t('authManager.delete') }}
                  </button>
                </div>
                <div v-if="isBrowser(profile)" class="browser-session">
                  <div class="browser-actions">
                    <button class="btn btn--small" type="button" :disabled="busyWith(profile)" @click="loginProfile(profile)">
                      {{ t('browser.login') }}
                    </button>
                    <button class="btn btn--small" type="button" :disabled="busyWith(profile)" @click="logoutProfile(profile)">
                      {{ t('browser.logout') }}
                    </button>
                    <span class="browser-origin">{{ t('authManager.origin') }}: {{ profile.origin }}</span>
                  </div>
                  <p
                    v-if="statuses[profile.id]"
                    class="browser-status"
                    :class="`browser-status--${statuses[profile.id].kind}`"
                    role="status"
                  >
                    {{ t(statuses[profile.id].key) }}
                  </p>
                  <p class="hint">{{ cookieText(profile.id) }}</p>
                </div>
              </li>
            </ul>
          </section>

          <section v-if="formOpen" class="section form">
            <h3>{{ editingId ? t('authManager.editProfile') : t('authManager.new') }}</h3>
            <div class="field">
              <label class="field-label" for="auth-manager-provider">{{ t('authManager.provider') }}</label>
              <select id="auth-manager-provider" ref="providerSelect" v-model="providerId" class="control" @change="onProviderChange">
                <option v-for="item in providers" :key="item.id" :value="item.id">{{ localize(item.name) }}</option>
              </select>
            </div>
            <div class="field">
              <label class="field-label" for="auth-manager-name">{{ t('authManager.name') }}</label>
              <input
                id="auth-manager-name"
                v-model="profileName"
                class="control"
                type="text"
                spellcheck="false"
                :placeholder="t('authManager.namePlaceholder')"
              />
            </div>
            <div v-if="providerId === BROWSER" class="field">
              <label class="field-label" for="auth-manager-origin">{{ t('authManager.origin') }}</label>
              <input
                id="auth-manager-origin"
                v-model="browserOrigin"
                class="control"
                type="text"
                spellcheck="false"
                placeholder="https://api.example.com"
              />
            </div>
            <p v-if="missingProvider" class="error">
              {{ t('authManager.providerMissing', { provider: providerId }) }}
            </p>
            <div v-for="field in provider?.fields ?? []" :key="field.key" class="field">
              <label class="field-label" :for="`auth-manager-${field.key}`">
                {{ localize(field.label) }}
                <span v-if="field.optional" class="field-optional">· {{ t('authManager.optional') }}</span>
              </label>
              <div class="field-row">
                <select
                  v-if="field.options?.length"
                  :id="`auth-manager-${field.key}`"
                  v-model="values[field.key]"
                  class="control"
                >
                  <option v-for="option in field.options" :key="option" :value="option">
                    {{ localize(option, `authProvider.${field.key}.${option}`) }}
                  </option>
                </select>
                <input
                  v-else
                  :id="`auth-manager-${field.key}`"
                  v-model="values[field.key]"
                  class="control"
                  :type="field.secret && !revealed[field.key] ? 'password' : 'text'"
                  spellcheck="false"
                  autocomplete="off"
                />
                <button
                  v-if="field.secret"
                  class="btn btn--small"
                  type="button"
                  @click="revealed[field.key] = !revealed[field.key]"
                >
                  {{ revealed[field.key] ? t('authManager.hideSecret') : t('authManager.showSecret') }}
                </button>
              </div>
              <div v-if="jwtByField[field.key]" class="jwt">
                <strong>{{ t('authManager.jwtPreview') }}</strong>
                <span v-if="jwtByField[field.key].subject">
                  {{ t('authManager.jwtSubject') }}: {{ jwtByField[field.key].subject }}
                </span>
                <span v-if="jwtByField[field.key].issuer">
                  {{ t('authManager.jwtIssuer') }}: {{ jwtByField[field.key].issuer }}
                </span>
                <span
                  v-if="jwtByField[field.key].expiresAt !== null"
                  :class="jwtByField[field.key].expired ? 'jwt--expired' : 'jwt--ok'"
                >
                  {{ jwtByField[field.key].expired ? t('authManager.jwtExpired') : t('authManager.jwtExpires') }}:
                  {{ new Date(jwtByField[field.key].expiresAt ?? 0).toLocaleString(locale) }}
                </span>
                <span v-else>{{ t('authManager.jwtNoExp') }}</span>
                <details>
                  <summary>{{ t('authManager.payload') }}</summary>
                  <pre>{{ JSON.stringify(jwtByField[field.key].payload, null, 2) }}</pre>
                </details>
              </div>
            </div>

            <div v-if="providerId === BROWSER" class="browser-hints">
              <p class="hint">{{ t('browser.hint') }}</p>
              <p class="hint">{{ t('browser.csrfHint') }}</p>
            </div>

            <label v-if="persistent" class="check">
              <input v-model="remember" type="checkbox" />
              {{ t('authManager.remember') }}
            </label>
            <p v-else class="hint">{{ t('authManager.sessionOnly') }}</p>

            <div class="headers">
              <div class="section-head">
                <span class="section-title">{{ t('authManager.extraHeaders') }}</span>
                <button
                  class="btn btn--small"
                  type="button"
                  @click="headers.push({ name: '', value: '' })"
                >
                  {{ t('authManager.addHeader') }}
                </button>
              </div>
              <p class="hint">{{ t('authManager.extraHeadersHint') }}</p>
              <div v-for="(header, index) in headers" :key="index" class="header-row">
                <input
                  v-model="header.name"
                  class="control"
                  type="text"
                  spellcheck="false"
                  :placeholder="t('authManager.headerName')"
                  :aria-label="t('authManager.headerName')"
                />
                <input
                  v-model="header.value"
                  class="control"
                  type="text"
                  spellcheck="false"
                  :placeholder="t('authManager.headerValue')"
                  :aria-label="t('authManager.headerValue')"
                />
                <button class="btn btn--small" type="button" @click="headers.splice(index, 1)">
                  {{ t('authManager.remove') }}
                </button>
              </div>
            </div>

            <p v-if="!effectiveOrigin && providerId !== BROWSER" class="hint">{{ t('authManager.noOrigin') }}</p>
            <p v-if="formError" class="error">{{ t('browser.failed') }}</p>
            <div class="actions">
              <button class="btn btn--primary" type="button"
                :disabled="saving || !effectiveOrigin || !provider || provider.fields.some(field => !field.optional && !values[field.key])"
                @click="saveProfile">
                {{ t('authManager.save') }}
              </button>
              <button class="btn" type="button" @click="cancelEdit">{{ t('authManager.cancel') }}</button>
            </div>
          </section>
        </template>
        <p v-else class="hint">{{ t('authManager.noSource') }}</p>
      </div>
  </dialog>
</template>

<style scoped>
.manager::backdrop {
  background: color-mix(in srgb, var(--bg) 75%, transparent);
}
.manager[open] {
  display: flex;
  flex-direction: column;
  padding: 0;
  width: min(660px, 94vw);
  max-height: 90vh;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  color: var(--text);
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border);
}
.title {
  flex: 1;
  font-size: 17px;
  font-weight: 600;
}
.close-btn {
  padding: 4px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.close-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.body {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 18px;
  overflow-y: auto;
  background: var(--bg);
}
.meta {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 6px 12px;
  padding: 12px;
  border-radius: 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  margin: 0;
  font-size: 12px;
}
.meta dt {
  color: var(--muted);
}
.meta dd {
  margin: 0;
  overflow-wrap: anywhere;
  font-family: var(--font-mono);
}
.section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.section h3,
.section-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.count {
  padding: 2px 6px;
  font-size: 11px;
  color: var(--muted);
  background: var(--panel);
  border-radius: 4px;
}
.modes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
}
.modes h3 { grid-column: 1 / -1; }
.mode, .profile {
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.mode:hover, .profile:hover { background: var(--hover); }
.mode:has(:checked), .profile:has(:checked) {
  border-color: var(--accent);
  background: var(--selected);
}
.manager input { accent-color: var(--accent); }
.empty {
  border: 1px dashed var(--border);
  border-radius: 8px;
  text-align: center;
  padding: 22px 10px;
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mode,
.check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}
.profiles {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.profile {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.profile-row {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  gap: 6px;
}
.browser-session {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 6px;
  border-top: 1px dashed var(--border);
}
.browser-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.browser-origin {
  color: var(--muted);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.browser-status {
  margin: 0;
  font-size: 11px;
}
.browser-status--info {
  color: var(--muted);
}
.browser-status--ok {
  color: var(--success);
}
.browser-status--error {
  color: var(--danger);
}
.browser-session .hint {
  overflow-wrap: anywhere;
}
.browser-hints {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.profile-main {
  flex: 1 1 180px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.profile-info {
  display: grid;
  gap: 3px;
  overflow-wrap: anywhere;
}
.profile-name {
  font-size: 13px;
  font-weight: 600;
}
.profile-provider {
  flex: none;
  color: var(--muted);
  font-size: 11px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field-label {
  color: var(--muted);
  font-size: 12px;
}
.field-row,
.header-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.control {
  flex: 1;
  min-width: 0;
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
}
.control:focus {
  outline: none;
  border-color: var(--accent);
}
.btn {
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
}
.btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.btn--small {
  flex: none;
  padding: 4px 8px;
  font-size: 11px;
}
.btn--primary {
  border-color: var(--accent);
  background: var(--selected);
  font-weight: 600;
}
.btn--danger:hover:not(:disabled) {
  border-color: var(--danger);
  color: var(--danger);
}
.hint {
  margin: 0;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.4;
}
.error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--danger);
  border-radius: 6px;
  color: var(--danger);
  font-size: 12px;
}
.headers {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.jwt {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  font-size: 11px;
}
.jwt strong {
  color: var(--muted);
  font-size: 10px;
  letter-spacing: 0.04em;
}
.jwt--ok {
  color: var(--success);
}
.jwt--expired {
  color: var(--danger);
}
.actions {
  display: flex;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.jwt pre { max-width: 100%; overflow: auto; }
.jwt details { min-width: 0; }
@media (max-width: 480px) {
  .head { flex-wrap: wrap; }
  .body { padding: 12px; }
  .meta { grid-template-columns: minmax(0, 1fr); }
  .header-row { flex-direction: column; align-items: stretch; }
}
</style>
