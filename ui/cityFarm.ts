// Most of what finding the streets of a large city takes is searches: from
// each district to the districts it is tied to, over the roads between
// them, and inside a district that has changed from each file to the
// files it depends on. No search needs the answer of another, so the worker
// that finds the streets shares a batch of them out among workers that do
// nothing else, the searchers, does a share itself, and waits for theirs
// (`Farm` in `city/src/router.rs`).
//
// It waits in the middle of a call into Rust, where no message can reach it.
// So the searchers write what they find into memory they share with it, and it
// sleeps until they have. A browser gives such memory only to a page that is
// isolated from other sites, which takes the headers `src/serve.rs` sends. On a
// page opened from a disk there are no searchers, and the one worker does all
// searches itself.

import type { Core } from "./cityCore.ts";
import type { Parts, Whole } from "./types.ts";

// A searcher as `sharer` is given it: the port it is reached by, and a shared
// number that is one once it has started.
interface Given {
  port: MessagePort;
  ready: Int32Array;
}
interface Hand extends Given {
  // The shared memory it leaves its ways in. It has none before it is first
  // asked.
  room: Int32Array | null;
}
// A batch that was handed out: how many searches it has, and who does them.
// `state` is two shared numbers: how far the searcher is (`WAITING` and so on),
// and how many whole numbers its ways are.
interface Batch {
  count: number;
  jobs: { hand: Hand; state: Int32Array }[];
}
export type Sharer = ReturnType<typeof sharer>;

// Fewer searches than this, counted as searches times streets, are done
// where they are: telling others the streets costs about what these do.
const HEAVY = 400_000;
// How long the worker waits for a searcher, in milliseconds. After that it
// gives up all of them and does every search itself from then on.
const PATIENCE = 5000;
// How many whole numbers a searcher has room for at first. One that needs more
// is given more.
const ROOM = 1 << 18;

const shared = (count: number) =>
  new Int32Array(new SharedArrayBuffer(4 * count));
// How far a searcher is: still at work, done, done with ways that did not fit
// into its room, or unable to search.
const WAITING = 0,
  DONE = 1,
  CRAMPED = 2,
  FAILED = 3;

// The side of the worker that finds the streets.
export function sharer(given: Given[], heavy = HEAVY, space = ROOM) {
  const hands = given.map(({ port, ready }): Hand => ({
    port,
    ready,
    room: null,
  }));
  let gone = false,
    pending: Batch | null = null;
  const started = () =>
    gone ? [] : hands.filter((hand) => Atomics.load(hand.ready, 0) === 1);
  return {
    heavy,
    // How many searchers there are to share with, now.
    hands: () => started().length,
    // None of them is asked again: one has stopped.
    lose() {
      gone = true;
    },
    // Hands a batch out, each searcher a share of its searches, and says
    // whether there was anyone to take it. `whole` and `parts` are what
    // `Farm::search` writes: three counts, of corners, streets and searches,
    // the two ends of every street, and then the searches, each as where it
    // begins, how many places it looks for and which.
    share(whole: Whole, parts: Parts) {
      const taking = started();
      if (!taking.length) return false;
      const [, streets, count] = whole,
        head = 3 + 2 * streets,
        starts: number[] = [];
      let at = head;
      for (let i = 0; i < count; i++) {
        starts.push(at);
        at += 2 + whole[at + 1];
      }
      starts.push(at);
      const shares = Math.min(count, taking.length),
        cut = (i: number) => Math.round((i * count) / shares);
      pending = { count, jobs: [] };
      for (let i = 0; i < shares; i++) {
        const hand = taking[i],
          searches = whole.subarray(starts[cut(i)], starts[cut(i + 1)]),
          told = new Int32Array(head + searches.length),
          state = shared(2);
        told.set(whole.subarray(0, head));
        told[2] = cut(i + 1) - cut(i);
        told.set(searches, head);
        hand.room ??= shared(space);
        hand.port.postMessage({ whole: told, parts, state, room: hand.room }, [
          told.buffer,
        ]);
        pending.jobs.push({ hand, state });
      }
      return true;
    },
    // Waits for the ways of the batch handed out last, and returns them as
    // `answered` reads them: how many searches there were, then what each
    // searcher found, in their order. Nothing where a searcher could not
    // search or did not answer.
    gather() {
      if (!pending) return null;
      const { count, jobs } = pending;
      pending = null;
      const found: Int32Array[] = [];
      let length = 1,
        failed = false;
      for (const { hand, state } of jobs) {
        for (;;) {
          while (Atomics.load(state, 0) === WAITING)
            if (Atomics.wait(state, 0, WAITING, PATIENCE) === "timed-out") {
              // It may still write into its room, so nobody else reads it.
              hand.room = null;
              gone = failed = true;
              break;
            }
          // One that was given up is not given more room.
          if (!hand.room || Atomics.load(state, 0) !== CRAMPED) break;
          hand.room = shared(Math.max(2 * hand.room.length, state[1]));
          Atomics.store(state, 0, WAITING);
          hand.port.postMessage({ again: hand.room, state });
        }
        if (Atomics.load(state, 0) !== DONE) failed = true;
        // The others are still waited for, so that the room each has is
        // free for the next batch.
        if (failed) continue;
        found.push(hand.room!.slice(0, state[1]));
        length += state[1];
      }
      if (failed) return null;
      const answer = new Int32Array(length);
      answer[0] = count;
      let at = 1;
      for (const ways of found) {
        answer.set(ways, at);
        at += ways.length;
      }
      return answer;
    },
  };
}

// The side of a searcher: it takes searches over `port`, does them with `made`
// (`cityCore.ts`), and leaves the ways in the room it was given.
export function searcher(made: Core, port: MessagePort, ready: Int32Array) {
  // Ways that did not fit, until there is room for them.
  let kept: Int32Array | null = null;
  const leave = (found: Int32Array, room: Int32Array, state: Int32Array) => {
    state[1] = found.length;
    if (found.length > room.length) {
      kept = found;
      Atomics.store(state, 0, CRAMPED);
    } else {
      kept = null;
      room.set(found);
      Atomics.store(state, 0, DONE);
    }
    Atomics.notify(state, 0);
  };
  port.onmessage = ({ data }) => {
    try {
      if (data.again) leave(kept!, data.again, data.state);
      else leave(made.search(data.whole, data.parts), data.room, data.state);
    } catch {
      Atomics.store(data.state, 0, FAILED);
      Atomics.notify(data.state, 0);
    }
  };
  Atomics.store(ready, 0, 1);
}
