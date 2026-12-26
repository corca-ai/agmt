import test from "node:test";
import assert from "node:assert/strict";
import { labelStrength, rankedNames } from "../ui/graphLabels.ts";
import type { Scene } from "../ui/mapRender.ts";
import { inColor } from "../ui/projectFocus.ts";
import { projectRenderer } from "../ui/projectRender.ts";
import {
  best,
  displayBudget,
  prominence,
  selectVisible,
  stableVisibility,
} from "../ui/prominence.ts";
import type { Link, Place } from "../ui/types.ts";
import { overview } from "../ui/viewport.ts";
import { canvas, cityOf } from "./fixtures.ts";

// Places that are nothing but their names.
const named = (ids: string[]) =>
  Object.fromEntries(ids.map((id) => [id, { id } as Place]));

test("a point ranks by how many depend on it, then by weight, ignoring self-recursion", () => {
  const p = named(["a", "b", "c", "d", "e"]);
  const link = (a: Place, b: Place, weight: number) =>
    ({ a, b, weight }) as Link;
  const three = link(p.a, p.b, 3),
    one = link(p.a, p.c, 1),
    self = link(p.d, p.d, 10);
  const scores = prominence(Object.values(p), [
      three,
      one,
      link(p.b, p.c, 1),
      link(p.a, p.e, 9),
      self,
    ]),
    score = (id: string) => scores.get(p[id])!;
  // Nothing depends on a, and d only on itself.
  assert.equal(score("a"), 1);
  assert.equal(score("d"), 1);
  // Two dependents outrank one, however heavy the one is.
  assert.ok(score("c") > score("e"));
  // With one dependent each, the heavier dependency ranks higher.
  assert.ok(score("e") > score("b"));
  assert.ok(score("b") > score("a"));
  // Links are shown in the order of their weight.
  assert.equal(three.flow, 3 * one.flow!);
  assert.equal(self.flow, 0);
});

test("how much is shown hangs on the area of the window alone, and grows with it", () => {
  const budget = displayBudget(1440, 900);
  assert.deepEqual(displayBudget(720, 1800), budget);
  const larger = displayBudget(1920, 1080);
  for (const kind of ["nodes", "labels", "edges"] as const)
    assert.ok(budget[kind] > 0 && larger[kind] > budget[kind], kind);
});
test("the best of an empty part of the window is shown too, and of equals the one that came first", () => {
  // Four on the left of the window and two on the right.
  const points = [9, 9, 8, 7, 2, 1].map((value, i) => ({
    sx: i < 4 ? 10 : 900,
    sy: 100,
    value,
  }));
  const score = (p: (typeof points)[number]) => p.value;
  assert.deepEqual(best(points, 1, score), [points[0]]);
  assert.deepEqual(selectVisible(points, 4, 1000, 500, score), [
    points[0],
    points[4],
    points[1],
    points[2],
  ]);
});
test("choosing a district lights its neighbours and moves nothing", () => {
  // Twenty districts of one file, and all depend on the first.
  const names = Array.from({ length: 20 }, (_, i) => "n" + i);
  const model = cityOf({
      files: names.map((name) => ({ path: name + "/a.ts", keys: [name] })),
      new: names.slice(1).map((name) => [name, names[0]]),
    }),
    { points } = model.levels[0];
  const coords = () => points.map((p) => [p.x, p.y]);
  const original = coords();
  let outlines = 0,
    scene: Scene | undefined;
  const renderer = projectRenderer(
    canvas({
      stroke() {
        // The outline of what is selected, by its width and colour.
        if (this.lineWidth === 1.9 && this.strokeStyle === "#ffffff")
          outlines++;
      },
    }),
    model,
  );
  // Whoever paints the city lights each neighbouring building whole.
  renderer.attach({
    frame: (next: Scene) => (scene = next),
    draw() {},
  } as unknown as Parameters<typeof renderer.attach>[0]);
  const w = 900,
    h = 600,
    z = Math.min(1, overview(model, w, h).z);
  function draw(chosen: Place | null) {
    outlines = 0;
    renderer.render({ x: w / 2, y: h / 2, z }, w, h, null, chosen);
    const lit = [...scene!.lit].filter(
      ([p, light]) =>
        p.level === 1 && light.color === inColor && light.alpha > 0.2,
    );
    return { outlines, lit: lit.length };
  }
  assert.deepEqual(draw(null), { outlines: 0, lit: 0 });

  assert.deepEqual(draw(points[0]), { outlines: 1, lit: 19 });
  assert.deepEqual(draw(null), { outlines: 0, lit: 0 });
  assert.deepEqual(coords(), original);
});

test("where there is little room names come up by their rank, and equals together", () => {
  const p = named(["low", "mid", "other", "hub"]);
  const ranks = rankedNames(
    Object.values(p),
    new Map([
      [p.low, 0.1],
      [p.mid, 0.2],
      [p.other, 0.2],
      [p.hub, 0.5],
    ]),
  );
  assert.equal(ranks.get(p.mid), ranks.get(p.other));
  const alpha = (id: string, zoom: number) =>
    labelStrength(ranks.get(p[id])!, 1, 0.01, zoom);
  assert.equal(alpha("hub", 0.4), 1);
  assert.ok(alpha("mid", 0.4) > alpha("low", 0.4));
  assert.ok(alpha("low", 100) > alpha("low", 0.4));
  // As its level comes up a name comes with it, without a jump.
  for (const [{ id }, rank] of ranks) {
    let last = 0;
    for (let i = 0; i <= 100; i++) {
      const value = labelStrength(rank, i / 100, 1, 2),
        step = value - last;
      assert.ok(step >= 0 && step < 0.03, `${id} goes by ${step} at ${i}%`);
      last = value;
    }
    assert.equal(last, 1, id);
  }
});

test("a point gives way only to one that has been wanted for a while, and the two crossfade", () => {
  const { a, b, forced } = named(["a", "b", "forced"]);
  const state = stableVisibility();
  // One of `a` and `b` is wanted for this many milliseconds more, and there
  // is room for one.
  const want = (p: Place, ms: number) =>
    state.update([p], 1, new Set([forced]), ms);
  assert.equal(want(a, 16).opacity.get(a), 1);
  assert.ok(state.weight(a) > state.weight(b));
  for (let i = 0; i < 4; i++)
    assert.ok(want(b, 16).visible.has(a), `it is gone after ${i + 1} frames`);
  assert.ok(want(a, 16).visible.has(a));
  assert.equal(state.animating, false);
  // Wanted for longer the other one comes, and half way both are there.
  const { fading, opacity } = want(b, 80);
  assert.deepEqual(fading, [a]);
  assert.equal(opacity.get(a), 0.5);
  assert.equal(opacity.get(b), 0.5);
  assert.equal(opacity.get(forced), 1);
  assert.equal(want(b, 80).opacity.has(a), false);
  assert.equal(state.animating, false);
  assert.ok(want(a, Infinity).visible.has(a));
});
