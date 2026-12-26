import test from "node:test";
import assert from "node:assert/strict";
import {
  buildingMesh,
  cityMesh,
  cityMeshSteps,
  flowSteps,
  grain,
  triangulate,
  weathered,
} from "../ui/cityMesh.ts";
import { lawnOf } from "../ui/cityLots.ts";
import { shaders, spectrum } from "../ui/cityShaders.ts";
import { area, bounds } from "../ui/parcels.ts";
import { projectRenderer } from "../ui/projectRender.ts";
import type { Mesh, Model, Place, Point } from "../ui/types.ts";
import { canvas, complete, sixFolderCity } from "./fixtures.ts";
import { near, rectangle } from "./geometry.ts";

const shapesOf = (model: Model) => projectRenderer(canvas(), model).shapes;
const meshOf = (model: Model) => cityMesh(model, shapesOf(model));
// Everything of the island that is dry.
const landOf = (model: Model) => [
  ...model.perimeter,
  ...model.coast.flatMap((strip) => strip.line),
];
const floats = ({ buffer, byteOffset, byteLength }: Uint8Array) =>
  new Float32Array(buffer, byteOffset, byteLength / 4);

test("a polygon with a hollow side is cut into triangles that cover it once", () => {
  const poly = [
    [0, 0],
    [6, 0],
    [6, 2],
    [2, 2],
    [2, 5],
    [5, 5],
    [5, 7],
    [0, 7],
  ].map(([x, y]) => ({ x, y }));
  for (const ring of [poly, [...poly].reverse()]) {
    const pieces = triangulate(ring).map((t) => area(t.map((i) => ring[i])));
    assert.equal(pieces.length, ring.length - 2);
    // No piece lies over the hollow, which would make it turn the other
    // way or leave the pieces larger than the whole. They turn one way
    // whichever way the ring was given.
    for (const piece of pieces) assert.ok(piece > 0, String(piece));
    near(
      pieces.reduce((sum, piece) => sum + piece, 0),
      Math.abs(area(ring)),
      1e-9,
    );
  }
  assert.deepEqual(triangulate(poly.slice(0, 2)), []);
});

// How a vertex of a building is laid out (city/src/buildings.rs), in words of
// four bytes. First comes its place on the plain prism over the lot, and then
// that on the building in its own form.
const VERTEX = 9,
  // How high it is on the one and on the other, as a part of the height.
  PLAIN = 4,
  FORMED = 5,
  // The number of its building and the kind of its surface.
  BELONGS = 7,
  FACING = 8;
const NUMBER = 0xffffff,
  ROOF = 1 << 24,
  INNER = 2 << 24,
  WALL = 4 << 24,
  KERB = 32 << 24;

test("each building is a prism over its own lot until its form is asked for", () => {
  const model = sixFolderCity(),
    shapes = shapesOf(model),
    mesh = buildingMesh(shapes) as Mesh;
  const f = floats(mesh.vertices),
    u = new Uint32Array(f.buffer, f.byteOffset, f.length);
  assert.equal(shapes.length, model.files.size);
  assert.equal(mesh.info.length, 8 * shapes.length);
  assert.equal(mesh.count % 3, 0);
  assert.equal(mesh.indices.length, mesh.count + mesh.mirrored);
  // The ground each kind of surface covers, and how many triangles are
  // walls.
  const covered = shapes.map(() => ({ roof: 0, kerb: 0, paving: 0, walls: 0 }));
  for (let i = 0; i < mesh.count; i += 3) {
    const corners = [...mesh.indices.subarray(i, i + 3)].map((k) => k * VERTEX);
    for (const at of corners) assert.ok(at < f.length, "no such vertex");
    const surface = u[corners[0] + BELONGS],
      id = surface & NUMBER;
    for (const at of corners) {
      assert.equal(u[at + BELONGS] & NUMBER, id, "a triangle of two buildings");
      // Heights are parts of the building's own, so that it can be given
      // another without being made again; nothing stands outside it.
      for (const h of [f[at + PLAIN], f[at + FORMED]])
        assert.ok(h >= 0 && h <= 1 + 1e-6, `${h} of the height of ${id}`);
      // A wall says which way it faces, for the light to be worked out
      // wherever the camera has turned to: two halves of a word, each a
      // signed part of 32767.
      if (surface & WALL) {
        const face = u[at + FACING],
          x = (face << 16) >> 16,
          y = face >> 16;
        near(Math.hypot(x, y), 32767, 2, "the length of a direction");
      }
    }
    const ground = area(corners.map((at) => ({ x: f[at], y: f[at + 1] })));
    if (surface & KERB) covered[id].kerb += ground;
    else if (surface & INNER) covered[id].paving += ground;
    else if (surface & ROOF && corners.every((at) => f[at + PLAIN] === 1))
      covered[id].roof += ground;
    else if (surface & WALL) covered[id].walls++;
  }
  let tall = 0,
    flat = 0;
  for (const [id, { p, height }] of shapes.entries()) {
    const lot = area(p.tile.poly),
      { roof, kerb, paving, walls } = covered[id];
    // Where it stands now and where it is going are the same at rest.
    assert.equal(mesh.info[id * 8 + 1], Math.fround(height), p.id);
    assert.equal(mesh.info[id * 8 + 3], Math.fround(height), p.id);
    // Every file has its lot, built on or not: a building may sink to
    // nothing when its height is given another meaning.
    near(kerb, lot, 1e-3 * lot, "the kerb of " + p.id);
    near(paving, lot, 1e-3 * lot, "the paving of " + p.id);
    if (!height) continue;
    tall++;
    assert.ok(walls > 0, p.id);
    // The plain roof is the lot itself, unless the building ends in a
    // point and has no roof at all.
    if (!roof) continue;
    flat++;
    near(roof, lot, 1e-3 * lot, "the roof of " + p.id);
  }
  assert.ok(tall > 0 && tall < shapes.length, `${tall} are built on`);
  assert.ok(flat > tall / 2, `${flat} of ${tall} have a flat roof`);
});

test("streets are strung into runs, each beginning where the one before it ends", () => {
  const { streets } = sixFolderCity();
  let joined = 0;
  for (const s of streets) {
    const what = "street " + s.index;
    // What goes each way adds up to what the street carries.
    assert.equal((s.forth ?? 0) + (s.back ?? 0), s.load ?? 0, what);
    assert.ok(s.run >= 0, what);
    // Each street knows how long its whole run is.
    assert.ok(s.whole >= s.length - 1e-9, what);
    for (const other of [s.before, s.after]) {
      if (!other) continue;
      joined++;
      assert.ok(other.before === s || other.after === s, what);
      assert.ok(
        [other.a, other.b].some((q) => q === s.a || q === s.b),
        what,
      );
    }
    if (!s.after) continue;
    // The next one is counted from one end or from the other.
    const end = s.run + s.length,
      { run, length } = s.after;
    near(Math.min(Math.abs(run - end), Math.abs(run + length - end)), 0, 1e-6);
  }
  assert.ok(joined > 0);
  // Runs do not all count from the same place, or their lights would set
  // out together.
  const starts = new Set(streets.filter((s) => !s.before).map((s) => s.run));
  assert.ok(starts.size > 1);
});

test("lights are laid along a street once for each way it is travelled", () => {
  const { streets } = sixFolderCity(),
    f = floats(complete(flowSteps(streets)));
  // The numbers told of a light. It begins with the ends of its street. After
  // one that is not looked at here come how far apart the lights are, which
  // of them it is and how busy the street is.
  const LIGHT = 11;
  assert.equal(f.length % LIGHT, 0);
  assert.ok(f.length > 0);
  const lit = new Set<string>();
  for (let o = 0; o < f.length; o += LIGHT) {
    const [ax, ay, bx, by, , step, j, busy] = f.subarray(o, o + LIGHT);
    // Places are a whole number of grains apart, a power of two of them,
    // and there are as many as fit the street.
    assert.ok(Number.isInteger(Math.log2(step / grain)), `${step} apart`);
    assert.ok(j * step < Math.hypot(bx - ax, by - ay) + 1e-3, "past the end");
    assert.ok(busy >= 0);
    lit.add([ax, ay, bx, by].join());
  }
  const ways = streets.flatMap((s) => [s.forth, s.back]).filter(Boolean);
  assert.equal(lit.size, ways.length);
});

test("the ground, lines and lights are cut into the ranges they are drawn in", () => {
  const model = sixFolderCity(),
    mesh = meshOf(model),
    { ranges } = mesh;
  // How many rows there are of what each range is a part of: the corners of
  // triangles, lines of 32 bytes, trees of 16 and points of 32.
  const rows: Record<string, number> = {
    water: mesh.ground.indices.length,
    roads: mesh.lines.byteLength / 32,
    trees: mesh.trees.byteLength / 16,
    lamps: mesh.points.byteLength / 32,
  };
  for (const [name, [from, count]] of Object.entries(ranges)) {
    assert.ok(from >= 0 && count >= 0, name);
    if (rows[name]) assert.ok(from + count <= rows[name], name);
  }
  // The sea is there whether or not the city has a channel: two triangles.
  assert.ok(ranges.water[1] >= 6);
  assert.ok(ranges.shelf[1] > 0);
  // Every block is paved, with a triangle or more.
  assert.ok(model.islands.length > 1);
  assert.ok(ranges.land[1] >= 3 * model.islands.length);
  assert.ok(mesh.tallest > 0);
  // A warning light knows its building, to stay on the roof as it rises.
  for (const [row, shape] of mesh.beacons) {
    assert.ok(row < rows.lamps);
    assert.ok(shape.p.beacon, shape.p.id);
  }
});

test("seen from twice as far, one lamp stands for those around it", () => {
  const { points, ranges } = meshOf(sixFolderCity()),
    f = floats(points),
    [from, count] = ranges.lamps;
  // A point is eight numbers. The road of a lamp is how busy that road is.
  const lamps = Array.from({ length: count }, (_, i) => {
    const [x, y, , road, level] = f.subarray(8 * (from + i));
    return { x, y, road, level };
  });
  type Lamp = (typeof lamps)[number];
  const highest = Math.max(...lamps.map((lamp) => lamp.level));
  assert.ok(highest > 0);
  let before = lamps.length;
  for (let level = 0; level <= highest; level++) {
    // The cells begin at thirty units of the map and double.
    const cell = 30 * 2 ** level,
      cellOf = ({ x, y }: Lamp) =>
        Math.floor(x / cell) + "," + Math.floor(y / cell);
    const lit = lamps.filter((lamp) => lamp.level >= level),
      byCell = new Map(lit.map((lamp) => [cellOf(lamp), lamp]));
    // Those still lit stand in cells of their own, so they thin evenly.
    assert.equal(byCell.size, lit.length, "at level " + level);
    // A lamp that has gone out left one lit in its cell, on a road at least
    // as busy.
    for (const lamp of lamps) {
      if (lamp.level >= level) continue;
      const left = byCell.get(cellOf(lamp));
      assert.ok(left, `no lamp left in ${cellOf(lamp)} at level ${level}`);
      assert.ok(left.road >= lamp.road, `${left.road} for ${lamp.road}`);
    }
    assert.ok(lit.length <= before);
    before = lit.length;
  }
  // From far enough the town is a lamp or so: one for each quarter of the
  // map about its origin, where the cells of every size meet.
  assert.ok(before >= 1 && before <= 4, `${before} lamps are left`);
});

test("the ground turns warmer where the files are older, and no lighter", () => {
  type Rgb = ReturnType<typeof weathered>;
  const light = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const plain = weathered("#15181b", null);
  assert.deepEqual(plain, [0x15, 0x18, 0x1b]);
  let before = 0;
  for (const age of [0, 0.5, 1, 1.7, 2.4, 3]) {
    const tone = weathered("#15181b", age);
    near(light(tone), light(plain), 1e-9, "the light at age " + age);
    const warmth = tone[0] / tone[2];
    assert.ok(warmth > before, `${before}, then ${warmth} at age ${age}`);
    before = warmth;
  }
  // The newest ground is colder than ground of no known age, the oldest warmer.
  assert.ok(weathered("#15181b", 0)[2] > plain[2]);
  assert.ok(weathered("#15181b", 3)[0] > plain[0]);
});

test("a village has trees on its lots, drawn after the lots", () => {
  const model = sixFolderCity();
  assert.ok(model.village);
  const { ranges, trees } = meshOf(model),
    [from, count] = ranges.groves;
  assert.ok(count > 0);
  assert.ok((from + count) * 16 <= trees.byteLength);
  // The trees of the shore and the parks come first and are not among them.
  assert.ok(ranges.trees[0] + ranges.trees[1] <= from);
});

// How much room a box leaves on the side where it leaves the least.
const room = (
  box: { x: number; y: number; w: number; h: number },
  of: Point[],
) =>
  Math.min(
    ...of.flatMap(({ x, y }) => [
      x - box.x,
      box.x + box.w - x,
      y - box.y,
      box.y + box.h - y,
    ]),
  );

test("the island is charted once, and the water knows where on the chart it is", () => {
  const model = sixFolderCity(),
    { chart, ground, ranges } = meshOf(model);
  // The chart holds all the land, with open sea to spare on every side.
  assert.ok(room(chart, landOf(model)) > 100);
  // Three units of the map to a cell, or more where the island is large.
  assert.ok(chart.cell >= 3);
  assert.ok(chart.columns > 0 && chart.columns <= 2048);
  assert.ok(chart.rows > 0 && chart.rows <= 2048);
  near(chart.columns * chart.cell, chart.w, chart.cell);
  // The sea is the first of the water: four corners far outside the chart,
  // each told where it lies in lengths of the chart. A corner is six words,
  // of which the last is the kind of ground, one for water.
  const corner = 6 * ground.indices[ranges.water[0]],
    [x, y, across, down] = floats(ground.vertices).subarray(corner);
  assert.equal(new Uint32Array(ground.vertices.buffer)[corner + 5], 1);
  near(across, (x - chart.x) / chart.w, 1e-3);
  near(down, (y - chart.y) / chart.h, 1e-3);
  assert.ok(Math.abs(x) > chart.w, `${x} in a chart of ${chart.w}`);
});

test("the skyline lies over all the land and keeps its place while the island grows a little", () => {
  const model = sixFolderCity(),
    { skyline } = meshOf(model);
  // Everything that stands is on the land, and its shade reaches a little
  // way past it.
  assert.ok(room(skyline, landOf(model)) >= 32);
  // Half a unit of the map to a cell, or more where the island is large.
  assert.ok(skyline.cell >= 0.5);
  assert.ok(skyline.columns <= 2048 && skyline.rows <= 2048);
  assert.equal(skyline.columns * skyline.cell, skyline.w);
  assert.equal(skyline.rows * skyline.cell, skyline.h);
  // It goes by steps, so a coast that moves by less than a step leaves
  // it where it was: the shade of one city is laid over that of the last.
  for (const at of [skyline.x, skyline.y])
    assert.ok(Number.isInteger(at / 128));
  assert.equal(skyline.columns % 64, 0);
  assert.equal(skyline.rows % 64, 0);
  const wider = {
    ...model,
    perimeter: model.perimeter.map((q) => ({ x: q.x * 1.004, y: q.y })),
  };
  assert.deepEqual(cityMesh(wider, shapesOf(model)).skyline, skyline);
});

test("the sheet of the sea meets itself at its edges and runs with the wind", () => {
  const { waves, lift } = spectrum();
  assert.equal(waves.length, 56);
  // The squares of the slopes and of the heights, summed over all waves.
  let steep = 0,
    high = 0,
    downwind = 0;
  for (const [across, down, height, start] of waves) {
    // A whole number of each wave fits the sheet both ways, so it repeats
    // without a seam.
    assert.ok(Number.isInteger(across) && Number.isInteger(down));
    const fits = Math.hypot(across, down);
    assert.ok(fits >= 1 && fits < 45);
    assert.ok(height > 0 && start >= 0 && start < 2 * Math.PI);
    steep += (fits * height) ** 2 / 2;
    high += height ** 2 / 2;
    if (across > Math.abs(down)) downwind++;
  }
  // Most waves run nearer the wind than across it.
  assert.ok(downwind > 0.7 * waves.length);
  // Slopes and heights both fit the eight bits either side of a half.
  near(Math.sqrt(steep), 0.2, 1e-9, "the slopes");
  near(lift * Math.sqrt(high), 0.17, 1e-9, "the heights");
  // Short waves are lower than long ones, more than in proportion.
  const heights = waves
    .toSorted((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]))
    .map(([, , height]) => height);
  assert.ok(heights[0] > 20 * heights.at(-1)!);
  // The same waves every time, and all of them in the shader.
  assert.deepEqual(spectrum().waves, waves);
  assert.ok(shaders.includes("array<vec4f, 56>"));
});

test("a city in a hurry has no lawns or kerbs, and all else is as it was", () => {
  const model = sixFolderCity(),
    shapes = shapesOf(model),
    whole = cityMesh(model, shapes),
    bare = complete(cityMeshSteps(model, shapes, undefined, true))!;
  assert.equal(whole.bare, false);
  assert.equal(bare.bare, true);
  assert.ok(whole.ranges.kerbs[1] > 0);
  assert.equal(bare.ranges.kerbs[1], 0);
  for (const name of ["water", "shelf", "trees", "bridges", "lamps"] as const)
    assert.equal(bare.ranges[name][1], whole.ranges[name][1], name);
  assert.deepEqual(bare.buildings.indices, whole.buildings.indices);
});

test("a lawn keeps to its lot and its trees clear of the building", () => {
  const box = (x: number, y: number, w: number, h: number) =>
      bounds(rectangle(x, y, w, h)),
    lot = box(100, 50, 120, 90),
    house = box(110, 60, 40, 30),
    file = { plot: lot, tile: house } as Place;
  const { ring, trees } = lawnOf(file)!;
  assert.ok(room(lot, ring) > 0);
  assert.ok(trees.length > 3);
  for (const tree of trees) {
    const { x, y, r } = tree,
      dx = Math.max(house.x - x, 0, x - house.x - house.w),
      dy = Math.max(house.y - y, 0, y - house.y - house.h);
    assert.ok(Math.hypot(dx, dy) > r, `at ${x}, ${y}`);
    assert.ok(room(lot, [tree]) > r, `at ${x}, ${y}`);
  }
  // Where the building takes most of the lot, in a village and on the lot
  // of a file that is not there, there is none.
  assert.equal(lawnOf({ ...file, tile: box(102, 52, 100, 80) }), null);
  assert.equal(lawnOf({ ...file, village: true }), null);
  assert.equal(lawnOf({ ...file, absent: true }), null);
});
