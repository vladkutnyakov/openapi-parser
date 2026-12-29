<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { EndpointEntry, OpenApiSpec } from '@vladkutnyakov/qapi-core';
import type { AuthService, HostRequestResult } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { isAnonymousRequest, mayNeedLogin, openAuthEditor, responseToken } from './requestAuth';

const props = defineProps<{
  result: HostRequestResult;
  source: string;
  spec: OpenApiSpec | null;
  endpoint: EndpointEntry | null;
  serverUrl?: string;
  auth?: AuthService;
  browserId?: string;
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
const offerLogin = computed(() => !!props.browserId && mayNeedLogin(props.result));
const busy = ref(false);
const failed = ref(false);
watch(() => [props.result, props.browserId], () => { failed.value = false; });

async function login() {
  if (!props.auth || !props.browserId || busy.value) return;
  busy.value = true;
  failed.value = false;
  try {
    failed.value = !await props.auth.login(props.source, props.browserId);
  } catch {
    failed.value = true;
  } finally {
    busy.value = false;
  }
}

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
  <div v-if="status || offerLogin || token" class="diagnostics" role="status">
    <p v-if="status" class="error">
      {{ t(status === 401 ? 'requestAuth.diagnostics401' : 'requestAuth.diagnostics403') }}
    </p>
    <p v-if="wwwAuthenticate" class="hint">
      {{ t('requestAuth.wwwAuthenticate', { value: wwwAuthenticate }) }}
    </p>
    <p v-if="anonymous" class="hint">{{ t('requestAuth.diagnosticsAnonymous') }}</p>
    <div class="actions">
      <button v-if="offerLogin" type="button" class="action" :disabled="busy" @click="login">
        {{ t('browser.relogin') }}
      </button>
      <span v-if="failed" class="error">{{ t('browser.failed') }}</span>
      <button v-if="status && auth && !offerLogin" type="button" class="action" @click="configure">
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
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
}
.error,
.hint {
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.5;
}
.error {
  color: var(--danger);
}
.hint {
  color: var(--muted);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.action {
  min-height: var(--control-height, 30px);
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: 12px var(--font-ui);
  cursor: pointer;
}
.action:hover {
  background: var(--hover);
  border-color: var(--accent);
}
</style>
