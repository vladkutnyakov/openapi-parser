<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
// стили токенов подсветки — свои, на CSS-переменных (см. App.vue), чтобы работали обе темы
import {
  anchoredMatchIndex,
  findMatches,
  findTsReferences,
  stripComments,
  type BlockMeta,
  type GeneratedBlock,
  type TypeKind,
} from '@openapi-parser/core';
import { getHost, hostStorage } from '../host';
import { t, type MessageKey } from '../i18n';
import { useFindInTypes } from '../composables/useFindInTypes';
import { useHooksEditor } from '../composables/useHooksEditor';
import { usePlugins } from '../composables/usePlugins';
import { useBuiltin } from '../composables/useBuiltin';
import { invoke, typeActions, type PluginUi } from '../composables/pluginUi';
import FindBar from './FindBar.vue';
import TypeDiffPanel from './TypeDiffPanel.vue';
import TypeOutline, { type OutlineEntry } from './TypeOutline.vue';

hljs.registerLanguage('typescript', typescript);

const props = defineProps<{
  blocks: GeneratedBlock[];
  /** Встроенный режим — вывод внутри экрана операции: своя шапка эндпоинта не нужна */
  embedded?: boolean;
  /** Панель на экране: поиск по типам перехватывает клавиши только у активной */
  active?: boolean;
}>();

const embedded = computed(() => props.embedded === true);
const isActive = computed(() => props.active !== false);

/*
 * Для каждого блока: подсвеченный html для показа и чистый код (без комментариев)
 * для копирования. Метаданные (адрес, статус, Content-Type) идут отдельным полем —
 * в коде их больше нет, их рисует шаблон. Через этот computed надо тащить всё, что
 * нужно шаблону: чего здесь нет, для него не существует.
 */
const view = computed(() =>
  props.blocks.map((b) => ({
    name: b.name,
    kind: b.kind,
    meta: b.meta,
    html: b.code ? hljs.highlight(b.code, { language: 'typescript' }).value : '',
    copy: stripComments(b.code),
  })),
);

const allCode = computed(() =>
  view.value
    .map((b) => b.copy)
    .filter(Boolean)
    .join('\n\n'),
);

// ------------------------------------------------------------ группировка по секциям

type ViewBlock = (typeof view.value)[number];

/**
 * Названия секций хранятся ключами, а не готовыми строками: карта живёт на уровне
 * модуля, и t() здесь вычислился бы один раз — заголовки навсегда остались бы на
 * языке первого рендера. Резолвится ключ уже в шаблоне.
 *
 * Record по TypeKind, а не конкатенация `output.section${kind}`: новая категория в
 * core станет ошибкой tsc здесь, а не пустым заголовком у пользователя.
 */
const SECTION_KEY: Record<TypeKind, MessageKey> = {
  path: 'output.sectionPath',
  query: 'output.sectionQuery',
  body: 'output.sectionBody',
  response: 'output.sectionResponse',
  dto: 'output.sectionDto',
};

interface Section {
  kind: TypeKind;
  blocks: ViewBlock[];
  /** Весь код секции без комментариев — для кнопки копирования секции целиком */
  code: string;
}

// Блок без kind — заголовок эндпоинта: он не относится ни к одной секции и рисуется над ними.
// Кода в нём нет вовсе, только метаданные, поэтому берём сразу meta.
const header = computed<BlockMeta | undefined>(() => view.value.find((b) => !b.kind)?.meta);

/** Блоки по категориям, в порядке первого появления категории. Пустых секций не бывает. */
const sections = computed<Section[]>(() => {
  const byKind = new Map<TypeKind, ViewBlock[]>();
  for (const b of view.value) {
    if (!b.kind) continue;
    const list = byKind.get(b.kind);
    if (list) list.push(b);
    else byKind.set(b.kind, [b]);
  }
  return [...byKind].map(([kind, blocks]) => ({
    kind,
    blocks,
    code: blocks
      .map((b) => b.copy)
      .filter(Boolean)
      .join('\n\n'),
  }));
});

// ------------------------------------------------------------ сворачивание секций

// Свёрнутое состояние хранится по категории, а не по эндпоинту: свернувший DTO
// хочет, чтобы они остались свёрнутыми и на следующем эндпоинте.
// Храним именно свёрнутые: по умолчанию раскрыто всё, и битое значение даёт то же самое.
const COLLAPSED_KEY = 'openapi-parser:sections-collapsed';

const collapsed = ref<Set<TypeKind>>(readCollapsed());

function readCollapsed(): Set<TypeKind> {
  try {
    const raw = hostStorage.get(COLLAPSED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((k): k is TypeKind => typeof k === 'string' && k in SECTION_KEY));
  } catch {
    return new Set();
  }
}

function toggleSection(kind: TypeKind) {
  const next = new Set(collapsed.value);
  if (next.has(kind)) next.delete(kind);
  else next.add(kind);
  collapsed.value = next;
  hostStorage.set(COLLAPSED_KEY, JSON.stringify([...next]));
}

/**
 * Клик по заголовку секции. Если заголовок в этот момент прилип к шапке (секция
 * прокручена), после сворачивания её тело исчезает, scrollTop остаётся прежним —
 * и под курсором оказывается случайное место из следующих секций. Поэтому
 * возвращаем свёрнутую секцию туда, где только что стоял её заголовок.
 */
async function onSectionToggle(kind: TypeKind, e: MouseEvent) {
  const area = scrollArea.value;
  const section = (e.currentTarget as HTMLElement).closest<HTMLElement>('.section');
  const collapsing = !collapsed.value.has(kind);
  const stickyTop = area ? area.getBoundingClientRect().top : 0;
  const stuck = !!area && !!section && section.getBoundingClientRect().top < stickyTop;
  toggleSection(kind);
  if (!collapsing || !stuck) return;
  await nextTick();
  area!.scrollTop += section!.getBoundingClientRect().top - stickyTop;
}

// ------------------------------------------------------------ сворачивание типов

// По имени типа, а не по индексу: та же DTO на соседнем эндпоинте остаётся свёрнутой.
// Только на время сессии — в отличие от секций, имён много, и хранилище копило бы
// их без конца.
const collapsedBlocks = ref<Set<string>>(new Set());

function toggleBlock(name: string) {
  const next = new Set(collapsedBlocks.value);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  collapsedBlocks.value = next;
}

/**
 * То же, что onSectionToggle, но на уровень ниже: заголовок типа липнет под
 * заголовком секции. Над заголовком типа бывает строка метаданных, поэтому его
 * естественное место считаем от низа свёрнутого блока — ниже заголовка там
 * ничего не остаётся.
 */
async function onBlockToggle(name: string, e: MouseEvent) {
  const area = scrollArea.value;
  const head = (e.currentTarget as HTMLElement).closest<HTMLElement>('.block-head');
  const block = head?.closest<HTMLElement>('.block');
  if (!area || !head || !block) return toggleBlock(name);
  const collapsing = !collapsedBlocks.value.has(name);
  const sectionHeadH = block.closest('.section')?.querySelector<HTMLElement>('.section-head')?.offsetHeight ?? 0;
  const stickyTop = area.getBoundingClientRect().top + sectionHeadH;
  const stuck = block.getBoundingClientRect().top < stickyTop;
  toggleBlock(name);
  if (!collapsing || !stuck) return;
  await nextTick();
  area.scrollTop += block.getBoundingClientRect().bottom - head.offsetHeight - stickyTop;
}

// ------------------------------------------------------------ карта типов

// По умолчанию открыта: среди десятков DTO карта — главный способ найти нужный тип.
const OUTLINE_KEY = 'openapi-parser:outline-open';
const outlineOpen = ref(hostStorage.get(OUTLINE_KEY) !== '0');

/*
 * Компактный вид — по ширине корня, а не области прокрутки: та сжимается при показе
 * карты, и решение зависело бы от собственного результата. Пока ширина не измерена,
 * считаем вид компактным — иначе на узкой панели карта успела бы отнять место.
 */
const COMPACT_WIDTH = 680;
const rootEl = ref<HTMLElement | null>(null);
const rootWidth = ref(0);
let rootObserver: ResizeObserver | undefined;
watch(rootEl, (el) => {
  rootObserver?.disconnect();
  rootObserver = undefined;
  if (!el) return;
  rootObserver = new ResizeObserver(([entry]) => (rootWidth.value = Math.floor(entry.contentRect.width)));
  rootObserver.observe(el);
});
const compact = computed(() => embedded.value && rootWidth.value < COMPACT_WIDTH);

/*
 * Временное открытие карты в компактном виде: в хранилище не пишется — это взгляд
 * на карту поверх кода, а не выбор пользователя на будущее.
 */
const compactOutlineOpen = ref(false);
const outlineVisible = computed(() =>
  embedded.value
    ? isActive.value && (compact.value ? compactOutlineOpen.value : outlineOpen.value)
    : outlineOpen.value,
);

// Смена режима или возврат настольной раскладки закрывает временную карту
watch([compact, isActive], () => (compactOutlineOpen.value = false));

const outlineBtn = ref<HTMLElement | null>(null);
const outlineNav = ref<InstanceType<typeof TypeOutline> | null>(null);

function toggleOutline() {
  if (compact.value) {
    if (compactOutlineOpen.value) closeCompactOutline();
    else openCompactOutline();
    return;
  }
  outlineOpen.value = !outlineOpen.value;
  hostStorage.set(OUTLINE_KEY, outlineOpen.value ? '1' : '0');
  // пока карта закрыта, текущий тип не отслеживается — догоняем при открытии
  if (outlineOpen.value) void nextTick(updateActiveType);
}

function openCompactOutline() {
  compactOutlineOpen.value = true;
  void nextTick(() => {
    updateActiveType();
    // карта открыта по кнопке — сразу в её фильтр, иначе набирать имя нужно второй раз
    outlineNav.value?.focusFilter();
  });
}

function closeCompactOutline() {
  compactOutlineOpen.value = false;
  // фокус ушёл в карту — возвращаем его на кнопку, иначе он останется на оторванном узле
  outlineBtn.value?.focus();
}

/** Escape в карте: сначала чистит фильтр (это делает TypeOutline), потом закрывает её. */
function onOutlineEsc(e: KeyboardEvent) {
  if (e.defaultPrevented) return;
  closeCompactOutline();
}

async function onOutlineGo(kind: TypeKind, name: string) {
  await goToType(kind, name);
  if (compact.value) closeCompactOutline();
}

// Безымянные блоки (ответ без тела, заглушка ошибки) в карту не попадают: перейти к ним не по чему.
const outlineSections = computed<OutlineEntry[]>(() =>
  sections.value
    .map((s) => ({
      kind: s.kind,
      title: SECTION_KEY[s.kind],
      names: s.blocks.flatMap((b) => (b.name ? [b.name] : [])),
    }))
    .filter((s) => s.names.length),
);

/** Высота липкого заголовка секции, под которым встаёт тип. */
function sectionHeadHeight(el: Element): number {
  return el.closest('.section')?.querySelector<HTMLElement>('.section-head')?.offsetHeight ?? 0;
}

/** Тип, который сейчас на экране вывода, — `kind:name`; подсвечивается в карте. */
const activeType = ref<string | null>(null);

/**
 * Переход из карты. Блок ищется по секции и имени, а не по одному имени: один тип
 * может встретиться в разных секциях. Свёрнутое сначала разворачивается — у скрытого
 * блока рамка нулевая, и прокрутить к нему было бы нельзя. Блок встаёт сразу под
 * липким заголовком секции, а горизонталь сбрасывается: видно начало типа.
 */
async function goToType(kind: TypeKind, name: string) {
  let revealed = false;
  if (collapsed.value.has(kind)) {
    toggleSection(kind);
    revealed = true;
  }
  if (collapsedBlocks.value.has(name)) {
    toggleBlock(name);
    revealed = true;
  }
  if (revealed) await nextTick();
  const area = scrollArea.value;
  const block = blocksRoot.value?.querySelector<HTMLElement>(
    `.section[data-kind="${kind}"] .block[data-name="${CSS.escape(name)}"]`,
  );
  if (!area || !block) return;
  // У последних типов прокрутка упирается в конец, и тип не доезжает до верха —
  // тогда отслеживание выбрало бы тот, что выше. Выбор пользователя важнее:
  // пропускаем ровно одно событие прокрутки, вызванное этим переходом.
  skipSpy = true;
  area.scrollLeft = 0;
  area.scrollTop += block.getBoundingClientRect().top - area.getBoundingClientRect().top - sectionHeadHeight(block);
  activeType.value = `${kind}:${name}`;
}

/*
 * Текущий тип — последний, чей верх уже поднялся до линии под липким заголовком
 * секции. Считается раз в кадр и только при открытой карте: обход блоков на каждое
 * событие прокрутки — лишняя работа, а без карты результат никому не нужен.
 */
let spyFrame = 0;
let skipSpy = false;

function onAreaScroll() {
  if (!outlineVisible.value || spyFrame) return;
  spyFrame = requestAnimationFrame(() => {
    spyFrame = 0;
    if (skipSpy) {
      skipSpy = false;
      return;
    }
    updateActiveType();
  });
}

function updateActiveType() {
  const area = scrollArea.value;
  const root = blocksRoot.value;
  if (!area || !root) return;
  const top = area.getBoundingClientRect().top;
  let current: string | null = null;
  for (const block of root.querySelectorAll<HTMLElement>('.block[data-name]')) {
    const rect = block.getBoundingClientRect();
    if (!rect.height) continue; // внутри свёрнутой секции
    // +1 гасит дробные пиксели после перехода из карты
    const below = rect.top > top + sectionHeadHeight(block) + 1;
    // в самом начале вывода выше линии нет ничего — текущим считается первый тип
    if (below && current) break;
    current = `${block.closest<HTMLElement>('.section')?.dataset.kind}:${block.dataset.name}`;
    if (below) break;
  }
  activeType.value = current;
}

/** Ссылка ведёт к единственному одноимённому объявлению: DTO в приоритете, иначе — никак. */
function typeTarget(name: string): { kind: TypeKind; name: string } | null {
  const kinds = sections.value.flatMap((section) =>
    section.blocks.filter((block) => block.name === name && block.html).map(() => section.kind),
  );
  const dtos = kinds.filter((kind) => kind === 'dto');
  if (dtos.length) return dtos.length === 1 ? { kind: 'dto', name } : null;
  return kinds.length === 1 ? { kind: kinds[0], name } : null;
}

/**
 * Размечает в подсвеченном коде имена, у которых есть цель перехода: отдельный span
 * нужен из-за наведения — подсветить ровно имя через `::highlight` нельзя, а hljs
 * дробит блок на десятки узлов, и границы имени с ними не совпадают.
 */
function markTypeLinks() {
  const root = blocksRoot.value;
  if (!root) return;
  for (const pre of root.querySelectorAll<HTMLElement>('pre.code')) {
    // уже размечен: два вызова на одном DOM дали бы вложенные span'ы
    if (pre.querySelector('.type-link')) continue;
    const { text, nodes } = indexBlock(pre);
    // с конца: разметка режет текстовые узлы, и смещения ещё не разобранных ссылок
    // остались бы посчитанными от прежнего узла
    for (const reference of findTsReferences(text).reverse()) {
      // размечиваем только то, что действительно ведёт к объявлению: подчёркивание
      // и pointer у `Record` или имени без блока были бы ложью
      if (!typeTarget(reference.name)) continue;
      const from = nodeAt(nodes, reference.start);
      const to = nodeAt(nodes, reference.end - 1);
      const range = document.createRange();
      range.setStart(from.node, reference.start - from.start);
      range.setEnd(to.node, reference.end - to.start);
      const link = document.createElement('span');
      link.className = 'type-link';
      link.dataset.name = reference.name;
      // extract+insert, а не surroundContents: имя может пересечь границу span'ов hljs
      link.append(range.extractContents());
      range.insertNode(link);
    }
  }
}

/**
 * Ctrl+ЛКМ по размеченному имени типа ведёт к его объявлению — тем же переходом, что
 * и карта типов. Ссылка приходит готовым span'ом, поэтому арифметики смещений и
 * проверки попадания в буквы здесь больше нет.
 */
function onBlocksClick(e: MouseEvent) {
  if (e.button !== 0 || e.defaultPrevented || e.shiftKey || e.altKey) return;
  if (!e.ctrlKey && !e.metaKey) return;
  const link = (e.target as Element | null)?.closest?.('.type-link');
  if (!link || !blocksRoot.value?.contains(link)) return;
  const target = typeTarget(link.getAttribute('data-name') ?? '');
  if (!target) return;
  e.preventDefault();
  void goToType(target.kind, target.name);
}

// Подчёркивание показываем только при нажатом Ctrl/⌘: иначе код превратился бы
// в частокол из ссылок и непонятно, что сработает по обычному клику.
const ctrlHeld = ref(false);

function syncModifier(e: KeyboardEvent) {
  ctrlHeld.value = e.ctrlKey || e.metaKey;
}

function clearModifier() {
  ctrlHeld.value = false;
}

// Разметка живёт в DOM после v-html — переразмечаем на каждый новый вывод
watch(view, () => void nextTick(markTypeLinks), { immediate: true });

// смена эндпоинта пересоздаёт блоки — текущий тип пересчитываем по новому DOM
watch(view, () => {
  if (outlineVisible.value) void nextTick(updateActiveType);
});

// открытая панель сравнения: имя типа + его чистый код
const compare = ref<{ name: string; code: string } | null>(null);

// при смене эндпоинта старый тип для сравнения теряет смысл
watch(
  () => props.blocks,
  () => (compare.value = null),
);

const copiedKey = ref('');
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

async function copy(text: string, key: string) {
  if (!text) return;
  // копирование берёт на себя хост: в вебе это clipboard браузера, в расширении — API VSCode
  await getHost().copyText(text);
  copiedKey.value = key;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => (copiedKey.value = ''), 1500);
}

// ------------------------------------------------------------ поиск по типам (Ctrl+F)

const {
  open: findOpen,
  query,
  activeIndex,
  total,
  scope,
  supported,
  openFind,
  closeFind,
  clearScope,
  step,
} = useFindInTypes();
const { open: hooksEditorOpen } = useHooksEditor();
const { managerOpen: pluginsOpen } = usePlugins();
const compareId = 'builtin:compare';
useBuiltin(compareId, () => t('output.compare'), {
  inject: ['ui'],
  apply(ctx) {
    ctx.get<PluginUi>('ui')!.registerTypeAction({
      id: compareId,
      get title() { return t('output.compareTitle'); },
      run(type) { compare.value = type; },
    });
    ctx.effect(() => () => { compare.value = null; });
  },
});

const scrollArea = ref<HTMLElement | null>(null);
const blocksRoot = ref<HTMLElement | null>(null);

/*
 * Видимая ширина области прокрутки (--area-w). Содержимое шире неё, когда типы
 * длинные, а заголовкам секций и рамкам блоков нужна именно видимая ширина:
 * процентами её не взять, проценты считаются от широкого содержимого. Floor —
 * чтобы дробный остаток не дал лишней полосы прокрутки. Область живёт внутри
 * v-else, поэтому наблюдатель переподключается по появлению элемента.
 */
const areaWidth = ref(0);
let areaObserver: ResizeObserver | undefined;
watch(scrollArea, (el) => {
  areaObserver?.disconnect();
  areaObserver = undefined;
  if (!el) return;
  areaObserver = new ResizeObserver(([entry]) => (areaWidth.value = Math.floor(entry.contentRect.width)));
  areaObserver.observe(el);
});
const findBar = ref<InstanceType<typeof FindBar> | null>(null);

const hasBlocks = computed(() => props.blocks.length > 0);
/** Есть ли что искать: блоки без кода (шапка, ответ без тела) не в счёт. */
const hasCode = computed(() => view.value.some((b) => b.html));
/**
 * Блок без категории и имени — заглушка ошибки генерации из App.vue. Секции у неё
 * нет, поэтому без отдельного вывода она пропала бы молча.
 */
const note = computed(() => props.blocks.find((b) => !b.kind && !b.name)?.code ?? '');
/** Есть ли хоть один тип с кодом: если нет, вместо пустоты объясняем, почему её нет. */
const hasTypedCode = computed(() => sections.value.some((s) => s.blocks.some((b) => b.copy)));

// имена глобальные на весь документ — отсюда префикс
const HL_ALL = 'openapi-find';
const HL_ACTIVE = 'openapi-find-active';
/** Отступ, на который отводим совпадение от края при подкрутке. */
const SCROLL_MARGIN = 24;

/** Найденные совпадения текущего запроса, в порядке появления в панели. */
let ranges: Range[] = [];

/**
 * Имя блока, внутри которого был последний клик; null — клик был мимо блоков.
 * Ctrl+F превращает его в область поиска: кликнул в DTO — ищешь в ней.
 */
let lastBlock: string | null = null;

function clearHighlights() {
  ranges = [];
  total.value = 0;
  CSS.highlights?.delete(HL_ALL);
  CSS.highlights?.delete(HL_ACTIVE);
}

/**
 * Плоский текст одного блока и карта «смещение → текстовый узел»: по ней смещения
 * из findMatches превращаются обратно в позиции внутри DOM.
 */
function indexBlock(root: Node): { text: string; nodes: { node: Text; start: number }[] } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number }[] = [];
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text;
    nodes.push({ node, start: text.length });
    text += node.data;
  }
  return { text, nodes };
}

/** Узел, которому принадлежит смещение. Двоичный поиск: узлов в блоке бывают сотни. */
function nodeAt(nodes: { node: Text; start: number }[], offset: number): { node: Text; start: number } {
  let lo = 0;
  let hi = nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (nodes[mid].start <= offset) lo = mid;
    else hi = mid - 1;
  }
  return nodes[lo];
}

/**
 * Совпадение выше видимой области — то есть пользователь его уже пролистал.
 *
 * У совпадения в свёрнутом типе или секции рамка нулевая, и без подмены оно
 * считалось бы «выше экрана» даже внизу вывода. Берём рамку ближайшего видимого
 * предка: свёрнутого типа (его заголовок виден), а если свёрнута вся секция — её.
 */
function isAboveViewport(range: Range, top: number): boolean {
  let rect: DOMRect | undefined = range.getBoundingClientRect();
  if (!rect.height && !rect.width) {
    const start = range.startContainer;
    const el = start instanceof Element ? start : start.parentElement;
    rect = el?.closest('.block')?.getBoundingClientRect();
    if (!rect?.height) rect = el?.closest('.section')?.getBoundingClientRect();
  }
  return !!rect && rect.bottom <= top;
}

/**
 * Пересобрать подсветку по текущему запросу.
 *
 * Индексируем каждый блок отдельно, а не всё разом: так совпадение, сшитое через
 * границу двух несвязанных типов, невозможно в принципе — а это и есть желаемое.
 *
 * Текущим становится первое совпадение не раньше якоря, а не первое во всём выводе:
 * иначе поиск поля в нижней DTO уносил бы панель к верхним на каждую букву.
 * Якорь — прежнее текущее совпадение, если оно ещё в документе (правка запроса: DOM
 * тот же, и допечатка буквы не должна сдвигать с места). Иначе — верх видимой
 * области: поиск только открыли, сменился эндпоинт (v-html пересоздал узлы, и
 * прежний Range оторван) или область поиска.
 */
function rebuildHighlights(fromViewport = false) {
  const prev = fromViewport ? undefined : ranges[activeIndex.value];
  ranges = [];
  const root = blocksRoot.value;
  if (!root || !query.value) {
    clearHighlights();
    return;
  }

  let blocks = [...root.querySelectorAll<HTMLElement>('pre.code')];
  if (scope.value) {
    const inScope = blocks.filter((b) => b.closest<HTMLElement>('.block')?.dataset.name === scope.value);
    // Блока с таким именем на этом эндпоинте нет — снимаем область, а не показываем
    // «Нет совпадений», в котором пользователь застрял бы. Пересоберёт watch по scope.
    if (!inScope.length) {
      clearScope();
      return;
    }
    blocks = inScope;
  }

  for (const block of blocks) {
    const { text, nodes } = indexBlock(block);
    if (!nodes.length) continue;
    for (const m of findMatches(text, query.value)) {
      const from = nodeAt(nodes, m.start);
      const to = nodeAt(nodes, m.end - 1);
      const range = document.createRange();
      range.setStart(from.node, m.start - from.start);
      range.setEnd(to.node, m.end - to.start);
      ranges.push(range);
    }
  }

  total.value = ranges.length;
  if (prev?.startContainer.isConnected) {
    activeIndex.value = anchoredMatchIndex(
      ranges.length,
      (i) => ranges[i].compareBoundaryPoints(Range.START_TO_START, prev) < 0,
    );
  } else {
    const top = scrollArea.value?.getBoundingClientRect().top ?? 0;
    activeIndex.value = anchoredMatchIndex(ranges.length, (i) => isAboveViewport(ranges[i], top));
  }
  paintHighlights();
}

/**
 * Развернуть секцию и тип, внутри которых оказалось совпадение.
 *
 * Без этого шаг поиска в свёрнутое выглядел бы сломанным: узел скрыт,
 * getBoundingClientRect даёт нули, и scrollRangeIntoView молча ничего не делает —
 * счётчик растёт, а панель стоит на месте.
 *
 * Возвращает true, если что-то развернули: вызывающему нужно дождаться перерисовки,
 * иначе он померит всё те же нулевые размеры.
 */
function revealMatch(range: Range): boolean {
  const start = range.startContainer;
  const el = start instanceof Element ? start : start.parentElement;
  let revealed = false;
  const kind = el?.closest<HTMLElement>('.section')?.dataset.kind as TypeKind | undefined;
  if (kind && collapsed.value.has(kind)) {
    toggleSection(kind);
    revealed = true;
  }
  const name = el?.closest<HTMLElement>('.block')?.dataset.name;
  if (name && collapsedBlocks.value.has(name)) {
    toggleBlock(name);
    revealed = true;
  }
  return revealed;
}

/** Разложить найденное по двум реестрам: текущее совпадение красится ярче остальных. */
async function paintHighlights() {
  if (!ranges.length) {
    CSS.highlights.delete(HL_ALL);
    CSS.highlights.delete(HL_ACTIVE);
    return;
  }
  const active = ranges[activeIndex.value];
  const others = ranges.filter((_, i) => i !== activeIndex.value);
  if (others.length) CSS.highlights.set(HL_ALL, new Highlight(...others));
  else CSS.highlights.delete(HL_ALL);
  if (active) {
    CSS.highlights.set(HL_ACTIVE, new Highlight(active));
    // размеры появляются только после перерисовки развёрнутого
    if (revealMatch(active)) await nextTick();
    scrollRangeIntoView(active);
  } else {
    CSS.highlights.delete(HL_ACTIVE);
  }
}

/**
 * У Range нет элемента, которому можно позвать scrollIntoView, — считаем сами.
 * Обе рамки в координатах вьюпорта, поэтому разница между ними сразу даёт
 * смещение внутри контейнера.
 */
function scrollRangeIntoView(range: Range) {
  const area = scrollArea.value;
  if (!area) return;
  const rect = range.getBoundingClientRect();
  // нулевые размеры — узел оторвался от документа, скроллить некуда
  if (!rect.height && !rect.width) return;
  const box = area.getBoundingClientRect();

  // сверху прилипают заголовки секции и типа, в которых лежит совпадение:
  // доведённое ровно до верха, оно спряталось бы под ними
  const start = range.startContainer;
  const startEl = start instanceof Element ? start : start.parentElement;
  const headH =
    (startEl?.closest('.section')?.querySelector('.section-head')?.getBoundingClientRect().height ?? 0) +
    (startEl?.closest('.block')?.querySelector('.block-head')?.getBoundingClientRect().height ?? 0);

  // Низ и правый край — по client-размерам, а не по рамке: рамка включает полосы
  // прокрутки, и совпадение у края пряталось бы под ними.
  const above = rect.top - (box.top + headH);
  const below = rect.bottom - (box.top + area.clientHeight);
  if (above < 0) area.scrollTop += above - SCROLL_MARGIN;
  else if (below > 0) area.scrollTop += below + SCROLL_MARGIN;

  // типы бывают широкими — горизонталь считаем так же
  const left = rect.left - box.left;
  const right = rect.right - (box.left + area.clientWidth);
  if (left < 0) area.scrollLeft += left - SCROLL_MARGIN;
  else if (right > 0) area.scrollLeft += right + SCROLL_MARGIN;
}

// v-html пересоздаёт поддерево целиком, поэтому после смены эндпоинта собранные
// Range указывают на оторванные узлы — пересобираем и по view, и по запросу.
// Смена области — единственный случай, когда прежнее совпадение ещё в документе,
// но якорем быть не должно: кликнули в другую DTO — искать надо от того, что видно в ней.
watch([view, query, findOpen, scope], async (now, before) => {
  if (!findOpen.value || !query.value || !isActive.value) {
    clearHighlights();
    return;
  }
  await nextTick();
  // за время перерисовки панель могли скрыть — подсвечивать скрытое незачем
  if (!findOpen.value || !isActive.value) return;
  rebuildHighlights(now[3] !== before[3]);
});

// шаг по совпадениям — только перекраска, искать заново незачем
watch(activeIndex, () => {
  if (findOpen.value && ranges.length) paintHighlights();
});

/** В поле ввода Ctrl+F отдаём браузеру — кроме поля самого поиска. */
function isTextEntry(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.closest('.find-bar')) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable;
}

function onDocKeydown(e: KeyboardEvent) {
  // Сравниваем code, а не key: на русской раскладке Ctrl+F даёт key === 'а',
  // и поиск молча перестал бы открываться ровно там, где им пользуются.
  if (e.code !== 'KeyF' || !(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (!supported) return; // без CSS.highlights пусть откроется штатный поиск браузера
  if (hooksEditorOpen.value || pluginsOpen.value) return; // модалка поверх всего — перехват был бы кражей
  if (isTextEntry(e.target)) return;
  e.preventDefault(); // иначе поверх виджета встанет строка поиска браузера
  // область задаётся и при открытом виджете: повторный Ctrl+F после клика
  // в другую DTO переключает поиск на неё
  if (findOpen.value) {
    scope.value = lastBlock;
    findBar.value?.focusInput();
  } else openFind(lastBlock);
}

/**
 * Запоминаем блок последнего клика. Клики по строке поиска не в счёт: иначе
 * повторный Ctrl+F из её поля сбросил бы только что заданную область.
 */
function onDocPointerdown(e: PointerEvent) {
  const el = e.target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function' || el.closest('.find-bar')) return;
  const block = blocksRoot.value?.contains(el) ? el.closest<HTMLElement>('.block') : null;
  lastBlock = block?.dataset.name || null;
}

/**
 * Поиск по кнопке всегда идёт по всему выводу: последний клик внутри типа здесь ни
 * при чём — кнопку нажимают, чтобы искать везде.
 */
function openFindAll() {
  if (findOpen.value) {
    clearScope();
    findBar.value?.focusInput();
    return;
  }
  openFind();
}

/*
 * Слушатели нужны как раз пока виджет закрыт, поэтому условие здесь — «есть где
 * искать». Отдельная ветка встроенного режима: там панель может быть скрыта другим
 * режимом, а без CSS.highlights подсветки не будет вовсе — тогда сочетание остаётся
 * браузеру, а кнопка поиска не показывается.
 */
const listenersOn = computed(() =>
  embedded.value ? isActive.value && hasCode.value && supported : hasBlocks.value,
);

watch(
  listenersOn,
  (on) => {
    if (on) {
      document.addEventListener('keydown', onDocKeydown);
      document.addEventListener('pointerdown', onDocPointerdown);
    } else {
      document.removeEventListener('keydown', onDocKeydown);
      document.removeEventListener('pointerdown', onDocPointerdown);
      lastBlock = null;
      // набранный запрос не стираем: вернувшись в типы, его увидят тем же
      closeFind();
      clearHighlights();
    }
  },
  { immediate: true },
);

onMounted(() => {
  window.addEventListener('keydown', syncModifier);
  window.addEventListener('keyup', syncModifier);
  window.addEventListener('blur', clearModifier);
  // блоки уже в DOM: размечаем ссылки сразу, не дожидаясь следующей смены вывода
  void nextTick(markTypeLinks);
});

onBeforeUnmount(() => {
  areaObserver?.disconnect();
  rootObserver?.disconnect();
  cancelAnimationFrame(spyFrame);
  window.removeEventListener('keydown', syncModifier);
  window.removeEventListener('keyup', syncModifier);
  window.removeEventListener('blur', clearModifier);
  document.removeEventListener('keydown', onDocKeydown);
  document.removeEventListener('pointerdown', onDocPointerdown);
  // реестр подсветок глобальный на документ — иначе она пережила бы компонент
  clearHighlights();
});
</script>

<template>
  <section ref="rootEl" class="type-output" :class="{ 'type-output--embedded': embedded }">
    <p v-if="!blocks.length" class="empty">{{ t('output.empty') }}</p>
    <template v-else>
      <!--
        Строка поиска и шапка эндпоинта стоят над областью прокрутки, а не внутри неё:
        прокрутка общая на обе оси, и изнутри шапку утаскивало бы вбок вместе с кодом.
        Заодно подкрутке к совпадению не приходится вычитать их высоту.
      -->
      <FindBar
        v-if="findOpen"
        ref="findBar"
        v-model="query"
        :active-index="activeIndex"
        :total="total"
        :scope="scope"
        @step="step"
        @close="closeFind"
        @clear-scope="clearScope"
      />
      <div class="toolbar">
        <div class="toolbar-left">
        <!--
          Заголовок эндпоинта живёт в шапке над прокруткой: при прокрутке длинного
          вывода должно оставаться видно, чьи это типы. Это не код, а факты о ручке —
          рисуются интерфейсом, а не комментарием внутри <pre>. Метод и путь —
          первой строкой, summary — второй, обе с многоточием. summary приходит
          из спеки и не переводится.
        -->
        <header v-if="header && !embedded" class="endpoint">
          <!--
            Метод с путём — своей строкой-обёрткой, а не соседями summary во flex-wrap:
            при переносе длинный путь уезжал бы под метод целиком вместо многоточия.
          -->
          <div class="endpoint-line">
            <span class="method-badge" :data-method="header.method">{{ header.method }}</span>
            <!--
              Путь — кнопка, а не span с @click: по нему кликают, значит он должен
              доставаться с клавиатуры и называть себя скринридеру. Копируется голый
              путь без метода: его вставляют в код клиента, а не в лог.
            -->
            <button
              class="endpoint-path"
              type="button"
              :title="t('output.copyPathTitle')"
              @click="copy(header.path!, '__path')"
            >
              {{ header.path }}
            </button>
            <!--
              Соседом кнопки, а не внутри: путь обрезается многоточием, и подпись
              внутри него уезжала бы под обрезку. v-if — место под неё не резервируется.
            -->
            <span v-if="copiedKey === '__path'" class="endpoint-copied">{{ t('output.copied') }}</span>
          </div>
          <span v-if="header.summary" class="endpoint-summary" :title="header.summary">{{ header.summary }}</span>
        </header>
        <!--
          Видимая кнопка поиска: сочетание клавиш — не единственный вход. Кнопка ищет
          по всему выводу; без Custom Highlight подсветки не будет, поэтому её нет.
        -->
        <button
          v-if="supported && (!embedded || hasCode)"
          class="copy-btn find-open"
          type="button"
          :title="t('output.findPlaceholder')"
          :aria-label="t('output.findPlaceholder')"
          @click="openFindAll"
        >
          <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5l3.5 3.5" />
          </svg>
          <span>{{ t('output.findPlaceholder') }}</span>
        </button>
        </div>
        <button
          v-if="!embedded || outlineSections.length"
          ref="outlineBtn"
          class="copy-btn copy-btn--icon copy-btn--all"
          :class="{ 'copy-btn--active': outlineVisible }"
          type="button"
          :title="t('outline.toggle')"
          :aria-label="t('outline.toggle')"
          :aria-pressed="embedded ? undefined : outlineOpen"
          :aria-expanded="embedded ? outlineVisible : undefined"
          @click="toggleOutline"
        >
          <svg class="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 4h2M2.5 8h2M2.5 12h2M6.5 4h7M8.5 8h5M8.5 12h5" />
          </svg>
        </button>
        <button
          v-if="!embedded || allCode"
          class="copy-btn copy-btn--icon copy-btn--all"
          type="button"
          :title="t('output.copyAllTitle')"
          :aria-label="t('output.copyAll')"
          @click="copy(allCode, '__all')"
        >
          <svg v-if="copiedKey === '__all'" class="icon icon--ok" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-6" />
          </svg>
          <svg v-else class="icon" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
            <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
          </svg>
        </button>
      </div>
      <!-- Карта — соседом области прокрутки: она не прокручивается вместе с типами -->
      <div class="output-main">
        <div
          ref="scrollArea"
          class="scroll-area"
          :style="areaWidth ? { '--area-w': `${areaWidth}px` } : undefined"
          @scroll.passive="onAreaScroll"
        >
          <div
            ref="blocksRoot"
            class="blocks"
            :class="{ 'blocks--ctrl': ctrlHeld }"
            @click="onBlocksClick"
          >
            <!--
              Без этого экран без кода (у эндпоинта одни ответы без тела) выглядел бы
              просто пустым. Заглушка ошибки генерации — тоже обычным текстом, а не
              подсвеченным кодом: это сообщение интерфейса, а не TypeScript.
            -->
            <p v-if="note" class="output-note">{{ note }}</p>
            <p v-else-if="!hasTypedCode" class="output-note">{{ t('output.noTypes') }}</p>

            <section
              v-for="s in sections"
              :key="s.kind"
              class="section"
              :class="`section--${s.kind}`"
              :data-kind="s.kind"
            >
              <!--
                Две настоящие кнопки-соседа, а не вложенные друг в друга: кнопка внутри
                кнопки — невалидная разметка, и скринридер такую вложенность схлопывает.
                Сворачивание висит на button, а не на div с @click, чтобы ходить с клавиатуры.
              -->
              <div class="section-head">
                <button
                  class="section-toggle"
                  type="button"
                  :title="t('output.toggleSection')"
                  :aria-expanded="!collapsed.has(s.kind)"
                  @click="onSectionToggle(s.kind, $event)"
                >
                  <span class="section-caret">{{ collapsed.has(s.kind) ? '▸' : '▾' }}</span>
                  <span class="section-title">{{ t(SECTION_KEY[s.kind]) }}</span>
                  <span class="section-count">{{ s.blocks.length }}</span>
                </button>
                <button
                  v-if="s.code"
                  class="copy-btn copy-btn--icon section-copy"
                  type="button"
                  :title="t('output.copySectionTitle')"
                  :aria-label="t('output.copySection')"
                  @click="copy(s.code, `s:${s.kind}`)"
                >
                  <svg
                    v-if="copiedKey === `s:${s.kind}`"
                    class="icon icon--ok"
                    viewBox="0 0 16 16"
                    aria-hidden="true"
                  >
                    <path d="M3.5 8.5l3 3 6-6" />
                  </svg>
                  <svg v-else class="icon" viewBox="0 0 16 16" aria-hidden="true">
                    <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
                    <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
                  </svg>
                </button>
              </div>

              <!--
                v-show, а не v-if: скрытые pre.code обязаны остаться в документе, иначе
                rebuildHighlights их не обойдёт и Ctrl+F молча терял бы совпадения в
                свёрнутой секции — счётчик врал бы пользователю.
              -->
              <div v-show="!collapsed.has(s.kind)" class="section-body">
                <div
                  v-for="(b, i) in s.blocks"
                  :key="i"
                  class="block"
                  :class="{ 'block--scoped': findOpen && b.name && scope === b.name }"
                  :data-name="b.name ?? undefined"
                >
                  <!--
                    Строка метаданных над блоком: статус ответа с описанием и Content-Type.
                    Раньше это были комментарии внутри кода — там они красились как
                    описания полей и в потоке типов не читались. status и description
                    приходят из спеки как есть, переводится только рамка вокруг них.
                  -->
                  <div v-if="b.meta && (b.meta.status || b.meta.contentType)" class="block-meta">
                    <span v-if="b.meta.status" class="meta-status">{{ b.meta.status }}</span>
                    <span v-if="b.meta.description" class="meta-desc">{{ b.meta.description }}</span>
                    <span v-if="b.meta.noBody" class="meta-nobody">{{ t('output.noResponseBody') }}</span>
                    <span
                      v-if="b.meta.contentType"
                      class="meta-ct"
                      :title="
                        b.meta.otherContentTypes?.length
                          ? t('output.contentTypeOthers', { list: b.meta.otherContentTypes.join(', ') })
                          : t('output.contentType')
                      "
                    >
                      {{ b.meta.contentType }}
                      <span v-if="b.meta.otherContentTypes?.length" class="meta-ct-more">
                        {{ t('output.contentTypeMore', { count: b.meta.otherContentTypes.length }) }}
                      </span>
                    </span>
                  </div>
                  <!--
                    Кнопки блока — иконочные: на строку их две у каждого типа, и подписи
                    съедали бы место у самого имени. Смысл несут title и aria-label:
                    без текста внутри кнопка иначе осталась бы безымянной для скринридера.
                    Иконки рисуются currentColor, поэтому обе темы получаются даром.
                    Сворачивание — на кнопке с именем, соседке кнопок блока, а не на всей
                    строке: кнопка внутри кнопки невалидна, как и у заголовка секции.
                  -->
                  <div v-if="b.name && b.copy" class="block-head">
                    <button
                      class="block-toggle"
                      type="button"
                      :title="t('output.toggleBlock')"
                      :aria-expanded="!collapsedBlocks.has(b.name)"
                      @click="onBlockToggle(b.name, $event)"
                    >
                      <span class="section-caret">{{ collapsedBlocks.has(b.name) ? '▸' : '▾' }}</span>
                      <span class="block-name">{{ b.name }}</span>
                    </button>
                    <button
                      class="copy-btn copy-btn--icon"
                      :title="t('output.copyOneTitle')"
                      :aria-label="t('output.copy')"
                      @click="copy(b.copy, `${s.kind}:${i}`)"
                    >
                      <svg
                        v-if="copiedKey === `${s.kind}:${i}`"
                        class="icon icon--ok"
                        viewBox="0 0 16 16"
                        aria-hidden="true"
                      >
                        <path d="M3.5 8.5l3 3 6-6" />
                      </svg>
                      <svg v-else class="icon" viewBox="0 0 16 16" aria-hidden="true">
                        <rect x="5.5" y="5.5" width="8" height="9" rx="1.5" />
                        <path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1" />
                      </svg>
                    </button>
                    <button
                      v-for="action in typeActions"
                      :key="action.id"
                      class="copy-btn"
                      :class="{ 'copy-btn--icon': action.id === compareId, 'copy-btn--active': action.id === compareId && compare?.name === b.name }"
                      :title="action.title"
                      :aria-label="action.id === compareId ? t('output.compare') : action.title"
                      :aria-pressed="action.id === compareId ? compare?.name === b.name : undefined"
                      @click="invoke(() => action.run({ name: b.name!, code: b.copy }))"
                    >
                      <svg v-if="action.id === compareId" class="icon" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M6.5 3.5h-3v9h3M9.5 3.5h3v9h-3" />
                        <path d="M8 1.5v13" />
                      </svg>
                      <template v-else>{{ action.title }}</template>
                    </button>
                  </div>
                  <!-- v-show по той же причине, что у секций: поиск обходит pre.code в DOM -->
                  <pre
                    v-if="b.html"
                    v-show="!(b.name && collapsedBlocks.has(b.name))"
                    class="code"
                  ><code class="hljs" v-html="b.html"></code></pre>
                </div>
              </div>
            </section>
          </div>
        </div>
        <!-- Карта — соседом области прокрутки, пока для неё есть место -->
        <TypeOutline
          v-if="outlineVisible && !compact"
          :sections="outlineSections"
          :active="activeType"
          @go="onOutlineGo"
        />
        <!--
          Узкий вывод: карта накрывает правый край кода, а не отнимает у него ширину.
          Ширина области от этого не меняется — иначе решение о компактном виде
          зависело бы от собственного результата.
        -->
        <div v-else-if="outlineVisible" class="outline-overlay" @keydown.esc="onOutlineEsc">
          <TypeOutline
            ref="outlineNav"
            :sections="outlineSections"
            :active="activeType"
            @go="onOutlineGo"
          />
        </div>
      </div>
      <TypeDiffPanel
        v-if="compare"
        :spec-type-name="compare.name"
        :spec-code="compare.code"
        @close="compare = null"
      />
    </template>
  </section>
</template>

<style scoped>
.type-output {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
}
/* Встроенный вывод — колонка экрана операции: занимает остаток высоты и не диктует ширину */
.type-output--embedded {
  flex: 1;
  min-width: 0;
}
.output-main {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
}
/* Карта в компактном виде — накладка поверх правого края кода, ширину кода не трогает */
.outline-overlay {
  position: absolute;
  inset: 0 0 0 auto;
  z-index: 3;
  display: flex;
  width: min(220px, 100%);
}
.outline-overlay :deep(.outline) {
  width: 100%;
}
/* Сообщение вместо пустого вывода: эндпоинт без типов, ошибка генерации */
.output-note {
  margin: 8px 16px;
  max-width: calc(var(--area-w, 100%) - 32px);
  color: var(--muted);
  font: 12px/1.6 ui-monospace, Consolas, monospace;
  white-space: pre-wrap;
}
/*
 * Одна прокрутка на обе оси: широкие типы листаются одной полосой, а не каждый своей.
 * min-width: 0 — иначе flex-элемент растянулся бы под широкий код и вытолкнул карту.
 */
.scroll-area {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
}
.empty {
  padding: 24px;
  color: var(--muted);
  font-size: 14px;
}
.toolbar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  padding: 10px 16px;
  background: var(--bg);
  border-bottom: 1px solid var(--border);
}
/* Слева — шапка эндпоинта и поиск, справа — иконочные действия */
.toolbar-left {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.find-open {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
}
.copy-btn {
  padding: 4px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.copy-btn:hover {
  border-color: var(--accent);
}
/* высота от общего токена: шапка вывода обязана совпадать с шапкой сайдбара,
   иначе горизонтальная граница под ними идёт с перепадом. Квадрат — под иконку */
.copy-btn--all {
  flex: none;
  width: var(--control-height);
  height: var(--control-height);
}
.copy-btn--active {
  border-color: var(--accent);
  color: var(--accent);
}
/* иконочная кнопка: квадрат под 16px-иконку вместо горизонтальных отступов под текст */
.copy-btn--icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
  color: var(--muted);
}
.copy-btn--icon:hover {
  color: var(--text);
}
.copy-btn--icon.copy-btn--active {
  color: var(--accent);
}
/*
 * Контур, а не заливка: иконки наследуют color кнопки через currentColor,
 * поэтому обе темы и палитра VSCode работают без отдельных правил.
 */
.icon {
  display: block;
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.icon--ok {
  color: var(--success);
  stroke-width: 1.8;
}
/*
 * Ширина — по самому широкому типу, но не уже видимой части: тогда полоса
 * прокрутки одна на весь вывод, а фон и рамки не обрываются посреди кода.
 *
 * Горизонтального падинга здесь нет: он у .section-body, чтобы липкий заголовок
 * секции мог занять всю видимую ширину — иначе в полосах падинга по бокам от него
 * просвечивал бы прокручиваемый код.
 *
 * Видимую ширину внутри берут из --area-w за вычетом отступов слева и справа:
 * 16px — поля .section-body, ещё 12px слева — его отбивка (10px падинг + 2px
 * полоса). Меняя эти отступы, правьте и calc ниже.
 */
.blocks {
  /*
   * Высота заголовка секции — отступ, под которым липнет заголовок типа. Задана,
   * а не измерена: строку держит иконочная кнопка копирования (26px), у неё
   * размеры в px и от шрифта темы не зависят.
   */
  --section-head-h: 35px;
  width: max-content;
  min-width: 100%;
  padding: 8px 0 24px;
}
/*
 * Заголовок эндпоинта в липкой шапке. Метод — бейджем того же цвета, что в сайдбаре
 * (.method-badge в App.vue), путь моноширинный (в нём значимы {фигурные скобки}
 * и слеши) — первой строкой; summary — второй, обычным текстом. Строки не
 * переносятся: длинный путь и summary обрезаются многоточием.
 */
.endpoint {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  margin-right: auto;
}
.endpoint-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
/*
 * Кнопка, но выглядит как текст: рамка и фон появляются только на hover/focus,
 * иначе заголовок превратился бы в панель управления. Пунктир снизу — намёк,
 * что элемент кликабельный: одного курсора мало, он виден лишь под мышью.
 */
.endpoint-path {
  flex: 0 1 auto;
  min-width: 0;
  padding: 0;
  border: 0;
  border-bottom: 1px dashed var(--border);
  background: none;
  font: 600 13px/1.5 ui-monospace, Consolas, monospace;
  color: var(--text);
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.endpoint-path:hover {
  border-bottom-color: var(--accent);
  color: var(--accent);
}
/* Подтверждение появляется рядом с путём и только после клика — место под него не резервируется */
.endpoint-copied {
  flex: none;
  color: var(--success);
  font-family: -apple-system, 'Segoe UI', Roboto, sans-serif;
  font-size: 11px;
  font-weight: 400;
  white-space: nowrap;
}
/* summary из спеки — отдельной строкой под адресом, полный текст — в title */
.endpoint-summary {
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/*
 * Метаданные блока (код ответа, его описание, Content-Type). Отбиты от кода
 * и набраны пропорциональным шрифтом — так их видно как подпись к типу,
 * а не как очередную строку TypeScript.
 */
/* max-width — иначе длинное описание ответа не переносилось бы, а растягивало вывод вбок */
.block-meta {
  max-width: calc(var(--area-w) - 44px);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-top: 10px;
  font-size: 11px;
}
.meta-status {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  color: var(--text);
  font-weight: 600;
  font-family: ui-monospace, Consolas, monospace;
}
.meta-desc {
  color: var(--muted);
}
.meta-nobody {
  color: var(--muted);
  font-style: italic;
}
/*
 * Content-Type идёт по потоку, а не прижимается вправо: у тела запроса слева от
 * него ничего нет (статус есть только у ответов), и margin-left: auto оставлял бы
 * там пустую полосу с одиноким бейджем на краю.
 */
.meta-ct {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--panel);
  color: var(--muted);
  font-family: ui-monospace, Consolas, monospace;
  cursor: default;
}
.meta-ct-more {
  color: var(--accent);
}
.section {
  margin-top: 14px;
}
/*
 * Заголовок секции липнет к верху области: в длинной секции DTO иначе не видно,
 * к какой категории относится код на экране, а свернуть или скопировать её можно
 * было бы, только долистав до начала. Липнет в пределах своей секции — следующая
 * выталкивает предыдущую сама. Фон обязателен: код под ним не должен просвечивать.
 *
 * Липнет и слева, во всю видимую ширину: при горизонтальной прокрутке кнопка
 * копирования секции иначе уезжала бы за край вместе с кодом. Отступ от краёв —
 * падингом внутри, а не зазором снаружи: в зазоре просвечивал бы код.
 */
.section-head {
  position: sticky;
  top: 0;
  left: 0;
  /* выше заголовков типов: уходя, секция утаскивает их под свой заголовок */
  z-index: 2;
  width: var(--area-w);
  height: var(--section-head-h);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 16px;
  background: var(--bg);
  border-bottom: 1px solid var(--border);
}
/* тянется на всю ширину, чтобы клик по пустому месту строки тоже сворачивал секцию */
.section-toggle {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
  font: 600 11px/1.4 -apple-system, 'Segoe UI', Roboto, sans-serif;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  text-align: left;
  cursor: pointer;
}
.section-toggle:hover {
  color: var(--text);
}
/* явный color: без него треугольник берёт чёрный по умолчанию и пропадает в тёмной теме */
.section-caret {
  width: 10px;
  color: var(--muted);
  font-size: 10px;
}
.section-title {
  color: inherit;
}
.section-count {
  padding: 1px 6px;
  border-radius: 8px;
  background: var(--panel);
  color: var(--muted);
  font-size: 10px;
  letter-spacing: 0;
}
/* кнопка копирования секции прижата к правому краю: .section-toggle забирает остаток строки */
.section-copy {
  flex: none;
}
/*
 * Полоса слева — единственный носитель цвета категории. Цвета берутся из переменных
 * App.vue, поэтому в панели VSCode они автоматически приезжают из темы редактора.
 */
/* Цвет — переменной на секции: полосу продолжает и липкий заголовок типа (.block-head::before). */
.section {
  --kind-color: var(--muted);
}
.section--path {
  --kind-color: var(--accent);
}
.section--query {
  --kind-color: var(--warning);
}
.section--body {
  --kind-color: var(--success);
}
.section--response {
  --kind-color: var(--danger);
}
.section-body {
  margin: 4px 16px 0;
  padding-left: 10px;
  border-left: 2px solid var(--kind-color);
}
/*
 * По своему коду, но не уже видимой части: рамка .block--scoped обводит именно
 * этот тип — и при прокрутке вправо, и у короткого типа рядом с широким.
 */
.block {
  position: relative;
  width: max-content;
  min-width: calc(var(--area-w) - 44px);
  margin-bottom: 4px;
}
/*
 * Блок, которым ограничен поиск: видно, почему в соседних DTO подсветки нет.
 * Псевдоэлементом, а не outline: outline блока рисуется под липким заголовком
 * типа, и заливка его зазоров вырезала бы из рамки куски. z-index как у
 * заголовка типа — поверх него по порядку в DOM, но под заголовком секции.
 */
.block--scoped::after {
  content: '';
  position: absolute;
  inset: -3px;
  z-index: 1;
  border: 1px dashed var(--accent);
  border-radius: 4px;
  pointer-events: none;
}
/*
 * Заголовок типа липнет под заголовком секции: в длинной DTO должно быть видно,
 * чей это код, и доступны свернуть/скопировать/сравнить. Липнет в пределах своего
 * блока — следующий тип выталкивает предыдущий сам.
 *
 * Слева липнет на место начала кода (16px поля + 12px отбивка .section-body),
 * шириной в видимую часть. Боковые зазоры закрыты псевдоэлементами с фоном —
 * иначе в них просвечивал бы прокручиваемый код, а слева в зазоре продолжается
 * цветная полоса секции.
 */
.block-head {
  position: sticky;
  top: var(--section-head-h);
  left: 28px;
  z-index: 1;
  width: calc(var(--area-w) - 44px);
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
  padding: 4px 0;
  background: var(--bg);
}
.block-head::before,
.block-head::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
}
.block-head::before {
  left: -28px;
  width: 28px;
  background: linear-gradient(
    to right,
    var(--bg) 16px,
    var(--kind-color) 16px,
    var(--kind-color) 18px,
    var(--bg) 18px
  );
}
.block-head::after {
  right: -16px;
  width: 16px;
  background: var(--bg);
}
.block-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
  cursor: pointer;
}
.block-toggle:hover .block-name {
  color: var(--text);
}
.block-name {
  font: 600 12px/1.4 ui-monospace, Consolas, monospace;
  color: var(--muted);
}
.code {
  margin: 0;
  font: 13px/1.6 ui-monospace, Consolas, 'Courier New', monospace;
}
.code .hljs {
  background: transparent;
  padding: 0;
}
/*
 * Ссылка размечена в рантайме, поэтому :deep — иначе scoped-атрибут до span'а не дотянется.
 *
 * Имя подсвечивается уже по наведению: видно, что под курсором тип, а не поле или
 * служебное слово. Курсор и подчёркивание — только с нажатым Ctrl/⌘: без него тем же
 * кликом выделяют текст, и обещать переход нельзя.
 */
:deep(.type-link:hover) {
  border-radius: 2px;
  background: var(--hover);
}
.blocks--ctrl :deep(.type-link) {
  cursor: pointer;
}
.blocks--ctrl :deep(.type-link:hover) {
  text-decoration: underline;
}
</style>
