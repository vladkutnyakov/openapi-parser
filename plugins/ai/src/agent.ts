import type { HostBridge } from '@vladkutnyakov/qapi-plugin-sdk';
import { redactSecrets, type Tool } from './tools.ts';

export type Message = { role: 'user' | 'assistant' | 'system'; content: string };
type Call = { id: string; type: 'function'; function: { name: string; arguments: string } };
type WireMessage = Message | { role: 'assistant'; content: string; tool_calls: Call[]; reasoning_content?: string }
  | { role: 'tool'; tool_call_id: string; content: string };
export type Turn = {
  messages: Message[]; model: string; tools: Tool[]; controller: AbortController;
  text: (part: string) => void; trace: (tool: string) => void; usage: (tokens: number) => void;
};

export function executor(turn: Pick<Turn, 'controller' | 'tools' | 'trace'>) {
  let remaining = 8;
  return async (name: string, args: unknown) => {
    turn.controller.signal.throwIfAborted();
    const tool = turn.tools.find(t => t.name === name);
    if (!tool || !args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid tool call');
    if (remaining-- <= 0) throw new Error('Tool limit');
    turn.trace(name);
    const result = await tool.run(args as Record<string, unknown>);
    turn.controller.signal.throwIfAborted();
    return redactSecrets(result).slice(0, 16000);
  };
}

export async function complete(stream: NonNullable<HostBridge['streamPost']>, url: string, token: string, turn: Turn) {
  const messages: WireMessage[] = [...turn.messages];
  const tools = turn.tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } }));
  const execute = executor(turn);
  const { signal } = turn.controller;
  for (;;) {
    signal.throwIfAborted();
    const calls: Call[] = [];
    let buffer = '', content = '', reasoning = '';
    let done = false;
    let invalid = false;
    function receive(chunk: string) {
      if (signal.aborted || done) return;
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') { done = true; break; }
        try {
          const event = JSON.parse(data);
          if (event.error) throw new Error('Provider error');
          if (Number.isSafeInteger(event.usage?.total_tokens)) turn.usage(event.usage.total_tokens);
          const delta = event.choices?.[0]?.delta;
          if (typeof delta?.content === 'string') {
            content += delta.content;
            turn.text(delta.content);
          }
          if (typeof delta?.reasoning_content === 'string') reasoning += delta.reasoning_content;
          for (const part of delta?.tool_calls ?? []) {
            if (!Number.isInteger(part.index) || part.index < 0 || part.index >= 8) throw new Error('Invalid call index');
            const call = calls[part.index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
            call.id += part.id ?? '';
            call.function.name += part.function?.name ?? '';
            call.function.arguments += part.function?.arguments ?? '';
          }
        } catch {
          invalid = true;
          turn.controller.abort();
          break;
        }
      }
    }
    const body = JSON.stringify({ model: turn.model, stream: true, messages, tools: tools.length ? tools : undefined,
      // Do not store private reasoning in chat history between DeepSeek tool turns.
      thinking: url === 'https://api.deepseek.com/chat/completions' && tools.length ? { type: 'disabled' } : undefined,
      stream_options: { include_usage: true } });
    try {
      await stream(url, token, body, receive, signal);
      receive('\n');
    } finally {
      if (invalid) throw new Error('Invalid stream');
    }
    signal.throwIfAborted();
    if (!done || (!content && !calls.length)) throw new Error('Incomplete response');
    if (!calls.length) return;
    messages.push({ role: 'assistant', content, tool_calls: calls, reasoning_content: reasoning || undefined });
    for (const call of calls) {
      if (!call?.id) throw new Error('Invalid tool call');
      const result = await execute(call.function.name, JSON.parse(call.function.arguments || '{}'));
      messages.push({ role: 'tool', tool_call_id: call.id, content: result });
    }
  }
}
