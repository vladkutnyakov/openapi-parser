import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js/lib/core';
import json from 'highlight.js/lib/languages/json';
import javascript from 'highlight.js/lib/languages/javascript';
import http from 'highlight.js/lib/languages/http';

hljs.registerLanguage('json', json);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('http', http);

// Model output must not issue requests, navigate, or inject HTML into QAPI.
const markdown = new MarkdownIt({
  html: false,
  highlight(code: string, language: string) {
    if (!language || code.length > 32_768 || !hljs.getLanguage(language)) return '';
    return hljs.highlight(code, { language }).value;
  },
}).disable(['image', 'link', 'autolink']);

export function renderMarkdown(text: string) {
  return markdown.render(text);
}
