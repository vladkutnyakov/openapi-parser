import { describe, expect, it } from 'vitest';
import { buildSchemaUsageIndex } from '../src/schema-usages';
import type { OpenApiSpec } from '../src/openapi-types';

function usageIds(index: ReturnType<typeof buildSchemaUsageIndex>, name: string): string[] {
  return (index.get(name) ?? []).map((usage) => usage.id);
}

describe('buildSchemaUsageIndex', () => {
  it('находит прямые, вложенные и транзитивные ссылки', () => {
    const spec = {
      openapi: '3.0.3',
      components: {
        schemas: {
          OrderDto: {
            type: 'object',
            properties: {
              customer: { $ref: '#/components/schemas/CustomerDto' },
              items: { type: 'array', items: { $ref: '#/components/schemas/ItemDto' } },
            },
          },
          CustomerDto: { type: 'object' },
          ItemDto: { type: 'object' },
          UnusedDto: { type: 'object' },
        },
      },
      paths: {
        '/orders': {
          get: {
            operationId: 'listOrders',
            responses: {
              200: {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { type: 'array', items: { $ref: '#/components/schemas/OrderDto' } },
                  },
                },
              },
            },
          },
          post: {
            operationId: 'createOrder',
            requestBody: {
              content: {
                'application/json': { schema: { $ref: '#/components/schemas/OrderDto' } },
              },
            },
            responses: { 201: { description: 'created' } },
          },
        },
        '/customers/{id}': {
          get: {
            operationId: 'getCustomer',
            responses: {
              200: {
                description: 'ok',
                content: {
                  'application/json': { schema: { $ref: '#/components/schemas/CustomerDto' } },
                },
              },
            },
          },
        },
      },
    } satisfies OpenApiSpec;

    const index = buildSchemaUsageIndex(spec);

    expect(usageIds(index, 'OrderDto')).toEqual(expect.arrayContaining(['get /orders', 'post /orders']));
    expect(usageIds(index, 'CustomerDto')).toEqual(expect.arrayContaining([
      'get /orders',
      'post /orders',
      'get /customers/{id}',
    ]));
    expect(usageIds(index, 'ItemDto')).toEqual(['get /orders', 'post /orders']);
    expect(usageIds(index, 'UnusedDto')).toEqual([]);
    expect(index.get('UnusedDto')).toBeDefined();
  });

  it('разрешает $ref параметров, тел и ответов и обходит композиции', () => {
    const spec = {
      openapi: '3.0.3',
      components: {
        parameters: {
          FilterParam: {
            name: 'filter',
            in: 'query',
            schema: { $ref: '#/components/schemas/Filter' },
          },
        },
        requestBodies: {
          OrderBody: {
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/Order' } },
            },
          },
        },
        responses: {
          OrderResponse: {
            description: 'ok',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/Base' } },
            },
          },
        },
        schemas: {
          Filter: { type: 'object', properties: { id: { type: 'string' } } },
          Base: { type: 'object' },
          Order: {
            allOf: [
              { $ref: '#/components/schemas/Base' },
              {
                type: 'object',
                properties: {
                  items: { type: 'array', items: { $ref: '#/components/schemas/Item' } },
                },
                additionalProperties: { $ref: '#/components/schemas/Meta' },
              },
            ],
            oneOf: [{ $ref: '#/components/schemas/Choice' }],
          },
          Item: { type: 'object' },
          Meta: { type: 'object' },
          Choice: { type: 'object' },
        },
      },
      paths: {
        '/orders': {
          parameters: [{ $ref: '#/components/parameters/FilterParam' }],
          post: {
            operationId: 'createOrder',
            requestBody: { $ref: '#/components/requestBodies/OrderBody' },
            responses: { 200: { $ref: '#/components/responses/OrderResponse' } },
          },
        },
      },
    } satisfies OpenApiSpec;

    const index = buildSchemaUsageIndex(spec);

    for (const name of ['Filter', 'Order', 'Base', 'Item', 'Meta', 'Choice']) {
      expect(usageIds(index, name)).toEqual(['post /orders']);
    }
  });

  it('не зацикливается на взаимных ссылках и не падает на битой ссылке', () => {
    const spec = {
      openapi: '3.0.3',
      components: {
        schemas: {
          A: { $ref: '#/components/schemas/B' },
          B: { type: 'object', properties: { a: { $ref: '#/components/schemas/A' } } },
        },
      },
      paths: {
        '/a': {
          get: {
            responses: {
              200: {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/Missing' },
                  },
                },
              },
            },
          },
        },
        '/b': {
          get: {
            responses: {
              200: {
                description: 'ok',
                content: {
                  'application/json': { schema: { $ref: '#/components/schemas/A' } },
                },
              },
            },
          },
        },
      },
    } satisfies OpenApiSpec;

    const index = buildSchemaUsageIndex(spec);

    expect(usageIds(index, 'A')).toEqual(['get /b']);
    expect(usageIds(index, 'B')).toEqual(['get /b']);
    expect(index.has('Missing')).toBe(false);
  });
});
