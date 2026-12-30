<script setup lang="ts">
import { computed } from 'vue';
import type { OpenApiSpec, SchemaObject } from '@vladkutnyakov/qapi-core';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import FieldTable from './FieldTable.vue';
import { buildSchemaFieldTree } from './schema-fields';
import { schemaChips } from './schema-chips';

const props = defineProps<{
  schema: SchemaObject | boolean;
  spec: OpenApiSpec;
  example?: unknown;
}>();

const tree = computed(() => buildSchemaFieldTree(props.schema, props.spec, props.example));
const rootChips = computed(() => schemaChips(tree.value));
const issueText = computed(() => {
  if (tree.value.issue === 'recursive') return t('docs.schemaRecursive');
  if (tree.value.issue === 'unresolved') return t('docs.schemaUnresolved');
  return '';
});
</script>

<template>
  <p v-if="tree.issue" class="hint">{{ issueText }}</p>
  <template v-else-if="!tree.rows.length">
    <p class="root-type"><code>{{ tree.label }}</code></p>
    <p v-if="tree.description" class="hint">{{ tree.description }}</p>
    <div v-if="rootChips.length" class="root-chips">
      <span v-for="(chip, index) in rootChips" :key="index" class="chip">{{ chip }}</span>
    </div>
  </template>
  <FieldTable v-else :rows="tree.rows" />
</template>

<style scoped>
.root-type {
  margin: 0;
}
.root-type code {
  color: var(--hl-title);
  font: 12px/1.6 var(--font-mono);
  overflow-wrap: anywhere;
}
.root-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 8px;
}
.chip {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--muted);
  font: 11px/1.5 var(--font-mono);
}
</style>
