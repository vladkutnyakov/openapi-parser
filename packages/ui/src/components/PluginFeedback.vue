<script setup lang="ts">
import { ref, watchPostEffect } from 'vue';
import { modal, notice } from '@qapi/platform';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

const dialog = ref<HTMLDialogElement>();
watchPostEffect(() => {
  if (modal.value) dialog.value?.showModal();
  else dialog.value?.close();
});
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      aria-labelledby="plugin-dialog-title"
      @cancel="modal = undefined"
      @click.self="modal = undefined"
    >
      <template v-if="modal">
        <header>
          <strong id="plugin-dialog-title">{{ modal.title }}</strong>
          <button type="button" @click="modal = undefined">{{ t('plugins.close') }}</button>
        </header>
        <pre>{{ modal.text }}</pre>
      </template>
    </dialog>
    <div v-if="notice" class="plugin-notice" role="status">{{ notice.text }}</div>
  </Teleport>
</template>

<style scoped>
dialog {
  width: min(680px, 85vw);
  max-height: 80vh;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  color: var(--text);
  overflow: hidden;
  overflow-wrap: anywhere;
}
dialog::backdrop {
  background: color-mix(in srgb, var(--bg) 75%, transparent);
}
header {
  display: flex;
  justify-content: space-between;
  gap: 20px;
  align-items: center;
  padding: 15px 18px;
  border-bottom: 1px solid var(--border);
  font-size: 15px;
}
button {
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: 12px var(--font-ui);
  cursor: pointer;
}
button:hover {
  background: var(--hover);
  border-color: var(--accent);
}
pre {
  max-height: 60vh;
  margin: 0;
  padding: 16px 18px;
  overflow: auto;
  color: var(--text);
  font: 12px/1.6 var(--font-mono);
  white-space: pre-wrap;
}
.plugin-notice {
  position: fixed;
  bottom: 20px;
  left: 50%;
  z-index: 10000;
  max-width: min(520px, 88vw);
  max-height: 40vh;
  padding: 10px 16px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
  color: var(--text);
  overflow-wrap: anywhere;
  box-shadow: 0 8px 28px color-mix(in srgb, var(--bg) 65%, transparent);
  transform: translateX(-50%);
}
</style>
