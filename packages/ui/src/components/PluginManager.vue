<script setup lang="ts">
import { computed, ref } from 'vue';
import type { PluginCompileError } from '@qapi/plugin-runtime';
import { PLUGIN_EXAMPLE, type SettingField, type SettingOption } from '@qapi/plugin-sdk';
import { getHost } from '@qapi/platform';
import { usePlugins, type StoredPlugin } from '@qapi/platform';
import {
  pluginSettingsSections,
  pluginThemeOverrides,
  removePluginThemeOverride,
  resetPluginSettings,
  setPluginSetting,
} from '@qapi/platform';
import { t } from '@qapi/plugin-sdk/i18n';
import type { MessageKey } from '@qapi/plugin-sdk/i18n';

const emit = defineEmits<{ close: [] }>();

const {
  plugins,
  runtimeStatuses,
  compileErrors,
  commands,
  runtimeErrors,
  createPlugin,
  updatePlugin,
  setEnabled,
  deletePlugin,
  runCommand,
} = usePlugins();

// ключ compile-ошибки собирается из кода в рантайме, поэтому вариативный t() здесь
// не подходит — зовём через сигнатуру с необязательными параметрами
const translate = t as (key: MessageKey, params?: Record<string, string | number>) => string;

const selectedId = ref<string | null>(null);
const adding = ref(false);
const draftName = ref('');
const draftCode = ref('');
const confirmDelete = ref(false);
const commandError = ref('');
const runningCommand = ref<string | null>(null);

if (plugins.value.length) select(plugins.value[0].id);

const selected = computed(() => plugins.value.find((plugin) => plugin.id === selectedId.value) ?? null);

const selectedCompileError = computed<PluginCompileError | null>(() =>
  selectedId.value ? (compileErrors.value[selectedId.value] ?? null) : null,
);

const statusMessage = computed(() => {
  if (adding.value) return '';
  if (selectedCompileError.value) {
    return translate(selectedCompileError.value.code, selectedCompileError.value.params);
  }
  const status = selectedId.value ? runtimeStatuses.value[selectedId.value] : undefined;
  if (!status) return '';
  if (status.state === 'failed' && status.error) {
    return translate('plugins.applyFailed', { message: status.error });
  }
  if (status.state === 'waiting' && status.missing.length) {
    return translate('plugins.depsMissing', { names: status.missing.join(', ') });
  }
  return '';
});

type StatusTone = 'ok' | 'muted' | 'warn' | 'error';

function describeStatus(plugin: StoredPlugin): { tone: StatusTone; label: string } {
  if (!plugin.enabled) return { tone: 'muted', label: t('plugins.status.disabled') };
  if (compileErrors.value[plugin.id]) {
    return { tone: 'error', label: t('plugins.status.failed') };
  }
  const status = runtimeStatuses.value[plugin.id];
  if (!status) return { tone: 'muted', label: t('plugins.status.idle') };
  switch (status.state) {
    case 'active':
      return { tone: 'ok', label: t('plugins.status.active') };
    case 'starting':
      return { tone: 'warn', label: t('plugins.status.starting') };
    case 'waiting':
      return {
        tone: 'warn',
        label: t('plugins.depsMissing', { names: status.missing.join(', ') }),
      };
    case 'failed':
      return { tone: 'error', label: t('plugins.status.failed') };
    default:
      return { tone: 'muted', label: t('plugins.status.idle') };
  }
}

const rows = computed(() =>
  plugins.value.map((plugin) => ({ plugin, status: describeStatus(plugin) })),
);

const pluginSections = computed(() =>
  selectedId.value
    ? pluginSettingsSections.value.filter((section) => section.pluginId === selectedId.value)
    : [],
);

function pluginLabel(id: string): string {
  return plugins.value.find((plugin) => plugin.id === id)?.name || t('plugins.untitled');
}

function fieldOptions(field: SettingField): SettingOption[] {
  return (field.options ?? []).map((option) =>
    typeof option === 'string' ? { value: option, label: option } : option,
  );
}

function onFieldInput(sectionId: string, field: SettingField, event: Event): void {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (field.type === 'boolean') {
    setPluginSetting(sectionId, field.key, (target as HTMLInputElement).checked);
    return;
  }
  if (field.type === 'number') {
    const raw = target.value.trim();
    if (raw !== '' && Number.isFinite(Number(raw))) {
      setPluginSetting(sectionId, field.key, Number(raw));
    }
    return;
  }
  setPluginSetting(sectionId, field.key, target.value);
}

function resetAllThemeOverrides(): void {
  for (const entry of [...pluginThemeOverrides.value]) removePluginThemeOverride(entry.id);
}

function select(id: string): void {
  selectedId.value = id;
  adding.value = false;
  confirmDelete.value = false;
  commandError.value = '';
  const plugin = plugins.value.find((item) => item.id === id);
  draftName.value = plugin?.name ?? '';
  draftCode.value = plugin?.code ?? '';
}

function startNew(): void {
  selectedId.value = null;
  adding.value = true;
  confirmDelete.value = false;
  commandError.value = '';
  draftName.value = t('plugins.new');
  draftCode.value = PLUGIN_EXAMPLE;
}

// Чтение файла не исполняет его: пользователь видит код до явного применения.
async function importPlugin() {
  const file = await getHost().pickTextFile();
  if (!file) return;
  startNew();
  draftName.value = file.name.replace(/\.(?:m?js|txt)$/i, '');
  draftCode.value = file.text;
}

function save(): void {
  const name = draftName.value.trim() || t('plugins.untitled');
  if (adding.value) {
    const created = createPlugin(name, draftCode.value, true);
    select(created.id);
    return;
  }
  if (!selectedId.value) return;
  updatePlugin(selectedId.value, { name, code: draftCode.value });
  draftName.value = name;
}

function toggle(plugin: StoredPlugin): void {
  setEnabled(plugin.id, !plugin.enabled);
}

function askDelete(): void {
  if (!selectedId.value) return;
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    return;
  }
  const id = selectedId.value;
  deletePlugin(id);
  const next = plugins.value.find((plugin) => plugin.id !== id) ?? null;
  if (next) select(next.id);
  else {
    selectedId.value = null;
    adding.value = false;
    draftName.value = '';
    draftCode.value = '';
  }
  confirmDelete.value = false;
}

async function run(commandId: string): Promise<void> {
  commandError.value = '';
  runningCommand.value = commandId;
  try {
    await runCommand(commandId);
  } catch (e) {
    commandError.value = translate('plugins.commandFailed', {
      message: e instanceof Error ? e.message : String(e),
    });
  } finally {
    runningCommand.value = null;
  }
}

function onTab(event: KeyboardEvent): void {
  const el = event.target as HTMLTextAreaElement;
  const { selectionStart: start, selectionEnd: end, value } = el;
  draftCode.value = `${value.slice(0, start)}  ${value.slice(end)}`;
  requestAnimationFrame(() => {
    el.selectionStart = el.selectionEnd = start + 2;
  });
}
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <div class="manager" role="dialog" aria-modal="true" :aria-label="t('plugins.title')">
      <header class="head">
        <span class="title">{{ t('plugins.title') }}</span>
        <button class="close-btn" :title="t('plugins.close')" :aria-label="t('plugins.close')" @click="emit('close')">
          ✕
        </button>
      </header>

      <div class="body">
        <aside class="sidebar">
          <button class="new-btn" type="button" @click="startNew">＋ {{ t('plugins.new') }}</button>
          <button class="new-btn" type="button" @click="importPlugin">{{ t('plugins.import') }}</button>

          <p v-if="!rows.length && !adding" class="note">{{ t('plugins.empty') }}</p>
          <ul v-if="rows.length" class="list">
            <li v-for="row in rows" :key="row.plugin.id">
              <div class="item" :class="{ 'item--active': row.plugin.id === selectedId }">
                <button class="item-main" type="button" @click="select(row.plugin.id)">
                  <span class="item-name">{{ row.plugin.name || t('plugins.untitled') }}</span>
                  <span class="item-status" :class="`item-status--${row.status.tone}`">
                    {{ row.status.label }}
                  </span>
                </button>
                <input
                  class="toggle"
                  type="checkbox"
                  :checked="row.plugin.enabled"
                  :title="row.plugin.enabled ? t('plugins.disable') : t('plugins.enable')"
                  :aria-label="row.plugin.enabled ? t('plugins.disable') : t('plugins.enable')"
                  @change="toggle(row.plugin)"
                />
              </div>
            </li>
          </ul>

          <slot name="builtin" />

          <div class="commands">
            <p class="commands-title">{{ t('plugins.commands') }}</p>
            <p v-if="!commands.length" class="note">{{ t('plugins.noCommands') }}</p>
            <button
              v-for="command in commands"
              :key="command.id"
              class="command-btn"
              type="button"
              :disabled="runningCommand === command.id"
              :title="command.description"
              @click="run(command.id)"
            >
              {{ command.title }}
            </button>
            <p v-if="commandError" class="error">{{ commandError }}</p>
          </div>

          <div v-if="pluginThemeOverrides.length" class="runtime-errors theme-overrides">
            <p class="commands-title">{{ t('plugins.themeOverrides') }}</p>
            <ul class="override-list">
              <li v-for="entry in pluginThemeOverrides" :key="entry.id" class="override-item">
                <div class="override-head">
                  <span class="override-owner">{{ pluginLabel(entry.pluginId) }}</span>
                  <button
                    class="link-btn"
                    type="button"
                    :title="t('plugins.themeOverrides.reset')"
                    :aria-label="t('plugins.themeOverrides.reset')"
                    @click="removePluginThemeOverride(entry.id)"
                  >
                    ✕
                  </button>
                </div>
                <div v-for="(value, token) in entry.tokens" :key="token" class="override-token">
                  <span class="override-swatch" :style="{ background: `var(${token})` }"></span>
                  <code>{{ token }}</code>
                  <span class="override-value" :title="value">{{ value }}</span>
                </div>
              </li>
            </ul>
            <button
              v-if="pluginThemeOverrides.length > 1"
              class="reset-overrides"
              type="button"
              @click="resetAllThemeOverrides"
            >
              {{ t('plugins.themeOverrides.resetAll') }}
            </button>
          </div>

          <div v-if="runtimeErrors.length" class="runtime-errors">
            <p class="commands-title">{{ t('plugins.runtimeErrors') }}</p>
            <ul class="error-list">
              <li v-for="(error, index) in runtimeErrors" :key="index">{{ error }}</li>
            </ul>
          </div>
        </aside>

        <section class="pane">
          <template v-if="adding || selected">
            <input
              v-model="draftName"
              class="name-input"
              type="text"
              spellcheck="false"
              :placeholder="t('plugins.namePlaceholder')"
              :aria-label="t('plugins.namePlaceholder')"
            />
            <div class="pane-head">
              <span>{{ t('plugins.code') }}</span>
            </div>
            <textarea
              v-model="draftCode"
              class="code-input"
              spellcheck="false"
              :aria-label="t('plugins.code')"
              @keydown.tab.prevent="onTab"
            />
            <p class="note">{{ t('plugins.help') }}</p>
            <p v-if="statusMessage" class="error">{{ statusMessage }}</p>
            <div class="actions">
              <button class="btn btn--primary" type="button" @click="save">
                {{ adding ? t('plugins.create') : t('plugins.save') }}
              </button>
              <button
                v-if="!adding && selected"
                class="btn btn--danger"
                type="button"
                @click="askDelete"
              >
                {{ confirmDelete ? t('plugins.confirmDelete') : t('plugins.delete') }}
              </button>
            </div>
            <section v-if="!adding && pluginSections.length" class="settings">
              <div v-for="section in pluginSections" :key="section.id" class="settings-section">
                <div class="settings-head">
                  <span class="settings-title">{{ section.title }}</span>
                  <button
                    class="link-btn"
                    type="button"
                    :title="t('plugins.settings.resetTitle')"
                    @click="resetPluginSettings(section.id)"
                  >
                    {{ t('plugins.settings.reset') }}
                  </button>
                </div>
                <p v-if="section.description" class="note">{{ section.description }}</p>
                <div
                  v-for="field in section.fields"
                  :key="field.key"
                  class="field"
                  :class="{ 'field--check': field.type === 'boolean' }"
                >
                  <label class="field-label" :for="`${section.id}-${field.key}`">
                    {{ field.label }}
                  </label>
                  <textarea
                    v-if="field.type === 'textarea'"
                    :id="`${section.id}-${field.key}`"
                    class="field-control field-control--area"
                    :value="String(section.values[field.key] ?? '')"
                    :placeholder="field.placeholder"
                    spellcheck="false"
                    @input="onFieldInput(section.id, field, $event)"
                  />
                  <select
                    v-else-if="field.type === 'select'"
                    :id="`${section.id}-${field.key}`"
                    class="field-control"
                    :value="String(section.values[field.key] ?? '')"
                    @change="onFieldInput(section.id, field, $event)"
                  >
                    <option
                      v-for="option in fieldOptions(field)"
                      :key="option.value"
                      :value="option.value"
                    >
                      {{ option.label }}
                    </option>
                  </select>
                  <input
                    v-else-if="field.type === 'boolean'"
                    :id="`${section.id}-${field.key}`"
                    type="checkbox"
                    class="field-check"
                    :checked="section.values[field.key] === true"
                    @change="onFieldInput(section.id, field, $event)"
                  />
                  <input
                    v-else
                    :id="`${section.id}-${field.key}`"
                    class="field-control"
                    :type="field.type === 'number' ? 'number' : 'text'"
                    :value="section.values[field.key] ?? ''"
                    :min="field.min"
                    :max="field.max"
                    :step="field.step"
                    :placeholder="field.placeholder"
                    spellcheck="false"
                    @input="onFieldInput(section.id, field, $event)"
                  />
                  <span v-if="field.description" class="field-desc">{{ field.description }}</span>
                </div>
              </div>
            </section>
          </template>
          <p v-else class="placeholder">{{ t('plugins.selectHint') }}</p>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 11;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.5);
}
.manager {
  display: flex;
  flex-direction: column;
  width: min(1040px, 100%);
  height: min(780px, 100%);
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  overflow: hidden;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.title {
  font-size: 14px;
  font-weight: 600;
}
.close-btn {
  padding: 2px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-size: 15px;
  cursor: pointer;
}
.close-btn:hover {
  color: var(--text);
  background: var(--hover);
}
.body {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
}
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  padding: 12px;
  border-right: 1px solid var(--border);
  overflow-y: auto;
}
.new-btn {
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.new-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.item {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  padding: 4px 6px 4px 0;
  border: 1px solid transparent;
  border-radius: 6px;
}
.item:hover {
  background: var(--hover);
}
.item--active {
  border-color: var(--accent);
  background: var(--selected);
}
.item-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 4px 6px;
  border: none;
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.item-name {
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item-status {
  font-size: 11px;
}
.item-status--ok {
  color: var(--success);
}
.item-status--muted {
  color: var(--muted);
}
.item-status--warn {
  color: var(--warning);
}
.item-status--error {
  color: var(--danger);
}
.toggle {
  flex: none;
  accent-color: var(--accent);
  cursor: pointer;
}
.commands,
.runtime-errors {
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.link-btn {
  flex: none;
  padding: 2px 5px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}
.link-btn:hover {
  background: var(--hover);
  color: var(--accent);
}
.override-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.override-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.override-owner {
  overflow: hidden;
  color: var(--text);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.override-token {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--muted);
  font-size: 10px;
}
.override-token code {
  flex: none;
  color: var(--text);
  font-size: 10px;
}
.override-swatch {
  flex: none;
  width: 10px;
  height: 10px;
  border: 1px solid var(--border);
  border-radius: 2px;
}
.override-value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.reset-overrides {
  margin-top: 6px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-size: 11px;
  cursor: pointer;
}
.reset-overrides:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.commands-title {
  margin: 0 0 6px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.command-btn {
  display: block;
  width: 100%;
  margin-bottom: 4px;
  padding: 5px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.command-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.command-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.error-list {
  margin: 0;
  padding-left: 16px;
  max-height: 120px;
  overflow-y: auto;
  color: var(--danger);
  font: 11px/1.5 ui-monospace, Consolas, monospace;
}
.pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 12px 14px 14px;
}
.name-input {
  flex: none;
  margin-bottom: 10px;
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
}
.name-input:focus,
.code-input:focus {
  outline: none;
  border-color: var(--accent);
}
.pane-head {
  flex: none;
  margin-bottom: 6px;
  color: var(--muted);
  font-size: 12px;
}
.code-input {
  flex: 1;
  min-height: 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: 13px/1.6 ui-monospace, Consolas, monospace;
  tab-size: 2;
  caret-color: var(--text);
  resize: none;
  white-space: pre;
  overflow: auto;
}
.note {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 12px;
}
.error {
  margin: 6px 0 0;
  color: var(--danger);
  font-size: 12px;
  font-family: ui-monospace, Consolas, monospace;
}
.actions {
  display: flex;
  flex: none;
  gap: 8px;
  margin-top: 10px;
}
.settings {
  flex: none;
  max-height: 42%;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
  overflow-y: auto;
}
.settings-section + .settings-section {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.settings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.settings-title {
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 8px;
}
.field--check {
  flex-flow: row wrap;
  align-items: center;
  gap: 6px;
}
.field--check .field-desc {
  flex-basis: 100%;
}
.field-label {
  color: var(--muted);
  font-size: 11px;
}
.field-desc {
  color: var(--muted);
  font-size: 11px;
  opacity: 0.85;
}
.field-check {
  margin: 0;
  accent-color: var(--accent);
  cursor: pointer;
}
.field-control {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
}
.field-control:focus {
  outline: none;
  border-color: var(--accent);
}
.field-control--area {
  min-height: 54px;
  font: 12px/1.5 ui-monospace, Consolas, monospace;
  resize: vertical;
}
.btn {
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
}
.btn:hover {
  border-color: var(--accent);
}
.btn--primary {
  border-color: var(--accent);
  color: var(--accent);
}
.btn--danger:hover {
  border-color: var(--danger);
  color: var(--danger);
}
.placeholder {
  margin: auto;
  color: var(--muted);
  font-size: 13px;
}
</style>
