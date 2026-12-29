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
  <div v-if="servers.length > 1" class="field">
    <label>
      <span class="field-name">{{ t('requestAuth.environment') }}</span>
      <select :value="modelValue" @change="onChange">
        <option v-for="server in servers" :key="server.url" :value="server.url">
          {{ server.description ? `${server.description} — ${server.url}` : server.url }}
        </option>
      </select>
    </label>
  </div>
</template>

<style scoped>
.field {
  margin-bottom: 10px;
}
.field label {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  gap: 10px;
}
.field span {
  color: var(--muted);
  font-size: 12px;
}
.field select {
  width: 100%;
  height: var(--control-height, 30px);
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: 12px var(--font-mono);
}
.field select:focus {
  outline: none;
  border-color: var(--accent);
}
@media (max-width: 480px) {
  .field label { grid-template-columns: 1fr; gap: 4px; }
}
</style>
