import type { OpenApiSpec, SchemaObject } from '@vladkutnyakov/qapi-core';
import type { HostRequestResult, QapiContext } from '@vladkutnyakov/qapi-plugin-sdk';
import type { Tool } from './tools.ts';

type HttpContext = QapiContext<'spec' | 'endpoint' | 'ui' | 'app'>;

import type {
  RequestFormService as RequestFormBridge, RequestDraftPatch as DraftPatch,
  RequestDraftAuth as DraftAuth, RequestDraftSnapshot as DraftSnapshot,
} from '@vladkutnyakov/qapi-plugin-sdk';

interface Approval {
  preview: string;
  exact: string;
  resolve: (approved: boolean) => void;
  onAbort: () => void;
  done: boolean;
}

interface SchemaCheck {
  checked: boolean;
  valid?: boolean;
  errors?: string[];
  note?: string;
}

const REQUEST_FORM_SERVICE = 'requestForm';
const APPROVAL_OVERLAY_ID = 'qapi.ai:http-approval';
const MAX_PREVIEW_BODY = 12_000;
const MAX_RESPONSE_BODY = 8_000;
const MAX_CONTEXT_RESPONSE = 4_000;
const MAX_SCHEMA_ERRORS = 12;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /(password|passwd|secret|token|apikey|authorization|cookie|credential|privatekey|session)/.test(normalized);
}

function sanitizeText(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi, 'Basic [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/((?:authorization|cookie|set-cookie|x-api-key|api[-_]?key)\s*[:=]\s*)[^\r\n,;]+/gi, '$1[redacted]');
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 32) return '[redacted]';
  if (Array.isArray(value)) return value.map(item => sanitizeValue(item, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const [key, item] of Object.entries(value)) {
      out[key] = isSensitiveKey(key) ? '[redacted]' : sanitizeValue(item, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return sanitizeText(value);
  return value;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function sanitizeBody(body: string): string {
  const parsed = parseJson(body);
  if (!parsed.ok) return sanitizeText(body);
  const clean = sanitizeValue(parsed.value);
  // Не переформатируем тело, если в нём нечего скрывать: подтверждение показывает точный текст.
  return JSON.stringify(clean) === JSON.stringify(parsed.value) ? body : JSON.stringify(clean, null, 2);
}

function redactUrl(raw: string): string {
  try {
    const absolute = /^[a-z][a-z0-9+.-]*:/i.test(raw);
    const url = absolute ? new URL(raw) : new URL(raw, 'http://relative.invalid');
    if (url.username || url.password) {
      url.username = 'redacted';
      url.password = '';
    }
    for (const key of [...url.searchParams.keys()]) {
      if (isSensitiveKey(key)) url.searchParams.set(key, '[redacted]');
    }
    let text = url.toString();
    if (!absolute) text = text.replace(/^http:\/\/relative\.invalid/, '');
    return text.replace(/%5Bredacted%5D/gi, '[redacted]');
  } catch {
    return sanitizeText(raw);
  }
}

function sanitizeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase();
    if (lower === 'cookie' || lower === 'set-cookie') continue;
    if (isSensitiveKey(name)) out[name] = '[redacted]';
    else if (lower === 'location') out[name] = redactUrl(value);
    else out[name] = sanitizeText(value);
  }
  return out;
}

function sanitizeParams(params: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(params ?? {})) {
    out[name] = isSensitiveKey(name) ? '[redacted]' : sanitizeText(value);
  }
  return out;
}

function sanitizedBodyText(body: string, limit: number): { text: string; truncated: boolean } {
  const parsed = parseJson(body);
  const text = parsed.ok ? JSON.stringify(sanitizeValue(parsed.value), null, 2) : sanitizeText(body);
  if (text.length > limit) return { text: `${text.slice(0, limit)}\n… [обрезано]`, truncated: true };
  return { text, truncated: false };
}

function decodedSize(data: string): number {
  if (!data) return 0;
  return Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}

function responseView(result: HostRequestResult, limit: number): Record<string, unknown> {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      ...(result.params
        ? {
            params: Object.fromEntries(Object.entries(result.params).map(([key, value]) => [
              key,
              typeof value === 'string' ? sanitizeText(value) : value,
            ])),
          }
        : {}),
    };
  }
  const body = sanitizedBodyText(result.body, limit);
  return {
    ok: true,
    status: result.status,
    statusText: sanitizeText(result.statusText ?? ''),
    headers: sanitizeHeaders(result.headers),
    body: body.text,
    truncated: body.truncated || result.truncated,
    durationMs: result.durationMs,
    ...(result.file ? {
      file: {
        name: sanitizeText(result.file.name),
        type: sanitizeText(result.file.type),
        size: decodedSize(result.file.data),
      },
    } : {}),
  };
}

function requestView(snapshot: DraftSnapshot): Record<string, unknown> {
  const auth = snapshot.auth ?? { id: 'unknown', name: 'unknown', anonymous: false };
  const body = snapshot.body;
  return {
    endpoint: snapshot.endpointId || `${snapshot.method} ${snapshot.path ?? ''}`.trim(),
    method: snapshot.method,
    url: redactUrl(snapshot.url ?? ''),
    headers: sanitizeHeaders(snapshot.headers),
    query: sanitizeParams(snapshot.query),
    pathParams: sanitizeParams(snapshot.pathParams),
    contentType: snapshot.contentType ?? '',
    body: body === undefined || body === null ? null : sanitizeBody(body),
    multipart: (snapshot.multipart ?? []).map(part => part.kind === 'file'
      ? {
          name: sanitizeText(part.name),
          kind: 'file',
          fileName: part.fileName ? sanitizeText(part.fileName) : undefined,
          fileSize: part.fileSize,
          fileType: part.fileType ? sanitizeText(part.fileType) : undefined,
        }
      : { name: sanitizeText(part.name), kind: 'text', value: isSensitiveKey(part.name) ? '[redacted]' : sanitizeText(part.value ?? '') }),
    auth: { id: auth.id, name: auth.name, anonymous: auth.anonymous },
  };
}

function authLabel(auth: DraftAuth | undefined): string {
  if (!auth) return 'неизвестен';
  const name = auth.name && auth.name !== auth.id ? `${auth.name} (${auth.id})` : auth.id;
  return auth.id === 'none' ? `${name} · без авторизации` : name;
}

function previewText(snapshot: DraftSnapshot, limit = MAX_PREVIEW_BODY): string {
  const lines = [
    `${snapshot.method} ${redactUrl(snapshot.url ?? '')}`,
    `Профиль: ${authLabel(snapshot.auth)}`,
  ];
  const headers = sanitizeHeaders(snapshot.headers);
  if (Object.keys(headers).length) {
    lines.push('Заголовки:');
    for (const [name, value] of Object.entries(headers)) lines.push(`  ${name}: ${value}`);
  }
  if (snapshot.multipart?.length) {
    lines.push('Multipart:');
    for (const part of snapshot.multipart) {
      if (part.kind === 'file') {
        lines.push(`  ${part.name} = файл ${part.fileName ?? ''} (${part.fileSize ?? 0} байт)`);
      } else {
        lines.push(`  ${part.name} = ${isSensitiveKey(part.name) ? '[redacted]' : sanitizeText(part.value ?? '')}`);
      }
    }
  } else if (snapshot.body !== undefined && snapshot.body !== null && snapshot.body !== '') {
    lines.push('Тело:', sanitizeBody(snapshot.body));
  } else {
    lines.push('Тело: (пусто)');
  }
  const text = lines.join('\n');
  if (text.length > limit) return `${text.slice(0, limit)}\n… [обрезано]`;
  return text;
}

function exactKey(snapshot: DraftSnapshot): string {
  const headers = Object.fromEntries(
    Object.entries(snapshot.headers ?? {}).sort(([a], [b]) => a.localeCompare(b)),
  );
  return JSON.stringify({
    endpointId: snapshot.endpointId ?? '',
    method: snapshot.method ?? '',
    url: snapshot.url ?? '',
    headers,
    body: snapshot.body ?? '',
    contentType: snapshot.contentType ?? '',
    multipart: (snapshot.multipart ?? []).map(part => [
      part.name,
      part.kind,
      part.value ?? '',
      part.fileName ?? '',
      part.fileSize ?? 0,
      part.fileType ?? '',
    ]),
    auth: snapshot.auth ?? null,
    fingerprint: snapshot.fingerprint ?? '',
  });
}

function bridgeOf(ctx: HttpContext): RequestFormBridge | null {
  const value = ctx.get<RequestFormBridge>(REQUEST_FORM_SERVICE);
  if (!value
    || typeof value.draft !== 'function'
    || typeof value.edit !== 'function'
    || typeof value.send !== 'function'
    || typeof value.result !== 'function') return null;
  return value;
}

function pageOrigin(): string | undefined {
  const holder: unknown = globalThis;
  if (!isPlainObject(holder) || !isPlainObject(holder.location)) return undefined;
  const origin = holder.location.origin;
  return typeof origin === 'string' && /^https?:\/\//i.test(origin) ? origin : undefined;
}

function specBase(ctx: HttpContext): string | undefined {
  const source = ctx.spec.source;
  if (typeof source === 'string' && /^https?:\/\//i.test(source)) return source;
  const origin = pageOrigin();
  return origin ? `${origin}/` : undefined;
}

function rawServers(spec: OpenApiSpec | null): string[] {
  const servers = (spec?.servers ?? [])
    .map(server => server?.url)
    .filter((url): url is string => typeof url === 'string' && url.length > 0);
  return servers.length ? servers : ['/'];
}

function allowedServerOrigins(ctx: HttpContext): string[] {
  const base = specBase(ctx);
  const origins = new Set<string>();
  for (const raw of rawServers(ctx.spec.current)) {
    try {
      const url = new URL(raw, base);
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
        origins.add(url.origin);
      }
    } catch {
      // относительный сервер без http-базы проверить нельзя
    }
  }
  return [...origins];
}

function originError(ctx: HttpContext, snapshot: DraftSnapshot): string | null {
  let target: URL;
  try {
    target = new URL(snapshot.url ?? '', specBase(ctx));
  } catch {
    return `Некорректный адрес запроса: ${redactUrl(snapshot.url ?? '')}`;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return 'Разрешены только HTTP(S)-адреса запросов';
  }
  if (target.username || target.password) {
    return 'Адрес запроса не должен содержать логин или пароль';
  }
  const allowed = allowedServerOrigins(ctx);
  if (!allowed.length) return 'Не удалось определить разрешённые origin из серверов спецификации';
  if (!allowed.includes(target.origin)) {
    return `Origin ${target.origin} не разрешён спецификацией (разрешены: ${allowed.join(', ')})`;
  }
  return null;
}

function readDraft(ctx: HttpContext): { snapshot: DraftSnapshot } | { error: string } {
  const bridge = bridgeOf(ctx);
  if (!bridge) {
    return { error: 'Форма запроса QAPI недоступна: плагин Request не предоставляет сервис requestForm.' };
  }
  const snapshot = bridge.draft();
  if (!snapshot) return { error: 'Черновик запроса недоступен: не выбрана операция или спецификация.' };
  const endpoint = ctx.endpoint.current;
  if (!endpoint) return { error: 'Не выбран эндпоинт.' };
  if (snapshot.endpointId && snapshot.endpointId !== endpoint.id) {
    return { error: `Черновик относится к другой операции (${snapshot.endpointId}).` };
  }
  if (typeof snapshot.method !== 'string' || !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)$/i.test(snapshot.method)) {
    return { error: 'Некорректный HTTP-метод в черновике.' };
  }
  return { snapshot };
}

function stringMap(value: unknown, field: string): Record<string, string> {
  if (!isPlainObject(value)) throw new Error(`${field} должен быть объектом строк`);
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') throw new Error(`${field}.${key} должен быть строкой`);
    out[key] = item;
  }
  return out;
}

function validatePatch(ctx: HttpContext, args: Record<string, unknown>): DraftPatch {
  if (!isPlainObject(args)) throw new Error('Аргументы должны быть объектом');
  const allowed: Record<string, true> = {
    body: true, contentType: true, headers: true, query: true,
    pathParams: true, multipart: true, serverUrl: true,
  };
  for (const key of Object.keys(args)) {
    if (!(key in allowed)) throw new Error(`Неизвестное поле: ${key}`);
  }
  const patch: DraftPatch = {};
  if (args.body !== undefined) {
    if (typeof args.body !== 'string') throw new Error('body должен быть строкой');
    patch.body = args.body;
  }
  if (args.contentType !== undefined) {
    if (typeof args.contentType !== 'string' || !args.contentType.trim()) throw new Error('contentType должен быть непустой строкой');
    patch.contentType = args.contentType;
  }
  if (args.headers !== undefined) {
    const headers = stringMap(args.headers, 'headers');
    for (const [name, value] of Object.entries(headers)) {
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new Error(`Некорректное имя заголовка: ${name}`);
      if (isSensitiveKey(name) || /^(host|connection|upgrade|content-length|transfer-encoding)$/i.test(name)) {
        throw new Error(`Заголовок ${name} нельзя менять из агента: авторизацию и служебные заголовки подставляет QAPI`);
      }
      patch.headers = { ...(patch.headers ?? {}), [name]: value };
    }
  }
  if (args.query !== undefined) {
    const query = stringMap(args.query, 'query');
    for (const name of Object.keys(query)) {
      if (isSensitiveKey(name)) throw new Error(`Секретный query-параметр ${name} нельзя менять из агента: используйте профиль авторизации QAPI`);
    }
    patch.query = query;
  }
  if (args.pathParams !== undefined) patch.pathParams = stringMap(args.pathParams, 'pathParams');
  if (args.serverUrl !== undefined) {
    if (typeof args.serverUrl !== 'string') throw new Error('serverUrl должен быть строкой');
    if (!rawServers(ctx.spec.current).includes(args.serverUrl)) {
      throw new Error(`serverUrl должен быть одним из серверов спецификации: ${rawServers(ctx.spec.current).join(', ')}`);
    }
    patch.serverUrl = args.serverUrl;
  }
  if (args.multipart !== undefined) {
    if (!Array.isArray(args.multipart)) throw new Error('multipart должен быть массивом');
    const multipartKeys: Record<string, true> = { name: true, kind: true, value: true };
    patch.multipart = args.multipart.map(item => {
      if (!isPlainObject(item)) throw new Error('Элемент multipart должен быть объектом');
      for (const key of Object.keys(item)) {
        if (!(key in multipartKeys)) throw new Error(`Неизвестное поле multipart: ${key}`);
      }
      if (typeof item.name !== 'string' || !item.name.trim()) throw new Error('Имя части multipart не может быть пустым');
      if (isSensitiveKey(item.name)) throw new Error('Секретные поля multipart нельзя изменять из агента');
      if (item.kind !== undefined && item.kind !== 'text' && item.kind !== 'file') throw new Error('kind части должен быть text или file');
      if (item.kind === 'file') throw new Error('Файлы multipart нельзя изменить из агента');
      if (item.value !== undefined && typeof item.value !== 'string') throw new Error('value части должно быть строкой');
      return {
        name: item.name,
        ...(item.kind ? { kind: item.kind } : {}),
        ...(item.value !== undefined ? { value: item.value } : {}),
      };
    });
  }
  return patch;
}

function typeName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function matchesType(type: string, value: unknown): boolean {
  if (type === 'null') return value === null;
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return isPlainObject(value);
  return true;
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]));
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length
      && leftKeys.every(key => Object.prototype.hasOwnProperty.call(right, key) && deepEqual(left[key], right[key]));
  }
  return false;
}

function resolvePointer(spec: OpenApiSpec, pointer: string): unknown {
  if (pointer === '#' || pointer === '#/') return spec;
  let current: unknown = spec;
  for (const raw of pointer.replace(/^#\//, '').split('/')) {
    const key = decodeURIComponent(raw.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (Array.isArray(current)) current = current[Number(key)];
    else if (isPlainObject(current)) {
      current = Object.prototype.hasOwnProperty.call(current, key) ? current[key] : undefined;
    } else return undefined;
  }
  return current;
}

function resolveRef(spec: OpenApiSpec, value: unknown): unknown {
  let current = value;
  const seen = new Set<string>();
  while (isPlainObject(current) && typeof current.$ref === 'string') {
    const ref = current.$ref;
    if (seen.has(ref) || seen.size > 32 || !ref.startsWith('#/')) return undefined;
    seen.add(ref);
    current = resolvePointer(spec, ref);
  }
  return current;
}

function validateBranch(spec: OpenApiSpec, schema: unknown, value: unknown, path: string, depth: number): string[] {
  const errors: string[] = [];
  validateSchemaNode(spec, schema, value, path, errors, depth + 1);
  return errors;
}

function validateSchemaNode(
  spec: OpenApiSpec,
  schemaInput: unknown,
  value: unknown,
  path: string,
  errors: string[],
  depth: number,
): void {
  if (errors.length >= MAX_SCHEMA_ERRORS || depth > 40) return;
  const resolved = resolveRef(spec, schemaInput);
  if (resolved === false) {
    errors.push(`${path}: значение запрещено схемой`);
    return;
  }
  if (resolved === true || resolved === undefined || !isPlainObject(resolved)) return;
  const schema = resolved as SchemaObject & Record<string, unknown>;

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) validateSchemaNode(spec, branch, value, path, errors, depth + 1);
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length) {
    const branches = schema.oneOf.map(branch => validateBranch(spec, branch, value, path, depth));
    const valid = branches.filter(branch => branch.length === 0).length;
    if (valid !== 1) {
      errors.push(`${path}: значение должно соответствовать ровно одной схеме oneOf (подошло ${valid})`);
      if (valid === 0) errors.push(...branches.flat().slice(0, 2));
    }
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length) {
    const branches = schema.anyOf.map(branch => validateBranch(spec, branch, value, path, depth));
    if (!branches.some(branch => branch.length === 0)) {
      errors.push(`${path}: значение не соответствует ни одной схеме anyOf`);
      errors.push(...branches.flat().slice(0, 2));
    }
  }
  if (schema.not !== undefined) {
    if (validateBranch(spec, schema.not, value, path, depth).length === 0) {
      errors.push(`${path}: значение не должно соответствовать схеме not`);
    }
  }

  const nullable = schema.nullable === true
    || (Array.isArray(schema.type) ? schema.type.includes('null') : schema.type === 'null');
  if (value === null && nullable) return;

  if (schema.type !== undefined) {
    const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter((type): type is string => typeof type === 'string');
    if (types.length && !types.some(type => matchesType(type, value))) {
      errors.push(`${path}: ожидается ${types.join(' | ')}, получено ${typeName(value)}`);
      return;
    }
  }
  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    errors.push(`${path}: значение должно быть равно const`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(item => deepEqual(item, value))) {
    errors.push(`${path}: значение не входит в enum`);
  }

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      errors.push(`${path}: длина строки меньше ${schema.minLength}`);
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      errors.push(`${path}: длина строки больше ${schema.maxLength}`);
    }
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern).test(value)) errors.push(`${path}: строка не соответствует pattern`);
      } catch {
        // некорректный pattern в чужой спеке не должен ломать проверку
      }
    }
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    const minimum = typeof schema.minimum === 'number' ? schema.minimum : undefined;
    if (minimum !== undefined) {
      const valid = schema.exclusiveMinimum === true ? value > minimum : value >= minimum;
      if (!valid) errors.push(`${path}: значение должно быть ${schema.exclusiveMinimum === true ? '>' : '>='} ${minimum}`);
    }
    if (typeof schema.exclusiveMinimum === 'number' && !(value > schema.exclusiveMinimum)) {
      errors.push(`${path}: значение должно быть > ${schema.exclusiveMinimum}`);
    }
    const maximum = typeof schema.maximum === 'number' ? schema.maximum : undefined;
    if (maximum !== undefined) {
      const valid = schema.exclusiveMaximum === true ? value < maximum : value <= maximum;
      if (!valid) errors.push(`${path}: значение должно быть ${schema.exclusiveMaximum === true ? '<' : '<='} ${maximum}`);
    }
    if (typeof schema.exclusiveMaximum === 'number' && !(value < schema.exclusiveMaximum)) {
      errors.push(`${path}: значение должно быть < ${schema.exclusiveMaximum}`);
    }
    if (typeof schema.multipleOf === 'number' && schema.multipleOf > 0) {
      const ratio = value / schema.multipleOf;
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) errors.push(`${path}: значение должно быть кратно ${schema.multipleOf}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      errors.push(`${path}: элементов меньше ${schema.minItems}`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      errors.push(`${path}: элементов больше ${schema.maxItems}`);
    }
    if (schema.uniqueItems === true) {
      const seen = new Set<string>();
      for (const item of value) {
        const key = JSON.stringify(item);
        if (seen.has(key)) {
          errors.push(`${path}: элементы должны быть уникальны`);
          break;
        }
        seen.add(key);
      }
    }
    if (schema.items !== undefined) {
      for (let index = 0; index < Math.min(value.length, 500); index += 1) {
        if (errors.length >= MAX_SCHEMA_ERRORS) break;
        if (Array.isArray(schema.items)) {
          if (index < schema.items.length) validateSchemaNode(spec, schema.items[index], value[index], `${path}[${index}]`, errors, depth + 1);
        } else {
          validateSchemaNode(spec, schema.items, value[index], `${path}[${index}]`, errors, depth + 1);
        }
      }
    }
  }

  if (isPlainObject(value)) {
    const properties = isPlainObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const name of schema.required) {
        if (typeof name === 'string' && !Object.prototype.hasOwnProperty.call(value, name)) {
          errors.push(`${path}.${name}: обязательное поле отсутствует`);
        }
      }
    }
    for (const [name, child] of Object.entries(properties)) {
      if (errors.length >= MAX_SCHEMA_ERRORS) break;
      if (Object.prototype.hasOwnProperty.call(value, name)) {
        validateSchemaNode(spec, child, value[name], `${path}.${name}`, errors, depth + 1);
      }
    }
    if (schema.additionalProperties === false) {
      for (const name of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, name)) errors.push(`${path}.${name}: дополнительное поле запрещено`);
      }
   } else if (isPlainObject(schema.additionalProperties)) {
      for (const [name, child] of Object.entries(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, name)) {
          validateSchemaNode(spec, schema.additionalProperties, child, `${path}.${name}`, errors, depth + 1);
        }
      }
    }
  }
}

function headerValue(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

function schemaCheck(ctx: HttpContext, result: HostRequestResult, endpointId?: string): SchemaCheck {
  if (!result.ok) return { checked: false, note: 'HTTP-ответ не получен' };
  const spec = ctx.spec.current;
  if (!spec) return { checked: false, note: 'Спецификация не загружена' };
  const endpoint = ctx.endpoint.current && (!endpointId || ctx.endpoint.current.id === endpointId)
    ? ctx.endpoint.current
    : (ctx.endpoint.list ?? []).find(item => item.id === endpointId) ?? null;
  if (!endpoint) return { checked: false, note: 'Эндпоинт для проверки не найден' };
  if (result.file) return { checked: false, note: 'Бинарный ответ не проверяется по JSON-схеме' };

  const responses = endpoint.operation.responses ?? {};
  const range = `${Math.floor(result.status / 100)}XX`;
  const rawResponse = responses[String(result.status)] ?? responses[range] ?? responses[range.toLowerCase()] ?? responses.default;
  if (!rawResponse) return { checked: false, note: `В спецификации нет ответа для статуса ${result.status}` };
  const response = resolveRef(spec, rawResponse);
  if (!isPlainObject(response)) return { checked: false, note: 'Не удалось разрешить описание ответа' };

  const content = isPlainObject(response.content) ? response.content : {};
  const entries = Object.entries(content);
  if (!entries.length) return { checked: false, note: 'У ответа нет тела по спецификации' };
  const responseType = (headerValue(result.headers, 'content-type') ?? '').split(';')[0].trim().toLowerCase();
  const mediaEntry = entries.find(([type]) => type.split(';')[0].trim().toLowerCase() === responseType)
    ?? entries.find(([type]) => /json/i.test(type))
    ?? entries[0];
  const media = isPlainObject(mediaEntry[1]) ? mediaEntry[1] : {};
  if (media.schema === undefined) return { checked: false, note: 'У медиатипа ответа нет схемы' };

  const trimmed = result.body.trim();
  const isJson = /json/i.test(mediaEntry[0]) || /json/i.test(responseType)
    || trimmed.startsWith('{') || trimmed.startsWith('[');
  let data: unknown = result.body;
  if (isJson) {
    if (!trimmed) return { checked: false, note: 'Тело ответа пустое — JSON-схема не проверялась' };
    const parsed = parseJson(result.body);
    if (!parsed.ok) return { checked: false, note: 'Тело ответа не является корректным JSON' };
    data = parsed.value;
  }
  const errors: string[] = [];
  validateSchemaNode(spec, media.schema, data, '$', errors, 0);
  return {
    checked: true,
    valid: errors.length === 0,
    ...(errors.length ? { errors: errors.slice(0, MAX_SCHEMA_ERRORS) } : {}),
  };
}

function jsonResult(value: Record<string, unknown>): string {
  return JSON.stringify(value, null, 2);
}

function cancelledResult(signal: AbortSignal): string {
  return jsonResult({ ok: false, cancelled: true, error: signal.aborted ? 'Операция отменена' : 'Отменено пользователем' });
}

export function createHttpTools(ctx: HttpContext, signal: AbortSignal): Tool[] {
  const vue = ctx.ui?.vue;
  const makeRef = vue?.shallowRef ?? vue?.ref;
  const approvalState = (makeRef ? makeRef<Approval | null>(null) : { value: null as Approval | null }) as { value: Approval | null };
  let pendingApproval: Approval | null = null;
  let approvalUiAvailable = false;
  let overlayDisposer: (() => void) | undefined;
  let disposed = false;

  function finishApproval(entry: Approval, approved: boolean): void {
    if (entry.done) return;
    entry.done = true;
    if (pendingApproval === entry) {
      pendingApproval = null;
      approvalState.value = null;
    }
    signal.removeEventListener('abort', entry.onAbort);
    entry.resolve(approved);
  }

  function cancelApproval(approved = false): void {
    if (pendingApproval) finishApproval(pendingApproval, approved);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener('abort', dispose);
    cancelApproval(false);
    overlayDisposer?.();
    overlayDisposer = undefined;
    approvalUiAvailable = false;
  }

  signal.addEventListener('abort', dispose, { once: true });

  function waitForApproval(preview: string, exact: string): Promise<boolean> {
    if (signal.aborted || disposed || !approvalUiAvailable) return Promise.resolve(false);
    if (pendingApproval) finishApproval(pendingApproval, false);
    return new Promise(resolve => {
      const entry: Approval = { preview, exact, resolve, onAbort: () => {}, done: false };
      entry.onAbort = () => finishApproval(entry, false);
      pendingApproval = entry;
      approvalState.value = entry;
      signal.addEventListener('abort', entry.onAbort, { once: true });
    });
  }

  if (!signal.aborted && vue && typeof vue.h === 'function' && typeof ctx.ui?.registerOverlay === 'function') {
    const disposeOverlay = ctx.ui.registerOverlay({
      id: APPROVAL_OVERLAY_ID,
      title: 'Подтверждение HTTP-запроса',
      order: 1000,
      visible: () => approvalState.value !== null,
      render() {
        const current = approvalState.value;
        if (!current) return '';
        const h = vue.h;
        return h('div', {
          style: {
            position: 'fixed', inset: '0', zIndex: '1000', display: 'grid', placeItems: 'center',
            background: 'rgba(0, 0, 0, 0.55)',
          },
        }, [
          h('div', {
            class: 'qapi-ai-approval',
            onKeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') finishApproval(current, false); },
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': 'Подтверждение HTTP-запроса',
            style: {
              width: 'min(640px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 32px)', overflow: 'auto',
              padding: '16px', background: 'var(--panel, #181b22)', color: 'var(--text, #e4e9f2)',
              border: '1px solid var(--border, #343944)', borderRadius: '10px',
              boxShadow: '0 12px 40px rgba(0, 0, 0, 0.45)',
            },
          }, [
            h('strong', { style: { display: 'block', marginBottom: '8px' } }, 'Подтверждение HTTP-запроса'),
            h('pre', {
              style: {
                margin: '0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
                font: '12px/1.45 ui-monospace, monospace', maxHeight: '50vh', overflow: 'auto',
              },
            }, current.preview),
            h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '14px' } }, [
              h('button', {
                type: 'button', 'data-action': 'cancel',
                onVnodeMounted: (node: { el: unknown }) => { if (node.el instanceof HTMLElement) node.el.focus(); },
                onClick: () => finishApproval(current, false),
              }, 'Отмена'),
              h('button', {
                type: 'button', 'data-action': 'approve',
                onClick: () => finishApproval(current, true),
              }, 'Выполнить'),
            ]),
          ]),
        ]);
      },
    });
    overlayDisposer = typeof disposeOverlay === 'function' ? disposeOverlay : undefined;
    approvalUiAvailable = true;
  }
  if (signal.aborted) dispose();

  function prepare(ctxNow: HttpContext): { snapshot: DraftSnapshot } | { error: string } {
    const draft = readDraft(ctxNow);
    if ('error' in draft) return draft;
    const origin = originError(ctxNow, draft.snapshot);
    if (origin) return { error: origin };
    return draft;
  }

  const draftTool: Tool = {
    name: 'http_draft',
    description: 'Показать фактический черновик запроса из формы QAPI Request (метод, адрес, заголовки, тело, профиль) и наличие последнего ответа. Ничего не отправляет.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      if (signal.aborted) return cancelledResult(signal);
      const draft = readDraft(ctx);
      if ('error' in draft) return jsonResult({ ok: false, error: draft.error });
      const origin = originError(ctx, draft.snapshot);
      const bridge = bridgeOf(ctx);
      return jsonResult({
        ok: true,
        request: requestView(draft.snapshot),
        allowedOrigins: allowedServerOrigins(ctx),
        ...(origin ? { originError: origin } : {}),
        lastResponseAvailable: Boolean(bridge?.result()),
      });
    },
  };

  const editTool: Tool = {
    name: 'http_edit',
    description: 'Изменить черновик запроса в форме QAPI Request: тело, Content-Type, query/path/header-параметры из спецификации, текстовые части multipart или сервер из spec.servers. Любое изменение отменяет предыдущее подтверждение и ничего не отправляет.',
    parameters: {
      type: 'object',
      properties: {
        body: { type: 'string', description: 'Новое тело запроса (для методов с телом, не multipart)' },
        contentType: { type: 'string', description: 'Content-Type из описанных у операции' },
        headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Значения описанных header-параметров' },
        query: { type: 'object', additionalProperties: { type: 'string' }, description: 'Значения описанных query-параметров' },
        pathParams: { type: 'object', additionalProperties: { type: 'string' }, description: 'Значения path-параметров' },
        multipart: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              kind: { type: 'string', enum: ['text'] },
              value: { type: 'string' },
            },
            required: ['name'],
            additionalProperties: false,
          },
          description: 'Текстовые части multipart/form-data',
        },
        serverUrl: { type: 'string', description: 'Один из серверов спецификации' },
      },
      additionalProperties: false,
    },
    async run(args) {
      if (signal.aborted) return cancelledResult(signal);
      const bridge = bridgeOf(ctx);
      if (!bridge) return jsonResult({ ok: false, error: 'Форма запроса QAPI недоступна: плагин Request не предоставляет сервис requestForm.' });
      if (!ctx.endpoint.current) return jsonResult({ ok: false, error: 'Не выбран эндпоинт.' });
      let patch: DraftPatch;
      try {
        patch = validatePatch(ctx, args);
      } catch (error) {
        return jsonResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      cancelApproval();
      try {
        const snapshot = bridge.edit(patch);
        const origin = originError(ctx, snapshot);
        return jsonResult({
          ok: true,
          edited: true,
          approvalRequired: true,
          note: 'Черновик изменён. Подтверждение отменено; для отправки покажите новый preview и подтвердите запрос.',
          request: requestView(snapshot),
          ...(origin ? { originError: origin } : {}),
        });
      } catch (error) {
        return jsonResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    },
  };

  const previewTool: Tool = {
    name: 'http_preview',
    description: 'Показать точный черновик запроса и проверку разрешённого origin перед подтверждением. HTTP не отправляет и подтверждение не создаёт.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      if (signal.aborted) return cancelledResult(signal);
      const prepared = prepare(ctx);
      if ('error' in prepared) return jsonResult({ ok: false, error: prepared.error });
      return jsonResult({
        ok: true,
        approvalRequired: true,
        note: 'Отправка не выполнена. Для реального HTTP-запроса вызовите http_send — пользователь увидит это же подтверждение и должен нажать «Выполнить».',
        preview: previewText(prepared.snapshot),
        request: requestView(prepared.snapshot),
      });
    },
  };

  const sendTool: Tool = {
    name: 'http_send',
    description: 'Отправить текущий черновик через QAPI Request после явного подтверждения пользователя. Показывает точный preview (метод, адрес, тело, профиль) в диалоге подтверждения; изменение черновика или отмена отменяет отправку. Работает и для GET.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      if (signal.aborted) return cancelledResult(signal);
      const bridge = bridgeOf(ctx);
      if (!bridge) return jsonResult({ ok: false, error: 'Форма запроса QAPI недоступна: плагин Request не предоставляет сервис requestForm.' });
      const prepared = prepare(ctx);
      if ('error' in prepared) return jsonResult({ ok: false, error: prepared.error });
      if (!approvalUiAvailable) {
        return jsonResult({ ok: false, error: 'Подтверждение пользователя недоступно: UI QAPI не предоставил диалог подтверждения.' });
      }

      const snapshot = prepared.snapshot;
      if (snapshot.multipart?.some(part => part.kind === 'file')) {
        return jsonResult({ ok: false, error: 'Отправьте файлы вручную через форму QAPI.' });
      }
      const approved = await waitForApproval(previewText(snapshot, Infinity), exactKey(snapshot));
      const afterApproval = bridge.draft();
      if (!approved) return cancelledResult(signal);
      if (bridgeOf(ctx) !== bridge || !afterApproval || exactKey(afterApproval) !== exactKey(snapshot)) {
        return jsonResult({
          ok: false,
          cancelled: true,
          error: 'Черновик изменился после показа подтверждения — запрос не отправлен. Покажите новый preview и подтвердите заново.',
        });
      }
      if (signal.aborted) return cancelledResult(signal);
      const current = prepare(ctx);
      if ('error' in current) return jsonResult({ ok: false, error: current.error });
      if (exactKey(current.snapshot) !== exactKey(snapshot)) {
        return jsonResult({ ok: false, cancelled: true, error: 'Черновик изменился перед отправкой — запрос не отправлен.' });
      }

      let result: HostRequestResult;
      try {
        result = await bridge.send(signal);
      } catch (error) {
        return jsonResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      if (signal.aborted) {
        // Отменить уже ушедший HTTP-запрос транспорт QAPI не умеет; честно сообщаем, что запрос был отправлен.
        return jsonResult({
          ok: true,
          cancelledAfterSend: true,
          note: 'Отмена запрошена после начала отправки; запрос уже ушёл через QAPI.',
          response: responseView(result, MAX_RESPONSE_BODY),
        });
      }
      return jsonResult({
        ok: true,
        sent: true,
        response: responseView(result, MAX_RESPONSE_BODY),
        schema: schemaCheck(ctx, result, snapshot.endpointId),
      });
    },
  };

  const responseTool: Tool = {
    name: 'http_response',
    description: 'Показать последний HTTP-ответ из формы QAPI Request в очищенном виде (без cookies, заголовков авторизации и секретных полей) и проверить его по схеме ответа OpenAPI.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      if (signal.aborted) return cancelledResult(signal);
      const bridge = bridgeOf(ctx);
      if (!bridge) return jsonResult({ ok: false, error: 'Форма запроса QAPI недоступна: плагин Request не предоставляет сервис requestForm.' });
      const result = bridge.result();
      if (!result) return jsonResult({ ok: true, response: null, schema: { checked: false, note: 'Последнего ответа ещё нет.' } });
      return jsonResult({
        ok: true,
        response: responseView(result, MAX_RESPONSE_BODY),
        schema: schemaCheck(ctx, result),
      });
    },
  };

  return [draftTool, editTool, previewTool, sendTool, responseTool];
}

export function expandHttpContext(ctx: HttpContext, text: string): string {
  if (!text.includes('@request') && !text.includes('@response')) return text;
  const bridge = bridgeOf(ctx);
  let requestText: string | undefined;
  let responseText: string | undefined;
  const requestContent = (): string => {
    if (requestText === undefined) {
      const snapshot = bridge?.draft() ?? null;
      requestText = snapshot ? previewText(snapshot) : '[черновик запроса недоступен]';
    }
    return requestText;
  };
  const responseContent = (): string => {
    if (responseText === undefined) {
      const result = bridge?.result() ?? null;
      if (!result) {
        responseText = '[последний ответ недоступен]';
      } else {
        const view = responseView(result, MAX_CONTEXT_RESPONSE);
        responseText = view.ok
          ? `HTTP ${view.status} ${view.statusText}\n${JSON.stringify(view.headers)}\n${view.body}`
          : jsonResult(view);
      }
    }
    return responseText;
  };
  return text.replace(/(^|[^\w.+@-])@(request|response)\b/g, (_match, prefix: string, token: string) => (
    prefix + (token === 'request' ? requestContent() : responseContent())
  ));
}
