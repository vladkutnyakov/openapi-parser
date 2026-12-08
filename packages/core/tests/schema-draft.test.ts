import { describe, expect, it } from 'vitest';
import { buildSchemaDraft } from '../src/schema-doc';
import type { OpenApiSpec, SchemaObject } from '../src/openapi-types';

const spec = {
  openapi: '3.0.3',
  components: {
    schemas: {
      RoleDto: { type: 'string', enum: ['ADMIN', 'USER'] },
      GroupDto: { type: 'object', properties: { title: { type: 'string' } } },
      ReadOnlyDto: { type: 'object', readOnly: true, properties: { x: { type: 'string' } } },
      UserCreateDto: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string' },
          email: { type: 'string', format: 'email' },
          roleCodes: { type: 'array', items: { $ref: '#/components/schemas/RoleDto' } },
        },
      },
      NodeDto: {
        type: 'object',
        properties: { name: { type: 'string' }, child: { $ref: '#/components/schemas/NodeDto' } },
      },
    },
  },
} as unknown as OpenApiSpec;

describe('buildSchemaDraft', () => {
  it('строит все поля DTO по порядку спеки, включая необязательные', () => {
    expect(buildSchemaDraft({ $ref: '#/components/schemas/UserCreateDto' }, spec)).toEqual({
      name: '',
      email: '',
      roleCodes: ['ADMIN'],
    });
  });

  it('поле, помеченное readOnly в своей цепочке, не попадает в черновик', () => {
    const draft = buildSchemaDraft(
      {
        type: 'object',
        properties: {
          id: { type: 'integer', readOnly: true },
          name: { type: 'string' },
          hidden: { $ref: '#/components/schemas/ReadOnlyDto' },
        },
      },
      spec,
    );

    expect(draft).toEqual({ name: '' });
  });

  it('рекурсивное поле и неразрешённая ссылка пропускаются, соседи строятся', () => {
    expect(buildSchemaDraft({ $ref: '#/components/schemas/NodeDto' }, spec)).toEqual({ name: '' });

    expect(
      buildSchemaDraft(
        {
          properties: {
            broken: { $ref: '#/components/schemas/Missing' },
            ok: { type: 'string' },
          },
        },
        spec,
      ),
    ).toEqual({ ok: '' });
  });

  it('две ссылки на один DTO раскрываются независимо', () => {
    const draft = buildSchemaDraft(
      {
        type: 'object',
        properties: {
          first: { $ref: '#/components/schemas/GroupDto' },
          second: { $ref: '#/components/schemas/GroupDto' },
        },
      },
      spec,
    );

    expect(draft).toEqual({ first: { title: '' }, second: { title: '' } });
  });

  it('внешняя, пустая и `#`-ссылка не разыменовываются', () => {
    expect(buildSchemaDraft({ $ref: '#' }, spec)).toBeUndefined();
    expect(buildSchemaDraft({ $ref: '' }, spec)).toBeUndefined();
    expect(buildSchemaDraft({ $ref: 'other.json#/components/schemas/UserCreateDto' }, spec)).toBeUndefined();
  });

  it('явные значения важнее формы и сохраняют null, false, 0 и пустую строку', () => {
    expect(buildSchemaDraft({ const: null, default: 'x' }, spec)).toBe(null);
    expect(buildSchemaDraft({ example: false }, spec)).toBe(false);
    expect(buildSchemaDraft({ examples: [0, 1] }, spec)).toBe(0);
    expect(buildSchemaDraft({ default: '' }, spec)).toBe('');
    expect(buildSchemaDraft({ enum: [null, 'a'] }, spec)).toBe(null);
  });

  it('булевы схемы: true даёт null, false — «строить нечего»', () => {
    expect(buildSchemaDraft(true, spec)).toBe(null);
    expect(buildSchemaDraft(false, spec)).toBeUndefined();
  });

  it('массив берёт один элемент из items, а без строящегося items даёт пустой массив', () => {
    expect(buildSchemaDraft({ type: 'array', items: { type: 'integer' } }, spec)).toEqual([0]);
    expect(buildSchemaDraft({ type: 'array', items: { $ref: '#/components/schemas/Missing' } }, spec)).toEqual([]);
    expect(buildSchemaDraft({ type: 'array' }, spec)).toEqual([]);
  });

  it('additionalProperties ключей не придумывает', () => {
    expect(buildSchemaDraft({ type: 'object', additionalProperties: { type: 'string' } }, spec)).toEqual({});
    expect(buildSchemaDraft({ additionalProperties: true }, spec)).toEqual({});
  });

  it('oneOf берёт первую строящуюся ветку, anyOf — только если в oneOf нечего взять', () => {
    expect(
      buildSchemaDraft(
        { oneOf: [{ $ref: '#/components/schemas/Missing' }, { type: 'integer' }, { type: 'string' }] },
        spec,
      ),
    ).toBe(0);
    expect(
      buildSchemaDraft(
        { oneOf: [{ $ref: '#/components/schemas/Missing' }], anyOf: [{ type: 'boolean' }] },
        spec,
      ),
    ).toBe(false);
  });

  it('allOf сливается по порядку, затем накладываются свои поля', () => {
    expect(
      buildSchemaDraft(
        {
          allOf: [
            { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' } } },
            { type: 'object', properties: { name: { example: 'over' } } },
          ],
          properties: { id: { type: 'string' }, extra: { type: 'boolean' } },
        },
        spec,
      ),
    ).toEqual({ id: '', name: 'over', extra: false });
  });

  it('если композиции есть, но ни одна ветка не строится — черновика нет', () => {
    expect(buildSchemaDraft({ allOf: [{ $ref: '#/components/schemas/Missing' }] }, spec)).toBeUndefined();
  });

  it('неизвестный тип без формы даёт null', () => {
    expect(buildSchemaDraft({ type: 'file' }, spec)).toBe(null);
  });

  it('`__proto__` остаётся обычным именем поля', () => {
    const properties = JSON.parse('{"__proto__": {"type": "string"}, "safe": {"type": "integer"}}');
    const draft = buildSchemaDraft({ type: 'object', properties } as SchemaObject, spec);

    expect(JSON.stringify(draft)).toBe('{"__proto__":"","safe":0}');
  });
});
