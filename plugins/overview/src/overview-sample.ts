import {
  buildQueryString,
  parameterExampleValue,
  type OpenApiSpec,
  type ResolvedParameter,
} from '@vladkutnyakov/qapi-core';

export interface SampleBody {
  type: string;
  value: unknown;
}

export interface RequestSampleInput {
  method: string;
  path: string;
  serverUrl?: string;
  parameters: ResolvedParameter[];
  spec: OpenApiSpec | null;
  body?: SampleBody | null;
  acceptedType?: string;
}

export interface RequestSample {
  url: string;
  curl: string;
  bodyText: string | null;
}

export interface JsonToken {
  text: string;
  cls?: string;
}

/** Текст примера для показа: JSON форматируем, остальное отдаём как есть. */
export function formatExampleValue(value: unknown, type = ''): string | null {
  if (value === undefined) return null;
  if (type.toLowerCase().includes('json') || (typeof value === 'object' && value !== null)) {
    try {
      return JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\"'\"'")}'`;
}

/**
 * Значения для path/query/header берутся из примеров OpenAPI — как в форме Try it.
 * Если примера path-параметра нет, оставляем {name}, чтобы пример не выглядел
 * сломанным URL.
 */
export function buildRequestSample(input: RequestSampleInput): RequestSample {
  const pathValues = new Map<string, string>();
  const queryValues: Record<string, string> = {};
  const headers: string[] = [];

  for (const param of input.parameters) {
    const value = input.spec ? parameterExampleValue(param, input.spec) : undefined;
    if (value === undefined) continue;
    if (param.in === 'path') pathValues.set(param.name, value);
    else if (param.in === 'query') queryValues[param.name] = value;
    else if (param.in === 'header') headers.push(`${param.name}: ${value}`);
  }

  const path = input.path.replace(/\{([^}]+)\}/g, (_, name: string) =>
    pathValues.has(name) ? encodeURIComponent(pathValues.get(name)!) : `{${name}}`,
  );
  const pathWithSlash = path.startsWith('/') ? path : `/${path}`;
  const server = (input.serverUrl ?? '').replace(/\/+$/, '');
  const url = `${server}${pathWithSlash}${buildQueryString(queryValues)}`;
  const bodyText = input.body ? formatExampleValue(input.body.value, input.body.type) : null;

  if (input.acceptedType) headers.push(`Accept: ${input.acceptedType}`);
  if (input.body && bodyText !== null && !headers.some(h => h.toLowerCase().startsWith('content-type:'))) {
    headers.push(`Content-Type: ${input.body.type}`);
  }

  const lines = [`curl -X ${input.method} ${shellQuote(url)}`];
  for (const header of headers) lines.push(`-H ${shellQuote(header)}`);
  if (bodyText !== null) lines.push(`-d ${shellQuote(bodyText)}`);

  return {
    url,
    curl: lines.join(` \\\n  `),
    bodyText,
  };
}

const JSON_TOKEN =
  /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}\[\],:])/g;

/** Токены для лёгкой подсветки JSON без отдельной зависимости. */
export function highlightJson(text: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  let last = 0;

  for (const match of text.matchAll(JSON_TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ text: text.slice(last, index) });
    const raw = match[0];
    const cls = match[1]
      ? match[2] ? 'hljs-attr' : 'hljs-string'
      : match[3] ? 'hljs-number' : match[4] ? 'hljs-literal' : undefined;
    tokens.push({ text: raw, ...(cls ? { cls } : {}) });
    last = index + raw.length;
  }
  if (last < text.length) tokens.push({ text: text.slice(last) });
  return tokens;
}
