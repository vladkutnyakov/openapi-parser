<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  describeSchemaNode,
  isSchemaRef,
  refName,
  resolveJsonPointer,
  type OpenApiSpec,
  type SchemaDocChild,
  type SchemaObject,
} from '@vladkutnyakov/qapi-core';
import { t } from '../i18n';

const props = defineProps<{
  schema: SchemaObject | boolean;
  spec: OpenApiSpec;
  /** Объекты пути от корня дерева: единственная защита от бесконечной рекурсии. */
  ancestors?: readonly object[];
  /** Описание ребёнка; без него компонент — корень дерева. */
  node?: SchemaDocChild;
  /** Встроенный в панель корень: без своей шапки и без кнопки «Схема». */
  rootless?: boolean;
}>();
const emit = defineEmits<{ openSchema: [name: string] }>();

const doc = computed(() => describeSchemaNode(props.schema, props.spec, props.ancestors ?? []));
const isRoot = computed(() => props.node === undefined);
const enumOpen = ref(false);

/** Идём по $ref только внутри текущей спеки, чтобы прочитать enum и items. */
function resolveSchema(schema: SchemaObject | boolean): SchemaObject | boolean {
  let current = schema;
  const seen = new Set<object>();
  while (typeof current === 'object' && current !== null && typeof current.$ref === 'string') {
    if (seen.has(current)) break;
    seen.add(current);
    const next = resolveJsonPointer(props.spec, current.$ref);
    if (typeof next !== 'boolean' && (typeof next !== 'object' || next === null)) break;
    current = next as SchemaObject | boolean;
  }
  return current;
}

const resolvedSchema = computed(() => resolveSchema(props.schema));

const enumValues = computed(() => {
  const target = resolvedSchema.value;
  if (typeof target === 'boolean' || !Array.isArray(target.enum) || !target.enum.length) return null;
  if (!target.enum.every(value => value === null || typeof value !== 'object')) return null;
  return target.enum.map(value => (value === null ? 'null' : String(value)));
});

const arrayItem = computed(() => {
  const target = resolvedSchema.value;
  if (typeof target === 'boolean') return null;
  const isArray = Array.isArray(target.type)
    ? target.type.includes('array')
    : target.type === 'array' || target.items !== undefined;
  if (!isArray || !target.items) return null;
  const itemDoc = describeSchemaNode(target.items, props.spec, doc.value.ancestors);
  const itemLabel = typeof target.items.$ref === 'string' && isSchemaRef(target.items.$ref)
    ? refName(target.items.$ref)
    : itemDoc.label;
  return { schema: target.items, doc: itemDoc, name: itemLabel };
});

const displayLabel = computed(() => {
  if (arrayItem.value) {
    const suffix = doc.value.label.endsWith(' | null') ? ' | null' : '';
    return `${arrayItem.value.name}[]${suffix}`;
  }
  const schema = props.schema;
  if (typeof schema !== 'boolean' && typeof schema.$ref === 'string' && isSchemaRef(schema.$ref)) {
    const target = resolvedSchema.value;
    const nullable = schema.nullable === true || (typeof target !== 'boolean' && target.nullable === true);
    return `${refName(schema.$ref)}${nullable ? ' | null' : ''}`;
  }
  return doc.value.label;
});

const fieldChildren = computed(() => (arrayItem.value ? arrayItem.value.doc.children : doc.value.children));
const fieldAncestors = computed(() => (arrayItem.value ? arrayItem.value.doc.ancestors : doc.value.ancestors));

/** Ссылка на компонент спеки, по которой можно перейти Ctrl+кликом. */
const linkedSchema = computed(() => {
  const schema = arrayItem.value ? arrayItem.value.schema : props.schema;
  if (typeof schema === 'boolean' || typeof schema.$ref !== 'string' || !isSchemaRef(schema.$ref)) return undefined;
  const name = refName(schema.$ref);
  return props.spec.components?.schemas?.[name] ? name : undefined;
});

function typeClick(event: MouseEvent) {
  if (!linkedSchema.value || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  emit('openSchema', linkedSchema.value);
}
const rootless = computed(() => isRoot.value && props.rootless === true);

// Корень раскрыт, вложенные узлы закрыты: иначе десяток DTO — простыня на весь экран.
const open = ref(isRoot.value);

/** Имя поля или OpenAPI-ключ; номер ветки композиции — с единицы, так его ждут читать. */
const rowLabel = computed(() => {
  const node = props.node;
  if (!node) return '';
  if (node.kind === 'property') return node.name ?? '';
  if (node.kind === 'items' || node.kind === 'additionalProperties') return node.kind;
  return `${node.kind} ${(node.index ?? 0) + 1}`;
});

const required = computed(() => props.node?.required === true);
const isService = computed(() => props.node !== undefined && props.node.kind !== 'property');

// t() читает locale.value, поэтому только в computed: константа на этапе setup
// осталась бы на языке первого рендера.
const issueText = computed(() => {
  const issue = doc.value.issue;
  if (!issue) return '';
  return issue === 'recursive' ? t('docs.schemaRecursive') : t('docs.schemaUnresolved');
});

function formatValue(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

/** Компактные чипы под полем: ограничения, readOnly, default и пример из спеки. */
const chips = computed(() => {
  const out: string[] = [];
  for (const c of doc.value.constraints ?? []) {
    const value = 'value' in c ? String(c.value) : '';
    switch (c.kind) {
      case 'minimum':
        out.push(t('docs.constraintMin', { value }));
        break;
      case 'maximum':
        out.push(t('docs.constraintMax', { value }));
        break;
      case 'exclusiveMinimum':
        out.push(t('docs.constraintExclusiveMin', { value }));
        break;
      case 'exclusiveMaximum':
        out.push(t('docs.constraintExclusiveMax', { value }));
        break;
      case 'multipleOf':
        out.push(t('docs.constraintMultipleOf', { value }));
        break;
      case 'minLength':
        out.push(t('docs.constraintMinLength', { value }));
        break;
      case 'maxLength':
        out.push(t('docs.constraintMaxLength', { value }));
        break;
      case 'pattern':
        out.push(t('docs.constraintPattern', { value }));
        break;
      case 'minItems':
        out.push(t('docs.constraintMinItems', { value }));
        break;
      case 'maxItems':
        out.push(t('docs.constraintMaxItems', { value }));
        break;
      case 'uniqueItems':
        out.push(t('docs.constraintUnique'));
        break;
    }
  }
  if (doc.value.readOnly) out.push(t('docs.readOnly'));
  if (doc.value.default !== undefined) {
    out.push(t('docs.defaultValue', { value: formatValue(doc.value.default) }));
  }
  if (doc.value.example !== undefined) {
    out.push(t('docs.exampleValue', { value: formatValue(doc.value.example) }));
  }
  return out;
});

/** Префикс `property:` разводит имя поля и служебные ключи — они могут совпасть. */
function childKey(child: SchemaDocChild): string {
  if (child.kind === 'property') return `property:${child.name}`;
  if (child.kind === 'items' || child.kind === 'additionalProperties') return child.kind;
  return `${child.kind}:${child.index}`;
}
</script>

<template>
  <div class="node" :class="{ 'node--root': isRoot, 'node--rootless': rootless, 'node--field': !isRoot }">
    <!-- Встроенный в панель корень: без своей шапки, сразу поля -->
    <template v-if="rootless">
      <span v-if="doc.description" class="desc">{{ doc.description }}</span>
      <div v-if="chips.length" class="chips">
        <span v-for="(chip, index) in chips" :key="index" class="chip">{{ chip }}</span>
      </div>
      <div v-if="fieldChildren.length" class="field-head">
        <span>{{ t('docs.columnName') }}</span>
        <span>{{ t('docs.columnType') }}</span>
      </div>
      <ul v-if="fieldChildren.length" class="children">
        <li v-for="child in fieldChildren" :key="childKey(child)">
          <SchemaTree :schema="child.schema" :spec="spec" :ancestors="fieldAncestors" :node="child" @open-schema="emit('openSchema', $event)" />
        </li>
      </ul>
    </template>

    <!-- Корень: пилюля «Схема»; имя схемы прячем внутрь раскрытого дерева -->
    <template v-else-if="isRoot">
      <div class="row-line">
        <button
          v-if="doc.children.length"
          class="schema-toggle"
          :class="{ 'schema-toggle--open': open }"
          type="button"
          :aria-expanded="open"
          :aria-label="t('docs.toggleSchemaNode')"
          @click="open = !open"
        >
          <svg class="toggle-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4.5 6l3.5 4 3.5-4" />
          </svg>
          {{ t('docs.schema') }}
        </button>
        <template v-else>
          <span class="schema-toggle schema-toggle--static">{{ t('docs.schema') }}</span>
          <span class="row">
            <code
              class="type"
              :class="{ 'type--link': linkedSchema }"
              :title="linkedSchema ? t('docs.openSchema') : undefined"
              @click="typeClick"
            >{{ doc.label }}</code>
            <span v-if="issueText" class="issue">{{ issueText }}</span>
          </span>
        </template>
      </div>
      <span v-if="doc.description" class="desc">{{ doc.description }}</span>
      <div v-if="chips.length" class="chips">
        <span v-for="(chip, index) in chips" :key="index" class="chip">{{ chip }}</span>
      </div>
      <ul v-if="doc.children.length && open" class="children">
        <li class="root-label">
          <code
            class="type"
            :class="{ 'type--link': linkedSchema }"
            :title="linkedSchema ? t('docs.openSchema') : undefined"
            @click="typeClick"
          >{{ doc.label }}</code>
          <span v-if="issueText" class="issue">{{ issueText }}</span>
        </li>
        <li v-for="child in doc.children" :key="childKey(child)">
          <SchemaTree :schema="child.schema" :spec="spec" :ancestors="doc.ancestors" :node="child" @open-schema="emit('openSchema', $event)" />
        </li>
      </ul>
    </template>

    <!-- Поле: слева имя + required + описание, справа тип + ограничения -->
    <template v-else>
      <div class="field-row">
        <div class="field-left">
          <div class="field-name">
            <button
              v-if="fieldChildren.length"
              class="caret"
              type="button"
              :aria-expanded="open"
              :aria-label="t('docs.toggleSchemaNode')"
              @click="open = !open"
            >
              <svg class="caret-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4.5 6l3.5 4 3.5-4" />
              </svg>
            </button>
            <span v-else class="caret-gap" aria-hidden="true"></span>
            <span class="key" :class="{ 'key--service': isService }">{{ rowLabel }}</span>
            <span v-if="required" class="req" role="img" :title="t('docs.required')" :aria-label="t('docs.required')">*</span>
          </div>
          <span v-if="doc.description" class="desc">{{ doc.description }}</span>
        </div>
        <div class="field-right">
          <template v-if="enumValues">
            <button
              class="enum"
              type="button"
              :aria-expanded="enumOpen"
              @click="enumOpen = !enumOpen"
            >{{ t('docs.enumCount', { count: enumValues.length }) }}</button>
            <div v-if="enumOpen" class="enum-list">
              <code v-for="value in enumValues" :key="value">{{ value }}</code>
            </div>
          </template>
          <code
            v-else
            class="type"
            :class="{ 'type--link': linkedSchema }"
            :title="linkedSchema ? t('docs.openSchema') : undefined"
            @click="typeClick"
          >{{ displayLabel }}</code>
          <span v-if="issueText" class="issue">{{ issueText }}</span>
          <div v-if="chips.length" class="chips">
            <span v-for="(chip, index) in chips" :key="index" class="chip">{{ chip }}</span>
          </div>
        </div>
      </div>
      <ul v-if="fieldChildren.length && open" class="children">
        <li v-for="child in fieldChildren" :key="childKey(child)">
          <SchemaTree :schema="child.schema" :spec="spec" :ancestors="fieldAncestors" :node="child" @open-schema="emit('openSchema', $event)" />
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.node {
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.55;
  /* длинные имена DTO из спеки должны переноситься, а не растягивать панель вбок */
  overflow-wrap: anywhere;
}
.row-line {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  padding: 4px 0;
}
.caret,
.caret-gap {
  flex: none;
  width: 16px;
  height: 16px;
}
.caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.caret-icon,
.toggle-icon {
  width: 12px;
  height: 12px;
  flex: none;
}
.caret[aria-expanded='true'] .caret-icon,
.schema-toggle--open .toggle-icon {
  transform: rotate(180deg);
}
.caret:hover {
  background: var(--hover);
  color: var(--text);
}
.caret:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.row {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  vertical-align: middle;
}
.key,
.type {
  font-family: var(--font-mono);
}
.key {
  color: var(--text);
  font-weight: 600;
}
.key--service {
  color: var(--muted);
  font-style: italic;
  font-weight: 500;
}
.type {
  color: var(--hl-title);
  font-weight: 500;
}
.enum {
  display: block;
  width: max-content;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--hl-title);
  font: inherit;
  font-family: var(--font-mono);
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.enum:hover {
  text-decoration: underline;
}
.enum-list {
  display: flex;
  flex-wrap: wrap;
  width: 100%;
  gap: 4px;
  margin-top: 4px;
}
.enum-list code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg);
  color: var(--text);
  font: 11px/1.5 var(--font-mono);
}
.type--link:hover {
  text-decoration: underline;
  cursor: pointer;
}
.node--root > .row-line {
  align-items: center;
}
.node--root > .row-line .type {
  color: var(--text);
  font-weight: 600;
}
.node--root > .desc,
.node--root > .chips,
.node--rootless > .desc,
.node--rootless > .chips {
  padding-left: 0;
}
.node--rootless > .children {
  margin-left: 0;
  padding-left: 6px;
  border-left: 0;
}
.node--rootless .chip {
  max-width: 100%;
}
.field-head {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 10px;
  padding: 5px 2px;
  border-bottom: 1px solid var(--border);
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
}
.field-head > span:first-child {
  padding-left: 18px;
}
/* Строка поля как в панели схем: имя + описание слева, тип + ограничения справа */
.field-row {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 2px 10px;
  align-items: start;
  padding: 6px 2px;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 55%, transparent);
}
.field-left,
.field-right {
  min-width: 0;
}
.field-name {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
}
.field-right {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.field-left .desc {
  margin: 2px 0 0;
  padding-left: 0;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.45;
}
.field-right .chips {
  margin: 0;
  padding-left: 0;
}
.root-label {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  padding-bottom: 2px;
}
.root-label .type {
  color: var(--text);
  font-weight: 600;
}
/* Та же форма, что у пилюли «Пример» в обзоре: корень дерева сворачивается ею */
.schema-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: max-content;
  flex: none;
  padding: 4px 11px 4px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--hover);
  color: var(--text);
  /* у button свой UA-шрифт — без inherit пилюля схемы была бы другим шрифтом, чем «Пример» */
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  cursor: pointer;
  user-select: none;
}
.toggle-icon {
  color: var(--accent);
}
.schema-toggle:hover,
.schema-toggle--open {
  border-color: var(--accent);
}
.schema-toggle--open {
  background: var(--selected);
}
.schema-toggle--static {
  padding: 4px 11px;
  cursor: default;
}
.req {
  flex: none;
  padding-left: 1px;
  color: var(--danger);
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
}
.issue {
  color: var(--warning);
  font-size: 11px;
}
.desc {
  display: block;
  margin: 0 0 5px;
  padding-left: 20px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: 0 0 6px;
  padding-left: 20px;
}
.chip {
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--muted);
  font: 10.5px/1.5 var(--font-mono);
  overflow-wrap: anywhere;
}
.children {
  margin: 3px 0 6px 7px;
  padding-left: 10px;
  border-left: 1px solid var(--border);
  list-style: none;
}
.children > li + li {
  border-top: 1px solid var(--border);
}
</style>
