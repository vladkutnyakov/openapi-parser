import { describe, expect, it } from 'vitest';
import { compilePlugin, PluginRuntime, ScopedService } from '@vladkutnyakov/qapi-plugin-runtime';
import { CommandRegistry, PLUGIN_EXAMPLE } from '../src/commands';

function compiled(code: string) {
  const result = compilePlugin(code);
  expect(result.error).toBeNull();
  if (!result.plugin) throw new Error('plugin was not compiled');
  return result.plugin;
}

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

describe('scoped commands', () => {
  it('плагин регистрирует команду и теряет её при выгрузке', async () => {
    const commands = new CommandRegistry();
    const runtime = new PluginRuntime();
    runtime.provide('commands', new ScopedService(ctx => commands.scoped(ctx)));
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

  it('префикс builtin: доступен только встроенным плагинам', () => {
    const commands = new CommandRegistry();
    const runtime = new PluginRuntime();
    runtime.provide('commands', new ScopedService(ctx => commands.scoped(ctx)));
    runtime.load(
      'user',
      compiled(`({
        inject: ['commands'],
        apply(ctx) {
          ctx.commands.register({ id: 'builtin:taken', title: 'Taken', run() {} });
        },
      })`),
    );
    runtime.load(
      'builtin:host',
      compiled(`({
        inject: ['commands'],
        apply(ctx) {
          ctx.commands.register({ id: 'builtin:allowed', title: 'Allowed', run() {} });
        },
      })`),
    );

    expect(runtime.getStatus('user')).toMatchObject({ state: 'failed', error: 'Reserved command id' });
    expect(commands.list().map((command) => command.id)).toEqual(['builtin:allowed']);
  });
});

describe('PLUGIN_EXAMPLE', () => {
  it('пример из окна плагинов компилируется и стартует со всеми сервисами', () => {
    const runtime = new PluginRuntime();
    const tabs = new Set<string>();
    runtime.load('host', {
      inject: [],
      apply(ctx) {
        ctx.provideScoped('ui', consumer => ({
          registerTab({ id }: { id: string }) {
            consumer.effect(() => {
              tabs.add(id);
              return () => { tabs.delete(id); };
            });
          },
        }));
      },
    });
    runtime.load('example', compiled(PLUGIN_EXAMPLE));
    expect([...tabs]).toEqual(['example/operation']);
    runtime.unload('example');
    expect(tabs.size).toBe(0);
  });
});
