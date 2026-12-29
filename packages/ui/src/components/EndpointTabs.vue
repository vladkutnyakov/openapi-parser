<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { EndpointEntry } from '@vladkutnyakov/qapi-core';
import { moveEndpointTab, type EndpointTabAction } from '@qapi/platform';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

const props = defineProps<{
  tabs: EndpointEntry[];
  activeId: string;
  pinnedIds: string[];
}>();

const emit = defineEmits<{
  select: [id: string];
  close: [id: string];
  reorder: [ids: string[]];
  action: [action: EndpointTabAction, id: string];
}>();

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

// ------------------------------------------------------------ контекстное меню вкладки

const menu = ref<{ x: number; y: number; tabId: string } | null>(null);
const menuRef = ref<HTMLElement | null>(null);

function isPinned(id: string): boolean {
  return props.pinnedIds.includes(id);
}

function isLastTab(id: string): boolean {
  return props.tabs[props.tabs.length - 1]?.id === id;
}

/** Меню фиксированное (Teleport в body): обрезаться полосой вкладок оно не должно. */
function openMenu(event: MouseEvent, tab: EndpointEntry) {
  const width = 190;
  const height = 190;
  menu.value = {
    x: Math.max(4, Math.min(event.clientX, window.innerWidth - width)),
    y: Math.max(4, Math.min(event.clientY, window.innerHeight - height)),
    tabId: tab.id,
  };
}

function closeMenu() {
  menu.value = null;
}

function onAction(action: EndpointTabAction, id: string) {
  closeMenu();
  emit('action', action, id);
}

function onDocPointerDown(event: PointerEvent) {
  if (!menuRef.value?.contains(event.target as Node)) closeMenu();
}

function onDocKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape') closeMenu();
}

watch(menu, async (open) => {
  if (!open) {
    document.removeEventListener('pointerdown', onDocPointerDown);
    document.removeEventListener('keydown', onDocKeyDown);
    return;
  }
  document.addEventListener('pointerdown', onDocPointerDown);
  document.addEventListener('keydown', onDocKeyDown);
  await nextTick();
  menuRef.value?.querySelector<HTMLElement>('.menu-item:not(:disabled)')?.focus();
});

// вкладку могли закрыть извне, пока меню открыто — тогда меню закрываем
watch(
  () => props.tabs.map((tab) => tab.id).join('\0'),
  () => {
    if (menu.value && !props.tabs.some((tab) => tab.id === menu.value?.tabId)) closeMenu();
  },
);

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown);
  document.removeEventListener('keydown', onDocKeyDown);
});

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
    ref="scroller"
    class="tabs"
    :aria-label="t('tabs.label')"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
    @wheel="onWheel"
  >
    <div v-if="!tabs.length" class="tab tab--placeholder" aria-hidden="true"></div>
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
      @contextmenu.prevent="openMenu($event, tab)"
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
        <svg v-if="isPinned(tab.id)" class="pin-icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M5.5 2.5h5l-.8 3.4 2.3 2.1H4l2.3-2.1-.8-3.4z" />
          <path d="M8 8v5.5" />
        </svg>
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

  <Teleport to="body">
    <div
      v-if="menu"
      ref="menuRef"
      class="tab-menu"
      role="menu"
      :aria-label="t('tabs.menuLabel')"
      :style="{ left: `${menu.x}px`, top: `${menu.y}px` }"
    >
      <button
        class="menu-item"
        type="button"
        role="menuitem"
        @click="onAction(isPinned(menu.tabId) ? 'unpin' : 'pin', menu.tabId)"
      >
        {{ isPinned(menu.tabId) ? t('tabs.unpin') : t('tabs.pin') }}
      </button>
      <div class="menu-sep" role="separator" />
      <button class="menu-item" type="button" role="menuitem" @click="onAction('close', menu.tabId)">
        {{ t('tabs.menuClose') }}
      </button>
      <button
        class="menu-item"
        type="button"
        role="menuitem"
        :disabled="tabs.length <= 1"
        @click="onAction('closeOthers', menu.tabId)"
      >
        {{ t('tabs.closeOthers') }}
      </button>
      <button
        class="menu-item"
        type="button"
        role="menuitem"
        :disabled="isLastTab(menu.tabId)"
        @click="onAction('closeRight', menu.tabId)"
      >
        {{ t('tabs.closeRight') }}
      </button>
      <div class="menu-sep" role="separator" />
      <button
        class="menu-item menu-item--danger"
        type="button"
        role="menuitem"
        @click="onAction('closeAll', menu.tabId)"
      >
        {{ t('tabs.closeAll') }}
      </button>
    </div>
  </Teleport>
</template>

<style scoped>
.tabs {
  position: relative;
  display: flex;
  /* в колонке .main-head полоса занимает всю ширину и именно она скроллится */
  flex: none;
  width: 100%;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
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
/* Пустой квадратик-заглушка: та же высота, что у вкладки эндпоинта (17px бейдж + 12px паддинги + 2px линия) */
.tab--placeholder,
.tab--placeholder:hover {
  width: 31px;
  height: 31px;
  padding: 0;
  /* рамки как у обычной вкладки: только справа и снизу, без утолщения слева/сверху */
  border-right: 1px solid var(--border);
  border-bottom: 2px solid var(--border);
  background: var(--bg);
  overflow: hidden;
  cursor: default;
}
/* Косая черта из нижнего левого угла в правый верхний — «по умолчанию пусто» */
.tab--placeholder::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  width: 44px;
  height: 0.5px;
  background: var(--muted);
  opacity: 0.5;
  transform: translate(-50%, -50%) rotate(-45deg);
  pointer-events: none;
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
  font: 12px/1.4 var(--font-mono);
}
.pin-icon {
  flex: none;
  width: 11px;
  height: 11px;
  fill: none;
  stroke: var(--accent);
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.tab-menu {
  position: fixed;
  z-index: 1000;
  min-width: 180px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.menu-item {
  display: block;
  width: 100%;
  padding: 5px 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.menu-item:hover:not(:disabled),
.menu-item:focus-visible {
  background: var(--hover);
  outline: none;
}
.menu-item:disabled {
  color: var(--muted);
  opacity: 0.5;
  cursor: default;
}
.menu-item--danger:hover:not(:disabled),
.menu-item--danger:focus-visible {
  color: var(--danger);
}
.menu-sep {
  height: 1px;
  margin: 4px 0;
  background: var(--border);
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
