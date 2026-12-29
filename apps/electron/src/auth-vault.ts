import { app, safeStorage } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const VAULT_FILE = 'auth-profiles.bin';

/** basic_text на Linux шифрует ключом в памяти — это не защищённое хранилище. */
export function isAuthVaultAvailable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
}

/** null — профилей ещё нет; ошибки чтения и расшифровки пробрасываем, чтобы не затереть их. */
export async function loadAuthVault(): Promise<string | null> {
  if (!isAuthVaultAvailable()) throw new Error('auth vault is not available');
  const path = join(app.getPath('userData'), VAULT_FILE);
  let raw: string;
  try {
    raw = (await readFile(path, 'utf-8')).trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  if (!raw) throw new Error('auth vault is corrupt');
  return safeStorage.decryptString(Buffer.from(raw, 'base64'));
}

export async function saveAuthVault(data: string): Promise<void> {
  if (!isAuthVaultAvailable()) throw new Error('auth vault is not available');
  const dir = app.getPath('userData');
  const encrypted = safeStorage.encryptString(data).toString('base64');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, VAULT_FILE), encrypted, 'utf-8');
}
