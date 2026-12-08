import { describe, expect, it } from 'vitest';
import { schemaSummary } from '../src/schema-summary';
import type { OpenApiSpec } from '../src/openapi-types';

const spec = {
  openapi: '3.0.3',
  components: {
    schemas: {
      UserDto: { type: 'object' },
      TaskDto: { type: 'object' },
      SelfRef: { $ref: '#/components/schemas/SelfRef' },
    },
  },
} as OpenApiSpec;

describe('schemaSummary', () => {
  it('без схемы — unknown', () => {
    expect(schemaSummary(undefined, spec)).toBe('unknown');
  });

  it('примитив с форматом', () => {
    expect(schemaSummary({ type: 'integer', format: 'int64' }, spec)).toBe('integer (int64)');
  });

  it('$ref даёт имя DTO', () => {
    expect(schemaSummary({ $ref: '#/components/schemas/UserDto' }, spec)).toBe('UserDto');
  });

  it('массив ссылок', () => {
    expect(schemaSummary({ type: 'array', items: { $ref: '#/components/schemas/TaskDto' } }, spec)).toBe(
      'TaskDto[]',
    );
  });

  it('enum — union литералов', () => {
    expect(schemaSummary({ type: 'string', enum: ['active', 'blocked'] }, spec)).toBe(
      "'active' | 'blocked'",
    );
  });

  it('nullable добавляет | null', () => {
    expect(schemaSummary({ type: 'string', nullable: true }, spec)).toBe('string | null');
  });

  it('allOf — пересечение', () => {
    expect(
      schemaSummary(
        { allOf: [{ $ref: '#/components/schemas/UserDto' }, { $ref: '#/components/schemas/TaskDto' }] },
        spec,
      ),
    ).toBe('UserDto & TaskDto');
  });

  it('циклическая ссылка не зацикливается', () => {
    // схема-ссылка на себя отдаётся именем: глубже рекурсия не идёт
    expect(schemaSummary({ $ref: '#/components/schemas/SelfRef' }, spec)).toBe('SelfRef');
    // а ссылка вне components/schemas разрешается, поэтому её цикл упирается в предел глубины
    const cyclic = { openapi: '3.0.3', components: { x: { $ref: '#/components/x' } } } as OpenApiSpec;
    expect(schemaSummary({ $ref: '#/components/x' }, cyclic)).toBe('unknown');
  });

  it('additionalProperties без type — Record', () => {
    expect(schemaSummary({ additionalProperties: { type: 'string' } }, spec)).toBe('Record<string, string>');
  });
});
