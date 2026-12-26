import type { CityMesh } from "./cityMesh.ts";
import type { CityBuffers, Kit } from "./cityPipes.ts";
import { MASK, SHEET, workbench } from "./cityPipes.ts";
import { SLOT } from "./cityShaders.ts";

// What the water is drawn from: a chart that says how near the land is to
// every point of the water, and a sheet with the waves of the open sea. The
// land does not move, so both are made once for an island, and a frame only
// reads them.
export interface Shore {
  group: GPUBindGroup;
  destroy(): void;
}

// `view` is the buffer through which the shaders are told each step.
export function cityShore(
  kit: Kit,
  view: GPUBuffer,
  { chart, ranges }: CityMesh,
  buffers: CityBuffers,
): Shore {
  const { device, pipes, bind } = kit,
    { told, stage, redraw, lookDown, spread } = workbench(
      kit,
      view,
      kit.given(view),
    ),
    both = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
  const sheet = (format: GPUTextureFormat = MASK) =>
    device.createTexture({
      size: [chart.columns, chart.rows],
      format,
      usage: both,
    });
  const work = [sheet(), sheet(), sheet()],
    [wide, half, beach] = work.map((t) => t.createView()),
    done = sheet("rg8unorm");
  lookDown(chart);
  // Everything lies flat, in the middle of the range of depths.
  told.set([1, 0.5], SLOT.depth);
  stage({ view: wide }, (pass) => {
    const [from, count] = ranges.shelf;
    if (!count) return;
    pass.setPipeline(pipes.land);
    pass.setVertexBuffer(0, buffers.ground);
    pass.setIndexBuffer(buffers.groundIndex, "uint32");
    pass.drawIndexed(count, 1, from);
  });
  // Each time by a longer stride. After two rounds the land has spread the
  // width of a beach, which is kept in a picture of its own; after four, the
  // width of the shelf the island stands on.
  spread(wide, half, wide, 1);
  spread(wide, half, beach, 2);
  spread(beach, half, wide, 4);
  spread(wide, half, wide, 7);
  stage(
    { view: done.createView() },
    redraw(pipes.pair, bind("pair", beach, wide)),
  );
  // The GPU still has to draw all this when the function returns, so the
  // pictures it is made from are given up only once it has.
  device.queue.onSubmittedWorkDone().then(() => {
    for (const t of work) t.destroy();
  });
  // The surface of the sea: one sheet of waves that repeats, drawn once at
  // every size down to a single pixel, each size without the waves too
  // short for it.
  const size = 256,
    levels = 1 + Math.log2(size),
    sea = device.createTexture({
      size: [size, size],
      format: SHEET,
      mipLevelCount: levels,
      usage: both,
    });
  for (let level = 0; level < levels; level++) {
    told.set([size >> level, size >> level], SLOT.size);
    stage(
      { view: sea.createView({ baseMipLevel: level, mipLevelCount: 1 }) },
      (pass) => {
        pass.setPipeline(pipes.sea);
        pass.draw(3);
      },
    );
  }
  const rolling = device.createSampler({
    addressModeU: "repeat",
    addressModeV: "repeat",
    magFilter: "linear",
    minFilter: "linear",
    mipmapFilter: "linear",
  });
  return {
    group: bind("water", done.createView(), sea.createView(), rolling),
    destroy() {
      done.destroy();
      sea.destroy();
    },
  };
}
