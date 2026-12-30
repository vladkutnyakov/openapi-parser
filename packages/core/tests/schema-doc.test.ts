import { describe, expect, it } from 'vitest';
import { describeSchemaNode, resolveDocumentedObject } from '../src/schema-doc';
import type { OpenApiSpec, ResponseObject, SchemaObject } from '../src/openapi-types';

const spec = {
  openapi: '3.0.3',
  components: {
    schemas: {
      UserStatus: { type: 'string', enum: ['ACTIVE', 'BLOCKED'] },
      UserDto: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'integer', format: 'int64' }, name: { type: 'string' } },
      },
      ManagerDto: { allOf: [{ $ref: '#/components/schemas/UserDto' }] },
      Count: 5,
      NodeA: {
        type: 'object',
        properties: { x: { type: 'string' } },
        allOf: [{ $ref: '#/components/schemas/NodeB' }],
      },
      NodeB: { allOf: [{ $ref: '#/components/schemas/NodeA' }] },
      Missing: undefined,
    },
  },
} as unknown as OpenApiSpec;

describe('describeSchemaNode', () => {
  it('поля идут в порядке спеки, обязательность — по required этого объекта', () => {
    const node = describeSchemaNode(
      {
        type: 'object',
        required: ['name'],
        properties: { name: { type: 'string' }, age: { type: 'integer' } },
      },
      spec,
    );

    expect(node.children.map((child) => [child.name, child.required])).toEqual([
      ['name', true],
      ['age', false],
    ]);
    // required чужого объекта на ребёнка не переносится
    const child = describeSchemaNode(node.children[1]!.schema, spec, node.ancestors);
    expect(child.label).toBe('integer');
  });

  it('ссылка на строковый enum показывает и имя DTO, и значения', () => {
    const node = describeSchemaNode({ $ref: '#/components/schemas/UserStatus' }, spec);
    expect(node.label).toBe("UserStatus · 'ACTIVE' | 'BLOCKED'");
    expect(describeSchemaNode({ $ref: '#/components/schemas/UserDto' }, spec).label).toBe('UserDto');
    expect(node.issue).toBeUndefined();
    expect(node.children).toEqual([]);
  });

  it('объект без типа даёт подпись object, nullable дописан один раз', () => {
    expect(describeSchemaNode({ properties: {} }, spec).label).toBe('object');
    expect(describeSchemaNode({ type: 'string', nullable: true }, spec).label).toBe('string | null');
    expect(describeSchemaNode({ type: ['string', 'null'], nullable: true }, spec).label).toBe('string | null');
    expect(describeSchemaNode(true, spec).label).toBe('true');
  });

  it('один DTO в соседних ветках раскрывается дважды, обратная ссылка — лист recursive', () => {
    const root = describeSchemaNode(
      { allOf: [{ $ref: '#/components/schemas/NodeA' }, { $ref: '#/components/schemas/NodeA' }] },
      spec,
    );
    expect(root.children.map((child) => child.index)).toEqual([0, 1]);

    for (const branch of root.children) {
      const dto = describeSchemaNode(branch.schema, spec, root.ancestors);
      expect(dto.children.some((child) => child.name === 'x')).toBe(true);
    }

    const a = describeSchemaNode(root.children[0]!.schema, spec, root.ancestors);
    const b = describeSchemaNode(a.children[1]!.schema, spec, a.ancestors);
    const back = describeSchemaNode(b.children[0]!.schema, spec, b.ancestors);

    expect(back.issue).toBe('recursive');
    expect(back.label).toBe('NodeA');
    expect(back.children).toEqual([]);
  });

  it('items с false, additionalProperties: true и ветки oneOf/anyOf не теряются', () => {
    expect(describeSchemaNode({ type: 'array', items: false } as unknown as SchemaObject, spec).children).toEqual([
      { kind: 'items', schema: false },
    ]);
    expect(describeSchemaNode({ additionalProperties: true }, spec).children).toEqual([
      { kind: 'additionalProperties', schema: true },
    ]);
    expect(
      describeSchemaNode({ oneOf: [{ type: 'string' }], anyOf: [{ type: 'number' }] }, spec).children.map(
        (child) => [child.kind, child.index],
      ),
    ).toEqual([
      ['oneOf', 0],
      ['anyOf', 0],
    ]);
    // некорректные контейнеры пропускаются, а не роняют обход
    expect(
      describeSchemaNode(
        { properties: [], required: 'name', items: 'string', allOf: {} } as unknown as SchemaObject,
        spec,
      ).children,
    ).toEqual([]);
  });

  it('описание берётся у исходного узла, иначе у разрешённой цели', () => {
    const withDescription = {
      openapi: '3.0.3',
      components: { schemas: { Task: { type: 'object', description: 'Задача' } } },
    } as OpenApiSpec;
    const target = describeSchemaNode({ $ref: '#/components/schemas/Task' }, withDescription);
    expect(target.description).toBe('Задача');

    const own = describeSchemaNode(
      { $ref: '#/components/schemas/Task', description: 'Поле' } as SchemaObject,
      withDescription,
    );
    expect(own.description).toBe('Поле');
  });

  it('отсутствующий, внешний и не-объектный $ref — листья unresolved', () => {
    const missing = describeSchemaNode({ $ref: '#/components/schemas/Missing' }, spec);
    expect(missing).toMatchObject({ issue: 'unresolved', label: 'Missing', children: [] });

    const external = describeSchemaNode({ $ref: 'other.yaml#/User' }, spec);
    expect(external).toMatchObject({ issue: 'unresolved', label: 'other.yaml#/User' });

    expect(describeSchemaNode({ $ref: '#/components/schemas/Count' }, spec).issue).toBe('unresolved');
    expect(describeSchemaNode({ $ref: '#/components/schemas/UserDto' }, spec).issue).toBeUndefined();
  });

  it('ограничения схемы, default, example и readOnly попадают в узел', () => {
    const node = describeSchemaNode(
      {
        type: 'number',
        minimum: 0,
        maximum: 100,
        multipleOf: 5,
        minLength: 1,
        maxLength: 5,
        pattern: '^x$',
        minItems: 1,
        maxItems: 3,
        uniqueItems: true,
        default: 1,
        example: 42,
        readOnly: true,
      },
      spec,
    );

    expect(node.constraints).toEqual([
      { kind: 'minimum', value: 0 },
      { kind: 'maximum', value: 100 },
      { kind: 'multipleOf', value: 5 },
      { kind: 'minLength', value: 1 },
      { kind: 'maxLength', value: 5 },
      { kind: 'minItems', value: 1 },
      { kind: 'maxItems', value: 3 },
      { kind: 'pattern', value: '^x$' },
      { kind: 'uniqueItems' },
    ]);
    expect(node.default).toBe(1);
    expect(node.example).toBe(42);
    expect(node.readOnly).toBe(true);
  });

  it('exclusiveMinimum/Maximum в 3.0 и 3.1 дают одну границу без дубля minimum/maximum', () => {
    expect(describeSchemaNode({ minimum: 0, exclusiveMinimum: true }, spec).constraints).toEqual([
      { kind: 'exclusiveMinimum', value: 0 },
    ]);
    expect(describeSchemaNode({ exclusiveMinimum: 0 }, spec).constraints).toEqual([
      { kind: 'exclusiveMinimum', value: 0 },
    ]);
    expect(describeSchemaNode({ maximum: 10, exclusiveMaximum: true }, spec).constraints).toEqual([
      { kind: 'exclusiveMaximum', value: 10 },
    ]);
    expect(describeSchemaNode({ exclusiveMaximum: 10 }, spec).constraints).toEqual([
      { kind: 'exclusiveMaximum', value: 10 },
    ]);
  });

  it('ограничения и пример берутся из разрешённой цели $ref, examples[0] тоже работает', () => {
    const metaSpec = {
      openapi: '3.0.3',
      components: {
        schemas: { Code: { type: 'string', pattern: '^[A-Z]+$', examples: ['ABC'] } },
      },
    } as OpenApiSpec;

    const node = describeSchemaNode({ $ref: '#/components/schemas/Code' }, metaSpec);
    expect(node.constraints).toEqual([{ kind: 'pattern', value: '^[A-Z]+$' }]);
    expect(node.example).toBe('ABC');
  });
});

describe('resolveDocumentedObject', () => {
  const withWrappers = {
    openapi: '3.1.0',
    components: {
      requestBodies: {
        Chain: { $ref: '#/components/requestBodies/Real' },
        Real: { required: true, content: {} },
        Loop: { $ref: '#/components/requestBodies/Loop' },
      },
      responses: { Ok: { description: 'OK' } },
    },
  } as unknown as OpenApiSpec;

  it('цепочка ссылок возвращает конечный объект', () => {
    const resolved = resolveDocumentedObject({ $ref: '#/components/requestBodies/Chain' }, withWrappers);
    expect(resolved).toEqual({ required: true, content: {} });
  });

  it('объект без ссылки возвращается как есть', () => {
    const response: ResponseObject = { description: 'OK' };
    expect(resolveDocumentedObject(response, withWrappers)).toBe(response);
  });

  it('циклическая, отсутствующая ссылка и пустое значение — undefined', () => {
    expect(resolveDocumentedObject({ $ref: '#/components/requestBodies/Loop' }, withWrappers)).toBeUndefined();
    expect(resolveDocumentedObject({ $ref: '#/components/requestBodies/Nope' }, withWrappers)).toBeUndefined();
    expect(resolveDocumentedObject(undefined, withWrappers)).toBeUndefined();
  });
});
