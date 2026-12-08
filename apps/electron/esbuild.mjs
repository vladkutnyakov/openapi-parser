import { build } from 'esbuild';

// main и preload собираются в CommonJS: Electron грузит их через require, а вшивание
// core в бандл снимает вопрос симлинков воркспейса в собранном приложении.
await build({
  entryPoints: ['src/main.ts', 'src/preload.ts'],
  outdir: 'out',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: true,
});
