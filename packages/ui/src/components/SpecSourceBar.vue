<script setup lang="ts">
import UiIcon from './UiIcon.vue';
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { requestEnvironment } from '@vladkutnyakov/qapi-plugin-sdk/vue';
import type { OpenApiSpec } from '@vladkutnyakov/qapi-core';
import { filterRecentSources, type RecentSource } from '@vladkutnyakov/qapi-plugin-sdk/helpers';
import type { AuthPrompt } from '@qapi/platform';
import { useTheme } from '@qapi/platform';
import { useLocale } from '@qapi/platform';
import { getHost } from '@qapi/platform';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

const model = defineModel<string>({ required: true });

const { theme, toggle } = useTheme();
const { locale, toggle: toggleLocale } = useLocale();
const host = getHost();
const { servers, selectedServer, selectServer } = inject(requestEnvironment)!;

const props = defineProps<{
  loading: boolean;
  error: string;
  spec: OpenApiSpec | null;
  authPrompt: AuthPrompt | null;
  recent: RecentSource[];
  actions: readonly { id: string; title: string; icon: string; run: () => unknown }[];
}>();

const emit = defineEmits<{
  load: [];
  run: [action: () => unknown];
  openPlugins: [];
  search: [];
  openAuth: [];
  submitCookie: [cookie: string];
  pickRecent: [source: string];
  forgetRecent: [source: string];
  renameRecent: [source: string, name: string];
}>();

const cookie = ref('');

function submitCookie() {
  const value = cookie.value.trim();
  if (!value) return;
  emit('submitCookie', value);
  cookie.value = ''; // не держим сессионный секрет в состоянии компонента дольше нужного
}

// ------------------------------------------------------------ автокомплит по истории

const menu = ref(false);
const settings = ref<HTMLDialogElement>();
const menuRoot = ref<HTMLElement | null>(null);
const editing = ref(false);
let originalSource = '';

function cancelEdit() {
  if (editing.value) model.value = originalSource;
  dismiss();
}

function toggleMenu() {
  const opening = !menu.value;
  cancelEdit();
  menu.value = opening;
}

function editSource() {
  menu.value = false;
  originalSource = model.value;
  editing.value = true;
  nextTick(() => {
    sourceInput.value?.focus();
    sourceInput.value?.select();
  });
}
function focusSource() {
  editSource();
}

function openSettings() {
  dismiss();
  settings.value?.showModal();
}
defineExpose({ focusSource, openSettings });

function dismiss() {
  menu.value = false;
  editing.value = false;
  closeList();
}

const open = ref(false);
const activeIndex = ref(-1);
const comboRoot = ref<HTMLElement | null>(null);
const listRoot = ref<HTMLElement | null>(null);
const sourceInput = ref<HTMLInputElement | null>(null);

// в строке ввода обычно уже стоит текущий источник; фильтровать по нему бессмысленно —
// пользователь получил бы список из одной записи вместо всей истории
const query = computed(() => (props.recent.some((i) => i.source === model.value) ? '' : model.value));

const suggestions = computed(() => filterRecentSources(props.recent, query.value));

const activeId = computed(() =>
  activeIndex.value >= 0 ? `spec-recent-${activeIndex.value}` : undefined,
);

// какую запись переименовываем (её source) — состояние живёт здесь,
// потому что закрытие списка обязано сбрасывать и незакоммиченное переименование
const renaming = ref<string | null>(null);
const renameDraft = ref('');

function openList() {
  if (!suggestions.value.length || open.value) return;
  open.value = true;
  activeIndex.value = -1;
}

function closeList() {
  open.value = false;
  activeIndex.value = -1;
  renaming.value = null;
}

function pick(source: string) {
  dismiss();
  emit('pickRecent', source);
}

// удаление не должно закрывать список: обычно чистят несколько записей подряд
function forget(source: string) {
  emit('forgetRecent', source);
  activeIndex.value = -1;
}

/** Enter в строке ввода: подсвеченная подсказка важнее набранного текста. */
function submit() {
  const active = open.value ? suggestions.value[activeIndex.value] : undefined;
  if (active) {
    pick(active.source);
    return;
  }
  dismiss();
  emit('load');
}

function move(delta: number) {
  if (!suggestions.value.length) return;
  if (!open.value) {
    open.value = true;
    // список только что открылся — первое нажатие ↓ должно встать на первую запись, ↑ на последнюю
    activeIndex.value = delta > 0 ? 0 : suggestions.value.length - 1;
    scrollActiveIntoView();
    return;
  }
  const count = suggestions.value.length;
  const next = activeIndex.value + delta;
  // -1 (ничего не выбрано) остаётся достижимым: так можно вернуться к своему тексту
  activeIndex.value = next < -1 ? count - 1 : next >= count ? -1 : next;
  scrollActiveIntoView();
}

function scrollActiveIntoView() {
  nextTick(() => {
    listRoot.value
      ?.querySelector<HTMLElement>('.combo__item--active')
      ?.scrollIntoView({ block: 'nearest' });
  });
}

// ------------------------------------------------------------ переименование записи

function startRename(item: RecentSource) {
  renaming.value = item.source;
  renameDraft.value = item.name ?? '';
  nextTick(() => comboRoot.value?.querySelector<HTMLInputElement>('.combo__rename-input')?.focus());
}

function commitRename() {
  const source = renaming.value;
  if (source === null) return;
  emit('renameRecent', source, renameDraft.value);
  renaming.value = null;
  sourceInput.value?.focus();
}

function cancelRename() {
  renaming.value = null;
  sourceInput.value?.focus();
}

// ------------------------------------------------------------ закрытие по клику вне

function onDocPointerDown(e: PointerEvent) {
  const target = e.target as Element;
  if (menuRoot.value?.contains(target)) return;
  menu.value = false;
  if (!comboRoot.value?.contains(target) && !target.closest('.reload-btn')) cancelEdit();
}

watch([open, menu, editing], () => {
  if (open.value || menu.value || editing.value) document.addEventListener('pointerdown', onDocPointerDown);
  else document.removeEventListener('pointerdown', onDocPointerDown);
});

// последняя подходящая запись могла быть удалена или отфильтрована — закрываем сами
watch(suggestions, (list) => {
  if (!list.length) closeList();
  else if (activeIndex.value >= list.length) activeIndex.value = -1;
});

// набор текста в строке ввода открывает список сам, как в поисковой строке
watch(model, () => {
  if (document.activeElement === sourceInput.value) openList();
});

onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocPointerDown));

/**
 * Разбить строку на части для подсветки совпадения. Подсветка чисто визуальная,
 * поэтому регистр запроса игнорируем, а вырезаем ровно то, что есть в строке.
 */
function highlight(text: string): { text: string; match: boolean }[] {
  const q = query.value.trim();
  if (!q) return [{ text, match: false }];
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return [{ text, match: false }];
  return [
    { text: text.slice(0, at), match: false },
    { text: text.slice(at, at + q.length), match: true },
    { text: text.slice(at + q.length), match: false },
  ].filter((part) => part.text);
}
</script>

<template>
  <header class="spec-bar" @keydown.esc="cancelEdit">
    <div class="row">
      <div ref="menuRoot">
        <button
          class="theme-btn brand"
          :aria-expanded="menu"
          :aria-label="t('workspace.menu')"
          :title="t('workspace.menu')"
          @click="toggleMenu"
        >Q <UiIcon name="menu" /></button>
        <div v-if="menu" class="menu" @click="menu = false">
          <button @click="editSource">{{ t('workspace.open') }}</button>
          <button @click="emit('search')">{{ t('workspace.search') }}</button>
          <button @click="emit('openPlugins')">{{ t('plugins.open') }}</button>
          <button @click="emit('openAuth')">{{ t('authManager.title') }}</button>
          <button v-for="action in actions" :key="action.id" @click="emit('run', action.run)">{{ action.title }}</button>
        </div>
      </div>
      <div ref="comboRoot" class="combo">
        <button v-if="spec && !editing && !error && !authPrompt" class="theme-btn project" :title="model" @click="editSource">
          <span>{{ spec.info?.title || t('spec.untitled') }}</span>
          <UiIcon name="chevron" class="project-chevron" />
        </button>
        <input
          v-else
          ref="sourceInput"
          v-model="model"
          class="source-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          role="combobox"
          aria-autocomplete="list"
          :aria-expanded="open"
          :aria-activedescendant="activeId"
          :placeholder="t('spec.placeholder')"
          @focus="openList"
          @keydown.enter.prevent="submit"
          @keydown.down.prevent="move(1)"
          @keydown.up.prevent="move(-1)"
          @keydown.esc="closeList"
        />
        <ul v-if="open && suggestions.length" ref="listRoot" class="combo__list" role="listbox">
          <li
            v-for="(item, i) in suggestions"
            :id="`spec-recent-${i}`"
            :key="item.source"
            class="combo__item"
            :class="{ 'combo__item--active': i === activeIndex }"
            role="option"
            :aria-selected="i === activeIndex"
            @pointerenter="activeIndex = i"
          >
            <!-- переименование прямо в строке списка: отдельный диалог здесь избыточен -->
            <template v-if="renaming === item.source">
              <input
                v-model="renameDraft"
                class="combo__rename-input"
                type="text"
                spellcheck="false"
                :placeholder="t('spec.namePlaceholder')"
                @keydown.enter.prevent="commitRename"
                @keydown.esc.stop.prevent="cancelRename"
              />
              <button class="combo__icon" :title="t('spec.saveName')" @click="commitRename"><UiIcon name="check" /></button>
              <button class="combo__icon" :title="t('spec.cancel')" @click="cancelRename"><UiIcon name="close" /></button>
            </template>
            <template v-else>
              <button class="combo__pick" :title="item.source" @click="pick(item.source)">
                <span v-if="item.name" class="combo__name">
                  <span v-for="(part, p) in highlight(item.name)" :key="p" :class="{ 'combo__hit': part.match }">{{ part.text }}</span>
                </span>
                <span class="combo__path" :class="{ 'combo__path--only': !item.name }">
                  <span v-for="(part, p) in highlight(item.source)" :key="p" :class="{ 'combo__hit': part.match }">{{ part.text }}</span>
                </span>
              </button>
              <button
                class="combo__icon"
                :title="item.name ? t('spec.rename') : t('spec.setName')"
                @click="startRename(item)"
              >
                <UiIcon name="edit" />
              </button>
              <button
                class="combo__icon combo__icon--danger"
                :title="t('spec.forget')"
                @click="forget(item.source)"
              >
                <UiIcon name="close" />
              </button>
            </template>
          </li>
        </ul>
      </div>
      <!--
        Подпись уехала в title: круговая стрелка одинаково читается и как «загрузить»,
        и как «обновить», а во время загрузки крутится — состояние видно без текста.
        Иконка вставлена инлайном на currentColor, а не символом: ↻ рисуется по-разному
        в разных шрифтах, а эмодзи не подчиняется цвету кнопки. Пакет с иконками ради
        одной штуки не заводим — у ui и так всего две runtime-зависимости.
      -->
      <button
        class="theme-btn reload-btn"
        :disabled="loading"
        :title="loading ? t('load.loading') : spec ? t('load.refresh') : t('load.load')"
        :aria-label="loading ? t('load.loading') : spec ? t('load.refresh') : t('load.load')"
        @click="dismiss(); emit('load')"
      >
        <!--
          Форма взята дословно из Lucide rotate-cw (ISC), включая viewBox 24: свои
          координаты я подбирал на глаз и получал неестественный контур. Здесь важны
          два приёма готовых наборов — дуга не обрывается на окружности, а выходит по
          касательной наружу, и наконечник рисуется тем же штрихом (уголок v/h), а не
          залитым треугольником: заливка стыкуется со штрихом утолщением.
          Размер задаёт CSS, поэтому пересчитывать сетку на 16 незачем.
        -->
        <svg
          class="load-btn__icon"
          :class="{ 'load-btn__icon--spin': loading }"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
          <path d="M21 3v5h-5" />
        </svg>
      </button>
      <button class="theme-btn quick" :title="t('workspace.search')" @click="emit('search')">
        <UiIcon name="search" />
        <span>{{ t('workspace.search') }}</span><kbd>Ctrl K</kbd>
      </button>
      <select
        v-if="servers.length > 1"
        class="environment"
        :aria-label="t('requestAuth.environment')"
        :title="selectedServer"
        :value="selectedServer"
        @change="selectServer(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="server in servers" :key="server.url" :value="server.url">
          {{ server.description || server.url }}
        </option>
      </select>
      <button class="theme-btn preferences" :title="t('plugins.settings')" :aria-label="t('plugins.settings')" @click="openSettings">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="M2 5h4m4 0h8M2 15h8m4 0h4" />
          <circle cx="8" cy="5" r="2" /><circle cx="12" cy="15" r="2" />
        </svg>
      </button>
    </div>
    <dialog ref="settings" class="preferences-dialog" :aria-label="t('plugins.settings')" @click.self="settings?.close()">
      <div class="preferences-inner">
        <div class="pref-head">
          <h2>{{ t('plugins.settings') }}</h2>
          <button class="theme-btn" :aria-label="t('docs.closePanel')" @click="settings?.close()"><UiIcon name="close" /></button>
        </div>
        <div class="pref-row">
          <span>{{ t('workspace.language') }}</span>
          <div class="row">
            <button v-for="lang in ['ru', 'en']" :key="lang" class="theme-btn" :aria-pressed="locale === lang" @click="locale !== lang && toggleLocale()">
              {{ lang.toUpperCase() }}
            </button>
          </div>
        </div>
        <div v-if="host.kind === 'web'" class="pref-row">
          <span>{{ t('workspace.theme') }}</span>
          <div class="row">
            <button class="theme-btn" :aria-pressed="theme === 'light'" @click="theme !== 'light' && toggle()">{{ t('theme.light') }}</button>
            <button class="theme-btn" :aria-pressed="theme === 'dark'" @click="theme !== 'dark' && toggle()">{{ t('theme.dark') }}</button>
          </div>
        </div>
        <nav class="pref-nav">
          <button class="pref-link" type="button" @click="settings?.close(); emit('openPlugins')">
            <span>{{ t('plugins.open') }}</span>
            <UiIcon name="chevron" class="pref-chevron" />
          </button>
          <button class="pref-link" type="button" @click="settings?.close(); emit('openAuth')">
            <span>{{ t('authManager.title') }}</span>
            <UiIcon name="chevron" class="pref-chevron" />
          </button>
        </nav>
      </div>
    </dialog>
    <!--
      Полоса неопределённого прогресса на нижней границе панели. Загрузка иначе
      видна только вращением иконки в кнопке 34×34 — в углу экрана, куда никто не
      смотрит; движение через всю ширину заметно периферийным зрением.

      position: absolute поверх бордера, а не элемент в потоке: появление полосы не
      должно сдвигать разметку под ней. Высота 2px совпадает с бордером, поэтому
      полоса читается как подсветившаяся граница панели, а не как новый элемент.
    -->
    <div v-if="loading" class="progress" role="progressbar" :aria-label="t('load.progress')">
      <div class="progress__bar" />
    </div>
    <p v-if="error" class="status status--error">{{ error }}</p>
    <div v-if="authPrompt" class="auth">
      <p class="auth__hint">
        <!-- открывает хост: в вебе новая вкладка, в расширении — системный браузер -->
        <a
          class="auth__link"
          :href="authPrompt.loginUrl"
          @click.prevent="host.openExternal(authPrompt.loginUrl)"
        >
          {{ t('auth.login') }}
        </a>
        <!--
          Предложение разрезано ровно по <code>: подставлять разметку параметром
          значило бы гонять v-html. Пробелы по краям ключей несущие — Vue схлопывает
          пробелы вокруг {{ }}, поэтому они живут внутри самих строк словаря.
        -->
        {{ t('auth.hintBefore') }}<code>Cookie</code>{{ t('auth.hintAfter') }}
        {{ host.kind === 'web' ? t('auth.storageWeb') : t('auth.storageVscode') }}
      </p>
      <div class="row">
        <input
          v-model="cookie"
          class="source-input"
          type="text"
          spellcheck="false"
          :placeholder="t('auth.cookiePlaceholder')"
          @keydown.enter="submitCookie"
        />
        <button class="load-btn" :disabled="loading || !cookie.trim()" @click="submitCookie">
          {{ t('auth.submit') }}
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.spec-bar {
  /* контекст позиционирования для полосы прогресса на нижней границе */
  position: relative;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
  box-shadow: var(--island-shadow);
}
/*
 * Дорожка полосы прогресса. Лежит поверх нижнего бордера панели (bottom: -1px),
 * поэтому появление ничего не сдвигает, а сама полоса читается как подсветившаяся
 * граница. Отступы по краям скрывают её под радиусами карточки, overflow — бегунок.
 */
.progress {
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: -1px;
  height: 2px;
  overflow: hidden;
}
/*
 * След дорожки. Отдельным слоем с opacity, а не color-mix по --accent: значение
 * переменной приезжает из темы редактора и в вебе, и в панели VSCode, а прозрачность
 * поверх готового цвета работает одинаково в любом движке. Полоса не должна
 * выглядеть как вторая граница, пока по ней ничего не бежит.
 */
.progress::before {
  content: '';
  position: absolute;
  inset: 0;
  background: var(--accent);
  opacity: 0.18;
}
.progress__bar {
  /* над следом дорожки: ::before идёт в потоке позже и без этого перекрыл бы бегунок */
  position: relative;
  width: 40%;
  height: 100%;
  border-radius: 1px;
  background: var(--accent);
  animation: progress-slide 1.1s ease-in-out infinite;
}
/*
 * Бегунок уходит за оба края: старт и финиш за пределами дорожки, поэтому цикл
 * не выглядит как рывок от края до края. Проценты по ширине самого бегунка,
 * отсюда -100% слева и 250% справа (дорожка / ширина бегунка = 2.5).
 */
@keyframes progress-slide {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(250%);
  }
}
/*
 * У кого выключены анимации, бегущая полоса отвлекала бы. Показываем ровную
 * заливку: факт загрузки виден, движения нет. Дублирует поведение спиннера кнопки.
 */
@media (prefers-reduced-motion: reduce) {
  .progress__bar {
    width: 100%;
    animation: none;
    opacity: 0.5;
  }
}
.row {
  display: flex;
  gap: 8px;
}
.source-input {
  flex: 1;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: var(--text);
  font: 13px/1.4 var(--font-mono);
}
.source-input:focus {
  outline: none;
  border-color: var(--accent);
}
.load-btn {
  padding: 8px 20px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--selected);
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.load-btn:hover:not(:disabled) { border-color: var(--accent); }
.load-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
/* Перезагрузка — служебное действие: без акцентной заливки, чтобы не спорить с проектом. */
.theme-btn.reload-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 34px;
  padding: 0;
  border-color: transparent;
  background: transparent;
  color: var(--muted);
}
.theme-btn.reload-btn:hover:not(:disabled) {
  border-color: transparent;
  background: var(--hover);
  color: var(--text);
}
.load-btn__icon {
  width: 16px;
  height: 16px;
}
.load-btn__icon--spin {
  animation: load-spin 0.9s linear infinite;
}
/* у кого выключены анимации, вращение отвлекало бы: состояние остаётся в title */
@media (prefers-reduced-motion: reduce) {
  .load-btn__icon--spin {
    animation: none;
  }
}
@keyframes load-spin {
  to {
    transform: rotate(360deg);
  }
}
.theme-btn {
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  /* без явного color символьные иконки (⚙) берут чёрный по умолчанию и тонут в тёмной теме */
  color: var(--text);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.theme-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.theme-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.brand, .project, .preferences { height: 34px; background: transparent; border: none; font-weight: 600; }
.environment {
  max-width: min(20vw, 220px);
  height: var(--control-height);
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: var(--text);
  padding: 0 6px;
  text-overflow: ellipsis;
}
.preferences {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  padding: 0;
  color: var(--muted);
}
.preferences:hover { color: var(--text); }
.preferences-dialog {
  width: min(460px, 94vw);
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--panel);
  color: var(--text);
}
.preferences-dialog::backdrop { background: color-mix(in srgb, var(--bg) 75%, transparent); }
.preferences-inner { padding: 4px 20px 8px; }
.pref-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}
.pref-head h2 { margin: 0; font-size: 18px; }
.pref-head .theme-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
}
.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 14px 0;
  font-size: 13px;
}
.pref-row + .pref-row { border-top: 1px solid var(--border); }
.pref-row .theme-btn { font-size: 13px; }
.pref-row .theme-btn[aria-pressed='true'] { background: var(--selected); border-color: var(--accent); }
.pref-nav {
  display: grid;
  gap: 2px;
  padding: 10px 0 4px;
  border-top: 1px solid var(--border);
}
.pref-link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 10px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: 13px var(--font-ui);
  text-align: left;
  cursor: pointer;
}
.pref-link:hover { background: var(--hover); }
.pref-chevron {
  width: 14px;
  height: 14px;
  color: var(--muted);
  transform: rotate(-90deg);
}
.pref-link:hover .pref-chevron { color: var(--accent); }
.brand {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent);
  font-size: 22px;
  white-space: nowrap;
}
.brand .ui-icon { width: 18px; height: 18px; }
.brand:hover, .preferences:hover, .project:hover { background: var(--hover); }
.brand[aria-expanded='true'] { background: var(--selected); }
.project, .quick { display: flex; align-items: center; gap: 8px; }
.project-chevron { width: 14px; height: 14px; }
.quick { background: var(--panel); }
.project { max-width: 100%; }
.project span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.project-chevron { flex: none; }
.quick { width: min(32vw, 380px); margin-right: auto; font-size: 13px; color: var(--muted); }
.quick kbd { margin-left: auto; font: inherit; }
.menu {
  position: absolute;
  top: 100%;
  left: 8px;
  z-index: 12;
  display: grid;
  padding: 6px;
  width: min(280px, 95vw);
  max-height: 75vh;
  overflow: auto;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 8px;
}
.menu button {
  text-align: left;
  background: transparent;
  color: var(--text);
  border: none;
  border-radius: 5px;
  padding: 9px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.menu button:hover { background: var(--selected); }
@media (max-width: 780px) {
  .quick { width: auto; }
  .quick span, .quick kbd { display: none; }
  .row .combo { flex: 1; }
  .spec-bar { padding: 5px 6px; }
  .row { gap: 4px; }
  .theme-btn { padding-inline: 6px; }
  .source-input { min-width: 0; }
  .combo .combo__list { max-height: min(320px, 65vh); }
}
.combo {
  min-width: 0;
  flex: 0 1 36vw;
  display: flex;
}
/* внутри обёртки строка ввода занимает всю её ширину: flex-рост забрала себе .combo */
.combo > .source-input {
  width: 100%;
  min-width: 0;
}
.combo__list {
  position: absolute;
  top: 100%;
  left: 8px;
  width: min(560px, 96vw);
  z-index: 10;
  margin: 4px 0 0;
  padding: 4px;
  /* история может быть длинной — за пределы экрана список не растим */
  max-height: 320px;
  overflow-y: auto;
  list-style: none;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.3);
}
.combo__item {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: 4px;
}
/* подсветку даёт только клавиатурно-активная запись: hover переносит активность на себя,
   иначе под курсором и под ↓ подсвечивались бы разные строки */
.combo__item--active {
  background: var(--hover);
}
.combo__pick {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: none;
  background: none;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.combo__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.combo__path {
  font: 11px/1.4 var(--font-mono);
  color: var(--muted);
}
/* без названия путь — единственная строка записи, читаться он должен как основной текст */
.combo__path--only {
  font-size: 12px;
  color: var(--text);
}
/* пути и URL бывают длиннее списка — обрезаем хвост */
.combo__name,
.combo__path {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.combo__hit {
  color: var(--accent);
  font-weight: 600;
}
.combo__rename-input {
  flex: 1;
  min-width: 0;
  margin: 2px 0 2px 6px;
  padding: 5px 8px;
  border: 1px solid var(--accent);
  border-radius: 4px;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
}
.combo__rename-input:focus {
  outline: none;
}
.combo__icon {
  flex: none;
  padding: 4px 8px;
  border: none;
  background: none;
  /* без явного color символьные иконки берут чёрный по умолчанию и тонут в тёмной теме */
  color: var(--muted);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}
.combo__icon:hover {
  color: var(--accent);
}
.combo__icon--danger:hover {
  color: var(--danger);
}
.status {
  margin: 8px 0 0;
  font-size: 12px;
}
.status--error {
  color: var(--danger);
}
.auth {
  margin-top: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
}
.auth__hint {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}
.auth__hint code {
  font: 11px/1.4 var(--font-mono);
  color: var(--text);
}
.auth__link {
  /* без явного color ссылка берёт браузерный синий и теряется в тёмной теме */
  color: var(--accent);
  font-weight: 600;
  text-decoration: none;
}
.auth__link:hover {
  text-decoration: underline;
}
</style>
