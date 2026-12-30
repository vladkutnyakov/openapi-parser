import { describe, expect, it } from 'vitest';
import type { OpenApiSpec } from '@vladkutnyakov/qapi-core';
import {
  buildSchemaFieldTree, flattenFieldRows, formatFieldExample, schemaEnumValues, schemaIsComplex,
} from '../src/schema-fields';

const spec: OpenApiSpec = {
  openapi: '3.0.3',
  components: {
    schemas: {
      Status: { type: 'string', enum: ['ACTIVE', 'BLOCKED'] },
      Role: {
        type: 'object',
        properties: { code: { type: 'string' } },
      },
      Node: {
        type: 'object',
        properties: { parent: { $ref: '#/components/schemas/Node' } },
      },
    },
  },
};

describe('schema field tree', () => {
  it('строит поля, обязательность, enum и примеры по пути', () => {
    const tree = buildSchemaFieldTree({
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        status: { $ref: '#/components/schemas/Status' },
        tags: { type: 'array', items: { type: 'string' } },
        role: { $ref: '#/components/schemas/Role' },
      },
    }, spec, { name: 'Mila', status: 'ACTIVE', tags: ['one'], role: { code: 'admin' } });

    expect(tree.rows.map(row => row.name)).toEqual(['name', 'status', 'tags', 'role']);
    expect(tree.rows[0]).toMatchObject({ required: true, type: 'string', example: 'Mila' });
    expect(tree.rows[1]).toMatchObject({ enumValues: ['ACTIVE', 'BLOCKED'], example: 'ACTIVE' });
    expect(tree.rows[2]!.children[0]).toMatchObject({ name: 'items', example: 'one' });
    expect(tree.rows[3]!.children[0]).toMatchObject({ name: 'code', example: 'admin' });
  });

  it('раскрывает вложенные строки только после разворачивания родителя', () => {
    const tree = buildSchemaFieldTree({
      type: 'object',
      properties: { role: { type: 'object', properties: { code: { type: 'string' } } } },
    }, spec);
    expect(flattenFieldRows(tree.rows, new Set()).map(item => item.row.name)).toEqual(['role']);
    expect(flattenFieldRows(tree.rows, new Set(['0'])).map(item => [item.row.name, item.depth])).toEqual([
      ['role', 0],
      ['code', 1],
    ]);
  });

  it('обрывает рекурсивную ссылку и не теряет enum при разрешении ref', () => {
    const tree = buildSchemaFieldTree({ $ref: '#/components/schemas/Node' }, spec);
    const parent = tree.rows[0]!;
    expect(parent.name).toBe('parent');
    expect(parent.issue).toBe('recursive');
    expect(schemaEnumValues({ $ref: '#/components/schemas/Status' }, spec)).toEqual(['ACTIVE', 'BLOCKED']);
    expect(schemaEnumValues({ type: 'string', enum: [1, true, null, 'x', { bad: 1 }] }, spec)).toEqual([
      '1', 'true', 'null', 'x',
    ]);
  });

  it('ветка allOf не дублирует объект в ячейке, но передаёт пример вложенным полям', () => {
    const tree = buildSchemaFieldTree({
      type: 'object',
      properties: {
        merged: {
          type: 'object',
          allOf: [{ type: 'object', properties: { code: { type: 'string' } } }],
        },
      },
    }, spec, { merged: { code: 'A' } });

    const branch = tree.rows[0]!.children[0]!;
    expect(branch.name).toBe('allOf 1');
    expect(branch.example).toBeUndefined();
    expect(branch.children[0]).toMatchObject({ name: 'code', example: 'A' });
  });

  it('ссылкой на компонент помечает строку и не дописывает object к имени', () => {
    const tree = buildSchemaFieldTree({
      type: 'object',
      properties: { role: { $ref: '#/components/schemas/Role' } },
    }, spec);
    expect(tree.rows[0]).toMatchObject({ type: 'Role', schemaName: 'Role' });
  });

  it('показывает примеры только для скаляров', () => {
    expect(formatFieldExample(undefined)).toBeUndefined();
    expect(formatFieldExample('')).toBe('""');
    expect(formatFieldExample({ id: 1 })).toBeUndefined();
    expect(formatFieldExample([1, 2])).toBeUndefined();
    expect(formatFieldExample(false)).toBe('false');
    expect(schemaIsComplex({ type: 'array', items: { type: 'string' } }, spec)).toBe(true);
    expect(schemaIsComplex({ type: 'string' }, spec)).toBe(false);
  });
});
