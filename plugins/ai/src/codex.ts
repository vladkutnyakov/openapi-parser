import type { CodexService } from '@vladkutnyakov/qapi-plugin-sdk';
import { executor, type Turn } from './agent.ts';

export async function codexTurn(service: CodexService, turn: Turn, threadId?: string) {
  const { signal } = turn.controller;
  signal.throwIfAborted();
  const request = crypto.randomUUID();
  const execute = executor(turn);
  const cancel = () => { void service.cancel(request).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let queue = Promise.resolve();
  const unsubscribe = service.subscribe(event => {
    if (!('requestId' in event) || event.requestId !== request || signal.aborted) return;
    if (event.type === 'delta') turn.text(event.delta);
    if (event.type !== 'toolCall') return;
    queue = queue.then(async () => {
      const text = await execute(event.tool, event.arguments);
      await service.toolResult(event.callId, { success: true, contentItems: [{ type: 'inputText', text }] });
    }).catch(() => turn.controller.abort());
  });
  try {
    const text = threadId ? turn.messages.at(-1)!.content : turn.messages.map(m => `${m.role}: ${m.content}`).join('\n\n');
    const result = await service.chat(request, text, {
      threadId, model: turn.model || undefined,
      tools: turn.tools.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters })),
    });
    await queue;
    signal.throwIfAborted();
    if (result.status !== 'completed') throw new Error('Codex turn failed');
    return result.threadId;
  } finally {
    signal.removeEventListener('abort', cancel);
    unsubscribe();
  }
}
