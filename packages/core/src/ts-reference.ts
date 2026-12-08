/**
 * Идентификатор, на который попало смещение в сгенерированном TypeScript.
 * Смещения — UTF-16, как у строк DOM и `Range`; `end` в имя не входит.
 */
export interface TsReference {
  name: string;
  start: number;
  end: number;
}

interface Token {
  /** `string` — литерал целиком и непрозрачно; комментарии в токены не попадают вовсе. */
  kind: 'ident' | 'string' | 'punct';
  text: string;
  start: number;
  end: number;
}

const ID_START = /[$_\p{ID_Start}]/u;
const ID_CONTINUE = /[$_\u200c\u200d\p{ID_Continue}]/u;
const SPACE = /\s/;

/**
 * Зарезервированные слова и примитивы: токеном они бывают, именем объявленного типа —
 * нет. Без списка `export`, `string` и `readonly` попадали бы в разметку ссылок.
 * Record, а не Set: таблица статическая, как METHODS в request-sender.
 */
const KEYWORDS: Record<string, true> = {
  any: true, as: true, asserts: true, async: true, await: true, bigint: true, boolean: true,
  break: true, case: true, catch: true, class: true, const: true, continue: true, debugger: true,
  declare: true, default: true, delete: true, do: true, else: true, enum: true, export: true,
  extends: true, false: true, finally: true, for: true, from: true, function: true, if: true,
  implements: true, import: true, in: true, infer: true, instanceof: true, interface: true, is: true,
  keyof: true, let: true, module: true, namespace: true, never: true, new: true, null: true,
  number: true, object: true, of: true, package: true, private: true, protected: true, public: true,
  readonly: true, return: true, satisfies: true, static: true, string: true, super: true, switch: true,
  symbol: true, this: true, throw: true, true: true, try: true, type: true, typeof: true,
  undefined: true, unique: true, unknown: true, var: true, void: true, while: true, with: true,
  yield: true,
};

/**
 * Значимые токены текста: пробелы, `//` и `/* … *\/` пропускаются, кавычки любого
 * вида дают один непрозрачный токен, всё остальное — идентификатор или одиночный знак.
 */
function tokensOf(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (ch === '/' && source[i + 1] === '/') {
      const lineEnd = source.indexOf('\n', i);
      i = lineEnd === -1 ? source.length : lineEnd + 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const commentEnd = source.indexOf('*/', i + 2);
      i = commentEnd === -1 ? source.length : commentEnd + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let end = i + 1;
      while (end < source.length) {
        if (source[end] === '\\') {
          end += 2;
          continue;
        }
        end += 1;
        if (source[end - 1] === ch) break;
      }
      const stop = Math.min(end, source.length);
      tokens.push({ kind: 'string', text: source.slice(i, stop), start: i, end: stop });
      i = stop;
      continue;
    }
    if (ID_START.test(ch)) {
      let end = i + 1;
      while (end < source.length && ID_CONTINUE.test(source[end])) end += 1;
      tokens.push({ kind: 'ident', text: source.slice(i, end), start: i, end });
      i = end;
      continue;
    }
    if (!SPACE.test(ch)) tokens.push({ kind: 'punct', text: ch, start: i, end: i + 1 });
    i += 1;
  }

  return tokens;
}

/**
 * Все имена, которые могут быть ссылкой на тип: по ним UI размечает кликабельные
 * имена для Ctrl+ЛКМ. Это навигация по объявлениям DTO и алиасов, а не language
 * service: не считаются ссылками имя после `type`/`interface`, имя поля перед `:`/`?:`,
 * части `Namespace.Type`, строки, шаблоны и комментарии. Внешний generic (`Record`)
 * остаётся кандидатом — решает ли он к объявлению, знает только вызывающий.
 */
export function findTsReferences(source: string): TsReference[] {
  const tokens = tokensOf(source);
  const references: TsReference[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const reference = referenceAt(tokens, index);
    if (reference) references.push(reference);
  }
  return references;
}

function referenceAt(tokens: Token[], index: number): TsReference | undefined {
  const token = tokens[index];
  if (token.kind !== 'ident' || KEYWORDS[token.text]) return undefined;
  const previous = tokens[index - 1];
  const next = tokens[index + 1];
  const afterNext = tokens[index + 2];

  // объявление, а не ссылка на него
  if (previous?.kind === 'ident' && (previous.text === 'type' || previous.text === 'interface')) {
    return undefined;
  }
  // имя поля: `name:` или `name?:`
  if (next?.text === ':' || (next?.text === '?' && afterNext?.text === ':')) return undefined;
  // обращения через точку: `Namespace.Type`, `Dto.field`
  if (previous?.text === '.' || next?.text === '.') return undefined;

  return { name: token.text, start: token.start, end: token.end };
}
