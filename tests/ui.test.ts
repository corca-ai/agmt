import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { JSDOM } from "jsdom";
import type { CodeNode } from "../ui/types.ts";
import { canvas } from "./fixtures.ts";
import { packProject } from "./packs.ts";

// Waits for something on the page that takes a time nobody knows.
async function until(there: () => unknown) {
  for (let i = 0; i < 500 && !there(); i++) await setTimeout(10);
  assert.ok(there(), `it has not come: ${there}`);
}
// The page draws what an event has changed soon after it.
const settled = () => new Promise((done) => setImmediate(done));
// Writes into the search as a hand would.
async function search(window: JSDOM["window"], text: string) {
  const query = window.document.querySelector<HTMLInputElement>("#query")!;
  query.focus();
  query.value = text;
  query.dispatchEvent(new window.Event("input", { bubbles: true }));
  await settled();
}

// Opens the page as it was built, in a browser without a GPU that serves
// one small city. `screenChanged` tells it that the pixels of its screen are
// others.
async function openPage(t: TestContext) {
  const { window } = new JSDOM("<body></body>", {
    runScripts: "outside-only",
    url: "http://localhost/",
  });
  t.after(() => window.close());
  const source = "function start() {}";
  const served = new Map<string, Uint8Array | string>();
  const { main } = packProject(
    {
      project: "sample",
      files: [{ path: "demo.ts", source, outline: [] }],
      nodes: {
        start: {
          name: "start",
          file: "demo.ts",
          line: 1,
          body: source,
        } as CodeNode,
      },
      new: [],
    },
    (path, bytes) => served.set(path, bytes),
  );
  served.set(
    "manifest.json",
    JSON.stringify({ cities: [{ name: "sample", main }] }),
  );
  const about = { done: 0, all: 0, commits: 1 };
  served.set("past?city=sample", JSON.stringify({ stage: "none", ...about }));
  served.set(
    "refs?city=sample",
    JSON.stringify({
      main: "main",
      branches: [{ name: "main" }, { name: "b" }],
    }),
  );
  const asked: string[] = [];
  let screenChanged = () => {};
  // What the page asks of a browser that jsdom has not.
  Object.assign(window, {
    fetch: async (path: string) => {
      asked.push(path);
      const found = served.get(path);
      return new Response(found && new Uint8Array(Buffer.from(found)), {
        status: found ? 200 : 404,
      });
    },
    Response,
    DecompressionStream,
    ResizeObserver: class {
      told: () => void;
      constructor(told: () => void) {
        this.told = told;
      }
      observe() {
        this.told();
      }
      disconnect() {}
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    matchMedia: (query: string) => ({
      matches: true,
      addEventListener(_: string, told: () => void) {
        if (query.includes("resolution")) screenChanged = told;
      },
      removeEventListener() {},
    }),
  });
  const context = canvas();
  Object.assign(window.HTMLCanvasElement.prototype, {
    getContext: () => context,
    setPointerCapture() {},
  });
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { get: () => 1080 },
    clientHeight: { get: () => 720 },
  });
  window.eval(readFileSync(new URL("../web/app.js", import.meta.url), "utf8"));
  // The city is laid out in slices of time: how many it takes varies.
  await until(() => window.document.querySelector(".project-graph"));
  return { window, served, asked, main, screenChanged: () => screenChanged() };
}

test("a city opens directly on the graph and searches without changing screens", async (t) => {
  const { window } = await openPage(t),
    { document } = window;
  const find = <E extends HTMLElement>(selector: string) => {
    const found = document.querySelector<E>(selector);
    assert.ok(found, `there is no ${selector} on the page`);
    return found;
  };
  const press = async (key: string) => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key }));
    await settled();
  };
  const graph = find(".project-graph");
  assert.equal(document.title, "Dependencies · sample");

  await search(window, "start");
  // A list under the pointer scrolls by itself: the map leaves the wheel to it.
  const wheel = new window.WheelEvent("wheel", {
    deltaY: 40,
    bubbles: true,
    cancelable: true,
  });
  assert.ok(
    find("#results button").dispatchEvent(wheel),
    "the map took the wheel from the list",
  );
  find("#results button").click();
  await settled();
  assert.ok(find(".project-graph") === graph, "the graph was made again");
  assert.equal(find(".project-info .truncate").textContent, "start");

  // What can be pressed says what it does.
  const [usedBy, uses] = document.querySelectorAll(".project-counts button");
  assert.match(usedBy.textContent, /Used by \d/);
  assert.match(uses.textContent, /Uses \d/);
  for (const button of document.querySelectorAll("button"))
    assert.ok(
      button.title || button.disabled || button.textContent.trim(),
      button.outerHTML,
    );

  // A figure is no shortcut, and Escape lets go of what was chosen.
  await press("1");
  assert.equal(window.location.search, "");
  assert.equal(find(".project-info .truncate").textContent, "start");
  // The list of branches has the focus still after it was closed.
  const escape = { key: "Escape", bubbles: true };
  find(".review-pick").dispatchEvent(
    new window.KeyboardEvent("keydown", escape),
  );
  await settled();
  assert.ok(!document.querySelector(".project-info"), "it is still chosen");
  assert.ok(find(".project-graph") === graph, "the graph was made again");
});

test("a window carried to a finer screen draws the map in its pixels", async (t) => {
  const { window, screenChanged } = await openPage(t),
    map = window.document.querySelector<HTMLCanvasElement>("canvas[tabindex]")!;
  assert.equal(map.width, 1080);
  Object.assign(window, { devicePixelRatio: 2 });
  screenChanged();
  assert.equal(map.width, 2160);
});

test("two fingers zoom once where the browser tells of them twice", async (t) => {
  const { window } = await openPage(t),
    map = window.document.querySelector("canvas[tabindex]")!;
  // The zoom as the page keeps it for the next visit.
  const zoom = () => {
    window.dispatchEvent(new window.Event("pagehide"));
    const kept = window.sessionStorage;
    return JSON.parse(kept.getItem(kept.key(0)!)!).z;
  };
  const finger = (type: string, pointerId: number, clientX: number) =>
    map.dispatchEvent(
      new window.PointerEvent(type, { pointerId, clientX, bubbles: true }),
    );
  // Safari sends these for the same two fingers.
  const gesture = (type: string, scale: number) =>
    map.dispatchEvent(
      Object.assign(new window.MouseEvent(type, { bubbles: true }), { scale }),
    );
  const before = zoom();
  finger("pointerdown", 1, 400);
  finger("pointerdown", 2, 500);
  gesture("gesturestart", 1);
  gesture("gesturechange", 1.2);
  finger("pointermove", 2, 520);
  assert.ok(Math.abs(zoom() / before - 1.2) < 1e-9, String(zoom() / before));
});

test("a past comes without disturbing a search, and a commit that cannot be read is not said to be shown", async (t) => {
  const { window, served, asked, main } = await openPage(t),
    { document } = window,
    query = () => document.querySelector<HTMLInputElement>("#query")!;
  await search(window, "sta");
  // The server has made the past of the city.
  const marks = [[], [], []],
    piece = { paths: [], files: [], pairs: [], steps: [], marks },
    line = {
      format: 2,
      frames: [0, 1].map((time) => ({ revision: "r", time, subject: "" })),
      segments: [
        { base: 0, piece: "nowhere" },
        { base: 1, piece: "piece" },
      ],
    };
  served.set("piece", gzipSync(JSON.stringify(piece)));
  served.set("timeline", gzipSync(JSON.stringify(line)));
  served.set(
    "manifest.json",
    JSON.stringify({
      cities: [{ name: "sample", main, timeline: "timeline" }],
    }),
  );
  served.set("past?city=sample", JSON.stringify({ stage: "made" }));
  document.querySelector<HTMLButtonElement>(".past-ask")!.click();
  await until(() => document.querySelector(".past-count"));
  assert.equal(query().value, "sta");
  assert.ok(
    document.activeElement === query(),
    "the search has lost the focus",
  );

  const bar = () => document.querySelector(".past-count")!.textContent.trim();
  assert.equal(bar(), "2/2");
  // The piece with the first commit cannot be fetched.
  document
    .querySelector<HTMLButtonElement>('[aria-label="Earlier commit"]')!
    .click();
  await until(() => asked.includes("nowhere"));
  await settled();
  await until(() => bar() === "2/2");
});
