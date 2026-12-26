import test from "node:test";
import assert from "node:assert/strict";
import { restoreView, viewState } from "../ui/projectView.ts";
import type { Place, Poly } from "../ui/types.ts";
import { cityOf, same } from "./fixtures.ts";
import { distance, outside, parted } from "./geometry.ts";

// Two districts, with most of the symbols in one file. `line` is where a
// value of that file is declared, `extra` a number of functions more in it,
// and `reverse` tells of the same city in the opposite order.
function city({ line = 1, extra = 0, reverse = false } = {}) {
  const files = [
    {
      path: "src/run.ts",
      lines: 100,
      keys: [
        "init",
        "compute",
        "write",
        "run",
        "run@20",
        ...Array.from({ length: extra }, (_, i) => "new" + i),
      ],
      outline: [
        {
          kind: "value",
          name: "schema",
          line,
          end: line,
          symbolKey: "schema:" + line,
        },
        { kind: "function", name: "run", key: "run" },
        { kind: "function", name: "run", key: "run@20" },
      ],
    },
    { path: "src/core.rs", keys: ["core"] },
    { path: "src/tools.rs", keys: ["tool"] },
    { path: "lib/io.rs", keys: ["read", "open"] },
  ];
  const calls = [
    ["init", "compute"],
    ["compute", "write"],
    ["compute", "core"],
    ["run", "read"],
    ["read", "open"],
  ];
  if (reverse) {
    files.reverse();
    calls.reverse();
    for (const file of files) file.keys.reverse();
  }
  return cityOf({
    files,
    // The second of two functions of one name has its line in its key.
    nodes: Object.fromEntries(
      files.flatMap((f) =>
        f.keys.map((key) => [key, { name: key.split("@")[0] }]),
      ),
    ),
    new: calls,
  });
}
const coords = (p: Place) => [p.x, p.y, p.r];

test("the map is identical across independent analyses, input orders and line shifts", () => {
  const model = city({ extra: 50 }),
    other = city({ reverse: true, line: 44, extra: 50 });
  for (const [i, level] of model.levels.entries()) {
    const placed = new Map(
      other.levels[i].points.map((p) => [p.id, coords(p)]),
    );
    for (const p of level.points)
      assert.deepEqual(
        coords(p),
        placed.get(p.id === "schema:1" ? "schema:44" : p.id),
        p.id,
      );
  }
});

test("a view kept from one analysis is restored in another, with the symbol that was chosen", () => {
  const chosen = city().symbols.get("schema:1")!,
    later = city({ line: 44 }),
    view = { x: -456.125, y: 212.875, z: 39 },
    scroll = { top: 42, left: 5 };
  // It is kept as text.
  const kept = JSON.stringify(viewState(view, 800, 600, chosen, scroll));
  const restored = restoreView(JSON.parse(kept), 800, 600, later)!;
  same(restored.picked, later.symbols.get("schema:44"));
  assert.deepEqual(restored.view, view);
  assert.deepEqual(restored.scroll, scroll);
});

test("a symbol that comes moves none in another folder", () => {
  const before = city({ extra: 50 }),
    after = city({ extra: 51 });
  for (const id of ["read", "open"])
    assert.deepEqual(
      coords(after.symbols.get(id)!),
      coords(before.symbols.get(id)!),
      id,
    );
});

type Edit = "lines" | "file" | "folder" | "dependency";
// How large a part of the files stays where it was, within a hundredth of
// the width of the map, when a city of six hundred is edited.
const KEPT: Record<Edit, number> = {
  lines: 0.95,
  file: 0.95,
  // A new district at the root divides the whole ground again, and one
  // district in twelve may come to lie the other way. Beside one district
  // of six hundred files it takes a corner of it.
  folder: 0.75,
  // A new dependency between two old files may take one of them to the
  // other's block. The place it leaves goes to a file that came later, and
  // so on down the district: blocks are made in the order files came, which
  // keeps them through the far commoner change, a file that comes or goes.
  // In this district, where no file says when it came, one such dependency
  // has moved nearly half. In the history of a real repository a commit
  // seldom moves one in thirty.
  dependency: 0.5,
};
const FOLDERS = {
  flat: () => "",
  nested: (i: number) => `module${i % 12}/pkg${i % 47}/`,
  // One file in sixty is very large.
  uneven: (i: number) => `area${i % 26}/`,
};
for (const layout of ["flat", "nested", "uneven"] as const)
  test(`${layout} folders keep most buildings in place`, () => {
    function build(edit?: Edit) {
      const files = Array.from({ length: 600 }, (_, i) => ({
        path: `${FOLDERS[layout](i)}unit-${i}${i % 2 ? ".rs" : ".ts"}`,
        keys: ["q" + i],
        lines:
          layout === "uneven" && i % 60 === 0 ? 15000 : 5 + ((i * 73) % 210),
      }));
      const calls = files.flatMap((_, i) =>
        i % 5 ? [["q" + i, "q" + (i - 1)]] : [],
      );
      if (edit === "lines") files[17].lines += 10;
      if (edit === "file")
        files.push({ path: "unit-200a.rs", keys: [], lines: 40 });
      if (edit === "folder")
        files.push({ path: "newroot/a.ts", keys: [], lines: 40 });
      if (edit === "dependency") calls.push(["q170", "q500"]);
      return cityOf({ files, new: calls });
    }
    const base = build(),
      little = 0.01 * 2.8 * base.halfWidth;
    for (const [edit, share] of Object.entries(KEPT)) {
      const { files } = build(edit as Edit);
      const moves = [...base.files.values()]
        .map((p) => distance(p.center, files.get(p.id)!.center))
        .sort((a, b) => a - b);
      const move = moves[Math.floor(share * moves.length)];
      assert.ok(move < little, `${edit}: ${move} is not under ${little}`);
    }
  });

test("districts, buildings and symbols lie inside their own ground and not over one another", () => {
  const model = city({ extra: 361 }),
    [folders, files] = model.levels;
  function apart(p: Place, groundOf: (p: Place) => Poly) {
    for (const sibling of p.parent.children) {
      if (p === sibling) continue;
      const [a, b] = [groundOf(p), groundOf(sibling)];
      assert.ok(parted(a, b) || parted(b, a), `${p.id} over ${sibling.id}`);
    }
  }
  // A district fills its plot of the sheet the city was laid out on, before
  // the land was bent, and the building of a file lies in its own plot.
  assert.equal(folders.points.length, 2);
  for (const p of folders.points) {
    for (const v of p.flat.plot.poly)
      assert.ok(outside(model.flat!.perimeter, v) < 1e-6, p.id);
    apart(p, ({ flat }) => flat.plot.poly);
  }
  for (const p of files.points) {
    for (const v of p.tile.poly)
      assert.ok(outside(p.plot.poly, v) < 1e-6, p.id);
    apart(p, ({ tile }) => tile.poly);
  }
  // The symbols of a file stand in one column, each a circle.
  for (const p of files.points)
    for (const [i, q] of p.children.entries()) {
      assert.equal(q.x, p.x);
      assert.ok(q.r > 0, q.id);
      assert.ok(Math.abs(q.y - p.y) + q.r <= p.r + 1e-6, q.id);
      if (i) assert.ok(p.children[i - 1].y + q.r * 2 <= q.y + 1e-6, q.id);
    }
});
