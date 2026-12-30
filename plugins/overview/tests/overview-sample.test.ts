import { describe, expect, it } from 'vitest';
import type { OpenApiSpec, ResolvedParameter } from '@vladkutnyakov/qapi-core';
import { buildRequestSample, formatExampleValue, highlightJson } from '../src/overview-sample';

const spec: OpenApiSpec = { openapi: '3.0.3' };

function param(extra: Partial<ResolvedParameter>): ResolvedParameter {
  return { name: 'q', in: 'query', required: false, ...extra };
}

describe('buildRequestSample', () => {
  it('подставляет примеры параметров, сохраняя неизвестный path-параметр плейсхолдером', () => {
    const sample = buildRequestSample({
      method: 'GET',
      path: '/pets/{id}',
      serverUrl: 'https://api.example/',
      parameters: [
        param({ name: 'id', in: 'path', example: 42 }),
        param({ name: 'filter', in: 'query', example: 'active' }),
        param({ name: 'missing', in: 'path' }),
      ],
      spec,
    });

    expect(sample.url).toBe('https://api.example/pets/42?filter=active');
    expect(sample.bodyText).toBeNull();
  });

  it('кодирует path-сегмент, но не превращает плейсхолдер в %7B', () => {
    const sample = buildRequestSample({
      method: 'GET',
      path: '/pets/{id}/{mode}',
      parameters: [param({ name: 'id', in: 'path', example: 'a/b' })],
      spec,
    });

    expect(sample.url).toBe('/pets/a%2Fb/{mode}');
  });

  it('собирает cURL с headers, Content-Type и экранированием кавычек в теле', () => {
    const sample = buildRequestSample({
      method: 'POST',
      path: '/pets',
      serverUrl: 'https://api.example',
      parameters: [param({ name: 'X-Trace', in: 'header', example: 'abc' })],
      spec,
      body: { type: 'application/json', value: { name: "Milo's" } },
      acceptedType: 'application/json',
    });

    expect(sample.bodyText).toBe('{\n  "name": "Milo\'s"\n}');
    expect(sample.curl).toContain("curl -X POST 'https://api.example/pets'");
    expect(sample.curl).toContain("-H 'X-Trace: abc'");
    expect(sample.curl).toContain("-H 'Accept: application/json'");
    expect(sample.curl).toContain("-H 'Content-Type: application/json'");
    expect(sample.curl).toContain(`-d '{\n  "name": "Milo'"'"'s"\n}'`);
  });
});

describe('formatExampleValue', () => {
  it('сохраняет falsy-значения и форматирует JSON', () => {
    expect(formatExampleValue(0, 'application/json')).toBe('0');
    expect(formatExampleValue(false, 'application/json')).toBe('false');
    expect(formatExampleValue('', 'application/json')).toBe('""');
    expect(formatExampleValue({ id: 1 }, 'application/json')).toBe('{\n  "id": 1\n}');
    expect(formatExampleValue(undefined, 'application/json')).toBeNull();
  });
});

describe('highlightJson', () => {
  it('не теряет текст и размечает ключи, строки и числа', () => {
    const text = '{"id": 42, "name": "Milo"}';
    const tokens = highlightJson(text);
    expect(tokens.map(t => t.text).join('')).toBe(text);
    expect(tokens.find(t => t.text.includes('"id"'))?.cls).toBe('hljs-attr');
    expect(tokens.find(t => t.text === '42')?.cls).toBe('hljs-number');
    expect(tokens.find(t => t.text === '"Milo"')?.cls).toBe('hljs-string');
  });
});
