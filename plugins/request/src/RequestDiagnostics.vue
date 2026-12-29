<script setup lang="ts">
import { computed } from 'vue';
import type { EndpointEntry, OpenApiSpec } from '@qapi/core';
import type { AuthService, HostRequestResult } from '@qapi/plugin-sdk';
import { t } from '@qapi/plugin-sdk/i18n';
import { isAnonymousRequest, openAuthEditor, responseToken } from './requestAuth';

const props = defineProps<{
  result: HostRequestResult;
  source: string;
  spec: OpenApiSpec | null;
  endpoint: EndpointEntry | null;
  serverUrl?: string;
  auth?: AuthService;
}>();

const status = computed(() =>
  props.result.ok && (props.result.status === 401 || props.result.status === 403)
    ? props.result.status
    : 0,
);
const wwwAuthenticate = computed(() => {
  if (!props.result.ok) return '';
  const header = Object.entries(props.result.headers)
    .find(([name]) => name.toLowerCase() === 'www-authenticate');
  return header?.[1] ?? '';
});
const anonymous = computed(() => isAnonymousRequest(props.spec, props.endpoint));
const token = computed(() => responseToken(props.result));

function configure() {
  if (!props.auth || !props.source) return;
  openAuthEditor(props.auth, props.source, props.spec, props.endpoint, props.serverUrl);
}

function useToken() {
  if (!props.auth || !props.source || !token.value) return;
  openAuthEditor(
    props.auth,
    props.source,
    props.spec,
    props.endpoint,
    props.serverUrl,
    token.value.value,
  );
}
</script>

<template>
  <div v-if="status" class="diagnostics" role="status">
    <p class="error">
      {{ t(status === 401 ? 'requestAuth.diagnostics401' : 'requestAuth.diagnostics403') }}
    </p>
    <p v-if="wwwAuthenticate" class="hint">
      {{ t('requestAuth.wwwAuthenticate', { value: wwwAuthenticate }) }}
    </p>
    <p v-if="anonymous" class="hint">{{ t('requestAuth.diagnosticsAnonymous') }}</p>
    <div class="actions">
      <button v-if="auth" type="button" class="action" @click="configure">
        {{ t('requestAuth.setupAction') }}
      </button>
      <button v-if="auth && token" type="button" class="action" @click="useToken">
        {{ t('requestAuth.useToken') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.diagnostics {
  margin-top: 8px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.error,
.hint {
  margin: 0 0 4px;
  font-size: 12px;
}
.error {
  color: var(--danger);
}
.hint {
  color: var(--muted);
  font-size: 11px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.action {
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--text);
  font-size: 11px;
  cursor: pointer;
}
.action:hover {
  background: var(--hover);
}
</style>
