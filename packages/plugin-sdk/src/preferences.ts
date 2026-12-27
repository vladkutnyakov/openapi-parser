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

export type SettingsListener = (values: Record<string, SettingValue>, key: string) => void;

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

