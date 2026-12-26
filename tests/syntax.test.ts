import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sourceFiles } from "../ui/model.ts";
import { fragments, nodeSyntax, syntax } from "../ui/syntax.ts";

// The lists of the page are held against those of the analyser.
const languages = readFileSync(
  new URL("../src/languages.rs", import.meta.url),
  "utf8",
);
// What of them this finds. It fails where the analyser is written another
// way, and not silently.
function listed(pattern: RegExp) {
  const found = languages.match(pattern);
  assert.ok(found, `${pattern} is no longer in src/languages.rs`);
  return found[1];
}

test("the page shows every kind of file the analyser reads", () => {
  const sources = listed(/SOURCES: \[&str; \d+\] = \[([^\]]+)\]/),
    kinds = [...sources.matchAll(/"\*(\.\w+)"/g)].map(([, kind]) => kind);
  assert.ok(kinds.length > 30);
  for (const kind of kinds) {
    assert.equal(sourceFiles([{ path: "src/a" + kind }]).length, 1, kind);
    assert.ok(syntax("a" + kind, "class A").length, kind);
  }
});

test("the page leaves out the folders the analyser leaves out", () => {
  const foreign = listed(/fn foreign\(path[^]*?matches!\(([^]*?)\)/),
    folders = [...foreign.matchAll(/"([^"]+)"/g)].map(([, folder]) => folder);
  assert.ok(folders.includes("node_modules"));
  for (const folder of folders)
    for (const file of ["a.ts", "a.rs", "a.js"])
      assert.equal(
        sourceFiles([{ path: `x/${folder}/${file}` }]).length,
        0,
        folder,
      );
  // What a repository keeps of others in these is part of it.
  for (const path of ["vendor/a.go", "third_party/a.c", "vendor/a.ts"])
    assert.equal(sourceFiles([{ path }]).length, 1, path);
});

test("every language of a city is lexed", () => {
  // Each has a keyword on its first line, a comment at the end of the
  // second and a text on the third.
  for (const [file, body] of [
    ["a.py", "def run(n):\n    # note\n    return 'x'"],
    ["a.go", 'func run(n int) string {\n\t// note\n\treturn "x"\n}'],
    ["a.c", 'int run(int n) {\n  /* note */\n  return "x"[0];\n}'],
    ["a.h", "typedef struct A {\n  // note\n  char c = 'x';\n} A;"],
    ["a.cpp", "namespace a {\n// note\nint run() { return 'x'; }\n}"],
    ["a.zig", 'fn run(n: u8) u8 {\n    // note\n    return "x"[n];\n}'],
    ["A.java", 'class A {\n  // note\n  String c = "x";\n}'],
    ["a.kt", 'fun run(n: Int): String {\n  // note\n  return "x"\n}'],
    ["a.scala", 'def run(n: Int) = {\n  // note\n  "x"\n}'],
    ["a.cs", 'class A {\n  // note\n  string c = "x";\n}'],
    ["a.php", '<?php function run($n) {\n  // note\n  return "x";\n}'],
    ["a.rb", 'def run(n)\n  # note\n  "x"\nend'],
    ["a.swift", 'func run(n: Int) -> String {\n  // note\n  return "x"\n}'],
    ["a.mts", 'function run(n: number) {\n  // note\n  return "x";\n}'],
    ["a.jsx", "function A() {\n  // note\n  return <i>{'x'}</i>;\n}"],
  ]) {
    const spans = syntax(file, body);
    assert.equal(spans.length, body.split("\n").length, file);
    assert.ok(
      spans[0].some((s) => s.tone === "keyword"),
      file,
    );
    assert.equal(spans[1].at(-1)!.tone, "comment", file);
    assert.ok(
      spans[2].some((s) => s.tone === "literal"),
      file,
    );
  }
  assert.deepEqual(syntax("notes.txt", "def run"), []);
});

test("a comment over two lines is coloured on both, and a call is found after letters of any kind", () => {
  for (const [file, body] of [
    ["lib.rs", 'pub fn a(){ /* x\n y */ let s = r#"위치🧭"#; run(); }'],
    [
      "a.tsx",
      'function A(){ /* x\n y */ return <i title="위치🧭">{run()}</i> }',
    ],
  ]) {
    const spans = syntax(file, body);
    assert.ok(spans[0].some((s) => s.tone === "keyword"));
    assert.equal(spans[1][0].tone, "comment");
    const line = body.split("\n")[1];
    const parts = fragments(line, spans[1], [
      { name: "run", col: line.indexOf("run"), i: 0 },
    ]);
    assert.equal(parts.map((p) => p.text).join(""), line);
    assert.deepEqual(
      parts.filter((p) => p.i != null),
      [{ text: "run", i: 0 }],
    );
    assert.ok(parts.some((p) => p.tone === "literal"));
  }
});

test("the scripts of a component are lexed as code, in its file and opened at a call", () => {
  const body = "function go(n: number) {\n  // note\n}",
    files = {
      "a.svelte": `<script lang="ts">\n${body}\n</script>`,
      "a.vue": `<script setup lang="ts">\n${body}\n</script>`,
      "a.astro": `---\n${body}\n---\n<p>don't</p>`,
    };
  for (const [file, source] of Object.entries(files)) {
    const alone = nodeSyntax({ file, name: "go", line: 2, body });
    assert.deepEqual(
      alone[0].map(({ tone }) => tone),
      ["keyword", "function", "type"],
      file,
    );
    assert.equal(alone[1][0].tone, "comment", file);
    assert.deepEqual(syntax(file, source).slice(1, 4), alone, file);
  }
});

test("an apostrophe in the text of a page begins no string", () => {
  for (const [file, source] of [
    ["a.php", "<p>Don't</p>\n<?php\nreturn 'x';"],
    ["a.tsx", "const a = <p>Don't</p>;\n\nreturn 'x';"],
  ])
    assert.deepEqual(
      syntax(file, source).map((spans) =>
        spans.filter(({ tone }) => tone === "literal"),
      ),
      [[], [], [{ col: 7, end: 10, tone: "literal" }]],
      file,
    );
});

test("a tag of a page has no meaning of its own in a script", () => {
  const style = "const a = <style>{`\nmain { color: red }\n`}</style>;";
  assert.deepEqual(syntax("a.jsx", style)[1], [
    { col: 0, end: 19, tone: "literal" },
  ]);
  const text = "add('<script>');\nadd('</script>');";
  assert.deepEqual(
    syntax("a.js", text).map((row) => row.at(-1)),
    [
      { col: 4, end: 14, tone: "literal" },
      { col: 4, end: 15, tone: "literal" },
    ],
  );
});
