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
}>();

const doc = computed(() => describeSchemaNode(props.schema, props.spec, props.ancestors ?? []));
const isRoot = computed(() => props.node === undefined);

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

// t() читает locale.value, поэтому только в computed: константа на этапе setup
// осталась бы на языке первого рендера.
const issueText = computed(() => {
  const issue = doc.value.issue;
  if (!issue) return '';
  return issue === 'recursive' ? t('docs.schemaRecursive') : t('docs.schemaUnresolved');
});

/** Префикс `property:` разводит имя поля и служебные ключи — они могут совпасть. */
function childKey(child: SchemaDocChild): string {
  if (child.kind === 'property') return `property:${child.name}`;
  if (child.kind === 'items' || child.kind === 'additionalProperties') return child.kind;
  return `${child.kind}:${child.index}`;
}
</script>

<template>
  <div class="node">
    <div class="row-line">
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
      <span class="row">
        <span v-if="isRoot" class="key muted">{{ t('docs.schema') }}</span>
        <!-- Звёздочка вместо слова: в плотном дереве слово съедало строку -->
        <span v-else class="key">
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

    <!-- Дети монтируются только пока раскрыто: у закрытого узла их не обходит никто -->
    <ul v-if="doc.children.length && open" class="children">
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
  font-size: 12px;
  /* плотное дерево читается хуже: межстрочный интервал и отбивка строк вместо 16px */
  line-height: 1.6;
  /* длинные имена DTO из спеки должны переноситься, а не растягивать панель вбок */
  overflow-wrap: anywhere;
}
.row-line {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  padding: 3px 0;
}
.caret,
.caret-gap {
  flex: none;
  width: 14px;
}
.caret {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 10px;
  line-height: 16px;
  cursor: pointer;
}
.caret:hover {
  color: var(--text);
}
.caret:focus-visible {
  border-radius: 3px;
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
.type {
  color: var(--muted);
}
.required {
  margin-left: 2px;
  color: var(--danger);
  font-weight: 600;
}
.issue {
  color: var(--warning);
  font-size: 11px;
}
.desc {
  display: block;
  margin: 0 0 4px;
  padding-left: 18px;
  color: var(--muted);
  line-height: 1.5;
}
.children {
  margin: 2px 0 4px;
  padding-left: 14px;
  border-left: 1px solid var(--border);
  list-style: none;
}
</style>
