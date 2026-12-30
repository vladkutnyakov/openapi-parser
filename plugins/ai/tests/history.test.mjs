import { test } from 'vitest';
import assert from 'node:assert/strict';
import { historyKey, readChats, saveChat } from '../src/history.ts';

test('history isolates sources and providers, strips credentials and keeps other chats', async () => {
  const storage = new Map();
  const key = await historyKey('https://host/spec?key=private', 'OpenAI');
  const chat = {id:'one',model:'test',tokens:10,messages:[{role:'user',content:'Bearer private and sk-this-is-a-private-key'}]};
  saveChat(storage, key, chat);
  saveChat(storage, key, {...chat,id:'two'});
  saveChat(storage, key, {...chat,tokens:22});
  assert.doesNotMatch(key+storage.get(key), /private/);
  assert.deepEqual(readChats(storage,key).map(c=>c.tokens), [22,10]);
  assert.deepEqual(readChats(storage,await historyKey('other','OpenAI')), []);
  assert.deepEqual(readChats(storage,await historyKey('https://host/spec?key=private','DeepSeek')), []);
  storage.set(key,'invalid');
  assert.throws(() => saveChat(storage,key,chat));
  assert.equal(storage.get(key),'invalid');
});
