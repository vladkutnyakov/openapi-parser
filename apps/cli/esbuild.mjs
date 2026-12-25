import { build } from 'esbuild';

// Бандл в один файл, как у остальных оболочек: ядро лежит в соседнем пакете
// воркспейса, а CLI должен запускаться обычным `node` без сборщика.
await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/openapi-parser.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  banner: { js: '#!/usr/bin/env node' },
  sourcemap: true,
});
