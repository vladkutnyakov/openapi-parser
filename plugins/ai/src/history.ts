import type { PluginStorage } from '@vladkutnyakov/qapi-plugin-sdk';
import type { Message } from './agent.ts';
import { redactSecrets } from './tools.ts';

export type Conversation = { id: string; messages: Message[]; model: string; tokens: number };

// Neither the spec URL (possibly signed) nor credentials belong in the storage key.
export async function historyKey(source: string, provider: string) {
  const data = new TextEncoder().encode(JSON.stringify([source, provider]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return 'chats:' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function readChats(storage: PluginStorage, key: string): Conversation[] {
  const raw = storage.get(key);
  if (!raw) return [];
  const chats = JSON.parse(raw);
  if (!Array.isArray(chats) || !chats.every(c => c && typeof c.id === 'string' && typeof c.model === 'string'
    && Number.isSafeInteger(c.tokens) && Array.isArray(c.messages) && c.messages.length > 0
    && c.messages.every((m: Message) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'))) {
    throw new Error('Invalid chat history');
  }
  return chats;
}

export function saveChat(storage: PluginStorage, key: string, chat: Conversation) {
  const messages = chat.messages.map(({ role, content }) => ({ role, content: redactSecrets(content) }));
  const chats = [{ ...chat, messages }, ...readChats(storage, key).filter(c => c.id !== chat.id)];
  const data = JSON.stringify(chats);
  if (data.length > 500_000) throw new Error('History full');
  storage.set(key, data);
  if (storage.get(key) !== data) throw new Error('Storage unavailable');
  return chats;
}
