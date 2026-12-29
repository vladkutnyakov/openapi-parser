<script setup lang="ts">
import UiIcon from './UiIcon.vue';
import { computed, onMounted, ref } from 'vue';
import { PLUGIN_EXAMPLE, SDK_VERSION, parsePluginManifest, type PluginManifest, type SettingField, type SettingOption } from '@vladkutnyakov/qapi-plugin-sdk';
import { t, type MessageKey } from '@vladkutnyakov/qapi-plugin-sdk/i18n';
import {
  builtins, compatible, getHost, inspectPackage, runtimeId, usePlugins, type StoredPlugin,
  pluginSettingsSections, pluginThemeOverrides, removePluginThemeOverride, resetPluginSettings, setPluginSetting,
} from '@qapi/platform';

const emit = defineEmits<{ close: [] }>();
const {
  plugins, runtimeStatuses, compileErrors, commands, runtimeErrors, savePlugin,
  updateError, updates, stageUpdate, dismissUpdate, setEnabled, deletePlugin, runCommand,
} = usePlugins();
const translate = t as (key: MessageKey, params?: Record<string, string | number>) => string;
const categories = ['installed', 'bundled', 'updates'] as const;
type Category = typeof categories[number];
const category = ref<Category>(plugins.value.length ? 'installed' : 'bundled');
const query = ref('');
const selectedId = ref('');
const editing = ref(false);
const adding = ref(false);
const draftName = ref('');
const draftCode = ref('');
const confirmDelete = ref(false);
const commandError = ref('');
const dialog = ref<HTMLDialogElement>();

onMounted(() => dialog.value?.showModal());
const runningCommand = ref<string | null>(null);

interface Entry {
  id: string;
  name: string;
  enabled: boolean;
  manifest?: PluginManifest | null;
  stored?: StoredPlugin;
  issue?: string;
  toggle(): void;
}

const groups = computed(() => {
  const installed: Entry[] = plugins.value.map(stored => {
    const { manifest, issue, error } = inspectPackage(stored.code, plugins.value, stored);
    return {
      id: stored.id, name: manifest?.name ?? stored.name, enabled: stored.enabled, manifest, stored,
      issue: issue ? t(`plugins.${issue}`) + (error ? ': ' + error : '') : undefined,
      toggle: () => setEnabled(stored.id, !stored.enabled),
    };
  });
  const bundled: Entry[] = builtins.value.map(item => ({
    ...item, name: item.title(),
    issue: item.manifest && !compatible(item.manifest) ? t('plugins.incompatible') : undefined,
  }));
  return { installed, bundled, updates: installed.filter(item => updates.value[item.id]) };
});
const rows = computed(() => {
  const term = query.value.trim().toLowerCase();
  return groups.value[category.value].filter(item => !term ||
    [item.id, item.name, item.manifest?.author].some(value => value?.toLowerCase().includes(term)));
});
const selected = computed(() => adding.value ? undefined : rows.value.find(row => row.id === selectedId.value) ?? rows.value[0]);
const pending = computed(() => category.value === 'updates' && selected.value ? updates.value[selected.value.id] : undefined);
const draft = computed(() => inspectPackage(draftCode.value, plugins.value, selected.value?.stored));
const manifest = computed(() => editing.value ? draft.value.manifest : pending.value ? parsePluginManifest(pending.value).manifest : selected.value?.manifest);
const pluginSections = computed(() => pluginSettingsSections.value.filter(section => section.pluginId === selected.value?.id));

function describeStatus(item: Entry) {
  if (!item.enabled) return { tone: 'muted', label: t('plugins.status.disabled') };
  const status = runtimeStatuses.value[item.id];
  if (item.issue || compileErrors.value[item.id] || status?.state === 'failed') return { tone: 'error', label: t('plugins.status.failed') };
  if (status?.state === 'active') return { tone: 'ok', label: t('plugins.status.active') };
  if (status?.state === 'starting') return { tone: 'warn', label: t('plugins.status.starting') };
  if (status?.state === 'waiting') {
    return { tone: 'warn', label: status.missingPlugins?.length
      ? t('plugins.waiting') : t('plugins.depsMissing', { names: status.missing.join(', ') }) };
  }
  return { tone: 'warn', label: t('plugins.status.idle') };
}

const diagnostics = computed(() => {
  const item = selected.value;
  if (!item) return [];
  const status = runtimeStatuses.value[item.id];
  const error = compileErrors.value[item.id];
  const messages = [];
  if (item.issue) messages.push(item.issue);
  if (error) messages.push(translate(error.code, error.params));
  if (status?.error) messages.push(t('plugins.applyFailed', { message: status.error }));
  if (status?.cycle?.length) messages.push(t('plugins.cycle') + ': ' + status.cycle.join(', '));
  if (status?.missingPlugins?.length) messages.push(t('plugins.waiting') + ': ' + status.missingPlugins.join(', '));
  if (status?.missing.length) messages.push(t('plugins.depsMissing', { names: status.missing.join(', ') }));
  return messages;
});

function dependencyStatus(id: string) {
  const item = [...groups.value.installed, ...groups.value.bundled].find(entry => entry.id === runtimeId(id));
  return item ? [item.manifest?.version, describeStatus(item).label].filter(Boolean).join(' · ') : t('plugins.notInstalled');
}

function pluginLabel(id: string): string {
  return [...groups.value.installed, ...groups.value.bundled].find(item => item.id === id)?.name || id;
}

function select(id = '') {
  updateError.value = null;
  selectedId.value = id;
  editing.value = adding.value = confirmDelete.value = false;
  commandError.value = '';
  draftCode.value = draftName.value = '';
}

function switchGroup(group: Category, id = '') {
  category.value = group;
  query.value = '';
  select(id);
}

function edit(item?: Entry) {
  const code = pending.value;
  if (item) select(item.id);
  else switchGroup('installed');
  adding.value = !item;
  draftName.value = item?.name ?? t('plugins.new');
  draftCode.value = item ? code ?? item.stored!.code : PLUGIN_EXAMPLE;
  editing.value = true;
}

function addManifest() {
  const id = selected.value?.id.slice('plugin:'.length) ?? 'example.plugin';
  const header = { id, name: draftName.value, version: '1.0.0', engines: { qapi: '^' + SDK_VERSION }, permissions: [] };
  draftCode.value = '// @qapi ' + JSON.stringify(header) + '\n' + draftCode.value;
}

async function importPlugin() {
  const file = await getHost().pickTextFile();
  if (!file) return;
  const id = stageUpdate(file.text);
  if (id) return switchGroup('updates', id);
  edit();
  draftName.value = file.name.replace(/\.(?:m?js|txt)$/i, '');
  draftCode.value = file.text;
}

function save() {
  if (draft.value.update) {
    const id = stageUpdate(draftCode.value);
    if (id) switchGroup('updates', id);
    return;
  }
  const saved = savePlugin(draftName.value.trim() || t('plugins.untitled'), draftCode.value, selected.value?.id);
  if (!saved) return;
  dismissUpdate(saved.id);
  switchGroup('installed', saved.id);
}

function askDelete(item: Entry) {
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    return;
  }
  deletePlugin(item.id);
  select();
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
  <dialog
    ref="dialog"
    class="manager"
    :aria-label="t('plugins.title')"
    @cancel.prevent="emit('close')"
    @mousedown.left.self="emit('close')"
  >
      <header class="head">
        <span class="title">{{ t('plugins.title') }} <small class="version">SDK {{ SDK_VERSION }}</small></span>
        <div class="tools">
          <button class="new-btn" type="button" @click="edit()"><UiIcon name="add" /> {{ t('plugins.new') }}</button>
          <button class="btn btn--primary" type="button" @click="importPlugin">{{ t('plugins.import') }}</button>
        </div>
        <button class="close-btn" :title="t('plugins.close')" :aria-label="t('plugins.close')" @click="emit('close')">
          <UiIcon name="close" />
        </button>
      </header>

      <div class="body">
        <aside class="sidebar">
          <nav class="categories" :aria-label="t('plugins.title')">
            <button v-for="key in categories" :key="key" type="button" :aria-pressed="category === key" @click="switchGroup(key)">
              {{ t(`plugins.${key}`) }} <span>{{ groups[key].length }}</span>
            </button>
          </nav>
          <input v-model="query" class="field-control" type="search" :placeholder="t('plugins.filter')" :aria-label="t('plugins.filter')" @input="select()" />
          <ul class="list">
            <li v-for="row in rows" :key="row.id">
              <div class="item" :class="{ 'item--active': row.id === selected?.id }">
                <button class="item-main" type="button" :aria-pressed="row.id === selected?.id" @click="select(row.id)">
                  <span class="item-name">{{ row.name }}</span>
                  <span class="item-status" :class="`item-status--${describeStatus(row).tone}`">
                    {{ describeStatus(row).label }} <span v-if="row.manifest">· {{ row.manifest.version }}</span>
                  </span>
                </button>
                <input class="toggle" type="checkbox" :checked="row.enabled"
                  :title="row.enabled ? t('plugins.disable') : t('plugins.enable')"
                  :aria-label="row.name + ': ' + (row.enabled ? t('plugins.disable') : t('plugins.enable'))" @change="row.toggle()" />
              </div>
            </li>
          </ul>
          <p v-if="category === 'updates'" class="note">{{ t('plugins.updateHint') }}</p>

          <div v-if="commands.length || commandError" class="commands">
            <p class="commands-title">{{ t('plugins.commands') }}</p>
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
                    <UiIcon name="close" />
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
          <template v-if="editing || selected">
            <div class="heading">
              <h2>{{ editing ? t('plugins.editor') : manifest?.name && pending ? manifest.name : selected?.name }}</h2>
              <span v-if="manifest" class="version">{{ pending ? selected?.manifest?.version + ' → ' : '' }}{{ manifest.version }}</span>
            </div>
            <div v-if="manifest" class="metadata">
              <p v-if="manifest.description">{{ manifest.description }}</p>
              <dl>
                <dt>ID</dt><dd>{{ manifest.id }}</dd>
                <dt>{{ t('plugins.author') }}</dt><dd>{{ manifest.author || t('plugins.none') }}</dd>
                <dt>{{ t('plugins.requiredSdk') }}</dt><dd>{{ manifest.engines.qapi }}</dd>
                <dt v-if="!editing">{{ t('plugins.entry') }}</dt><dd v-if="!editing">{{ manifest.main }}</dd>
                <dt>{{ t('plugins.permissions') }}</dt>
                <dd><span v-for="permission in manifest.permissions" :key="permission" class="chip">{{ permission }}</span>{{ manifest.permissions.length ? '' : t('plugins.none') }}</dd>
                <template v-if="Object.keys(manifest.dependencies).length">
                  <dt>{{ t('plugins.deps') }}</dt>
                  <dd><div v-for="(range, id) in manifest.dependencies" :key="id">{{ id }} {{ range }} · {{ dependencyStatus(id) }}</div></dd>
                </template>
              </dl>
            </div>
            <p v-else-if="!editing" class="note">{{ t('plugins.legacy') }} · {{ selected?.id }}</p>
            <p v-if="editing || pending || selected?.stored" class="note">{{ t('plugins.trust') }}</p>
            <template v-if="editing">
              <input v-if="!manifest" v-model="draftName" class="name-input" type="text" spellcheck="false"
                :placeholder="t('plugins.namePlaceholder')" :aria-label="t('plugins.namePlaceholder')" />
              <div class="pane-head">
                {{ t('plugins.code') }}
                <button v-if="!manifest && !draft.error && !pending" class="link-btn" type="button" @click="addManifest">{{ t('plugins.addManifest') }}</button>
              </div>
              <textarea v-model="draftCode" class="code-input" :readonly="!!pending" spellcheck="false"
                :aria-label="t('plugins.code')" @keydown.tab.prevent="!pending && onTab($event)" />
              <p v-if="updateError" class="error">{{ translate(updateError.code, updateError.params) }}</p>
              <p v-if="draft.issue" class="error">{{ t(`plugins.${draft.issue}`) }} {{ draft.error }}</p>
              <div class="actions">
                <button class="btn btn--primary" type="button" :disabled="!!draft.issue" @click="save">
                  {{ pending ? t('plugins.applyUpdate') : draft.update ? t('plugins.review') : adding ? t('plugins.create') : t('plugins.save') }}
                </button>
                <button class="btn" type="button" @click="select(selected?.id)">{{ t('plugins.cancel') }}</button>
              </div>
            </template>
            <template v-else-if="selected">
              <div class="actions">
                <button v-if="selected.stored" class="btn btn--primary" type="button" @click="edit(selected)">
                  {{ pending ? t('plugins.review') : t('plugins.editor') }}
                </button>
                <button v-if="pending" class="btn" type="button" @click="dismissUpdate(selected.id)">{{ t('plugins.dismiss') }}</button>
                <template v-else>
                  <button class="btn" type="button" @click="selected.toggle()">{{ selected.enabled ? t('plugins.disable') : t('plugins.enable') }}</button>
                  <button v-if="selected.stored" class="btn btn--danger" type="button" @click="askDelete(selected)">
                    {{ confirmDelete ? t('plugins.confirmDelete') : t('plugins.delete') }}
                  </button>
                </template>
              </div>
              <div v-if="diagnostics.length" class="diagnostics">
                <strong>{{ t('plugins.diagnostics') }}</strong>
                <p v-for="message in diagnostics" :key="message" class="error">{{ message }}</p>
              </div>
            </template>
            <section v-if="!editing && !pending && pluginSections.length" class="settings">
              <h3>{{ t('plugins.settings') }}</h3>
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
          <p v-else class="placeholder">{{ query ? t('plugins.noResults') : category === 'updates' ? t('plugins.emptyUpdates') : t('plugins.noInstalled') }}</p>
        </section>
      </div>
  </dialog>
</template>

<style scoped>
.manager::backdrop {
  background: color-mix(in srgb, var(--bg) 75%, transparent);
}
.manager[open] {
  display: flex;
  flex-direction: column;
  width: min(1040px, 94vw);
  height: min(780px, 92vh);
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--panel);
  color: var(--text);
  overflow: hidden;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border);
}
.title {
  font-size: 17px;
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
  grid-template-columns: clamp(250px, 30%, 320px) minmax(0, 1fr);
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
  margin-bottom: 5px;
  padding: 6px 8px 6px 4px;
  border: 1px solid transparent;
  border-radius: 6px;
}
.item:hover {
  background: var(--hover);
}
.item--active {
  box-shadow: inset 3px 0 var(--accent);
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
  font-size: 13px;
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
  font: 11px/1.5 var(--font-mono);
}
.pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 20px;
  background: var(--bg);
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
  min-height: 180px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: 13px/1.6 var(--font-mono);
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
  font-family: var(--font-mono);
}
.actions {
  display: flex;
  flex: none;
  gap: 8px;
  margin-top: 10px;
}
.settings {
  flex: none;
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel);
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
  font: 12px/1.5 var(--font-mono);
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

.categories, .heading, .tools { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.categories { flex: none; flex-direction: column; align-items: stretch; gap: 2px; padding-bottom: 10px; border-bottom: 1px solid var(--border); }
.categories button {
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  border: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.categories button[aria-pressed=true] { background: var(--selected); color: var(--text); }
.categories button:hover { color: var(--accent); }
.categories span, .chip, .version {
  display: inline-block;
  border-radius: 5px;
  padding: 2px 6px;
  background: var(--hover);
  font: 12px var(--font-mono);
}
.chip { margin: 0 4px 3px 0; }
.title { margin-right: auto; }
.heading h2 { margin: 0; font-size: 21px; }
.pane { overflow: auto; overflow-wrap: anywhere; font-size: 13px; }
.metadata { margin-top: 16px; background: var(--panel); padding: 14px; border: 1px solid var(--border); border-radius: 8px; line-height: 1.55; }
.metadata p { margin: 0 0 10px; }
dl { display: grid; grid-template-columns: minmax(100px, 30%) minmax(0, 1fr); gap: 7px 12px; margin: 0; }
dt { color: var(--muted); }
dd { margin: 0; }
.note + .name-input, .pane-head, .diagnostics { margin-top: 14px; }
.btn:disabled { opacity: .5; cursor: default; }
.actions { flex-wrap: wrap; }
.item-name { max-width: 100%; font-weight: 600; }
@media (max-width: 760px) {
  .manager[open] { width: 96vw; height: 94vh; }
  .head, .categories { flex-wrap: wrap; gap: 4px; padding: 4px; }
  .categories { flex-direction: row; }
  .categories button { gap: 4px; }
  .categories button, .new-btn { font-size: 11px; padding: 5px; }
  .body { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(90px, 28%) 1fr; }
  .sidebar { border-right: 0; border-bottom: 1px solid var(--border); }
  .sidebar > * { flex: none; }
  .pane { padding: 8px; }
  dl { display: block; }
  dt { margin-top: 4px; }
}
</style>
