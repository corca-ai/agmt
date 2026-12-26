// A worker beside the page (`hand` in cityEngine.ts starts it). It is sent the
// bytes of the WebAssembly module once, and then one question after another:
// the streets of a city, or the triangles of its buildings. A worker that is
// sent a port with the module is a searcher instead, and only does searches for
// the worker that finds the streets (`cityFarm.ts`).
import { core, type Core } from "./cityCore.ts";
import { sharer, searcher, type Sharer } from "./cityFarm.ts";

let made: Core, others: Sharer | null;
onmessage = ({ data }) => {
  if (data.bytes) {
    if (data.port) searcher(core(data.bytes), data.port, data.ready);
    else {
      others = data.searchers?.length ? sharer(data.searchers) : null;
      made = core(data.bytes, others);
    }
  } else if (data.lost) others?.lose();
  else if (data.forget) made.forget(data.forget);
  else
    try {
      const found: Record<string, any> = (made as Record<string, any>)[
        data.ask
      ](data.whole, data.parts, data.plan);
      (postMessage as Worker["postMessage"])(
        { id: data.id, found },
        Object.values(found)
          .map((row) => row.buffer)
          .filter(Boolean),
      );
    } catch (error: any) {
      postMessage({ id: data.id, error: String(error?.message ?? error) });
    }
};
