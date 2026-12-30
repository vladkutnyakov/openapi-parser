export const providers = {
  OpenAI: { base: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  'ChatGPT (Codex)': { base: '', model: '' },
  DeepSeek: { base: 'https://api.deepseek.com', model: 'deepseek-flash' },
  'OpenAI-compatible': { base: '', model: '' },
  Anthropic: { base: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6' },
  Gemini: { base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash' },
  OpenRouter: { base: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  Ollama: { base: 'http://127.0.0.1:11434/v1', model: 'llama3.2' },
  'LM Studio': { base: 'http://127.0.0.1:1234/v1', model: '' },
};
export type Provider = keyof typeof providers;

export function completionUrl(provider: Provider, base: string): string {
  if (provider === 'ChatGPT (Codex)') return '';
  const fixed = providers[provider].base;
  if (fixed) return `${fixed}/chat/completions`;
  if (!/^https:\/\//i.test(base)) return '';
  try {
    const url = new URL(base);
    if (url.username || url.password || url.search || url.hash) return '';
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
    return url.href;
  } catch { return ''; }
}
