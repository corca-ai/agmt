import assert from "node:assert/strict";
import { indexProject } from "../ui/model.ts";
import { projectGraph } from "../ui/projectGraph.ts";
import { lights, type Trip } from "../ui/traffic.ts";
import { numbered, type Analysis } from "./packs.ts";
import type {
  CodeNode,
  Item,
  Model,
  Plan,
  Point,
  Project,
  SourceFile,
  Steps,
  View,
} from "../ui/types.ts";

// What several test files make their cities and their canvas of. A made-up
// project says only what its test is about: the page does without the rest.
interface Sketch {
  // The shape of the island follows the name.
  project?: string;
  files: (Partial<Omit<SourceFile, "outline">> & {
    path: string;
    outline?: Partial<Item>[];
  })[];
  // Without any, each key of a file is a function of that name.
  nodes?: Record<string, Partial<CodeNode>>;
  // Each a pair of keys, with the sites of the calls where they matter.
  new?: unknown[][];
  inheritance?: unknown[][];
  references?: unknown[][];
  pairs?: unknown[][];
}

export function projectOf(sketch: Sketch): Project {
  const nodes = Object.fromEntries(
    sketch.files.flatMap(({ keys = [] }) =>
      keys.map((name) => [name, { name }]),
    ),
  );
  return byNumber({ project: "demo", nodes, ...sketch }) as unknown as Project;
}

// A city whose uses are given by name, with these numbered as they come.
export function byNumber<T extends object>(city: T) {
  const uses = city as Pick<Analysis, "new" | "inheritance" | "references">,
    all = [uses.new, uses.inheritance, uses.references].flatMap(
      (list) => list ?? [],
    );
  return numbered(city, [...new Set(all.flatMap(([a, b]) => [a, b]))]);
}

export const cityOf = (sketch: Sketch, plan?: Plan): Model =>
  projectGraph(projectOf(sketch), plan);

// As many files as are wanted, of a hundred lines and with nothing in them
// that is declared.
export const plainFiles = (
  count: number,
  path: (i: number) => string,
  lines = 100,
) =>
  Array.from({ length: count }, (_, i) => ({
    path: path(i),
    lines,
    keys: [] as string[],
  }));

// A city made of an analysis with the source of its files, as the page makes
// one.
export const analysed = (analysis: {
  files: object[];
  nodes: object;
  new?: unknown[][];
  references?: unknown[][];
}) => projectGraph(indexProject(byNumber({ project: "demo", ...analysis })));

// A small city whose files each have a source and one function, which calls
// that of the file after it.
export function chainCity(
  paths = [
    "app/main.ts",
    "lib/store.ts",
    "lib/local.ts",
    "lib/data/io.rs",
    "test.tsx",
  ],
) {
  return analysed({
    nodes: Object.fromEntries(
      paths.map((path, i) => [
        i,
        { name: "f" + i, line: 1, file: path, body: "f()" },
      ]),
    ),
    files: paths.map((path, i) => ({
      path,
      source: "  f()\n".repeat(10 + i * 5),
    })),
    new: paths.slice(1).map((_, i) => [String(i), String(i + 1)]),
  });
}

// Two districts of five files. Two files depend on each other, and three
// dependencies run between the districts.
export function fiveFileCity(plan?: Plan) {
  const files = [
    "app/a.ts",
    "app/b.ts",
    "lib/c.rs",
    "lib/d.rs",
    "app/e.tsx",
  ].map((path, i) => ({ path, lines: 10 + 7 * i, keys: [path[4]] }));
  const calls = [
    ["a", "b"],
    ["b", "a"],
    ["c", "a"],
    ["b", "c"],
    ["a", "d"],
  ];
  return cityOf({ files, new: calls }, plan);
}

// Six folders of nine files. The first files of a folder are depended on by
// many, so some buildings are tall, and the last by none, so some lots are
// empty.
export function sixFolderCity() {
  const folders = ["core", "api", "ui", "docs/guide", "docs/ref", "tools"],
    key = (folder: number, file: number) => `n${folder % 6}_${file % 9}`;
  const files: { path: string; lines: number; keys: string[] }[] = [],
    calls: string[][] = [];
  for (const [f, folder] of folders.entries())
    for (let i = 0; i < 9; i++) {
      const own = key(f, i);
      files.push({
        path: `${folder}/f${i}.ts`,
        // Files of many sizes, in no order.
        lines: 60 + (((f * 9 + i) * 53) % 400),
        keys: [own],
      });
      if (i > 6) continue;
      for (let k = 0; k < 9; k++)
        if (k !== i && (k + i) % (i + 2) === 0) calls.push([key(f, k), own]);
      calls.push([key(f + 1, i * 2), own], [key(f + 3, i + 2), own]);
      // And some files of two folders depend on each other.
      if (i < 4) calls.push([own, key(f + 1, i * 2)]);
    }
  return cityOf({ files, new: calls });
}

// Fails unless two parts of a city are the very same, or two lists have the
// same parts. `assert.equal` would write both out to tell the difference. The
// parts of a city hold each other, so that has taken all the memory of the
// computer where a test failed.
export function same(actual: unknown, wanted: unknown, what = "") {
  const lists = Array.isArray(actual) && Array.isArray(wanted);
  const [ours, theirs] = lists ? [actual, wanted] : [[actual], [wanted]];
  const named = (parts: any[]) => parts.map((part) => part?.id ?? typeof part);
  assert.ok(
    ours.length === theirs.length &&
      ours.every((part, i) => part === theirs[i]),
    `${what} ${named(ours)} should be the very same as ${named(theirs)}`,
  );
}

// A canvas that takes every call and draws nothing. A letter is six pixels
// wide. A test that looks at what is drawn passes its own `parts`, whose
// functions find the state of the canvas on `this`.
export function canvas(
  parts: Partial<CanvasRenderingContext2D> &
    ThisType<CanvasRenderingContext2D> = {},
): CanvasRenderingContext2D {
  const known: Record<PropertyKey, unknown> = {
    measureText: (text: string) => ({ width: 6 * text.length }),
    ...parts,
  };
  return new Proxy(known, {
    get: (own, name) => own[name] ?? (() => {}),
  }) as unknown as CanvasRenderingContext2D;
}

// The view that has a folder, file or symbol in the middle of a window. The
// `x` of these counts in steps of 1.4 units of the map, their `y` in one.
export const viewOn = (p: Point, z: number, w: number, h: number): View => ({
  x: w / 2 - p.x * 1.4 * z,
  y: h / 2 - p.y * z,
  z,
});

// Goes through all the parts of some work that waits for nothing.
export function complete<T>(steps: Steps<T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

// How far a light travels along its trip in a millisecond, as `lights` has it.
const PACE = 0.048;

// Where the lights of some trips are once each has come `travelled` far. The
// first `ground` of them lie on the ground. The others are the same lights
// again, shown over the buildings.
export function lightsAfter(travelled: number, trips: Trip[]) {
  const heads: [x: number, y: number][] = [];
  const ground = lights(
    {
      head: (x, y) => heads.push([x, y]),
      get count() {
        return heads.length;
      },
    },
    trips,
    travelled / PACE,
  );
  return { heads, ground };
}
