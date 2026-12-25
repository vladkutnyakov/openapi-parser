/** Открытые вкладки эндпоинтов: порядок задаёт порядок вкладок в полосе. */

/**
 * Разбор сохранённого списка вкладок. Битая строка или чужие типы дают пустой
 * список, а не ошибку: вкладки — состояние UI, а не данные.
 */
export function parseOpenTabs(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const ids: string[] = [];
    for (const item of value) {
      if (typeof item === 'string' && item && !ids.includes(item)) ids.push(item);
    }
    return ids;
  } catch {
    return [];
  }
}

export function serializeOpenTabs(ids: readonly string[]): string {
  return JSON.stringify(ids);
}

/** Открыть вкладку: уже открытая остаётся на месте, новая встаёт в конец. */
export function openEndpointTab(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? [...ids] : [...ids, id];
}

/**
 * Закрыть вкладку. Если закрывается активная — активной становится соседняя:
 * справа, если она есть, иначе слева; закрытие последней очищает выбор.
 */
export function closeEndpointTab(
  ids: readonly string[],
  id: string,
  activeId: string,
): { ids: string[]; activeId: string } {
  const index = ids.indexOf(id);
  if (index === -1) return { ids: [...ids], activeId };
  const next = ids.filter((item) => item !== id);
  if (activeId !== id) return { ids: next, activeId };
  return { ids: next, activeId: next[Math.min(index, next.length - 1)] ?? '' };
}

/** Убрать вкладки эндпоинтов, которых нет в загруженной спеке. */
export function pruneEndpointTabs(ids: readonly string[], known: readonly string[]): string[] {
  const available = new Set(known);
  return ids.filter((id) => available.has(id));
}

/** Переставить вкладку: `to` — итоговый индекс в массиве после переноса. */
export function moveEndpointTab(ids: readonly string[], from: number, to: number): string[] {
  if (from < 0 || from >= ids.length || to < 0 || to >= ids.length || from === to) return [...ids];
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
