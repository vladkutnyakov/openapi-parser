import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isAuthVaultAvailable, loadAuthVault, saveAuthVault } from '../src/auth-vault';

const state = vi.hoisted(() => ({ userData: '', available: true, backend: 'gnome_libsecret' }));

vi.mock('electron', () => ({
  app: { getPath: () => state.userData },
  safeStorage: {
    isEncryptionAvailable: () => state.available,
    getSelectedStorageBackend: () => state.backend,
    encryptString: (data: string) => Buffer.from(`enc:${data}`, 'utf-8'),
    decryptString: (data: Buffer) => {
      const value = data.toString('utf-8');
      if (!value.startsWith('enc:')) throw new Error('corrupt vault');
      return value.slice(4);
    },
  },
}));

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');

describe('auth vault', () => {
  beforeEach(async () => {
    state.userData = await mkdtemp(join(tmpdir(), 'qapi-auth-vault-'));
    state.available = true;
    state.backend = 'gnome_libsecret';
  });

  afterEach(async () => {
    if (platformDescriptor) Object.defineProperty(process, 'platform', platformDescriptor);
    await rm(state.userData, { recursive: true, force: true });
  });

  it('сохраняет и читает профили в зашифрованном файле', async () => {
    expect(await loadAuthVault()).toBeNull();
    await saveAuthVault('{"profiles":[]}');
    expect(await loadAuthVault()).toBe('{"profiles":[]}');
  });

  it('не читает и не пишет без системного шифрования', async () => {
    state.available = false;
    expect(isAuthVaultAvailable()).toBe(false);
    await expect(saveAuthVault('secret')).rejects.toThrow();
    await expect(loadAuthVault()).rejects.toThrow();
  });

  it('повреждённый или пустой файл — ошибка, а не пустое хранилище', async () => {
    await writeFile(join(state.userData, 'auth-profiles.bin'), 'not-a-vault');
    await expect(loadAuthVault()).rejects.toThrow();
    await writeFile(join(state.userData, 'auth-profiles.bin'), '');
    await expect(loadAuthVault()).rejects.toThrow();
  });

  it('отключает хранилище на Linux с basic_text', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    state.backend = 'basic_text';
    expect(isAuthVaultAvailable()).toBe(false);
    await expect(saveAuthVault('secret')).rejects.toThrow();
    await expect(loadAuthVault()).rejects.toThrow();
    state.backend = 'gnome_libsecret';
    expect(isAuthVaultAvailable()).toBe(true);
  });
});
