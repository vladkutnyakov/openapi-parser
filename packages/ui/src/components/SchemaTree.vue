<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  describeSchemaNode,
  type OpenApiSpec,
  type SchemaDocChild,
  type SchemaObject,
} from '@openapi-parser/core';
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

const doc = computed(() => describeSchemaNode(props.schema, props.spec, props.ancestors ?? []));
const isRoot = computed(() => props.node === undefined);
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
  <div class="node" :class="{ 'node--root': isRoot, 'node--rootless': rootless }">
    <div v-if="!rootless" class="row-line">
      <!-- Корень сворачивается такой же кнопкой, как пример: крупная цель клика и сразу
           видно, что дерево можно свернуть. Листья и вложенные узлы остаются со стрелкой. -->
      <template v-if="isRoot">
        <button
          v-if="doc.children.length"
          class="schema-toggle"
          :class="{ 'schema-toggle--open': open }"
          type="button"
          :aria-expanded="open"
          :aria-label="t('docs.toggleSchemaNode')"
          @click="open = !open"
        >
          {{ t('docs.schema') }}
        </button>
        <span v-else class="schema-toggle schema-toggle--static">{{ t('docs.schema') }}</span>
      </template>
      <template v-else>
        <!-- Раскрывает только стрелка: имя, тип и описание остаются обычным текстом,
             чтобы их можно было выделить и скопировать, не свернув поле -->
        <button
          v-if="doc.children.length"
          class="caret"
          type="button"
          :aria-expanded="open"
          :aria-label="t('docs.toggleSchemaNode')"
          @click="open = !open"
        >
          {{ open ? '▾' : '▸' }}
        </button>
        <!-- Лист без интерактивного элемента: раскрывать нечего — пустая кнопка врала бы об этом -->
        <span v-else class="caret-gap" aria-hidden="true"></span>
      </template>
      <!-- Имя корневой схемы прячем внутрь: снаружи только кнопка «Схема», а у листа — имя -->
      <span v-if="!isRoot || !doc.children.length" class="row">
        <!-- Звёздочка вместо слова: в плотном дереве слово съедало строку -->
        <span v-if="!isRoot" class="key" :class="{ 'key--service': isService }">
          {{ rowLabel }}<span
            v-if="required"
            class="required"
            role="img"
            :aria-label="t('docs.required')"
            :title="t('docs.required')"
          >*</span>
        </span>
        <code class="type">{{ doc.label }}</code>
        <span v-if="issueText" class="issue">{{ issueText }}</span>
      </span>
    </div>
    <span v-if="doc.description" class="desc">{{ doc.description }}</span>
    <div v-if="chips.length" class="chips">
      <span v-for="(chip, index) in chips" :key="index" class="chip">{{ chip }}</span>
    </div>

    <!-- Дети монтируются только пока раскрыто: у закрытого узла их не обходит никто -->
    <ul v-if="doc.children.length && (open || rootless)" class="children">
      <li v-if="isRoot && !rootless" class="root-label">
        <code class="type">{{ doc.label }}</code>
        <span v-if="issueText" class="issue">{{ issueText }}</span>
      </li>
      <li v-for="child in doc.children" :key="childKey(child)">
        <SchemaTree
          :schema="child.schema"
          :spec="spec"
          :ancestors="doc.ancestors"
          :node="child"
        />
      </li>
    </ul>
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
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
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
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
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
  color: var(--accent);
  font-weight: 500;
}
.node--root > .row-line {
  align-items: center;
}
.node--root > .row-line .type {
  color: var(--text);
  font-weight: 600;
}
.node--rootless > .desc,
.node--rootless > .chips {
  padding-left: 0;
}
.node--rootless > .children {
  margin-left: 0;
  padding-left: 6px;
  border-left: 0;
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
.schema-toggle::before {
  content: '▸';
  color: var(--accent);
  font-size: 10px;
  line-height: 1;
}
.schema-toggle--open::before {
  content: '▾';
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
.schema-toggle--static::before {
  display: none;
}
.required {
  margin-left: 3px;
  color: var(--danger);
  font-size: 13px;
  font-weight: 700;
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
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--hover);
  color: var(--text);
  font: 10.5px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow-wrap: anywhere;
}
.children {
  margin: 3px 0 6px 7px;
  padding-left: 10px;
  border-left: 1px solid var(--border);
  list-style: none;
}
.children > li + li {
  margin-top: 1px;
}
</style>
