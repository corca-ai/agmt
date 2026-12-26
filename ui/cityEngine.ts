// Where the work that is done in Rust is done. `here` does it at once, on the
// thread that asks: for tests, and where the answer is needed now. `beside`
// does it in a worker and answers with a promise, so that the city on screen
// goes on being drawn meanwhile.
import type { Engine, Parts, Whole } from "./types.ts";
import bytes from "#city-wasm";
import { core, type Core } from "./cityCore.ts";

// The text of the worker, which the build writes into the page.
declare const __CITY_WORKER__: string | undefined;

let own: Core | undefined;
const local = () => (own ??= core(bytes));
const engines = new Set<Engine>();

export const here = {
  streets: (whole: Whole, parts: Parts, plan?: number) =>
    local().streets(whole, parts, plan),
  buildings: (whole: Whole, parts: Parts) => local().buildings(whole, parts),
  forget: (plan: number) => own?.forget(plan),
};
engines.add(here);

// An engine keeps the ways of a plan (`Plan` in types.ts) under a number. `lease`
// gives out a new number in an object, and when that object is gone the engines
// let go of what they kept under the number.
let plans = 0;
const gone =
  typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry<number>((id) => {
        for (const engine of engines) engine.forget(id);
      })
    : null;
export function lease() {
  const held = { id: ++plans };
  gone?.register(held, held.id);
  return held;
}

// How many more workers do nothing but search for the worker that finds the
// streets (`cityFarm.ts`): as many as the machine has threads to spare, and four
// at most; none where the page may not share memory with them.
const spare = () =>
  globalThis.crossOriginIsolated && typeof SharedArrayBuffer === "function"
    ? Math.max(0, Math.min(4, (navigator.hardwareConcurrency ?? 4) - 2))
    : 0;
// The worker is written into the page when the page is built. Where there is
// none, or none can be started, the work is done here after all.
//
// One worker finds the streets and makes the buildings. It keeps the ways of a
// plan from one city to the next, so every city of a plan has to go to the same
// worker. The buildings take a twentieth of the time the streets do, and a
// second worker for them was measured to be no faster.
export function beside(): Engine {
  if (typeof Worker !== "function" || typeof __CITY_WORKER__ !== "string")
    return here;
  const source = URL.createObjectURL(
    new Blob([__CITY_WORKER__], { type: "text/javascript" }),
  );
  let worker: ReturnType<typeof hand>;
  try {
    worker = hand(source, spare());
  } catch {
    URL.revokeObjectURL(source);
    return here;
  }
  const engine: Engine = {
    streets: (whole: Whole, parts: Parts, plan?: number) =>
      worker.ask("streets", whole, parts, plan) ??
      here.streets(whole, parts, plan),
    buildings: (whole: Whole, parts: Parts) =>
      worker.ask("buildings", whole, parts) ?? here.buildings(whole, parts),
    forget: (plan: number) => worker.forget(plan),
    close() {
      engines.delete(engine);
      worker.close();
      URL.revokeObjectURL(source);
    },
  };
  engines.add(engine);
  return engine;
}

// What to do with the answer to a question the worker was asked.
interface Asked {
  done(found: any): void;
  fail(error: Error): void;
}
// Starts the worker, and `searchers` more that it reaches over ports of their
// own.
function hand(source: string, searchers: number) {
  const worker = new Worker(source),
    others: Worker[] = [],
    told: { port: MessagePort; ready: Int32Array }[] = [],
    ports: MessagePort[] = [];
  for (let i = 0; i < searchers; i++) {
    const other = new Worker(source),
      { port1, port2 } = new MessageChannel(),
      // One once it has started: it is not waited for before that.
      ready = new Int32Array(new SharedArrayBuffer(4));
    other.postMessage({ bytes, port: port2, ready }, [port2]);
    // Once one of them has stopped, the worker does all searches itself.
    other.onerror = () => worker.postMessage({ lost: true });
    others.push(other);
    told.push({ port: port1, ready });
    ports.push(port1);
  }
  worker.postMessage({ bytes, searchers: told }, ports);
  const waiting = new Map<number, Asked>();
  let asked = 0,
    broken: Error | null = null;
  worker.onmessage = ({ data }) => {
    // After an error nobody waits any more, but the worker may still answer.
    const question = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) question?.fail(Error(data.error));
    else question?.done(data.found);
  };
  worker.onerror = (event) => {
    broken = Error(event.message || "The worker that builds the city stopped");
    for (const { fail } of waiting.values()) fail(broken);
    waiting.clear();
  };
  return {
    // Asks the worker, which answers in the order it was asked. The rows are
    // handed over and are empty here afterwards. Nothing is returned, and the
    // rows are left alone, once the worker has stopped.
    ask: (
      what: "streets" | "buildings",
      whole: Whole,
      parts: Parts,
      plan?: number,
    ): Promise<any> | null =>
      broken
        ? null
        : new Promise((done, fail) => {
            waiting.set(++asked, { done, fail });
            worker.postMessage({ id: asked, ask: what, whole, parts, plan }, [
              whole.buffer as ArrayBuffer,
              parts.buffer as ArrayBuffer,
            ]);
          }),
    forget(plan: number) {
      if (!broken) worker.postMessage({ forget: plan });
    },
    close() {
      broken ??= Error("The worker was closed before it answered");
      for (const { fail } of waiting.values()) fail(broken);
      waiting.clear();
      worker.terminate();
      for (const other of others) other.terminate();
    },
  };
}
