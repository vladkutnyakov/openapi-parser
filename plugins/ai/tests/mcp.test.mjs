import { test } from 'vitest';
import assert from 'node:assert/strict';
import * as vue from 'vue';
import { listenMcp } from '../../../apps/electron/src/mcp.ts';
import applyAI from '../src/plugin.ts';

test('MCP uses the open spec and closes on change, including approval UI', async () => {
  let panel, server, overlay;
  const events = {};
  const mcp = {
    async start(tools, invoke, cancel) {
      server = await listenMcp(tools, (name,args,signal) => {
        signal.addEventListener('abort',cancel,{once:true});
        return invoke(name,args);
      });
      return {url:server.url,token:server.token};
    },
    async stop() { server.close(); },
  };
  const endpoint = {id:'get /users',method:'GET',path:'/users',operation:{},tags:[]};
  applyAI({ get() {}, storage:{get(){return null},set(){},remove(){}}, on(k,fn){events[k]=fn;},effect(f){f();},
    app:{mcp,streamPost(){assert.fail('MCP must not invoke a model');}},
    endpoint:{current:endpoint,list:[endpoint]},spec:{current:{openapi:'3.0.0',info:{title:'Users'}}},
    ui:{vue, registerPanel(item){panel=item;}, registerTypeAction(){},registerButton(){},openTab(){},
      registerOverlay(item){assert.equal(overlay,undefined);overlay=item;return ()=>{overlay=undefined;};}},
  });
  // Docks are captured by registerPanel, just like regular panels.
  const find = (node, matches) => {
    if (!node) return;
    if (matches(node)) return node;
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        const found = find(child, matches);
        if (found) return found;
      }
    }
  };
  find(panel.render(), node => node?.props?.['aria-label'] === 'Настройки').props.onClick();
  const button = find(panel.render(), node => node?.children === 'Включить MCP');
  await button.props.onClick();
  try {
    const call = (name) => fetch(server.url,{method:'POST',headers:{Authorization:`Bearer ${server.token}`,'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{}}})}).then(r=>r.json());
    assert.match((await call('search_endpoints')).result.content[0].text,/users/);
    assert.equal(overlay,undefined);
    const send = await call('http_send');
    assert.match(send.result.content[0].text,/requestForm/);
    events['spec/cleared']();
    await assert.rejects(call('search_endpoints'));
  } finally {server?.close();}
});
