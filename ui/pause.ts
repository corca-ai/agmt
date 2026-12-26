// Long work on the page's own thread, cut into slices that run between frames.
import type { Steps } from "./types.ts";

// A turn of the page between two slices of work. Timers that follow one
// another are each held back four milliseconds, which is most of a slice;
// a message is not held back, and a frame still comes between.
const turns: ((done?: unknown) => void)[] = [];
let port: MessagePort | undefined;
if (typeof MessageChannel === "function") {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => turns.shift()?.();
  port = channel.port2;
}
export const pause = () =>
  new Promise((done) => {
    if (!port) return setTimeout(done, 0);
    turns.push(done);
    port.postMessage(0);
  });

// Goes through the parts of some work, about `slice` milliseconds of them at a
// time, and returns what the work returns. A promise the work yields, such as
// the answer of a worker, is waited for and its value handed back to the work.
// The work is given up, and returns nothing, once `quit` says so between slices.
export function sliced<T>(steps: Steps<T>): Promise<T>;
export function sliced<T>(
  steps: Steps<T>,
  slice: number,
  quit: () => boolean,
): Promise<T | undefined>;
export async function sliced<T>(
  steps: Steps<T>,
  slice = 12,
  quit = () => false,
) {
  let answer;
  for (;;) {
    const began = performance.now();
    let step;
    do {
      step = steps.next(answer);
      answer = undefined;
    } while (
      !step.done &&
      !(step.value instanceof Promise) &&
      performance.now() - began < slice
    );
    if (step.done) return step.value;
    if (step.value instanceof Promise) answer = await step.value;
    else await pause();
    if (quit()) return;
  }
}
