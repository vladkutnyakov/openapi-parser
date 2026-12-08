import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/markdown';

describe('renderMarkdown', () => {
  it('пустое значение даёт пустую строку', () => {
    expect(renderMarkdown(undefined)).toBe('');
    expect(renderMarkdown('')).toBe('');
  });

  it('HTML из спеки остаётся текстом', () => {
    const html = renderMarkdown('<script>alert(1)</script>');
    expect(html).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  });

  it('фенсед не обрабатывает инлайн и не ломает экранирование', () => {
    const html = renderMarkdown('```ts\nconst x = `*a* <b>`;\n```');
    expect(html).toBe('<pre><code class="hljs language-ts">const x = `*a* &lt;b&gt;`;</code></pre>');
  });

  it('рендерит жирный, код и ссылку', () => {
    expect(renderMarkdown('**bold** и `code`')).toBe('<p><strong>bold</strong> и <code>code</code></p>');
    expect(renderMarkdown('[t](https://x.test/a)')).toBe(
      '<p><a href="https://x.test/a" target="_blank" rel="noopener noreferrer">t</a></p>',
    );
  });

  it('ссылку с javascript: оставляет текстом', () => {
    expect(renderMarkdown('[t](javascript:alert(1))')).toBe('<p>[t](javascript:alert(1))</p>');
  });

  it('списки и заголовки', () => {
    expect(renderMarkdown('- a\n- b')).toBe('<ul><li>a</li><li>b</li></ul>');
    expect(renderMarkdown('1. a\n2. b')).toBe('<ol><li>a</li><li>b</li></ol>');
    expect(renderMarkdown('## Заголовок')).toBe('<h5>Заголовок</h5>');
  });

  it('перенос строки внутри параграфа — <br>, пустая строка — новый абзац', () => {
    expect(renderMarkdown('a\nb\n\nc')).toBe('<p>a<br>b</p>\n<p>c</p>');
  });
});
