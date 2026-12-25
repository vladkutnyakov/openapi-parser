import { buildEndpointIndex } from './endpoint-index';
import { generateBlocks } from './generator';
import type { GeneratorHooks } from './hooks';
import type { OpenApiSpec } from './openapi-types';
import { parseTsType, parseTsTypes } from './ts-parser';
import { diffTypes, type FieldDiff } from './type-diff';

export type TypeCheckStatus = 'same' | 'changed' | 'not-found';

export interface CheckedType {
  name: string;
  status: TypeCheckStatus;
  /** Отличия по полям; пуст для not-found и для совпавших типов */
  diffs: FieldDiff[];
}

export interface SpecTypeCheckResult {
  types: CheckedType[];
  unchanged: number;
  changed: number;
  notFound: number;
  hasChanges: boolean;
}

/**
 * Проверка сохранённого TS-файла против спеки: для каждого объявления из файла
 * ищется сгенерированный тип с тем же именем и сравнивается семантически.
 *
 * Сравниваются только типы, которые есть в файле: он может содержать выборку
 * эндпоинтов, а не весь спек. Неизвестное спеке имя — это дрейф (`not-found`).
 */
export function checkTypesAgainstSpec(
  spec: OpenApiSpec,
  tsSource: string,
  hooks: GeneratorHooks = {},
): SpecTypeCheckResult {
  const generated = new Map<string, string>();
  for (const entry of buildEndpointIndex(spec)) {
    for (const block of generateBlocks(spec, entry, hooks)) {
      if (block.name && block.code && !generated.has(block.name)) {
        generated.set(block.name, block.code);
      }
    }
  }

  const types: CheckedType[] = [];
  let unchanged = 0;
  let changed = 0;
  let notFound = 0;

  for (const actual of parseTsTypes(tsSource)) {
    const name = actual.name;
    if (!name) continue;

    const code = generated.get(name);
    if (code === undefined) {
      types.push({ name, status: 'not-found', diffs: [] });
      notFound++;
      continue;
    }

    const expected = parseTsType(code);
    // Генератор обязан отдавать разбираемый TS; неразобранный блок считаем
    // расхождением, а не совпадением — молча пропускать проверку нельзя.
    if (!expected) {
      types.push({ name, status: 'changed', diffs: [] });
      changed++;
      continue;
    }

    const diffs = diffTypes(expected, actual);
    const hasDiff = diffs.some((d) => d.kind !== 'same');
    types.push({ name, status: hasDiff ? 'changed' : 'same', diffs });
    if (hasDiff) changed++;
    else unchanged++;
  }

  return { types, unchanged, changed, notFound, hasChanges: changed + notFound > 0 };
}
