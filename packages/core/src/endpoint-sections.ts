import type { EndpointEntry } from './endpoint-index';

export interface EndpointSection {
  /** Название секции: первый тег операции или первый сегмент пути, если тега нет. */
  title: string;
  endpoints: EndpointEntry[];
}

/** Тег операции (первый непустой), иначе первый сегмент пути — чтобы список не был одной кучей. */
export function endpointSectionTitle(entry: EndpointEntry): string {
  const tag = entry.tags.map((value) => value.trim()).find(Boolean);
  if (tag) return tag;
  const segment = entry.path.split('/').find(Boolean);
  return segment ?? '/';
}

/**
 * Группировка эндпоинтов в секции. Сначала идут теги в порядке `tagOrder`
 * (из корневого `tags` спеки), затем остальные по алфавиту; порядок внутри
 * секции сохраняется исходный.
 */
export function groupEndpointsBySection(
  endpoints: readonly EndpointEntry[],
  tagOrder: readonly string[] = [],
): EndpointSection[] {
  const groups = new Map<string, EndpointEntry[]>();
  for (const entry of endpoints) {
    const title = endpointSectionTitle(entry);
    const list = groups.get(title);
    if (list) list.push(entry);
    else groups.set(title, [entry]);
  }

  const order = new Map(tagOrder.map((name, index) => [name, index]));
  const titles = [...groups.keys()].sort((a, b) => {
    const ia = order.get(a);
    const ib = order.get(b);
    if (ia !== undefined && ib !== undefined) return ia - ib;
    if (ia !== undefined) return -1;
    if (ib !== undefined) return 1;
    return a.localeCompare(b);
  });

  return titles.map((title) => ({ title, endpoints: groups.get(title)! }));
}
