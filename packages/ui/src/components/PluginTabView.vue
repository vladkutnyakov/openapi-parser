<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { getHost } from '@qapi/platform';
import { t } from '@qapi/plugin-sdk/i18n';

const props = defineProps<{ text: string }>();
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => props.text, () => {
  copied.value = false;
  clearTimeout(copiedTimer);
});

onBeforeUnmount(() => clearTimeout(copiedTimer));

async function copy(): Promise<void> {
  try {
    await getHost().copyText(props.text);
    copied.value = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copied.value = false), 1500);
  } catch {
    // недоступный буфер обмена не должен ронять вкладку плагина
  }
}
</script>

<template>
  <div class="plugin-tab">
    <div class="plugin-tab-bar">
      <button class="copy-btn" type="button" @click="copy">
        {{ copied ? t('output.copied') : t('output.copy') }}
      </button>
    </div>
    <pre class="plugin-tab-text">{{ text }}</pre>
  </div>
</template>

<style scoped>
.plugin-tab {
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.plugin-tab-bar {
  display: flex;
  justify-content: flex-end;
}
.copy-btn {
  padding: 3px 10px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}
.copy-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.copy-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.plugin-tab-text {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: var(--text);
  font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
}
</style>
