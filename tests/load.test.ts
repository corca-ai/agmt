import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync, gzipSync } from "node:zlib";
import { cityBetween, cityWithPast, loadProject } from "../ui/load.ts";
import { indexProject } from "../ui/model.ts";
import { openTimeline } from "../ui/timeline.ts";
import type { CodeNode } from "../ui/types.ts";
import { named, packProject, type Analysis } from "./packs.ts";

const analysis = (): Analysis => ({
  files: [
    { path: "a.ts", source: "a()" },
    { path: "b.ts", source: "b()" },
  ],
  nodes: {
    a: { file: "a.ts", name: "a", line: 1, body: "a()" },
    b: { file: "b.ts", name: "b", line: 1, body: "b()" },
  },
  new: [
    ["a", "b", [[1, 0, 1, 0, 1]]],
    ["b", "a", [[1, 2, 3, 0, 1]]],
    ["a", "a", [[1, 0, 1, 0, 1]]],
  ],
});

// Stands in for whoever serves the page. `answers` has what is answered in
// JSON by how the path begins, and `packs` the pieces of the cities. Returns
// the paths that were asked for, in order.
type Packs = Map<string, Uint8Array>;
function serve(
  t: TestContext,
  packs: Packs,
  answers: Record<string, unknown>,
  headers = {},
) {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    requests.push(path);
    const answer = Object.keys(answers).find((name) => path.startsWith(name));
    if (answer) return Response.json(answers[answer]);
    const pack = packs.get(path);
    return pack
      ? new Response(new Uint8Array(pack), { headers })
      : new Response("no such piece", { status: 404 });
  });
  return requests;
}

const packed = (pieces: Record<string, unknown>): Packs =>
  new Map(
    Object.entries(pieces).map(([path, piece]) => [
      path,
      gzipSync(JSON.stringify(piece)),
    ]),
  );

test("the city that is asked for comes with its links, and its source when it is asked for, each piece once", async (t) => {
  const packs: Packs = new Map();
  const {
    main,
    packs: [chunk, found],
  } = packProject(analysis(), (name, bytes) => packs.set(name, bytes));
  const requests = serve(t, packs, {
    "manifest.json": {
      cities: [
        { name: "first", main: "first.bin" },
        { name: "sample", main },
      ],
    },
  });
  const project = (await loadProject("sample"))!;
  assert.deepEqual(project.cities, ["first", "sample"]);
  // What was found in the files comes with the city; what is in them waits.
  assert.deepEqual(requests, ["manifest.json", main, found]);
  assert.equal(project.files[0].source, undefined);
  assert.equal(project.nodes.b.body, "b()");
  // The links are written in numbers, and are told by name again: both ways
  // between two files, and from a function to itself.
  assert.deepEqual(named(project).new, analysis().new);
  await Promise.all(project.files.map(project.load!));
  assert.deepEqual(
    project.files.map((f) => f.source),
    ["a()", "b()"],
  );
  assert.deepEqual(requests.slice(3), [chunk]);
  // Without the name of one that is there it is the first in the list.
  for (const name of [undefined, "nowhere"])
    await assert.rejects(loadProject(name), /first\.bin/);
});

test("a city too large for a browser has its files and their source, and is not shown without its past", async (t) => {
  // The record breaks off after the links began, as one would that no browser
  // can hold, so this passes only if nothing after its files is read.
  const files = [{ path: "a.ts", lines: 1, chunk: 0, slot: 0 }],
    record = gzipSync(
      JSON.stringify({ chunks: ["chunk"], facts: [["found", 1]], files }).slice(
        0,
        -1,
      ) + ',"references":[["a',
    ),
    pieces: Record<string, unknown> = {
      chunk: ["a()"],
      line: { format: 2, frames: [{}], segments: [{ base: 0, piece: "past" }] },
      past: {
        paths: ["a.ts"],
        files: [{ lines: 1 }],
        pairs: [],
        steps: [],
        marks: [[], [], []],
      },
    },
    past = { timeline: "line", packs: Array(24).fill("") },
    packs = packed(pieces).set("main", record),
    cities = [
      { name: "bare", main: "main" },
      { name: "past", main: "main", ...past },
    ];
  serve(
    t,
    packs,
    { "manifest.json": { cities } },
    { "content-length": "100000000" },
  );
  await assert.rejects(loadProject("bare"), /too large.*--history/);
  // With a past it is drawn from its numbers, whether they were asked for or
  // the address leads into a file, and its code can still be read.
  for (const enough of [true, false]) {
    const city = (await loadProject("past", () => enough))!;
    assert.equal(city.sketch, true);
    await city.load!(city.files[0]);
    assert.equal(city.files[0].source, "a()");
  }
});

test("a city in a form of before is told to be old, and not shown in part", async (t) => {
  // The uses were lists of keys once, and the functions of a file an object.
  const pieces = {
    keys: { files: [], facts: [], new: [[0, 1, [[1, 0, 1, 0, 1]]]] },
    object: { files: [{ path: "a.ts" }], facts: [["found", 1]], new: [] },
    found: [{ outline: [], nodes: {} }],
  };
  serve(t, packed(pieces), {
    "manifest.json": {
      cities: ["keys", "object"].map((name) => ({ name, main: name })),
    },
  });
  for (const name of ["keys", "object"])
    await assert.rejects(loadProject(name), /older agmt/);
});

test("a city is made of the source files alone", () => {
  const files = [
    "docs/README.md",
    "a.ts",
    "b.ts",
    "src/view.tsx",
    "src/view.tsx.map",
    "src/global.d.ts",
    "src/app.css",
  ].map((path) => ({ path }));
  const project = indexProject({ ...analysis(), files });
  const expected = ["a.ts", "b.ts", "src/view.tsx", "src/global.d.ts"];
  assert.deepEqual(
    project.files.map((f) => f.path),
    expected,
  );
  assert.deepEqual([...project.byPath.keys()], expected);
});

test("a review asks for the two commits where the branches parted and makes one city of them", async (t) => {
  // The branch `work` took b.ts away and brought c.ts. It parted from `main`
  // at `parted`, and `main` has gone on since.
  const [mainTip, parted, workTip] = ["a", "b", "c"].map((letter) =>
    letter.repeat(40),
  );
  const was = analysis(),
    now = analysis();
  now.files[1] = { path: "c.ts", source: "c()" };
  now.nodes.b = { file: "c.ts", name: "c", line: 1, body: "c()" } as CodeNode;
  const packs: Packs = new Map(),
    keep = (name: string, bytes: Uint8Array) => packs.set(name, bytes);
  const mains: Record<string, string> = {
    [parted]: packProject(was, keep).main,
    [workTip]: packProject(now, keep).main,
  };
  const requests = serve(t, packs, {
    "refs?": {
      main: "main",
      branches: [
        { name: "work", rev: workTip },
        { name: "main", rev: mainTip },
      ],
    },
    "between?": {
      to: workTip,
      base: parted,
      ahead: 2,
      behind: 1,
      files: [
        ["D", "b.ts", 0, 1, null],
        ["A", "c.ts", 1, 0, null],
      ],
    },
  });
  const asked: string[] = [],
    entry = { name: "demo", main: "" };
  const city = await cityBetween(
    entry,
    { cities: ["demo"] },
    null,
    "work",
    undefined,
    async (_, revision) => {
      asked.push(revision);
      return { main: mains[revision] };
    },
  );
  // Measured from the branch the others are measured against, and held
  // against the commit where the two parted, not against its tip.
  assert.deepEqual(requests.slice(0, 2), [
    "refs?city=demo",
    `between?city=demo&from=${mainTip}&to=${workTip}`,
  ]);
  assert.deepEqual(asked, [parted, workTip]);
  assert.deepEqual(
    city.files.map((file) => [file.path, file.diff?.status]),
    [
      ["a.ts", undefined],
      ["c.ts", "added"],
      ["b.ts", "removed"],
    ],
  );
  assert.equal(city.project, "demo");
  const { from, to, ahead, behind } = city.review;
  assert.deepEqual([from, to, ahead, behind], ["main", "work", 2, 1]);
  // The file that went is read from the city it was in.
  const gone = city.byPath.get("b.ts")!;
  await city.load!(gone);
  assert.equal(gone.source, "b()");
  await assert.rejects(
    cityBetween(entry, {}, "main", "nowhere", undefined, () => null),
    /No such branch: nowhere/,
  );
});

test("a branch with no main branch to compare it with is told so", async (t) => {
  serve(t, new Map(), { "refs?": { main: null, branches: [] } });
  await assert.rejects(
    cityBetween({ name: "demo", main: "" }, {}, null, "work"),
    /There is no main branch/,
  );
});

test("a commit that could not be made is asked for again, and one that was made is not", async () => {
  let asked = 0;
  const line = openTimeline(
    { project: "demo" },
    {
      frames: [
        { revision: "a", time: 1 },
        { revision: "b", time: 2 },
      ],
      segments: [],
    },
    async () => null,
    async () => (asked++ ? indexProject({ files: [], nodes: {} }) : null),
  );
  assert.equal(await line.whole(0), null);
  assert.equal((await line.whole(0))!.at, 0);
  await line.whole(0);
  assert.equal(asked, 2);
});

test("what is said of a file counts back from the commit that is shown, and at the end from when the past was made", async () => {
  const day = 86400,
    file = {
      lines: 9,
      first: 5 * day,
      last: 20 * day,
      mid: 8 * day,
      commits: 3,
      recent: [[20 * day, 4, 1]],
    },
    marks = [[], [], []],
    nothing = { files: [], pairs: [], marks };
  const line = openTimeline(
    { project: "demo" },
    {
      frames: [20, 34, 34].map((at) => ({ revision: "r", time: at * day })),
      segments: [{ base: 0, piece: "piece" }],
      now: 35 * day,
    },
    async () => ({
      paths: ["a.ts", "b.ts"],
      files: [file, { ...file, local: [7, 2] }],
      pairs: [],
      marks,
      steps: [nothing, nothing],
    }),
    null,
  );
  // The days since the last change, the first and the middle line, and what
  // changed of late: after exactly two weeks a change still counts.
  const recent = { added: 4, deleted: 1, commits: 1, local: false };
  for (const [k, ...wanted] of [
    [0, 0, 15, 12, recent],
    [1, 14, 29, 26, recent],
    [2, 15, 30, 27, undefined],
  ] as const) {
    const [{ age, born, lineAge, change }] = (await line.at(k)).files;
    assert.deepEqual([age, born, lineAge, change], wanted, `commit ${k}`);
  }
  // A file with changes that are not committed is as new as can be.
  const [, { age, born, change }] = (await line.at(2)).files;
  assert.deepEqual([age, born], [0, 30]);
  assert.deepEqual(change, { added: 7, deleted: 2, commits: 0, local: true });
});

test("a commit that touches no land leaves the shape of the city, and one that does gives it another", async () => {
  const file = (lines: number, last = 0) => ({ lines, first: 0, last }),
    marks = [[], [], []];
  const steps = [
    { files: [[0, file(100, 1)]], pairs: [] },
    { files: [[0, file(900)]], pairs: [] },
    { files: [[1, file(100)]], pairs: [] },
    { files: [], pairs: [0, 1, 1, 0, 0] },
    { files: [[1, null]], pairs: [] },
  ].map((step) => ({ ...step, marks }));
  const line = openTimeline(
    { project: "demo" },
    {
      frames: [0, ...steps].map(() => ({ revision: "r", time: 9 })),
      segments: [{ base: 0, piece: "piece" }],
    },
    async () => ({
      paths: ["a.ts", "b.ts"],
      files: [file(100)],
      pairs: [],
      marks,
      steps,
    }),
    null,
  );
  // An edit, much more code, a new file, a dependency and a file that goes:
  // whether each touches the land, on the way there and on the way back.
  const touches = [false, true, true, true, true];
  let at = 0,
    { shape } = await line.at(at);
  for (const k of [1, 2, 3, 4, 5, 4, 3, 2, 1, 0]) {
    const next = (await line.at(k)).shape;
    assert.equal(next !== shape, touches[Math.min(at, k)], `${at} to ${k}`);
    [at, shape] = [k, next];
  }
});

test("a city whose past was written by another version opens without it, and source that failed to come is asked for again", async () => {
  const packs: Packs = new Map(),
    { main } = packProject(analysis(), (path, bytes) => packs.set(path, bytes));
  let failing = false;
  const city = (await cityWithPast(
    { name: "demo", main, timeline: "past" },
    {},
    async (path) => {
      if (path === "past") return { format: 1 };
      if (failing) throw new Error("away");
      return JSON.parse(String(gunzipSync(packs.get(path)!)));
    },
    null,
  ))!;
  assert.equal(city.timeline, undefined);
  const [file] = city.files;
  failing = true;
  await assert.rejects(async () => city.load!(file), /away/);
  failing = false;
  await city.load!(file);
  assert.equal(file.source, "a()");
});
