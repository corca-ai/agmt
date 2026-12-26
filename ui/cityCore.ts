// The page's side of the Rust in `city/`, compiled to WebAssembly: `core` puts
// rows of numbers into the memory of the module, calls it and copies the rows
// it found out again. What the numbers mean is told at the top of
// `city/src/streets.rs` and `city/src/buildings.rs`.

import type { FoundStreets, Mesh, Parts, Whole } from "./types.ts";
import type { Sharer } from "./cityFarm.ts";

// Where a row of whole numbers and a row of fractions lie in the memory of
// the module, and how many there are of each.
type Rows = [
  whole: number,
  wholeCount: number,
  parts: number,
  partsCount: number,
];
// What the module offers (`city/src/lib.rs`).
interface Made {
  memory: WebAssembly.Memory;
  room(count: number): number;
  leave(at: number, count: number): void;
  whole_at(row: number): number;
  whole_count(row: number): number;
  parts_at(row: number): number;
  parts_count(row: number): number;
  small_at(row: number): number;
  small_count(row: number): number;
  streets(
    ...rest: [...Rows, plan: number, hands: number, heavy: number]
  ): number;
  buildings(...rows: Rows): number;
  search(...rows: Rows): number;
  forget(plan: number): void;
}
const UNREACHED = "No street leads to some place of the city";
export type Core = ReturnType<typeof core>;

// Starts the module from its bytes. The page has one of its own, for what it
// must know at once, and a worker has another, for what would hold up the
// frames. `others` shares the searches of finding streets out among more
// workers (`cityFarm.ts`); without it they are all done here.
export function core(bytes: BufferSource, others: Sharer | null = null) {
  const { exports: made } = new WebAssembly.Instance(
    new WebAssembly.Module(bytes),
    {
      env: {
        // The few functions whose last bit differs from one library to
        // the next are the page's own, so what is found there is what the
        // page would have found.
        hypot: Math.hypot,
        log2: Math.log2,
        sin: Math.sin,
        // Called in the middle of finding streets, to hand searches to
        // other workers and to wait for their answer. Both return zero
        // where it went well.
        share: (...[w, wholeCount, p, partsCount]: Rows) =>
          others?.share(
            new Int32Array(made.memory.buffer, w, wholeCount).slice(),
            new Float64Array(made.memory.buffer, p, partsCount).slice(),
          )
            ? 0
            : 1,
        gather(answer: number) {
          const found = others?.gather();
          if (!found) return 1;
          const at = made.room((found.length + 1) >> 1);
          new Int32Array(made.memory.buffer, at, found.length).set(found);
          new Uint32Array(made.memory.buffer, answer, 2).set([
            at,
            found.length,
          ]);
          return 0;
        },
      },
    },
  ) as unknown as { exports: Made };
  // The rows of the last answer. They are copied, since the memory they lie
  // in is used again by the next call and moves when it grows.
  const whole = (row: number) =>
    new Int32Array(
      made.memory.buffer,
      made.whole_at(row),
      made.whole_count(row),
    ).slice();
  const parts = (row: number) =>
    new Float64Array(
      made.memory.buffer,
      made.parts_at(row),
      made.parts_count(row),
    ).slice();
  const small = (row: number) =>
    new Float32Array(
      made.memory.buffer,
      made.small_at(row),
      made.small_count(row),
    ).slice();
  // Makes a call with a row of whole numbers and a row of fractions, and
  // returns what it returns: zero where it was done.
  function given(told: Whole, numbers: Parts, call: (...rows: Rows) => number) {
    const room = (told.length + 1) >> 1,
      w = made.room(room),
      p = made.room(numbers.length);
    new Int32Array(made.memory.buffer, w, told.length).set(told);
    new Float64Array(made.memory.buffer, p, numbers.length).set(numbers);
    const wrong = call(w, told.length, p, numbers.length);
    made.leave(w, room);
    made.leave(p, numbers.length);
    return wrong;
  }
  return {
    // The streets of a city (`streets.ts`). `plan` names what is kept from
    // one city to the next; zero keeps nothing.
    streets(told: Whole, numbers: Parts, plan = 0): FoundStreets {
      const wrong = given(told, numbers, (...rooms: Rows) =>
        made.streets(...rooms, plan, others?.hands() ?? 0, others?.heavy ?? 0),
      );
      if (wrong)
        throw Error(
          wrong === 1 ? UNREACHED : "The numbers do not describe a city",
        );
      return {
        rows: whole(0),
        bridges: whole(1),
        fileGates: whole(2),
        districtGates: whole(3),
        ends: whole(4),
        ways: whole(5),
        bridgeLines: whole(6),
        lamps: whole(7),
        places: parts(0),
        measures: parts(1),
        flow: new Uint8Array(small(0).buffer),
      };
    },
    // Every building as the triangles the GPU takes (`cityMesh.ts`).
    buildings(told: Whole, numbers: Parts): Mesh {
      if (given(told, numbers, made.buildings))
        throw Error("The numbers do not describe buildings");
      const indices = new Uint32Array(whole(1).buffer),
        count = whole(2)[0];
      return {
        vertices: new Uint8Array(whole(0).buffer),
        indices,
        count,
        mirrored: indices.length - count,
        info: small(0),
      };
    },
    // Does searches that another worker shared out while it found streets,
    // and returns the ways as it reads them.
    search(told: Whole, numbers: Parts) {
      const wrong = given(told, numbers, made.search);
      if (wrong)
        throw Error(
          wrong === 1 ? UNREACHED : "The numbers do not describe searches",
        );
      return whole(0);
    },
    forget: (plan: number) => made.forget(plan),
  };
}
