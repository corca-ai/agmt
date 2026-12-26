import type { Building, Color, Model, Place } from "./types.ts";
import type { Scene } from "./mapRender.ts";
import type { CityMesh } from "./cityMesh.ts";
import type { CityBuffers, Kit } from "./cityPipes.ts";
import type { Pictures } from "./cityPictures.ts";
import type { Shore } from "./cityShore.ts";
import { cityMesh, batch, hex, rgba, grain } from "./cityMesh.ts";
import {
  BUILT,
  SHEET,
  cityPipes,
  growingBuffer,
  strides,
} from "./cityPipes.ts";
import { GONE, SLOT, WORDS } from "./cityShaders.ts";
import { framePictures } from "./cityPictures.ts";
import { cityNames } from "./cityNames.ts";
import { cityShore } from "./cityShore.ts";
import { citySky } from "./citySky.ts";
import { canopy } from "./materials.ts";
import { viaColor } from "./projectFocus.ts";
import { lights } from "./traffic.ts";
import { changeCode } from "./review.ts";

// The city on the GPU. While the camera moves the whole of it is drawn
// again for every frame, from buffers made once: the camera, the light of a
// selection and the clock are all a frame is given. A zoom or a turn costs
// what a pan does, and what stands in front hides what stands behind
// without either being sorted.
//
// A city nobody is moving is mostly a picture that does not change: the
// land, the roads and the buildings stay as they are, and only the water,
// the traffic and the warning lights go on by themselves. So once the same
// view has been asked for a few times running, what stands still is drawn
// once and kept, and a frame after that is the water, the kept picture
// over it, and the lights (`drawAtRest`).
//
// A frame is a handful of pictures (cityPictures.ts), in this order:
//  1. where the buildings a selection has lit stand, so that whatever is in
//     front of them can be drawn back (`drawVeil`);
//  2. the light the city gives off, small and blurred (`drawLight`);
//  3. the city itself, with every edge smoothed (`drawCity`);
//  4. how near every building stands, for the names;
//  5. the page: the city with that light over it, under the air of the night,
//     most of which is a small picture of its own (`haze`);
//  6. the names, on a page of their own over everything else that is drawn
//     on the map (cityNames.ts).
// Light is kept as it adds up, in numbers a screen cannot show, and brought
// into range only on the page. The pipelines are in cityPipes.ts, and what
// is worked out apart from the frames is in cityShore.ts and citySky.ts.

// The first row to be drawn, and how many.
type Span = [from: number, count: number];
type Easing = "linear" | "ease-out" | "ease-in-out";
// The ground of the city before, on its way out.
interface Held {
  // Which of the two pictures of it this is.
  turn: number;
  // When it was drawn, and how long it takes to go.
  from: number;
  ms: number;
  easing: Easing;
  // The view it was drawn in: the camera, then the size of the picture.
  view: number[];
}
// What the passes of one frame share.
interface Moment {
  encoder: GPUCommandEncoder;
  pictures: Pictures;
  // Whether what stands in front of a lit building is drawn back.
  veiled: boolean;
  // How strongly the ground of the city before still shows.
  still: number;
  // The lights that travel the routes of a selection, and how many. The
  // first `below` of them lie on the ground, and the rest are the same
  // lights once more, drawn faintly over the buildings.
  heads: GPUBuffer;
  count: number;
  below: number;
  // The rows of the traffic of the idle city.
  traffic: Span;
}

// What is told of each building, in eight words (`Building` in
// cityShaders.ts). The first, which the mesh fills in, is the shorter side
// of its lot.
const TOLD = 8,
  // The height it had, the light a selection puts on it and the height it
  // has.
  WAS = 1,
  LIGHT = 2,
  TALL = 3,
  // How far east and south of its place it stood in the city before.
  CAME = 4,
  // How far it is the chosen building.
  CHOSEN = 6,
  // What a review says of its file (`changeCode` in review.ts).
  REVIEW = 7;
// How many frames running have to ask for the same before the city is taken
// to be at rest, and how many looks make up the picture of one that is.
const CALM = 2,
  LOOKS = 8;
// Below this strength the ground of the city before is no longer drawn.
const FAINT = 0.004;

// The device is asked for before there is a city to draw on it (`wake`): it
// takes a while to come, and the browser a while to compile the pipelines,
// which it does in another process while the city is laid out here.
async function ask() {
  if (typeof navigator === "undefined" || !navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({
    powerPreference: "high-performance",
  });
  const device = await adapter?.requestDevice();
  if (!device) return null;
  device.addEventListener("uncapturederror", (e) =>
    console.error("WebGPU: " + e.error.message),
  );
  const format = navigator.gpu.getPreferredCanvasFormat();
  return { device, format, ...cityPipes(device, format) };
}
let woken: ReturnType<typeof ask> | null = null;
export function wake() {
  woken = ask().catch(() => null);
}

const CLEAR = [0, 0, 0, 0];
// A pass that only leaves how near things stand.
const depthPass = (view: GPUTextureView): GPURenderPassDescriptor => ({
  colorAttachments: [],
  depthStencilAttachment: {
    view,
    depthClearValue: 1,
    depthLoadOp: "clear",
    depthStoreOp: "store",
  },
});
// A pass that draws into `to` with every edge smoothed.
const smoothPass = (
  { many, depth }: Pictures,
  to: GPUTextureView,
): GPURenderPassDescriptor => ({
  colorAttachments: [
    {
      view: many,
      resolveTarget: to,
      loadOp: "clear",
      storeOp: "discard",
      clearValue: CLEAR,
    },
  ],
  depthStencilAttachment: {
    view: depth,
    depthClearValue: 1,
    depthLoadOp: "clear",
    depthStoreOp: "discard",
    stencilClearValue: 0,
    stencilLoadOp: "clear",
    stencilStoreOp: "discard",
  },
});
// Draws the rows of a buffer that are a rectangle each: lines, trees, points.
function drawRows(
  pass: GPURenderPassEncoder,
  pipe: GPURenderPipeline,
  rows: GPUBuffer,
  [from, count]: Span,
) {
  if (!count) return;
  pass.setPipeline(pipe);
  pass.setVertexBuffer(0, rows);
  pass.draw(6, count, 0, from);
}

// The twelve crowns of the trees on one sheet, at every size a tree is seen
// at.
function crownSheet(device: GPUDevice) {
  const cell = 96,
    width = 4 * cell,
    height = 3 * cell,
    levels = 6,
    sheet = device.createTexture({
      size: [width, height],
      format: SHEET,
      mipLevelCount: levels,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
  const full = document.createElement("canvas");
  full.width = width;
  full.height = height;
  const all = full.getContext("2d")!;
  for (let i = 0; i < 12; i++)
    all.drawImage(canopy(i), (i % 4) * cell, Math.floor(i / 4) * cell);
  for (let level = 0; level < levels; level++) {
    const w = width >> level,
      h = height >> level;
    const part = document.createElement("canvas");
    part.width = w;
    part.height = h;
    const smaller = part.getContext("2d")!;
    smaller.imageSmoothingQuality = "high";
    smaller.drawImage(full, 0, 0, w, h);
    device.queue.copyExternalImageToTexture(
      { source: part },
      { texture: sheet, mipLevel: level, premultipliedAlpha: true },
      [w, h],
    );
  }
  return sheet;
}

// Draws a city on `canvas` and its names on `page`, a second canvas that
// lies over whatever else is drawn on the map. Returns nothing where there
// is no GPU to draw on. `ready` is the mesh of the city, where it has been made.
export async function cityGpu(
  canvas: HTMLCanvasElement,
  model: Model,
  shapes: Building[],
  page: HTMLCanvasElement,
  ready?: CityMesh,
) {
  const early = woken;
  woken = null;
  const tools = (await early) ?? (await ask());
  if (!tools) return null;
  const context = canvas.getContext("webgpu");
  if (!context) return null;
  const { device, format, groups, pipes } = tools,
    { queue } = device;
  context.configure({ device, format, alphaMode: "premultiplied" });
  const writing = page.getContext("webgpu");
  writing?.configure({ device, format, alphaMode: "premultiplied" });
  // The device may be taken away at any time: the driver was started
  // again, the memory ran short, the tab was long away. Nothing is drawn
  // from then on, and `departed` tells the page, which asks for another.
  let lost = false;
  const departed = device.lost.then((info) => {
    const meant = lost;
    lost = true;
    if (!meant)
      console.warn("WebGPU: the device was lost. " + (info.message || ""));
    return !meant;
  });

  const { VERTEX, INDEX, UNIFORM, STORAGE, COPY_DST } = GPUBufferUsage;
  function buffer(data: ArrayBufferView<ArrayBufferLike>, usage: number) {
    const made = device.createBuffer({
      size: Math.max(32, Math.ceil(data.byteLength / 4) * 4),
      usage: usage | COPY_DST,
    });
    queue.writeBuffer(made, 0, data as ArrayBufferView<ArrayBuffer>);
    return made;
  }
  const uniform = () =>
    device.createBuffer({ size: 4 * WORDS, usage: UNIFORM | COPY_DST });
  // The views things are drawn in. All that a frame writes into them arrives
  // before the first of its passes is drawn, so passes that see the city
  // differently have a buffer each.
  const views = {
    globals: uniform(),
    // The city a part of a pixel to the side, for a city at rest.
    aside: uniform(),
    // The city with every height turned over, for what the water returns.
    mirror: uniform(),
    // The page of the names.
    page: uniform(),
    // The chart of the shore, seen from straight above.
    chart: uniform(),
    // Where the picture of the ground before lies in this view.
    before: uniform(),
    // The skyline, seen from straight above.
    above: uniform(),
  };
  const smoothly = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    mipmapFilter: "linear",
  });
  const bind: Kit["bind"] = (layout, ...resources) =>
    device.createBindGroup({
      layout: groups[layout],
      entries: resources.map((resource, binding) => ({ binding, resource })),
    });
  // A skyline with nothing on it, for the pictures that are made before
  // there is one or that it is made from.
  const flat = device
    .createTexture({
      size: [1, 1],
      format: SHEET,
      usage: GPUTextureUsage.TEXTURE_BINDING,
    })
    .createView();
  const given: Kit["given"] = (view, sky = flat, close = flat) =>
    bind("globals", { buffer: view }, sky, smoothly, close);
  const kit: Kit = { device, pipes, bind, given };
  // The views as the pipelines are given them, under the skyline there is.
  const under = (sky?: GPUTextureView, close?: GPUTextureView) => ({
    globals: given(views.globals, sky, close),
    aside: given(views.aside, sky, close),
    mirror: given(views.mirror, sky, close),
    page: given(views.page, sky, close),
  });
  let bound = under();
  const above = given(views.above),
    crowns = bind("picture", crownSheet(device).createView()),
    sky = citySky(
      kit,
      views.above,
      above,
      (whole, close) => (bound = under(whole, close)),
      () => version++,
    ),
    writeNames = writing && cityNames(kit, page, writing, views.page);

  // What a frame is drawn from. `globals` is what the shaders are told of
  // the view (`Globals` in cityShaders.ts).
  const globals = new Float32Array(WORDS);
  let scene: Scene | null,
    // The buildings a selection lights, by their place in the mesh.
    lit: number[] = [],
    // How many lanes the routes of a selection have.
    lanes = 0,
    // How far the floors of the districts were last faded, and how far the
    // buildings had risen when the warning lights were last set on them.
    floored: Pick<Scene, "fades" | "symbols"> | undefined,
    risen: number | undefined,
    // How far the lights of the idle city have come, and when.
    flow = 0,
    drawnAt: number | undefined,
    // Whether the city changes so fast that nobody could see its finest
    // detail.
    hurried = false;
  // What a city at rest is known by. `version` counts every change to what
  // stands still in a picture of the city: its buildings, the light on
  // them, the floors, the routes. `last` and `drawn` are the view and the
  // version the last frame was drawn from, `calm` how many frames running
  // have asked for the same, and `kept` and `stood` whether the picture of
  // what stands still and the depths for the names are of them.
  const last = new Float32Array(WORDS);
  let version = 0,
    drawn = -1,
    calm = 0,
    kept = false,
    stood = false,
    // How many looks the picture of the city at rest is made of.
    looks = 0,
    // The lanes as they were last laid.
    laid = new Uint8Array(0),
    // How much of the night was over the page when its picture was drawn.
    hazy: number | undefined;

  let mesh: CityMesh,
    buffers: CityBuffers,
    // What is told of each building, as the pipelines are given it: alone,
    // and with the pictures of those a selection has lit. The second is made
    // again when the pictures are.
    buildings: GPUBindGroup,
    seen: GPUBindGroup | null = null,
    shore: Shore | null = null,
    index: Map<Place, number>,
    // `mesh.buildings.info` in whole numbers, for the light on a building.
    words: Uint32Array,
    // How many buildings are the traces of files that are gone.
    traces = 0,
    // How far from its place each building stood in the city before.
    origin: ArrayLike<number> | null = null,
    // Where each warning light is once its building has come to its place.
    lamps: [x: number, y: number][] = [];
  // Gives the GPU a city. `was`, `from` and `ready` are told at `replace`.
  function build(
    list: Building[],
    was?: ArrayLike<number>,
    from?: ArrayLike<number> | null,
    ready?: CityMesh,
  ) {
    const old = buffers;
    mesh = ready ?? cityMesh(model, list);
    const info = mesh.buildings.info;
    origin = from ?? null;
    traces = 0;
    const points = new Float32Array(mesh.points.buffer, mesh.points.byteOffset);
    lamps = mesh.beacons.map(([row]) => [points[row * 8], points[row * 8 + 1]]);
    for (let i = 0; i < list.length; i++) {
      const at = TOLD * i;
      if (was) {
        info[at + WAS] = was[i];
        mesh.tallest = Math.max(mesh.tallest, was[i]);
      }
      if (from) {
        info[at + CAME] = from[2 * i];
        info[at + CAME + 1] = from[2 * i + 1];
      }
      const review = model.reviewed ? changeCode(list[i].p) : 0;
      info[at + REVIEW] = review;
      if (review >= GONE) traces++;
    }
    buffers = {
      ground: buffer(mesh.ground.vertices, VERTEX),
      groundIndex: buffer(mesh.ground.indices, INDEX),
      lines: buffer(mesh.lines, VERTEX),
      trees: buffer(mesh.trees, VERTEX),
      points: buffer(mesh.points, VERTEX),
      buildings: buffer(mesh.buildings.vertices, VERTEX),
      buildingIndex: buffer(mesh.buildings.indices, INDEX),
      floors: buffer(mesh.floors.rows.bytes, VERTEX),
      floorIndex: buffer(mesh.floors.indices, INDEX),
      flow: buffer(mesh.flow, VERTEX),
      info: buffer(info, STORAGE),
    };
    index = new Map(list.map((shape, i) => [shape.p, i]));
    words = new Uint32Array(info.buffer);
    buildings = bind("buildings", { buffer: buffers.info });
    seen = null;
    shore ??= cityShore(kit, views.chart, mesh, buffers);
    sky.build({ mesh, buffers, buildings });
    version++;
    lit = [];
    floored = risen = undefined;
    // What a frame already under way was told to draw has been drawn.
    if (old) for (const b of Object.values(old)) b.destroy();
  }
  build(shapes, undefined, undefined, ready);

  // The pictures of a frame, made again when the window changes size.
  let pictures: Pictures | undefined;
  function sized(width: number, height: number) {
    if (pictures?.width !== width || pictures.height !== height) {
      pictures?.destroy();
      pictures = framePictures(kit, width, height, views.before);
      seen = null;
      hazy = undefined;
      // A picture of another size is no longer the ground before, nor
      // the city at rest.
      held = null;
      version++;
    }
    seen ??= bind(
      "seen",
      { buffer: buffers.info },
      pictures.veil,
      pictures.veilDepth,
      pictures.near,
    );
    return pictures;
  }

  // Every building, or those of a part of the index, by one of the pipelines
  // that draw them.
  function drawBuildings(
    pass: GPURenderPassEncoder,
    pipe: GPURenderPipeline,
    group: GPUBindGroup,
    [from, count]: Span = [0, mesh.buildings.count],
  ) {
    pass.setPipeline(pipe);
    pass.setBindGroup(1, group);
    pass.setVertexBuffer(0, buffers.buildings);
    pass.setIndexBuffer(buffers.buildingIndex, "uint32");
    pass.drawIndexed(count, 1, from);
  }
  function drawLand(
    pass: GPURenderPassEncoder,
    pipe: GPURenderPipeline,
    [from, count]: Span,
  ) {
    if (!count) return;
    pass.setPipeline(pipe);
    pass.setVertexBuffer(0, buffers.ground);
    pass.setIndexBuffer(buffers.groundIndex, "uint32");
    pass.drawIndexed(count, 1, from);
  }
  function drawFloors(pass: GPURenderPassEncoder, pipe: GPURenderPipeline) {
    pass.setPipeline(pipe);
    pass.setVertexBuffer(0, buffers.floors);
    pass.setIndexBuffer(buffers.floorIndex, "uint32");
    pass.drawIndexed(mesh.floors.indices.length);
  }
  // A picture drawn from another, pixel by pixel.
  function drawScreen(
    encoder: GPUCommandEncoder,
    pipe: GPURenderPipeline,
    from: GPUBindGroup,
    to: GPUTextureView,
    view = bound.globals,
  ) {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: to, loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, view);
    pass.setBindGroup(1, from);
    pass.draw(3);
    pass.end();
  }

  // The ground of the city and what lies on it, up to where the
  // buildings begin. `mirrors` says whether the water shows the buildings,
  // and `sea` whether the water is drawn or only marked.
  function drawGround(
    pass: GPURenderPassEncoder,
    view: GPUBindGroup,
    mirrors: boolean,
    sea: boolean,
  ) {
    const { ranges } = mesh,
      { lines, trees, points } = buffers,
      { count, mirrored } = mesh.buildings;
    pass.setBindGroup(0, view);
    // The marks on the pixels are told in cityPipes.ts: 1 is open water.
    pass.setStencilReference(1);
    pass.setBindGroup(1, shore!.group);
    drawLand(pass, sea ? pipes.water : pipes.waterMark, ranges.water);
    drawRows(pass, pipes.road, lines, ranges.shallows);
    pass.setStencilReference(0);
    drawLand(pass, pipes.marking, ranges.shelf);
    drawRows(pass, pipes.road, lines, ranges.banks);
    drawFloors(pass, pipes.ground);
    drawLand(pass, pipes.ground, ranges.land);
    // The land is all there: its light, before the roads are laid on it.
    pass.setPipeline(pipes.light);
    pass.draw(6);
    if (ranges.trees[1]) {
      pass.setBindGroup(1, crowns);
      drawRows(pass, pipes.tree, trees, ranges.trees);
    }
    // The kerbs are seen from near only, and there are a great many.
    if (globals[SLOT.zoom] > 1.1 && !hurried)
      drawRows(pass, pipes.road, lines, ranges.kerbs);
    drawRows(pass, pipes.road, lines, ranges.roads);
    drawRows(pass, pipes.lamp, points, ranges.lamps);
    drawRows(pass, pipes.lamp, points, ranges.floods);
    if (mirrors && mirrored) {
      pass.setBindGroup(0, bound.mirror);
      pass.setStencilReference(1);
      // The buildings by the water are in the index once more, at its end.
      drawBuildings(pass, pipes.mirror, buildings, [count, mirrored]);
      pass.setBindGroup(0, view);
    }
    pass.setStencilReference(0);
    drawRows(pass, pipes.bridge, lines, ranges.bridges);
  }

  // The ground of the city before: a picture of it as it was drawn last,
  // which fades into the ground of the city that takes its place, under
  // the buildings. They come over by themselves and are never seen
  // through.
  let held: Held | null = null;
  // How strongly it still shows, from one down to none.
  function strength(now: number) {
    if (!held) return 0;
    const t = (now - held.from) / held.ms;
    if (!(t < 1)) {
      held = null;
      return 0;
    }
    if (held.easing === "linear") return 1 - t;
    if (held.easing === "ease-out") return (1 - t) ** 2;
    return 1 - t * t * (3 - 2 * t);
  }
  // Lays a picture of the ground before over the ground that is there,
  // where the same ground lies in the view of this frame.
  const place = new Float32Array(8);
  function fade(
    pass: GPURenderPassEncoder,
    { view }: Held,
    picture: GPUBindGroup,
    still: number,
  ) {
    // Where a point of this view was in the view of the picture.
    const [a, b, c, d, x, y] = globals,
      [a0, b0, c0, d0, x0, y0, w0, h0] = view,
      det = a * d - b * c;
    if (!det) return;
    const ta = (a0 * d - c0 * b) / det,
      tb = (b0 * d - d0 * b) / det,
      tc = (c0 * a - a0 * c) / det,
      td = (d0 * a - b0 * c) / det;
    place.set([
      ta,
      tb,
      tc,
      td,
      x0 - ta * x - tc * y,
      y0 - tb * x - td * y,
      w0,
      h0,
    ]);
    queue.writeBuffer(views.before, 0, place);
    pass.setPipeline(pipes.before);
    pass.setBindGroup(1, picture);
    pass.setBlendConstant([still, still, still, still]);
    pass.draw(3);
  }
  // Keeps the ground as it is drawn now, to fade over `ms` into whatever
  // ground comes next. What was still fading goes into the picture as
  // strong as it was, so that one city can follow another at any moment.
  function hold(ms: number, easing: Easing) {
    const p = pictures;
    if (!p || !scene || !(globals[SLOT.opacity] > 0)) return;
    const now = performance.now(),
      still = strength(now),
      turn = held ? held.turn ^ 1 : 0;
    const encoder = device.createCommandEncoder(),
      pass = encoder.beginRenderPass(smoothPass(p, p.before[turn].view));
    drawGround(pass, bound.globals, false, true);
    if (held && still > FAINT)
      fade(pass, held, p.before[held.turn].bound, still);
    pass.end();
    queue.submit([encoder.finish()]);
    // The size is taken from the picture: in `globals` the size of the
    // names' page is written over it.
    held = {
      turn,
      from: now,
      ms,
      easing,
      view: [...globals.slice(0, SLOT.size), p.width, p.height],
    };
  }

  // What the next frames show: the view, the light of the selection, the
  // routes on the ground and the trips along them.
  function frame(next: Scene) {
    scene = next;
    if (lit.length || next.lit.size) light(next.lit);
    fadeFloors(next);
    if (next.grow !== risen && mesh.beacons.length) liftBeacons(next.grow);
    layRoutes(next.routes);
  }
  // The light a selection puts on each building.
  function light(chosen: Scene["lit"]) {
    const info = mesh.buildings.info,
      now: [building: number, light: number, own: number][] = [];
    for (const [p, { color, alpha, chosen: own }] of chosen) {
      const i = index.get(p);
      if (i === undefined) continue;
      // The light, and how far it is the chosen one, which is lit more
      // than the rest.
      now.push([i, hex(color, alpha), Math.fround(own ? alpha : 0)]);
    }
    // The same light as before is not told again.
    if (
      now.length === lit.length &&
      now.every(
        ([i, light, own], k) =>
          lit[k] === i &&
          words[TOLD * i + LIGHT] === light &&
          info[TOLD * i + CHOSEN] === own,
      )
    )
      return;
    for (const i of lit) words[TOLD * i + LIGHT] = info[TOLD * i + CHOSEN] = 0;
    lit = now.map(([i, light, own]) => {
      words[TOLD * i + LIGHT] = light;
      info[TOLD * i + CHOSEN] = own;
      return i;
    });
    queue.writeBuffer(buffers.info, 0, info);
    version++;
  }
  // A district's floor is the one thing that stays when the city has
  // faded into code, and it goes out where a file has been opened.
  function fadeFloors({ fades, symbols }: Scene) {
    if (
      floored?.symbols === symbols &&
      floored.fades.size === fades.size &&
      [...fades].every(([p, fade]) => floored!.fades.get(p) === fade)
    )
      return;
    floored = { fades, symbols };
    const { rows, spans } = mesh.floors,
      background = 1 - 0.83 * symbols;
    let faded = false;
    for (const [p, from, to, [r, g, b]] of spans) {
      const color = rgba(r, g, b, 255 * background * (1 - (fades.get(p) ?? 0)));
      for (let i = from; i < to; i++) {
        const at = i * rows.words + 4;
        faded ||= rows.u[at] !== color;
        rows.u[at] = color;
      }
    }
    // Floors that stay as they are must not count as a change, or a city at
    // rest with a file half open would be drawn anew for ever.
    if (!faded) return;
    queue.writeBuffer(buffers.floors, 0, rows.bytes);
    version++;
  }
  // A warning light stays on its roof while the roof rises or sinks, and while
  // the building comes over from where it stood in the city before.
  function liftBeacons(grow: number) {
    risen = grow;
    const info = mesh.buildings.info,
      rows = new Float32Array(mesh.points.buffer, mesh.points.byteOffset);
    for (const [i, [row, shape]] of mesh.beacons.entries()) {
      const at = TOLD * index.get(shape.p)!,
        was = info[at + WAS],
        [x, y] = lamps[i];
      rows[row * 8] = x + info[at + CAME] * (1 - grow);
      rows[row * 8 + 1] = y + info[at + CAME + 1] * (1 - grow);
      rows[row * 8 + 2] = was + (info[at + TALL] - was) * grow;
    }
    queue.writeBuffer(buffers.points, 0, mesh.points);
    version++;
  }
  // The lanes of a selection, three times over. On the ground each is a line
  // in the selection's colour over a dark bed; the glow around it is its own
  // light, spilt. The more trips share a lane the wider it is and the
  // more light it gives off, so that a trunk burns pale where a single
  // route is a thin line of its colour. The third is the same route drawn
  // faintly over the buildings: most of a street lies behind the houses
  // in front of it.
  const tracks = batch(8),
    trackBuffer = growingBuffer(device, VERTEX);
  let trackRows: GPUBuffer;
  function layRoutes(routes: Scene["routes"]) {
    tracks.clear();
    const all = routes
      .flatMap(([lanes, opacity, place]) =>
        lanes.map((lane) => ({ lane, opacity, place })),
      )
      // The chosen piece of a road is laid over the routes through it.
      .sort(
        (a, b) =>
          Number(a.lane.color === viaColor) - Number(b.lane.color === viaColor),
      );
    // `grow` is how much wider a lane gets with every doubling of its trips,
    // and `tone` a colour in place of its own.
    function stroke(
      width: number,
      grow: number,
      alpha: number,
      tone?: Color | null,
      glows = false,
    ) {
      for (const { lane, opacity, place } of all) {
        const { x, y, a, b, c, d } = place,
          ex = lane.x + lane.len * lane.u,
          ey = lane.y + lane.len * lane.v,
          shared = Math.log2(lane.count);
        tracks.line(
          x + a * lane.x + c * lane.y,
          y + b * lane.x + d * lane.y,
          x + a * ex + c * ey,
          y + b * ex + d * ey,
          width + Math.min(3.6, grow * shared),
          hex(tone ?? lane.color, alpha * opacity),
          glows ? 0.85 * lane.count ** 0.3 - 1 : 0,
        );
      }
    }
    stroke(3.2, 0.42, 0.5, "#070a0e");
    stroke(1.7, 0.42, 0.95, null, true);
    stroke(1.5, 0.25, 0.3);
    lanes = all.length;
    const bytes = tracks.bytes;
    if (
      bytes.length !== laid.length ||
      bytes.some((byte, i) => byte !== laid[i])
    ) {
      laid = bytes.slice();
      trackRows = trackBuffer(laid);
      version++;
    }
  }

  // Tells `globals` the view of a scene, for a picture of `W` by `H` pixels
  // at `r` pixels to a point.
  function look(
    { view, cam, detail, dim, symbols, grow, idle }: Scene,
    W: number,
    H: number,
    r: number,
    time: number,
    veiled: boolean,
  ) {
    const z = view.z,
      k = z * r,
      origin = cam.point(view.x, view.y),
      rise = mesh.tallest * k;
    // The lights of the idle city move on at the same pace on the screen
    // however near the camera stands. Places of every rank come round again
    // after 4096 of them.
    if (drawnAt !== undefined)
      flow =
        (flow + (Math.max(0, time - drawnAt) * 0.034) / z) % (grain * 4096);
    drawnAt = time;
    // The light on the water follows the island.
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const q of mesh.perimeter) {
      const x = cam.a * q.x + cam.c * q.y,
        y = cam.b * q.x + cam.d * q.y;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    // In the order of `Globals`. What the skyline adds is told by `sky.near`.
    const { chart, skyline } = mesh;
    globals.set([
      cam.a * k,
      cam.b * k,
      cam.c * k,
      cam.d * k,
      origin.x * r,
      origin.y * r,
      W,
      H,
      z,
      r,
      time / 1000,
      detail,
      cam.opacity,
      (1 - dim) * 0.7,
      // What brings every depth there is between none and one: from a roof
      // above the window to the foot of a tower below it.
      2 * rise + 8,
      1 / (H + 4 * rise + 16),
      1,
      1 - symbols,
      grow,
      // Only a selection is shown through what stands in front of it.
      veiled ? 1 : 0,
      origin.x * r + ((left + right) / 2) * k,
      origin.y * r + ((top + bottom) / 2) * k + Math.min(54, 7 + 15 * z) * r,
      Math.max(1, (right - left) * k * 0.62),
      Math.max(1, (bottom - top) * k * 0.66),
      flow,
      idle,
      r,
    ]);
    // The size of the chart, for the waves, which are in its units.
    globals.set([chart.w, chart.h], SLOT.spare);
    globals.set([skyline.x, skyline.y, 1 / skyline.w, 1 / skyline.h], SLOT.sky);
  }
  // Whether this is the city the last frame was drawn from: the same view of
  // the same things, with nothing on its way anywhere. The clock, the traffic
  // and how strongly it shows are what moves by itself.
  function unchanged(still: number) {
    let same = drawn === version && !(still > FAINT);
    for (let i = 0; same && i < WORDS; i++)
      same =
        i === SLOT.time ||
        i === SLOT.flow ||
        i === SLOT.idle ||
        globals[i] === last[i];
    if (same) calm++;
    else {
      calm = 0;
      kept = stood = false;
      looks = 0;
      drawn = version;
      last.set(globals);
    }
    return same;
  }

  // Where the buildings a selection has lit stand. Whatever is drawn after
  // this asks the picture whether it is in front of one.
  function drawVeil({ encoder, pictures: p }: Moment) {
    const pass = encoder.beginRenderPass({
      ...depthPass(p.veilDepth),
      colorAttachments: [
        { view: p.veil, loadOp: "clear", storeOp: "store", clearValue: CLEAR },
      ],
    });
    pass.setBindGroup(0, bound.globals);
    drawBuildings(pass, pipes.mask, buildings);
    pass.end();
    drawScreen(encoder, pipes.blocks, p.fromVeil, p.blocks);
    drawScreen(encoder, pipes.around, p.fromBlocks, p.near);
  }
  // The light the city gives off: lit buildings, routes, the lights
  // that travel them and the warning lights, with every other building
  // drawn dark in front of them. Where nothing is lit there is nothing
  // for a building to stand in front of: a warning light is seen over
  // everything.
  function drawLight(moment: Moment) {
    const { encoder, pictures: p, below } = moment;
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: p.light, loadOp: "clear", storeOp: "store", clearValue: CLEAR },
      ],
      depthStencilAttachment: {
        view: p.lightDepth,
        depthClearValue: 1,
        depthLoadOp: "clear",
        depthStoreOp: "discard",
      },
    });
    pass.setBindGroup(0, bound.globals);
    if (lit.length || lanes || below) drawBuildings(pass, pipes.glowing, seen!);
    drawRows(pass, pipes.glowLine, trackRows, [lanes, lanes]);
    drawRows(pass, pipes.glowPoint, moment.heads, [0, below]);
    drawRows(pass, pipes.glowPoint, buffers.points, mesh.ranges.beacons);
    pass.end();
    drawScreen(encoder, pipes.across, p.fromLight, p.blurred);
    drawScreen(encoder, pipes.down, p.fromBlurred, p.light);
  }
  // The city from the ground up, into `to`. `all` of it, or only what stands
  // still: without the water, the lights that move by themselves and
  // the ground of the city before.
  function drawCity(
    moment: Moment,
    to: GPUTextureView,
    all: boolean,
    view = bound.globals,
  ) {
    const { pictures: p, veiled, still, heads, below, count } = moment,
      { ranges } = mesh,
      { lines, trees, points } = buffers,
      group = seen!,
      pass = moment.encoder.beginRenderPass(smoothPass(p, to));
    pass.setBindGroup(0, view);
    // The buildings first, so that nothing is laid under them.
    pass.setStencilReference(BUILT);
    if (veiled) {
      drawBuildings(pass, pipes.shell, group);
      drawBuildings(pass, pipes.shown, group);
    } else drawBuildings(pass, pipes.whole, group);
    drawGround(pass, view, true, all);
    if (all && held && still > FAINT)
      fade(pass, held, p.before[held.turn].bound, still);
    drawRows(pass, pipes.hidden, lines, ranges.bays);
    if (ranges.groves[1]) {
      pass.setBindGroup(1, crowns);
      drawRows(pass, pipes.grove, trees, ranges.groves);
    }
    if (all) {
      drawRows(pass, pipes.covered, points, ranges.glints);
      drawRows(pass, pipes.flow, buffers.flow, moment.traffic);
    }
    drawRows(pass, pipes.hidden, trackRows, [0, 2 * lanes]);
    if (all) drawRows(pass, pipes.covered, heads, [0, below]);
    // What a review says is gone, as the trace of where it stood.
    if (traces) {
      drawBuildings(pass, pipes.traceDepth, group);
      drawBuildings(pass, pipes.trace, group);
    }
    // What stood in front of a lit building, as the trace it has become.
    if (veiled) {
      drawBuildings(pass, pipes.glassDepth, group);
      drawBuildings(pass, pipes.glass, group);
    }
    // Over the buildings once more, fainter: a route and the lights on
    // it can be followed while a tower stands in front of the street.
    drawRows(pass, pipes.line, trackRows, [2 * lanes, lanes]);
    if (all) {
      drawRows(pass, pipes.point, heads, [below, count - below]);
      drawRows(pass, pipes.point, points, ranges.beacons);
    }
    pass.end();
  }
  // A city at rest. What stands still is drawn once, as a picture with
  // nothing behind it, and with it where its buildings stand. Laid over the
  // water it is the city as `drawCity` draws all of it: every layer of it
  // lies over the one before in the same way, whichever are put together
  // first.
  function drawAtRest(moment: Moment) {
    const { encoder, pictures: p, heads, below, count } = moment,
      { ranges } = mesh,
      { points } = buffers;
    if (!kept) {
      kept = true;
      drawCity(moment, p.still, false);
      const pass = encoder.beginRenderPass(depthPass(p.stands));
      pass.setBindGroup(0, bound.globals);
      if (moment.veiled) drawBuildings(pass, pipes.stands, seen!);
      else drawBuildings(pass, pipes.depths, buildings);
      pass.end();
      looks = 1;
    } else if (looks < LOOKS) lookAgain(moment);
    // A frame is then the water, the picture, and the lights that go
    // on by themselves, at one sample a pixel: none of them has an
    // edge of its own to smooth. A light behind a drawn-back building
    // is not dimmed by its trace here, as it is while the city moves.
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: p.city, loadOp: "clear", storeOp: "store", clearValue: CLEAR },
      ],
      depthStencilAttachment: { view: p.stands, depthReadOnly: true },
    });
    pass.setBindGroup(0, bound.globals);
    if (ranges.water[1]) {
      pass.setBindGroup(1, shore!.group);
      drawLand(pass, pipes.calmWater, ranges.water);
    }
    pass.setPipeline(pipes.calmStill);
    pass.setBindGroup(1, p.fromStill);
    pass.draw(3);
    drawRows(pass, pipes.glowPoint, points, ranges.glints);
    drawRows(pass, pipes.calmFlow, buffers.flow, moment.traffic);
    drawRows(pass, pipes.glowPoint, heads, [0, below]);
    drawRows(pass, pipes.calmPoint, heads, [below, count - below]);
    drawRows(pass, pipes.calmPoint, points, ranges.beacons);
    pass.end();
  }
  // Looks at a city at rest once more, from a part of a pixel to the side,
  // and averages the looks: what is smaller than a pixel comes out as it is
  // and not as it happens to fall. This is done once in each of the frames
  // after the first, and a few frames later there is nothing more to draw.
  function lookAgain(moment: Moment) {
    const { encoder, pictures: p } = moment,
      aside = globals.slice();
    // These two steps never come near a place they have been to before, so
    // the looks are spread evenly over the pixel however many there are.
    aside[SLOT.origin] += ((looks * 0.7548777) % 1) - 0.5;
    aside[SLOT.origin + 1] += ((looks * 0.5698403) % 1) - 0.5;
    queue.writeBuffer(views.aside, 0, aside);
    drawCity(moment, p.city, false, bound.aside);
    looks++;
    const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: p.still, loadOp: "load", storeOp: "store" }],
      }),
      share = 1 / looks;
    pass.setPipeline(pipes.another);
    pass.setBindGroup(0, bound.globals);
    pass.setBindGroup(1, p.fromCity);
    pass.setBlendConstant([share, share, share, share]);
    pass.draw(3);
    pass.end();
  }
  // The page: the city with its light over it, or the floors of the districts
  // alone where the city has faded into code.
  function drawPage(encoder: GPUCommandEncoder, p: Pictures, opacity: number) {
    if (opacity > 0 && hazy !== globals[SLOT.air]) {
      hazy = globals[SLOT.air];
      drawScreen(encoder, pipes.haze, p.fromCity, p.haze);
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context!.getCurrentTexture().createView(),
          loadOp: "clear",
          storeOp: "store",
          clearValue: CLEAR,
        },
      ],
    });
    pass.setBindGroup(0, bound.globals);
    if (opacity < 1) drawFloors(pass, pipes.floors);
    if (opacity > 0) {
      pass.setPipeline(pipes.frame);
      pass.setBindGroup(1, p.page);
      pass.draw(3);
    }
    pass.end();
  }

  const heads = batch(8),
    headBuffer = growingBuffer(device, VERTEX);
  // Draws the scene at this moment of the clock, in milliseconds.
  function draw(time: number) {
    if (!scene || lost || !canvas.width || !canvas.height) return;
    // While the city hurries it is drawn at a pixel and a half to the point
    // where the page has two, and laid on the page as large: the names and
    // whatever else is written over it stay as sharp as they are.
    const { cam, w } = scene,
      { opacity } = cam,
      less = hurried ? Math.min(1, (1.5 * w) / canvas.width) : 1,
      W = Math.round(canvas.width * less),
      H = Math.round(canvas.height * less),
      veiled = lit.length > 0 && !scene.marked;
    look(scene, W, H, W / w, time, veiled);
    const shade = sky.follow(globals[SLOT.grow], performance.now());
    sky.near(globals, performance.now());
    queue.writeBuffer(views.globals, 0, globals);
    globals[SLOT.rise] = -0.85;
    queue.writeBuffer(views.mirror, 0, globals);
    globals[SLOT.rise] = 1;

    // The pictures first: a window of another size lets go of the ground
    // before, and what is asked of it after that finds it gone.
    const p = sized(W, H),
      still = strength(performance.now()),
      same = unchanged(still),
      resting = calm >= CALM,
      named = !!writing && page.width > 0 && !!scene.names.count;

    const encoder = device.createCommandEncoder();
    // The skyline first, where it has moved on: the city is drawn under it.
    if (shade) drawScreen(encoder, pipes.between, shade, sky.sheet, above);
    if (opacity > 0) {
      heads.clear();
      const below = lights(heads, scene.trips, time);
      const moment: Moment = {
        encoder,
        pictures: p,
        veiled,
        still,
        heads: headBuffer(heads.bytes),
        count: heads.count,
        below,
        traffic: [0, scene.idle > 0 ? mesh.flow.byteLength / strides.flow : 0],
      };
      // The lit buildings stand where they stood while the city is at rest.
      if (veiled && !(resting && kept)) drawVeil(moment);
      drawLight(moment);
      if (resting) drawAtRest(moment);
      else drawCity(moment, p.city, true);
      // How near every building stands, for the names.
      if (named && !(resting && stood)) {
        stood = resting;
        const pass = encoder.beginRenderPass(depthPass(p.standing));
        pass.setBindGroup(0, bound.globals);
        drawBuildings(pass, pipes.depths, buildings);
        pass.end();
      }
    }
    drawPage(encoder, p, opacity);
    if (page.width)
      writeNames?.(
        encoder,
        bound.page,
        named ? scene.names : null,
        globals,
        p.standing,
        same,
        w,
      );
    queue.submit([encoder.finish()]);
  }
  return {
    frame,
    draw,
    hold,
    // Whether more frames are wanted: the ground before is still to be
    // seen, or the picture of a city at rest is not yet finished.
    get fading() {
      return (
        !!held ||
        sky.arriving ||
        (!hurried &&
          globals[SLOT.opacity] > 0 &&
          looks < LOOKS &&
          calm < 4 * LOOKS)
      );
    },
    // The city changes faster than anyone can look at it: what nobody
    // could see of it is left out until it does not.
    hurry(on: boolean) {
      if (hurried === on) return;
      hurried = on;
      sky.hurry(on);
      version++;
    },
    // Whether the names are drawn here.
    names: !!writing,
    // Puts another city in the place of this one: the same repository at
    // another commit. `was` is what each of its buildings stood at in the
    // city before, nothing if it was not there. `same` says that the island
    // is the same, and its chart is kept. `from` is how far from its place
    // each building stood there, east and south by turns: it comes over from
    // there as it rises. `ready` is its mesh (cityMesh), where that has been
    // made beforehand.
    replace(
      next: Model,
      list: Building[],
      was?: ArrayLike<number>,
      same = false,
      from?: ArrayLike<number> | null,
      ready?: CityMesh,
    ) {
      model = next;
      if (!same) {
        shore?.destroy();
        shore = null;
      }
      scene = null;
      build(list, was, from, ready);
    },
    // The buildings as they are, on their way from the heights `was` to
    // the heights `tall` over the frames that follow: the GPU is told the
    // two heights of each and nothing is made again.
    // `left` is how much of its way from another place each building
    // still has to come: it goes on from there. `from` is told where that
    // place is not known here yet, as `replace` has it.
    stand(
      was: number[],
      tall: number[],
      left = 0,
      from?: ArrayLike<number> | null,
    ) {
      origin = from ?? origin;
      const info = mesh.buildings.info,
        far = left > 0 ? origin : null;
      for (let i = 0; i < tall.length; i++) {
        const at = TOLD * i;
        info[at + WAS] = was[i];
        info[at + TALL] = tall[i];
        info[at + CAME] = far ? far[2 * i] * left : 0;
        info[at + CAME + 1] = far ? far[2 * i + 1] * left : 0;
        mesh.tallest = Math.max(mesh.tallest, was[i], tall[i]);
      }
      queue.writeBuffer(buffers.info, 0, info);
      version++;
      risen = undefined;
      sky.stand();
    },
    // Comes true when the device is lost without having been given up.
    departed,
    destroy() {
      lost = true;
      sky.destroy();
      device.destroy();
    },
  };
}
