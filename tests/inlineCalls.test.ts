import test from "node:test";
import assert from "node:assert/strict";
import {
  callSites,
  inlineBlocks,
  inlineIndex,
  nameAt,
  selectedCallPath,
  type Block,
} from "../ui/inlineCalls.ts";
import type { Link, Place } from "../ui/types.ts";
import { projectOf } from "./fixtures.ts";

// The first function calls the second twice, once with the answer of the
// third. The second calls itself. A site is told as a line and a column of
// the body, the column in the file, the order among the calls of the
// function, the last line and what the call is under.
const project = projectOf({
  files: [],
  nodes: {
    a: { file: "a.ts", name: "a", body: "b(c()); b();", line: 8 },
    b: { file: "a.ts", name: "b", body: "b();", line: 2 },
    c: { file: "c.rs", name: "c", body: "fn c() {}", line: 1 },
  },
  new: [
    [
      "a",
      "b",
      [
        [8, 0, 1, 6],
        [8, 8, 9, 11],
      ],
    ],
    ["a", "c", [[8, 2, 3, 5, 8]]],
    ["b", "b", [[2, 0, 1, 3]]],
  ],
});
const index = inlineIndex(project, { keys: ["a"] });

test("the calls of a line are listed as they run, an argument before the call it is for", () => {
  const { calls, source } = index.get("a");
  assert.deepEqual(
    calls.map((call) => call.to),
    ["c", "b", "b"],
  );
  // In the text the outer call comes before the one in its argument.
  const [{ parts, text }] = source;
  assert.deepEqual(
    parts.filter((part) => part.i != null).map((part) => part.i),
    [1, 0, 2],
  );
  assert.equal(parts.map((part) => part.text).join(""), text);
});

test("a call is found under the name the file has imported the function by", () => {
  assert.equal(nameAt("  valid?(1)", 2, "valid?"), "valid?");
  assert.equal(nameAt("return _parse(a);", 7, "parse"), "_parse");
  assert.equal(nameAt("return 삭제(a);", 7, "remove"), "삭제");
  assert.equal(nameAt("return (a);", 7, "parse"), "");
  assert.equal(nameAt(undefined, 0, "parse"), "");
});

test("each call opens by itself, and those opened inside it are there again when it is opened again", () => {
  // Three calls of `b` are open inside each other, and another beside them.
  const open = { "r.1": 1, "r.1.0": 1, "r.1.0.0": 1, "r.2": 1 };
  const blocks = () => inlineBlocks(index, open);
  const depths = (block: Block): unknown =>
    block.children ? block.children.map(depths) : block.depth;
  const [first, second] = blocks();
  assert.equal(first.id, "r.1");
  assert.equal(second.id, "r.2");
  assert.deepEqual(depths(first), [1, [2, [3]]]);
  assert.deepEqual(depths(second), [1]);
  open["r.1"] = 0;
  assert.deepEqual(blocks(), [second]);
  open["r.1"] = 1;
  assert.deepEqual(blocks(), [first, second]);
});

test("same-file, cross-file and recursive calls share one indent per depth", () => {
  const several = inlineIndex(
    projectOf({
      files: [],
      nodes: {
        a: { file: "one.ts", name: "a", line: 1, body: "a()\n  b()\nc()" },
        b: {
          file: "one.ts",
          name: "b",
          line: 8,
          body: "function b(){\n  x()\n  y()\n}",
        },
        x: { file: "two.ts", name: "x", line: 1, body: "x()" },
        y: { file: "one.ts", name: "y", line: 15, body: "y()" },
      },
      new: [
        ["a", "b", [[2, 2, 3, 5]]],
        ["b", "x", [[9, 2, 3, 5]]],
        ["b", "y", [[10, 2, 3, 10]]],
        ["y", "y", [[15, 0, 1, 3]]],
      ],
    }),
    { keys: ["a"] },
  );
  const rowsOf = (blocks: Block[]): Exclude<Block, { children: Block[] }>[] =>
    blocks.flatMap((block) =>
      block.children ? rowsOf(block.children) : [block],
    );
  const rows = rowsOf(
    inlineBlocks(several, { "r.0": 1, "r.0.0": 1, "r.0.1": 1, "r.0.1.0": 1 }),
  );
  assert.equal(rows.filter((row) => row.start).length, 4);
  assert.deepEqual(
    rows.filter((row) => row.endsCall).map((row) => row.key),
    ["x", "y", "b"],
  );
  assert.deepEqual(
    rows.flatMap((row) =>
      row.code.map(({ text }) => [row.key, row.depth, text]),
    ),
    [
      ["b", 1, "function b(){"],
      ["b", 1, "  x()"],
      ["x", 2, "x()"],
      ["b", 1, "  y()"],
      ["y", 2, "y()"],
      ["y", 3, "y()"],
      ["b", 1, "}"],
    ],
  );
});

test("how often a function is called and by how many is told apart, also with two calls on one line", () => {
  const file = {
    path: "f.ts",
    source: "a();\na(); b();\nfunction a() {}",
    keys: ["f", "a"],
  };
  const { fileCalls, usage } = inlineIndex(
    projectOf({
      files: [file],
      nodes: {
        f: { name: "f", file: file.path, body: file.source, line: 1 },
        a: {
          name: "a",
          file: file.path,
          body: "function a() {}",
          line: 3,
          declaration: [3, 9, 10],
        },
        b: { name: "b", file: "b.ts", line: 1, body: "function b() {}" },
      },
      new: [
        [
          "f",
          "a",
          [
            [1, 0, 1, 3],
            [2, 0, 1, 8],
          ],
        ],
        ["f", "b", [[2, 5, 6, 13]]],
      ],
    }),
    file,
  );
  assert.deepEqual(
    fileCalls.map((call) => call.col),
    [0, 0, 5],
  );
  assert.match(usage("a").summary, /2 direct call sites · 1 caller · 1 file/);
  assert.equal(usage("b").count, 1);
});

test("a function is ranked by its callers among all functions, those with as many alike, however often each calls it", () => {
  // A thousand functions: three with five callers, four with four, thirteen
  // with three, one with two and the rest with one. The groups end at the
  // edges of the tiers, which are parts of the whole.
  const ends = [3, 7, 20, 21, 1000],
    keys = Array.from({ length: 1000 }, (_, i) => "f" + i),
    callers = ends.map((_, i) => "caller" + i);
  const calls = keys.flatMap((key, i) => {
    const count = ends.length - ends.findIndex((end) => i < end);
    // The last is called a hundred times by its one caller.
    const sites = Array(i === 999 ? 100 : 1).fill([1, 0, 1, 1]);
    return callers.slice(0, count).map((from) => [from, key, sites]);
  });
  const nodes = Object.fromEntries([
    ...keys.map((name) => [
      name,
      {
        name,
        file: name + ".ts",
        line: 1,
        body: name + "()",
        declaration: [1, 0, 1],
      },
    ]),
    ...callers.map((name) => [name, { name, file: "caller.ts" }]),
  ]);
  const usageAmong = (links: unknown[][]) =>
    inlineIndex(projectOf({ files: [], nodes, new: links }), { keys: [] })
      .usage;
  const usage = usageAmong(calls);
  const tiers = { 0: 3, 2: 3, 3: 2, 6: 2, 7: 1, 19: 1, 20: 0, 999: 0 };
  for (const [i, tier] of Object.entries(tiers))
    assert.equal(usage("f" + i).inTier, tier, "f" + i);
  // 20 out of 999 exceeds 2%, so the whole group falls below the cutoff.
  const fewer = usageAmong(calls.filter(([, to]) => to !== "f998"));
  assert.equal(fewer("f7").inTier, 0);

  // Reversing the same graph must swap the two halves, regardless of
  // repeated calls.
  const reversed = usageAmong(calls.map(([a, b, sites]) => [b, a, sites]));
  for (const i of [0, 3, 7, 20, 999]) {
    const { inTier, outTier } = reversed("f" + i);
    assert.equal(inTier, 0, "f" + i);
    assert.equal(outTier, usage("f" + i).inTier, "f" + i);
  }
  assert.match(reversed("f999").summary, /1 callee$/);
});

test("a call that is chosen is found by its column where its name is on the line twice, and a reference is no call", () => {
  const sites = callSites({
    calls: 2,
    sites: [[8, 8, 9, 11]],
    extraSites: [
      { call: false, sites: [[8, 7, 1]] },
      { call: true, sites: [[8, 0, 1, 6]] },
    ],
  } as unknown as Link);
  assert.deepEqual(sites, [
    [8, 0, 1, 6],
    [8, 8, 9, 11],
  ]);
  assert.deepEqual(
    callSites({ calls: 0, sites: [[9, 2, 1]] } as unknown as Link),
    [],
  );
  const file = { id: "demo.ts" } as Place,
    other = { id: "other.ts" } as Place,
    chosen = { file, owner: "a", to: "b", line: 8, column: 9 };
  const path = (changes: object, shown = file) =>
    selectedCallPath({ ...chosen, ...changes }, shown, index);
  assert.equal(path({}), "r.2");
  assert.equal(path({ column: 1 }), "r.1");
  assert.equal(path({ column: 2 }), "", "no call is there");
  assert.equal(path({ to: "c" }), "", "that call is of another function");
  assert.equal(path({}, other), "", "it was chosen in another file");
  // One that says its path is found by that.
  assert.equal(selectedCallPath({ file, path: "r.1.0" }, file, index), "r.1.0");
});
