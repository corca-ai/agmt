import test from "node:test";
import assert from "node:assert/strict";
import { drawCranes, hotspots } from "../ui/cranes.ts";
import type { Change, Place } from "../ui/types.ts";
import { canvas, cityOf } from "./fixtures.ts";

test("the files that changed the most have the cranes, whatever the order they are listed in", () => {
  const files = Array.from({ length: 10 }, (_, i) => ({
    path: "part/" + i + ".rs",
    lines: 24,
    keys: [],
    change: { added: i * 10, deleted: i === 2 ? 150 : 0 } as Change,
  }));
  const cranes = cityOf({ project: "first", files }).cranes.map((p) => p.id);
  assert.deepEqual(cranes, ["part/2.rs", "part/9.rs", "part/8.rs"]);
  assert.deepEqual(
    cityOf({ project: "second", files: files.toReversed() }).cranes.map(
      (p) => p.id,
    ),
    cranes,
  );
});

test("no crane on untouched or lightly edited code", () => {
  // Thirty lines are the least that count as building work.
  const files = [{}, { change: { added: 15, deleted: 14 } }] as Place[];
  assert.deepEqual(hotspots(files), []);
  files[1].change!.deleted++;
  assert.deepEqual(hotspots(files), [files[1]]);
});

test("a crane is drawn finer from near, and always stands on the roof", () => {
  const p = { id: "src/a.rs" } as Place,
    b = { cx: 200, cy: 240, rise: 80, fade: 0 };
  let strokes = 0;
  const ctx = canvas({ stroke: () => strokes++ });
  function render(z: number) {
    strokes = 0;
    const hits = drawCranes(ctx, [{ p, b }], z, 1, null);
    // The first is the mast, and it stands on the roof.
    assert.equal(hits[0].y + hits[0].h, b.cy - b.rise);
    for (const hit of hits) {
      assert.equal(hit.p, p);
      assert.ok(hit.w > 0 && hit.h > 0, `${hit.w} by ${hit.h}`);
    }
    return strokes;
  }
  const far = render(0.15),
    close = render(4);
  assert.ok(far < close, `${far} strokes from afar and ${close} close by`);
  assert.deepEqual(drawCranes(ctx, [{ p, b }], 5, 0, null), []);
});
