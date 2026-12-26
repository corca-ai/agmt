import test from "node:test";
import assert from "node:assert/strict";
import { cover } from "../ui/mapLayout.ts";
import { area, bearing, edging } from "../ui/parcels.ts";
import type { Model, Place, Poly } from "../ui/types.ts";
import { blocks } from "../ui/streets.ts";
import { chainCity, cityOf, plainFiles, sixFolderCity } from "./fixtures.ts";
import { distance, near, outside, parted, slenderness } from "./geometry.ts";

const sum = (values: Iterable<number>) => {
  let total = 0;
  for (const value of values) total += value;
  return total;
};
// No building is more than two and a half times as long as it is wide.
const LONGEST = 2.5001;

test("city footprints use about the same area per line across different folder sizes", () => {
  // In a city this small an island of another shape, which goes by the name,
  // may leave a plot too pointed to build on in full.
  const city = (files: [path: string, lines: number][]) =>
    cityOf({
      project: "city",
      files: files.map(([path, lines]) => ({ path, lines, keys: [] })),
    });
  const model = city([
    ["a/solo.ts", 100],
    ["b/same.ts", 100],
    ["b/big.ts", 1200],
    ["c/sub/twice.rs", 200],
  ]);
  // The ground is divided by steps of a ladder, so that a line more
  // moves nothing: a file has the same ground for each line as every
  // other within a step of a file, 1.25, and one of a district, 1.125.
  const ratios = [...model.files.values()].map(
      (p) => area(p.tile.poly) / p.lines,
    ),
    spread = Math.max(...ratios) / Math.min(...ratios);
  assert.ok(Math.min(...ratios) > 0);
  assert.ok(spread < 1.25 * 1.125, String(spread));
  // A line more or less leaves every building where it was.
  const grown = city([
    ["a/solo.ts", 101],
    ["b/same.ts", 99],
    ["b/big.ts", 1210],
    ["c/sub/twice.rs", 200],
  ]);
  for (const [id, p] of model.files)
    assert.deepEqual(grown.files.get(id)!.tile, p.tile, id);
});

test("every building stands on a rectangle inside its plot, of the ground its lines ask for", () => {
  const model = sixFolderCity(),
    files = [...model.files.values()],
    total = sum(files.map((p) => area(p.tile.poly)));
  // The ground is in proportion to the files: see `size` in the layout.
  // Each is built on a rectangle of the ground its lines ask for, less
  // where nobody depends on it (`cover`), and only a plot that cannot
  // hold that much is built on less.
  const asked = sum(files.map((p) => cover(p) * p.built * model.each)),
    share = total / asked;
  assert.ok(share < 1 + 1e-9 && share > 0.94, String(share));
  // The land is bent into an island, and no lot has lost any ground by it.
  for (const p of files)
    near(area(p.plot.poly) / area(p.flat.plot.poly), 1, 0.02, p.id);
  const lost = sum(
    files.map((p) => area(p.plot.poly) - area(p.flat.plot.poly)),
  );
  near(lost / total, 0, 0.002, "the ground lost by all together");
  for (const p of files) {
    const ring = p.tile.poly;
    assert.equal(ring.length, 4, p.id);
    for (let i = 0; i < 4; i++) {
      const [a, b, c] = [ring[i], ring[(i + 1) % 4], ring[(i + 2) % 4]],
        dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
      near(dot, 0, 1e-9 * area(ring), "a square corner of " + p.id);
      assert.ok(outside(p.plot.poly, a) < 1e-6, p.id);
    }
  }
  assert.ok(
    model.streets.some((e) => e.a.x !== e.b.x && e.a.y !== e.b.y),
    "every street runs along the axes",
  );
});

test("the ground of a city is in proportion to its files, and the most depended on are built up first", () => {
  // Some files have many that depend on them, and most have few or none.
  const towns = [500, 1000].map((count) => {
    const files = Array.from({ length: count }, (_, i) => ({
      path: `d${i % 20}/${i}.ts`,
      lines: 100,
      keys: ["n" + i],
    }));
    return cityOf({
      files,
      new: files.flatMap((_, i) =>
        [i % 7, i % 31, i % 211]
          .filter((to) => to !== i)
          .map((to) => ["n" + i, "n" + to]),
      ),
    });
  });
  // A lot is the same size whatever the count, within the steps the ground
  // grows by.
  const [a, b] = towns.map((m) => (m.halfWidth * m.halfHeight) / m.files.size);
  assert.ok(Math.max(a, b) / Math.min(a, b) < 1.15, `${a} and ${b}`);
  // A small place is all houses. As it grows it is built up, and the files
  // most depended on are built up first.
  for (const p of chainCity().files.values()) assert.ok(p.village, p.id);
  const [less, more] = towns.map((model) => {
    const files = [...model.files.values()],
      dependents = (village: boolean) =>
        files
          .filter((p) => p.village === village)
          .map((p) => p.incoming.length),
      built = dependents(false),
      houses = dependents(true);
    assert.ok(built.length && houses.length);
    assert.ok(Math.min(...built) >= Math.max(...houses));
    return built.length / files.length;
  });
  assert.ok(more > less, `${less} is built up, then ${more}`);
});

// One district of twelve files that came one after the other, in three
// chains of four, and what is added to it.
interface Coming {
  path: string;
  keys: string[];
  lines: number;
  first?: number;
}
function district(added: Coming[] = [], calls: string[][] = []) {
  const files = Array.from({ length: 12 }, (_, i): Coming => ({
    path: `src/f${String(i).padStart(2, "0")}.ts`,
    keys: ["k" + i],
    lines: 40 + 5 * i,
    first: 1000 + i,
  }));
  const chains = files.flatMap((_, i) =>
    i % 4 ? [["k" + i, "k" + (i - 1)]] : [],
  );
  return cityOf({
    // How far apart the files of a block lie goes by the shape of the
    // island, and so by the name. On this one a block is compact.
    project: "",
    files: [...files, ...added],
    new: [...chains, ...calls],
  });
}
const blocksOf = (model: Model): [id: string, files: string[]][] =>
  model.folders
    .flatMap((folder) => blocks(folder.children))
    .map((block): [string, string[]] => [block[0].id, block.map((f) => f.name)])
    .sort();

test("the files of a district stand in blocks in the order they came", () => {
  assert.deepEqual(blocksOf(district()), [
    ["src/f00.ts", ["f00.ts", "f01.ts", "f02.ts", "f03.ts"]],
    ["src/f04.ts", ["f04.ts", "f05.ts", "f06.ts", "f07.ts"]],
    ["src/f08.ts", ["f08.ts", "f09.ts", "f10.ts", "f11.ts"]],
  ]);
});

test("a file that comes joins a block and takes none apart", () => {
  const base = district(),
    // It is named before every file there is, and depends on an old one.
    more = district(
      [{ path: "src/a-new.ts", keys: ["n"], lines: 60, first: 5000 }],
      [["n", "k1"]],
    );
  // The block is still called by the file that started it, and the file
  // that came is the last in it.
  assert.deepEqual(blocksOf(more), [
    ["src/f00.ts", ["f00.ts", "f01.ts", "f02.ts", "f03.ts", "a-new.ts"]],
    ["src/f04.ts", ["f04.ts", "f05.ts", "f06.ts", "f07.ts"]],
    ["src/f08.ts", ["f08.ts", "f09.ts", "f10.ts", "f11.ts"]],
  ]);
  // The four that were there are still together in their block, whether or
  // not the block had to move: none goes far from the others.
  const size = Math.hypot(base.halfWidth, base.halfHeight);
  for (const block of blocks(base.folders[0].children)) {
    const old = block.map((f) => more.files.get(f.id)!.center),
      middle = {
        x: sum(old.map((c) => c.x)) / old.length,
        y: sum(old.map((c) => c.y)) / old.length,
      };
    for (const center of old) {
      const away = distance(center, middle) / size;
      assert.ok(away < 0.5, `${block[0].id}: ${away} of the city apart`);
    }
  }
  // Without a day it came on it is the newest, wherever its name falls.
  const unknown = district([{ path: "src/a-new.ts", keys: ["n"], lines: 60 }]);
  assert.deepEqual(blocksOf(unknown)[0], ["src/a-new.ts", ["a-new.ts"]]);
  assert.equal(blocksOf(unknown)[1][0], "src/f00.ts");
});

test("inside a district every cut runs one of its two ways, or along the kerb of its block", () => {
  const quarter = Math.PI / 2;
  const model = chainCity(
    ["app", "lib", "lib/data", "web/ui"].flatMap((folder) =>
      Array.from({ length: 48 }, (_, i) => `${folder}/f${i}.ts`),
    ),
  );
  const sides = (ring: Poly) =>
    ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length];
      return { x: b.x - a.x, y: b.y - a.y };
    });
  let square = 0;
  for (const folder of model.levels[0].points) {
    // On the flat sheet, before the land was bent.
    const ground = folder.flat.plot.poly,
      way = folder.ground.way ?? bearing(ground),
      kerbs = sides(folder.ground.block?.middle ?? ground);
    for (const p of folder.children) {
      const plot = p.flat.plot.poly;
      let askew = 0;
      for (const side of sides(plot)) {
        const off = Math.atan2(side.y, side.x) - way;
        if (Math.abs(off - Math.round(off / quarter) * quarter) < 1e-6)
          continue;
        askew++;
        // What does not run the district's way runs along the ground of its
        // block: the kerb of a street that is askew.
        assert.ok(
          kerbs.some(
            (kerb) =>
              Math.abs(kerb.x * side.y - kerb.y * side.x) <
              1e-6 * Math.hypot(kerb.x, kerb.y) * Math.hypot(side.x, side.y),
          ),
          p.id,
        );
      }
      if (askew === 0 && plot.length === 4) square++;
    }
  }
  // Most plots are rectangles all the same.
  const all = model.files.size;
  assert.ok(square > all / 2, `${square} of ${all}`);
});

test("the roads of a neighbourhood run one way or square to it, and those of another run another way", () => {
  // Without a dependency there is no water, which would pull the land askew.
  const model = cityOf({
    files: plainFiles(480, (i) => `area${i % 16}/part${i % 64}/${i}.ts`),
  });
  const quarter = Math.PI / 2;
  const areas = Map.groupBy(model.folders, (p) => p.id.split("/")[0]);
  const ways = new Set<string>();
  assert.equal(areas.size, 16);
  for (const [name, folders] of areas) {
    // The ways of the roads between its folders.
    const plots = folders.map((p) => p.flat.plot.poly),
      roads = plots.flatMap((plot) =>
        plot.flatMap((a, i) => {
          const b = plot[(i + 1) % plot.length];
          return plots.some((other) => other !== plot && edging(a, b, other))
            ? [Math.atan2(b.y - a.y, b.x - a.x)]
            : [];
        }),
      );
    assert.ok(roads.length > 0, name);
    for (const way of roads) {
      const turn = (way - roads[0]) / quarter;
      near(turn, Math.round(turn), 1e-5, name);
    }
    ways.add(Math.abs(Math.sin(2 * roads[0])).toFixed(3));
  }
  assert.ok(ways.size > 4, `${ways.size} ways in 16 areas`);
});

test("small folders share a block", () => {
  const { folders, islands } = cityOf({
    files: plainFiles(400, (i) => `d${i}/a.ts`),
  });
  assert.equal(folders.length, 400);
  assert.ok(islands.length < 100, `${islands.length} blocks`);
});

test("past its largest an island stays as large, and the lots grow smaller", () => {
  const [less, more] = [7000, 9000].map((count) =>
    cityOf({
      files: plainFiles(count, (i) => `d${i % 100}/${i}.ts`),
    }),
  );
  assert.equal(more.halfWidth, less.halfWidth);
  assert.ok(more.lot < 0.95 * less.lot, `${less.lot}, then ${more.lot}`);
});

test("a file that comes takes its lot beside those of its block and not between them", () => {
  // Named before the others, but younger.
  const model = cityOf({
    files: ["e", "a", "b", "c", "d"].map((name, i) => ({
      path: `src/${name}.ts`,
      lines: 100,
      first: name === "a" ? 9 : i,
      keys: [name],
    })),
    new: ["a", "b", "c", "d"].map((name) => [name, "e"]),
  });
  const lots = ["a", "b", "c", "d", "e"].map(
    (name) => model.files.get(`src/${name}.ts`)!.flat.plot.poly,
  );
  assert.equal(model.blocks, 1);
  // One straight line has the new lot on one side and the four on the other.
  const [come, ...old] = lots;
  assert.ok(parted(come, old.flat()));
});

test("folders are laid out though a thousand lie one within another", () => {
  const { folders } = cityOf({
    files: plainFiles(1000, (i) => "d/".repeat(i + 1) + "a.ts"),
  });
  assert.equal(folders.length, 1000);
  for (const p of folders) assert.ok(area(p.plot.poly) > 0, p.id);
});

test("a file of a few lines beside one of thousands is not given a sliver, and both are built as their lines ask", () => {
  const model = cityOf({
    files: [
      { path: "lib/big.ts", lines: 4000, keys: ["big"] },
      { path: "lib/small.ts", lines: 12, keys: ["small"] },
    ],
    new: [["big", "small"]],
  });
  const big = model.files.get("lib/big.ts")!,
    small = model.files.get("lib/small.ts")!;
  // How long the plot is for its width, the way the district lies.
  const way = bearing(big.parent.plot.poly),
    u = Math.cos(way),
    v = Math.sin(way);
  const xs = small.plot.poly.map((p) => p.x * u + p.y * v),
    ys = small.plot.poly.map((p) => p.y * u - p.x * v),
    w = Math.max(...xs) - Math.min(...xs),
    h = Math.max(...ys) - Math.min(...ys),
    long = Math.max(w, h) / Math.min(w, h);
  assert.ok(long < 4.5, `${long} times as long as wide`);
  // It has more ground than its lines ask for, as a yard, and the other
  // less, but each building is the size its lines make it.
  const share = small.built / (small.built + big.built),
    ground = area(small.plot.poly),
    given = ground / (ground + area(big.plot.poly));
  assert.ok(share < 0.01, String(share));
  assert.ok(given > 10 * share, `${given} for ${share}`);
  const builtOn = (p: Place) => area(p.tile.poly) / cover(p);
  near(
    builtOn(small) / builtOn(big) / (small.built / big.built),
    1,
    1e-6,
    "the two buildings",
  );
  for (const p of [small, big])
    assert.ok(slenderness(p.tile.poly) < LONGEST, p.id + " is a wall");
});

test("a city reached from another commit is the city opened directly, though only a weight or a line is different", () => {
  const at = (weight: number, lines: number) => ({
    files: ["d0", "d1", "d2", "d3", "d4"].flatMap((folder) =>
      [0, 1].map((i) => ({ path: `${folder}/${i}.ts`, lines, keys: [] })),
    ),
    pairs: [
      ["d0/0.ts", "d1/1.ts", 1, 0, 0],
      ["d0/1.ts", "d2/1.ts", 1, 0, 0],
      ["d1/0.ts", "d2/1.ts", 1, 0, 0],
      ["d1/1.ts", "d0/1.ts", 1, 0, 0],
      ["d2/0.ts", "d0/1.ts", 1, 0, 0],
      ["d2/1.ts", "d3/1.ts", 1, 0, 0],
      ["d3/0.ts", "d0/1.ts", weight, 0, 0],
      ["d3/1.ts", "d1/1.ts", 1, 0, 0],
      ["d4/0.ts", "d2/1.ts", 1, 0, 0],
    ],
  });
  const told = (model: Model) => ({
    zooms: [...model.files.values()].map((p) => p.readZoom),
    gates: model.folders.map((p) => p.gate),
    routes: model.levels[1].links.map((e) => e.route!.map((s) => [s.a, s.b])),
  });
  // Each commit is laid out from what the one before it left in the plan.
  const plan = {};
  cityOf(at(1, 850), plan);
  for (const [weight, lines, what] of [
    [40, 850, "a weight"],
    [40, 880, "a line"],
  ] as const)
    assert.deepEqual(
      told(cityOf(at(weight, lines), plan)),
      told(cityOf(at(weight, lines))),
      what,
    );
});

test("a file that grows or a dependency more leaves most districts as they were", () => {
  const paths = Array.from(
      { length: 480 },
      (_, i) => `area${i % 8}/d${i % 48}/${i}.ts`,
    ),
    at = (lines: number, weight: number) => ({
      files: paths.map((path, i) => ({
        path,
        lines: i ? 40 + ((i * 37) % 180) : lines,
        keys: [],
      })),
      // The areas have so little to do with each other that water parts them.
      pairs: [
        ...paths.map((path, i) => [path, paths[(i + 8) % 480], 1, 0, 0]),
        [paths[0], paths[5], weight, 0, 0],
      ],
    });
  // How many of the 48 are kept: where the file grows a little, where its
  // whole area needs more ground, and where only the water could change.
  for (const [lines, weight, least] of [
    [400, 1, 40],
    [1500, 1, 12],
    [100, 2, 48],
  ]) {
    const plan = {};
    assert.ok(cityOf(at(100, 1), plan).regions.some((r) => r.water));
    const { kept } = cityOf(at(lines, weight), plan);
    assert.ok(kept >= least, `${lines} lines, ${weight} uses: ${kept} kept`);
  }
});

test("a city and its streets are the same to the last digit in whatever order its files and their uses are listed", () => {
  const files = Array.from({ length: 600 }, (_, i) => ({
      path: `d${i % 12}/${i}.ts`,
      lines: 10 + ((i * 97) % 700),
      keys: ["n" + i],
    })),
    calls = files.map((_, i) => ["n" + i, "n" + ((i * 7 + 5) % 600)]),
    told = (listed: typeof files, uses: typeof calls) => {
      const model = cityOf({ files: listed, new: uses });
      return {
        lots: files.map(({ path }) => model.files.get(path)!.flat.plot.poly),
        streets: model.streets.map(({ a, b, load }) => [a, b, load]),
      };
    };
  assert.deepEqual(
    told(files.toReversed(), calls.toReversed()),
    told(files, calls),
  );
});
