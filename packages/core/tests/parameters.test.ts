import { describe, expect, it } from 'vitest';
import { buildQueryString, collectParameters, substitutePath } from '../src/parameters';
import type { EndpointEntry } from '../src/endpoint-index';
import type { OpenApiSpec } from '../src/openapi-types';

function entry(pathItem: EndpointEntry['pathItem'], operation: EndpointEntry['operation']): EndpointEntry {
  return { id: 'get /x', method: 'GET', path: '/x', pathItem, operation, tags: [] };
}

const spec = {
  openapi: '3.0.3',
  components: {
    parameters: {
      Page: { name: 'page', in: 'query', description: 'Номер страницы', schema: { type: 'integer' } },
    },
  },
} as OpenApiSpec;

describe('collectParameters', () => {
  it('параметр операции перекрывает параметр пути с тем же in+name', () => {
    const params = collectParameters(
      entry(
        { parameters: [{ name: 'id', in: 'path', schema: { type: 'string' } }] },
        { parameters: [{ name: 'id', in: 'path', description: 'из операции', schema: { type: 'integer' } }] },
      ),
      spec,
    );
    expect(params).toHaveLength(1);
    expect(params[0].description).toBe('из операции');
  });

  it('добавляет параметры пути, которых не было в операции', () => {
    const params = collectParameters(
      entry(
        { parameters: [{ name: 'id', in: 'path' }, { name: 'page', in: 'query' }] },
        { parameters: [{ name: 'sort', in: 'query' }] },
      ),
      spec,
    );
    expect(params.map((p) => p.name)).toEqual(['sort', 'id', 'page']);
  });

  it('разрешает параметр по $ref', () => {
    const params = collectParameters(
      entry({}, { parameters: [{ $ref: '#/components/parameters/Page' }] }),
      spec,
    );
    expect(params).toEqual([
      { name: 'page', in: 'query', required: false, description: 'Номер страницы', schema: { type: 'integer' } },
    ]);
  });

  it('пропускает параметр без name или in', () => {
    const params = collectParameters(entry({}, { parameters: [{ in: 'query' }, { name: 'q' }] }), spec);
    expect(params).toEqual([]);
  });

  it('path-параметр обязателен даже без флага required', () => {
    const params = collectParameters(entry({}, { parameters: [{ name: 'id', in: 'path' }] }), spec);
    expect(params[0].required).toBe(true);
  });
});

describe('substitutePath', () => {
  it('кодирует значение, чтобы слэш не создал новый сегмент пути', () => {
    expect(substitutePath('/users/{id}', { id: 'a/b' })).toBe('/users/a%2Fb');
  });

  it('пустое значение подставляет пустую строку', () => {
    expect(substitutePath('/users/{id}', {})).toBe('/users/');
  });
});

describe('buildQueryString', () => {
  it('пустые значения не попадают в строку', () => {
    expect(buildQueryString({ page: '', size: '10' })).toBe('?size=10');
  });

  it('без значений возвращает пустую строку', () => {
    expect(buildQueryString({ page: '' })).toBe('');
  });

  it('кодирует спецсимволы', () => {
    expect(buildQueryString({ q: 'a b' })).toBe('?q=a+b');
  });
});
