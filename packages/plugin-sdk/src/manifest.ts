import { isVersion, isVersionRange } from '@vladkutnyakov/qapi-plugin-runtime';
export { satisfiesVersion, compareVersions } from '@vladkutnyakov/qapi-plugin-runtime';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  engines: { qapi: string };
  main: string;
  permissions: string[];
  dependencies: Record<string, string>;
}

export const SDK_VERSION = '1.0.0';

const HEADER_RE = /^\s*\/\/\s*@qapi(?![A-Za-z0-9_-])(.*)$/;

function firstLineOf(code: string): string {
  const lineEnd = code.search(/\r?\n|\r/);
  let line = lineEnd === -1 ? code : code.slice(0, lineEnd);
  if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
  return line;
}

const PROTOTYPE_KEYS = new Set(Object.getOwnPropertyNames(Object.prototype));
PROTOTYPE_KEYS.add('prototype');

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isValidId(value: string, allowBuiltin: boolean): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  let rest = value;
  if (allowBuiltin && rest.startsWith('builtin:')) {
    rest = rest.slice('builtin:'.length);
  }
  if (!rest || rest.includes(':')) return false;
  for (const segment of rest.split('.')) {
    if (!/^[a-z0-9_-]+$/.test(segment)) return false;
    if (PROTOTYPE_KEYS.has(segment)) return false;
  }
  return true;
}

function isValidDependencyKey(key: string, selfId: string): boolean {
  if (key === selfId) return false;
  if (key.startsWith('builtin:')) return isValidId(key, true);
  return isValidId(key, false);
}

function isValidMain(value: string): boolean {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  if (value.includes('\0') || value.includes('\\')) return false;
  if (value.startsWith('/')) return false;
  return !value.split('/').some((segment) => segment === '..');
}

export function parsePluginManifest(
  code: string,
): { manifest: PluginManifest | null; error: string | null } {
  if (typeof code !== 'string') return { manifest: null, error: null };
  const header = HEADER_RE.exec(firstLineOf(code.trimStart()));
  if (!header) return { manifest: null, error: null };

  const payload = header[1].trim();
  if (!payload) return { manifest: null, error: 'json' };

  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    return { manifest: null, error: 'json' };
  }
  if (!isPlainObject(raw)) return { manifest: null, error: 'json' };

  const rawId = hasOwn(raw, 'id') ? raw.id : undefined;
  if (typeof rawId !== 'string' || !isValidId(rawId, false)) {
    return { manifest: null, error: 'id' };
  }

  const rawName = hasOwn(raw, 'name') ? raw.name : undefined;
  if (typeof rawName !== 'string' || rawName.trim().length === 0) {
    return { manifest: null, error: 'name' };
  }

  const rawVersion = hasOwn(raw, 'version') ? raw.version : undefined;
  if (typeof rawVersion !== 'string' || !isVersion(rawVersion)) {
    return { manifest: null, error: 'version' };
  }

  const rawEngines = hasOwn(raw, 'engines') ? raw.engines : undefined;
  if (!isPlainObject(rawEngines)) return { manifest: null, error: 'engines' };
  const rawQapi = hasOwn(rawEngines, 'qapi') ? rawEngines.qapi : undefined;
  if (typeof rawQapi !== 'string' || !isVersionRange(rawQapi)) {
    return { manifest: null, error: 'engines.qapi' };
  }

  let main = 'index.js';
  if (hasOwn(raw, 'main') && raw.main !== undefined) {
    if (typeof raw.main !== 'string' || !isValidMain(raw.main)) {
      return { manifest: null, error: 'main' };
    }
    main = raw.main;
  }

  let permissions: string[] = [];
  if (hasOwn(raw, 'permissions') && raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions)) return { manifest: null, error: 'permissions' };
    const parsedPermissions: string[] = [];
    for (const permission of raw.permissions) {
      if (typeof permission !== 'string' || permission.trim().length === 0) {
        return { manifest: null, error: 'permissions' };
      }
      parsedPermissions.push(permission);
    }
    permissions = parsedPermissions;
  }

  const dependencies: Record<string, string> = {};
  if (hasOwn(raw, 'dependencies') && raw.dependencies !== undefined) {
    if (!isPlainObject(raw.dependencies)) return { manifest: null, error: 'dependencies' };
    for (const key of Object.keys(raw.dependencies)) {
      if (!isValidDependencyKey(key, rawId)) return { manifest: null, error: 'dependencies' };
      const range = raw.dependencies[key];
      if (typeof range !== 'string' || !isVersionRange(range)) {
        return { manifest: null, error: 'dependencies' };
      }
      dependencies[key] = range;
    }
  }

  const manifest: PluginManifest = {
    id: rawId,
    name: rawName,
    version: rawVersion,
    engines: { qapi: rawQapi },
    main,
    permissions,
    dependencies,
  };

  if (hasOwn(raw, 'author') && raw.author !== undefined) {
    if (typeof raw.author !== 'string') return { manifest: null, error: 'author' };
    manifest.author = raw.author;
  }
  if (hasOwn(raw, 'description') && raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      return { manifest: null, error: 'description' };
    }
    manifest.description = raw.description;
  }

  return { manifest, error: null };
}
