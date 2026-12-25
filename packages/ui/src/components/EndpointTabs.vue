<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { moveEndpointTab, type EndpointEntry } from '@openapi-parser/core';
import { t } from '../i18n';

const props = defineProps<{
  tabs: EndpointEntry[];
  activeId: string;
}>();

const emit = defineEmits<{ select: [id: string]; close: [id: string]; reorder: [ids: string[]] }>();

const scroller = ref<HTMLElement | null>(null);
const dragIndex = ref<number | null>(null);
const dropSlot = ref<number | null>(null);

function onDragStart(event: DragEvent, index: number) {
  dragIndex.value = index;
  dropSlot.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', props.tabs[index].id);
  }
}

/** Куда встанет вкладка при отпускании: по середине каждой вкладки — граница вставки. */
function slotAt(clientX: number): number {
  const box = scroller.value;
  if (!box) return props.tabs.length;
  const elements = [...box.querySelectorAll<HTMLElement>('.tab')];
  for (let i = 0; i < elements.length; i++) {
    const rect = elements[i].getBoundingClientRect();
    if (clientX < rect.left + rect.width / 2) return i;
  }
  return elements.length;
}

function onDragOver(event: DragEvent) {
  if (dragIndex.value === null) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  const slot = slotAt(event.clientX);
  // Слот вплотную к перетаскиваемой вкладке ничего не меняет — индикатор не рисуем.
  dropSlot.value = slot === dragIndex.value || slot === dragIndex.value + 1 ? null : slot;
}

function onDragLeave(event: DragEvent) {
  if (!scroller.value?.contains(event.relatedTarget as Node | null)) dropSlot.value = null;
}

function clearDrag() {
  dragIndex.value = null;
  dropSlot.value = null;
}

// Колесо мыши над полосой вкладок скроллит её горизонтально без Shift —
// как список вкладок в редакторах. Вертикальная прокрутка страницы при этом не нужна.
function onWheel(event: WheelEvent) {
  const box = scroller.value;
  if (!box || box.scrollWidth <= box.clientWidth) return;
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  if (!delta) return;
  event.preventDefault();
  box.scrollLeft += delta;
}

function onDrop(event: DragEvent) {
  event.preventDefault();
  const from = dragIndex.value;
  const slot = dropSlot.value;
  clearDrag();
  if (from === null || slot === null) return;
  const to = slot > from ? slot - 1 : slot;
  if (to === from) return;
  const ids = props.tabs.map((tab) => tab.id);
  emit('reorder', moveEndpointTab(ids, from, to));
}

// Активная вкладка могла открыться из сайдбара вне видимой части полосы —
// подкручиваем только сам скроллер, не задевая прокрутку предков.
watch(
  () => props.activeId,
  async () => {
    await nextTick();
    const box = scroller.value;
    const active = box?.querySelector<HTMLElement>('.tab--active');
    if (!box || !active) return;
    const left = active.offsetLeft;
    const right = left + active.offsetWidth;
    if (left < box.scrollLeft) box.scrollLeft = left;
    else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
  },
  { immediate: true },
);
</script>

<template>
  <nav
    v-if="tabs.length"
    ref="scroller"
    class="tabs"
    :aria-label="t('tabs.label')"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
    @wheel="onWheel"
  >
    <div
      v-for="(tab, index) in tabs"
      :key="tab.id"
      class="tab"
      :class="{
        'tab--active': tab.id === activeId,
        'tab--dragging': dragIndex === index,
        'tab--drop-before': dropSlot === index,
        'tab--drop-after': index === tabs.length - 1 && dropSlot === tabs.length,
      }"
      draggable="true"
      @dragstart="onDragStart($event, index)"
      @dragend="clearDrag"
    >
      <button
        class="tab-main"
        type="button"
        draggable="true"
        :title="tab.summary || tab.path"
        :aria-current="tab.id === activeId ? 'page' : undefined"
        @click="emit('select', tab.id)"
      >
        <span class="method-badge" :data-method="tab.method">{{ tab.method }}</span>
        <span class="tab-path">{{ tab.path }}</span>
      </button>
      <button
        class="tab-close"
        type="button"
        draggable="false"
        :title="t('tabs.close')"
        :aria-label="t('tabs.close')"
        @click="emit('close', tab.id)"
      >
        ✕
      </button>
    </div>
  </nav>
</template>

<style scoped>
.tabs {
  position: relative;
  display: flex;
  flex: none;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
  /* полоса вкладок прокручивается колесом/жестом, ползунок не показываем */
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.tabs::-webkit-scrollbar {
  display: none;
}
.tab {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  max-width: 240px;
  border-right: 1px solid var(--border);
  border-bottom: 2px solid transparent;
  background: var(--panel);
  color: var(--muted);
}
.tab--dragging {
  opacity: 0.45;
}
/* Полоска-индикатор места вставки при перетаскивании вкладки */
.tab--drop-before::before,
.tab--drop-after::after {
  content: '';
  position: absolute;
  top: 3px;
  bottom: 3px;
  width: 2px;
  border-radius: 1px;
  background: var(--accent);
  pointer-events: none;
}
.tab--drop-before::before {
  left: 0;
}
.tab--drop-after::after {
  right: 0;
}
.tab:hover {
  background: var(--hover);
  color: var(--text);
}
.tab--active {
  border-bottom-color: var(--accent);
  background: var(--bg);
  color: var(--text);
}
.tab-main {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 6px 4px 6px 10px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.tab-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 12px/1.4 ui-monospace, Consolas, monospace;
}
.tab-close {
  flex: none;
  padding: 4px 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}
.tab-close:hover {
  background: var(--hover);
  color: var(--text);
}
</style>
