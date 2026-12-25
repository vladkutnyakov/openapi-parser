import { buildEndpointIndex, type EndpointEntry } from './endpoint-index';
import { generateBlocks, stripComments, type GeneratedBlock } from './generator';
import type { GeneratorHooks, TypeKind } from './hooks';
import type { OpenApiSpec } from './openapi-types';
import { parseTsType } from './ts-parser';
import { diffLines, type DiffLine } from './type-diff';

export type SpecChangeStatus = 'added' | 'removed' | 'changed';

export interface SpecBlockDiff {
  name: string;
  kind?: TypeKind;
  status: SpecChangeStatus;
  lines: DiffLine[];
}

export interface SpecEndpointDiff {
  id: string;
  method: string;
  path: string;
  status: SpecChangeStatus;
  /** Только изменившиеся блоки; у добавленного/удалённого эндпоинта — все его типы */
  blocks: SpecBlockDiff[];
}

export interface SpecDiff {
  endpoints: SpecEndpointDiff[];
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  hasChanges: boolean;
}

/**
 * Сравнение двух версий спеки по сгенерированным TS-типам.
 *
 * Эндпоинты сопоставляются по `method path`, блоки внутри — по имени типа.
 * Сравнение семантическое, как в type-diff: комментарии (описания из спеки),
 * порядок полей и форматирование отличием не считаются. Поэтому изменение
 * одной лишь `description` не попадает в diff.
 */
export function diffSpecs(
  oldSpec: OpenApiSpec,
  newSpec: OpenApiSpec,
  hooks: GeneratorHooks = {},
): SpecDiff {
  const oldIndex = buildEndpointIndex(oldSpec);
  const newIndex = buildEndpointIndex(newSpec);
  const oldById = new Map(oldIndex.map((e) => [e.id, e]));
  const newById = new Map(newIndex.map((e) => [e.id, e]));

  const endpoints: SpecEndpointDiff[] = [];
  let unchanged = 0;

  // Порядок задаёт новая версия; удалённые эндпоинты пойдут следом.
  for (const entry of newIndex) {
    const before = oldById.get(entry.id);
    if (!before) {
      endpoints.push({
        id: entry.id,
        method: entry.method,
        path: entry.path,
        status: 'added',
        blocks: wholeBlocks(newSpec, entry, hooks, 'added'),
      });
      continue;
    }
    const blocks = changedBlocks(oldSpec, before, newSpec, entry, hooks);
    if (!blocks.length) {
      unchanged++;
      continue;
    }
    endpoints.push({
      id: entry.id,
      method: entry.method,
      path: entry.path,
      status: 'changed',
      blocks,
    });
  }
  for (const entry of oldIndex) {
    if (newById.has(entry.id)) continue;
    endpoints.push({
      id: entry.id,
      method: entry.method,
      path: entry.path,
      status: 'removed',
      blocks: wholeBlocks(oldSpec, entry, hooks, 'removed'),
    });
  }

  let added = 0;
  let removed = 0;
  let changed = 0;
  for (const e of endpoints) {
    if (e.status === 'added') added++;
    else if (e.status === 'removed') removed++;
    else changed++;
  }

  return { endpoints, added, removed, changed, unchanged, hasChanges: endpoints.length > 0 };
}

function namedBlocks(spec: OpenApiSpec, entry: EndpointEntry, hooks: GeneratorHooks): Map<string, GeneratedBlock> {
  const map = new Map<string, GeneratedBlock>();
  for (const block of generateBlocks(spec, entry, hooks)) {
    // Заголовок эндпоинта и ответ без тела несут только метаданные — сравнивать нечего.
    if (block.name && block.code) map.set(block.name, block);
  }
  return map;
}

function wholeBlocks(
  spec: OpenApiSpec,
  entry: EndpointEntry,
  hooks: GeneratorHooks,
  status: 'added' | 'removed',
): SpecBlockDiff[] {
  const lineKind = status === 'added' ? 'add' : 'del';
  return [...namedBlocks(spec, entry, hooks).values()].map((block) => ({
    name: block.name!,
    kind: block.kind,
    status,
    lines: codeLines(block.code).map((text) => ({ kind: lineKind, text })),
  }));
}

function changedBlocks(
  oldSpec: OpenApiSpec,
  oldEntry: EndpointEntry,
  newSpec: OpenApiSpec,
  newEntry: EndpointEntry,
  hooks: GeneratorHooks,
): SpecBlockDiff[] {
  const before = namedBlocks(oldSpec, oldEntry, hooks);
  const after = namedBlocks(newSpec, newEntry, hooks);
  // Сначала в порядке новой версии, затем типы, которых в ней уже нет.
  const order = [...after.keys(), ...[...before.keys()].filter((name) => !after.has(name))];
  const changes: SpecBlockDiff[] = [];

  for (const name of order) {
    const a = before.get(name);
    const b = after.get(name);
    if (a && !b) {
      changes.push({
        name,
        kind: a.kind,
        status: 'removed',
        lines: codeLines(a.code).map((text) => ({ kind: 'del', text })),
      });
    } else if (!a && b) {
      changes.push({
        name,
        kind: b.kind,
        status: 'added',
        lines: codeLines(b.code).map((text) => ({ kind: 'add', text })),
      });
    } else if (a && b) {
      const lines = blockDiffLines(a, b);
      if (lines.some((line) => line.kind !== 'context')) {
        changes.push({ name, kind: b.kind, status: 'changed', lines });
      }
    }
  }
  return changes;
}

/** Старое — `del`, новое — `add`: та же сторона, что у type-diff. */
function blockDiffLines(before: GeneratedBlock, after: GeneratedBlock): DiffLine[] {
  const oldParsed = parseTsType(before.code);
  const newParsed = parseTsType(after.code);
  if (oldParsed && newParsed) return diffLines(newParsed, oldParsed);

  // Запасной путь, если генератор выдал нечто, что парсер не разобрал.
  const oldLines = codeLines(before.code);
  const newLines = codeLines(after.code);
  if (oldLines.join('\n') === newLines.join('\n')) {
    return oldLines.map((text) => ({ kind: 'context' as const, text }));
  }
  return [
    ...oldLines.map((text) => ({ kind: 'del' as const, text })),
    ...newLines.map((text) => ({ kind: 'add' as const, text })),
  ];
}

function codeLines(code: string): string[] {
  return stripComments(code)
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}
