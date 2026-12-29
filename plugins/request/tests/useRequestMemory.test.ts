import { describe, expect, it } from 'vitest';
import type { OpenApiSpec } from '@vladkutnyakov/qapi-core';
import { getRequestMemory, setRequestMemory, type RequestMemory } from '../src/useRequestMemory';

function spec(title: string): OpenApiSpec {
  return { openapi: '3.0.0', info: { title, version: '1' }, paths: {} };
}

function memory(): RequestMemory {
  return {
    values: { 'query:limit': '10' },
    drafts: new Map([['application/json', '{"a":1}']]),
    contentType: 'application/json',
    result: null,
  };
}

describe('память запросов', () => {
  it('хранит состояние по спеке и эндпоинту', () => {
    const first = spec('first');
    const second = spec('second');
    const saved = memory();
    setRequestMemory(first, 'get /a', saved);

    expect(getRequestMemory(first, 'get /a')).toBe(saved);
    expect(getRequestMemory(first, 'get /b')).toBeUndefined();
    expect(getRequestMemory(second, 'get /a')).toBeUndefined();
    expect(getRequestMemory(null, 'get /a')).toBeUndefined();
    expect(getRequestMemory(first, undefined)).toBeUndefined();
    expect(getRequestMemory(first, '')).toBeUndefined();
  });

  it('не хранит состояние без спеки или эндпоинта', () => {
    const first = spec('first');
    setRequestMemory(first, '', memory());
    setRequestMemory(null, 'get /a', memory());

    expect(getRequestMemory(first, 'get /a')).toBeUndefined();
  });
});
