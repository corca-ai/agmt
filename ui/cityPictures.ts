import type { Kit } from "./cityPipes.ts";
import { COLOR, DEPTH, FLAT, MASK, NEAR, SAMPLES } from "./cityPipes.ts";

// The pictures a frame is made of, for one size of the window. `was` tells
// the shaders where a picture of the ground before lies in this view.
export function framePictures(
  { device, bind }: Kit,
  width: number,
  height: number,
  was: GPUBuffer,
) {
  const { RENDER_ATTACHMENT, TEXTURE_BINDING } = GPUTextureUsage,
    read = RENDER_ATTACHMENT | TEXTURE_BINDING,
    // What is done with by the end of its pass need not leave the GPU's own
    // tiles, nor be given any memory, where a browser can be told so.
    brief = RENDER_ATTACHMENT | (GPUTextureUsage.TRANSIENT_ATTACHMENT ?? 0);
  const textures: GPUTexture[] = [];
  function texture(
    format: GPUTextureFormat,
    usage: number,
    { small = false, sampleCount = 1 } = {},
  ) {
    const made = device.createTexture({
      size: small
        ? [Math.ceil(width / 4), Math.ceil(height / 4)]
        : [width, height],
      format,
      sampleCount,
      usage,
    });
    textures.push(made);
    return made.createView();
  }
  const small = true,
    // The city while its edges are not yet smoothed.
    many = texture(COLOR, brief, { sampleCount: SAMPLES }),
    depth = texture(DEPTH, brief, { sampleCount: SAMPLES }),
    // The city, before light is brought into the range of a screen.
    city = texture(COLOR, read),
    // The light the city gives off, and that light on its way to be blurred.
    light = texture(COLOR, read, { small }),
    lightDepth = texture(FLAT, brief, { small }),
    blurred = texture(COLOR, read, { small }),
    // Where the buildings a selection has lit stand, and how near.
    veil = texture(MASK, read),
    veilDepth = texture(FLAT, read),
    // How near every building stands, for the names.
    standing = texture(FLAT, read),
    // The ground of the city before. There are two, so that one can be drawn
    // while the other still fades into it.
    before = [texture(COLOR, read), texture(COLOR, read)],
    // What stands still in a city at rest, and where its buildings stand.
    still = texture(COLOR, read),
    stands = texture(FLAT, RENDER_ATTACHMENT),
    // The lit buildings made small, and spread.
    blocks = texture(NEAR, read, { small }),
    near = texture(NEAR, read, { small }),
    // The night that lies over the page.
    haze = texture(COLOR, read, { small });
  return {
    width,
    height,
    many,
    depth,
    city,
    light,
    lightDepth,
    blurred,
    veil,
    veilDepth,
    standing,
    still,
    stands,
    blocks,
    near,
    haze,
    before: before.map((view) => ({
      view,
      bound: bind("before", view, { buffer: was }),
    })),
    // The same pictures to be read by a pipeline.
    fromVeil: bind("picture", veil),
    fromBlocks: bind("picture", blocks),
    fromCity: bind("picture", city),
    fromStill: bind("picture", still),
    fromLight: bind("picture", light),
    fromBlurred: bind("picture", blurred),
    page: bind("page", city, light, haze),
    destroy() {
      for (const t of textures) t.destroy();
    },
  };
}
export type Pictures = ReturnType<typeof framePictures>;
