/**
 * Минимальный Markdown для описаний из спеки: заголовки, списки, параграфы,
 * код-фенседы и несколько инлайн-правил.
 *
 * **Экранирование идёт первым, до разбора**: описание приходит из чужой спеки,
 * и сырой HTML в нём не должен попасть в разметку. Всё, что похоже на тег,
 * остаётся текстом, а свои теги строит уже рендерер.
 */
export function renderMarkdown(text: string | undefined): string {
  if (!text) return '';

  const escaped = text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  const lines = escaped.split('\n');
  // Фенседы вынимаются в плейсхолдеры: внутри кода инлайн-правила не работают,
  // иначе `*args*` в сигнатуре превращалось бы в курсив.
  const fences: string[] = [];
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    if (isFence(line)) {
      const language = line.trim().slice(3).trim();
      const body: string[] = [];
      for (i++; i < lines.length && !isFence(lines[i]); i++) body.push(lines[i]);
      i++; // закрывающий фенсед
      fences.push(
        `<pre><code class="hljs${language ? ` language-${language}` : ''}">${body.join('\n')}</code></pre>`,
      );
      blocks.push(`\u0000${fences.length - 1}\u0000`);
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      // h1/h2 в приложении заняты, поэтому всё уезжает на три уровня вниз
      const tag = `h${heading[1].length + 3}`;
      blocks.push(`<${tag}>${heading[2]}</${tag}>`);
      i++;
      continue;
    }

    const list = /^([-*]|\d+\.)\s+/.exec(line);
    if (list) {
      const ordered = /\d+\./.test(list[1]);
      const items: string[] = [];
      while (i < lines.length) {
        const item = /^([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (!item || /\d+\./.test(item[1]) !== ordered) break;
        items.push(`<li>${item[2]}</li>`);
        i++;
      }
      blocks.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !isFence(lines[i]) &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !/^([-*]|\d+\.)\s+/.test(lines[i])
    ) {
      paragraph.push(lines[i++]);
    }
    // одиночный перевод строки внутри параграфа — перенос, а не новый абзац
    blocks.push(`<p>${paragraph.join('<br>')}</p>`);
  }

  return inline(blocks.join('\n')).replace(/\u0000(\d+)\u0000/g, (_, n: string) => fences[Number(n)]);
}

function isFence(line: string): boolean {
  return line.trimStart().startsWith('```');
}

function inline(html: string): string {
  return (
    html
      // код раньше прочих: иначе `*a*` внутри него стало бы курсивом
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
      // только то, что не даёт исполнить чужой скрипт по клику: javascript: и data: отсекаются
      .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (match, label: string, url: string) =>
        /^(https?:\/\/|\/|#)/i.test(url)
          ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
          : match,
      )
  );
}
