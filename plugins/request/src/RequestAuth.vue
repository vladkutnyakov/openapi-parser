<script setup lang="ts">
import { computed } from 'vue';
import type { EndpointEntry, OpenApiSpec } from '@vladkutnyakov/qapi-core';
import type { AuthService } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { authSuggestions, isAnonymousRequest, openAuthEditor } from './requestAuth';

const props = defineProps<{
  source: string;
  endpoint: EndpointEntry;
  spec: OpenApiSpec | null;
  serverUrl?: string;
  auth: AuthService;
}>();

// AuthService читает реактивные карты платформы, поэтому computed сам обновляется
// после сохранения профиля или смены выбора.
const profiles = computed<ReturnType<AuthService['list']>>(() =>
  props.source ? (props.auth.list(props.source) ?? []) : [],
);
const current = computed(() =>
  props.source ? (props.auth.selection(props.source, props.endpoint.id) ?? '') : '',
);
const inherited = computed(() => {
  if (!props.source) return '';
  return isAnonymousRequest(props.spec, props.endpoint)
    ? 'none'
    : (props.auth.selection(props.source) ?? '');
});

const suggestions = computed(() => authSuggestions(props.spec, props.endpoint));
const scopes = computed(() => [...new Set(suggestions.value.flatMap((item) => item.scopes))]);

function selectionLabel(id: string): string {
  if (!id) return t('requestAuth.inherit');
  if (id === 'none') return t('requestAuth.none');
  if (id === 'session') return t('requestAuth.session');
  return profiles.value.find((profile) => profile.id === id)?.name ?? t('requestAuth.missingProfile');
}

const options = computed(() => {
  const list = [
    {
      value: '',
      label: inherited.value
        ? t('requestAuth.inheritWith', { value: selectionLabel(inherited.value) })
        : t('requestAuth.inherit'),
    },
    { value: 'none', label: t('requestAuth.none') },
    { value: 'session', label: t('requestAuth.session') },
    ...profiles.value.map((profile) => ({
      value: profile.id,
      label: `${profile.name} · ${profile.origin}`,
    })),
  ];
  if (current.value && !list.some((item) => item.value === current.value)) {
    list.push({ value: current.value, label: t('requestAuth.missingProfile') });
  }
  return list;
});

function onSelect(event: Event) {
  props.auth.select(props.source, (event.target as HTMLSelectElement).value, props.endpoint.id);
}

function openEditor() {
  openAuthEditor(props.auth, props.source, props.spec, props.endpoint, props.serverUrl);
}
</script>

<template>
  <div v-if="source" class="auth">
    <div class="field">
      <label>
        <span class="field-name">{{ t('requestAuth.label') }}</span>
        <select :value="current" @change="onSelect">
          <option v-for="item in options" :key="item.value" :value="item.value">
            {{ item.label }}
          </option>
        </select>
      </label>
      <button type="button" class="action" @click="openEditor">
        {{ t('requestAuth.setup') }}
      </button>
    </div>
    <p v-if="suggestions.length" class="hint">
      {{ t('requestAuth.suggestions', { schemes: suggestions.map((item) => item.scheme).join(', ') }) }}
    </p>
    <p v-if="scopes.length" class="hint">{{ t('requestAuth.scopes', { scopes: scopes.join(', ') }) }}</p>
  </div>
</template>

<style scoped>
.auth {
  margin-bottom: 12px;
}
.field {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  margin-bottom: 4px;
}
.field label {
  flex: 1;
  min-width: 0;
}
.field span,
.hint {
  color: var(--muted);
  font-size: 12px;
}
.field span {
  display: block;
  margin-bottom: 4px;
}
.field select,
.action {
  min-height: var(--control-height, 30px);
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: 12px var(--font-ui);
}
.field select {
  width: 100%;
}
.action {
  flex: none;
  cursor: pointer;
}
.action:hover {
  background: var(--hover);
  border-color: var(--accent);
}
.hint {
  margin: 8px 0 0;
  line-height: 1.5;
}
</style>
