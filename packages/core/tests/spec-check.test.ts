import { describe, expect, it } from 'vitest';
import sampleSpec from './fixtures/sample-spec.json';
import { buildEndpointIndex } from '../src/endpoint-index';
import { generateBlocks, generateForEndpoint } from '../src/generator';
import type { OpenApiSpec } from '../src/openapi-types';
import { checkTypesAgainstSpec } from '../src/spec-check';
import { parseTsTypes } from '../src/ts-parser';

const spec = sampleSpec as unknown as OpenApiSpec;
const entry = buildEndpointIndex(spec).find((e) => e.id === 'get /users/{id}')!;
const code = generateForEndpoint(spec, entry);

function block(name: string): string {
  return generateBlocks(spec, entry).find((b) => b.name === name)!.code;
}

describe('parseTsTypes', () => {
  it('разбирает несколько объявлений верхнего уровня и не путает вложенные скобки', () => {
    const types = parseTsTypes(`
      // комментарий с interface FakeDto {
      /** JSDoc */
      export interface A {
        nested: { x: number; y: string };
      }
      export type B = 'X' | 'Y';
      export type C = {
        items: A[]
      };
    `);
    expect(types.map((t) => t.name)).toEqual(['A', 'B', 'C']);
    expect(types[0].fields.get('nested')).toBeDefined();
  });

  it('без типов возвращает пустой список', () => {
    expect(parseTsTypes('const x = 1;\n// type Nope = string')).toEqual([]);
  });
});

describe('checkTypesAgainstSpec', () => {
  it('совпадающий файл проходит без изменений', () => {
    const result = checkTypesAgainstSpec(spec, code);

    expect(result.hasChanges).toBe(false);
    expect(result.changed).toBe(0);
    expect(result.notFound).toBe(0);
    expect(result.unchanged).toBe(result.types.length);
    expect(result.types.map((t) => t.name)).toContain('UserResponseDto');
  });

  it('замечает изменённый тип поля', () => {
    const result = checkTypesAgainstSpec(spec, code.replace('createdAt?: string;', 'createdAt?: number;'));

    expect(result.hasChanges).toBe(true);
    const dto = result.types.find((t) => t.name === 'UserResponseDto')!;
    expect(dto.status).toBe('changed');
    expect(dto.diffs).toContainEqual(
      expect.objectContaining({ field: 'createdAt', kind: 'type-mismatch' }),
    );
  });

  it('замечает пропавшее поле и лишнее поле', () => {
    const missing = checkTypesAgainstSpec(spec, code.replace(/^\s*createdAt\?: string;\n/m, ''));
    expect(missing.types.find((t) => t.name === 'UserResponseDto')!.diffs).toContainEqual(
      expect.objectContaining({ field: 'createdAt', kind: 'missing' }),
    );

    const extra = checkTypesAgainstSpec(
      spec,
      code.replace('createdAt?: string;', 'createdAt?: string;\n  legacy: boolean;'),
    );
    expect(extra.types.find((t) => t.name === 'UserResponseDto')!.diffs).toContainEqual(
      expect.objectContaining({ field: 'legacy', kind: 'extra' }),
    );
  });

  it('замечает смену необязательности поля', () => {
    const result = checkTypesAgainstSpec(spec, code.replace('createdAt?: string;', 'createdAt: string;'));

    expect(result.hasChanges).toBe(true);
    expect(result.types.find((t) => t.name === 'UserResponseDto')!.diffs).toContainEqual(
      expect.objectContaining({ field: 'createdAt', kind: 'optionality' }),
    );
  });

  it('замечает изменение enum-алиаса', () => {
    const result = checkTypesAgainstSpec(
      spec,
      code.replace("export type UserStatus = 'ACTIVE' | 'BLOCKED' | 'DELETED';", "export type UserStatus = 'ACTIVE' | 'NEW';"),
    );

    expect(result.hasChanges).toBe(true);
    const alias = result.types.find((t) => t.name === 'UserStatus')!;
    expect(alias.status).toBe('changed');
    expect(alias.diffs[0]).toEqual(expect.objectContaining({ kind: 'type-mismatch' }));
  });

  it('неизвестный спеке тип — не найдено, а не совпадение', () => {
    const result = checkTypesAgainstSpec(spec, `${code}\nexport interface LocalOnlyDto {\n  id: string;\n}`);

    expect(result.hasChanges).toBe(true);
    expect(result.notFound).toBe(1);
    expect(result.types.find((t) => t.name === 'LocalOnlyDto')!.status).toBe('not-found');
  });

  it('проверяет только типы из файла', () => {
    const result = checkTypesAgainstSpec(spec, block('RoleDto'));

    expect(result.types.map((t) => t.name)).toEqual(['RoleDto']);
    expect(result.hasChanges).toBe(false);
  });

  it('применяет пользовательские хуки к сгенерированному типу', () => {
    const hooks = {
      field: (f: { indent: string; safeKey: string; required: boolean; key: string; type: string }) =>
        `${f.indent}${f.safeKey}${f.required ? '' : '?'}: ${f.key === 'createdAt' ? 'number' : f.type}${f.required ? '' : ' | null'};`,
    };

    // файл сгенерирован без хуков, а спека с хуками — поле должно разойтись
    const result = checkTypesAgainstSpec(spec, code, hooks);
    expect(result.hasChanges).toBe(true);
    expect(result.types.find((t) => t.name === 'UserResponseDto')!.diffs).toContainEqual(
      expect.objectContaining({ field: 'createdAt', kind: 'type-mismatch' }),
    );

    // файл под те же хуки — совпадение
    const matching = generateForEndpoint(spec, entry, hooks);
    expect(checkTypesAgainstSpec(spec, matching, hooks).hasChanges).toBe(false);
  });

  it('пустой файл даёт пустой результат без падения', () => {
    const result = checkTypesAgainstSpec(spec, '');
    expect(result.types).toEqual([]);
    expect(result.hasChanges).toBe(false);
  });
});
