import test from "node:test";
import assert from "node:assert/strict";
import {
  covers,
  crest,
  eras,
  footing,
  massing,
  monumental,
  plain,
  seat,
  summit,
} from "../ui/massing.ts";
import type { Form, Place, Point, Poly, Tier } from "../ui/types.ts";
import { near, nearPoint, rectangle } from "./geometry.ts";

const square = (side: number) => rectangle(0, 0, side);
// A file on a square lot, and one of a village.
const file = (id: string, side = 20, crane = false, era?: number) =>
  ({ id, crane, era, tile: { poly: square(side) } }) as Place;
const house = (id: string, side = 20, crane = false, era?: number): Place => ({
  ...file(id, side, crane, era),
  village: true,
});
const ids = Array.from({ length: 400 }, (_, i) => `src/module-${i}/file.ts`);

// Every age a file may have, with none known among them.
const ERAS = [undefined, 0, 1, 2, 3];
// Everything of a form that can be seen.
const told = (form: Form) => JSON.stringify(form.tiers);

test("a building of a city is its lot raised to its height, whatever its file is", () => {
  for (const height of [6, 30, 90, 200])
    for (const [i, id] of ids.entries()) {
      // Of any age, with a crane or without, a landmark or not.
      const p = file(id, 20 + (i % 5) * 10, i % 7 === 0, ERAS[i % 5]);
      if (i % 11 === 0) p.landmark = 1 + (i % 4);
      const form = massing(p, height);
      assert.equal(form.tiers, plain, `${id} at ${height}`);
      assert.equal(form.anchor, -1);
      assert.equal(form.slope, null);
      assert.equal(form.ridge, null);
    }
  assert.deepEqual(plain, [{ s0: 1, s1: 1, lo: 0, hi: 1 }]);
});

test("every form of a village keeps to its lot and has the height of the file at the top", () => {
  for (const height of [6, 30, 90])
    for (const id of ids) {
      const { tiers } = massing(house(id), height);
      assert.equal(Math.min(...tiers.map((t) => t.lo)), 0);
      assert.equal(Math.max(...tiers.map((t) => t.hi)), 1);
      for (const t of tiers) {
        const what = `${JSON.stringify(t)} of ${id} at ${height}`;
        assert.ok(t.hi > t.lo, what);
        assert.ok(t.s0 <= 1 && t.s1 <= t.s0 && t.s1 >= 0, what);
      }
    }
});

test("a form follows the path and the proportions, not the rest of the village", () => {
  const a = massing(house("src/app/editor.ts"), 60);
  assert.deepEqual(massing(house("src/app/editor.ts"), 60), a);
  const variants = (height: number) =>
    new Set(ids.map((id) => told(massing(house(id), height))));
  // Houses and what stands over them each draw from several silhouettes.
  for (const height of [6, 90])
    assert.ok(variants(height).size >= 5, `${variants(height).size} forms`);
  assert.equal(massing(house("src/app/empty.ts"), 0).tiers, plain);
});

test("a crane in a village stands on a level roof over the centroid", () => {
  for (const height of [6, 30, 90])
    for (const [i, id] of ids.entries()) {
      // Of any age: the old houses are the ones with ridges.
      const form = massing(house(id, 20, true, ERAS[i % 5]), height);
      assert.equal(form.anchor, -1);
      for (const t of form.tiers) {
        assert.equal(t.s0, t.s1, id);
        assert.ok(!t.shed && !t.ridge, id);
      }
    }
});

test("a pointer picks a setback tower by its tiers, not by the air beside them", () => {
  const form = {
    tiers: [
      { s0: 1, s1: 1, lo: 0, hi: 0.5 },
      { s0: 0.5, s1: 0.5, lo: 0.5, hi: 1 },
    ],
    anchor: -1,
    offset: 0,
  } as Form;
  const points = square(20);
  const hit = (x: number, y: number) => covers(form, points, 10, 10, x, y, 40);
  // It is forty high, so its middle is at -40 of the screen at the top.
  assert.ok(hit(10, -30), "the middle of the roof");
  assert.ok(hit(10, -10), "a wall of the upper tier");
  assert.ok(hit(2, 15), "a wall of the podium");
  assert.ok(hit(2, -15), "the roof of the podium");
  assert.ok(!hit(2, -24), "above the podium on the left");
  assert.ok(!hit(18, -30), "above the podium on the right");
  assert.ok(!hit(10, -36), "past the top");
  // The plain prism of the same parcel still covers that air.
  assert.ok(covers(null, points, 10, 10, 2, -24, 40));
  // Flat on the ground the footprint alone decides.
  assert.ok(covers(form, points, 10, 10, 2, 2, 0));
  assert.ok(!covers(form, points, 10, 10, 2, -2, 0));
});

test("a pointer picks a pitched roof by its faces, not by the air beside them", () => {
  const form = {
    tiers: [
      { s0: 1, s1: 1, lo: 0, hi: 0.5 },
      { s0: 1, s1: 0, lo: 0.5, hi: 1 },
    ],
    anchor: -1,
    offset: 0,
  } as Form;
  const points = square(20);
  const hit = (x: number, y: number) => covers(form, points, 10, 10, x, y, 40);
  // The walls end at -20 of the screen and the tip is at -30.
  assert.ok(hit(10, -29), "just under the tip");
  assert.ok(hit(2, -15), "the slope over the left wall");
  assert.ok(!hit(2, -28), "beside the slope on the left");
  assert.ok(!hit(18, -28), "beside the slope on the right");
});

test("a quarter of the files belong to each era, and files of one age to one", () => {
  // A hundred files, each of its own age: four even quarters.
  const each = Array.from({ length: 100 }, (_, i) => 3 * i),
    era = eras(each);
  const count = [0, 0, 0, 0];
  for (const age of each) count[era(age)!]++;
  assert.deepEqual(count, [25, 25, 25, 25]);
  // A file never grows younger by being left alone.
  for (let i = 1; i < each.length; i++)
    assert.ok(era(each[i])! >= era(each[i - 1])!, `${each[i]} days`);
  // What counts is the order, not the days: ten years or three months.
  const long = eras(each.map((age) => 40 * age));
  for (const age of each) assert.equal(long(40 * age), era(age));
  // Files changed together stay together, at the middle of their place: a
  // commit that touched most of them makes the quarters uneven.
  const lumped = [0, 1, ...new Array(60).fill(5), 9, ...new Array(37).fill(29)],
    lump = eras(lumped);
  assert.equal(lump(0), 0);
  assert.equal(lump(5), 1);
  assert.equal(lump(9), 2);
  assert.equal(lump(29), 3);
  // Nothing known of a file's age: no era, and it does not count.
  assert.equal(eras([undefined, 4, 8])(undefined), undefined);
  assert.equal(eras([undefined, 4, 8])(4), 1);
  assert.equal(eras([undefined, 4, 8])(8), 3);
  assert.equal(eras([])(3), undefined);
});

test("a ridge runs along the longest side of the lot, over its middle", () => {
  const lot = rectangle(0, 0, 40, 10),
    middle = { x: 20, y: 5 };
  // A house of a village under one ridge, standing in the middle of its lot.
  const form = ids
    .map((id) => {
      const p = { id, era: 3, village: true, tile: { poly: lot } };
      return massing(p as Place, 6);
    })
    .find((form) => form.anchor < 0 && form.tiers.at(-1)!.ridge)!;
  const roof = form.tiers.at(-1)!;
  assert.ok(form.ridge && roof.ridge! > 0 && roof.s1 === 0);
  const tops = lot.map((_, i) => crest(form, roof, lot, i, middle));
  // Every corner comes up to the line through the middle, short of the ends.
  for (const top of tops) {
    near(top.y, middle.y, 1e-9);
    assert.ok(top.x > 5 && top.x < 35, String(top.x));
  }
  const [left, right, across, back] = tops;
  near(left.x, back.x, 1e-9, "the left end");
  near(right.x, across.x, 1e-9, "the right end");
  assert.ok(right.x - left.x > 10, `from ${left.x} to ${right.x}`);
  // The same on a screen that turns and squashes the map.
  const seen = (q: Point) => ({
    x: 0.8 * q.x - 0.5 * q.y + 3,
    y: 0.3 * q.x + 0.5 * q.y,
  });
  const shown = lot.map(seen);
  for (const [i, top] of tops.entries())
    nearPoint(crest(form, roof, shown, i, seen(middle)), seen(top), 1e-9);
  // A tier without a ridge is scaled about the middle.
  const tier = { s0: 1, s1: 0.5 } as Tier;
  assert.deepEqual(crest(form, tier, lot, 1, middle), { x: 30, y: 2.5 });
});

test("a village is built of houses under pitched roofs, in gardens", () => {
  const pitched = ({ tiers }: Form) =>
    tiers.some((t) => t.shed || t.ridge || t.s1 === 0);
  const forms = (kind: string, side: number, era: number, height: number) =>
    Array.from({ length: 400 }, (_, i) =>
      massing(house(`${kind}/${i}`, side, false, era), height),
    );
  for (const era of [0, 1, 2, 3]) {
    const cottages = forms("cottage/" + era, 24, era, 10);
    // Every house stands back from its lot, whatever its age.
    for (const { tiers } of cottages) {
      const widest = Math.max(...tiers.map((t) => t.s0));
      assert.ok(widest >= 0.76 && widest <= 0.86, String(widest));
    }
    // Most houses are pitched in every era, and the old ones under ridges.
    const roofs = cottages.filter(pitched).length,
      ridges = cottages.filter((form) => form.ridge).length;
    assert.ok(roofs > 200, `${roofs} of 400 are pitched in era ${era}`);
    if (era >= 2)
      assert.ok(ridges > 150, `${ridges} of 400 have a ridge in era ${era}`);
  }
  // What stands tall in a village ends in a roof too, more often than not.
  const pointed = forms("tower", 10, 3, 40).filter(pitched).length;
  assert.ok(pointed > 300, `${pointed} of 400 towers are pointed`);
});

test("a tier narrows toward its own middle, wherever it is scaled about", () => {
  const lot = square(40),
    form = { anchor: 2, offset: 0.5, tiers: [] as Tier[], ridge: null } as Form;
  // Scaled about a point halfway to the corner at (40, 40).
  const t = { s0: 0.4, s1: 0, lo: 0, hi: 1 },
    a = seat(form, t, lot, 20, 20);
  assert.deepEqual([a.x, a.y, a.cx, a.cy], [30, 30, 20, 20]);
  // Its foot runs from (18, 18) to (34, 34), and its point is over the
  // middle of that: not over the point it was scaled about.
  for (let i = 0; i < 4; i++)
    assert.deepEqual(crest(form, t, lot, i, a), { x: 26, y: 26 });
  assert.deepEqual(summit({ ...form, tiers: [t] }, lot, 20, 20), {
    x: 26,
    y: 26,
  });
  // A tier that keeps half its width keeps its middle too.
  const half = crest(form, { ...t, s1: 0.2 }, lot, 0, a);
  nearPoint(half, { x: 22, y: 22 }, 1e-9);
});

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
// The box round the feet of some tiers on a square lot.
function footprint(form: Form, tiers: Tier[], lot: Poly): Box {
  const middle = lot[2].x / 2;
  const corners = tiers.flatMap((t) => {
    const at = seat(form, t, lot, middle, middle);
    return lot.map((q) => ({
      x: at.x + (q.x - at.x) * t.s0,
      y: at.y + (q.y - at.y) * t.s0,
    }));
  });
  const xs = corners.map((q) => q.x),
    ys = corners.map((q) => q.y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
}
const overlap = (a: Box, b: Box) =>
  a.right > b.left + 1e-9 &&
  b.right > a.left + 1e-9 &&
  a.bottom > b.top + 1e-9 &&
  b.bottom > a.top + 1e-9;

test("a large lot in a village is a homestead: several houses round a yard", () => {
  // The side of the lot, how large a part of it a house takes, and the
  // fewest houses there are.
  for (const [side, part, least] of [
    [36, 0.36, 2],
    [60, 0.22, 5],
  ]) {
    const lot = square(side),
      middle = side / 2;
    for (let i = 0; i < 120; i++) {
      const id = `farm/${side}/${i}`,
        crane = i % 4 === 0,
        p = house(id, side, crane, i % 4);
      assert.equal(footing({ ...p, village: false }), side);
      near(footing(p), part * side, 1e-9, id);
      const form = massing(p, 0.8 * part * side);
      for (const t of form.tiers) assert.ok(t.at, id + " has no yard");
      // Each house is the tiers that share a place on the lot.
      const houses = [...Map.groupBy(form.tiers, (t) => t.house).values()].map(
        (tiers) => ({
          tiers,
          box: footprint(form, tiers, lot),
          height: Math.max(...tiers.map((t) => t.hi)),
        }),
      );
      assert.ok(houses.length >= least, `${houses.length} houses in ${id}`);
      for (const { box } of houses) {
        assert.ok(box.left >= -1e-9 && box.top >= -1e-9, id);
        assert.ok(box.right <= side + 1e-9 && box.bottom <= side + 1e-9, id);
      }
      for (const [j, a] of houses.entries())
        for (const b of houses.slice(j + 1))
          assert.ok(!overlap(a.box, b.box), "two houses overlap in " + id);
      // One house has the height of the file and the rest are lower.
      const full = houses.filter(({ height }) => height === 1);
      assert.equal(full.length, 1, id);
      // A crane stands on a level roof, and on the highest.
      const roof = full[0].tiers.findLast((t) => t.hi === 1)!;
      if (crane) assert.ok(roof.s0 === roof.s1 && !roof.shed, id);
      // And the pointer finds a house, not the yard between them.
      const [first] = form.tiers,
        foot = footprint(form, [first], lot);
      if (first.lo === 0)
        assert.ok(
          covers(
            form,
            lot,
            middle,
            middle,
            (foot.left + foot.right) / 2,
            (foot.top + foot.bottom) / 2,
            0,
          ),
          id,
        );
    }
  }
  // A lot that one house fills is no homestead.
  for (const t of massing(house("cot"), 8).tiers) assert.ok(!t.at);
});

// A landmark of a village. That of a city is a column like the rest.
const landmark = (rank: number): Place => ({
  ...house("src/old/core-" + rank + ".ts", 40, false, 3),
  landmark: rank,
});

test("a landmark is a monument: like nothing else, and no two alike", () => {
  const shape = (rank: number, height: number) =>
    massing(landmark(rank), height);
  for (const height of [20, 120]) {
    const forms = [1, 2, 3, 4].map((rank) => shape(rank, height)),
      ordinary = massing({ ...landmark(1), landmark: undefined }, height);
    // Four landmarks in a row are four different monuments.
    assert.equal(new Set(forms.map(told)).size, 4);
    for (const [i, form] of forms.entries()) {
      const what = `landmark ${i + 1} at ${height}`;
      assert.notEqual(told(form), told(ordinary), what);
      // It reaches the height its file was given and stands in a square:
      // nothing of it reaches the edge of its lot.
      assert.equal(Math.max(...form.tiers.map((t) => t.hi)), 1, what);
      assert.equal(Math.min(...form.tiers.map((t) => t.lo)), 0, what);
      assert.ok(Math.max(...form.tiers.map((t) => t.s0)) < 1, what);
      for (const t of form.tiers) assert.ok(t.hi > t.lo && t.s1 <= t.s0, what);
    }
  }
  // The same landmark is the same monument every time.
  assert.equal(told(shape(3, 120)), told(shape(3, 120)));
});

test("a tall landmark is a tower and a low one a hall, and twelve in one city are told apart", () => {
  const ranks = Array.from({ length: 12 }, (_, i) => i + 1);
  const kinds = (height: number) =>
    new Set(ranks.map((rank) => told(massing(landmark(rank), height))));
  // There are eight towers and four halls. One between may be either.
  const towers = kinds(200),
    halls = kinds(20),
    between = kinds(80);
  assert.equal(towers.size, 8);
  assert.equal(halls.size, 4);
  assert.ok(towers.isDisjointFrom(halls));
  assert.ok(!between.isDisjointFrom(towers));
  assert.ok(!between.isDisjointFrom(halls));
  // Twelve landmarks of every height on their lots are twelve monuments
  // while there are that many a file of that height may be, and never two
  // alike beside each other.
  const heights = [230, 190, 130, 88, 88, 86, 88, 90, 64, 70, 70, 76],
    city = heights.map((height, i) => ({ p: landmark(i + 1), height }));
  monumental(city);
  const built = city.map(({ p, height }) => told(massing(p, height)));
  assert.equal(new Set(built).size, 12);
  // Asked about again at a height its monument is not built at, it is
  // another that is.
  const [{ p }] = city,
    low = told(massing(p, 20));
  assert.notEqual(low, built[0]);
  assert.ok(halls.has(low));
});
