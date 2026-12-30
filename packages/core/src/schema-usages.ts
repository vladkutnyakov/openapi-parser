import { buildEndpointIndex, type EndpointEntry } from './endpoint-index';
import { resolveDocumentedObject } from './schema-doc';
import { isSchemaRef, refName } from './resolver';
import type { MediaTypeObject, OpenApiSpec, OperationObject, ParameterObject, PathItem, SchemaObject } from './openapi-types';

/** Эндпоинт, в контракте которого встречается схема. */
export interface SchemaUsage {
  id: string;
  method: string;
  path: string;
  operationId?: string;
  summary?: string;
}

export type SchemaUsageIndex = Map<string, SchemaUsage[]>;

interface Walker {
  names: Set<string>;
  objects: WeakSet<object>;
}

/** Собирает имена компонентных схем, включая вложенные и транзитивные ссылки. */
function walkSchema(
  schema: SchemaObject | boolean | undefined,
  spec: OpenApiSpec,
  walker: Walker,
): void {
  if (typeof schema === 'boolean' || !schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return;
  }

  const ref = schema.$ref;
  if (typeof ref === 'string') {
    if (!isSchemaRef(ref)) return;
    const name = refName(ref);
    const target = spec.components?.schemas?.[name];
    if (target === undefined || walker.names.has(name)) return;
    walker.names.add(name);
    walkSchema(target, spec, walker);
    return;
  }

  if (walker.objects.has(schema)) return;
  walker.objects.add(schema);

  if (schema.properties && typeof schema.properties === 'object') {
    for (const child of Object.values(schema.properties)) walkSchema(child, spec, walker);
  }
  walkSchema(schema.items, spec, walker);
  walkSchema(schema.additionalProperties, spec, walker);

  for (const key of ['allOf', 'oneOf', 'anyOf'] as const) {
    const branches = schema[key];
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) walkSchema(branch, spec, walker);
  }
}

function walkParameters(
  parameters: readonly ParameterObject[] | undefined,
  spec: OpenApiSpec,
  walker: Walker,
): void {
  for (const parameter of parameters ?? []) {
    const resolved = resolveDocumentedObject(parameter, spec);
    if (resolved?.schema) walkSchema(resolved.schema, spec, walker);
  }
}

function walkContent(
  content: Record<string, MediaTypeObject> | undefined,
  spec: OpenApiSpec,
  walker: Walker,
): void {
  for (const media of Object.values(content ?? {})) {
    if (media?.schema) walkSchema(media.schema, spec, walker);
  }
}

function walkOperation(
  operation: OperationObject,
  pathItem: PathItem,
  spec: OpenApiSpec,
  walker: Walker,
): void {
  walkParameters(pathItem.parameters, spec, walker);
  walkParameters(operation.parameters, spec, walker);

  const requestBody = resolveDocumentedObject(operation.requestBody, spec);
  walkContent(requestBody?.content, spec, walker);

  for (const response of Object.values(operation.responses ?? {})) {
    const resolved = resolveDocumentedObject(response, spec);
    walkContent(resolved?.content, spec, walker);
  }
}

function usageOf(entry: EndpointEntry): SchemaUsage {
  return {
    id: entry.id,
    method: entry.method,
    path: entry.path,
    ...(entry.operationId ? { operationId: entry.operationId } : {}),
    ...(entry.summary ? { summary: entry.summary } : {}),
  };
}

/**
 * Индекс «схема → эндпоинты, где она используется». Ссылка из одного DTO в другой
 * считается использованием обоих DTO: иначе вложенная модель теряет связь с ручками.
 */
export function buildSchemaUsageIndex(spec: OpenApiSpec): SchemaUsageIndex {
  const schemas = spec.components?.schemas ?? {};
  const index = new Map<string, SchemaUsage[]>();
  for (const name of Object.keys(schemas)) index.set(name, []);

  for (const entry of buildEndpointIndex(spec)) {
    const walker: Walker = { names: new Set(), objects: new WeakSet() };
    walkOperation(entry.operation, entry.pathItem, spec, walker);
    const usage = usageOf(entry);
    for (const name of walker.names) index.get(name)?.push(usage);
  }

  return index;
}
