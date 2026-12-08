import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Права на симлинки. electron-builder вшивает иконку и метаданные в exe через
 * winCodeSign, а распаковка этого архива создаёт симлинки (macOS-овые dylib).
 * Без права на симлинки упаковка падает внутри 7za невнятным «Cannot create
 * symbolic link» — проверяем заранее и говорим, что запускать от администратора.
 *
 * Штатный путь: сборка exe идёт из терминала с повышенными правами.
 * Режим разработчика Windows даёт то же право без админа.
 */
if (process.platform === 'win32') {
  const dir = mkdtempSync(join(tmpdir(), 'openapi-symlink-'));
  let allowed = true;
  try {
    symlinkSync(join(dir, 'target'), join(dir, 'link'), 'file');
  } catch {
    allowed = false;
  }
  rmSync(dir, { recursive: true, force: true });

  if (!allowed) {
    console.error(
      'Нет права создавать симлинки — упаковка exe не пройдёт.\n' +
        'Запустите сборку из терминала от администратора: npm run app:dist\n' +
        '(альтернатива — включить режим разработчика Windows).',
    );
    process.exit(1);
  }
}
