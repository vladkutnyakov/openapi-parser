import { describe, expect, it } from 'vitest';
import sampleSpec from './fixtures/sample-spec.json';
import { buildEndpointIndex } from '../src/endpoint-index';
import { generateBlocksWithErrors } from '../src/generator';
import type { OpenApiSpec } from '../src/openapi-types';
import {
  CommandRegistry,
  compilePlugin,
  composeHooks,
  HookRegistry,
  PLUGIN_EXAMPLE,
  PluginRuntime,
  ScopedService,
  type PluginStorage,
} from '../src/plugins';

const spec = sampleSpec as unknown as OpenApiSpec;
const index = buildEndpointIndex(spec);

function entry(id: string) {
  const found = index.find((item) => item.id === id);
  if (!found) throw new Error(`endpoint not found: ${id}`);
  return found;
}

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
      inject: ['hooks', 'hooks'],
      apply(ctx) { ctx.storage.set('ok', '1') },
    })`);
    expect(result.error).toBeNull();
    expect(result.plugin?.inject).toEqual(['hooks']);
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
    expect(compilePlugin(`({ inject: 'hooks', apply() {} })`).error?.code).toBe('plugins.badInject');
    expect(compilePlugin(`({ inject: ['hooks', 5], apply() {} })`).error?.code).toBe('plugins.badInject');
  });
});

describe('HookRegistry', () => {
  it('хуки плагинов имеют приоритет над пресетом, undefined передаёт ход дальше', () => {
    const combined = composeHooks([
      {
        scalar(s) {
          return s.type === 'integer' ? 'bigint' : undefined;
        },
      },
      {
        scalar() {
          return 'number';
        },
      },
    ]);
    const scalar = combined.scalar;
    if (!scalar) throw new Error('scalar hook missing');

    expect(scalar({ type: 'integer', source: 'response', schema: {} })).toBe('bigint');
    expect(scalar({ type: 'string', source: 'response', schema: {} })).toBe('number');
  });

  it('регистрация проверяет хуки и отзывается', () => {
    const registry = new HookRegistry();
    let changes = 0;
    registry.subscribe(() => changes++);

    expect(() => registry.register({ field: 'nope' } as never)).toThrow(/field/);

    const dispose = registry.register({ docs: () => [] });
    expect(changes).toBe(1);
    expect(registry.snapshot().docs).toBeTypeOf('function');

    dispose();
    expect(changes).toBe(2);
    expect(registry.snapshot()).toEqual({});
  });

  it('плагин через сервис hooks меняет генерацию, выгрузка возвращает дефолт', () => {
    const hooks = new HookRegistry();
    const runtime = new PluginRuntime();
    runtime.provide('hooks', hooks);
    runtime.load(
      'no-docs',
      compiled(`({
        inject: ['hooks'],
        apply(ctx) {
          ctx.hooks.register({ docs() { return [] } });
        },
      })`),
    );

    const target = entry('get /users/{id}');
    const withPlugin = generateBlocksWithErrors(spec, target, hooks.snapshot()).blocks
      .map((block) => block.code)
      .join('\n');
    expect(withPlugin).not.toContain('/**');
    expect(withPlugin).toContain('export interface UserResponseDto {');

    runtime.unload('no-docs');
    const withoutPlugin = generateBlocksWithErrors(spec, target, hooks.snapshot()).blocks
      .map((block) => block.code)
      .join('\n');
    expect(withoutPlugin).toContain('/**');
  });
});

describe('CommandRegistry', () => {
  it('регистрирует, запускает и снимает команду', async () => {
    const registry = new CommandRegistry();
    const dispose = registry.register({
      id: 'test/ping',
      title: 'Ping',
      run() {
        throw new Error('not expected');
      },
    });
    expect(registry.list().map((command) => command.id)).toEqual(['test/ping']);
    await expect(registry.run('test/ping')).rejects.toThrow('not expected');
    dispose();
    expect(registry.list()).toEqual([]);
    await expect(registry.run('test/ping')).rejects.toThrow(/not registered/);
  });

  it('дубликат id и некорректная команда отклоняются', () => {
    const registry = new CommandRegistry();
    registry.register({ id: 'test/a', title: 'A', run() {} });
    expect(() => registry.register({ id: 'test/a', title: 'B', run() {} })).toThrow(/already registered/);
    expect(() => registry.register({ id: '', title: 'A', run() {} })).toThrow(/id/);
    expect(() => registry.register({ id: 'test/b', title: '', run() {} })).toThrow(/title/);
    expect(() => registry.register({ id: 'test/c', title: 'C', run: null as never })).toThrow(/run/);
  });
});

describe('PLUGIN_EXAMPLE', () => {
  it('пример из окна плагинов компилируется и стартует со всеми сервисами', () => {
    const hooks = new HookRegistry();
    const commands = new CommandRegistry();
    const runtime = new PluginRuntime();
    runtime.provide('hooks', hooks);
    runtime.provide('commands', commands);
    runtime.load('example', compiled(PLUGIN_EXAMPLE));
    expect(runtime.getStatus('example')).toEqual({ state: 'active', missing: [] });
    expect(hooks.snapshot().docs).toBeTypeOf('function');
    runtime.unload('example');
    expect(hooks.snapshot()).toEqual({});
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
      compiled(`({ apply(ctx) { ctx.on('spec/cleared', () => { throw new Error('listener boom') }) } })`),
    );
    runtime.load(
      'good-listener',
      compiled(`({
        apply(ctx) {
          ctx.on('spec/cleared', ({ source }) => ctx.storage.set('source', source));
        },
      })`),
    );

    runtime.emit('spec/cleared', { source: 'a.json' });
    expect(data.get('good-listener')?.get('source')).toBe('a.json');
    expect(errors).toEqual(['bad-listener:listener boom']);

    runtime.unload('good-listener');
    runtime.emit('spec/cleared', { source: 'b.json' });
    expect(data.get('good-listener')?.get('source')).toBe('a.json');
  });

  it('плагин регистрирует команду и теряет её при выгрузке', async () => {
    const commands = new CommandRegistry();
    const runtime = new PluginRuntime({ storage: sharedStorages().storage });
    runtime.provide('commands', commands);
    runtime.load(
      'counter',
      compiled(`({
        inject: ['commands'],
        apply(ctx) {
          ctx.commands.register({
            id: 'counter/inc',
            title: 'Increment',
            run() {
              const next = Number(ctx.storage.get('n') || 0) + 1;
              ctx.storage.set('n', String(next));
            },
          });
        },
      })`),
    );

    await commands.run('counter/inc');
    expect(commands.list().map((command) => command.id)).toEqual(['counter/inc']);
    runtime.unload('counter');
    expect(commands.list()).toEqual([]);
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
});
