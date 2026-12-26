import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { cityGpu } from "../ui/cityGpu.ts";
import { near } from "../ui/cityCamera.ts";
import { cityMesh } from "../ui/cityMesh.ts";
import { projectRenderer } from "../ui/projectRender.ts";
import { SLOT, WORDS, shaders } from "../ui/cityShaders.ts";
import type { Change } from "../ui/types.ts";
import { canvas as drawing, cityOf, plainFiles, viewOn } from "./fixtures.ts";

test("the page writes what it tells the shaders where they read it", () => {
  const body = shaders.match(/struct Globals \{([^}]*)\}/)![1],
    size: Record<string, number> = { f32: 1, vec2f: 2, vec4f: 4 },
    fields = new Map<string, number>();
  let at = 0;
  for (const [, name, type] of body
    .replace(/\/\/.*$/gm, "")
    .matchAll(/(\w+): (\w+),/g)) {
    // The GPU puts a value at a multiple of its own size.
    at = Math.ceil(at / size[type]) * size[type];
    fields.set(name, at);
    at += size[type];
  }
  assert.equal(at, WORDS);
  // Two of them go by another name in the shaders.
  const names: Record<string, string> = { size: "res", depth: "depthA" };
  for (const [name, slot] of Object.entries(SLOT))
    assert.equal(fields.get(names[name] ?? name), slot, name);
});

// A GPU that draws nothing and lists the pipelines it is given.
function pretended() {
  const used: string[] = [];
  const thing = (own: Record<string, unknown> = {}): any =>
    new Proxy(own, {
      get(o, k) {
        if (k in o || typeof k === "symbol" || k === "then")
          return o[k as string];
        return (...given: any[]) => {
          if (k === "setPipeline") used.push(given[0].label);
          if (k === "onSubmittedWorkDone") return Promise.resolve();
          const [width, height] = [given[0]?.size ?? 0].flat();
          return thing({ width, height });
        };
      },
    });
  const device = thing({ queue: thing(), lost: new Promise(() => {}) }),
    canvas = (width = 0, height = 0): any =>
      thing({ width, height, getContext: () => thing() }),
    flags = new Proxy({}, { get: () => 1 });
  const gpu = {
    requestAdapter: async () => ({ requestDevice: async () => device }),
    getPreferredCanvasFormat: () => "bgra8unorm",
  };
  const page: Record<string, unknown> = {
    navigator: { gpu },
    document: { createElement: () => canvas() },
    GPUShaderStage: flags,
    GPUColorWrite: flags,
    GPUTextureUsage: flags,
    GPUBufferUsage: flags,
  };
  return { used, canvas, page };
}

// Puts the parts of a page in place for as long as a test runs.
function open(t: TestContext, page: Record<string, unknown>) {
  for (const [name, value] of Object.entries(page)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete (globalThis as any)[name];
    });
  }
}

// A city of these files with its renderer, and the painter that draws it on a
// pretended GPU. `page` has more parts of the page, and `used` lists the
// pipelines the painter has taken.
async function painted(
  t: TestContext,
  sketch: Parameters<typeof cityOf>[0],
  more: Record<string, unknown> = {},
) {
  const { used, canvas, page } = pretended();
  open(t, { ...page, ...more });
  const model = cityOf(sketch),
    renderer = projectRenderer(drawing(), model),
    painter = (await cityGpu(
      canvas(800, 600),
      model,
      renderer.shapes,
      canvas(800, 600),
    ))!;
  t.after(() => painter.destroy());
  return { model, renderer, painter, used };
}

test("a warning light comes over with its building", async (t) => {
  const files = Array.from({ length: 6 }, (_, i) => ({
      path: "src/f" + i + ".ts",
      lines: 80,
      keys: ["n" + i],
      change: { added: 9, deleted: 0, commits: i ? 0 : 5 } as Change,
    })),
    calls = [1, 2, 3, 4].map((i) => ["n" + i, "n0"]),
    { model, renderer, painter } = await painted(t, { files, new: calls }),
    { shapes } = renderer;
  const mesh = cityMesh(model, shapes),
    [[row]] = mesh.beacons,
    rows = new Float32Array(mesh.points.buffer, mesh.points.byteOffset),
    home = [rows[row * 8], rows[row * 8 + 1]],
    height = shapes.map((shape) => shape.height),
    from = new Float32Array(2 * shapes.length).fill(40);
  painter.replace(model, shapes, height, true, from, mesh);
  renderer.attach(painter);
  renderer.arrive(height, from, 100);
  const draw = (elapsed: number) => {
    renderer.render({ x: 400, y: 300, z: 1 }, 800, 600, null, null, elapsed);
    // The rows are of 32 bits.
    return [0, 1].map((i) => Math.round(1e3 * (rows[row * 8 + i] - home[i])));
  };
  assert.deepEqual(draw(0), [40000, 40000]);
  assert.deepEqual(draw(Infinity), [0, 0]);
});

test("the shade at the foot of the buildings is worked out again once they have other heights", async (t) => {
  const files = plainFiles(12, (i) => `src/f${i}.ts`),
    { renderer, painter, used } = await painted(t, { files });
  renderer.attach(painter);
  // How often the close sheet is made while the city is looked at for a
  // while from near.
  let time = 0;
  const made = () => {
    used.length = 0;
    for (let i = 0; i < 40; i++) {
      renderer.render({ x: 400, y: 300, z: 4 }, 800, 600, null, null, 16);
      renderer.paint((time += 16));
    }
    return used.filter((name) => name === "inAlpha").length;
  };
  assert.equal(made(), 1);
  assert.equal(made(), 0);
  renderer.stand(() => 5, false, 100);
  assert.equal(made(), 1);
  assert.equal(made(), 0);
});

test("a city stops being drawn anew while a file in it is half open", async (t) => {
  let time = 0;
  // A village is seen from so near that its files open while it still stands.
  near(6);
  t.after(() => near(1));
  const files = plainFiles(4, (i) => `src/f${i}.ts`, 40),
    { model, renderer, painter } = await painted(
      t,
      { files },
      { performance: { now: () => time } },
    );
  renderer.attach(painter);
  const [file] = model.files.values(),
    view = viewOn(file, 40, 800, 600);
  for (let i = 0; i < 80; i++) {
    renderer.render(view, 800, 600, null, null, 16);
    renderer.paint((time += 16));
  }
  assert.ok(renderer.lively, "the city still stands");
  assert.ok(renderer.panels.length, "the page of a file is on its way in");
  assert.equal(renderer.animating, false);
});
