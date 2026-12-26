// One of the crowns the trees of the city are drawn with (cityGpu.ts). The
// same number always gives the same crown.
export function canopy(index: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  // The browser's own random numbers cannot be repeated. These come from the
  // usual simple rule for them: multiply, add, and keep 32 bits.
  let seed = index + 317;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  // The shadow, to the right of the crown and below it.
  const shade = ctx.createRadialGradient(58, 64, 2, 58, 64, 35);
  shade.addColorStop(0, "#081717d9");
  shade.addColorStop(1, "#07161100");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, 96, 96);
  const hue = 111 + random() * 40;
  function foliage(x: number, y: number, r: number, l: number) {
    ctx.fillStyle = "hsl(" + hue + " 17% " + l + "%)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  foliage(43, 43, 22, 7);
  // Tufts from the rim inwards, each a turn of 2.4 radians on from the last, so
  // that they lie evenly like the seeds of a sunflower. The light comes from the
  // upper left.
  for (let i = 0; i < 44; i++) {
    const theta = i * 2.4;
    const d = Math.sqrt(1 - i / 44) * (20 + random() * 9);
    const x = 43 + Math.cos(theta) * d,
      y = 42 + Math.sin(theta) * d;
    const r = 5 + random() * 6;
    const light = 14 + (85 - x - y) * 0.24 + random() * 4;
    foliage(x, y, r, light - 9);
    for (let j = 0; j < 17; j++) {
      const a = random() * 6.28,
        t = random() * r * 0.8;
      const dx = Math.cos(a) * t,
        dy = Math.sin(a) * t;
      foliage(
        x + dx - 1,
        y + dy - 2,
        1 + random() * r * 0.35,
        light - (dx + dy) * 0.8 + random() * 9,
      );
    }
  }
  return canvas;
}
