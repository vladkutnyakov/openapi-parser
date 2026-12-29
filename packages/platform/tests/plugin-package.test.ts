import { expect, it } from 'vitest';
import type { HostBridge } from '@vladkutnyakov/qapi-plugin-sdk';
import { usePlugins } from '../src/composables/usePlugins';
import { setHost } from '../src/host';

function bundle(id: string, version: string, extra = {}, body = '({apply(){}})') {
  return `// @qapi ${JSON.stringify({ id, name: id, version, engines: { qapi: '^1.0.0' }, ...extra })}\n${body}`;
}

it('не запускает несовместимый JS, сохраняет настройки при обновлении и ждёт нужную версию', () => {
  const data = new Map<string, string>();
  const legacy = { id: 'plugin:old', name: 'Old', code: '({apply(ctx){ctx.provide("old",1)}})', enabled: true };
  data.set('openapi-parser:plugins', JSON.stringify([legacy, legacy]));
  setHost({ storage: { get: key => data.get(key) ?? null, set: (key, value) => data.set(key, value) } } as HostBridge);
  const store = usePlugins();
  const stop = store.startPlugins();
  try {
    expect(store.plugins.value).toHaveLength(1);
    expect(store.runtime.getService('old')).toBe(1);
    expect(store.savePlugin('', bundle('old', '1.0.0'), legacy.id)?.id).toBe(legacy.id);
    expect(store.savePlugin('', bundle('other', '1.0.0'), legacy.id)).toBeNull();
    const incompatible = bundle('bad', '1.0.0', { engines: { qapi: '^2.0.0' } }, legacy.code);
    expect(store.savePlugin('', incompatible)).toBeNull();
    expect(store.runtime.getService('old')).toBeUndefined();
    store.savePlugin('', bundle('consumer', '1.0.0', { dependencies: { lib: '^2.0.0' } }));
    const first = bundle('lib', '1.0.0', {}, '({apply(ctx){ctx.storage.set("key", "saved")}})');
    const id = store.savePlugin('', first)!.id;
    expect(store.savePlugin('', first)).toBeNull();
    expect(store.runtime.getStatus('plugin:consumer')?.missingPlugins).toEqual([id]);
    const bad = bundle('lib', '2.0.0', {}, '({');
    expect(store.stageUpdate(bad)).toBe(id);
    expect(store.savePlugin('', bad, id)).toBeNull();
    expect(store.runtime.getStatus(id)?.state).toBe('active');
    const next = bundle('lib', '2.0.0', {}, '({apply(ctx){ctx.provide("result",ctx.storage.get("key"))}})');
    store.setEnabled(id, false);
    expect(store.stageUpdate(next)).toBe(id);
    expect(store.savePlugin('', next, id)?.enabled).toBe(false);
    expect(store.runtime.getService('result')).toBeUndefined();
    store.setEnabled(id, true);
    expect(store.runtime.getService('result')).toBe('saved');
    expect(store.runtime.getStatus('plugin:consumer')?.state).toBe('active');
    expect(store.stageUpdate(first)).toBeNull();
    store.deletePlugin(id);
    expect(store.runtime.getStatus('plugin:consumer')?.state).toBe('waiting');
  } finally {
    stop();
  }
});
