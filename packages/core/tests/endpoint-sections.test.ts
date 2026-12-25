import { describe, expect, it } from 'vitest';
import type { EndpointEntry } from '../src/endpoint-index';
import { endpointSectionTitle, groupEndpointsBySection } from '../src/endpoint-sections';

function entry(id: string, path: string, tags: string[] = []): EndpointEntry {
  return { id, method: 'GET', path, pathItem: {}, operation: {}, tags };
}

describe('endpointSectionTitle', () => {
  it('берёт первый непустой тег операции', () => {
    expect(endpointSectionTitle(entry('get /users', '/users', ['', ' Users ', 'Admin']))).toBe('Users');
  });

  it('без тегов падает на первый сегмент пути', () => {
    expect(endpointSectionTitle(entry('get /users/{id}', '/users/{id}'))).toBe('users');
    expect(endpointSectionTitle(entry('get /', '/'))).toBe('/');
  });
});

describe('groupEndpointsBySection', () => {
  it('группирует по секциям, сохраняя порядок внутри', () => {
    const a = entry('get /users', '/users', ['Users']);
    const b = entry('post /users', '/users', ['Users']);
    const c = entry('get /orders', '/orders', ['Orders']);

    const sections = groupEndpointsBySection([a, b, c]);

    expect(sections.map((s) => s.title)).toEqual(['Orders', 'Users']);
    expect(sections[1].endpoints.map((e) => e.id)).toEqual(['get /users', 'post /users']);
  });

  it('учитывает порядок тегов из корня спеки, остальные сортирует по алфавиту', () => {
    const users = entry('get /users', '/users', ['Users']);
    const orders = entry('get /orders', '/orders', ['orders']);
    const health = entry('get /health', '/health');

    const sections = groupEndpointsBySection([users, orders, health], ['Users']);

    expect(sections.map((s) => s.title)).toEqual(['Users', 'health', 'orders']);
  });

  it('пустой список даёт пустые секции', () => {
    expect(groupEndpointsBySection([])).toEqual([]);
  });
});
