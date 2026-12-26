import test from "node:test";
import assert from "node:assert/strict";
import { unsettled, unstable } from "../ui/beacons.ts";
import type { Change, Link, Place } from "../ui/types.ts";

function file(
  id: string,
  dependents: number,
  commits: number,
  change: Partial<Change> = {},
) {
  const p = {
    id,
    change: { added: 10, deleted: 0, commits, ...change },
  } as Place;
  p.incoming = Array.from(
    { length: dependents },
    () => ({ a: {}, b: p }) as Link,
  );
  return p;
}
// Files that nothing depends on. There may be a beacon for one file in ten.
const filler = (count: number) =>
  Array.from(
    { length: count },
    (_, i) => ({ id: "x/" + i, incoming: [] as Link[] }) as Place,
  );
const names = (files: Place[]) => unstable(files).map((p) => p.id);

test("a beacon needs both dependents and repeated change, ranked by their product", () => {
  const files = [
    file("hub-once", 40, 1),
    file("leaf-often", 2, 9),
    file("b", 5, 3),
    file("a", 10, 2),
    file("c", 3, 2),
  ];
  assert.deepEqual(names([...files, ...filler(95)]), ["a", "b", "c"]);
  assert.deepEqual(unsettled(files[3]), { dependents: 10, changes: 2 });
});

test("a local change counts as one more, and a file does not depend on itself", () => {
  const local = file("local", 3, 1, { local: true }),
    self = file("self", 2, 4);
  self.incoming.push({ a: self, b: self } as Link);
  assert.deepEqual(names([local, self, ...filler(98)]), ["local"]);
});

test("no more beacons than a tenth of the files, and never more than ten", () => {
  const many = Array.from({ length: 30 }, (_, i) => file("f" + i, 3 + i, 2));
  assert.equal(unstable([...many, ...filler(470)]).length, 10);
  assert.deepEqual(names(many), ["f29", "f28", "f27"]);
});

test("ties among beacons fall to the larger change, then to the name", () => {
  const ties = [
    file("b", 4, 2),
    file("a", 4, 2),
    file("big", 4, 2, { added: 9, deleted: 9 }),
  ];
  assert.deepEqual(names([...ties, ...filler(97)]), ["big", "a", "b"]);
});
