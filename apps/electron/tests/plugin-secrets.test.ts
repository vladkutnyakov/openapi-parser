import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getPluginSecret,
  isPluginSecretsAvailable,
  removePluginSecret,
  setPluginSecret,
} from '../src/plugin-secrets';

const state = vi.hoisted(() => ({
  userData: '',
  available: true,
  backend: 'gnome_libsecret',
  encryptError: '',
}));

vi.mock('electron', () => ({
  app: { getPath: () => state.userData },
  safeStorage: {
    isEncryptionAvailable: () => state.available,
    getSelectedStorageBackend: () => state.backend,
    encryptString: (data: string) => {
      if (state.encryptError) throw new Error(state.encryptError);
      return Buffer.from(`enc:${data}`, 'utf-8');
    },
    decryptString: (data: Buffer) => {
      const value = data.toString('utf-8');
      if (!value.startsWith('enc:')) throw new Error('corrupt secrets');
      return value.slice(4);
    },
  },
}));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

function secretPath(pluginId: string): string {
  const name = createHash('sha256').update(pluginId).digest('hex');
  return join(state.userData, 'plugin-secrets', `${name}.bin`);
}

describe('plugin secrets', () => {
  beforeEach(async () => {
    state.userData = await mkdtemp(join(tmpdir(), 'qapi-plugin-secrets-'));
    state.available = true;
    state.backend = 'gnome_libsecret';
    state.encryptError = '';
  });

  afterEach(async () => {
    if (platformDescriptor) Object.defineProperty(process, 'platform', platformDescriptor);
    await rm(state.userData, { recursive: true, force: true });
  });

  it('изолирует секреты по id плагина и не трогает auth vault', async () => {
    const authPath = join(state.userData, 'auth-profiles.bin');
    await writeFile(authPath, 'enc:profiles');
    await setPluginSecret('plugin:a', 'apiKey', 'A');
    await setPluginSecret('plugin:b', 'apiKey', 'B');
    expect(await getPluginSecret('plugin:a', 'apiKey')).toBe('A');
    expect(await getPluginSecret('plugin:b', 'apiKey')).toBe('B');
    expect(await getPluginSecret('plugin:c', 'apiKey')).toBeNull();
    await removePluginSecret('plugin:a', 'apiKey');
    expect(await getPluginSecret('plugin:a', 'apiKey')).toBeNull();
    expect(await getPluginSecret('plugin:b', 'apiKey')).toBe('B');
    await removePluginSecret('plugin:b', 'missing');
    expect(await readFile(authPath, 'utf-8')).toBe('enc:profiles');
  });

  it('сериализует параллельные записи без потери ключей', async () => {
    await Promise.all([
      setPluginSecret('plugin:a', 'one', '1'),
      setPluginSecret('plugin:a', 'two', '2'),
      setPluginSecret('plugin:a', 'three', '3'),
    ]);
    expect(await getPluginSecret('plugin:a', 'one')).toBe('1');
    expect(await getPluginSecret('plugin:a', 'two')).toBe('2');
    expect(await getPluginSecret('plugin:a', 'three')).toBe('3');
  });

  it('не читает и не пишет без системного шифрования', async () => {
    state.available = false;
    expect(isPluginSecretsAvailable()).toBe(false);
    await expect(getPluginSecret('plugin:a', 'key')).rejects.toThrow();
    await expect(setPluginSecret('plugin:a', 'key', 'value')).rejects.toThrow();
    await expect(removePluginSecret('plugin:a', 'key')).rejects.toThrow();
  });

  it('отключает хранилище на Linux с basic_text', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    state.backend = 'basic_text';
    expect(isPluginSecretsAvailable()).toBe(false);
    await expect(setPluginSecret('plugin:a', 'key', 'value')).rejects.toThrow();
    state.backend = 'gnome_libsecret';
    expect(isPluginSecretsAvailable()).toBe(true);
  });

  it('повреждённый или пустой файл — ошибка, а не перезапись', async () => {
    await setPluginSecret('plugin:a', 'key', 'value');
    const path = secretPath('plugin:a');
    await writeFile(path, 'corrupt');
    await expect(getPluginSecret('plugin:a', 'key')).rejects.toThrow();
    await expect(setPluginSecret('plugin:a', 'other', 'value')).rejects.toThrow();
    expect(await readFile(path, 'utf-8')).toBe('corrupt');
    await writeFile(path, '');
    await expect(getPluginSecret('plugin:a', 'key')).rejects.toThrow();
  });

  it('ошибка шифрования не затирает сохранённое значение', async () => {
    await setPluginSecret('plugin:a', 'key', 'old');
    state.encryptError = 'encryption failed';
    await expect(setPluginSecret('plugin:a', 'key', 'new')).rejects.toThrow('encryption failed');
    state.encryptError = '';
    expect(await getPluginSecret('plugin:a', 'key')).toBe('old');
  });

  it('отклоняет неверные типы и пустой id', async () => {
    await expect(getPluginSecret('', 'key')).rejects.toThrow(TypeError);
    await expect(getPluginSecret('plugin:a', 1 as unknown as string)).rejects.toThrow(TypeError);
    await expect(setPluginSecret('plugin:a', 'key', 1 as unknown as string)).rejects.toThrow(TypeError);
    await expect(removePluginSecret('plugin:a', null as unknown as string)).rejects.toThrow(TypeError);
  });
});
