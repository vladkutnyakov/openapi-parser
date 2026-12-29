<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue';
import hljs from 'highlight.js/lib/core';
import json from 'highlight.js/lib/languages/json';
import {
  completeJsonBody,
  formatJsonBody,
  type JsonCompletion,
  type OpenApiSpec,
  type SchemaObject,
} from '@vladkutnyakov/qapi-core';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

hljs.registerLanguage('json', json);

const model = defineModel<string>({ required: true });

const props = defineProps<{
  /** undefined — схемы у формата нет; boolean — валидная схема без деталей */
  schema?: SchemaObject | boolean;
  spec: OpenApiSpec | null;
}>();

const bodyId = useId();
const listId = useId();

// Подсветка ввода: прозрачная textarea лежит поверх <pre> с тем же текстом и теми же
// метриками шрифта — так остаются нативные курсор, выделение и undo.
const editor = ref<HTMLElement | null>(null);
const input = ref<HTMLTextAreaElement | null>(null);
const mirror = ref<HTMLElement | null>(null);
/** Невидимый двойник поля: по нему меряется позиция каретки для всплывающего списка. */
const probe = ref<HTMLElement | null>(null);
const list = ref<HTMLElement | null>(null);

/** Ошибка форматирования живёт до следующей правки: подсказка не должна висеть вечно. */
const formatFailed = ref(false);
const suggestions = ref<{ base: string; result: JsonCompletion } | null>(null);
const active = ref(0);

/** Где нарисовать список: он не в потоке и не может влиять на раскладку формы. */
const popup = ref<{ left: number; top: number; above: boolean; maxHeight: number } | null>(null);

const MAX_POPUP_HEIGHT = 200;
const MIN_POPUP_HEIGHT = 80;

const highlighted = computed(() => {
  const value = model.value;
  // хвостовой перевод строки схлопнулся бы в <pre> — добавляем пробел,
  // иначе подсветка отстаёт от textarea на последней пустой строке
  const text = value.endsWith('\n') ? `${value} ` : value;
  return hljs.highlight(text, { language: 'json', ignoreIllegals: true }).value;
});

const items = computed(() => suggestions.value?.result.items ?? []);

const optionId = (index: number) => `${listId}-${index}`;

function syncScroll() {
  const source = input.value;
  const target = mirror.value;
  if (!source || !target) return;
  target.scrollTop = source.scrollTop;
  target.scrollLeft = source.scrollLeft;
}

/** Прокрутка поля уносит каретку — список едет вместе с ней, а не остаётся висеть. */
function onScroll() {
  syncScroll();
  if (items.value.length) void placePopup();
}

watch(highlighted, () => void nextTick(syncScroll));

// Чужая правка модели (форматирование, смена эндпоинта, сброс) снимает и список, и
// сообщение об ошибке. Список, рассчитанный по этому же тексту, не трогаем: base —
// строка, на которой он построен.
watch(model, (value) => {
  formatFailed.value = false;
  if (suggestions.value && suggestions.value.base !== value) close();
});

watch(
  () => props.schema,
  close,
);

// Подсветку активного пункта ведём сами: scrollIntoView прокрутил бы и предков списка.
watch(active, async (index) => {
  await nextTick();
  const element = list.value;
  const option = element?.children[index] as HTMLElement | undefined;
  if (!element || !option) return;
  if (option.offsetTop < element.scrollTop) element.scrollTop = option.offsetTop;
  else if (option.offsetTop + option.offsetHeight > element.scrollTop + element.clientHeight) {
    element.scrollTop = option.offsetTop + option.offsetHeight - element.clientHeight;
  }
});

function close() {
  suggestions.value = null;
  popup.value = null;
}

/**
 * Место списка — у каретки, как подсказки VSCode: над ней, если внизу не хватает
 * высоты, иначе под ней. Позиция меряется двойником поля, а не по самой textarea:
 * у неё нет API каретки.
 */
async function placePopup() {
  const element = input.value;
  const host = editor.value;
  const measure = probe.value;
  if (!suggestions.value || !element || !host || !measure) {
    popup.value = null;
    return;
  }

  await nextTick();
  measure.textContent = element.value.slice(0, element.selectionStart);
  const marker = document.createElement('span');
  // ZWSP держит пустую последнюю строку — иначе маркер уедет на строку выше
  marker.textContent = '\u200b';
  measure.append(marker);

  const hostRect = host.getBoundingClientRect();
  const measureRect = measure.getBoundingClientRect();
  const caretRect = marker.getBoundingClientRect();
  const style = getComputedStyle(element);
  const lineHeight = parseFloat(style.lineHeight) || 19;
  const padTop = parseFloat(style.paddingTop) || 0;
  // Строки не переносятся (white-space: pre + wrap="off"), поэтому номер строки
  // считается по переводам строки, а по вертикали ничего мерить не надо.
  const line = element.value.slice(0, element.selectionStart).split('\n').length - 1;

  const left = caretRect.left - hostRect.left - element.scrollLeft;
  const bottom = measureRect.top - hostRect.top + padTop + (line + 1) * lineHeight - element.scrollTop;
  const above = bottom - lineHeight - 4;
  const below = host.clientHeight - bottom - 4;
  const flip = below < MIN_POPUP_HEIGHT && above > MIN_POPUP_HEIGHT;

  popup.value = {
    left: Math.max(4, Math.min(left, host.clientWidth - 160)),
    top: flip ? bottom - lineHeight - 2 : bottom + 2,
    above: flip,
    maxHeight: Math.max(MIN_POPUP_HEIGHT, Math.min(MAX_POPUP_HEIGHT, flip ? above : below)),
  };
}

const popupStyle = computed(() => {
  const p = popup.value;
  if (!p) return { display: 'none' };
  return p.above
    ? { left: `${p.left}px`, bottom: `${editor.value ? editor.value.clientHeight - p.top : 0}px`, maxHeight: `${p.maxHeight}px` }
    : { left: `${p.left}px`, top: `${p.top}px`, maxHeight: `${p.maxHeight}px` };
});

function refresh(force = false) {
  const element = input.value;
  const { spec, schema } = props;
  // на выделении подсказки не нужны: заменяемый диапазон был бы не тем, что видит пользователь
  if (!element || !spec || schema === undefined || (!force && element.selectionStart !== element.selectionEnd)) {
    close();
    return;
  }
  const result = completeJsonBody(element.value, element.selectionStart, schema, spec);
  if (!result) {
    close();
    return;
  }
  suggestions.value = { base: element.value, result };
  active.value = 0;
  void placePopup();
}

function onInput(event: Event) {
  // во время композиции IME текст ещё не финальный: пересчитаем на итоговом input
  if ((event as InputEvent).isComposing) return;
  const element = event.target as HTMLTextAreaElement;
  formatFailed.value = false;
  model.value = element.value;
  refresh();
}

function applyFormat() {
  const formatted = formatJsonBody(model.value);
  close();
  formatFailed.value = formatted === undefined;
  if (formatted !== undefined && formatted !== model.value) model.value = formatted;
}

function move(step: number) {
  const count = items.value.length;
  if (count) active.value = (active.value + step + count) % count;
}

async function accept(index: number) {
  const current = suggestions.value;
  const element = input.value;
  if (!current || !element) return;
  const item = current.result.items[index];
  if (!item) return;

  const { start, end } = current.result;
  model.value = element.value.slice(0, start) + item.text + element.value.slice(end);
  const caret = start + item.text.length;
  const chained = current.result.kind === 'property' && item.text.endsWith(': ');
  close();

  await nextTick();
  element.focus();
  element.selectionStart = element.selectionEnd = caret;
  syncScroll();
  // после имени поля сразу подсказываем значения — курсор уже после ": "
  if (chained) refresh();
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;

  // принудительный вызов списка, как в редакторе: Ctrl+Space
  if (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && event.code === 'Space') {
    event.preventDefault();
    refresh(true);
    return;
  }

  if (items.value.length) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
      return;
    }
    // Tab применяет подсказку, как в редакторе: уйти из поля можно после Esc
    if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) {
      event.preventDefault();
      void accept(active.value);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    // каретка уходит — прежний диапазон замены устарел
    if (event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') close();
  }

  // Shift+Alt+F: e.code, а не e.key — на русской раскладке key === 'А'
  if (event.code === 'KeyF' && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    applyFormat();
  }
}
</script>

<template>
  <div ref="editor" class="json-editor">
    <div class="head">
      <label class="field-name" :for="bodyId">{{ t('request.body') }}</label>
      <button
        class="format"
        type="button"
        :title="t('request.formatJsonTitle')"
        aria-keyshortcuts="Alt+Shift+F"
        :disabled="!model.trim()"
        @click="applyFormat"
      >
        {{ t('request.formatJson') }}
      </button>
    </div>
    <div class="layers">
      <pre ref="mirror" class="mirror" aria-hidden="true"><code class="hljs" v-html="highlighted"></code></pre>
      <div ref="probe" class="probe" aria-hidden="true"></div>
      <textarea
        :id="bodyId"
        ref="input"
        class="input"
        :value="model"
        wrap="off"
        spellcheck="false"
        aria-autocomplete="list"
        aria-keyshortcuts="Control+Space"
        :aria-controls="items.length ? listId : undefined"
        :aria-activedescendant="items.length ? optionId(active) : undefined"
        @input="onInput"
        @keydown="onKeydown"
        @scroll="onScroll"
        @click="close"
        @blur="close"
      />
    </div>
    <p v-if="formatFailed" class="error" role="status">{{ t('request.invalidJsonBody') }}</p>
    <ul
      v-if="items.length"
      :id="listId"
      ref="list"
      class="suggestions"
      :style="popupStyle"
      role="listbox"
      :aria-label="t('request.bodySuggestions')"
    >
      <li
        v-for="(item, index) in items"
        :id="optionId(index)"
        :key="item.text"
        role="option"
        :aria-selected="index === active"
        :class="{ 'suggestion--active': index === active }"
        @mousedown.prevent
        @click="accept(index)"
      >
        {{ item.label }}
      </li>
    </ul>
  </div>
</template>

<style scoped>
.json-editor {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.field-name {
  color: var(--muted);
  font-size: 12px;
}
.layers {
  position: relative;
  flex: 1;
  min-height: 120px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  overflow: hidden;
}
.layers:focus-within {
  border-color: var(--accent);
}
/* Все три слоя обязаны иметь одинаковые шрифт, отступы и перенос строк,
   иначе символы и замер каретки разъедутся. */
.mirror,
.input,
.probe {
  margin: 0;
  padding: 10px 12px;
  border: none;
  font: 12px/1.6 var(--font-mono);
  tab-size: 2;
  white-space: pre;
}
.mirror {
  position: absolute;
  inset: 0;
  overflow: auto;
  pointer-events: none;
}
.mirror .hljs {
  background: transparent;
  padding: 0;
}
.probe {
  position: absolute;
  inset: 0;
  overflow: hidden;
  visibility: hidden;
  pointer-events: none;
}
.input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  resize: none;
  background: transparent;
  color: transparent;
  caret-color: var(--text);
  overflow: auto;
}
.input:focus {
  outline: none;
}
/* Непрозрачный фон выделения иначе спрятал бы текст зеркала под ним */
.input::selection {
  color: var(--text);
  background: var(--selected);
}
/* Тот же вторичный вид, что у .btn в OperationView: своих оттенков не заводим */
.format {
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font: 12px var(--font-ui);
  cursor: pointer;
}
.format:hover:enabled {
  background: var(--hover);
  border-color: var(--accent);
  color: var(--text);
}
.format:disabled {
  opacity: 0.6;
  cursor: default;
}
.error {
  flex: none;
  margin: 4px 0 0;
  color: var(--danger);
  font-size: 11px;
}
/*
 * Список висит поверх поля у каретки: не в потоке, иначе он раздвигал бы форму
 * на каждом нажатии. Вид — как у виджета подсказок VSCode.
 */
.suggestions {
  position: absolute;
  z-index: 20;
  min-width: 140px;
  max-width: calc(100% - 8px);
  margin: 0;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 6px;
  list-style: none;
  background: var(--panel);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.3);
  overflow: auto;
}
.suggestions li {
  padding: 4px 8px;
  border-radius: 4px;
  color: var(--text);
  font: 12px/1.6 var(--font-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.suggestions li:hover,
.suggestion--active {
  background: var(--hover);
}
</style>
