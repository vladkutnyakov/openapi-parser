import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const layers = {
  core: [],
  'plugin-runtime': [],
  node: ['core'],
  'plugin-sdk': ['core', 'plugin-runtime'],
  plugin: ['core', 'plugin-sdk'],
  platform: ['core', 'plugin-runtime', 'plugin-sdk', 'plugin'],
  ui: ['core', 'plugin-runtime', 'plugin-sdk', 'platform'],
  app: ['core', 'node', 'plugin-sdk', 'platform', 'ui'],
};
const modules = new Map();
const ignored = new Set(['node_modules', 'tests', 'fixtures', 'dist', 'out', 'release', 'media', 'stage', 'coverage']);
const read = file => readFileSync(file, 'utf8');

for (const group of ['packages', 'plugins', 'apps']) {
  for (const dir of readdirSync(join(root, group))) {
    const base = join(root, group, dir);
    const file = join(base, 'package.json');
    if (!existsSync(file)) continue;
    const manifest = JSON.parse(read(file));
    const layer = group === 'packages' ? dir : group.slice(0, -1);
    if (!layers[layer] || modules.has(manifest.name)) throw new Error(`Проверьте границы модуля ${file}`);
    modules.set(manifest.name, { base, layer, manifest, edges: new Map() });
  }
}

function check(mod, file, line, spec) {
  const location = `${relative(root, file)}:${line}`;
  const reject = reason => { throw new Error(`${location}: ${spec} — ${reason}`); };
  if (spec.startsWith('.') || isAbsolute(spec)) {
    const path = relative(mod.base, resolve(dirname(file), spec));
    if (path.startsWith('..') || isAbsolute(path)) reject('используйте публичный вход пакета');
    return;
  }
  const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
  const target = modules.get(name);
  if (!target) {
    if (spec === '@vladkutnyakov/qapi-types-plugin' && mod.manifest.name === '@qapi/cli') return;
    if (name.startsWith('@qapi/')) reject('неизвестный пакет');
    if (mod.layer === 'app' || (mod.layer === 'node' && isBuiltin(spec))) return;
    if (['ui', 'platform', 'plugin-sdk', 'plugin'].includes(mod.layer) && name === 'vue') return;
    if (mod.layer === 'plugin' && (name === 'highlight.js' || name === 'markdown-it')) return;
    reject(`недопустимая зависимость для ${mod.layer}`);
  }
  mod.edges.set(target, location);
  if (!layers[mod.layer].includes(target.layer)) reject(`запрещено направление ${mod.layer} → ${target.layer}`);
  if (!mod.manifest.dependencies?.[name] && !mod.manifest.devDependencies?.[name]) reject('зависимость не объявлена');
  if (!target.manifest.exports?.['.' + spec.slice(name.length)]) reject('вход не объявлен в exports');
}

function scan(mod, dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ignored.has(entry.name)) continue;
    const file = join(dir, entry.name);
    if (entry.isDirectory()) { scan(mod, file); continue; }
    if (!/\.(?:[cm]?[jt]sx?|vue)$/.test(file)) continue;
    const text = read(file);
    // Сохраняем номера строк SFC, не разбирая шаблон как TypeScript.
    const scripts = file.endsWith('.vue')
      ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => '\n'.repeat(text.slice(0, m.index).split('\n').length - 1) + m[1])
      : [text];
    for (const script of scripts) {
      const source = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
      function visit(node) {
        let spec = node.moduleSpecifier;
        if (ts.isExternalModuleReference(node)) spec = node.expression;
        if (ts.isImportTypeNode(node)) spec = node.argument.literal;
        if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.text === 'require')) spec = node.arguments[0];
        if (spec && ts.isStringLiteralLike(spec)) check(mod, file, source.getLineAndCharacterOfPosition(spec.getStart(source)).line + 1, spec.text);
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
}

const visited = new Set();
function visit(mod, stack = []) {
  if (visited.has(mod)) return;
  stack.push(mod.manifest.name);
  for (const [next, location] of mod.edges) {
    if (stack.includes(next.manifest.name)) throw new Error(`${location}: цикл ${[...stack, next.manifest.name].join(' → ')}`);
    visit(next, stack);
  }
  stack.pop();
  visited.add(mod);
}
for (const mod of modules.values()) scan(mod, mod.base);
for (const mod of modules.values()) visit(mod);
console.log(`Проверены границы модулей: ${modules.size}`);
