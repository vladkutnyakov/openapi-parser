import { describe, expect, it } from 'vitest';
import { completeJsonBody, formatJsonBody, type JsonCompletion } from '../src/json-body';
import type { OpenApiSpec, SchemaObject } from '../src/openapi-types';

const spec = {
  openapi: '3.0.3',
  components: {
    schemas: {
      MemberDto: { type: 'object', properties: { name: { type: 'string' } } },
      NodeDto: {
        type: 'object',
        properties: { name: { type: 'string' }, child: { $ref: '#/components/schemas/NodeDto' } },
      },
      UserCreateDto: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          email: { type: 'string' },
          roleCodes: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as unknown as OpenApiSpec;

/** Курсор задаётся символом `|` прямо в тексте примера. */
function complete(
  marked: string,
  schema: SchemaObject | boolean | undefined,
): { text: string; result: JsonCompletion | undefined } {
  const cursor = marked.indexOf('|');
  const text = marked.replace('|', '');
  return { text, result: completeJsonBody(text, cursor, schema, spec) };
}

function apply(text: string, result: JsonCompletion | undefined, index = 0): string {
  if (!result) throw new Error('подсказок нет');
  const item = result.items[index];
  return text.slice(0, result.start) + item.text + text.slice(result.end);
}

describe('formatJsonBody', () => {
  it('расставляет отступы, не трогая лексемы: числа, повтор ключа, escape и пустой массив', () => {
    expect(formatJsonBody('{"n":9007199254740993,"n":1e+20,"s":"a\\tb","a":[]}')).toBe(
      '{\n  "n": 9007199254740993,\n  "n": 1e+20,\n  "s": "a\\tb",\n  "a": []\n}',
    );
  });

  it('невалидный ввод не форматирует, пустой — возвращает как есть', () => {
    expect(formatJsonBody('{"a":}')).toBeUndefined();
    expect(formatJsonBody('')).toBe('');
    expect(formatJsonBody('  \n')).toBe('  \n');
  });
});

describe('completeJsonBody: имена полей', () => {
  const create = { $ref: '#/components/schemas/UserCreateDto' };

  it('предлагает недостающее поле и вставляет его с двоеточием', () => {
    const { text, result } = complete('{"name":"Ada", em|}', create);
    expect(result?.items.map((item) => item.label)).toEqual(['email']);
    expect(apply(text, result)).toBe('{"name":"Ada", "email": }');
  });

  it('не вставляет поле перед уже стоящим ключом без разделителя', () => {
    expect(complete('{ | "email":"a"}', create).result).toBeUndefined();
  });

  it('не предлагает ключ, который уже есть справа от курсора', () => {
    expect(complete('{ "em|ail":"a", "email":"b"}', create).result).toBeUndefined();
  });

  it('не предлагает замену без изменения текста', () => {
    const schema = { type: 'object', properties: { status: { type: 'string' } } };
    expect(complete('{"sta|tus":"a"}', schema).result).toBeUndefined();
    const { text, result } = complete('{"sta|t":"a"}', schema);
    expect(apply(text, result)).toBe('{"status":"a"}');
  });

  it('идёт по items и композиции DTO, а за пределами элемента массива молчит', () => {
    const schema = {
      type: 'object',
      properties: {
        members: { type: 'array', items: { allOf: [{ $ref: '#/components/schemas/MemberDto' }] } },
      },
    };
    const inside = complete('{"members":[{"na|"}]}', schema);
    expect(inside.result?.items.map((item) => item.label)).toEqual(['name']);
    expect(apply(inside.text, inside.result)).toBe('{"members":[{"name": }]}');
    expect(complete('{"na|"}', schema).result).toBeUndefined();
  });

  it('возвращает поля рекурсивного DTO на следующем участке пути', () => {
    const { result } = complete('{"child":{|}}', { $ref: '#/components/schemas/NodeDto' });
    expect(result?.items.map((item) => item.label)).toEqual(['name', 'child']);
  });

  it('не предлагает readOnly, не-объектную и неразрешимую схему', () => {
    const schema = {
      type: 'object',
      properties: { id: { type: 'string', readOnly: true }, name: { type: 'string' } },
    };
    expect(complete('{|}', schema).result?.items.map((item) => item.label)).toEqual(['name']);
    expect(complete('{|}', undefined).result).toBeUndefined();
    expect(complete('{|}', true).result).toBeUndefined();
    expect(complete('{|}', { $ref: '#/components/schemas/Missing' }).result).toBeUndefined();
    expect(complete('{|}', { $ref: 'other.json#/schema' }).result).toBeUndefined();
  });
});

describe('completeJsonBody: значения', () => {
  it('берёт литерал enum и заменяет им весь начатый токен', () => {
    const schema = {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['active', 'disabled'] },
        other: { type: 'number' },
      },
    };
    const { text, result } = complete('{"status":"a|x","other":1}', schema);
    expect(result?.items.map((item) => item.label)).toEqual(['"active"']);
    expect(apply(text, result)).toBe('{"status":"active","other":1}');
  });

  it('не отбрасывает false, 0 и null', () => {
    expect(complete('{"flag":f|}', { type: 'object', properties: { flag: { type: 'boolean' } } }).result?.items)
      .toEqual([{ label: 'false', text: 'false' }]);
    expect(
      complete('{"count":|}', { type: 'object', properties: { count: { type: 'integer', enum: [0, 1] } } }).result
        ?.items.map((item) => item.label),
    ).toEqual(['0', '1']);
    const { text, result } = complete('{"flag":|}', { type: 'object', properties: { flag: { const: null } } });
    expect(apply(text, result)).toBe('{"flag":null}');
  });
});
