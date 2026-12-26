import test from "node:test";
import assert from "node:assert/strict";
import { landmarks, settled } from "../ui/landmarks.ts";
import type { Link, Place } from "../ui/types.ts";
import { rectangle } from "./geometry.ts";

const depended = (count: number) =>
  Array.from({ length: count }, () => ({ a: {} }) as Link);

// A city of files on a row of lots, each ten apart. Every fifth lot is
// large. Nothing has changed lately and all are of the oldest era unless
// told otherwise.
interface Told extends Partial<Omit<Place, "change">> {
  dependents?: number;
  change?: object;
}
const city = (count: number, tell: (i: number, large: boolean) => Told) =>
  Array.from({ length: count }, (_, i) => {
    const large = i % 5 === 0,
      side = large ? 30 : 10,
      { dependents = 0, ...rest } = tell(i, large);
    return {
      id: "src/file-" + String(i).padStart(4, "0") + ".ts",
      era: 3,
      born: 200,
      commits: 2,
      incoming: depended(dependents),
      tile: { x: 0, y: 0, w: side, h: side, poly: rectangle(0, 0, side) },
      center: { x: 10 * i, y: 0 },
      ...rest,
    } as Place;
  });

test("a landmark is an old, steady file that much depends on", () => {
  const files = city(1000, (i, large) => ({
    dependents: large ? 3 + (i % 40) : 50,
  }));
  const chosen = landmarks(files);
  // One for every five hundred files.
  assert.equal(chosen.length, 2);
  // Small lots have the most depending on them here, and none is chosen:
  // a monument wants room.
  for (const p of chosen) assert.equal(p.tile.w, 30, p.id);
  // Of the large ones, those with the most depending on them.
  assert.deepEqual(
    chosen.map((p) => settled(p).dependents),
    [38, 38],
  );
});

test("a file that keeps changing or is of no known age is no landmark, however much depends on it", () => {
  const refused: [why: string, told: Told][] = [
    [
      "it changed in the last two weeks",
      { change: { commits: 1, added: 1, deleted: 0 } },
    ],
    ["it is being built on", { crane: true }],
    ["it has a warning light", { beacon: true }],
    ["it changed more lately than half the files", { era: 1 }],
    ["its age is not known", { born: undefined, era: undefined }],
  ];
  for (const [why, told] of refused) {
    const files = city(1000, (i, large) =>
      i === 0
        ? { ...told, dependents: 500 }
        : { dependents: large ? 3 + (i % 40) : 0 },
    );
    const chosen = landmarks(files);
    assert.equal(chosen.length, 2, why);
    assert.ok(!chosen.includes(files[0]), why);
  }
});

test("of two files as much depended on, the one that changes more slowly is the landmark", () => {
  const files = city(600, (i, large) => ({
    dependents: large ? 10 : 0,
    // One has stood four times as long between its changes.
    ...(i === 300 && { born: 400, commits: 1 }),
  }));
  const [first] = landmarks(files);
  assert.equal(first, files[300]);
  assert.equal(settled(first).stood, 400);
  // It has to be of the older half and three have to depend on it, however
  // long it has stood.
  Object.assign(files[300], { born: 9000, era: 2, incoming: depended(3) });
  assert.equal(landmarks(files)[0], files[300]);
  files[300].incoming = depended(2);
  assert.notEqual(landmarks(files)[0], files[300]);
});

test("landmarks stand apart, a small place has one and a hamlet none", () => {
  const files = city(7000, (i, large) => ({
    dependents: large ? 3 + Math.floor(i / 50) : 0,
  }));
  // The most depended on are the last lots of the row, side by side.
  const close = landmarks(files);
  assert.equal(close.length, 12);
  for (const p of close) assert.ok(p.center.x >= 69000, p.id);
  const apart = landmarks(files, 2000);
  assert.equal(apart.length, 12);
  for (const [i, a] of apart.entries())
    for (const b of apart.slice(i + 1))
      assert.ok(
        Math.abs(a.center.x - b.center.x) >= 2000,
        `${a.id} and ${b.id}`,
      );
  const few = (count: number) =>
    landmarks(city(count, () => ({ dependents: 5 }))).length;
  assert.equal(few(39), 0);
  assert.equal(few(40), 1);
  assert.equal(few(999), 1);
  assert.equal(few(1000), 2);
});

test("where the lines of a file are dated, a landmark is one whose lines have stood", () => {
  const files = city(600, (i, large) => {
    const dependents = large ? 10 : 0;
    // First committed long ago and seldom changed since, by the count of
    // its commits: but most of it was rewritten a week ago.
    if (i === 300) return { dependents, born: 900, commits: 1, lineAge: 7 };
    // Changed often, a line at a time: most of it is as it was a year ago.
    if (i === 305) return { dependents, born: 400, commits: 80, lineAge: 365 };
    return { dependents, lineAge: 100 };
  });
  const [first] = landmarks(files);
  assert.equal(first, files[305]);
  assert.deepEqual(settled(first), {
    dependents: 10,
    born: 400,
    commits: 80,
    lines: 365,
    stood: 365,
  });
  assert.ok(!landmarks(files).includes(files[300]));
});
