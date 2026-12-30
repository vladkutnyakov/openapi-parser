import {
  describeSchemaNode, isSchemaRef, refName, resolveDocumentedObject, type OpenApiSpec, type SchemaConstraint,
  type SchemaDocChild, type SchemaDocIssue, type SchemaObject,
} from '@vladkutnyakov/qapi-core';

export interface FieldRow {
  key: string;
  name: string;
  required: boolean;
  service: boolean;
  type: string;
  /** Имя компонента спеки для Ctrl+клика по типу. */
  schemaName?: string;
  enumValues: string[];
  issue?: SchemaDocIssue;
  example?: string;
  description?: string;
  constraints?: SchemaConstraint[];
  defaultValue?: unknown;
  readOnly?: boolean;
  children: FieldRow[];
}

export interface SchemaFieldTree {
  label: string;
  description?: string;
  issue?: SchemaDocIssue;
  constraints?: SchemaConstraint[];
  defaultValue?: unknown;
  readOnly?: boolean;
  rows: FieldRow[];
}

export interface FlatFieldRow {
  row: FieldRow;
  depth: number;
}

const MAX_FIELD_DEPTH = 12;
// shortcut: очень большие DTO обрезаются после 400 строк, переводить таблицу на ленивый рендер при жалобах
const MAX_FIELD_ROWS = 400;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function enumValueText(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? String(value);
}

/** Примитивные значения enum: объекты в таблице не помещаются и не читаются. */
export function schemaEnumValues(schema: SchemaObject | boolean | undefined, spec: OpenApiSpec): string[] {
  if (!schema || typeof schema === 'boolean') return [];
  const target = resolveDocumentedObject(schema, spec) ?? schema;
  if (!Array.isArray(target.enum)) return [];
  return target.enum
    .filter(value => value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    .map(enumValueText);
}

function childExample(parent: unknown, child: SchemaDocChild): unknown {
  if (child.kind === 'property') return isObject(parent) ? parent[child.name ?? ''] : undefined;
  if (child.kind === 'items') return Array.isArray(parent) ? parent[0] : undefined;
  if (child.kind === 'additionalProperties') return isObject(parent) ? Object.values(parent)[0] : undefined;
  return parent;
}

/** Пример для ячейки таблицы: только скаляры; массивы и объекты показываются вложенными строками. */
export function formatFieldExample(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value === '' ? '""' : value;
  if (value === null) return 'null';
  if (typeof value === 'object') return undefined;
  return String(value);
}

/** Схема описывает массив или объект: её пример пользователь раскрывает по полям. */
export function schemaIsComplex(schema: SchemaObject | boolean | undefined, spec: OpenApiSpec): boolean {
  if (!schema || typeof schema === 'boolean') return false;
  const target = resolveDocumentedObject(schema, spec) ?? schema;
  const raw = target.type;
  const types = (Array.isArray(raw) ? raw : [raw]).filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
  return types.includes('array') || types.includes('object')
    || Boolean(target.properties || target.items || target.additionalProperties)
    || Boolean(target.allOf?.length || target.oneOf?.length || target.anyOf?.length);
}

/** Имя схемы только для локальной ссылки на компонент: по нему UI открывает панель схем. */
export function schemaLinkName(schema: SchemaObject | boolean | undefined, spec: OpenApiSpec): string | undefined {
  if (!schema || typeof schema === 'boolean') return undefined;
  const ref = schema.$ref;
  if (typeof ref !== 'string' || !isSchemaRef(ref)) return undefined;
  const name = refName(ref);
  return spec.components?.schemas?.[name] ? name : undefined;
}

function rowName(child: SchemaDocChild): string {
  if (child.kind === 'property') return child.name ?? '';
  if (child.kind === 'items' || child.kind === 'additionalProperties') return child.kind;
  return `${child.kind} ${(child.index ?? 0) + 1}`;
}

function buildRow(
  child: SchemaDocChild,
  ancestors: readonly object[],
  parentExample: unknown,
  key: string,
  depth: number,
  spec: OpenApiSpec,
  budget: { rows: number },
): FieldRow | null {
  if (budget.rows >= MAX_FIELD_ROWS) return null;
  budget.rows++;
  const doc = describeSchemaNode(child.schema, spec, ancestors);
  const value = childExample(parentExample, child);
  const composition = child.kind === 'allOf' || child.kind === 'oneOf' || child.kind === 'anyOf';
  const source = value !== undefined ? value : doc.example;
  const example = composition ? doc.example : source;
  // Ветка композиции наследует пример родителя для вложенных полей, но не показывает
  // весь объект целиком в своей ячейке — он повторялся бы на каждом allOf.
  const childrenExample = source;

  const children = !doc.issue && depth < MAX_FIELD_DEPTH
    ? doc.children.flatMap((grand, index) => {
        const row = buildRow(grand, doc.ancestors, childrenExample, `${key}.${index}`, depth + 1, spec, budget);
        return row ? [row] : [];
      })
    : [];

  const formattedExample = formatFieldExample(example);
  const schemaName = schemaLinkName(child.schema, spec);
  return {
    key,
    name: rowName(child),
    required: child.required === true,
    service: child.kind !== 'property',
    type: doc.label,
    ...(schemaName ? { schemaName } : {}),
    enumValues: schemaEnumValues(child.schema, spec),
    ...(doc.issue ? { issue: doc.issue } : {}),
    ...(formattedExample !== undefined ? { example: formattedExample } : {}),
    ...(doc.description ? { description: doc.description } : {}),
    ...(doc.constraints?.length ? { constraints: doc.constraints } : {}),
    ...(doc.default !== undefined ? { defaultValue: doc.default } : {}),
    ...(doc.readOnly ? { readOnly: true } : {}),
    children,
  };
}

export function buildSchemaFieldTree(
  schema: SchemaObject | boolean,
  spec: OpenApiSpec,
  example?: unknown,
): SchemaFieldTree {
  const root = describeSchemaNode(schema, spec);
  const budget = { rows: 0 };
  const rows = root.issue
    ? []
    : root.children.flatMap((child, index) => {
        const row = buildRow(child, root.ancestors, example, String(index), 0, spec, budget);
        return row ? [row] : [];
      });
  return {
    label: root.label,
    ...(root.description ? { description: root.description } : {}),
    ...(root.issue ? { issue: root.issue } : {}),
    ...(root.constraints?.length ? { constraints: root.constraints } : {}),
    ...(root.default !== undefined ? { defaultValue: root.default } : {}),
    ...(root.readOnly ? { readOnly: true } : {}),
    rows,
  };
}

/** Видимые строки: дети раскрытого узла идут сразу под родителем с отступом. */
export function flattenFieldRows(
  rows: readonly FieldRow[],
  expanded: ReadonlySet<string>,
  depth = 0,
): FlatFieldRow[] {
  const out: FlatFieldRow[] = [];
  for (const row of rows) {
    out.push({ row, depth });
    if (row.children.length && expanded.has(row.key)) {
      out.push(...flattenFieldRows(row.children, expanded, depth + 1));
    }
  }
  return out;
}
