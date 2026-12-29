import { describe, expect, it } from 'vitest';
import { securityRequirements } from '../src/security';
import type { OpenApiSpec, OperationObject } from '../src/openapi-types';

const spec = {
  openapi: '3.0.3',
  components: {
    securitySchemes: {
      apiKey: { type: 'apiKey', name: 'X-Key', in: 'header' },
      bearer: { type: 'http', scheme: 'bearer' },
      oauth: { type: 'oauth2', flows: {} },
      alias: { $ref: '#/components/securitySchemes/apiKey' },
    },
  },
} as OpenApiSpec;

describe('securityRequirements', () => {
  it('undefined, когда безопасность не задана', () => {
    expect(securityRequirements(spec, {})).toBeUndefined();
  });

  it('[] — безопасность явно отключена', () => {
    expect(securityRequirements(spec, { security: [] })).toEqual([]);
  });

  it('берёт spec.security, если у операции своего нет', () => {
    const withDefault = { ...spec, security: [{ bearer: [] }] } as OpenApiSpec;
    const result = securityRequirements(withDefault, {});
    expect(result).toEqual([
      [{ name: 'bearer', scheme: { type: 'http', scheme: 'bearer' }, scopes: [] }],
    ]);
  });

  it('operation.security перекрывает spec.security', () => {
    const withDefault = { ...spec, security: [{ bearer: [] }] } as OpenApiSpec;
    expect(securityRequirements(withDefault, { security: [] })).toEqual([]);
  });

  it('альтернативы OR, внутри требования AND, scopes сохраняются', () => {
    const op: OperationObject = {
      security: [{ oauth: ['read', 'write'], apiKey: [] }, { bearer: [] }],
    };
    const result = securityRequirements(spec, op);
    expect(result).toEqual([
      [
        { name: 'oauth', scheme: { type: 'oauth2', flows: {} }, scopes: ['read', 'write'] },
        { name: 'apiKey', scheme: { type: 'apiKey', name: 'X-Key', in: 'header' }, scopes: [] },
      ],
      [{ name: 'bearer', scheme: { type: 'http', scheme: 'bearer' }, scopes: [] }],
    ]);
  });

  it('разрешает локальную $ref схемы', () => {
    const result = securityRequirements(spec, { security: [{ alias: [] }] });
    expect(result?.[0][0]).toEqual({
      name: 'alias',
      scheme: { type: 'apiKey', name: 'X-Key', in: 'header' },
      scopes: [],
    });
  });

  it('неизвестная схема даёт scheme: undefined', () => {
    const result = securityRequirements(spec, { security: [{ missing: [] }] });
    expect(result).toEqual([[{ name: 'missing', scheme: undefined, scopes: [] }]]);
  });
});
