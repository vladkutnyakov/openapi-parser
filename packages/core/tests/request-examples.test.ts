import { describe, expect, it } from 'vitest';
import { parameterExampleValue, mediaExampleValue } from '../src/request-examples';
import type { ResolvedParameter } from '../src/parameters';
import type { ExampleObject, MediaTypeObject, OpenApiSpec } from '../src/openapi-types';

const spec: OpenApiSpec = {
  openapi: '3.0.3',
  components: {
    examples: {
      Named: { value: 'from-component' },
    },
    schemas: {
      Status: { type: 'string', enum: ['ACTIVE', 'BLOCKED'] },
    },
  },
};

function param(extra: Partial<ResolvedParameter>): ResolvedParameter {
  return { name: 'q', in: 'query', required: false, ...extra };
}

describe('parameterExampleValue', () => {
  it('берёт example параметра, включая falsy-значения', () => {
    expect(parameterExampleValue(param({ example: 'hello' }), spec)).toBe('hello');
    expect(parameterExampleValue(param({ example: 0 }), spec)).toBe('0');
    expect(parameterExampleValue(param({ example: false }), spec)).toBe('false');
  });

  it('берёт первый непустой examples с разрешением $ref', () => {
    expect(
      parameterExampleValue(
        param({ examples: { first: { externalValue: 'http://x' }, second: { value: 42 } } }),
        spec,
      ),
    ).toBe('42');
    expect(parameterExampleValue(param({ examples: { ref: { $ref: '#/components/examples/Named' } } }), spec)).toBe(
      'from-component',
    );
  });

  it('объект и массив сериализуются в JSON, сырой литерал не ломает разбор', () => {
    const raw = { id: 1 } as unknown as ExampleObject;
    expect(parameterExampleValue(param({ examples: { raw } }), spec)).toBe('{"id":1}');
    expect(parameterExampleValue(param({ example: [1, 2] }), spec)).toBe('[1,2]');
  });

  it('падает на схему: const, example, examples[0], default, enum[0], $ref', () => {
    expect(parameterExampleValue(param({ schema: { const: 'c' } }), spec)).toBe('c');
    expect(parameterExampleValue(param({ schema: { example: 'e' } }), spec)).toBe('e');
    expect(parameterExampleValue(param({ schema: { examples: ['ex'] } }), spec)).toBe('ex');
    expect(parameterExampleValue(param({ schema: { default: 7 } }), spec)).toBe('7');
    expect(parameterExampleValue(param({ schema: { enum: ['A', 'B'] } }), spec)).toBe('A');
    expect(parameterExampleValue(param({ schema: { $ref: '#/components/schemas/Status' } }), spec)).toBe('ACTIVE');
  });

  it('пример параметра важнее примера схемы', () => {
    expect(parameterExampleValue(param({ example: 'p', schema: { example: 's' } }), spec)).toBe('p');
  });

  it('без примеров значение не выдумывает', () => {
    expect(parameterExampleValue(param({ schema: { type: 'string' } }), spec)).toBeUndefined();
    expect(parameterExampleValue(param({}), spec)).toBeUndefined();
  });
});

describe('mediaExampleValue', () => {
  it('example медиатипа важнее схемы', () => {
    const media: MediaTypeObject = { example: { name: 'A' }, schema: { example: { name: 'B' } } };
    expect(mediaExampleValue(media, spec)).toEqual({ name: 'A' });
  });

  it('берёт examples с разрешением $ref и пропускает externalValue без value', () => {
    expect(
      mediaExampleValue({ examples: { a: { externalValue: 'http://x' }, b: { value: { x: 1 } } } }, spec),
    ).toEqual({ x: 1 });
    expect(mediaExampleValue({ examples: { ref: { $ref: '#/components/examples/Named' } } }, spec)).toBe(
      'from-component',
    );
  });

  it('без example/examples строит черновик по схеме', () => {
    expect(
      mediaExampleValue(
        { schema: { type: 'object', properties: { id: { example: 5 } }, required: ['id'] } },
        spec,
      ),
    ).toEqual({ id: 5 });
  });

  it('media.example работает даже без схемы; пустой медиатип → undefined', () => {
    expect(mediaExampleValue({ example: [1, 2] }, spec)).toEqual([1, 2]);
    expect(mediaExampleValue({}, spec)).toBeUndefined();
    expect(mediaExampleValue(undefined, spec)).toBeUndefined();
  });
});
