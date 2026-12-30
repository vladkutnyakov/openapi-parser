<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import {
  schemaSummary,
  type OpenApiSpec,
} from '@vladkutnyakov/qapi-core';
import type { HostStorage } from '@vladkutnyakov/qapi-plugin-sdk';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import { computeVirtualWindowForHeights } from '@vladkutnyakov/qapi-plugin-sdk/helpers';
import { SchemaTree } from '@vladkutnyakov/qapi-plugin-sdk/vue';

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
    collapseAll();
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

/** Ctrl+клик по типу: раскрыть целевую схему и прокрутить список к ней. */
async function openSchema(name: string) {
  if (!props.spec.components?.schemas?.[name]) return;
  if (query.value) {
    query.value = '';
    await nextTick();
  }
  if (!expanded.value.has(name)) {
    const next = new Set(expanded.value);
    next.add(name);
    expanded.value = next;
  }
  await nextTick();
  const index = filtered.value.findIndex(([schemaName]) => schemaName === name);
  if (index < 0 || !scroller.value) return;
  scroller.value.scrollTop = topFor(index);
  scrollTop.value = scroller.value.scrollTop;
  await nextTick();
  measure();
  await nextTick();
  scroller.value.scrollTop = topFor(index);
  scrollTop.value = scroller.value.scrollTop;
}

function topFor(index: number): number {
  let top = 0;
  for (let i = 0; i < index; i++) top += heights.value[i] ?? rowHeight.value;
  return Math.max(0, top);
}

function collapseAll() {
  expanded.value.clear();
  measured.clear();
  scrollTop.value = 0;
  if (scroller.value) scroller.value.scrollTop = 0;
}

/** Esc сначала снимает фильтр, а не закрывает панель */
function onFilterEsc(event: KeyboardEvent) {
  if (!query.value) return;
  event.preventDefault();
  query.value = '';
}
</script>

<template>
  <aside class="schema-panel" :aria-label="t('docs.schemas')" :style="{ '--schema-width': `${width}px` }">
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
        :disabled="!expanded.size"
        :title="t('docs.collapseSchemas')"
        :aria-label="t('docs.collapseSchemas')"
        @click="collapseAll"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" fill="none" stroke-width="1.5" aria-hidden="true">
          <path d="m4 2 4 4 4-4M4 14l4-4 4 4" />
        </svg>
      </button>
      <button
        class="close-btn"
        type="button"
        :title="t('docs.closePanel')"
        :aria-label="t('docs.closePanel')"
        @click="emit('close')"
      >
        <svg class="close-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </header>
    <div class="filter">
      <input
        v-model="query"
        class="filter-input"
        type="search"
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
              <span class="caret" aria-hidden="true">
                <svg class="caret-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M4.5 6l3.5 4 3.5-4" />
                </svg>
              </span>
              <span class="schema-name">{{ name }}</span>
              <span class="schema-hint">{{ schemaSummary(schema, spec) }}</span>
            </button>
            <div v-if="expanded.has(name)" class="schema-body">
              <SchemaTree :schema="schema" :spec="spec" rootless @open-schema="openSchema" />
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
  width: min(var(--schema-width), 48%);
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--border);
  background: var(--panel);
}
@media (max-width: 900px) {
  .schema-panel {
    flex: 1;
    width: 100%;
    border-left: 0;
  }
  .panel-resizer { display: none; }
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
  padding: 12px 10px 8px 12px;
}
.title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0 auto 0 0;
  font-size: 14px;
  font-weight: 600;
}
.count {
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--bg);
  white-space: nowrap;
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
}
.close-btn {
  display: grid;
  place-items: center;
  flex: none;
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
.close-btn:disabled { opacity: 0.4; cursor: default; }
.close-btn:hover:enabled {
  background: var(--hover);
  border-color: var(--border);
  color: var(--text);
}
.filter {
  flex: none;
  padding: 0 10px 10px;
  border-bottom: 1px solid var(--border);
}
.filter-input {
  width: 100%;
  height: var(--control-height);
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
  padding: 7px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.schema-row:hover {
  background: var(--hover);
}
.schema-row[aria-expanded='true'] {
  background: var(--selected);
}
.schema-row[aria-expanded='true'] .caret { color: var(--accent); }
.schema-row[aria-expanded='true'] .caret-icon { transform: rotate(180deg); }
.caret {
  display: grid;
  place-items: center;
  flex: none;
  width: 12px;
  height: 12px;
  color: var(--muted);
}
.caret-icon {
  width: 12px;
  height: 12px;
}
.close-btn svg {
  width: 14px;
  height: 14px;
}
.schema-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 600 12px/1.4 var(--font-mono);
}
.schema-hint {
  flex: none;
  max-width: 42%;
  margin-left: auto;
  padding: 2px 5px;
  border-radius: 4px;
  background: var(--bg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font: 10px/1.4 var(--font-mono);
}
.schema-body {
  padding: 4px 6px 8px 12px;
  border-left: 1px solid var(--border);
  margin: 2px 0 0 12px;
}
</style>
