import { describe, expect, it } from 'vitest';
import { PluginRuntime, ScopedService } from '@vladkutnyakov/qapi-plugin-runtime';
import type { HostBridge, PluginSecrets } from '@vladkutnyakov/qapi-plugin-sdk';
import { setHost } from '../src/host';
import { secretsService } from '../src/secrets';

function servicesFor(host: HostBridge) {
  setHost(host);
  const runtime = new PluginRuntime();
  runtime.provide('secrets', new ScopedService(secretsService));
  const services = new Map<string, PluginSecrets>();
  for (const id of ['plugin:a', 'plugin:b']) {
    runtime.load(id, {
      inject: ['secrets'],
      apply(ctx) {
        services.set(id, ctx.get<PluginSecrets>('secrets')!);
      },
    });
  }
  return { runtime, a: services.get('plugin:a')!, b: services.get('plugin:b')! };
}

describe('сервис секретов плагинов', () => {
  it('привязывает операции к id потребителя и изолирует плагины', async () => {
    const stored = new Map<string, string>();
    const calls: string[] = [];
    const host = {
      secrets: {
        async get(pluginId: string, key: string) {
          calls.push(`get:${pluginId}:${key}`);
          return stored.get(`${pluginId}\0${key}`) ?? null;
        },
        async set(pluginId: string, key: string, value: string) {
          calls.push(`set:${pluginId}:${key}`);
          stored.set(`${pluginId}\0${key}`, value);
        },
        async remove(pluginId: string, key: string) {
          calls.push(`remove:${pluginId}:${key}`);
          stored.delete(`${pluginId}\0${key}`);
        },
      },
    } as unknown as HostBridge;
    const { runtime, a, b } = servicesFor(host);
    try {
      await a.set('key', 'A');
      await b.set('key', 'B');
      expect(await a.get('key')).toBe('A');
      expect(await b.get('key')).toBe('B');
      await a.remove('key');
      expect(await a.get('key')).toBeNull();
      expect(await b.get('key')).toBe('B');
      expect(calls).toContain('set:plugin:a:key');
      expect(calls).toContain('set:plugin:b:key');
    } finally {
      runtime.dispose();
    }
  });

  it('не глотает ошибки хранилища', async () => {
    const host = {
      secrets: {
        async get() { throw new Error('storage down'); },
        async set() { throw new Error('storage down'); },
        async remove() { throw new Error('storage down'); },
      },
    } as unknown as HostBridge;
    const { runtime, a } = servicesFor(host);
    try {
      await expect(a.get('key')).rejects.toThrow('storage down');
      await expect(a.set('key', 'value')).rejects.toThrow('storage down');
      await expect(a.remove('key')).rejects.toThrow('storage down');
    } finally {
      runtime.dispose();
    }
  });

  it('не регистрирует сервис, если оболочка не поддерживает секреты', () => {
    setHost({} as HostBridge);
    const runtime = new PluginRuntime();
    let observed: unknown = 'unset';
    runtime.load('plugin:a', { inject: [], apply(ctx) { observed = ctx.get('secrets'); } });
    try {
      expect(observed).toBeUndefined();
    } finally {
      runtime.dispose();
    }
  });
});
