<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  diffSpecs,
  SpecError,
  technicalError,
  type DiffLine,
  type GeneratorHooks,
  type OpenApiSpec,
  type RecentSource,
  type SpecChangeStatus,
  type SpecDiff,
  type SpecErrorPayload,
  type TypeKind,
} from '@openapi-parser/core';
import { getHost, hostStorage } from '../host';
import { t, type MessageKey } from '../i18n';
import { specErrorMessage } from '../composables/useSpec';

const props = defineProps<{
  /** Текущий источник — им заполняется «Было», если в хранилище ещё пусто */
  source: string;
  recent: RecentSource[];
  hooks: GeneratorHooks;
}>();

const emit = defineEmits<{ close: [] }>();

const host = getHost();
const OLD_KEY = 'openapi-parser:specdiff-old';
const NEW_KEY = 'openapi-parser:specdiff-new';

const oldSource = ref(hostStorage.get(OLD_KEY) || props.source);
const newSource = ref(hostStorage.get(NEW_KEY) ?? '');

const loading = ref(false);
const missing = ref(false);
const errorPayload = ref<SpecErrorPayload | null>(null);
const result = ref<SpecDiff | null>(null);

const error = computed(() =>
  missing.value
    ? t('specdiff.required')
    : errorPayload.value
      ? specErrorMessage(errorPayload.value)
      : '',
);

let generation = 0;
let controller: AbortController | null = null;

async function compare() {
  const a = oldSource.value.trim();
  const b = newSource.value.trim();
  missing.value = !a || !b;
  if (missing.value) return;

  controller?.abort();
  const mine = ++generation;
  const abort = new AbortController();
  controller = abort;
  loading.value = true;
  errorPayload.value = null;
  result.value = null;
  try {
    // грузим обе версии параллельно; отмена одной отменяет оба запроса
    const [oldResult, newResult] = await Promise.all([
      host.loadSpec(a, abort.signal),
      host.loadSpec(b, abort.signal),
    ]);
    if (mine !== generation) return;
    for (const r of [oldResult, newResult]) {
      if (!r.ok) throw new SpecError(r.code ?? 'technical', r.params);
    }
    result.value = diffSpecs(oldResult.spec as OpenApiSpec, newResult.spec as OpenApiSpec, props.hooks);
    hostStorage.set(OLD_KEY, a);
    hostStorage.set(NEW_KEY, b);
  } catch (e) {
    if (mine !== generation) return;
    result.value = null;
    errorPayload.value = e instanceof SpecError ? { code: e.code, params: e.params } : technicalError(e);
  } finally {
    if (mine === generation) loading.value = false;
    if (controller === abort) controller = null;
  }
}

onBeforeUnmount(() => controller?.abort());

const STATUS_KEY: Record<SpecChangeStatus, MessageKey> = {
  added: 'specdiff.added',
  removed: 'specdiff.removed',
  changed: 'specdiff.changed',
};

const SECTION_KEY: Record<TypeKind, MessageKey> = {
  path: 'output.sectionPath',
  query: 'output.sectionQuery',
  body: 'output.sectionBody',
  response: 'output.sectionResponse',
  dto: 'output.sectionDto',
};

const LINE_MARKERS: Record<DiffLine['kind'], string> = { add: '+', del: '−', context: ' ' };

const summary = computed(() => {
  if (!result.value) return [];
  const r = result.value;
  return [
    { key: 'specdiff.added' as const, count: r.added },
    { key: 'specdiff.removed' as const, count: r.removed },
    { key: 'specdiff.changed' as const, count: r.changed },
    { key: 'specdiff.unchanged' as const, count: r.unchanged },
  ];
});
</script>

<template>
  <div class="specdiff">
    <div class="head">
      <h2 class="title">{{ t('specdiff.title') }}</h2>
      <button class="close-btn" :title="t('specdiff.close')" :aria-label="t('specdiff.close')" @click="emit('close')">
        ✕
      </button>
    </div>

    <form class="sources" @submit.prevent="compare">
      <label class="field">
        <span class="field-label">{{ t('specdiff.old') }}</span>
        <input
          v-model="oldSource"
          class="input"
          type="text"
          list="specdiff-recent"
          spellcheck="false"
          :placeholder="t('spec.placeholder')"
        />
      </label>
      <label class="field">
        <span class="field-label">{{ t('specdiff.new') }}</span>
        <input
          v-model="newSource"
          class="input"
          type="text"
          list="specdiff-recent"
          spellcheck="false"
          :placeholder="t('spec.placeholder')"
        />
      </label>
      <datalist id="specdiff-recent">
        <option v-for="item in recent" :key="item.source" :value="item.source">{{ item.name }}</option>
      </datalist>
      <button class="compare-btn" type="submit" :disabled="loading">
        {{ loading ? t('specdiff.comparing') : t('specdiff.compare') }}
      </button>
    </form>

    <p v-if="error" class="status status--error" role="alert">{{ error }}</p>
    <p v-else-if="loading" class="status">{{ t('specdiff.comparing') }}</p>

    <div v-else-if="result" class="result">
      <p v-if="!result.hasChanges" class="hint">{{ t('specdiff.noChanges') }}</p>
      <template v-else>
        <div class="summary">
          <span v-for="item in summary" :key="item.key" class="summary-item">
            {{ t(item.key) }}: {{ item.count }}
          </span>
        </div>
        <div class="endpoints">
          <section v-for="entry in result.endpoints" :key="entry.id" class="endpoint">
            <header class="endpoint-head">
              <span class="method-badge">{{ entry.method }}</span>
              <span class="endpoint-path">{{ entry.path }}</span>
              <span class="status" :class="`status--${entry.status}`">{{ t(STATUS_KEY[entry.status]) }}</span>
            </header>
            <div v-for="block in entry.blocks" :key="block.name" class="block">
              <div class="block-head">
                <span class="block-name">{{ block.name }}</span>
                <span v-if="block.kind" class="block-kind">{{ t(SECTION_KEY[block.kind]) }}</span>
                <span class="status" :class="`status--${block.status}`">{{ t(STATUS_KEY[block.status]) }}</span>
              </div>
              <div class="block-code">
                <div v-for="(line, i) in block.lines" :key="i" class="dline" :class="`dline--${line.kind}`">
                  <span class="dline-marker">{{ LINE_MARKERS[line.kind] }}</span>
                  <span class="dline-text">{{ line.text }}</span>
                </div>
              </div>
            </div>
          </section>
        </div>
      </template>
    </div>

    <p v-else class="hint">{{ t('specdiff.hintEmpty') }}</p>
  </div>
</template>

<style scoped>
.specdiff {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  background: var(--bg);
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px 8px;
}
.title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
.close-btn {
  width: 28px;
  height: 28px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
}
.close-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.sources {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px;
  padding: 0 16px 12px;
  border-bottom: 1px solid var(--border);
}
.field {
  display: flex;
  flex: 1 1 260px;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.field-label {
  color: var(--muted);
  font-size: 11px;
}
.input {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: var(--text);
  font: 12px/1.4 ui-monospace, Consolas, monospace;
}
.input:focus {
  outline: none;
  border-color: var(--accent);
}
.compare-btn {
  padding: 8px 18px;
  border: none;
  border-radius: 6px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.compare-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.status,
.hint {
  margin: 12px 16px;
  color: var(--muted);
  font-size: 12px;
}
.status--error {
  color: var(--danger);
}
.result {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px 16px 20px;
}
.summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-bottom: 12px;
  color: var(--muted);
  font-size: 12px;
}
.endpoints {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.endpoint {
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
}
.endpoint-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}
.endpoint-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 12px/1.4 ui-monospace, Consolas, monospace;
}
.status--added {
  color: var(--success);
}
.status--removed {
  color: var(--danger);
}
.status--changed {
  color: var(--warning);
}
.endpoint-head .status,
.block-head .status {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
}
.block {
  padding: 8px 10px;
  border-top: 1px solid var(--border);
}
.block:first-of-type {
  border-top: none;
}
.block-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.block-name {
  font: 12px/1.4 ui-monospace, Consolas, monospace;
  font-weight: 600;
}
.block-kind {
  color: var(--muted);
  font-size: 11px;
}
.block-code {
  overflow-x: auto;
  border-radius: 4px;
  font: 12px/1.5 ui-monospace, Consolas, monospace;
}
.dline {
  display: flex;
  white-space: pre;
}
.dline--add {
  background: var(--diff-add-bg);
}
.dline--del {
  background: var(--diff-del-bg);
}
.dline-marker {
  flex: none;
  width: 16px;
  color: var(--muted);
  text-align: center;
  user-select: none;
}
.dline-text {
  flex: 1;
}
</style>
