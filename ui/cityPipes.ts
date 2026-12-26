import type { CityMesh } from "./cityMesh.ts";
import { SLOT, WORDS, shaders } from "./cityShaders.ts";

// How the GPU is told to draw the city: the kinds of pictures there are, how
// the rows of a buffer are read, and one pipeline for each way of drawing
// into each kind of picture. All of it is made once for a device and holds
// for every city drawn on it. What is drawn with it, and in what order, is
// told in cityGpu.ts.

// How many samples a pixel has where edges are smoothed.
export const SAMPLES = 4;
// The formats of the pictures. A colour may be brighter than a screen can
// show, as light adds up in it.
export const COLOR = "rgba16float",
  // How much of the lit buildings lies near a block of pixels.
  NEAR = "r16float",
  // A sheet with up to four things told beside each other.
  SHEET = "rgba8unorm",
  // A sheet that tells one thing.
  MASK = "r8unorm",
  // The depth of the city, with the marks of what stands or flows there.
  DEPTH = "depth24plus-stencil8",
  // Depth alone.
  FLAT = "depth24plus";
// The mark of a pixel on which a building stands. The seven bits below it
// count what has been laid on open water there.
export const BUILT = 0x80;
const WATER_MARKS = 0x7f;

const over: GPUBlendState = {
  color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
  alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
};
// Of what is drawn over one place, the greater is kept.
const highest: GPUBlendState = {
  color: { operation: "max", srcFactor: "one", dstFactor: "one" },
  alpha: { operation: "max", srcFactor: "one", dstFactor: "one" },
};
// One picture gives way to another by as much as the pass says.
const mixed: GPUBlendState = {
  color: { srcFactor: "constant", dstFactor: "one-minus-constant" },
  alpha: { srcFactor: "constant", dstFactor: "one-minus-constant" },
};
// Light adds up.
const added: GPUBlendState = {
  color: { srcFactor: "one", dstFactor: "one" },
  alpha: { srcFactor: "one", dstFactor: "one" },
};

// The kinds of rows a buffer holds, by what is drawn from them, and where in
// a row each value lies. The rows are written in cityMesh.ts, and the
// shaders take the values in this order.
type Kind = keyof typeof strides;
const layouts: Record<Kind, [offset: number, format: GPUVertexFormat][]> = {
  building: [
    [0, "float32x2"],
    [8, "float32x2"],
    [16, "float32x2"],
    [24, "unorm8x4"],
    [28, "uint32"],
    [32, "snorm16x2"],
  ],
  ground: [
    [0, "float32x2"],
    [8, "float32x2"],
    [16, "unorm8x4"],
    [20, "uint32"],
  ],
  line: [
    [0, "float32x2"],
    [8, "float32x2"],
    [16, "float32x2"],
    [24, "unorm8x4"],
    [28, "uint8x4"],
  ],
  tree: [
    [0, "float32x2"],
    [8, "float32x2"],
  ],
  point: [
    [0, "float32x3"],
    [12, "float32x2"],
    [20, "unorm8x4"],
    [24, "unorm8x4"],
    [28, "uint8x4"],
  ],
  flow: [
    [0, "float32x2"],
    [8, "float32x2"],
    [16, "float32x4"],
    [32, "float32x3"],
  ],
  name: [
    [0, "float32x4"],
    [16, "float32x4"],
    [32, "float32x4"],
  ],
};
// How many bytes a row takes.
export const strides = {
  building: 36,
  ground: 24,
  line: 32,
  tree: 16,
  point: 32,
  flow: 44,
  name: 48,
};

interface Stencil {
  compare: GPUCompareFunction;
  passOp: GPUStencilOperation;
  // Which bits of the mark are compared and which are written: all of them
  // where nothing is said.
  read?: number;
  write?: number;
}
// What a pipeline is told besides the view.
type Group =
  | "buildings"
  | "seen"
  | "picture"
  | "pair"
  | "water"
  | "page"
  | "before"
  | "names";
// How the depth of what is drawn is held against what is there: "over" ignores
// it, "behind" is hidden by what is nearer, "solid" hides what is farther, and
// "same" is drawn only where the depth is its own.
const compared = {
  over: "always",
  behind: "less-equal",
  solid: "less",
  same: "equal",
} as const;
// One way of drawing into one kind of picture (`pipeline`).
interface Drawing {
  vertex: string;
  fragment?: string;
  buffer?: Kind;
  instanced?: boolean;
  group?: Group;
  target?: GPUTextureFormat | null;
  samples?: number;
  depth?: "none" | keyof typeof compared;
  depthFormat?: GPUTextureFormat;
  blend?: GPUBlendState | null;
  stencil?: Stencil;
  write?: boolean;
  parts?: number;
  cull?: GPUCullMode;
}

// What drawing takes besides the city itself, handed to every part that
// draws: the chart of the shore (cityShore.ts), the skyline (citySky.ts) and
// the frames (cityGpu.ts).
export interface Kit {
  device: GPUDevice;
  pipes: Pipes["pipes"];
  bind(
    layout: keyof Pipes["groups"],
    ...resources: GPUBindingResource[]
  ): GPUBindGroup;
  // The group every pipeline is given: a view, and the two sheets of the
  // skyline, which are empty where they are left out.
  given(
    view: GPUBuffer,
    sky?: GPUTextureView,
    close?: GPUTextureView,
  ): GPUBindGroup;
}
// The city that is drawn, as the GPU has it.
export interface CityBuffers {
  ground: GPUBuffer;
  groundIndex: GPUBuffer;
  lines: GPUBuffer;
  trees: GPUBuffer;
  points: GPUBuffer;
  buildings: GPUBuffer;
  buildingIndex: GPUBuffer;
  floors: GPUBuffer;
  floorIndex: GPUBuffer;
  flow: GPUBuffer;
  // What is told of each building, eight words to a building.
  info: GPUBuffer;
}
// A buffer for what is written again and again, made larger when it is full.
export function growingBuffer(device: GPUDevice, usage: number) {
  let made: GPUBuffer | undefined,
    size = 0;
  return (data: GPUAllowSharedBufferSource) => {
    if (!made || data.byteLength > size) {
      made?.destroy();
      size = Math.max(4096, 2 * data.byteLength);
      made = device.createBuffer({
        size,
        usage: usage | GPUBufferUsage.COPY_DST,
      });
    }
    if (data.byteLength) device.queue.writeBuffer(made, 0, data);
    return made;
  };
}
type Encode = (pass: GPURenderPassEncoder) => void;
// Where the sheets are made that a frame only reads: the chart of the shore
// (cityShore.ts) and the skyline (citySky.ts). Every picture is drawn without
// depth, and `view` is the buffer in `group` through which the shaders are told
// each step (`told`).
export function workbench(
  { device, pipes, bind }: Kit,
  view: GPUBuffer,
  group: GPUBindGroup,
) {
  const told = new Float32Array(WORDS),
    tell = () => device.queue.writeBuffer(view, 0, told);
  // Draws one picture and sends it to the GPU at once: the GPU reads `view` when
  // it works and not when it is told to, so each picture is sent off before the
  // next is told its stride. The picture is cleared first where `target` does
  // not say otherwise.
  function stage(
    target: Partial<GPURenderPassColorAttachment> & { view: GPUTextureView },
    body: Encode,
    stride = [0, 0],
  ) {
    told.set(stride, SLOT.spare);
    tell();
    const encoder = device.createCommandEncoder(),
      pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            loadOp: "clear",
            storeOp: "store",
            clearValue: [0, 0, 0, 0],
            ...target,
          },
        ],
      });
    pass.setBindGroup(0, group);
    body(pass);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
  // Draws a picture from others, pixel by pixel.
  const redraw =
    (pipe: GPURenderPipeline, from: GPUBindGroup): Encode =>
    (pass) => {
      pass.setPipeline(pipe);
      pass.setBindGroup(1, from);
      pass.draw(3);
    };
  return {
    told,
    tell,
    stage,
    redraw,
    // The camera looks straight down at the sheet, a cell to a pixel.
    lookDown({ x, y, w, h, columns, rows }: CityMesh["chart"]) {
      told.set([columns / w, 0, 0, rows / h]);
      told.set(
        [(-x * columns) / w, (-y * rows) / h, columns, rows, 1, 1],
        SLOT.origin,
      );
    },
    // Spreads a picture across onto `half` and then down onto `to`, by a stride
    // in cells.
    spread(
      from: GPUTextureView,
      half: GPUTextureView,
      to: GPUTextureView,
      stride: number,
    ) {
      const step = (from: GPUTextureView, to: GPUTextureView, way: number[]) =>
        stage({ view: to }, redraw(pipes.spread, bind("picture", from)), way);
      step(from, half, [stride / told[SLOT.size], 0]);
      step(half, to, [0, stride / told[SLOT.size + 1]]);
    },
  };
}
export type Pipes = ReturnType<typeof cityPipes>;

// `format` is that of the page.
export function cityPipes(device: GPUDevice, format: GPUTextureFormat) {
  const module = device.createShaderModule({ code: shaders });
  const { VERTEX, FRAGMENT } = GPUShaderStage;
  const layout = (...entries: Omit<GPUBindGroupLayoutEntry, "binding">[]) =>
    device.createBindGroupLayout({
      entries: entries.map((entry, binding) => ({ binding, ...entry })),
    });
  const both = VERTEX | FRAGMENT,
    storage: Omit<GPUBindGroupLayoutEntry, "binding"> = {
      visibility: VERTEX,
      buffer: { type: "read-only-storage" },
    },
    picture = { visibility: FRAGMENT, texture: {} },
    depths = {
      visibility: FRAGMENT,
      texture: { sampleType: "depth" },
    } as const;
  const groups = {
    // What every pipeline is told: the view, the two sheets of the skyline of
    // the city, and between them how every picture is read.
    globals: layout(
      { visibility: both, buffer: {} },
      { visibility: both, texture: {} },
      { visibility: both, sampler: {} },
      { visibility: both, texture: {} },
    ),
    buildings: layout(storage),
    // The buildings with the picture of those a selection has lit.
    seen: layout(storage, picture, depths, picture),
    picture: layout(picture),
    pair: layout(picture, picture),
    // The chart of the shore and the sheet of the sea, which repeats.
    water: layout(picture, picture, { visibility: FRAGMENT, sampler: {} }),
    page: layout(picture, picture, picture),
    before: layout(picture, { visibility: FRAGMENT, buffer: {} }),
    names: layout({ visibility: both, texture: {} }, depths),
  };
  // One pipeline for each way of drawing into each kind of picture.
  // `depth` says how it stands to what is already there (`compared`), or
  // "none" for a picture without depth. A pipeline with no fragment only leaves
  // its depth, and one that does not `write` leaves its depth and no colour.
  //
  // A pixel of the city's picture carries a mark besides. Its high bit
  // says that a building stands there (BUILT), and the rest count what
  // the water has had laid on it. The buildings are drawn first and leave
  // the bit; the ground is drawn after them and only where the bit is not
  // (`open`), so that the land, the roads and the water under a building
  // are never worked out. What is seen is what it would be if the ground
  // were laid first and built over.
  function pipeline({
    vertex,
    fragment,
    buffer,
    instanced = false,
    group,
    target = COLOR,
    samples = SAMPLES,
    depth = "over",
    depthFormat = DEPTH,
    blend = over,
    stencil,
    write = true,
    // Which parts of the colour are written, where it is not all of them.
    parts = GPUColorWrite.ALL,
    // The side of a face that is not drawn.
    cull = "none",
  }: Drawing) {
    const marks = stencil && {
      compare: stencil.compare,
      passOp: stencil.passOp,
    };
    return device.createRenderPipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: group
          ? [groups.globals, groups[group]]
          : [groups.globals],
      }),
      vertex: {
        module,
        entryPoint: vertex,
        buffers: buffer
          ? [
              {
                arrayStride: strides[buffer],
                stepMode: instanced ? "instance" : "vertex",
                attributes: layouts[buffer].map(([offset, format], i) => ({
                  shaderLocation: i,
                  offset,
                  format,
                })),
              },
            ]
          : [],
      },
      fragment: fragment
        ? {
            module,
            entryPoint: fragment,
            // A fragment with no target only says where there is none.
            targets: target
              ? [
                  {
                    format: target,
                    blend: blend ?? undefined,
                    writeMask: write ? parts : 0,
                  },
                ]
              : [],
          }
        : undefined,
      primitive: { topology: "triangle-list", cullMode: cull },
      multisample: { count: samples },
      depthStencil:
        depth === "none"
          ? undefined
          : {
              format: depthFormat,
              depthWriteEnabled: depth === "solid",
              depthCompare: compared[depth],
              ...(marks && {
                stencilFront: marks,
                stencilBack: marks,
                stencilReadMask: stencil?.read ?? 0xff,
                stencilWriteMask: stencil?.write ?? 0xff,
              }),
            },
    });
  }
  // A picture of the buildings with one sample a pixel and no marks.
  const small: Pick<Drawing, "samples" | "depthFormat"> = {
    samples: 1,
    depthFormat: FLAT,
  };
  // How the marks are used: to draw only where no building stands, to do that
  // and say whether there is water now, and to say that a building stands
  // there. What is written is the number the pass has set at the time.
  const open: Stencil = { compare: "equal", passOp: "keep", read: BUILT },
    marked: Stencil = {
      compare: "equal",
      passOp: "replace",
      read: BUILT,
      write: WATER_MARKS,
    },
    built: Stencil = { compare: "always", passOp: "replace", write: BUILT };
  const line: Drawing = {
      vertex: "lineVertex",
      fragment: "lineFragment",
      buffer: "line",
      instanced: true,
    },
    point: Drawing = {
      vertex: "pointVertex",
      fragment: "pointFragment",
      buffer: "point",
      instanced: true,
    },
    ground: Drawing = {
      vertex: "groundVertex",
      fragment: "groundFragment",
      buffer: "ground",
    },
    building: Drawing = {
      vertex: "buildingVertex",
      buffer: "building",
      group: "buildings",
      // A wall that is turned away stands behind its own building. The
      // map runs down the screen, so what faces the camera is wound the
      // way the GPU calls the back.
      cull: "front",
    },
    standing: Drawing = {
      ...building,
      group: "seen",
      depth: "solid",
      blend: null,
    },
    tree: Drawing = {
      vertex: "treeVertex",
      fragment: "treeFragment",
      buffer: "tree",
      instanced: true,
      group: "picture",
    },
    screen: Drawing = {
      vertex: "screenVertex",
      group: "picture",
      samples: 1,
      depth: "none",
    };
  const pipes = {
    ground: pipeline({ ...ground, stencil: open }),
    // The light of the land, over what has been laid on it: where there
    // is neither a building nor water. What is there takes a little of
    // the lamp's colour and is then as bright as its light says.
    light: pipeline({
      vertex: "lightVertex",
      fragment: "lightFragment",
      stencil: { compare: "equal", passOp: "keep" },
      blend: {
        color: { srcFactor: "src-alpha", dstFactor: "src" },
        alpha: { srcFactor: "zero", dstFactor: "one" },
      },
    }),
    // Water marks the pixels it fills, and the land laid over it afterwards
    // clears them: what is left marked is open water.
    // Nothing shows through the land or the water: neither is mixed with
    // what was painted there before.
    marking: pipeline({ ...ground, blend: null, stencil: marked }),
    floors: pipeline({
      ...ground,
      fragment: "floorFragment",
      target: format,
      samples: 1,
      depth: "none",
    }),
    // Water is marked as it is drawn, and reads the chart of the island for
    // how near the land is.
    water: pipeline({
      ...ground,
      fragment: "waterFragment",
      group: "water",
      blend: null,
      stencil: marked,
    }),
    // The mark of the water without the water: where a picture is made of
    // everything but the sea.
    waterMark: pipeline({ ...ground, write: false, stencil: marked }),
    // The chart: the land, spread, and two spreads side by side.
    land: pipeline({
      ...ground,
      fragment: "landFragment",
      target: MASK,
      samples: 1,
      depth: "none",
      blend: null,
    }),
    // The sheet of the sea, at one of its sizes.
    sea: pipeline({
      vertex: "screenVertex",
      fragment: "seaFragment",
      samples: 1,
      depth: "none",
      blend: null,
      target: SHEET,
    }),
    spread: pipeline({
      ...screen,
      fragment: "spread",
      blend: null,
      target: MASK,
    }),
    pair: pipeline({
      ...screen,
      group: "pair",
      fragment: "pair",
      blend: null,
      target: "rg8unorm",
    }),
    // The skyline: everything that stands, from above, as high as it is.
    skyline: pipeline({
      ...building,
      vertex: "skylineVertex",
      fragment: "skylineFragment",
      cull: "none",
      target: MASK,
      depth: "none",
      blend: highest,
    }),
    crowns: pipeline({
      vertex: "crownVertex",
      fragment: "crownFragment",
      buffer: "tree",
      instanced: true,
      target: MASK,
      depth: "none",
      blend: highest,
    }),
    // On the close sheet, what stands within a step of a place, beside those.
    inAlpha: pipeline({
      ...screen,
      fragment: "inAlpha",
      target: SHEET,
      blend: null,
      parts: GPUColorWrite.ALPHA,
    }),
    // One more look at a city at rest, mixed into those there are.
    another: pipeline({
      ...screen,
      fragment: "standingStill",
      blend: mixed,
    }),
    // The skyline's two spreads side by side, and the light of the lamps
    // (`pools`) beside them.
    paired: pipeline({
      ...screen,
      group: "pair",
      fragment: "pair",
      blend: null,
      target: SHEET,
    }),
    // The skyline that is shown, on its way from one city to the next.
    between: pipeline({
      ...screen,
      group: "pair",
      fragment: "between",
      blend: null,
      target: SHEET,
    }),
    pools: pipeline({
      vertex: "poolVertex",
      fragment: "poolFragment",
      buffer: "point",
      instanced: true,
      target: SHEET,
      samples: 1,
      depth: "none",
      blend: added,
      parts: GPUColorWrite.BLUE,
    }),
    line: pipeline(line),
    // A line or a light on the ground, where no building stands on it.
    road: pipeline({ ...line, stencil: open }),
    lamp: pipeline({ ...point, stencil: open }),
    // The routes of a selection and the lines on the lots, which the buildings
    // in front of them hide.
    hidden: pipeline({ ...line, depth: "behind" }),
    bridge: pipeline({
      ...line,
      vertex: "bridgeVertex",
      fragment: "bridgeFragment",
      stencil: open,
    }),
    tree: pipeline({ ...tree, stencil: open }),
    // Trees on the lots, which the buildings in front of them hide.
    grove: pipeline({ ...tree, depth: "behind" }),
    // Where the buildings a selection has lit stand, and how near.
    mask: pipeline({
      ...building,
      ...small,
      vertex: "litVertex",
      fragment: "buildingMask",
      target: MASK,
      depth: "solid",
      blend: null,
    }),
    // The same picture made small and spread (`veilBlocks`, `veilAround`).
    blocks: pipeline({
      ...screen,
      fragment: "veilBlocks",
      blend: null,
      target: NEAR,
    }),
    around: pipeline({
      ...screen,
      fragment: "veilAround",
      blend: null,
      target: NEAR,
    }),
    // How near every building stands, for the names written on them.
    depths: pipeline({ ...building, ...small, depth: "solid" }),
    whole: pipeline({
      ...standing,
      fragment: "buildingWhole",
      stencil: built,
    }),
    // The same in two steps, where a selection has drawn buildings back:
    // where the rest stand, and then their colour where the depth is
    // their own.
    shell: pipeline({
      ...standing,
      fragment: "buildingSolid",
      write: false,
      stencil: built,
    }),
    shown: pipeline({
      ...standing,
      fragment: "buildingWhole",
      depth: "same",
    }),
    // A building drawn back is one trace over the scene, whatever of its
    // own lies behind its nearest face: the depth of that face first, and
    // then its colour where the depth is its own. Both are a hair behind
    // where the building stands, so that the faces of the city that was
    // not drawn back are not asked about at all.
    glassDepth: pipeline({
      ...standing,
      vertex: "glassVertex",
      fragment: "buildingBack",
      write: false,
    }),
    glass: pipeline({
      ...standing,
      vertex: "glassVertex",
      fragment: "buildingGlass",
      depth: "same",
      blend: over,
    }),
    // The trace of a building whose file a review says is gone, in the
    // same two steps.
    traceDepth: pipeline({
      ...standing,
      vertex: "traceVertex",
      fragment: "buildingTrace",
      write: false,
    }),
    trace: pipeline({
      ...standing,
      vertex: "traceVertex",
      fragment: "buildingTrace",
      depth: "behind",
      blend: over,
    }),
    // Each pixel of open water takes one image and no second over it.
    mirror: pipeline({
      ...building,
      fragment: "buildingMirror",
      cull: "none",
      stencil: {
        compare: "equal",
        passOp: "increment-clamp",
        write: WATER_MARKS,
      },
    }),
    point: pipeline(point),
    covered: pipeline({ ...point, depth: "behind" }),
    flow: pipeline({
      ...point,
      vertex: "flowVertex",
      buffer: "flow",
      depth: "behind",
    }),
    // The light that spills from what a selection has lit, on a picture of a
    // quarter of the size.
    glowing: pipeline({ ...standing, ...small, fragment: "buildingGlow" }),
    glowLine: pipeline({ ...line, ...small, depth: "behind" }),
    glowPoint: pipeline({ ...point, ...small, depth: "behind" }),
    // A city at rest, one sample a pixel: where its buildings stand, the
    // water under the picture kept of it, the picture, and the lights that
    // move over it. A light that a building hides is a `glowPoint`.
    stands: pipeline({
      ...standing,
      ...small,
      fragment: "buildingStands",
      target: null,
    }),
    calmWater: pipeline({
      ...ground,
      ...small,
      fragment: "waterFragment",
      group: "water",
      blend: null,
    }),
    calmStill: pipeline({
      ...screen,
      fragment: "standingStill",
      depth: "over",
      depthFormat: FLAT,
    }),
    calmFlow: pipeline({
      ...point,
      ...small,
      vertex: "flowVertex",
      buffer: "flow",
      depth: "behind",
    }),
    calmPoint: pipeline({ ...point, ...small }),
    // The ground of the city before over the ground of this one, as
    // strong as the pass says: the one fades into the other, and where
    // one of them has no ground the sea shows through by as much.
    before: pipeline({
      vertex: "screenVertex",
      fragment: "groundBefore",
      group: "before",
      blend: mixed,
      stencil: open,
    }),
    // That light spread, one way and then the other.
    across: pipeline({ ...screen, fragment: "blurAcross", blend: null }),
    down: pipeline({ ...screen, fragment: "blurDown", blend: null }),
    haze: pipeline({ ...screen, fragment: "hazeFragment", blend: null }),
    frame: pipeline({
      ...screen,
      fragment: "frameFragment",
      group: "page",
      target: format,
    }),
    name: pipeline({
      vertex: "nameVertex",
      fragment: "nameFragment",
      buffer: "name",
      instanced: true,
      group: "names",
      target: format,
      samples: 1,
      depth: "none",
    }),
  };

  // The tools that look into a frame, and the errors of the GPU, call each
  // pipeline by its name.
  for (const [name, pipe] of Object.entries(pipes)) pipe.label = name;
  return { groups, pipes };
}
