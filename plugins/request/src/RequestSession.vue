<script setup lang="ts">
import { ref, useId } from 'vue';
import type { HostBridge, HostStorage } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

const props = defineProps<{
  source: string;
  session?: HostBridge['requestSession'];
  storage: HostStorage;
}>();
const key = `openapi-parser:login-url:${props.source}`;
const url = ref(props.storage.get(key) ?? '');
const busy = ref(false);
const notice = ref<'request.loginFailed' | 'request.logoutFailed' | 'request.sessionCleared'>();
const hintId = useId();

async function login() {
  const address = url.value.trim();
  if (!props.session || busy.value || !address) return;
  busy.value = true;
  notice.value = undefined;
  try {
    if (await props.session.login(props.source, address)) props.storage.set(key, address);
    else notice.value = 'request.loginFailed';
  } catch {
    notice.value = 'request.loginFailed';
  } finally {
    busy.value = false;
  }
}

async function logout() {
  if (!props.session || busy.value) return;
  busy.value = true;
  notice.value = undefined;
  try {
    await props.session.logout(props.source);
    notice.value = 'request.sessionCleared';
  } catch {
    notice.value = 'request.logoutFailed';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div v-if="session" class="session" @keydown.enter.stop>
    <label class="address">
      <span>{{ t('request.loginUrl') }}</span>
      <input
        v-model="url"
        type="url"
        :aria-describedby="hintId"
        :disabled="busy"
        spellcheck="false"
        @keydown.enter.exact.prevent="login"
      />
    </label>
    <button type="button" class="action" :disabled="busy || !url.trim()" @click="login">
      {{ t('request.login') }}
    </button>
    <button type="button" class="action" :disabled="busy" @click="logout">
      {{ t('request.logout') }}
    </button>
    <p :id="hintId" class="hint">{{ t('request.loginHint') }}</p>
    <p v-if="notice" class="hint" :class="{ error: notice !== 'request.sessionCleared' }" role="status">
      {{ t(notice) }}
    </p>
  </div>
</template>

<style scoped>
.session {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px;
  margin-bottom: 12px;
}
.address {
  flex: 1 1 210px;
  min-width: 0;
}
.address span,
.hint {
  color: var(--muted);
  font-size: 12px;
}
.address span {
  display: block;
  margin-bottom: 4px;
}
.address input,
.action {
  min-height: var(--control-height, 30px);
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: 12px var(--font-ui);
}
.address input {
  width: 100%;
}
.action {
  cursor: pointer;
}
.action:hover:enabled {
  background: var(--hover);
  border-color: var(--accent);
}
.action:disabled {
  opacity: 0.6;
  cursor: default;
}
.hint {
  flex-basis: 100%;
  margin: 0;
  line-height: 1.5;
}
.error {
  color: var(--danger);
}
</style>
