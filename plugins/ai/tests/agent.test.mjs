import { test } from 'vitest';
import assert from 'node:assert/strict';
import { complete } from '../src/agent.ts';

function turn(run) {
  return { model:'test', messages:[{role:'user',content:'look up users'}], controller:new AbortController(),
    tools:[{ name:'search', description:'docs', parameters:{type:'object'}, run }],
    text() {}, trace() {}, usage() {} };
}
function calls(emit, name = 'search') {
  for (const part of [{id:'a',function:{name,arguments:'{"query":'}},{function:{arguments:'"users"}'}}]) {
    emit(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[{index:0,...part}]}}]})}\n\n`);
  }
  emit('data: [DONE]\n');
}

test('agent assembles fragmented tool arguments and sends only sanitized result before answering', async () => {
  const job = turn(async args => { assert.deepEqual(args,{ query:'users' }); return 'Authorization: Bearer private-token'; });
  const output = [];
  job.text = text => output.push(text);
  const stream = async (_, key, body, emit) => {
    const last = JSON.parse(body).messages.at(-1);
    if (last.role === 'user') return calls(emit);
    assert.equal(last.tool_call_id,'a');
    assert.doesNotMatch(last.content,/private-token/);
    emit('data: {"choices":[{"delta":{"content":"ok"}}]}\ndata: [DONE]\n');
  };
  await complete(stream, 'url','key',job);
  assert.deepEqual(output,['ok']);
});

test('two DeepSeek agent turns do not require storing private reasoning', async () => {
  const job = turn(async () => 'ok');
  const stream = (url, key, body, emit) => {
    const data = JSON.parse(body);
    assert.deepEqual(data.thinking, {type:'disabled'});
    if (data.messages.at(-1).role === 'user') return calls(emit);
    emit('data: {"choices":[{"delta":{"content":"ok"}}]}\ndata: [DONE]\n');
  };
  for (let i=0; i<2; i++) {
    await complete(stream, 'https://api.deepseek.com/chat/completions','key',job);
    job.messages.push({role:'assistant',content:'ok'}, {role:'user',content:'next'});
  }
});

test('unknown tools, abort and call budget prevent execution', async () => {
  let count = 0;
  const job = turn(async () => { count++; return 'ok'; });
  await assert.rejects(complete((u,k,b,emit) => calls(emit,'shell'), '', '',job),/Invalid tool/);
  assert.equal(count,0);
  await assert.rejects(complete((u,k,b,emit) => calls(emit), '', '',job),/Tool limit/);
  assert.equal(count,8);
  job.controller.abort();
  await assert.rejects(complete(() => assert.fail('sent'), '', '',job),{name:'AbortError'});
});
