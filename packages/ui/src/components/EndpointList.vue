<script setup lang="ts">
import UiIcon from './UiIcon.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  computeVirtualWindow, scrollTopForIndex,
} from '@vladkutnyakov/qapi-plugin-sdk/helpers';
import {
  endpointSectionTitle,
  groupEndpointsBySection,
  type EndpointEntry,
} from '@vladkutnyakov/qapi-core';
import { t, type MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

const props = defineProps<{
  endpoints: EndpointEntry[];
  favorites: ReadonlySet<string>;
  recent: EndpointEntry[];
  selectedId: string;
  loading: boolean;
  /** Теги из корня спеки: задают порядок секций */
  tagOrder?: string[];
}>();

const emit = defineEmits<{ select: [entry: EndpointEntry]; collapse: []; favorite: [id: string] }>();
const mode = defineModel<'all' | 'favorites' | 'recent'>('mode', { required: true });
const headingKey = computed<MessageKey>(() =>
  mode.value === 'all' ? 'workspace.endpoints' : mode.value === 'favorites' ? 'endpoints.favorites' : 'endpoints.recent',
);

// состояние фильтров живёт в URL (см. useUrlState), сюда приходит через v-model
const search = defineModel<string>('search', { required: true });
const methodFilter = defineModel<string>('method', { required: true });
const methodsOpen = ref(true);

const methods = computed(() => ['ALL', ...new Set(props.endpoints.map((e) => e.method))]);

const filtered = computed(() => {
  const needle = search.value.trim().toLowerCase();
  const entries = mode.value === 'recent' ? props.recent : props.endpoints;
  return entries.filter((e) => {
    if (mode.value === 'favorites' && !props.favorites.has(e.id)) return false;
    if (methodFilter.value !== 'ALL' && e.method !== methodFilter.value) return false;
    if (!needle) return true;
    return (
      e.path.toLowerCase().includes(needle) ||
      (e.operationId?.toLowerCase().includes(needle) ?? false) ||
      (e.summary?.toLowerCase().includes(needle) ?? false)
    );
  });
});

const collapsedSections = ref<Set<string>>(new Set());

function toggleSection(title: string) {
  const next = new Set(collapsedSections.value);
  if (next.has(title)) next.delete(title);
  else next.add(title);
  collapsedSections.value = next;
}

type ListRow =
  | { type: 'section'; key: string; title: string; count: number; collapsed: boolean }
  | { type: 'item'; key: string; entry: EndpointEntry };

const rows = computed<ListRow[]>(() => {
  if (mode.value === 'recent') {
    return filtered.value.map(entry => ({ type: 'item', key: entry.id, entry }));
  }
  const sections = groupEndpointsBySection(filtered.value, props.tagOrder);
  const out: ListRow[] = [];
  for (const section of sections) {
    const collapsed = collapsedSections.value.has(section.title);
    out.push({
      type: 'section',
      key: `section:${section.title}`,
      title: section.title,
      count: section.endpoints.length,
      collapsed,
    });
    if (collapsed) continue;
    for (const entry of section.endpoints) {
      out.push({ type: 'item', key: entry.id, entry });
    }
  }
  return out;
});

const listRef = ref<HTMLElement | null>(null);

// ------------------------------------------------------------- виртуализация
//
// В DOM живёт только видимое окно строк. Дело не в самой прокрутке, а в ресайзе
// сайдбара: его ширина меняется на каждом pointermove, и браузер пересчитывает
// раскладку каждой строки списка. У спеки на тысячи эндпоинтов это тысячи боксов
// на событие мыши — ручка начинает заметно отставать от курсора. Арифметика окна
// вынесена в core и покрыта тестами, здесь остаётся только работа с DOM.

const scrollTop = ref(0);
const viewportHeight = ref(0);
// Высоту строки не зашиваем константой: в панели VSCode шрифт приезжает из темы
// редактора, и захардкоженное значение разъехалось бы с реальным ростом строки.
// До первого замера окно пустое — оно дорисуется сразу после монтирования.
const itemHeight = ref(0);
const windowRef = ref<HTMLElement | null>(null);

const visibleWindow = computed(() =>
  computeVirtualWindow({
    count: rows.value.length,
    itemHeight: itemHeight.value,
    viewportHeight: viewportHeight.value,
    scrollTop: scrollTop.value,
  }),
);

// Пока строка не измерена, окно пустое — и мерить было бы нечего: замкнутый круг.
// Поэтому первым кадром рисуем заголовок секции и первую строку, по строке снимаем
// высоту, и со следующего кадра список уже виртуализирован.
const visible = computed(() =>
  itemHeight.value > 0
    ? rows.value.slice(visibleWindow.value.start, visibleWindow.value.end)
    : rows.value.slice(0, 2),
);

// Заголовки секций получают ту же высоту, что и строки эндпоинтов, — тогда
// виртуализация остаётся арифметикой с одной высотой строки.
const rowStyle = computed(() =>
  itemHeight.value > 0 ? { '--endpoint-row-h': `${itemHeight.value}px` } : {},
);

function onScroll() {
  if (listRef.value) scrollTop.value = listRef.value.scrollTop;
}

function measure() {
  if (listRef.value) viewportHeight.value = listRef.value.clientHeight;
  // Строку меряем по реальному узлу: так учитываются и падинги, и шрифт темы.
  // Первым в окне теперь идёт заголовок секции, поэтому ищем именно строку эндпоинта.
  const windowEl = windowRef.value;
  if (!windowEl) return;
  const row = windowEl.querySelector<HTMLElement>('[data-row="item"]') ?? windowEl.firstElementChild;
  if (row) {
    const h = row.getBoundingClientRect().height;
    if (h > 0) itemHeight.value = h;
  }
}

// Высота окна меняется и без ресайза окна браузера — например, когда ручка сайдбара
// двигает соседнюю панель или в расширении меняется размер вебвью.
let observer: ResizeObserver | null = null;

onMounted(measure);

watch(listRef, el => {
  observer?.disconnect();
  if (el && typeof ResizeObserver !== 'undefined') {
    observer ??= new ResizeObserver(measure);
    observer.observe(el);
  }
});
onBeforeUnmount(() => observer?.disconnect());

// Список появляется не сразу (сначала «Загружаем спеку…»), поэтому меряем ещё и в
// момент, когда он впервые оказался в DOM: до этого listRef пуст и замер дал бы нули.
watch(
  () => rows.value.length > 0,
  async (has) => {
    if (!has) return;
    await nextTick();
    measure();
  },
  { immediate: true },
);

// Новый фильтр — новый список, и прежняя прокрутка к нему отношения не имеет: без
// сброса поиск, набранный в прокрученном списке, открывался бы где-то посередине,
// а при коротком результате — на пустом месте.
watch([search, methodFilter, mode], () => {
  if (listRef.value) listRef.value.scrollTop = 0;
  scrollTop.value = 0;
});

// Эндпоинт, восстановленный из URL, может оказаться далеко в списке — подкрутим к нему.
// С виртуализацией scrollIntoView больше не годится: выбранной строки может не быть в
// DOM, и прокручивать было бы нечего. Поэтому позицию считаем арифметикой по индексу.
watch(
  [() => props.selectedId, () => props.endpoints, itemHeight],
  async () => {
    if (!props.selectedId || !itemHeight.value) return;
    const target = props.endpoints.find((e) => e.id === props.selectedId);
    if (target) {
      const title = endpointSectionTitle(target);
      if (collapsedSections.value.has(title)) {
        const next = new Set(collapsedSections.value);
        next.delete(title);
        collapsedSections.value = next;
      }
    }
    await nextTick();
    const el = listRef.value;
    if (!el) return;
    const index = rows.value.findIndex((row) => row.type === 'item' && row.entry.id === props.selectedId);
    if (index < 0) return;
    el.scrollTop = scrollTopForIndex(index, itemHeight.value, el.clientHeight, el.scrollTop);
    onScroll();
  },
  { immediate: true },
);
</script>

<template>
  <aside class="endpoint-list">
    <strong class="heading">{{ t(headingKey) }}</strong>
    <div class="filters">
      <input
        v-model="search"
        class="search"
        type="text"
        spellcheck="false"
        :placeholder="t('endpoints.search')"
        :aria-label="t('endpoints.search')"
      />
      <button
        type="button"
        class="method-toggle"
        :class="{ 'method-toggle--active': methodFilter !== 'ALL' }"
        :aria-expanded="methodsOpen"
        :title="t('endpoints.methodFilter')"
        :aria-label="`${t('endpoints.methodFilter')}: ${methodFilter === 'ALL' ? t('endpoints.all') : methodFilter}`"
        @click="methodsOpen = !methodsOpen"
      >
        <span v-if="!methodsOpen && methodFilter !== 'ALL'">{{ methodFilter }}</span>
        <svg v-else class="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 4h12M4 8h8M6 12h4" />
        </svg>
      </button>
      <button
        class="collapse-btn"
        type="button"
        :title="t('endpoints.collapse')"
        :aria-label="t('endpoints.collapse')"
        @click="emit('collapse')"
      >
        <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8.5 4L4.5 8l4 4M12.5 4L8.5 8l4 4" />
        </svg>
      </button>
    </div>
    <div v-show="methodsOpen" class="method-chips" role="group" :aria-label="t('endpoints.methodFilter')">
      <button
        v-for="m in methods"
        :key="m"
        class="method-chip"
        type="button"
        :aria-pressed="methodFilter === m"
        @click="methodFilter = m"
      >
        {{ m === 'ALL' ? t('endpoints.all') : m }}
      </button>
    </div>

    <!--
      Первая загрузка: списка ещё нет, и «Загрузите спеку» в этот момент читалось бы
      как «ничего не происходит». Скелетон здесь был бы враньём о количестве строк —
      сколько их будет, мы не знаем, — поэтому обычная подпись с пульсацией.
    -->
    <div v-if="loading && !endpoints.length" class="empty empty--loading">{{ t('endpoints.loading') }}</div>
    <div v-else-if="!endpoints.length" class="empty">
      <UiIcon name="layers" /><p>{{ t('endpoints.empty') }}</p>
    </div>
    <div v-else-if="mode === 'recent' && !recent.length" class="empty">
      <UiIcon name="recent" /><p>{{ t('endpoints.noRecent') }}</p>
    </div>
    <div v-else-if="mode === 'favorites' && !favorites.size" class="empty">
      <UiIcon name="favorites" /><p>{{ t('endpoints.noFavorites') }}</p>
    </div>
    <div v-else-if="!filtered.length" class="empty">
      <UiIcon name="search" /><p>{{ t('endpoints.notFound') }}</p>
    </div>

    <!--
      Повторная загрузка: список остаётся на месте, но гасится и перестаёт принимать
      клики. Иначе видны эндпоинты прежней спеки, и непонятно, применилась смена
      источника или нет; выбор из погашенного списка всё равно затёрся бы приходом
      новой спеки.

      Список виртуальный: .items прокручивается, .sizer держит высоту всей спеки (иначе
      полоса прокрутки врала бы о её размере), .window сдвинут вниз на высоту
      неотрисованных строк. Строки внутри окна — обычные: сдвигается контейнер целиком,
      а не каждая по отдельности.
    -->
    <div
      v-else
      ref="listRef"
      class="items"
      :class="{ 'items--stale': loading }"
      :style="rowStyle"
      @scroll.passive="onScroll"
    >
      <div class="sizer" :style="{ height: `${visibleWindow.totalHeight}px` }">
        <ul ref="windowRef" class="window" :style="{ transform: `translateY(${visibleWindow.offsetTop}px)` }">
          <li v-for="row in visible" :key="row.key" :data-row="row.type">
            <button
              v-if="row.type === 'section'"
              class="section-head"
              type="button"
              :aria-expanded="!row.collapsed"
              @click="toggleSection(row.title)"
            >
              <svg
                class="chevron"
                :class="{ 'chevron--collapsed': row.collapsed }"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path d="M4.5 6l3.5 4 3.5-4" />
              </svg>
              <span class="section-title">{{ row.title }}</span>
              <span class="section-count">{{ row.count }}</span>
            </button>
            <template v-else>
              <button
                class="item"
                :class="{ 'item--selected': row.entry.id === selectedId }"
                :data-selected="row.entry.id === selectedId"
                :title="row.entry.summary"
                @click="emit('select', row.entry)"
              >
                <span class="method-badge" :data-method="row.entry.method">{{ row.entry.method }}</span>
                <span class="path">{{ row.entry.path }}</span>
              </button>
              <button
                class="favorite"
                :aria-pressed="favorites.has(row.entry.id)"
                :title="t(favorites.has(row.entry.id) ? 'endpoints.unstar' : 'endpoints.star')"
                :aria-label="`${t('endpoints.favorites')}: ${row.entry.method} ${row.entry.path}`"
                @click="emit('favorite', row.entry.id)"
              >
                <UiIcon name="favorites" />
              </button>
            </template>
          </li>
        </ul>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.endpoint-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
  box-shadow: var(--island-shadow);
}
.heading {
  padding: 15px 12px 0;
  font-size: 14px;
}
.filters {
  display: flex;
  gap: 6px;
  padding: 10px 10px 4px;
}
.favorite {
  background: transparent;
  border: none;
  color: var(--muted);
  cursor: pointer;
}
.window li[data-row='item'] { position: relative; }
.favorite {
  position: absolute;
  inset: 0 3px 0 auto;
  width: 28px;
  font-size: 17px;
  opacity: 0;
  transition: opacity 120ms;
}
.item:hover + .favorite,
.favorite:hover,
.favorite:focus-visible,
.favorite[aria-pressed='true'] { opacity: 1; }
@media (hover: none) {
  .favorite { opacity: 1; }
}
.favorite[aria-pressed='true'] svg { fill: currentColor; }
.favorite[aria-pressed='true'], .favorite:hover {
  color: var(--warning);
}
.search {
  flex: 1;
  min-width: 0;
  height: var(--control-height);
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: var(--text);
  font-size: 13px;
}
.search:focus {
  outline: none;
  border-color: var(--accent);
}
.method-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 10px 8px;
}
.method-toggle,
.method-chip {
  padding: 3px 7px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font: 600 10.5px/1.5 var(--font-mono);
  cursor: pointer;
}
.method-toggle {
  display: grid;
  place-items: center;
  min-width: var(--control-height);
  padding: 0 4px;
}
.method-toggle:hover,
.method-chip:hover {
  background: var(--hover);
  color: var(--text);
}
.method-toggle--active,
.method-toggle[aria-expanded='true'],
.method-chip[aria-pressed='true'] {
  background: var(--selected);
  color: var(--accent);
}
/*
 * Узкая и без рамки: это служебная кнопка, а не поле фильтра, и место в шапке нужнее
 * строке поиска. Иконка рисуется currentColor, поэтому color обязателен.
 */
.collapse-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: var(--control-height);
  margin-right: -4px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.collapse-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.icon {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 20px;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}
.empty :deep(svg) { width: 28px; height: 28px; opacity: 0.6; }
.empty--loading { color: var(--accent); }
.empty p { margin: 0; max-width: 220px; line-height: 1.5; }
/* мягкая пульсация: подпись сама сообщает, что процесс идёт, а не завис */
.empty--loading {
  animation: endpoints-pulse 1.6s ease-in-out infinite;
}
@keyframes endpoints-pulse {
  50% {
    opacity: 0.45;
  }
}
/*
 * Скроллер обязан растянуться на всю оставшуюся высоту сайдбара: из его clientHeight
 * считается видимое окно. Без flex: 1 / min-height: 0 высота схлопывается под контент,
 * окно выходит куда меньше экрана — и снизу списка остаётся пустота.
 *
 * Отступ снят со скроллера и отдан .sizer намеренно: clientHeight включает падинги,
 * а координаты строк отсчитываются от внутреннего края. Пока падинг был здесь,
 * подкрутка к выбранному эндпоинту недотягивала ровно на его величину — строка
 * вставала на 6px ниже границы. Теперь система координат у обоих одна.
 */
.items {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  transition: opacity 0.2s ease;
}
/* Держит высоту всей спеки, чтобы полоса прокрутки соответствовала числу эндпоинтов. */
.sizer {
  position: relative;
  padding: 6px;
  box-sizing: content-box;
}
/*
 * Окно вынуто из потока: иначе его собственная высота складывалась бы с высотой
 * .sizer, и список прокручивался бы дальше своего конца.
 *
 * Сдвигается transform'ом, а не top: сдвиг уезжает в композитор и не заставляет
 * браузер пересчитывать раскладку на каждом кадре прокрутки.
 */
.window {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  will-change: transform;
}
/*
 * Список прежней спеки на время загрузки новой: гаснет и не принимает клики.
 * Плавность объявлена на .items, а не здесь, — иначе снятие класса убирало бы и
 * саму transition, и возврат к рабочему виду происходил бы рывком.
 */
.items--stale {
  opacity: 0.45;
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .empty--loading {
    animation: none;
  }
  .items {
    transition: none;
  }
  .chevron {
    transition: none;
  }
}
/* заголовок секции занимает ту же высоту, что и строка эндпоинта */
.window li[data-row='section'] {
  height: var(--endpoint-row-h, auto);
}
.section-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  text-align: left;
  cursor: pointer;
}
.section-head:hover {
  background: var(--hover);
  color: var(--text);
}
.chevron {
  flex: none;
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform 0.15s;
}
.chevron--collapsed {
  transform: rotate(-90deg);
}
.section-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
  text-transform: capitalize;
}
.section-count {
  flex: none;
  color: var(--muted);
  font-size: 10px;
}
.item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 33px 7px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.item:hover {
  background: var(--hover);
}
.item--selected {
  background: var(--selected);
}
.path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 12px/1.5 var(--font-mono);
}
</style>
