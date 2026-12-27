import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const cliDir = dirname(fileURLToPath(import.meta.url));

// TS-библиотека генерации/проверки типов живёт в отдельном репозитории-плагине.
// По умолчанию ищем его рядом с монорепой, путь можно переопределить окружением.
const pluginDir = resolve(
  process.env.OPENAPI_TYPES_PLUGIN || resolve(cliDir, '../../../openapi-types-plugin'),
);
const pluginEntry = resolve(pluginDir, 'src/core/index.ts');

if (!existsSync(pluginEntry)) {
  console.error(
    `Плагин openapi-types-plugin не найден: ожидается ${pluginEntry}\n` +
      'Укажите путь к репозиторию плагина в переменной окружения OPENAPI_TYPES_PLUGIN.',
  );
  process.exit(1);
}

// Бандл в один файл, как у остальных оболочек: ядро лежит в соседнем пакете
// воркспейса, а CLI должен запускаться обычным `node` без сборщика.
await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/qapi.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  banner: { js: '#!/usr/bin/env node' },
  sourcemap: true,
  alias: {
    '@qapi/types-plugin': pluginEntry,
    '@qapi/node': createRequire(import.meta.url).resolve('@qapi/node'),
    '@qapi/core/errors': createRequire(import.meta.url).resolve('@qapi/core/errors'),
    '@qapi/core': createRequire(import.meta.url).resolve('@qapi/core'),
  },
});
