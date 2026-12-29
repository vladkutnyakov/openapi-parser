import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const cliDir = dirname(fileURLToPath(import.meta.url));

// TS-библиотека генерации/проверки типов живёт в отдельном репозитории-плагине.
// Соседний checkout удобен при разработке; иначе берём пакет из node_modules.
const envDir = process.env.OPENAPI_TYPES_PLUGIN;
const siblingEntry = resolve(cliDir, '../../../qapi-types-plugin/src/core/index.ts');
let pluginEntry;
if (envDir) {
  pluginEntry = resolve(envDir, 'src/core/index.ts');
} else if (existsSync(siblingEntry)) {
  pluginEntry = siblingEntry;
} else {
  try {
    pluginEntry = createRequire(import.meta.url).resolve('@vladkutnyakov/qapi-types-plugin');
  } catch {
    pluginEntry = '';
  }
}

if (!pluginEntry || !existsSync(pluginEntry)) {
  console.error(
    'Плагин qapi-types-plugin не найден: установите @vladkutnyakov/qapi-types-plugin или укажите ' +
      'путь к репозиторию плагина в OPENAPI_TYPES_PLUGIN.',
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
    '@vladkutnyakov/qapi-types-plugin': pluginEntry,
    '@qapi/node': createRequire(import.meta.url).resolve('@qapi/node'),
    '@vladkutnyakov/qapi-core/errors': createRequire(import.meta.url).resolve('@vladkutnyakov/qapi-core/errors'),
    '@vladkutnyakov/qapi-core': createRequire(import.meta.url).resolve('@vladkutnyakov/qapi-core'),
  },
});
