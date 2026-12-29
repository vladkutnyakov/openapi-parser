import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = resolve(root, 'node_modules/typescript/bin/tsc');
const publish = process.argv.includes('--publish');

const packages = [
  {
    dir: 'packages/core',
    publishName: '@vladkutnyakov/qapi-core',
    entries: ['src/index.ts', 'src/errors.ts'],
    exports: {
      '.': { types: './index.d.ts', import: './index.js' },
      './errors': { types: './errors.d.ts', import: './errors.js' },
    },
  },
  {
    dir: 'packages/plugin-runtime',
    publishName: '@vladkutnyakov/qapi-plugin-runtime',
    entries: ['src/index.ts'],
    exports: { '.': { types: './index.d.ts', import: './index.js' } },
  },
  {
    dir: 'packages/plugin-sdk',
    publishName: '@vladkutnyakov/qapi-plugin-sdk',
    entries: ['src/index.ts', 'src/i18n/index.ts', 'src/host.ts', 'src/helpers.ts', 'src/vue/index.ts'],
    external: ['@qapi/core', '@qapi/plugin-runtime', 'vue'],
    copy: ['src/vue/SchemaTree.vue', 'src/vue/operation-pane.css'],
    exports: {
      '.': { types: './index.d.ts', import: './index.js' },
      './i18n': { types: './i18n/index.d.ts', import: './i18n/index.js' },
      './host': { types: './host.d.ts', import: './host.js' },
      './vue': { types: './vue/index.d.ts', import: './vue/index.js' },
      './helpers': { types: './helpers.d.ts', import: './helpers.js' },
      './operation-pane.css': './vue/operation-pane.css',
    },
    dependencies: {
      '@qapi/core': 'npm:@vladkutnyakov/qapi-core@^0.1.0',
      '@qapi/plugin-runtime': 'npm:@vladkutnyakov/qapi-plugin-runtime@^0.1.0',
      vue: '^3.5.18',
    },
  },
];

for (const pkg of packages) {
  const pkgDir = resolve(root, pkg.dir);
  const dist = resolve(pkgDir, 'dist');
  const source = JSON.parse(readFileSync(resolve(pkgDir, 'package.json'), 'utf8'));
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });

  await build({
    entryPoints: pkg.entries.map(entry => resolve(pkgDir, entry)),
    outdir: dist,
    outbase: resolve(pkgDir, 'src'),
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2021',
    external: pkg.external,
    plugins: [{
      name: 'copy-vue',
      setup(b) {
        b.onResolve({ filter: /\.vue$/ }, args => ({ path: args.path, external: true }));
      },
    }],
  });

  execFileSync(process.execPath, [
    tsc, '-p', resolve(pkgDir, 'tsconfig.build.json'),
    '--noEmit', 'false', '--allowImportingTsExtensions', 'false',
    '--declaration', '--emitDeclarationOnly', '--outDir', dist, '--rootDir', resolve(pkgDir, 'src'),
  ], { stdio: 'inherit' });

  for (const file of pkg.copy ?? []) {
    cpSync(resolve(pkgDir, file), resolve(dist, file.replace(/^src\//, '')), { recursive: true });
  }

  writeFileSync(resolve(dist, 'package.json'), JSON.stringify({
    name: pkg.publishName ?? source.name,
    version: source.version,
    type: 'module',
    exports: pkg.exports,
    dependencies: pkg.dependencies,
    publishConfig: { access: 'public' },
  }, null, 2) + '\n');

  console.log(`${pkg.publishName ?? source.name}@${source.version}: ${dist}`);
  if (publish) {
    const npmCli = process.env.npm_execpath;
    const args = ['publish', dist, '--access', 'public'];
    if (npmCli) execFileSync(process.execPath, [npmCli, ...args], { stdio: 'inherit' });
    else execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { stdio: 'inherit', shell: process.platform === 'win32' });
  }
}
