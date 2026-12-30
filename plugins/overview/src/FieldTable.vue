<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { flattenFieldRows, type FieldRow } from './schema-fields';
import { schemaChips } from './schema-chips';

const props = defineProps<{ rows: FieldRow[] }>();
const emit = defineEmits<{ openSchema: [name: string] }>();
const expanded = ref(new Set<string>());

watch(() => props.rows, () => {
  expanded.value = new Set();
});

const visibleRows = computed(() => flattenFieldRows(props.rows, expanded.value));

function toggle(row: FieldRow) {
  const next = new Set(expanded.value);
  if (next.has(row.key)) next.delete(row.key);
  else next.add(row.key);
  expanded.value = next;
}

function issueText(row: FieldRow): string {
  if (row.issue === 'recursive') return t('docs.schemaRecursive');
  if (row.issue === 'unresolved') return t('docs.schemaUnresolved');
  return '';
}

function chips(row: FieldRow): string[] {
  return schemaChips({ constraints: row.constraints, defaultValue: row.defaultValue, readOnly: row.readOnly });
}

function enumSummary(row: FieldRow): string {
  const first = row.enumValues[0] === '' ? '""' : row.enumValues[0] ?? '';
  return t('docs.enumSummary', { count: row.enumValues.length, first });
}

function openRow(row: FieldRow, event: MouseEvent) {
  if (!row.schemaName || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  emit('openSchema', row.schemaName);
}
</script>

<template>
  <div class="field-table">
    <div class="field labels">
      <span>{{ t('docs.columnName') }}</span>
      <span>{{ t('docs.columnDescription') }}</span>
      <span>{{ t('docs.columnType') }}</span>
      <span>{{ t('docs.example') }}</span>
    </div>
    <div v-for="{ row, depth } in visibleRows" :key="row.key" class="field">
      <div class="name-cell" :style="{ '--depth': depth }">
        <button
          v-if="row.children.length"
          class="field-toggle"
          type="button"
          :aria-expanded="expanded.has(row.key)"
          :aria-label="t('docs.toggleSchemaNode')"
          @click="toggle(row)"
        >
          <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path d="M4 2.5 7.5 6 4 9.5" />
          </svg>
        </button>
        <span v-else class="field-toggle-space" aria-hidden="true"></span>
        <code :class="{ 'name-service': row.service }">{{ row.name }}</code>
        <span v-if="row.required" class="required" role="img" :aria-label="t('docs.required')" :title="t('docs.required')">*</span>
      </div>
      <div class="desc-cell">
        <span v-if="row.description">{{ row.description }}</span>
        <span v-else-if="!chips(row).length" class="desc-empty" aria-hidden="true">—</span>
        <span v-for="(chip, index) in chips(row)" :key="index" class="chip">{{ chip }}</span>
      </div>
      <div class="type-cell">
        <details v-if="row.enumValues.length" class="enum" :title="row.schemaName ? t('docs.openSchema') : row.type">
          <summary @click="openRow(row, $event)">{{ enumSummary(row) }}</summary>
          <div class="enum-values">
            <code v-for="(value, index) in row.enumValues" :key="index">{{ value }}</code>
          </div>
        </details>
        <code
          v-else
          class="type"
          :class="{ 'type--link': row.schemaName }"
          :title="row.schemaName ? t('docs.openSchema') : undefined"
          @click="openRow(row, $event)"
        >{{ row.type }}</code>
        <span v-if="row.issue" class="issue">{{ issueText(row) }}</span>
      </div>
      <div class="example-cell">
        <span v-if="row.example" class="narrow-label">{{ t('docs.example') }}: </span>
        <code v-if="row.example">{{ row.example }}</code>
      </div>
    </div>
  </div>
</template>

<style scoped>
.field-table {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 8px;
}
.field {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1.65fr) minmax(0, 1fr) minmax(0, 0.9fr);
  gap: 10px;
  align-items: start;
  padding: 12px;
  overflow-wrap: anywhere;
}
.field + .field {
  border-top: 1px solid var(--border);
}
.labels {
  padding-block: 8px;
  background: var(--bg);
  color: var(--muted);
  font-size: 12px;
}
.labels > span:first-child {
  padding-left: 18px;
}
.name-cell {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  padding-left: calc(var(--depth, 0) * 14px);
}
.name-cell code {
  color: var(--text);
  font: 12px/1.6 var(--font-mono);
}
.name-service {
  color: var(--muted);
  font-style: italic;
}
.field-toggle,
.field-toggle-space {
  flex: none;
  width: 14px;
  height: 16px;
}
.field-toggle {
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.field-toggle svg {
  width: 12px;
  height: 12px;
  transition: transform 120ms;
}
.field-toggle[aria-expanded='true'] svg {
  transform: rotate(90deg);
}
.field-toggle:hover {
  background: var(--hover);
  color: var(--text);
}
.field-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.required {
  color: var(--danger);
  font-weight: 600;
}
.type-cell {
  min-width: 0;
}
.type,
.enum summary {
  color: var(--hl-title);
  font: 12px/1.6 var(--font-mono);
}
.type--link:hover {
  text-decoration: underline;
  cursor: pointer;
}
.enum {
  min-width: 0;
}
.enum summary {
  cursor: pointer;
  overflow-wrap: anywhere;
}
.enum-values {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}
.enum-values code {
  max-width: 100%;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--bg);
  color: var(--text);
  font: 11px/1.4 var(--font-mono);
}
.example-cell {
  min-width: 0;
}
.example-cell code {
  color: var(--text);
  font: 12px/1.6 var(--font-mono);
  overflow-wrap: anywhere;
}
.narrow-label {
  display: none;
  color: var(--muted);
  font-size: 12px;
}
.issue {
  display: block;
  color: var(--warning);
  font-size: 11px;
}
.desc-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}
.desc-empty {
  color: var(--muted);
}
.chip {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--muted);
  font: 11px/1.5 var(--font-mono);
}
@container field-pane (max-width: 450px) {
  .labels {
    display: none;
  }
  .field:not(.labels) {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    gap: 5px 10px;
  }
  .desc-cell {
    grid-column: 1 / -1;
    order: 3;
  }
  .example-cell {
    grid-column: 1 / -1;
    order: 4;
  }
  .desc-empty {
    display: none;
  }
  .narrow-label {
    display: inline;
  }
}
</style>
