<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useAuth } from '@qapi/platform';
import type { AuthProfile, AuthProvider } from '@qapi/plugin-sdk';
import { en, locale, ru, t, type MessageKey } from '@qapi/plugin-sdk/i18n';
import { jwtInfo, type JwtInfo } from '../jwt-info';

const {
  providers, profiles, editor, persistent, vaultError, selection, select, save, remove, open,
} = useAuth();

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

const provider = computed(() => providers.value.find((item) => item.id === providerId.value));
const missingProvider = computed(() => Boolean(providerId.value) && !provider.value);
const currentSelection = computed(() => selection(source.value) || 'session');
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
}, { immediate: true, flush: 'sync' });

watch(providers, (list) => {
  if (!formOpen.value || providerId.value || !list.length) return;
  providerId.value = list[0].id;
  values.value = defaultsFor(provider.value, values.value);
});

function close() {
  editor.value = null;
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') close();
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));

function startNew() {
  editingId.value = null;
  formOpen.value = true;
  providerId.value = providers.value[0]?.id ?? '';
  values.value = defaultsFor(provider.value, {});
  profileName.value = '';
  remember.value = false;
  headers.value = [];
  revealed.value = {};
}

function startEdit(profile: AuthProfile) {
  open(source.value, profile.origin || origin.value, profile.providerId, profile.values);
  editingId.value = profile.id;
  formOpen.value = true;
  profileName.value = profile.name;
  remember.value = profile.remember ?? false;
  headers.value = (profile.headers ?? []).map((header) => ({ ...header }));
  deletingId.value = null;
}

function cancelEdit() {
  editingId.value = null;
  formOpen.value = false;
}

function onProviderChange() {
  const allowed = new Set(provider.value?.fields.map((field) => field.key));
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(values.value)) {
    if (allowed.has(key)) next[key] = value;
  }
  values.value = defaultsFor(provider.value, next);
  revealed.value = {};
}

function saveProfile() {
  const current = provider.value;
  if (!current || !source.value) return;
  save(source.value, {
    id: editingId.value ?? '',
    name: profileName.value.trim() || localize(current.name),
    origin: origin.value,
    providerId: current.id,
    values: { ...values.value },
    remember: persistent.value ? remember.value : false,
    headers: headers.value
      .map((header) => ({ name: header.name.trim(), value: header.value }))
      .filter((header) => header.name),
  });
  editingId.value = null;
  formOpen.value = false;
}

function removeProfile(profile: AuthProfile) {
  if (deletingId.value !== profile.id) {
    deletingId.value = profile.id;
    return;
  }
  remove(source.value, profile.id);
  deletingId.value = null;
  if (editingId.value === profile.id) formOpen.value = false;
}

function choose(value: string) {
  if (!source.value) return;
  select(source.value, value);
}
</script>

<template>
  <div class="overlay" @click.self="close">
    <div class="manager" role="dialog" aria-modal="true" :aria-label="t('authManager.title')">
      <header class="head">
        <span class="title">{{ t('authManager.title') }}</span>
        <button class="close-btn" type="button" :title="t('authManager.close')" :aria-label="t('authManager.close')" @click="close">
          ✕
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

          <section class="section">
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

          <section class="section">
            <div class="section-head">
              <h3>{{ t('authManager.profiles') }}</h3>
              <button class="btn btn--small" type="button" @click="startNew">{{ t('authManager.new') }}</button>
            </div>
            <p v-if="!profiles.length" class="hint">{{ t('authManager.empty') }}</p>
            <ul v-else class="profiles">
              <li v-for="profile in profiles" :key="profile.id" class="profile">
                <label class="profile-main">
                  <input type="radio" name="auth-manager-mode" :checked="currentSelection === profile.id" @change="choose(profile.id)" />
                  <span class="profile-name">{{ profile.name }}</span>
                  <span class="profile-provider">{{ providerName(profile.providerId) }}</span>
                </label>
                <button class="btn btn--small" type="button" @click="startEdit(profile)">{{ t('authManager.edit') }}</button>
                <button class="btn btn--small btn--danger" type="button" @click="removeProfile(profile)">
                  {{ deletingId === profile.id ? t('authManager.confirmDelete') : t('authManager.delete') }}
                </button>
              </li>
            </ul>
          </section>

          <section v-if="formOpen" class="section form">
            <h3>{{ editingId ? t('authManager.editProfile') : t('authManager.new') }}</h3>
            <div class="field">
              <label class="field-label" for="auth-manager-provider">{{ t('authManager.provider') }}</label>
              <select id="auth-manager-provider" v-model="providerId" class="control" @change="onProviderChange">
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

            <div class="actions">
              <button class="btn btn--primary" type="button"
                :disabled="!origin || !provider || provider.fields.some(field => !field.optional && !values[field.key])"
                @click="saveProfile">
                {{ t('authManager.save') }}
              </button>
              <button class="btn" type="button" @click="cancelEdit">{{ t('authManager.cancel') }}</button>
            </div>
          </section>
        </template>
        <p v-else class="hint">{{ t('authManager.noSource') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(0, 0, 0, 0.55);
}
.manager {
  display: flex;
  flex-direction: column;
  width: min(620px, 100%);
  max-height: 90vh;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  color: var(--text);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
}
.head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.title {
  flex: 1;
  font-size: 14px;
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
  gap: 12px;
  padding: 12px 14px 14px;
  overflow-y: auto;
}
.meta {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 10px;
  margin: 0;
  font-size: 12px;
}
.meta dt {
  color: var(--muted);
}
.meta dd {
  margin: 0;
  overflow-wrap: anywhere;
  font-family: ui-monospace, Consolas, monospace;
}
.section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.section h3,
.section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  letter-spacing: 0.04em;
  text-transform: uppercase;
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
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
}
.profile-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.profile-name {
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  background: var(--accent);
  color: #fff;
}
.btn--primary:hover:not(:disabled) {
  color: #fff;
  filter: brightness(1.1);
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
  padding-top: 4px;
}
</style>
