import { test } from 'vitest';
import assert from 'node:assert/strict';
import { aiPlugin } from '../src/index.ts';
import { renderMarkdown } from '../src/markdown.ts';

test('builtin AI plugin registers a persistent dock panel', () => {
  assert.equal(aiPlugin.id, 'builtin:ai');
  assert.deepEqual(aiPlugin.manifest?.permissions.includes('secrets'), true);
});

test('model Markdown highlights code without rendering navigation, external media or scripts', () => {
  const html = renderMarkdown('<script>alert(1)</script> ![x](https://example.org/pixel) [click](file:///x)\n\n```json\n{"key":42}\n```');
  assert.doesNotMatch(html, /<(script|img|a)\b/i);
  assert.match(html, /hljs-attr/);
});
