import test from "node:test";
import assert from "node:assert/strict";
import { bothColor, inColor, projectFocus } from "../ui/projectFocus.ts";
import { projectRenderer } from "../ui/projectRender.ts";
import { restoreView, viewState } from "../ui/projectView.ts";
import type { Place } from "../ui/types.ts";
import { canvas, cityOf, same, viewOn } from "./fixtures.ts";

// A city with one symbol, its file and its folder to choose. Each of them
// has something that depends on it, something it depends on, and one that
// does both.
function fixture() {
  const model = cityOf({
    files: [
      { path: "core/parser.ts", keys: ["parse", "token"] },
      { path: "core/types.ts", keys: ["types"] },
      { path: "cli/main.rs", keys: ["run", "print"] },
    ],
    new: [
      ["run", "parse"],
      ["parse", "run"],
      ["token", "print"],
      ["parse", "token"],
      ["parse", "types"],
    ],
    references: [["parse", "run", [[1, 8, 3]]]],
  });
  const symbol = model.symbols.get("parse")!,
    file = symbol.parent;
  return { model, symbol, file, folder: file.parent };
}

test("a chosen folder, file or function shows what crosses its own border at every zoom", () => {
  const { symbol, file, folder } = fixture(),
    resolve = projectFocus();
  // How many dependencies cross the boundary of each, drawn between folders,
  // files and symbols.
  for (const [chosen, counts] of [
    [folder, [2, 2, 3]],
    [file, [2, 3, 4]],
    [symbol, [2, 3, 4]],
  ] as [Place, number[]][])
    for (const level of [0, 1, 2, 1, 0]) {
      const { edges, reciprocal } = resolve(chosen, level),
        what = `${chosen.id} at level ${level}`;
      assert.equal(edges.size, counts[level], what);
      assert.equal(reciprocal.size, 2, what);
      const incoming = [...edges.values()].filter((c) => c === inColor);
      assert.equal(incoming.length, 1, what);
    }
  // The function that calls the chosen one and is called by it has its own colour.
  const [caller] = symbol.incoming.map((link) => link.a);
  assert.equal(resolve(symbol, 2).near.get(caller), bothColor);
  assert.equal(resolve(null, 2).edges.size, 0);
  assert.equal(resolve(null, 0).near.size, 0);
});

test("what is chosen stays chosen in another window, near the code and while something else is pointed at", () => {
  const { model, symbol, file, folder } = fixture(),
    renderer = projectRenderer(canvas(), model),
    elsewhere = model.symbols.get("print")!;
  for (const chosen of [file, symbol, folder]) {
    // Kept in one window and restored in a larger one, it is still in the
    // middle and still chosen.
    const kept = viewState(
      viewOn(chosen, 0.7, 1000, 800),
      1000,
      800,
      chosen,
      null,
    );
    const { picked, view } = restoreView(kept, 1200, 900, model)!;
    same(picked, chosen);
    renderer.render(view, 1200, 900, elsewhere, chosen);
    assert.equal(renderer.hit(600, 450)?.id, chosen.id);
    // Near enough for code, what is chosen counts and not what is hovered.
    renderer.render(
      viewOn(symbol, 20, 1200, 900),
      1200,
      900,
      elsewhere,
      chosen,
    );
    same(renderer.codeFocus!.focus, chosen);
    const relations = [...renderer.codeFocus!.edges].flat();
    // Hovered with nothing chosen it has the same relations, and with
    // neither there are none.
    const middle = { x: 600, y: 450, z: 20 };
    renderer.render(middle, 1200, 900, chosen, null);
    same([...renderer.codeFocus!.edges].flat(), relations, chosen.id);
    renderer.render(middle, 1200, 900, null, null);
    assert.equal(renderer.codeFocus!.edges.size, 0);
  }
});
