import { app, safeStorage } from 'electron';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SECRETS_DIR = 'plugin-secrets';

/** basic_text на Linux шифрует ключом в памяти — это не защищённое хранилище. */
export function isPluginSecretsAvailable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text';
}

function secretPath(pluginId: string): string {
  const name = createHash('sha256').update(pluginId).digest('hex');
  return join(app.getPath('userData'), SECRETS_DIR, `${name}.bin`);
}

function assertAvailable(): void {
  if (!isPluginSecretsAvailable()) throw new Error('plugin secret storage is not available');
}

function assertPluginId(pluginId: unknown): asserts pluginId is string {
  if (typeof pluginId !== 'string' || !pluginId.trim()) {
    throw new TypeError('plugin id must be a non-empty string');
  }
}

function assertKey(key: unknown): asserts key is string {
  if (typeof key !== 'string') throw new TypeError('secret key must be a string');
}

function assertValue(value: unknown): asserts value is string {
  if (typeof value !== 'string') throw new TypeError('secret value must be a string');
}

async function readSecrets(pluginId: string): Promise<Record<string, string>> {
  assertAvailable();
  let raw: string;
  try {
    raw = (await readFile(secretPath(pluginId), 'utf-8')).trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null);
    throw e;
  }
  if (!raw) throw new Error('plugin secrets are corrupt');
  let parsed: unknown;
  try {
    parsed = JSON.parse(safeStorage.decryptString(Buffer.from(raw, 'base64')));
  } catch {
    throw new Error('plugin secrets are corrupt');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('plugin secrets are corrupt');
  }
  const result: Record<string, string> = Object.create(null);
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') throw new Error('plugin secrets are corrupt');
    result[key] = value;
  }
  return result;
}

async function writeSecrets(pluginId: string, secrets: Record<string, string>): Promise<void> {
  assertAvailable();
  const encrypted = safeStorage.encryptString(JSON.stringify(secrets)).toString('base64');
  await mkdir(join(app.getPath('userData'), SECRETS_DIR), { recursive: true });
  await writeFile(secretPath(pluginId), encrypted, 'utf-8');
}

let queue: Promise<void> = Promise.resolve();

function serial<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task);
  queue = result.then(() => undefined, () => undefined);
  return result;
}

export function getPluginSecret(pluginId: string, key: string): Promise<string | null> {
  return serial(async () => {
    assertPluginId(pluginId);
    assertKey(key);
    const secrets = await readSecrets(pluginId);
    return Object.prototype.hasOwnProperty.call(secrets, key) ? secrets[key] : null;
  });
}

export function setPluginSecret(pluginId: string, key: string, value: string): Promise<void> {
  return serial(async () => {
    assertPluginId(pluginId);
    assertKey(key);
    assertValue(value);
    const secrets = await readSecrets(pluginId);
    secrets[key] = value;
    await writeSecrets(pluginId, secrets);
  });
}

export function removePluginSecret(pluginId: string, key: string): Promise<void> {
  return serial(async () => {
    assertPluginId(pluginId);
    assertKey(key);
    const secrets = await readSecrets(pluginId);
    if (!Object.prototype.hasOwnProperty.call(secrets, key)) return;
    delete secrets[key];
    await writeSecrets(pluginId, secrets);
  });
}
