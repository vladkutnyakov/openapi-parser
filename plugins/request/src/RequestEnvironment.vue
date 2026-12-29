<script setup lang="ts">
import { t } from '@qapi/plugin-sdk/i18n';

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
  margin-bottom: 8px;
}
.field span {
  display: block;
  margin-bottom: 3px;
  color: var(--muted);
  font-size: 11px;
}
.field select {
  width: 100%;
  padding: 5px 7px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
</style>
