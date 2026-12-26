import test from "node:test";
import assert from "node:assert/strict";
import { MessageChannel, Worker } from "node:worker_threads";
import bytes from "#city-wasm";
import { core } from "../ui/cityCore.ts";
import { here } from "../ui/cityEngine.ts";
import { sharer } from "../ui/cityFarm.ts";
import { cityMesh, cityMeshSteps, type CityMesh } from "../ui/cityMesh.ts";
import { massing } from "../ui/massing.ts";
import { projectGraph, projectGraphSteps } from "../ui/projectGraph.ts";
import { streetSteps } from "../ui/streets.ts";
import type { Engine, Model, Parts, Steps, Whole } from "../ui/types.ts";
import { projectOf, sixFolderCity } from "./fixtures.ts";

// The streets and buildings of a city are found beside the page, by a worker
// that is helped by others. However the work is shared out, it has to come
// to what is found on the page alone.

// Goes through the parts of some work, waiting for what is promised and
// handing it back.
async function slowly<T>(steps: Steps<T>): Promise<T> {
  let answer: unknown;
  for (;;) {
    const step = steps.next(answer);
    if (step.done) return step.value;
    answer = step.value instanceof Promise ? await step.value : undefined;
  }
}

// Everything that is found about the streets of a city.
const streetsOf = (model: Model) => ({
  streets: model.streets.map((s) =>
    [s.a.x, s.a.y, s.b.x, s.b.y, s.load, s.forth, s.back, s.run].join(" "),
  ),
  routes: model.levels[1].links.map((e) => e.route!.map((s) => s.index).join()),
  gates: model.levels[1].points.map((p) => p.gate.x + " " + p.gate.y),
  flow: Buffer.from(model.flow).toString("hex"),
});

test("streets found beside the page are the streets found on it, and a way is made when it is asked for", async () => {
  const model = sixFolderCity(),
    before = streetsOf(model);
  // Answers later, as a worker does.
  let asked = 0;
  const beside: Engine = {
    ...here,
    streets: async (...city) => {
      asked++;
      return here.streets(...city);
    },
  };
  await slowly(streetSteps(model, null, beside));
  assert.equal(asked, 1);
  // No way is made of its streets until someone asks for it.
  const [link] = model.levels[1].links;
  assert.equal(link.path, undefined);
  assert.deepEqual(streetsOf(model), before);
  // It is made once, of the streets of the city, each after another.
  const route = link.route!;
  assert.equal(link.route, route);
  assert.ok(route.length > 0);
  for (const [i, s] of route.entries()) {
    assert.equal(s, model.streets[s.index]);
    assert.notEqual(s, route[i - 1]);
  }
});

// A searcher, as the page starts one: a worker that only searches. One that
// is not `able` fails at every search.
function startSearcher(able = true) {
  const { port1, port2 } = new MessageChannel(),
    ready = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(
    `const { workerData: given } = require("node:worker_threads");
    Promise.all([import(given.core), import(given.farm)]).then(
      ([{ core }, { searcher }]) => {
        const made = core(given.bytes);
        searcher(
          given.able ? made : { search() { throw Error("no"); } },
          given.port,
          given.ready,
        );
      },
    );`,
    {
      eval: true,
      workerData: {
        core: new URL("../ui/cityCore.ts", import.meta.url).href,
        farm: new URL("../ui/cityFarm.ts", import.meta.url).href,
        bytes,
        port: port2,
        ready,
        able,
      },
      transferList: [port2],
    },
  );
  return { worker, port: port1, ready };
}
type Searcher = ReturnType<typeof startSearcher>;
async function started(searchers: Searcher[]) {
  while (searchers.some(({ ready }) => Atomics.load(ready, 0) !== 1))
    await new Promise((done) => setTimeout(done, 5));
}
// Shares the searches out among them, however light the work is. The port
// of Node.js is not declared as one of a browser and does the same.
const shareAmong = (searchers: Searcher[], room?: number) =>
  sharer(
    searchers as unknown as Parameters<typeof sharer>[0],
    0,
    ...(room ? [room] : []),
  );

test("searches shared out among workers come to the streets found alone", async (t) => {
  // What is told of the town to whoever finds its streets.
  let city: [Whole, Parts] | undefined;
  const steps = streetSteps(sixFolderCity(), null, {
    ...here,
    streets: (whole, parts) => {
      city = [whole, parts];
      return new Promise(() => {});
    },
  });
  while (!city) steps.next();
  const [whole, parts] = city;

  const alone = core(bytes).streets(whole, parts);
  const searchers = [startSearcher(), startSearcher(), startSearcher()];
  t.after(() => Promise.all(searchers.map(({ worker }) => worker.terminate())));
  await started(searchers);
  const others = shareAmong(searchers);
  let taken = 0;
  const share = others.share;
  others.share = (...batch) => {
    const took = share(...batch);
    if (took) taken++;
    return took;
  };
  const shared = core(bytes, others);
  assert.equal(others.hands(), 3);
  assert.deepEqual(shared.streets(whole, parts), alone, "shared");
  assert.ok(taken > 1, `${taken} batches were shared out`);
  // Ways there was no room for are asked for again, with room.
  assert.deepEqual(
    core(bytes, shareAmong(searchers, 2)).streets(whole, parts),
    alone,
    "with too little room",
  );
  // With one who cannot search the searches are done alone after all.
  const unable = startSearcher(false);
  searchers.push(unable);
  await started([unable]);
  assert.deepEqual(
    core(bytes, shareAmong([searchers[0], unable])).streets(whole, parts),
    alone,
    "with one that cannot search",
  );
  // And so they are once the searchers are given up.
  others.lose();
  taken = 0;
  assert.deepEqual(shared.streets(whole, parts), alone, "given up");
  assert.equal(taken, 0);
});

// Four districts at five commits one after the other: a file comes, nothing
// changes, a dependency comes, and a file goes.
function commits() {
  const at = (extra: number, linked = false) => {
    const files = ["core", "api", "ui", "tools"].flatMap((folder) =>
      Array.from({ length: 5 + (folder === "ui" ? extra : 0) }, (_, i) => ({
        path: `${folder}/f${i}.ts`,
        lines: 30 + 7 * i,
        keys: [folder + i],
      })),
    );
    const calls = files.flatMap(({ keys: [key] }) => {
      const folder = key.slice(0, -1),
        i = Number(key.at(-1));
      return [
        [key, folder + ((i + 1) % 5)],
        [key, "core" + ((i + 2) % 5)],
      ];
    });
    if (linked) calls.push(["tools0", "api3"]);
    return projectOf({ files, new: calls });
  };
  return [at(0), at(1), at(1), at(1, true), at(0, true)];
}
const shapesOf = (model: Model) =>
  model.levels[1].points.map((p) => ({
    p,
    height: 20,
    form: massing(p, 20),
  }));
const drawn = (model: Model, mesh: CityMesh) => ({
  same: !!model.same,
  ...streetsOf(model),
  buildings: Buffer.from(mesh.buildings.vertices).toString("base64"),
  lines: Buffer.from(mesh.lines).toString("base64"),
  ranges: mesh.ranges,
});
// Answers a while later, as a worker does.
const later = async <T>(found: T) => {
  await new Promise((done) => setTimeout(done, 1));
  return found;
};
const beside: Engine = {
  ...here,
  streets: async (...city) => later(await here.streets(...city)),
  buildings: async (...city) => later(await here.buildings(...city)),
};

test("cities made two at a time, their streets found beside the page, are the cities made one at a time", async () => {
  const one = {};
  const wanted = commits().map((commit) => {
    const model = projectGraph(commit, one);
    return drawn(model, cityMesh(model, shapesOf(model)));
  });
  assert.deepEqual(
    wanted.map((city) => city.same),
    [false, false, true, false, false],
  );
  // Each city is laid out while the one before it is still waiting for
  // its streets, and is finished when that one is.
  const two = {},
    made: typeof wanted = [];
  let last = Promise.resolve(),
    early = 0;
  for (const commit of commits()) {
    const model = await slowly(projectGraphSteps(commit, two, beside, slowly));
    if (!model.streets) early++;
    const before = last;
    last = (async () => {
      await before;
      const mesh = await slowly(cityMeshSteps(model, shapesOf(model), beside));
      made.push(drawn(model, mesh!));
    })();
  }
  await last;
  // Only the city that is the same as the one before it has its streets.
  assert.equal(early, 4);
  assert.deepEqual(made, wanted);
});

test("a city whose streets never came is not drawn, and the next one is not taken for the same", async () => {
  const plan = {},
    [commit] = commits(),
    never: Engine = { ...beside, streets: () => new Promise(() => {}) };
  const lost = await slowly(
    projectGraphSteps(commit, plan, never, () => Promise.resolve()),
  );
  assert.equal(lost.streets, undefined);
  assert.equal(
    await slowly(cityMeshSteps(lost, shapesOf(lost), beside)),
    undefined,
  );
  const next = await slowly(projectGraphSteps(commit, plan, beside, slowly));
  await next.pending;
  assert.equal(next.same, false);
  const alone = projectGraph(commit, {});
  assert.deepEqual(
    drawn(next, cityMesh(next, shapesOf(next))),
    drawn(alone, cityMesh(alone, shapesOf(alone))),
  );
});
