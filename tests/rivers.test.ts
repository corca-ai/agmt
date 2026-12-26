import test from "node:test";
import assert from "node:assert/strict";
import { cover } from "../ui/mapLayout.ts";
import { area, clearance } from "../ui/parcels.ts";
import { cityOf } from "./fixtures.ts";
import { distance, inside, slenderness } from "./geometry.ts";

// Parts of `size` files, each file in a folder of its own. `linked` says
// whether one file calls another by the parts the two are in, and `bridge`
// is one call more. `extra` is a number of lines more in the second file.
interface Parts {
  names: string[];
  size: number;
  linked: (from: number, to: number, i: number, j: number) => boolean;
  bridge?: [from: string, to: string];
  extra?: number;
}
function cityOfParts({ names, size, linked, bridge, extra = 0 }: Parts) {
  const partOf = (i: number) => Math.floor(i / size);
  const files = Array.from({ length: names.length * size }, (_, i) => ({
    path: `${names[partOf(i)]}/${i}/main.ts`,
    lines: 100 + (i === 1 ? extra : 0),
    keys: ["n" + i],
  }));
  const calls: string[][] = [];
  for (const i of files.keys())
    for (const j of files.keys())
      if (i !== j && linked(partOf(i), partOf(j), i, j))
        calls.push(["n" + i, "n" + j]);
  if (bridge) calls.push(bridge);
  // The shape of the island goes by the name. On this one no plot is so
  // pointed that less than half of what is asked for can be built on it.
  return cityOf({ project: "", files, new: calls });
}
// Two parts of eight files with one call between them.
const parted = (extra = 0) =>
  cityOfParts({
    names: ["alpha", "omega"],
    size: 8,
    linked: (from, to) => from === to,
    bridge: ["n1", "n12"],
    extra,
  });

test("parts with little to do with each other are parted by water, with a bridge for what passes", () => {
  const model = parted();
  assert.equal(model.regions.filter((r) => r.water).length, 2);
  assert.equal(model.bridges.length, 1);
  const [bridge] = model.bridges;
  const over = model.levels[1].links.find(
    (e) => e.a.parent.region !== e.b.parent.region,
  )!;
  assert.ok(over.route!.includes(bridge));
  assert.equal(bridge.load, 1);
  // A line more in one file does not send the bridge elsewhere.
  const [next] = parted(1).bridges,
    moved = distance(next.a, bridge.a);
  assert.ok(moved < 10 * model.size, `the bridge has moved by ${moved}`);
  let exact = 0;
  for (const p of model.files.values()) {
    for (const v of p.tile.poly)
      assert.ok(inside(p.parent.region!.bank, v), p.id + " is in the water");
    // Each stands on the ground its lines ask for, or on less where its
    // plot is too pointed to hold that much in a rectangle that stands
    // back from the street and is no more than two and a half times as
    // long as wide, or that stands in line with the district where the
    // plot is cut askew.
    const asked = cover(p) * model.each * p.built,
      built = area(p.tile.poly);
    assert.ok(
      built < asked + 1e-4 && built > 0.45 * asked,
      `${p.id} is built on ${built / asked} of what it asks for`,
    );
    assert.ok(slenderness(p.tile.poly) < 2.5001, p.id + " is a wall");
    if (Math.abs(built - asked) < 1e-4) exact++;
  }
  assert.ok(exact >= 5, `${exact} have all the ground they ask for`);
});

test("a city whose parts are all bound together has no channel, and land all round its edge", () => {
  const model = cityOfParts({
    names: ["alpha", "omega"],
    size: 8,
    linked: () => true,
  });
  assert.equal(model.bridges.length, 0);
  assert.equal(model.regions.length, 1);
  assert.equal(model.regions[0].scale, 1);
  const [strip, ...others] = model.coast;
  assert.ok(strip.closed && !strip.islet);
  assert.equal(strip.foot.length, strip.line.length);
  // Whatever else there is lies off it, in the sea.
  for (const islet of others) {
    assert.ok(islet.islet);
    for (const q of islet.line)
      assert.ok(!inside(strip.line, q), "an islet lies on the land");
  }
  const middle = { x: 0, y: 0 },
    reach = Math.max(...model.perimeter.map((q) => distance(q, middle)));
  // The coast lies outside the city everywhere, and not far outside.
  for (const q of strip.line) {
    assert.ok(!inside(model.perimeter, q), "the coast runs into the city");
    assert.ok(distance(q, middle) < reach + model.shore, "the coast is far");
  }
  // It is planted, and no tree stands in the city.
  assert.ok(strip.trees.length > 0);
  for (const t of strip.trees)
    assert.ok(!inside(model.perimeter, t), "a tree stands in the city");
});

test("where a region has a shore of its own, the shore that looks out is the coast", () => {
  const model = parted();
  // Both regions have drawn back from each other: neither needs more land.
  assert.ok(model.coast.every((strip) => strip.islet));
  let past = 0;
  for (const { water, poly } of model.regions) {
    const { shore, seaward } = water!;
    assert.equal(seaward.length, shore.length);
    assert.ok(seaward.includes(true), "it does not look out to sea");
    assert.ok(seaward.includes(false), "it has no side on the channel");
    // Along the channel the shore keeps inside the region, and the channel
    // stays open. Toward the sea it may run out past the edge.
    for (const [i, q] of shore.entries())
      if (!seaward[i]) assert.ok(inside(poly, q), "it runs into the channel");
      else if (!inside(model.perimeter, q)) past++;
  }
  assert.ok(past > 0, "no shore runs out past the edge");
});

test("a region stands back farther from a neighbour it has less to do with, and its banks draw back at a mouth", () => {
  // Three quarters of the island with a great deal between two of them
  // and next to nothing between those and the third.
  const model = cityOfParts({
    names: ["alpha", "beta", "omega"],
    size: 16,
    linked: (from, to, i, j) =>
      from === to || (from < 2 && to < 2 && (i + j) % 3 === 0),
    bridge: ["n1", "n40"],
  });
  const drawn = model.regions.filter((r) => r.water);
  assert.ok(drawn.length >= 2);
  const sides = drawn.flatMap((r) => r.water!.sides.filter((s) => !s.sea));
  // What is asked grows with how far apart the two sides of a cut are.
  for (const a of sides)
    for (const b of sides)
      if (a.apart > b.apart + 1e-9)
        assert.ok(a.ask > b.ask, `${a.apart} and ${b.apart} apart`);
  assert.ok(new Set(sides.map((s) => s.apart.toFixed(6))).size > 1);
  for (const region of drawn) {
    const { poly, bank } = region.flat!,
      { shore, sides, seaward } = region.water!;
    // Nothing of the land goes over its own bank, and the districts lie
    // inside it.
    for (const { p } of region.leaves)
      for (const v of p.flat.plot.poly)
        assert.ok(clearance(bank, v) >= -1e-6, p.id + " is over the bank");
    // Where a channel opens to the sea the shore is drawn back to the
    // quay: at the corner between the two it is nearer the bank than it
    // is halfway up the channel.
    let mouths = 0;
    for (const [i, side] of sides.entries()) {
      if (side.sea || !sides.at(i - 1)!.sea) continue;
      mouths++;
      // The corners of the flat sheet as they lie on the island.
      const quay = model.lie.to(bank[i]),
        corner = model.lie.to(poly[i]);
      const along = shore.filter((q) => q.side === i),
        middle = along[Math.floor(along.length / 2)];
      assert.ok(
        distance(along[0], quay) < 0.2 * distance(corner, quay),
        "the shore is not drawn back at the mouth",
      );
      const away = Math.min(...region.bank.map((v) => distance(v, middle)));
      assert.ok(away > 0.15 * side.off, `${away} from the bank half way up`);
    }
    assert.ok(mouths > 0);
    // What is sanded is drawn as coast.
    for (const [i, q] of shore.entries())
      if (q.sand) assert.ok(seaward[i], "sand along a channel");
  }
});

test("the water of a small island leaves every building something to stand on", () => {
  // One file that takes most of the island and ten small ones round it, each
  // in a folder of its own, with a channel on every side.
  const files = Array.from({ length: 11 }, (_, i) => ({
      path: `m${i}/main.ts`,
      lines: i ? 100 : 5000,
      keys: ["n" + i],
    })),
    calls = files.slice(1).map((_, i) => ["n" + i, "n" + ((3 * i + 1) % 11)]),
    model = cityOf({ files, new: calls });
  assert.ok(model.regions.some((r) => r.water));
  for (const r of model.regions) assert.ok(r.scale > 0.499, String(r.scale));
  for (const p of model.files.values()) {
    const share = area(p.tile.poly) / (cover(p) * model.each * p.built);
    assert.ok(share > 0.1, `${p.id} is built on ${share} of what it asks for`);
  }
});
