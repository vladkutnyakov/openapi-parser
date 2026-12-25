import { describe, expect, it } from 'vitest';
import sampleSpec from './fixtures/sample-spec.json';
import { buildEndpointIndex } from '../src/endpoint-index';
import type { OpenApiSpec } from '../src/openapi-types';
import { diffSpecs } from '../src/spec-diff';

const spec = sampleSpec as unknown as OpenApiSpec;

describe('diffSpecs', () => {
  it('одинаковые спеки не дают изменений', () => {
    const diff = diffSpecs(spec, spec);

    expect(diff.endpoints).toEqual([]);
    expect(diff).toMatchObject({ added: 0, removed: 0, changed: 0, hasChanges: false });
    expect(diff.unchanged).toBe(buildEndpointIndex(spec).length);
  });

  it('находит добавленный эндпоинт и показывает все его типы как добавленные', () => {
    const next = structuredClone(spec);
    next.paths!['/health'] = {
      get: {
        operationId: 'getHealth',
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { ok: { type: 'boolean' } },
                  required: ['ok'],
                },
              },
            },
          },
        },
      },
    };

    const diff = diffSpecs(spec, next);

    expect(diff).toMatchObject({ added: 1, removed: 0, changed: 0, hasChanges: true });
    const added = diff.endpoints.find((e) => e.id === 'get /health')!;
    expect(added.status).toBe('added');
    expect(added.blocks.length).toBeGreaterThan(0);
    expect(added.blocks.every((b) => b.status === 'added')).toBe(true);
    expect(added.blocks.every((b) => b.lines.every((l) => l.kind === 'add'))).toBe(true);
    expect(diff.unchanged).toBe(buildEndpointIndex(spec).length);
  });

  it('находит удалённый эндпоинт', () => {
    const next = structuredClone(spec);
    delete next.paths!['/admins/{id}'];

    const diff = diffSpecs(spec, next);

    expect(diff).toMatchObject({ added: 0, removed: 1, changed: 0, hasChanges: true });
    const removed = diff.endpoints.find((e) => e.id === 'get /admins/{id}')!;
    expect(removed.status).toBe('removed');
    expect(removed.blocks.every((b) => b.lines.every((l) => l.kind === 'del'))).toBe(true);
  });

  it('показывает изменение поля DTO построчно: старое минус, новое плюс', () => {
    const next = structuredClone(spec);
    next.components!.schemas!.UserResponseDto.properties!.name = { type: 'integer' };

    const diff = diffSpecs(spec, next);

    expect(diff.changed).toBeGreaterThan(0);
    const endpoint = diff.endpoints.find((e) => e.id === 'get /users/{id}')!;
    expect(endpoint.status).toBe('changed');
    const dto = endpoint.blocks.find((b) => b.name === 'UserResponseDto')!;
    expect(dto.status).toBe('changed');
    expect(dto.lines).toContainEqual({ kind: 'del', text: '  name: string' });
    expect(dto.lines).toContainEqual({ kind: 'add', text: '  name: number' });
  });

  it('замечает смену необязательности поля', () => {
    const next = structuredClone(spec);
    next.components!.schemas!.UserResponseDto.required = ['id', 'status', 'roles'];

    const diff = diffSpecs(spec, next);

    const endpoint = diff.endpoints.find((e) => e.id === 'get /users/{id}')!;
    const dto = endpoint.blocks.find((b) => b.name === 'UserResponseDto')!;
    expect(dto.lines).toContainEqual({ kind: 'del', text: '  name: string' });
    expect(dto.lines).toContainEqual({ kind: 'add', text: '  name?: string' });
  });

  it('замечает изменение enum-алиаса', () => {
    const next = structuredClone(spec);
    next.components!.schemas!.UserStatus.enum = ['ACTIVE', 'BLOCKED', 'DELETED', 'NEW'];

    const diff = diffSpecs(spec, next);

    const endpoint = diff.endpoints.find((e) => e.id === 'get /users/{id}')!;
    const status = endpoint.blocks.find((b) => b.name === 'UserStatus')!;
    expect(status.status).toBe('changed');
    expect(status.lines.some((l) => l.kind === 'add' && l.text.includes("'NEW'"))).toBe(true);
  });

  it('изменение только описания не считается изменением типов', () => {
    const next = structuredClone(spec);
    next.components!.schemas!.UserResponseDto.properties!.name.description = 'Новое описание';

    const diff = diffSpecs(spec, next);

    expect(diff.hasChanges).toBe(false);
    expect(diff.changed).toBe(0);
    expect(diff.unchanged).toBe(buildEndpointIndex(spec).length);
  });

  it('бросает SpecError на не-OpenAPI спеке', () => {
    expect(() => diffSpecs({} as OpenApiSpec, spec)).toThrow(
      expect.objectContaining({ code: 'spec.notOpenApi' }),
    );
  });
});
