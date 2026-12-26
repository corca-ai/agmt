import test from "node:test";
import assert from "node:assert/strict";
import { cityCamera, turn } from "../ui/cityCamera.ts";
import { buildingsOf, fanIn, type Scene } from "../ui/mapRender.ts";
import { projectRenderer, symbolOpacity } from "../ui/projectRender.ts";
import type { Place, Point, View } from "../ui/types.ts";
import { canvas, cityOf, fiveFileCity, same, viewOn } from "./fixtures.ts";
import { near } from "./geometry.ts";

// Five districts of twelve files with four functions each. Every function
// calls one and is called by one.
function city() {
  const files = Array.from({ length: 60 }, (_, i) => ({
    path: `src/d${i % 5}/f${i}.ts`,
    lines: 40 + i,
    keys: [0, 1, 2, 3].map((k) => `s${i}_${k}`),
  }));
  const keys = files.flatMap((file) => file.keys);
  return cityOf({
    // The shape of the island follows the name. On this one no name of a
    // district lies on the middle of a building.
    project: "frames",
    files,
    new: keys.map((key, i) => [key, keys[(i * 7 + 5) % keys.length]]),
  });
}
// A building stands at the street and not in the middle of its lot, so the
// view that has it in the middle of a window goes by its tile.
const viewOnTile = (
  { tile }: Place,
  z: number,
  w: number,
  h: number,
): View => ({
  x: w / 2 - (tile.x + tile.w / 2) * z,
  y: h / 2 - (tile.y + tile.h / 2) * z,
  z,
});

test("every building a frame shows is found under the pointer, however the city is turned", (t) => {
  t.after(() => turn(0));
  const model = city(),
    renderer = projectRenderer(canvas(), model);
  let angle = 0;
  for (const file of model.files.values()) {
    turn((angle += 0.37));
    renderer.render(viewOnTile(file, 3, 1200, 800), 1200, 800, null, null);
    // Its own roof, or that of one that stands before it.
    const found = renderer.hit(600, 400);
    assert.equal(found?.level, 1, file.id);
    assert.ok(found.screen.w > 0, file.id);
  }
});

test("a file is found on all of its paving, and its name is anchored on its building", () => {
  const model = city(),
    renderer = projectRenderer(canvas(), model);
  for (const file of model.files.values()) {
    renderer.render(viewOnTile(file, 5, 1200, 800), 1200, 800, null, null);
    renderer.hit(600, 400);
    const { points, cx, cy } = file.screen;
    near(cx, 600, 1e-6, file.id);
    near(cy, 400, 1e-6, file.id);
    // The corner nearest the camera has nothing of the building over it.
    const front = points.reduce((a: Point, q: Point) => (q.y > a.y ? q : a)),
      at = (part: number) => [
        front.x + (cx - front.x) * part,
        front.y + (cy - front.y) * part,
      ],
      found = renderer.hit(at(0.03)[0], at(0.03)[1]);
    // A taller building before it may hide that corner.
    if (found?.level !== 1) assert.fail(file.id + " has nothing on its lot");
  }
});

test("a building that sinks because its file is gone is not found under the pointer", () => {
  const model = city(),
    renderer = projectRenderer(canvas(), model),
    file = model.files.get("src/d1/f1.ts")!,
    view = viewOnTile(file, 3, 1200, 800);
  // Tries the building and the ground about it, four pixels at a time.
  const found = () => {
    for (let x = 560; x <= 640; x += 4)
      for (let y = 340; y <= 440; y += 4)
        if (renderer.hit(x, y) === file) return true;
    return false;
  };
  renderer.render(view, 1200, 800, null, null, 16);
  assert.ok(found(), "it is not found while it stands");
  file.absent = true;
  renderer.stand((p) => (p === file ? 0 : 3));
  renderer.render(view, 1200, 800, null, null, 16);
  assert.ok(!found(), "it is found once it is gone");
  // Nor does its page open where it was.
  renderer.render(viewOn(file, 100, 1200, 800), 1200, 800, null, null);
  assert.ok(renderer.panels.every(({ p }) => p !== file));
});

test("a frame places the symbols near the window and leaves the rest alone", () => {
  const model = city(),
    renderer = projectRenderer(canvas(), model),
    symbols = model.levels[2].points,
    file = symbols[0].parent,
    view = viewOn(file, 24, 1200, 800);
  renderer.render(view, 1200, 800, null, null);
  for (const p of file.children) assert.equal(p.k, 1, p.id);
  const placed = symbols.filter((p) => p.k !== undefined);
  assert.ok(
    placed.length < symbols.length / 2,
    `${placed.length} of ${symbols.length}`,
  );
  // One that is linked to what is chosen is placed wherever it is.
  const chosen = file.children[0];
  renderer.render(view, 1200, 800, null, chosen);
  for (const p of [chosen.outgoing[0].b, chosen.incoming[0].a])
    assert.ok(Number.isFinite(p.sx) && Number.isFinite(p.sy), p.id);
});

test("a building keeps its proportions at every zoom until the city has faded", () => {
  // A building with no name of a district over it: a name is found
  // before what it is written on.
  const model = fiveFileCity(),
    file = model.files.get("app/b.ts")!,
    renderer = projectRenderer(canvas(), model);
  let aspect;
  for (const z of [
    0.4, 1, 2, 4, 6, 8, 9, 10, 11, 12, 11, 10, 9, 8, 6, 2, 0.4,
  ]) {
    const what = "at zoom " + z;
    renderer.render(viewOnTile(file, z, 1200, 800), 1200, 800, null, null);
    // A building is given its box on screen when it is pointed at.
    renderer.hit(600, 400);
    const { rise, w } = file.screen;
    if (z === 12) {
      assert.equal(rise, 0, "the city has faded");
      continue;
    }
    assert.ok(rise > 0, what);
    aspect ??= rise / w;
    near(rise / w, aspect, 1e-10, what);
    // The pointer finds the roof while the building stands, and the lot
    // once the city has faded far enough to be read as a plan.
    const found =
      cityCamera(z, 1200, 800).opacity >= 0.5
        ? renderer.hit(600, 400 - rise)
        : renderer.hit(600 + 0.2 * w, 400);
    assert.equal(found?.id, file.id, what);
  }
});

test("a building rises with the files that depend on it, by less for each one more", () => {
  const rise = (dependents: number) =>
    fanIn({ incoming: new Array(dependents) } as unknown as Place);
  assert.equal(rise(0), 0);
  for (let n = 1; n < 40; n++) {
    const last = rise(n) - rise(n - 1),
      next = rise(n + 1) - rise(n);
    assert.ok(last > 0 && next < last, `${last}, then ${next} after ${n}`);
  }
});

test("symbols are hidden from afar and fade in as the map comes nearer", () => {
  assert.equal(symbolOpacity(4), 0);
  assert.equal(symbolOpacity(8), 0);
  near(symbolOpacity(8 * Math.SQRT2), 0.5, 1e-8);
  assert.equal(symbolOpacity(20), 1);
});

test("a map whose symbols are no longer seen comes to rest", () => {
  const model = city(),
    renderer = projectRenderer(canvas(), model),
    [file] = model.files.values(),
    draw = (z: number) =>
      renderer.render(viewOnTile(file, z, 800, 600), 800, 600, null, null, 16);
  draw(4);
  draw(12);
  draw(12.5);
  assert.equal(renderer.animating, true, "the symbols are on their way in");
  for (let i = 0; i < 40; i++) draw(4);
  assert.equal(renderer.animating, false);
});

test("pointing at a name changes how bright it is and nothing else, without a jump", () => {
  const model = fiveFileCity(),
    symbol = model.symbols.get("a")!;
  const written: { font: string; x: number; y: number; color: string }[] = [];
  const renderer = projectRenderer(
    canvas({
      fillText(text, x, y) {
        if (text === symbol.name)
          written.push({ font: this.font, x, y, color: `${this.fillStyle}` });
      },
    }),
    model,
  );
  const view = viewOn(symbol, 40, 1000, 800);
  function draw(hover: Place | null, chosen: Place | null, dt = 16) {
    written.length = 0;
    renderer.render(view, 1000, 800, hover, chosen, dt);
    assert.equal(written.length, 1);
    return written[0];
  }
  const base = draw(null, null),
    hovered = draw(symbol, null, 80),
    left = draw(null, null, 40),
    chosen = draw(null, symbol, 160);
  assert.ok(base.font.startsWith("400 "), base.font);
  for (const { color, ...rest } of [hovered, left, chosen])
    assert.deepEqual({ ...rest, color: base.color }, base);
  // The red of a grey says how light it is.
  const [atRest, leaving, lit, brightest] = [base, left, hovered, chosen].map(
    ({ color }) => parseInt(color.slice(1, 3), 16),
  );
  assert.ok(leaving > atRest, "it goes out at once when the pointer leaves");
  assert.ok(lit > leaving, "it does not begin to go out");
  assert.ok(brightest > lit, "a chosen one is no lighter");
  assert.equal(draw(null, null, Infinity).color, base.color);
});

test("a name keeps to its side of the point for a while, and fades before it changes sides", () => {
  const model = cityOf({
      files: [{ path: "engine/file.ts", keys: ["calculate"] }],
    }),
    symbol = model.symbols.get("calculate")!;
  let written: { x: number; alpha: number } | undefined;
  const renderer = projectRenderer(
    canvas({
      fillText(text, x) {
        if (text === symbol.name) written = { x, alpha: this.globalAlpha };
      },
    }),
    model,
  );
  // Draws a frame with the city this far across a window of 800 pixels.
  function frame(x: number) {
    written = undefined;
    renderer.render({ x, y: 300, z: 24 }, 800, 600, null, symbol, 16);
    return written as { x: number; alpha: number } | undefined;
  }
  const right = frame(680)!;
  assert.ok(right.x > symbol.sx, "it begins on the right");
  // Nearer the edge there is no room for it on the right.
  const blocked = frame(760)!;
  assert.ok(blocked.x > symbol.sx, "it changes sides at once");
  assert.ok(blocked.alpha < right.alpha && blocked.alpha > 0);
  assert.deepEqual(frame(680), right);
  // Well over the time it takes to go out and come up on the other side.
  for (let i = 0; i < 24; i++) frame(760);
  assert.ok(frame(760)!.x < symbol.sx, "it does not change sides");
  assert.ok(frame(680)!.x < symbol.sx, "it changes back at once");
  assert.equal(renderer.animating, false);
});

test("a file that nobody uses is a building all the same, lower than any that is used", () => {
  const model = city(),
    [lonely, used] = model.files.values();
  for (const p of model.files.values()) p.village = false;
  lonely.incoming = [];
  used.incoming = used.incoming.slice(0, 1);
  const heights = buildingsOf(model),
    of = (p: Place) => heights.find((shape) => shape.p === p)!.height;
  assert.ok(of(lonely) > 0, "it has no building");
  assert.ok(of(lonely) < of(used), `${of(lonely)} and ${of(used)}`);
});

test("a road is found under the pointer while the city stands, and not once it is a plan", () => {
  const model = fiveFileCity(),
    renderer = projectRenderer(canvas(), model),
    // The road that carries the most, in the middle of it.
    { a, b } = model.streets.at(-1)!,
    middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const found = (z: number) => {
    const view = { x: 600 - middle.x * z, y: 400 - middle.y * z, z };
    renderer.render(view, 1200, 800, null, null);
    return renderer.hit(600, 400);
  };
  same(found(3)?.road?.street, model.streets.at(-1));
  assert.ok(!found(11)?.road, "a road is found in the plan");
});

test("what a commit marks is lit until something is chosen, and then the rest of the city steps back", () => {
  const model = fiveFileCity(),
    renderer = projectRenderer(canvas(), model),
    [marked, chosen] = [
      model.files.get("app/e.tsx")!,
      model.files.get("lib/c.rs")!,
    ];
  let scene!: Scene;
  renderer.attach({ frame: (next) => (scene = next), draw() {} });
  const draw = (p: Place | null) => {
    renderer.render(viewOnTile(marked, 2, 1200, 800), 1200, 800, null, p);
    return { lit: scene.lit.has(marked), dim: scene.dim, idle: scene.idle };
  };
  renderer.mark(new Map([[marked, "#5fd08c"]]), false);
  const before = draw(null),
    after = draw(chosen);
  assert.ok(before.lit && !after.lit);
  assert.equal(before.dim, 1);
  assert.ok(after.dim < 1 && after.idle < before.idle);
  // What a search has found pushes the rest back by itself.
  renderer.mark(new Map([[marked, "#5fd08c"]]), true);
  assert.equal(draw(null).dim, after.dim);
});
