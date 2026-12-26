import type { Scene } from "./mapRender.ts";
import type { Kit } from "./cityPipes.ts";
import { SHEET, growingBuffer } from "./cityPipes.ts";
import { SLOT } from "./cityShaders.ts";

const NOTHING = new Uint8Array(0);
const alike = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

// The names of the city, drawn by the GPU on a canvas of their own that lies
// over everything else on the map. The letters are painted by the browser on
// a sheet (nameSprites.ts), of which the GPU keeps a copy. `view` is the
// buffer through which the shaders are told the size of that canvas.
export function cityNames(
  { device, pipes, bind }: Kit,
  page: HTMLCanvasElement,
  context: GPUCanvasContext,
  view: GPUBuffer,
) {
  const rows = growingBuffer(device, GPUBufferUsage.VERTEX);
  // The copy, and the sheet it is a copy of. A city that takes the place of
  // another goes on with the sheet of that one, and so does the copy.
  let copy: GPUTexture | undefined,
    source: HTMLCanvasElement | undefined,
    // Whether the copy has changed since the frame before.
    inked = false,
    // The copy together with the depths the names are weighed against.
    lettered: {
      copy: GPUTexture;
      standing: GPUTextureView;
      group: GPUBindGroup;
    } | null = null,
    // The names as they were last written on the page, and its size.
    written: { width: number; height: number; names: Uint8Array } | null = null;
  // Brings the copy up to date with what was painted on the sheet since.
  function letters({ sheet, fresh }: Scene["names"]) {
    if (!sheet) return null;
    if (!copy || source !== sheet || copy.width !== sheet.width) {
      copy?.destroy();
      source = sheet;
      copy = device.createTexture({
        size: [sheet.width, sheet.height],
        format: SHEET,
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      lettered = null;
      inked = true;
      // All of it is copied, so what was fresh on it no longer is.
      fresh!();
      device.queue.copyExternalImageToTexture(
        { source: sheet },
        { texture: copy, premultipliedAlpha: true },
        [sheet.width, sheet.height],
      );
    }
    const part = fresh!();
    if (part) {
      inked = true;
      device.queue.copyExternalImageToTexture(
        { source: sheet, origin: [part.x, part.y] },
        { texture: copy, origin: [part.x, part.y], premultipliedAlpha: true },
        [part.w, part.h],
      );
    }
    return copy;
  }
  // Writes the names of a frame, or none. `globals` is what the shaders were
  // told of the city, and is told the size of the page here: nobody reads it
  // after this in a frame. `same` says that the view and the city are those
  // of the frame before: the page is then left as it is if the names are the
  // same as well. `w` is the width of the map in points.
  return function write(
    encoder: GPUCommandEncoder,
    group: GPUBindGroup,
    names: Scene["names"] | null,
    globals: Float32Array,
    standing: GPUTextureView,
    same: boolean,
    w: number,
  ) {
    const { width, height } = page;
    inked = false;
    const from = names && letters(names),
      bytes = from ? names.bytes : NOTHING;
    if (
      same &&
      !inked &&
      written &&
      written.width === width &&
      written.height === height &&
      alike(bytes, written.names)
    )
      return;
    written = { width, height, names: bytes.slice() };
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context.getCurrentTexture().createView(),
          loadOp: "clear",
          storeOp: "store",
          clearValue: [0, 0, 0, 0],
        },
      ],
    });
    if (names && from) {
      globals[SLOT.size] = width;
      globals[SLOT.size + 1] = height;
      globals[SLOT.px] = width / w;
      device.queue.writeBuffer(view, 0, globals);
      if (lettered?.copy !== from || lettered.standing !== standing)
        lettered = {
          copy: from,
          standing,
          group: bind("names", from.createView(), standing),
        };
      pass.setBindGroup(0, group);
      pass.setBindGroup(1, lettered.group);
      pass.setPipeline(pipes.name);
      pass.setVertexBuffer(0, rows(bytes));
      pass.draw(6, names.count);
    }
    pass.end();
  };
}
