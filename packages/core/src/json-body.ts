import { resolveDocumentedObject } from './schema-doc';
import type { OpenApiSpec, SchemaObject } from './openapi-types';

/**
 * Работа с JSON-телом запроса на незаконченном вводе: форматирование по явной
 * команде и подсказки по схеме выбранного Content-Type.
 *
 * `JSON.parse` здесь только для проверки валидности: пересобирать по разобранному
 * значению нельзя — оно округлит длинные числа, выкинет повторяющиеся ключи и
 * перепишет escape-последовательности.
 */

type SchemaValue = SchemaObject | boolean;

type TokenKind = 'string' | 'atom' | '{' | '}' | '[' | ']' | ':' | ',';

interface Token {
  kind: TokenKind;
  /** Границы `[start, end)` в исходном тексте. */
  start: number;
  end: number;
}

/** Структурные символы JSON: всё остальное вне строки — скаляр одним токеном. */
const PUNCTUATION = '{}[]:,';

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSchemaValue(value: unknown): value is SchemaValue {
  return typeof value === 'boolean' || isPlainObject(value);
}

/**
 * Лексер, а не разборщик: подсказки нужны там, где `JSON.parse` бросил бы исключение.
 * Пробелы вне строк пропускаются, незакрытая строка идёт до конца — так незаконченный
 * ввод остаётся разборным по токенам.
 */
function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (isSpace(ch)) {
      i++;
      continue;
    }

    const start = i;
    if (ch === '"') {
      i++;
      while (i < text.length) {
        const current = text[i];
        // пара обратных слэшей: кавычка после экрана не закрывает строку
        if (current === '\\') {
          i += 2;
          continue;
        }
        i++;
        if (current === '"') break;
      }
      tokens.push({ kind: 'string', start, end: Math.min(i, text.length) });
      continue;
    }

    if (PUNCTUATION.includes(ch)) {
      tokens.push({ kind: ch as TokenKind, start, end: start + 1 });
      i++;
      continue;
    }

    while (i < text.length && !isSpace(text[i]) && text[i] !== '"' && !PUNCTUATION.includes(text[i])) i++;
    tokens.push({ kind: 'atom', start, end: i });
  }

  return tokens;
}

/**
 * Форматирует JSON: два пробела на уровень, `{}`/`[]` в одну строку, без финального
 * переноса. Пустой ввод возвращается как есть, невалидный непустой — `undefined`.
 */
export function formatJsonBody(text: string): string | undefined {
  if (text.trim() === '') return text;
  try {
    JSON.parse(text);
  } catch {
    return undefined;
  }

  const tokens = tokenize(text);
  let out = '';
  let depth = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const prev = tokens[i - 1];
    const raw = text.slice(token.start, token.end);

    if (token.kind === '{' || token.kind === '[') {
      out += raw;
      // пустой контейнер остаётся в одну строку
      const closer = token.kind === '{' ? '}' : ']';
      if (tokens[i + 1]?.kind !== closer) {
        depth++;
        out += `\n${'  '.repeat(depth)}`;
      }
      continue;
    }

    if (token.kind === '}' || token.kind === ']') {
      const opener = token.kind === '}' ? '{' : '[';
      if (prev?.kind === opener) {
        out += raw;
        continue;
      }
      depth--;
      out += `\n${'  '.repeat(depth)}${raw}`;
      continue;
    }

    if (token.kind === ':') out += ': ';
    else if (token.kind === ',') out += `,\n${'  '.repeat(depth)}`;
    else out += raw;
  }

  return out;
}

export interface JsonCompletionItem {
  /** Что показать в списке: имя свойства либо сам литерал. */
  label: string;
  /** Что вставить вместо заменяемого диапазона. */
  text: string;
}

export interface JsonCompletion {
  kind: 'property' | 'value';
  /** Заменяемый диапазон `[start, end)`; при вставке в позицию курсора `start === end`. */
  start: number;
  end: number;
  items: JsonCompletionItem[];
}

type Segment = string | number;

interface ObjectFrame {
  type: 'object';
  expect: 'key' | 'colon' | 'value' | 'comma';
  key?: string;
  seen: Set<string>;
  /** Путь до этого объекта от корня схемы. */
  path: Segment[];
}

interface ArrayFrame {
  type: 'array';
  expect: 'value' | 'comma';
  index: number;
  path: Segment[];
}

type Frame = ObjectFrame | ArrayFrame;

const COMPOSITIONS = ['allOf', 'oneOf', 'anyOf'] as const;

/**
 * Схемы одного узла пути: `$ref` разыменован, ветки композиции развёрнуты.
 * `Set` — на один вызов, то есть на один сегмент пути: тот же рекурсивный DTO
 * меньшим участком пути ещё применим.
 */
function expand(input: readonly SchemaValue[], spec: OpenApiSpec): SchemaObject[] {
  const out: SchemaObject[] = [];
  const seen = new Set<object>();
  const queue: SchemaValue[] = [...input];

  while (queue.length) {
    const raw = queue.shift() as SchemaValue;
    if (!isPlainObject(raw)) continue;
    // битая или внешняя ссылка: разыменовывать нечем, подсказывать нечего
    const schema: SchemaObject | undefined =
      typeof raw.$ref === 'string' ? resolveDocumentedObject(raw as SchemaObject, spec) : (raw as SchemaObject);
    if (!schema || seen.has(schema)) continue;
    seen.add(schema);
    out.push(schema);
    for (const key of COMPOSITIONS) {
      const branches = schema[key] as unknown;
      if (!Array.isArray(branches)) continue;
      for (const branch of branches) if (isSchemaValue(branch)) queue.push(branch);
    }
  }

  return out;
}

/** Поле объекта по имени; собственные ключи — чтобы `__proto__` остался обычным именем. */
function ownProperty(schema: SchemaObject, name: string): unknown {
  const properties = schema.properties as unknown;
  if (!isPlainObject(properties)) return undefined;
  if (!Object.prototype.hasOwnProperty.call(properties, name)) return undefined;
  return properties[name];
}

function isReadOnly(schema: SchemaValue, spec: OpenApiSpec): boolean {
  if (!isPlainObject(schema)) return false;
  if (schema.readOnly === true) return true;
  const target = resolveDocumentedObject(schema, spec);
  return target !== undefined && target !== schema && target.readOnly === true;
}

function walk(root: SchemaValue, path: readonly Segment[], spec: OpenApiSpec): SchemaObject[] {
  let current: SchemaValue[] = [root];

  for (const segment of path) {
    const next: SchemaValue[] = [];
    for (const schema of expand(current, spec)) {
      const child = typeof segment === 'number' ? (schema.items as unknown) : ownProperty(schema, segment);
      if (isSchemaValue(child)) next.push(child);
    }
    current = next;
    if (!current.length) return [];
  }

  return expand(current, spec);
}

/** Поля узла в порядке спеки, без дублей из альтернативных веток и без `readOnly`. */
function propertyNames(schemas: readonly SchemaObject[], spec: OpenApiSpec): string[] {
  const names: string[] = [];
  const seen = new Set<string>();

  for (const schema of schemas) {
    const properties = schema.properties as unknown;
    if (!isPlainObject(properties)) continue;
    for (const name of Object.keys(properties)) {
      if (seen.has(name)) continue;
      const value = properties[name];
      if (!isSchemaValue(value)) continue;
      if (isReadOnly(value, spec)) continue;
      seen.add(name);
      names.push(name);
    }
  }

  return names;
}

/** Литералы значения: `const`, затем `enum`, затем `true`/`false` у явного boolean. */
function valueLiterals(schemas: readonly SchemaObject[]): string[] {
  const literals: string[] = [];

  for (const schema of schemas) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    let values: unknown[];
    if (schema.const !== undefined) values = [schema.const];
    else if (Array.isArray(schema.enum)) values = schema.enum;
    else if (types.includes('boolean')) values = [true, false];
    else values = [];

    for (const value of values) {
      // только JSON-скаляры: объект или массив в `const`/`enum` подсказкой не заменить
      const scalar =
        value === null ||
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value));
      if (!scalar) continue;
      const text = JSON.stringify(value);
      if (!literals.includes(text)) literals.push(text);
    }
  }

  return literals;
}

function decodeString(raw: string): string | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Префикс имени в терминах `JSON.stringify`: закрывающая кавычка уже распознанного
 * токена в поиск не входит, а голый идентификатор сравнивается с кавычкой.
 */
function propertySearch(prefix: string): string {
  if (prefix === '') return '';
  if (!prefix.startsWith('"')) return `"${prefix}`;
  return prefix.endsWith('"') ? prefix.slice(0, -1) : prefix;
}

/**
 * Подсказки по схеме для позиции курсора. `undefined` — схемы нет, контекст
 * неполон или совпадений не нашлось.
 */
export function completeJsonBody(
  text: string,
  cursor: number,
  schema: SchemaValue | undefined,
  spec: OpenApiSpec,
): JsonCompletion | undefined {
  if (schema === undefined || typeof schema === 'boolean' || !isPlainObject(schema)) return undefined;

  const position = Math.max(0, Math.min(cursor, text.length));
  const tokens = tokenize(text);

  // токен, начатый слева от курсора и всё ещё накрывающий его: заменяем целиком,
  // включая часть справа — иначе вставка разрежет начатое слово
  let replaced: Token | undefined;
  for (const token of tokens) {
    if ((token.kind === 'string' || token.kind === 'atom') && token.start < position && position <= token.end) {
      replaced = token;
      break;
    }
  }

  const start = replaced ? replaced.start : position;
  const end = replaced ? replaced.end : position;
  const prefix = text.slice(start, position);

  const stack: Frame[] = [];
  let root: 'value' | 'done' = 'value';
  const top = (): Frame | undefined => stack[stack.length - 1];

  for (const token of tokens) {
    if (token.start >= start) break;
    if (root === 'done') return undefined;
    const frame = top();

    if (token.kind === '{' || token.kind === '[') {
      let path: Segment[];
      if (!frame) {
        path = [];
      } else if (frame.type === 'object') {
        if (frame.expect !== 'value' || frame.key === undefined) return undefined;
        path = [...frame.path, frame.key];
      } else {
        if (frame.expect !== 'value') return undefined;
        path = [...frame.path, frame.index];
      }
      stack.push(
        token.kind === '{'
          ? { type: 'object', expect: 'key', seen: new Set<string>(), path }
          : { type: 'array', expect: 'value', index: 0, path },
      );
      continue;
    }

    if (token.kind === '}' || token.kind === ']') {
      if (!frame) return undefined;
      if (frame.type === 'object' ? token.kind !== '}' : token.kind !== ']') return undefined;
      const closable = frame.type === 'object' ? frame.expect === 'key' || frame.expect === 'comma' : true;
      if (!closable) return undefined;
      stack.pop();
      const parent = top();
      if (!parent) {
        root = 'done';
        continue;
      }
      if (parent.expect !== 'value') return undefined;
      if (parent.type === 'array') parent.index++;
      parent.expect = 'comma';
      continue;
    }

    if (token.kind === ':') {
      if (!frame || frame.type !== 'object' || frame.expect !== 'colon') return undefined;
      frame.expect = 'value';
      continue;
    }

    if (token.kind === ',') {
      if (!frame || frame.expect !== 'comma') return undefined;
      frame.expect = frame.type === 'object' ? 'key' : 'value';
      continue;
    }

    // строка или скаляр
    if (!frame) {
      // значение в корне: после него документ закончен
      root = 'done';
      continue;
    }
    if (frame.type === 'object' && frame.expect === 'key') {
      if (token.kind !== 'string') return undefined;
      const name = decodeString(text.slice(token.start, token.end));
      if (name === undefined) return undefined;
      frame.key = name;
      frame.seen.add(name);
      frame.expect = 'colon';
      continue;
    }
    if (frame.expect !== 'value') return undefined;
    if (frame.type === 'array') frame.index++;
    frame.expect = 'comma';
  }

  const frame = top();
  let kind: 'property' | 'value';
  let path: Segment[];
  let seen: Set<string> | undefined;

  if (!frame) {
    if (root !== 'value') return undefined;
    kind = 'value';
    path = [];
  } else if (frame.type === 'object') {
    if (frame.expect === 'key') {
      kind = 'property';
      path = frame.path;
      seen = frame.seen;
    } else if (frame.expect === 'value' && frame.key !== undefined) {
      kind = 'value';
      path = [...frame.path, frame.key];
    } else {
      return undefined;
    }
  } else {
    if (frame.expect !== 'value') return undefined;
    kind = 'value';
    path = [...frame.path, frame.index];
  }

  // Запятые и скобки не подставляем: если следующий значимый токен несовместим
  // со вставкой, подсказка сделала бы текст хуже, а не лучше.
  const next = tokens.find((token) => token.start >= end);
  let insertColon = true;
  if (kind === 'property') {
    if (next?.kind === ':') insertColon = false;
    else if (next && next.kind !== ',' && next.kind !== '}' && next.kind !== ']') return undefined;
  } else if (path.length === 0) {
    if (next) return undefined;
  } else if (next && next.kind !== ',' && next.kind !== '}' && next.kind !== ']') {
    return undefined;
  }

  const schemas = walk(schema, path, spec);
  if (!schemas.length) return undefined;

  const items: JsonCompletionItem[] = [];
  const unchanged = (inserted: string): boolean =>
    text.slice(0, start) + inserted + text.slice(end) === text;

  if (kind === 'property') {
    const search = propertySearch(prefix);
    // Имена уже стоящих полей (в том числе справа от курсора) не предлагаем:
    // повтор ключа в объекте — гарантированная ошибка контракта.
    const taken = new Set(seen);
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.start < end) continue;
      if (token.kind === '{' || token.kind === '[') depth++;
      else if (token.kind === '}' || token.kind === ']') {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && token.kind === 'string' && tokens[i + 1]?.kind === ':') {
        const name = decodeString(text.slice(token.start, token.end));
        if (name !== undefined) taken.add(name);
      }
    }

    for (const name of propertyNames(schemas, spec)) {
      if (taken.has(name)) continue;
      const json = JSON.stringify(name);
      if (!json.toLowerCase().startsWith(search.toLowerCase())) continue;
      const inserted = insertColon ? `${json}: ` : json;
      if (unchanged(inserted)) continue;
      items.push({ label: name, text: inserted });
    }
  } else {
    for (const literal of valueLiterals(schemas)) {
      if (!literal.toLowerCase().startsWith(prefix.toLowerCase())) continue;
      if (unchanged(literal)) continue;
      items.push({ label: literal, text: literal });
    }
  }

  return items.length ? { kind, start, end, items } : undefined;
}
