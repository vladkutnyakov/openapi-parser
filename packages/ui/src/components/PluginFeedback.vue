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
    <dialog ref="dialog" aria-labelledby="plugin-dialog-title" @cancel="modal = undefined">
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
dialog, .plugin-notice {
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 16px;
  overflow-wrap: anywhere;
  max-width: min(680px, 85vw);
}
dialog { max-height: 80vh; }
header { display: flex; justify-content: space-between; gap: 20px; align-items: center; }
button { color: var(--accent); background: transparent; border: 0; cursor: pointer; }
pre { white-space: pre-wrap; }
.plugin-notice { position: fixed; bottom: 20px; right: 20px; z-index: 10000; max-height: 40vh; overflow: auto; }
</style>
