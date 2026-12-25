import { resolveJsonPointer } from './resolver';
import type { EndpointEntry } from './endpoint-index';
import type { ExampleObject, OpenApiSpec, ParameterObject, SchemaObject } from './openapi-types';

/** Параметр эндпоинта после разрешения $ref — без служебных полей спеки. */
export interface ResolvedParameter {
  name: string;
  /** 'path' | 'query' | 'header' | 'cookie' */
  in: string;
  required: boolean;
  description?: string;
  schema?: SchemaObject;
  example?: unknown;
  examples?: Record<string, ExampleObject>;
}

/**
 * Параметры эндпоинта: параметры операции перекрывают параметры пути с тем же
 * `in` + `name` (так это определено в OpenAPI), затем идут остальные параметры пути.
 */
export function collectParameters(entry: EndpointEntry, spec: OpenApiSpec): ResolvedParameter[] {
  const op = normalizeAll(entry.operation.parameters, spec);
  const fromPath = normalizeAll(entry.pathItem.parameters, spec);
  const seen = new Set(op.map((p) => `${p.in}:${p.name}`));
  return [...op, ...fromPath.filter((p) => !seen.has(`${p.in}:${p.name}`))];
}

function normalizeAll(list: ParameterObject[] | undefined, spec: OpenApiSpec): ResolvedParameter[] {
  const result: ResolvedParameter[] = [];
  for (const raw of list ?? []) {
    // параметр по ссылке лежит в components/parameters — имя и in берём уже оттуда
    const param = raw.$ref ? (resolveJsonPointer(spec, raw.$ref) as ParameterObject | undefined) : raw;
    if (!param || !param.name || !param.in) continue;
    result.push({
      name: param.name,
      in: param.in,
      // path-параметр обязателен по спецификации, даже если флаг забыли
      required: param.in === 'path' ? true : param.required === true,
      description: param.description,
      schema: param.schema,
      ...(param.example !== undefined ? { example: param.example } : {}),
      ...(param.examples !== undefined ? { examples: param.examples } : {}),
    });
  }
  return result;
}

/** Подставляет значения в шаблон пути, кодируя каждый сегмент. */
export function substitutePath(path: string, values: Record<string, string>): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(values[name] ?? ''));
}

/** Пустые значения не отправляются: за них спрашивать бэкенд незачем. */
export function buildQueryString(values: Record<string, string>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== '') params.append(key, value);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}
