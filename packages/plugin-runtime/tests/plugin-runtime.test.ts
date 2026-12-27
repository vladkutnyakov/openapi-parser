import { describe, expect, it } from 'vitest';
import {
  compilePlugin,
  PluginRuntime,
  ScopedService,
  type CompiledPlugin,
  type PluginStorage,
} from '../src/index';

function compiled(code: string) {
  const result = compilePlugin(code);
  expect(result.error).toBeNull();
  if (!result.plugin) throw new Error('plugin was not compiled');
  return result.plugin;
}

function sharedStorages() {
  const data = new Map<string, Map<string, string>>();
  const storage = (id: string): PluginStorage => {
    let own = data.get(id);
    if (!own) {
      own = new Map();
      data.set(id, own);
    }
    const map = own;
    return {
      get: (key) => map.get(key) ?? null,
      set: (key, value) => {
        map.set(key, value);
      },
      remove: (key) => {
        map.delete(key);
      },
    };
  };
  return { data, storage };
}

describe('compilePlugin', () => {
  it('компилирует объект с apply и inject', () => {
    const result = compilePlugin(`({
      inject: ['service', 'service'],
      apply(ctx) { ctx.storage.set('ok', '1') },
    })`);
    expect(result.error).toBeNull();
    expect(result.plugin?.inject).toEqual(['service']);
    expect(typeof result.plugin?.apply).toBe('function');
  });

  it('компилирует функцию как плагин', () => {
    const result = compilePlugin(`((ctx) => ctx.storage.set('ok', '1'))`);
    expect(result.error).toBeNull();
    expect(result.plugin?.inject).toEqual([]);
  });

  it('синтаксическая ошибка возвращает код, а не бросает', () => {
    const result = compilePlugin(`({ apply( })`);
    expect(result.error?.code).toBe('plugins.compileFailed');
    expect(result.error?.params?.message).toBeTruthy();
    expect(result.plugin).toBeNull();
  });

  it('объект без функции apply отклоняется', () => {
    expect(compilePlugin(`({ apply: 5 })`).error?.code).toBe('plugins.missingApply');
    expect(compilePlugin(`({ name: 'x' })`).error?.code).toBe('plugins.missingApply');
  });

  it('не-объект и пустой код отклоняются', () => {
    expect(compilePlugin('42').error?.code).toBe('plugins.invalidDefinition');
    expect(compilePlugin('').error?.code).toBe('plugins.invalidDefinition');
  });

  it('некорректный inject отклоняется', () => {
    expect(compilePlugin(`({ inject: 'service', apply() {} })`).error?.code).toBe('plugins.badInject');
    expect(compilePlugin(`({ inject: ['service', 5], apply() {} })`).error?.code).toBe('plugins.badInject');
  });
});

describe('PluginRuntime', () => {
  it('привязывает сервис к потребителю и снимает его эффекты при потере зависимости', () => {
    const runtime = new PluginRuntime();
    const active = new Set<string>();
    const service = new ScopedService(ctx => ({
      register() {
        ctx.effect(() => {
          active.add(ctx.pluginId);
          return () => { active.delete(ctx.pluginId); };
        });
      },
    }));
    const remove = runtime.provide('views', service);
    for (const id of ['one', 'two']) {
      runtime.load(id, {
        inject: ['views'],
        apply(ctx) {
          expect(ctx.get('views')).toBe(ctx.views);
          ctx.get<{ register(): void }>('views')!.register();
        },
      });
    }
    expect([...active]).toEqual(['one', 'two']);
    runtime.unload('one');
    expect([...active]).toEqual(['two']);
    remove();
    expect([...active]).toEqual([]);
    runtime.provide('views', service);
    expect([...active]).toEqual(['two']);
  });

  it('inject ждёт сервис, зависящий плагин перезапускается после провайдера', () => {
    const { data, storage } = sharedStorages();
    const runtime = new PluginRuntime({ storage });

    runtime.load(
      'consumer',
      compiled(`({
        inject: ['derived'],
        apply(ctx) {
          ctx.storage.set('saw', String(ctx.derived.answer));
          ctx.effect(() => () => ctx.storage.set('stopped', 'yes'));
        },
      })`),
    );
    expect(runtime.getStatus('consumer')).toEqual({ state: 'waiting', missing: ['derived'] });

    const producer = compiled(`({
      inject: ['base'],
      apply(ctx) {
        ctx.storage.set('started', 'yes');
        ctx.provide('derived', { answer: ctx.base.value + 1 });
        ctx.effect(() => () => ctx.storage.set('disposed', 'yes'));
      },
    })`);
    runtime.provide('base', { value: 1 });
    runtime.load('producer', producer);

    expect(runtime.getStatus('producer')).toEqual({ state: 'active', missing: [] });
    expect(runtime.getStatus('consumer')).toEqual({ state: 'active', missing: [] });
    expect(data.get('producer')?.get('started')).toBe('yes');
    expect(data.get('consumer')?.get('saw')).toBe('2');
    expect(runtime.getService<{ answer: number }>('derived')?.answer).toBe(2);

    runtime.unload('producer');
    expect(data.get('producer')?.get('disposed')).toBe('yes');
    expect(data.get('consumer')?.get('stopped')).toBe('yes');
    expect(runtime.getStatus('consumer')).toEqual({ state: 'waiting', missing: ['derived'] });
    expect(runtime.getService('derived')).toBeUndefined();

    runtime.load('producer', producer);
    expect(runtime.getStatus('consumer')).toEqual({ state: 'active', missing: [] });
    expect(data.get('consumer')?.get('stopped')).toBe('yes');
    expect(runtime.getService<{ answer: number }>('derived')?.answer).toBe(2);
  });

  it('ошибка apply изолируется: остальные плагины работают, статус failed с текстом', () => {
    const runtime = new PluginRuntime();
    runtime.load(
      'broken',
      compiled(`({ apply() { throw new Error('boom') } })`),
    );
    runtime.load('healthy', compiled(`({ apply(ctx) { ctx.storage.set('ok', 'yes') } })`));

    expect(runtime.getStatus('broken')).toMatchObject({ state: 'failed', error: 'boom' });
    expect(runtime.getStatus('healthy')).toEqual({ state: 'active', missing: [] });
  });

  it('async apply: статус starting, затем active', async () => {
    const { data, storage } = sharedStorages();
    const runtime = new PluginRuntime({ storage });
    runtime.load(
      'slow',
      compiled(`(async (ctx) => {
        await Promise.resolve();
        ctx.storage.set('done', 'yes');
      })`),
    );
    expect(runtime.getStatus('slow')?.state).toBe('starting');

    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.getStatus('slow')).toEqual({ state: 'active', missing: [] });
    expect(data.get('slow')?.get('done')).toBe('yes');
  });

  it('события видят плагины, ошибка одного слушателя не мешает другому, слушатели снимаются', () => {
    const { data, storage } = sharedStorages();
    const errors: string[] = [];
    const runtime = new PluginRuntime({
      storage,
      onError: (id, message) => errors.push(`${id}:${message}`),
    });

    runtime.load(
      'bad-listener',
      compiled(`({ apply(ctx) { ctx.on('demo/changed', () => { throw new Error('listener boom') }) } })`),
    );
    runtime.load(
      'good-listener',
      compiled(`({
        apply(ctx) {
          ctx.on('demo/changed', ({ source }) => ctx.storage.set('source', source));
        },
      })`),
    );

    runtime.emit('demo/changed', { source: 'a.json' });
    expect(data.get('good-listener')?.get('source')).toBe('a.json');
    expect(errors).toEqual(['bad-listener:listener boom']);

    runtime.unload('good-listener');
    runtime.emit('demo/changed', { source: 'b.json' });
    expect(data.get('good-listener')?.get('source')).toBe('a.json');
  });

  it('effect выполняется в обратном порядке и ровно один раз', () => {
    const { data, storage } = sharedStorages();
    const runtime = new PluginRuntime({ storage });
    const dispose = runtime.provide('unused', null);
    expect(runtime.getService('unused')).toBeNull();
    dispose();
    expect(runtime.getService('unused')).toBeUndefined();

    runtime.load(
      'effects',
      compiled(`({
        apply(ctx) {
          ctx.effect(() => () => ctx.storage.set('order', (ctx.storage.get('order') || '') + '1'));
          ctx.effect(() => () => ctx.storage.set('order', (ctx.storage.get('order') || '') + '2'));
        },
      })`),
    );
    runtime.unload('effects');
    expect(data.get('effects')?.get('order')).toBe('21');
  });

  it('зависимость плагина ждёт активный провайдер, проверяет версию и не путает сервис с плагином', () => {
    const runtime = new PluginRuntime();
    let started = 0;
    runtime.provide('plugin:lib', { value: 1 });
    runtime.load('plugin:consumer', {
      ...compiled(`({ inject: ['plugin:lib'], apply() {} })`),
      version: '1.0.0',
      dependencies: { 'plugin:lib': '1.0.0' },
    });
    expect(runtime.getStatus('plugin:consumer')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:lib'],
    });

    runtime.load('plugin:lib', {
      version: '2.0.0',
      inject: [],
      apply() {
        started++;
      },
    });
    expect(runtime.getStatus('plugin:consumer')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:lib'],
    });

    runtime.load('plugin:lib', {
      version: '1.0.0',
      inject: [],
      apply() {
        started++;
      },
    });
    expect(started).toBe(2);
    expect(runtime.getStatus('plugin:consumer')).toEqual({ state: 'active', missing: [] });
  });

  it('асинхронный провайдер и его ошибка держат зависимых в waiting до замены', async () => {
    const runtime = new PluginRuntime();
    let starts = 0;
    let stops = 0;
    const consumer: CompiledPlugin = {
      version: '1.0.0',
      dependencies: { 'plugin:provider': '1.0.0' },
      inject: [],
      apply(ctx) {
        starts++;
        ctx.effect(() => () => {
          stops++;
        });
      },
    };

    runtime.load('plugin:provider', {
      version: '1.0.0',
      inject: [],
      apply: async () => {
        await Promise.resolve();
      },
    });
    runtime.load('plugin:consumer', consumer);
    expect(runtime.getStatus('plugin:provider')?.state).toBe('starting');
    expect(runtime.getStatus('plugin:consumer')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:provider'],
    });
    expect(starts).toBe(0);

    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.getStatus('plugin:provider')).toEqual({ state: 'active', missing: [] });
    expect(runtime.getStatus('plugin:consumer')).toEqual({ state: 'active', missing: [] });
    expect(starts).toBe(1);

    runtime.load('plugin:provider', {
      version: '1.0.0',
      inject: [],
      apply: async () => {
        throw new Error('provider boom');
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.getStatus('plugin:provider')).toEqual({
      state: 'failed',
      missing: [],
      error: 'provider boom',
    });
    expect(runtime.getStatus('plugin:consumer')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:provider'],
    });
    expect(stops).toBe(1);

    runtime.load('plugin:provider', {
      version: '1.0.0',
      inject: [],
      apply() {},
    });
    expect(runtime.getStatus('plugin:consumer')).toEqual({ state: 'active', missing: [] });
    expect(starts).toBe(2);
  });

  it('транзитивно останавливает и перезапускает зависимых вместе с сервисами', () => {
    const runtime = new PluginRuntime();
    const log: string[] = [];
    const provider = (version: string): CompiledPlugin => ({
      version,
      inject: [],
      apply() {
        log.push(`a:${version}`);
      },
    });
    const middle: CompiledPlugin = {
      version: '1.0.0',
      dependencies: { 'plugin:a': '1.0.0' },
      inject: [],
      apply(ctx) {
        log.push('b:start');
        ctx.provide('derived', { value: 1 });
        ctx.effect(() => () => log.push('b:stop'));
      },
    };
    const leaf: CompiledPlugin = {
      version: '1.0.0',
      dependencies: { 'plugin:b': '1.0.0' },
      inject: ['derived'],
      apply(ctx) {
        log.push(`c:start:${ctx.get<{ value: number }>('derived')?.value}`);
        ctx.effect(() => () => log.push('c:stop'));
      },
    };

    runtime.load('plugin:a', provider('1.0.0'));
    runtime.load('plugin:b', middle);
    runtime.load('plugin:c', leaf);
    expect(log).toEqual(['a:1.0.0', 'b:start', 'c:start:1']);
    expect(runtime.getStatus('plugin:c')).toEqual({ state: 'active', missing: [] });

    runtime.unload('plugin:a');
    expect(log).toEqual(expect.arrayContaining(['b:stop', 'c:stop']));
    expect(runtime.getStatus('plugin:b')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:a'],
    });
    expect(runtime.getStatus('plugin:c')).toEqual({
      state: 'waiting',
      missing: ['derived'],
      missingPlugins: ['plugin:b'],
    });

    runtime.load('plugin:a', provider('2.0.0'));
    expect(runtime.getStatus('plugin:b')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:a'],
    });
    runtime.load('plugin:a', provider('1.0.0'));
    expect(log.slice(-2)).toEqual(['b:start', 'c:start:1']);
    expect(runtime.getStatus('plugin:c')).toEqual({ state: 'active', missing: [] });
  });

  it('цикл зависимостей не зависает, показывает участников и разблокируется при разрыве', () => {
    const runtime = new PluginRuntime();
    let started = 0;
    runtime.load('plugin:a', {
      version: '1.0.0',
      dependencies: { 'plugin:b': '1.0.0' },
      inject: [],
      apply() {
        started++;
      },
    });
    runtime.load('plugin:b', {
      version: '1.0.0',
      dependencies: { 'plugin:a': '1.0.0' },
      inject: [],
      apply() {
        started++;
      },
    });
    runtime.load('plugin:c', {
      version: '1.0.0',
      dependencies: { 'plugin:a': '1.0.0' },
      inject: [],
      apply() {
        started++;
      },
    });

    expect(started).toBe(0);
    expect(runtime.getStatus('plugin:a')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:b'],
      cycle: ['plugin:a', 'plugin:b'],
    });
    expect(runtime.getStatus('plugin:b')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:a'],
      cycle: ['plugin:a', 'plugin:b'],
    });
    expect(runtime.getStatus('plugin:c')).toEqual({
      state: 'waiting',
      missing: [],
      missingPlugins: ['plugin:a'],
    });

    runtime.load('plugin:b', {
      version: '1.0.0',
      inject: [],
      apply() {
        started++;
      },
    });
    expect(runtime.getStatus('plugin:a')).toEqual({ state: 'active', missing: [] });
    expect(runtime.getStatus('plugin:b')).toEqual({ state: 'active', missing: [] });
    expect(runtime.getStatus('plugin:c')).toEqual({ state: 'active', missing: [] });
    expect(started).toBe(3);
  });
});
