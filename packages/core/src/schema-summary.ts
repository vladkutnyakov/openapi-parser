import { isSchemaRef, refName, resolveJsonPointer } from './resolver';
import type { OpenApiSpec, SchemaObject } from './openapi-types';

/** Предел разрешения ссылок: не даёт уйти в бесконечность на ссылке, указывающей на себя. */
const MAX_DEPTH = 8;

/**
 * Человекочитаемое описание схемы для документации: `integer (int64)`, `UserDto`,
 * `'active' | 'blocked'`, `TaskDto[]`. Это подпись, а не TS-тип — генератор живёт отдельно.
 */
export function schemaSummary(schema: SchemaObject | undefined, root: OpenApiSpec): string {
  return summarize(schema, root, 0);
}

function summarize(schema: SchemaObject | undefined, root: OpenApiSpec, depth: number): string {
  if (!schema || depth > MAX_DEPTH) return 'unknown';

  if (schema.$ref) {
    // имя DTO отдаём как есть: пользователь ищет в выводе именно его
    if (isSchemaRef(schema.$ref)) return refName(schema.$ref);
    return summarize(resolveJsonPointer(root, schema.$ref) as SchemaObject | undefined, root, depth + 1);
  }

  const base = baseType(schema, root, depth);
  return schema.nullable ? `${base} | null` : base;
}

function baseType(schema: SchemaObject, root: OpenApiSpec, depth: number): string {
  if (schema.enum) {
    return schema.enum.map((value) => (typeof value === 'string' ? `'${value}'` : String(value))).join(' | ');
  }

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    return types
      .map((type) =>
        type === 'array'
          ? `${summarize(schema.items, root, depth + 1)}[]`
          : schema.format
            ? `${type} (${schema.format})`
            : type,
      )
      .join(' | ');
  }

  if (schema.oneOf) return schema.oneOf.map((s) => summarize(s, root, depth + 1)).join(' | ');
  if (schema.anyOf) return schema.anyOf.map((s) => summarize(s, root, depth + 1)).join(' | ');
  if (schema.allOf) return schema.allOf.map((s) => summarize(s, root, depth + 1)).join(' & ');

  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    return `Record<string, ${summarize(schema.additionalProperties, root, depth + 1)}>`;
  }

  return 'object';
}
