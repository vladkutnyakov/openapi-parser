import type { OpenApiSpec, RequestFile } from '@vladkutnyakov/qapi-core';
import type { HostRequestResult } from '@vladkutnyakov/qapi-plugin-sdk';

/** Последнее состояние Try it для эндпоинта: живёт в памяти до перезагрузки страницы. */
export interface MultipartDraft {
  name: string;
  kind: 'text' | 'file';
  value: string;
  file?: RequestFile;
}

export interface RequestMemory {
  values: Record<string, string>;
  drafts: Map<string, string>;
  multipart?: Map<string, MultipartDraft[]>;
  contentType: string;
  result: HostRequestResult | null;
}

// Ключ — сама спека: после её обновления старые введённые значения не всплывают.
const store = new WeakMap<OpenApiSpec, Map<string, RequestMemory>>();

export function getRequestMemory(
  spec: OpenApiSpec | null,
  id: string | undefined,
): RequestMemory | undefined {
  if (!spec || !id) return undefined;
  return store.get(spec)?.get(id);
}

export function setRequestMemory(
  spec: OpenApiSpec | null,
  id: string | undefined,
  memory: RequestMemory,
): void {
  if (!spec || !id) return;
  let map = store.get(spec);
  if (!map) {
    map = new Map();
    store.set(spec, map);
  }
  map.set(id, memory);
}
