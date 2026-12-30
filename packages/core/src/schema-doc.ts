import { isSchemaRef, refName, resolveJsonPointer } from './resolver';
import { schemaSummary } from './schema-summary';
import type { OpenApiSpec, SchemaObject } from './openapi-types';

/**
 * Плоское дерево схемы для обзора эндпоинта: один узел — одна схема, дети — один
 * уровень. Глубину набирает сам UI, вызывая `describeSchemaNode` для ребёнка
 * с `ancestors` родителя: так один DTO в соседних ветках раскрывается независимо,
 * а повтор по цепочке ссылок обрывается листом.
 */
export type SchemaDocIssue = 'recursive' | 'unresolved';

export interface SchemaDocChild {
  kind: 'property' | 'items' | 'additionalProperties' | 'allOf' | 'oneOf' | 'anyOf';
  /** Имя поля — только у `property`. */
  name?: string;
  /** Позиция в массиве композиции, с нуля — только у её веток. */
  index?: number;
  required?: boolean;
  schema: SchemaObject | boolean;
}

export type SchemaConstraint =
  | {
      kind:
        | 'minimum'
        | 'maximum'
        | 'exclusiveMinimum'
        | 'exclusiveMaximum'
        | 'multipleOf'
        | 'minLength'
        | 'maxLength'
        | 'minItems'
        | 'maxItems';
      value: number;
    }
  | { kind: 'pattern'; value: string }
  | { kind: 'uniqueItems' };

export interface SchemaDocNode {
  label: string;
  description?: string;
  issue?: SchemaDocIssue;
  /** Объекты, встреченные на пути к этому узлу: их передают детям как защиту от рекурсии. */
  ancestors: readonly object[];
  children: SchemaDocChild[];
  /** Ограничения цели схемы — для компактных чипов в дереве. */
  constraints?: SchemaConstraint[];
  default?: unknown;
  example?: unknown;
  readOnly?: boolean;
}

const COMPOSITIONS = ['allOf', 'oneOf', 'anyOf'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSchemaValue(value: unknown): value is SchemaObject | boolean {
  return typeof value === 'boolean' || isPlainObject(value);
}

interface Chain {
  /** Конечная схема цепочки; пусто, если разрешить не удалось. */
  schema?: SchemaObject | boolean;
  /** Узлы-ссылки и разрешённые цели по порядку прохода. */
  objects: object[];
  refs: string[];
  issue?: SchemaDocIssue;
}

/** Идёт по `$ref` только внутрь этой спеки: сеть и файлы обзору не нужны. */
function followChain(
  schema: SchemaObject | boolean,
  root: OpenApiSpec,
  ancestors: readonly object[],
): Chain {
  const objects: object[] = [];
  const refs: string[] = [];
  let current: unknown = schema;

  while (isPlainObject(current)) {
    const ref = typeof current.$ref === 'string' ? current.$ref : undefined;
    if (ref === undefined) return { schema: current as SchemaObject, objects: [...objects, current], refs };

    refs.push(ref);
    objects.push(current);
    // Сеть и файлы обзору не нужны: разыменовываются только пути внутри этой спеки.
    const target = ref.startsWith('#/') ? resolveJsonPointer(root, ref) : undefined;
    if (!isSchemaValue(target)) return { objects, refs, issue: 'unresolved' };
    // повтор по идентичности: и в этой цепочке, и на пути от корня дерева
    if (typeof target === 'object' && (objects.includes(target) || ancestors.includes(target))) {
      return { objects, refs, issue: 'recursive' };
    }
    current = target;
  }

  return isSchemaValue(current) ? { schema: current, objects, refs } : { objects, refs, issue: 'unresolved' };
}

/**
 * Обёртка `requestBody`/`response` бывает ссылкой на компонент спеки. Любая ошибка —
 * `undefined`: обзор тогда покажет неразрешённую ссылку, а не пустое тело.
 */
export function resolveDocumentedObject<T extends { $ref?: string }>(
  value: T | undefined,
  root: OpenApiSpec,
): T | undefined {
  const seen: object[] = [];
  let current: unknown = value;

  while (isPlainObject(current)) {
    if (seen.includes(current)) return undefined;
    seen.push(current);

    const ref = typeof current.$ref === 'string' ? current.$ref : undefined;
    if (ref === undefined) return current as T;
    // как и в обходе схемы: только пути внутри этой спеки, `#` и файлы — не наше дело
    if (!ref.startsWith('#/')) return undefined;
    current = resolveJsonPointer(root, ref);
  }

  return undefined;
}

/** Глубина и число посещённых схем: черновик не должен упираться в бесконечную ветку. */
const MAX_DRAFT_DEPTH = 16;
const MAX_DRAFT_VISITS = 512;

const DRAFT_TYPES = ['string', 'integer', 'number', 'boolean', 'array', 'object'] as const;

/**
 * Черновик тела запроса по схеме: пример структуры для редактирования, а не проверка
 * ограничений JSON Schema. Заполняются все поля, включая необязательные и `readOnly`
 * не помеченные. `undefined` — строить нечего: внешняя или битая ссылка, `false`-схема,
 * цикл, исчерпанный бюджет обхода. Явные примеры спеки отдаются как есть.
 */
export function buildSchemaDraft(schema: SchemaObject | boolean, root: OpenApiSpec): unknown {
  return draftOf(schema, root, [], 0, { visits: 0 });
}

interface DraftBudget {
  visits: number;
}

function draftOf(
  schema: SchemaObject | boolean,
  root: OpenApiSpec,
  ancestors: readonly object[],
  depth: number,
  budget: DraftBudget,
): unknown {
  if (!isSchemaValue(schema)) return undefined;
  if (++budget.visits > MAX_DRAFT_VISITS) return undefined;
  return draftOfChain(followChain(schema, root, ancestors), root, ancestors, depth, budget);
}

function draftOfChain(
  chain: Chain,
  root: OpenApiSpec,
  ancestors: readonly object[],
  depth: number,
  budget: DraftBudget,
): unknown {
  if (depth > MAX_DRAFT_DEPTH || chain.issue || !isSchemaValue(chain.schema)) return undefined;
  const target = chain.schema;
  // `false` — схема «значений нет»: черновика не бывает, а `true` — любое значение
  if (typeof target === 'boolean') return target ? null : undefined;

  const explicit = explicitValue(target);
  if (explicit !== undefined) return explicit;

  const path = [...ancestors, ...chain.objects];
  const type = draftType(target.type);
  const ownObject =
    type === 'object' ||
    isPlainObject(target.properties) ||
    isSchemaValue(target.additionalProperties);
  const ownArray = isSchemaValue(target.items);
  const composition = compositionValues(target, root, path, depth, budget);
  const objects = composition.filter(isPlainObject);

  // объектная форма: сначала ветки композиции по порядку, потом свои поля поверх них
  if (ownObject || (!draftTypes(target.type).length && objects.length)) {
    const merged: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const obj of objects) Object.assign(merged, obj);
    Object.assign(merged, ownProperties(target, root, path, depth, budget));
    return merged;
  }
  if (type !== undefined || ownArray) return ownValue(target, type, root, path, depth, budget);
  if (composition.length) return composition[0];
  // композиции объявлены, но ни одна ветка не строится — значение выдумывать не из чего
  const declared = COMPOSITIONS.some((kind) => {
    const branches: unknown = target[kind];
    return Array.isArray(branches) && branches.length > 0;
  });
  return declared ? undefined : ownValue(target, type, root, path, depth, budget);
}

/** Первое заданное из `const`/`example`/`examples[0]`/`default`/`enum[0]`: `null`, `false` и `0` — тоже значения. */
function explicitValue(schema: SchemaObject): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length && schema.examples[0] !== undefined) {
    return schema.examples[0];
  }
  if (schema.default !== undefined) return schema.default;
  if (Array.isArray(schema.enum) && schema.enum.length && schema.enum[0] !== undefined) return schema.enum[0];
  return undefined;
}

function draftTypes(raw: string | string[] | undefined): string[] {
  return (Array.isArray(raw) ? raw : [raw]).filter((value): value is string => typeof value === 'string' && value !== '');
}

/** Первый поддерживаемый член `type`; объявленный только `null` даёт `null`, а не «типа нет». */
function draftType(raw: string | string[] | undefined): string | null | undefined {
  const types = draftTypes(raw);
  for (const type of types) if ((DRAFT_TYPES as readonly string[]).includes(type)) return type;
  return types.includes('null') ? null : undefined;
}

/**
 * Результаты композиции по порядку: выбранная ветка `oneOf`, затем (если там нечего
 * взять) `anyOf`, затем все строищиеся ветки `allOf`. Ветки с `undefined` пропускаются.
 */
function compositionValues(
  target: SchemaObject,
  root: OpenApiSpec,
  path: readonly object[],
  depth: number,
  budget: DraftBudget,
): unknown[] {
  const values: unknown[] = [];
  const one = firstDraft(target.oneOf, root, path, depth, budget);
  values.push(...(one.length ? one : firstDraft(target.anyOf, root, path, depth, budget)));
  for (const branch of Array.isArray(target.allOf) ? target.allOf : []) {
    if (!isSchemaValue(branch)) continue;
    const built = draftOf(branch, root, path, depth + 1, budget);
    if (built !== undefined) values.push(built);
  }
  return values;
}

function firstDraft(
  branches: unknown,
  root: OpenApiSpec,
  path: readonly object[],
  depth: number,
  budget: DraftBudget,
): unknown[] {
  if (!Array.isArray(branches)) return [];
  for (const branch of branches) {
    if (!isSchemaValue(branch)) continue;
    const built = draftOf(branch, root, path, depth + 1, budget);
    if (built !== undefined) return [built];
  }
  return [];
}

function ownValue(
  target: SchemaObject,
  type: string | null | undefined,
  root: OpenApiSpec,
  path: readonly object[],
  depth: number,
  budget: DraftBudget,
): unknown {
  if (type === 'string') return '';
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return false;
  if (type === 'array') return draftArray(target, root, path, depth, budget);
  if (type === 'object') return ownProperties(target, root, path, depth, budget);
  if (type === null) return null;
  // тип не объявлен — выводим форму из полей схемы
  if (isPlainObject(target.properties) || isSchemaValue(target.additionalProperties)) {
    return ownProperties(target, root, path, depth, budget);
  }
  if (isSchemaValue(target.items)) return draftArray(target, root, path, depth, budget);
  return null;
}

/**
 * Свои поля объекта в порядке спеки; `additionalProperties` ключей не придумывает —
 * без полей даёт `{}`. null-прототип — чтобы `__proto__` остался обычным именем.
 */
function ownProperties(
  target: SchemaObject,
  root: OpenApiSpec,
  path: readonly object[],
  depth: number,
  budget: DraftBudget,
): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const properties = target.properties;
  if (!isPlainObject(properties)) return out;
  for (const [name, value] of Object.entries(properties)) {
    if (!isSchemaValue(value)) continue;
    const chain = followChain(value, root, path);
    // поле, помеченное readOnly в любом узле своей цепочки, в черновик не попадает
    if (chain.objects.some((obj) => (obj as SchemaObject).readOnly === true)) continue;
    if (++budget.visits > MAX_DRAFT_VISITS) break;
    const built = draftOfChain(chain, root, path, depth + 1, budget);
    if (built !== undefined) out[name] = built;
  }
  return out;
}

/** Один элемент из `items`; если он не строится — пустой массив. */
function draftArray(
  target: SchemaObject,
  root: OpenApiSpec,
  path: readonly object[],
  depth: number,
  budget: DraftBudget,
): unknown[] {
  if (!isSchemaValue(target.items)) return [];
  const item = draftOf(target.items, root, path, depth + 1, budget);
  return item === undefined ? [] : [item];
}

export function describeSchemaNode(
  schema: SchemaObject | boolean,
  root: OpenApiSpec,
  ancestors: readonly object[] = [],
): SchemaDocNode {
  const chain = followChain(schema, root, ancestors);
  const path = [...ancestors, ...chain.objects];

  if (chain.issue) {
    const last = chain.refs[chain.refs.length - 1];
    const issue: SchemaDocNode = {
      label: last === undefined ? 'unknown' : refLabel(last),
      issue: chain.issue,
      ancestors: path,
      children: [],
    };
    const description = descriptionOf(schema);
    if (description) issue.description = description;
    return issue;
  }

  const target = chain.schema as SchemaObject | boolean;
  const node: SchemaDocNode = {
    label: nodeLabel(chain.refs, target, root),
    ancestors: path,
    children: childrenOf(target),
  };
  // ссылка сама почти никогда не описывает цель, но если описала — её слово первое
  const description = descriptionOf(schema) ?? descriptionOf(target);
  if (description) node.description = description;
  const meta = schemaMeta(target);
  if (meta.constraints.length) node.constraints = meta.constraints;
  if (meta.default !== undefined) node.default = meta.default;
  if (meta.example !== undefined) node.example = meta.example;
  if (meta.readOnly) node.readOnly = true;
  return node;
}

function schemaMeta(schema: SchemaObject | boolean): {
  constraints: SchemaConstraint[];
  default?: unknown;
  example?: unknown;
  readOnly?: boolean;
} {
  if (!isPlainObject(schema)) return { constraints: [] };
  const s = schema as SchemaObject;
  const constraints: SchemaConstraint[] = [];

  if (typeof s.exclusiveMinimum === 'number') {
    constraints.push({ kind: 'exclusiveMinimum', value: s.exclusiveMinimum });
  } else if (s.exclusiveMinimum === true && typeof s.minimum === 'number') {
    constraints.push({ kind: 'exclusiveMinimum', value: s.minimum });
  } else if (typeof s.minimum === 'number') {
    constraints.push({ kind: 'minimum', value: s.minimum });
  }

  if (typeof s.exclusiveMaximum === 'number') {
    constraints.push({ kind: 'exclusiveMaximum', value: s.exclusiveMaximum });
  } else if (s.exclusiveMaximum === true && typeof s.maximum === 'number') {
    constraints.push({ kind: 'exclusiveMaximum', value: s.maximum });
  } else if (typeof s.maximum === 'number') {
    constraints.push({ kind: 'maximum', value: s.maximum });
  }

  for (const kind of ['multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems'] as const) {
    const value = s[kind];
    if (typeof value === 'number' && Number.isFinite(value)) constraints.push({ kind, value });
  }
  if (typeof s.pattern === 'string' && s.pattern !== '') {
    constraints.push({ kind: 'pattern', value: s.pattern });
  }
  if (s.uniqueItems === true) constraints.push({ kind: 'uniqueItems' });

  const example =
    s.example !== undefined
      ? s.example
      : Array.isArray(s.examples) && s.examples.length && s.examples[0] !== undefined
        ? s.examples[0]
        : undefined;

  return {
    constraints,
    ...(s.default !== undefined ? { default: s.default } : {}),
    ...(example !== undefined ? { example } : {}),
    ...(s.readOnly === true ? { readOnly: true } : {}),
  };
}

function descriptionOf(value: unknown): string | undefined {
  if (!isPlainObject(value)) return undefined;
  const description = value.description;
  return typeof description === 'string' && description.trim() ? description : undefined;
}

/** Один уровень детей: поля, элементы массива, карта и ветки композиций — в порядке спеки. */
function childrenOf(schema: SchemaObject | boolean): SchemaDocChild[] {
  if (!isPlainObject(schema)) return [];
  const children: SchemaDocChild[] = [];

  const properties = schema.properties;
  if (isPlainObject(properties)) {
    const required = new Set(
      Array.isArray(schema.required) ? schema.required.filter((name) => typeof name === 'string') : [],
    );
    for (const [name, value] of Object.entries(properties)) {
      if (!isSchemaValue(value)) continue;
      children.push({ kind: 'property', name, required: required.has(name), schema: value });
    }
  }

  if (isSchemaValue(schema.items)) children.push({ kind: 'items', schema: schema.items });

  // явные true/false — тоже контракт: «любые поля» и «полей нет» это разные схемы
  if (isSchemaValue(schema.additionalProperties)) {
    children.push({ kind: 'additionalProperties', schema: schema.additionalProperties });
  }

  for (const kind of COMPOSITIONS) {
    const branches = schema[kind];
    if (!Array.isArray(branches)) continue;
    branches.forEach((value, index) => {
      if (isSchemaValue(value)) children.push({ kind, index, schema: value });
    });
  }

  return children;
}

/** Подпись ссылки: имя DTO для `components/schemas`, для остальных — строка как есть. */
function refLabel(ref: string): string {
  return isSchemaRef(ref) ? refName(ref) : ref;
}

/**
 * Подпись узла: для ссылки на компонент имя DTO важнее его технического вида,
 * поэтому `object` рядом с именем не дублируется; литералы enum остаются.
 */
function nodeLabel(refs: readonly string[], schema: SchemaObject | boolean, root: OpenApiSpec): string {
  const base = schemaLabel(schema, root);
  if (!refs.length) return base;
  const name = refLabel(refs[0]);
  if (base === 'object') return name;
  if (base === 'object | null') return `${name} | null`;
  return `${name} · ${base}`;
}

function schemaLabel(schema: SchemaObject | boolean, root: OpenApiSpec): string {
  if (typeof schema === 'boolean') return String(schema);

  const rawTypes = schema.type;
  const types = (Array.isArray(rawTypes) ? rawTypes : [rawTypes]).filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
  const rawValues = schema.enum;
  // значения enum идут в подпись, только если все они примитивы
  const values =
    Array.isArray(rawValues) &&
    rawValues.length > 0 &&
    rawValues.every((value) => value === null || typeof value !== 'object')
      ? rawValues
      : [];

  let base: string;
  if (values.length) {
    // значения enum форматирует та же функция, что и подпись в таблице параметров
    base = schemaSummary({ enum: values }, root);
  } else if (types.length) {
    base = types
      .map((type) => (type !== 'array' && schema.format ? `${type} (${schema.format})` : type))
      .join(' | ');
  } else {
    const compositions = COMPOSITIONS.filter((kind) => {
      const branches = schema[kind];
      return Array.isArray(branches) && branches.length > 0;
    });
    base = compositions.length
      ? compositions.join(' · ')
      : isSchemaValue(schema.items)
        ? 'array'
        : 'object';
  }

  const nullable = schema.nullable === true && !types.includes('null') && !values.includes(null);
  return nullable ? `${base} | null` : base;
}
