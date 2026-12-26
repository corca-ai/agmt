import type { Usage } from "./inlineCalls.ts";
import type { CodeNode } from "./types.ts";
import Prism from "prismjs";
import "prismjs/components/prism-typescript.js";
import "prismjs/components/prism-jsx.js";
import "prismjs/components/prism-tsx.js";
import "prismjs/components/prism-rust.js";
import "prismjs/components/prism-python.js";
import "prismjs/components/prism-go.js";
import "prismjs/components/prism-c.js";
import "prismjs/components/prism-cpp.js";
import "prismjs/components/prism-zig.js";
import "prismjs/components/prism-java.js";
import "prismjs/components/prism-kotlin.js";
import "prismjs/components/prism-scala.js";
import "prismjs/components/prism-csharp.js";
import "prismjs/components/prism-ruby.js";
import "prismjs/components/prism-swift.js";
import "prismjs/components/prism-markup-templating.js";
import "prismjs/components/prism-php.js";

// The scripts of a component may be written in TypeScript, which lexes plain
// JavaScript as well.
const { markup, typescript } = Prism.languages;
(markup as any).tag.addInlined("script", "typescript");
// The grammar of JSX is made from that of HTML and keeps what only a page has.
// Each of these looks for its end from every `<` to the end of the file, which
// held the browser for a quarter of a minute in a file of sixty thousand lines.
for (const only of ["style", "script", "doctype", "cdata", "prolog"])
  delete (Prism.languages.tsx as Record<string, unknown>)[only];
Prism.languages.astro = {
  // The script at the top of the file. Its token has no tone of its own.
  frontmatter: {
    pattern: /^\s*---[^]*?\n---/,
    greedy: true,
    inside: typescript,
  },
  ...markup,
};

// Colours code: tells what each stretch of a line is, and cuts a line into the
// pieces the page shows.

// A stretch of a line, in columns, and what it is lexed as.
export interface Toned {
  col: number;
  end: number;
  tone: string;
}
// A name in a line that can be pressed: the `i`th call of its function, or
// with no number the declaration that is selected.
export interface Anchor {
  col: number;
  name: string;
  i?: number;
}
export interface Fragment {
  text: string;
  tone?: string | null;
  i?: number;
  span?: Anchor;
  usage?: Usage;
  tail?: boolean;
}

// The tone each kind of token gets. Others have none of their own.
const tones: Record<string, string> = {
  "function-definition": "function",
  "type-definition": "type",
  keyword: "keyword",
  builtin: "type",
  "class-name": "type",
  tag: "type",
  string: "literal",
  char: "literal",
  "attr-value": "literal",
  regex: "literal",
  number: "literal",
  boolean: "literal",
  comment: "comment",
  function: "function",
  macro: "function",
};

// The grammar each kind of file is lexed with. A `.h` may be either C or
// C++, and C++ lexes both.
const grammars: Record<string, string> = {
  rs: "rust",
  ts: "typescript",
  tsx: "tsx",
  js: "tsx",
  jsx: "tsx",
  mjs: "typescript",
  cjs: "typescript",
  mts: "typescript",
  cts: "typescript",
  svelte: "markup",
  vue: "markup",
  astro: "astro",
  py: "python",
  go: "go",
  c: "c",
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hh: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  zig: "zig",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  scala: "scala",
  cs: "csharp",
  php: "php",
  rb: "ruby",
  swift: "swift",
};
// The same for a function of a component, which is out of its script.
const scripts: Record<string, string> = {
  svelte: "typescript",
  vue: "typescript",
  astro: "tsx",
};

// Lex whole snapshots so multiline comments and strings survive folding.
// Keep ranges in UTF-16 offsets, like call sites, without injecting HTML.
export const syntax = (file: string, body: string) =>
  lex(body, grammars[ending(file)]);
const ending = (file: string) => file.slice(file.lastIndexOf(".") + 1);
function lex(code: string, language: string | undefined) {
  if (!language) return [];
  // Prism finds the page round the code of PHP, and the text between the tags
  // of JSX, in these two hooks. An apostrophe there begins no string.
  const lexed = {
    code,
    language,
    grammar: Prism.languages[language],
    tokens: [] as Prism.TokenStream,
  };
  Prism.hooks.run("before-tokenize", lexed);
  lexed.tokens = Prism.tokenize(lexed.code, lexed.grammar);
  Prism.hooks.run("after-tokenize", lexed);
  const rows: Toned[][] = [[]];
  let col = 0;
  function visit(token: Prism.TokenStream, tone?: string) {
    if (Array.isArray(token)) {
      for (const child of token) visit(child, tone);
      return;
    }
    if (typeof token !== "string") {
      visit(token.content, tones[token.type] ?? tone);
      return;
    }
    const lines = token.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (i) {
        rows.push([]);
        col = 0;
      }
      const end = col + lines[i].length;
      if (tone && end > col) rows.at(-1)!.push({ col, end, tone });
      col = end;
    }
  }
  visit(lexed.tokens);
  return rows;
}
const cache = new WeakMap<CodeNode, Toned[][]>();
export function nodeSyntax(node: CodeNode) {
  if (!cache.has(node)) {
    const end = ending(node.file);
    cache.set(node, lex(node.body, scripts[end] ?? grammars[end]));
  }
  return cache.get(node)!;
}

// Cuts a line where its tone changes and at the names that can be pressed. Such a
// name stays one piece even where the lexer would part it.
export function fragments(
  text: string,
  ranges: Toned[] = [],
  anchors: Anchor[] = [],
) {
  const result: Fragment[] = [];
  let cursor = 0,
    i = 0;
  function plain(end: number) {
    while (cursor < end) {
      const range = ranges[i];
      if (range && range.end <= cursor) {
        i++;
        continue;
      }
      const styled = range && range.col <= cursor;
      const stop = Math.min(end, styled ? range.end : (range?.col ?? end));
      result.push({
        text: text.slice(cursor, stop),
        tone: styled ? range.tone : null,
      });
      cursor = stop;
    }
  }
  for (const token of anchors) {
    if (token.col < cursor) continue;
    plain(token.col);
    result.push({
      text: token.name,
      ...(token.i != null ? { i: token.i } : { span: token }),
    });
    cursor = token.col + token.name.length;
  }
  plain(text.length);
  return result;
}
