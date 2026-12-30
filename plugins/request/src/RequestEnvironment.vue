<script setup lang="ts">
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

defineProps<{
  servers: Array<{ url: string; description?: string }>;
  modelValue: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

function onChange(event: Event) {
  emit('update:modelValue', (event.target as HTMLSelectElement).value);
}
</script>

<template>
  <div v-if="servers.length > 1" class="environment">
    <select
      :value="modelValue"
      :aria-label="t('requestAuth.environment')"
      :title="t('requestAuth.environment')"
      @change="onChange"
    >
      <option v-for="server in servers" :key="server.url" :value="server.url">
        {{ server.description || server.url }}
      </option>
    </select>
  </div>
</template>

<style scoped>
.environment {
  flex: none;
  min-width: 0;
}
.environment select {
  max-width: 220px;
  height: var(--control-height, 30px);
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: 12px var(--font-mono);
}
.environment select:focus {
  outline: none;
  border-color: var(--accent);
}
</style>
