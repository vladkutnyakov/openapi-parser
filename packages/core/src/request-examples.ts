import type { ResolvedParameter } from './parameters';
import { buildSchemaDraft, resolveDocumentedObject } from './schema-doc';
import type { ExampleObject, OpenApiSpec, SchemaObject } from './openapi-types';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Значение из Example Object или Reference: `{ value }`, `{ $ref }`, сырой литерал.
 * Объект с `summary`/`externalValue`, но без `value`, значения не даёт.
 */
function exampleValue(raw: unknown, spec: OpenApiSpec): unknown {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) return raw;
  if (typeof raw.$ref === 'string') {
    const target = resolveDocumentedObject(raw as ExampleObject, spec);
    return target ? exampleValue(target, spec) : undefined;
  }
  if ('value' in raw) return raw.value;
  if ('summary' in raw || 'description' in raw || 'externalValue' in raw) return undefined;
  // нестандартный, но встречающийся сырой литерал
  return raw;
}

/** Явное значение из самой схемы: const → example → examples[0] → default → enum[0]. */
function schemaExample(schema: SchemaObject | undefined, spec: OpenApiSpec): unknown {
  if (!schema) return undefined;
  const resolved = resolveDocumentedObject(schema, spec) ?? schema;
  if (resolved.const !== undefined) return resolved.const;
  if (resolved.example !== undefined) return resolved.example;
  if (Array.isArray(resolved.examples) && resolved.examples.length && resolved.examples[0] !== undefined) {
    return resolved.examples[0];
  }
  if (resolved.default !== undefined) return resolved.default;
  if (Array.isArray(resolved.enum) && resolved.enum.length && resolved.enum[0] !== undefined) {
    return resolved.enum[0];
  }
  return undefined;
}

function valueToString(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) return 'null';
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/** Значение параметра для формы Try it: пример параметра, затем пример/default из схемы. */
export function parameterExampleValue(param: ResolvedParameter, spec: OpenApiSpec): string | undefined {
  if (param.example !== undefined) return valueToString(param.example);
  for (const raw of Object.values(param.examples ?? {})) {
    const value = exampleValue(raw, spec);
    if (value !== undefined) return valueToString(value);
  }
  return valueToString(schemaExample(param.schema, spec));
}

export interface MediaExampleSource {
  schema?: SchemaObject | boolean;
  example?: unknown;
  examples?: Record<string, ExampleObject>;
}

/**
 * Значение тела запроса для Try it: `example`/`examples` медиатипа важнее схемы,
 * иначе — прежний черновик по схеме (там уже учитываются примеры полей).
 */
export function mediaExampleValue(media: MediaExampleSource | undefined, spec: OpenApiSpec): unknown {
  if (!media) return undefined;
  if (media.example !== undefined) return media.example;
  for (const raw of Object.values(media.examples ?? {})) {
    const value = exampleValue(raw, spec);
    if (value !== undefined) return value;
  }
  if (media.schema !== undefined) return buildSchemaDraft(media.schema, spec);
  return undefined;
}
