<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import {
  schemaSummary,
  type OpenApiSpec,
} from '@qapi/core';
import type { HostStorage } from '@qapi/plugin-sdk';
import { t } from '@qapi/plugin-sdk/i18n';
import { computeVirtualWindowForHeights } from '@qapi/plugin-sdk/helpers';
import { SchemaTree } from '@qapi/plugin-sdk/vue';

const props = defineProps<{ spec: OpenApiSpec; storage: HostStorage }>();
const emit = defineEmits<{ close: [] }>();

const WIDTH_KEY = 'openapi-parser:schema-panel-width';
const MIN_WIDTH = 200;
const MAX_WIDTH = 600;
const DEFAULT_WIDTH = 280;

function readWidth(): number {
  const saved = Number(props.storage.get(WIDTH_KEY));
  return saved >= MIN_WIDTH && saved <= MAX_WIDTH ? saved : DEFAULT_WIDTH;
}

const width = ref(readWidth());

function startResize(event: PointerEvent) {
  const handle = event.currentTarget as HTMLElement;
  const startX = event.clientX;
  const startWidth = width.value;
  handle.setPointerCapture(event.pointerId);

  const onMove = (move: PointerEvent) => {
    // Панель справа: тянем границу влево — ширина растёт.
    width.value = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + startX - move.clientX));
  };
  const onUp = () => {
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    props.storage.set(WIDTH_KEY, String(width.value));
  };
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
}

const entries = computed(() => Object.entries(props.spec.components?.schemas ?? {}));
const expanded = ref<Set<string>>(new Set());
const measured = reactive(new Map<string, number>());
const rowHeight = ref(0);
const query = ref('');
const scroller = ref<HTMLElement | null>(null);
const windowRef = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportHeight = ref(0);

const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return entries.value;
  return entries.value.filter(([name]) => name.toLowerCase().includes(needle));
});

// Высота строки зависит от раскрытия: свёрнутая — измеренная высота строки,
// раскрытая — измеренная целиком после монтирования дерева.
const heights = computed(() =>
  filtered.value.map(([name]) =>
    expanded.value.has(name) ? (measured.get(name) ?? rowHeight.value) : rowHeight.value,
  ),
);

const visibleWindow = computed(() =>
  computeVirtualWindowForHeights({
    heights: heights.value,
    viewportHeight: viewportHeight.value,
    scrollTop: scrollTop.value,
  }),
);

// До первого замера строки окно пустое — рисуем одну строку, по ней меряем высоту.
const visible = computed(() =>
  rowHeight.value > 0
    ? filtered.value.slice(visibleWindow.value.start, visibleWindow.value.end)
    : filtered.value.slice(0, 1),
);

// Новая спека — новые схемы: старый фильтр, раскрытые имена и размеры к ней не относятся.
watch(
  () => props.spec,
  () => {
    query.value = '';
    expanded.value = new Set();
    measured.clear();
    scrollTop.value = 0;
    if (scroller.value) scroller.value.scrollTop = 0;
  },
);

watch(query, () => {
  if (scroller.value) scroller.value.scrollTop = 0;
  scrollTop.value = 0;
});

function onScroll() {
  if (scroller.value) scrollTop.value = scroller.value.scrollTop;
}

function measure() {
  if (scroller.value) viewportHeight.value = scroller.value.clientHeight;
  const win = windowRef.value;
  if (!win) return;

  if (rowHeight.value === 0) {
    const row = win.querySelector<HTMLElement>('.schema-item');
    if (row) {
      const h = row.getBoundingClientRect().height;
      if (h > 0) rowHeight.value = h;
    }
  }

  for (const el of win.querySelectorAll<HTMLElement>('.schema-item[data-expanded="true"]')) {
    const name = el.dataset.schema;
    if (!name) continue;
    const h = el.getBoundingClientRect().height;
    if (h > 0 && measured.get(name) !== h) measured.set(name, h);
  }
}

let observer: ResizeObserver | null = null;

onMounted(() => {
  measure();
  if (typeof ResizeObserver !== 'undefined' && scroller.value) {
    observer = new ResizeObserver(() => measure());
    observer.observe(scroller.value);
  }
});

onBeforeUnmount(() => observer?.disconnect());

watch(
  () => filtered.value.length > 0,
  async (has) => {
    if (!has) return;
    await nextTick();
    measure();
  },
  { immediate: true },
);

async function toggle(name: string) {
  const next = new Set(expanded.value);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  expanded.value = next;
  await nextTick();
  measure();
}

/** Esc сначала снимает фильтр, а не закрывает панель */
function onFilterEsc(event: KeyboardEvent) {
  if (!query.value) return;
  event.preventDefault();
  query.value = '';
}
</script>

<template>
  <aside class="schema-panel" :aria-label="t('docs.schemas')" :style="{ width: `${width}px` }">
    <div
      class="panel-resizer"
      :title="t('docs.resizePanel')"
      @pointerdown.prevent="startResize"
    />
    <header class="panel-head">
      <h2 class="title">
        {{ t('docs.schemas') }}
        <span class="count">
          {{ filtered.length }}<template v-if="query.trim()"> / {{ entries.length }}</template>
        </span>
      </h2>
      <button
        class="close-btn"
        type="button"
        :title="t('docs.closePanel')"
        :aria-label="t('docs.closePanel')"
        @click="emit('close')"
      >
        ✕
      </button>
    </header>
    <div class="filter">
      <input
        v-model="query"
        class="filter-input"
        type="text"
        spellcheck="false"
        :placeholder="t('docs.schemasFilter')"
        :aria-label="t('docs.schemasFilter')"
        @keydown.esc="onFilterEsc"
      />
    </div>
    <div ref="scroller" class="panel-body" @scroll.passive="onScroll">
      <p v-if="!filtered.length" class="empty">{{ t('docs.schemasNotFound') }}</p>
      <div v-else class="sizer" :style="{ height: `${visibleWindow.totalHeight}px` }">
        <div ref="windowRef" class="window" :style="{ transform: `translateY(${visibleWindow.offsetTop}px)` }">
          <div
            v-for="[name, schema] in visible"
            :key="name"
            class="schema-item"
            :data-schema="name"
            :data-expanded="expanded.has(name) ? 'true' : 'false'"
          >
            <button
              class="schema-row"
              type="button"
              :aria-expanded="expanded.has(name)"
              :title="schema.description || name"
              @click="toggle(name)"
            >
              <span class="caret" aria-hidden="true">{{ expanded.has(name) ? '▾' : '▸' }}</span>
              <span class="schema-name">{{ name }}</span>
              <span class="schema-hint">{{ schemaSummary(schema, spec) }}</span>
            </button>
            <div v-if="expanded.has(name)" class="schema-body">
              <SchemaTree :schema="schema" :spec="spec" rootless />
            </div>
          </div>
        </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.schema-panel {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--border);
  background: var(--panel);
}
/* Ручка на границе с обзором — как у сайдбара, только тянется влево */
.panel-resizer {
  position: absolute;
  z-index: 2;
  top: 0;
  bottom: 0;
  left: -3px;
  width: 5px;
  background: transparent;
  cursor: col-resize;
  transition: background 0.15s;
}
.panel-resizer:hover,
.panel-resizer:active {
  background: var(--accent);
}
@media (prefers-reduced-motion: reduce) {
  .panel-resizer {
    transition: none;
  }
}
.panel-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px 8px 12px;
  border-bottom: 1px solid var(--border);
}
.title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}
.count {
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
}
.close-btn {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}
.close-btn:hover {
  border-color: var(--border);
  color: var(--text);
}
.filter {
  flex: none;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
}
.filter-input {
  width: 100%;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
}
.filter-input:focus {
  outline: none;
  border-color: var(--accent);
}
/*
 * Список виртуальный: .panel-body скроллится, .sizer держит полную высоту строк,
 * .window сдвинут на высоту неотрисованных строк. Падинг на .sizer, а не на
 * скроллере, — координаты строк считаются от внутреннего края.
 */
.panel-body {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.sizer {
  position: relative;
  padding: 6px;
  box-sizing: content-box;
}
.window {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  will-change: transform;
}
.empty {
  margin: 0;
  padding: 10px 14px;
  color: var(--muted);
  font-size: 12px;
}
.schema-item {
  padding-bottom: 2px;
}
.schema-row {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 5px 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.schema-row:hover {
  background: var(--hover);
}
.caret {
  flex: none;
  width: 12px;
  color: var(--muted);
  font-size: 10px;
  line-height: 1;
}
.schema-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 600 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.schema-hint {
  flex: none;
  max-width: 45%;
  margin-left: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font: 10px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.schema-body {
  padding: 4px 6px 8px 12px;
  border-left: 1px solid var(--border);
  margin: 2px 0 0 12px;
}
</style>
