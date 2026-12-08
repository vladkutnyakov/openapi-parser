import { describe, expect, it } from 'vitest';
import { findTsReferences, type TsReference } from '../src/ts-reference';

/**
 * Ссылка под смещением: в core её больше нет — UI размечает готовые span'ы, а тестам
 * нужен именно вопрос «что лежит под этим смещением».
 */
function findTsReferenceAt(source: string, offset: number): TsReference | undefined {
  return findTsReferences(source).find((r) => r.start <= offset && offset < r.end);
}

/** Смещение внутри первого вхождения подстроки в текст — так тесты не считают индексы руками. */
function at(source: string, needle: string, from = 0): number {
  return source.indexOf(needle, from);
}

describe('findTsReferenceAt', () => {
  it('находит имя в generic и отдаёт точные границы', () => {
    const source = 'export type Wrapper = Record<string, RoleDto[]>;';
    const start = at(source, 'RoleDto');

    expect(findTsReferenceAt(source, start + 3)).toEqual({ name: 'RoleDto', start, end: start + 7 });
  });

  it('имя поля и `?:` ссылкой не считаются, тип после `?:` — считается', () => {
    const source = 'interface $Role { RoleDto?: RoleDto; }';
    const field = at(source, 'RoleDto');
    const type = at(source, 'RoleDto', field + 1);

    expect(findTsReferenceAt(source, field)).toBeUndefined();
    expect(findTsReferenceAt(source, type + 1)).toEqual({ name: 'RoleDto', start: type, end: type + 7 });
  });

  it('имя объявления не ссылка', () => {
    const declaredInterface = 'export interface RoleDto { }';
    expect(findTsReferenceAt(declaredInterface, at(declaredInterface, 'RoleDto'))).toBeUndefined();

    const declaredAlias = 'type RoleDto = string;';
    expect(findTsReferenceAt(declaredAlias, at(declaredAlias, 'RoleDto') + 2)).toBeUndefined();
  });

  it('строки, шаблоны и комментарии непрозрачны', () => {
    const source = '// RoleDto\nconst a = "RoleDto"; type U = RoleDto;';

    expect(findTsReferenceAt(source, at(source, 'RoleDto'))).toBeUndefined();
    expect(findTsReferenceAt(source, at(source, 'RoleDto', 10))).toBeUndefined();
    expect(findTsReferenceAt(source, at(source, 'RoleDto', 30))?.name).toBe('RoleDto');
  });

  it('экранированная кавычка не выпускает из литерала', () => {
    const source = 'type U = "a\\"RoleDto"; type V = RoleDto;';

    expect(findTsReferenceAt(source, at(source, 'RoleDto'))).toBeUndefined();
    expect(findTsReferenceAt(source, at(source, 'RoleDto', 14))).toEqual({
      name: 'RoleDto',
      start: source.lastIndexOf('RoleDto'),
      end: source.length - 1,
    });
  });

  it('части `Namespace.Type` не считаются ссылками', () => {
    const source = 'type U = Namespace.RoleDto;';
    expect(findTsReferenceAt(source, at(source, 'RoleDto'))).toBeUndefined();
    expect(findTsReferenceAt(source, at(source, 'Namespace') + 2)).toBeUndefined();
  });

  it('пробел и граница `end` — не ссылка', () => {
    const source = 'type U = RoleDto;';
    const start = at(source, 'RoleDto');

    expect(findTsReferenceAt(source, start - 1)).toBeUndefined();
    expect(findTsReferenceAt(source, start + 7)).toBeUndefined();
  });

  it('последний символ текста ещё попадает в имя', () => {
    const source = 'type U = RoleDto';
    expect(findTsReferenceAt(source, source.length - 1)).toEqual({
      name: 'RoleDto',
      start: source.length - 7,
      end: source.length,
    });
  });

  it('идентификатор с `$` и смещения за пределами текста', () => {
    const source = 'interface $Role { id: $Role }';
    const usage = at(source, '$Role', 11);

    expect(findTsReferenceAt(source, usage + 1)).toEqual({ name: '$Role', start: usage, end: usage + 5 });
    expect(findTsReferenceAt(source, -1)).toBeUndefined();
    expect(findTsReferenceAt(source, source.length + 40)).toBeUndefined();
  });
});

describe('findTsReferences', () => {
  it('отдаёт ссылки в порядке появления и пропускает объявление и имена полей', () => {
    const source = 'export interface UserDto {\n  role: RoleDto;\n  roles?: RoleDto[];\n}';

    expect(findTsReferences(source).map((reference) => reference.name)).toEqual(['RoleDto', 'RoleDto']);

    const [first] = findTsReferences(source);
    expect(source.slice(first.start, first.end)).toBe('RoleDto');
  });

  it('внешний generic остаётся кандидатом: есть ли цель, решает вызывающий', () => {
    const source = 'export type ListDto = UserDto & Record<string, RoleDto[]>;';

    expect(findTsReferences(source).map((reference) => reference.name)).toEqual([
      'UserDto',
      'Record',
      'RoleDto',
    ]);
  });

  it('комментарии и литералы не размечиваются', () => {
    const source = '// RoleDto\nconst a = "RoleDto"; type U = RoleDto;';
    const commentEnd = source.indexOf('\n');
    const literalStart = source.indexOf('"RoleDto"');
    const literalEnd = literalStart + 9;

    const references = findTsReferences(source);

    expect(references.some((r) => r.start >= 0 && r.start < commentEnd)).toBe(false);
    expect(references.some((r) => r.start >= literalStart && r.start < literalEnd)).toBe(false);
    expect(references.filter((r) => r.name === 'RoleDto')).toEqual([
      { name: 'RoleDto', start: source.lastIndexOf('RoleDto'), end: source.length - 1 },
    ]);
  });

  it('пустой текст и текст без ссылок дают пустой список', () => {
    expect(findTsReferences('')).toEqual([]);
    expect(findTsReferences('interface RoleDto { id: string }')).toEqual([]);
  });
});
