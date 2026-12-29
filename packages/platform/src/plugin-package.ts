import {
  compareVersions, parsePluginManifest, satisfiesVersion, SDK_VERSION,
  type PluginManifest,
} from '@vladkutnyakov/qapi-plugin-sdk';
import type { CompiledPlugin } from '@vladkutnyakov/qapi-plugin-runtime';

export interface StoredPlugin {
  id: string;
  name: string;
  code: string;
  enabled: boolean;
}

export function runtimeId(id: string): string {
  return id.startsWith('builtin:') ? id : `plugin:${id}`;
}

export function withManifest(plugin: CompiledPlugin, manifest?: PluginManifest | null): CompiledPlugin {
  if (!manifest) return plugin;
  return {
    ...plugin,
    version: manifest.version,
    dependencies: Object.fromEntries(Object.entries(manifest.dependencies).map(([id, range]) => [runtimeId(id), range])),
  };
}

export function compatible(manifest: PluginManifest): boolean {
  return satisfiesVersion(SDK_VERSION, manifest.engines.qapi);
}

/** Предпросмотр и установка используют одну проверку, не вычисляя JS-выражение. */
export function inspectPackage(code: string, installed: readonly StoredPlugin[], editing?: StoredPlugin) {
  const { manifest, error } = parsePluginManifest(code);
  const previous = editing && parsePluginManifest(editing.code).manifest;
  const id = manifest && runtimeId(manifest.id);
  const existing = !editing && id ? installed.find(item => item.id === id) : undefined;
  const current = existing && parsePluginManifest(existing.code).manifest;
  const issue = error ? 'invalid'
    : manifest && !compatible(manifest) ? 'incompatible'
    : editing && ((previous && !manifest) || (id && editing.id !== id)) ? 'identity'
    : manifest && existing && !editing && (!current || compareVersions(manifest.version, current.version) <= 0) ? 'duplicate'
    : previous && manifest && compareVersions(manifest.version, previous.version) < 0 ? 'older'
    : null;
  return { manifest, error, issue, update: !issue && !editing && existing ? existing : null };
}
