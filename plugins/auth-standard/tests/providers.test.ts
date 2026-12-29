import { describe, expect, it } from 'vitest';
import type { AuthProvider } from '@vladkutnyakov/qapi-plugin-sdk';
import { authProviders, authStandardPlugin } from '../src/index';

function provider(id: string): AuthProvider {
  const found = authProviders.find(entry => entry.id === id);
  if (!found) throw new Error(`Missing provider ${id}`);
  return found;
}

describe('встроенные схемы авторизации', () => {
  it('регистрирует все провайдеры', () => {
    const active = new Map<string, AuthProvider>();
    const ctx = {
      pluginId: authStandardPlugin.id,
      auth: {
        registerProvider(value: AuthProvider) {
          if (active.has(value.id)) throw new Error(`Duplicate provider ${value.id}`);
          active.set(value.id, value);
          return () => { active.delete(value.id); };
        },
      },
    };
    authStandardPlugin.apply(ctx as never);

    expect([...active.keys()]).toEqual(['bearer', 'basic', 'apiKey', 'cookie', 'custom']);
  });

  it('bearer подставляет токен в заголовок Authorization', () => {
    const bearer = provider('bearer');
    expect(bearer.fields).toEqual([{ key: 'token', label: 'authProvider.token', secret: true }]);
    expect(bearer.rules).toEqual([
      { target: 'header', name: 'Authorization', value: 'Bearer {{token}}' },
    ]);
  });

  it('basic кодирует username:password', () => {
    const basic = provider('basic');
    expect(basic.fields.map(field => field.key)).toEqual(['username', 'password']);
    expect(basic.fields.find(field => field.key === 'password')?.secret).toBe(true);
    expect(basic.rules).toEqual([
      { target: 'header', name: 'Authorization', value: '{{username}}:{{password}}', basic: true },
    ]);
  });

  it('apiKey выбирает место по полю location и подставляет имя/значение', () => {
    const apiKey = provider('apiKey');
    expect(apiKey.fields.find(field => field.key === 'location')?.options).toEqual(['header', 'query', 'cookie']);
    expect(apiKey.fields.find(field => field.key === 'value')?.secret).toBe(true);
    expect(apiKey.rules).toEqual([{ target: '{{location}}', name: '{{name}}', value: '{{value}}' }]);
  });

  it('cookie и custom используют свои цели', () => {
    expect(provider('cookie').rules).toEqual([{ target: 'cookie', name: '{{name}}', value: '{{value}}' }]);
    expect(provider('custom').rules).toEqual([{ target: 'header', name: '{{name}}', value: '{{value}}' }]);
  });

  it('label-поля — ключи словаря, а не готовый текст', () => {
    for (const entry of authProviders) {
      expect(entry.name.startsWith('authProvider.')).toBe(true);
      for (const field of entry.fields) expect(field.label.startsWith('authProvider.')).toBe(true);
    }
  });
});
