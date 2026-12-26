import { reactive, shallowRef } from 'vue';
import type { PluginContext } from '@openapi-parser/core';
import { useTheme } from './useTheme';

// ------------------------------------------------------------------ настройки плагинов

export type SettingValue = string | number | boolean;
export type SettingFieldType = 'text' | 'textarea' | 'number' | 'boolean' | 'select';

export interface SettingOption {
  value: string;
  label: string;
}

/** Декларативное описание поля: UI сам рисует нужный контрол, плагин только читает значение. */
export interface SettingField {
  key: string;
  label: string;
  type?: SettingFieldType;
  description?: string;
  default?: SettingValue;
  options?: readonly (string | SettingOption)[];
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
}

export interface SettingsSectionDefinition {
  /** Стабильный id секции внутри плагина; по нему же читаются сохранённые значения. */
  id?: string;
  title: string;
  description?: string;
  fields: readonly SettingField[];
}

export interface PluginSettingsSection {
  /** Глобально уникальный id: `<pluginId>:<sectionId>`. */
  id: string;
  pluginId: string;
  title: string;
  description?: string;
  fields: readonly SettingField[];
  values: Record<string, SettingValue>;
}

type SettingsListener = (values: Record<string, SettingValue>, key: string) => void;

/**
 * Результат register: функция отзыва (как у ctx.effect) плюс доступ к значениям.
 * `values` — реактивный объект, поэтому Vue-код плагина и UI обновляются сами.
 */
export interface SettingsRegistration {
  (): void;
  readonly id: string;
  readonly values: Readonly<Record<string, SettingValue>>;
  get(key: string): SettingValue | undefined;
  set(key: string, value: SettingValue): void;
  reset(): void;
  subscribe(listener: SettingsListener): () => void;
}

export interface SettingsService {
  register(section: SettingsSectionDefinition): SettingsRegistration;
  dispose(): void;
}

interface SectionRecord {
  key: string;
  storageKey: string;
  ctx: PluginContext;
  section: PluginSettingsSection;
  listeners: Set<SettingsListener>;
  owner: object;
}

const sectionRecords = new Map<string, SectionRecord>();
const settingsSections = shallowRef<PluginSettingsSection[]>([]);

/** Реактивный список всех зарегистрированных секций настроек — для PluginManager. */
export const pluginSettingsSections = settingsSections;

function syncSettingsSections(): void {
  settingsSections.value = [...sectionRecords.values()].map((record) => record.section);
}

const FIELD_TYPES: readonly SettingFieldType[] = ['text', 'textarea', 'number', 'boolean', 'select'];

function normalizeOptions(field: SettingField): SettingOption[] {
  if (!field.options) return [];
  return field.options.map((option) =>
    typeof option === 'string' ? { value: option, label: option } : { value: option.value, label: option.label },
  );
}

function normalizeField(field: SettingField): SettingField {
  if (!field || typeof field !== 'object') throw new TypeError('Setting field must be an object');
  const key = typeof field.key === 'string' ? field.key.trim() : '';
  if (!key) throw new TypeError('Setting field key must be a non-empty string');

  let type = field.type;
  if (type === undefined) {
    if (typeof field.default === 'boolean') type = 'boolean';
    else if (typeof field.default === 'number') type = 'number';
    else type = 'text';
  }
  if (!FIELD_TYPES.includes(type)) {
    throw new TypeError(`Unknown setting field type: ${String(type)}`);
  }

  return {
    ...field,
    key,
    label: field.label || key,
    type,
    options: field.options ? normalizeOptions(field) : undefined,
  };
}

/** Приводит значение к типу поля; undefined означает «невалидно». */
function coerceValue(field: SettingField, raw: unknown): SettingValue | undefined {
  const type = field.type ?? 'text';
  if (type === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    if (raw === 1 || raw === '1' || raw === 'true' || raw === 'on') return true;
    if (raw === 0 || raw === '0' || raw === 'false' || raw === 'off') return false;
    return undefined;
  }
  if (type === 'number') {
    const num = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    if (!Number.isFinite(num)) return undefined;
    const min = field.min !== undefined && num < field.min ? field.min : num;
    return field.max !== undefined && min > field.max ? field.max : min;
  }
  if (type === 'select') {
    const value = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
    const options = normalizeOptions(field);
    return options.some((option) => option.value === value) ? value : undefined;
  }
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  return undefined;
}

function defaultValue(field: SettingField): SettingValue {
  if (field.default !== undefined) {
    const coerced = coerceValue(field, field.default);
    if (coerced !== undefined) return coerced;
  }
  const type = field.type ?? 'text';
  if (type === 'boolean') return false;
  if (type === 'number') return field.min !== undefined ? field.min : 0;
  if (type === 'select') return normalizeOptions(field)[0]?.value ?? '';
  return '';
}

function readStored(ctx: PluginContext, storageKey: string): Record<string, unknown> {
  try {
    const raw = ctx.storage.get(storageKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeStored(record: SectionRecord): void {
  try {
    record.ctx.storage.set(record.storageKey, JSON.stringify(record.section.values));
  } catch {
    // недоступное хранилище не должно ронять плагин: значения остаются в памяти
  }
}

function findField(section: PluginSettingsSection, key: string): SettingField | undefined {
  return section.fields.find((field) => field.key === key);
}

function notify(record: SectionRecord, key: string): void {
  const values = { ...record.section.values };
  for (const listener of [...record.listeners]) {
    try {
      listener(values, key);
    } catch {
      // ошибка подписчика настройки не должна мешать остальным
    }
  }
}

function setSectionValue(record: SectionRecord, key: string, raw: SettingValue): void {
  const field = findField(record.section, key);
  if (!field) throw new Error(`Unknown setting "${key}" in section "${record.section.id}"`);
  const value = coerceValue(field, raw);
  if (value === undefined) return;
  if (record.section.values[key] === value) return;
  record.section.values = { ...record.section.values, [key]: value };
  writeStored(record);
  notify(record, key);
}

function resetSectionValues(record: SectionRecord): void {
  const values: Record<string, SettingValue> = {};
  for (const field of record.section.fields) values[field.key] = defaultValue(field);
  record.section.values = values;
  writeStored(record);
  notify(record, '*');
}

function removeSectionRecord(record: SectionRecord): void {
  if (sectionRecords.get(record.key) !== record) return;
  sectionRecords.delete(record.key);
  record.listeners.clear();
  syncSettingsSections();
}

/**
 * Сервис настроек для одного плагина. Регистрация секции привязана к ctx через
 * ctx.effect и снимается при выгрузке плагина; сохранённые значения при этом
 * остаются в ctx.storage и подхватываются при следующем запуске.
 */
export function settingsService(ctx: PluginContext): SettingsService {
  const owner = {};
  let disposed = false;

  ctx.effect(() => () => dispose());

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const record of [...sectionRecords.values()]) {
      if (record.owner === owner) removeSectionRecord(record);
    }
  }

  const service: SettingsService = {
    register(definition: SettingsSectionDefinition): SettingsRegistration {
      if (disposed) throw new Error('Settings service is disposed');
      if (!definition || typeof definition !== 'object') {
        throw new TypeError('Settings section must be an object');
      }
      if (!definition.title) throw new TypeError('Settings section title is required');
      if (!Array.isArray(definition.fields)) {
        throw new TypeError('Settings section fields must be an array');
      }

      const sectionId = typeof definition.id === 'string' && definition.id.trim() ? definition.id.trim() : 'default';
      const key = `${ctx.pluginId}:${sectionId}`;
      const fields = definition.fields.map(normalizeField);
      const seen = new Set<string>();
      for (const field of fields) {
        if (seen.has(field.key)) throw new Error(`Duplicate setting field "${field.key}"`);
        seen.add(field.key);
      }

      const storageKey = `settings:${key}`;
      const stored = readStored(ctx, storageKey);
      const values: Record<string, SettingValue> = {};
      for (const field of fields) {
        const raw = stored[field.key];
        values[field.key] = raw === undefined ? defaultValue(field) : (coerceValue(field, raw) ?? defaultValue(field));
      }

      if (sectionRecords.has(key)) throw new Error(`Duplicate settings section: ${sectionId}`);

      const section = reactive<PluginSettingsSection>({
        id: key,
        pluginId: ctx.pluginId,
        title: definition.title,
        description: definition.description,
        fields,
        values,
      });
      const record: SectionRecord = {
        key,
        storageKey,
        ctx,
        section: section as PluginSettingsSection,
        listeners: new Set(),
        owner,
      };
      sectionRecords.set(key, record);
      syncSettingsSections();


      let live = true;
      const disposeRegistration = ctx.effect(() => () => {
        live = false;
        removeSectionRecord(record);
      });

      const registration = (() => {
        disposeRegistration();
      }) as SettingsRegistration;
      Object.defineProperties(registration, {
        id: { value: key, enumerable: true },
        values: { get: () => record.section.values, enumerable: true },
        get: {
          value: (fieldKey: string) => record.section.values[fieldKey],
        },
        set: {
          value: (fieldKey: string, value: SettingValue) => {
            if (!live) return;
            setSectionValue(record, fieldKey, value);
          },
        },
        reset: {
          value: () => {
            if (!live) return;
            resetSectionValues(record);
          },
        },
        subscribe: {
          value: (listener: SettingsListener) => {
            if (!live) return () => {};
            record.listeners.add(listener);
            return () => record.listeners.delete(listener);
          },
        },
      });
      return registration;
    },
    dispose,
  };

  return service;
}

/** Для UI: изменить значение поля по глобальному id секции. */
export function setPluginSetting(sectionId: string, key: string, value: SettingValue): void {
  const record = sectionRecords.get(sectionId);
  if (!record) return;
  setSectionValue(record, key, value);
}

/** Для UI: сбросить секцию настроек к значениям по умолчанию. */
export function resetPluginSettings(sectionId: string): void {
  const record = sectionRecords.get(sectionId);
  if (!record) return;
  resetSectionValues(record);
}

// ------------------------------------------------------------------ тема и палитра

export type ThemeName = 'dark' | 'light';

/** Разрешённые цветовые токены палитры. Размерные и служебные переменные сюда не входят. */
export const SAFE_THEME_TOKENS = [
  '--bg',
  '--panel',
  '--border',
  '--text',
  '--muted',
  '--accent',
  '--danger',
  '--success',
  '--warning',
  '--diff-add-bg',
  '--diff-del-bg',
  '--hover',
  '--selected',
  '--find-match-bg',
  '--find-match-active-bg',
  '--hl-keyword',
  '--hl-string',
  '--hl-number',
  '--hl-comment',
  '--hl-title',
  '--hl-attr',
  '--hl-builtin',
] as const;

export type SafeThemeToken = (typeof SAFE_THEME_TOKENS)[number];

const SAFE_THEME_TOKEN_SET = new Set<string>(SAFE_THEME_TOKENS);
const COLOR_VALUE_RE =
  /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\([^()]+\)|[a-z]+)$/i;

export interface ThemeOverrideEntry {
  readonly id: number;
  readonly pluginId: string;
  readonly tokens: Readonly<Record<string, string>>;
}

interface OverrideRecord {
  entry: ThemeOverrideEntry;
}

const overrideRecords: OverrideRecord[] = [];
const themeOverrideEntries = shallowRef<ThemeOverrideEntry[]>([]);
let nextOverrideId = 1;

/** Реактивный список активных переопределений палитры — для PluginManager. */
export const pluginThemeOverrides = themeOverrideEntries;

const originalInlineValues = new Map<string, { value: string; priority: string }>();

function syncThemeOverrides(): void {
  themeOverrideEntries.value = overrideRecords.map((record) => record.entry);
  applyThemeOverrides();
}

function applyThemeOverrides(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (!root) return;

  const effective = new Map<string, string>();
  for (const record of overrideRecords) {
    for (const [token, value] of Object.entries(record.entry.tokens)) effective.set(token, value);
  }

  for (const token of SAFE_THEME_TOKENS) {
    const value = effective.get(token);
    if (value !== undefined) {
      if (!originalInlineValues.has(token)) {
        originalInlineValues.set(token, {
          value: root.style.getPropertyValue(token),
          priority: root.style.getPropertyPriority(token),
        });
      }
      root.style.setProperty(token, value);
    } else if (originalInlineValues.has(token)) {
      const original = originalInlineValues.get(token)!;
      originalInlineValues.delete(token);
      if (original.value) root.style.setProperty(token, original.value, original.priority);
      else root.style.removeProperty(token);
    }
  }
}

function normalizeToken(token: string): SafeThemeToken {
  const name = token.trim();
  if (!SAFE_THEME_TOKEN_SET.has(name)) {
    throw new Error(`Theme token "${name}" is not in the safe palette subset`);
  }
  return name as SafeThemeToken;
}

function normalizeColor(value: unknown, token: string): string {
  if (typeof value !== 'string') throw new TypeError(`Theme token "${token}" expects a CSS color string`);
  const color = value.trim();
  if (!color || /[;{}]|url\(|expression\(|@import/i.test(color) || !COLOR_VALUE_RE.test(color)) {
    throw new Error(`Unsafe color value for theme token "${token}"`);
  }
  if (
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    !CSS.supports('color', color)
  ) {
    throw new Error(`Invalid color value for theme token "${token}"`);
  }
  return color;
}

function addOverride(pluginId: string, tokens: Record<string, string>): ThemeOverrideEntry {
  const normalized: Record<string, string> = {};
  for (const [token, value] of Object.entries(tokens)) {
    const safeToken = normalizeToken(token);
    normalized[safeToken] = normalizeColor(value, safeToken);
  }
  const entry: ThemeOverrideEntry = {
    id: nextOverrideId++,
    pluginId,
    tokens: Object.freeze(normalized),
  };
  overrideRecords.push({ entry });
  syncThemeOverrides();
  return entry;
}

function removeOverrideRecord(id: number): boolean {
  const index = overrideRecords.findIndex((record) => record.entry.id === id);
  if (index < 0) return false;
  overrideRecords.splice(index, 1);
  syncThemeOverrides();
  return true;
}

/** Для UI: снять одно переопределение палитры. */
export function removePluginThemeOverride(id: number): void {
  removeOverrideRecord(id);
}

export interface ThemeService {
  /** Текущая тема: 'dark' или 'light'. Свойство-геттер, реактивно в шаблонах Vue. */
  readonly current: ThemeName;
  set(theme: ThemeName): void;
  toggle(): void;
  /**
   * Наложить переопределения цветовых токенов. Возвращает функцию отзыва:
   * она снимает только эти переопределения и возвращает исходные inline-значения.
   * Также автоматически отзывается через ctx.effect при выгрузке плагина.
   */
  override(tokens: Record<string, string>): () => void;
  /** Снять все переопределения, сделанные этим сервисом. */
  clearOverrides(): void;
  /** Снять все переопределения; вызывается также через ctx.effect. */
  dispose(): void;
}

/**
 * Сервис темы: текущее значение из useTheme (в VSCode им управляет редактор) и
 * обратимые переопределения безопасного подмножества цветовых токенов.
 */
export function themeService(ctx: PluginContext): ThemeService {
  const { theme, toggle } = useTheme();
  const ownedIds = new Set<number>();
  let disposed = false;

  function cleanupOverrides(): void {
    for (const id of ownedIds) removeOverrideRecord(id);
    ownedIds.clear();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cleanupOverrides();
  }

  ctx.effect(() => () => dispose());

  function override(tokens: Record<string, string>): () => void {
    if (disposed) throw new Error('Theme service is disposed');
    if (!tokens || typeof tokens !== 'object') throw new TypeError('Theme overrides must be an object');

    return ctx.effect(() => {
      const { id } = addOverride(ctx.pluginId, tokens);
      ownedIds.add(id);
      return () => {
        ownedIds.delete(id);
        removeOverrideRecord(id);
      };
    });
  }

  const service: ThemeService = {
    get current() {
      return theme.value;
    },
    set(value: ThemeName) {
      if (value !== 'dark' && value !== 'light') {
        throw new TypeError('Theme must be "dark" or "light"');
      }
      theme.value = value;
    },
    toggle,
    override,
    clearOverrides: cleanupOverrides,
    dispose,
  };

  return service;
}
