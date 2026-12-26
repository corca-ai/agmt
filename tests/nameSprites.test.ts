import test from "node:test";
import assert from "node:assert/strict";
import { nameSprites } from "../ui/nameSprites.ts";

test("a name is painted once, and a full sheet disowns what it held", (t) => {
  let painted = 0;
  const page = globalThis as { document?: unknown };
  page.document = {
    createElement: () => ({
      getContext: () => ({
        setTransform() {},
        clearRect() {},
        strokeText() {},
        fillText: () => painted++,
      }),
    }),
  };
  t.after(() => delete page.document);
  // A name of 100 pixels is 216 wide on a sheet of twice as many to the
  // pixel, with its margins, so a sheet of 256 holds one to a row.
  const sprite = nameSprites(256);
  const item = (name: string, width = 100) => ({
    name,
    font: "500 12px sans-serif",
    spacing: "0px",
    line: 3.5,
    fill: "#dde6ee",
    size: 12,
    width,
  });
  const first = sprite(item("a.js"), 2)!;
  assert.equal(first.w, 216);
  assert.equal(sprite(item("a.js"), 2), first);
  assert.equal(painted, 1);
  let last = first;
  for (let i = 0; sprite.holds(first); i++) last = sprite(item("b" + i), 2)!;
  assert.ok(sprite.holds(last), "the name that filled the sheet is lost");
  assert.notEqual(sprite(item("a.js"), 2), first);
  // Another pixel ratio starts the sheet again.
  const kept = sprite(item("a.js"), 2)!;
  sprite(item("a.js"), 1);
  assert.ok(!sprite.holds(kept));
  // A name wider than the sheet is left to be drawn directly.
  assert.equal(sprite(item("wide.js", 400), 1), null);
});
