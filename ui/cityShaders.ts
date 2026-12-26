import { CLOSER, GAP, grain } from "./cityMesh.ts";
import { colors } from "./review.ts";

// The shaders of the city. Colours are worked in the encoding of the screen,
// as the page around the map is, and blended premultiplied.
//
// Positions arrive in map units and leave in pixels of the frame: `ground`
// lays a point of the map on the screen and a height lifts it straight up.
// What is nearer the camera lies lower on the ground or higher above it, so
// the sum of the two is the depth.

// The surface of the sea is not a few waves but a great many, of every
// length, most of them running with the wind and the rest to either side
// of it. Fifty-six are drawn here, once, onto a sheet that repeats: each
// is told as how many times it fits across the sheet and down it, how
// high it stands and where in its swing it starts. Whole numbers, so that
// the sheet meets itself at its edges. Short waves are lower than long
// ones, a little more than in proportion, as they are on water.
export function spectrum(count = 56) {
  // The same numbers every time, by the usual simple rule for them.
  let seed = 20261219;
  const random = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const waves = [];
  for (let i = 0; i < count; i++) {
    // From three to the sheet up to forty, evenly by ratio.
    const fits = 3 * Math.pow(40 / 3, (i + random()) / count),
      // Off the wind by a quarter of a right angle or so, seldom by more.
      off = (random() + random() + random() - 1.5) * 0.9;
    const across = Math.round(fits * Math.cos(off)) || 1,
      down = Math.round(fits * Math.sin(off));
    waves.push([
      across,
      down,
      Math.pow(Math.hypot(across, down), -1.2),
      random() * 2 * Math.PI,
    ]);
  }
  // Heights are scaled so that the slopes of all the waves together are a
  // fifth, on the whole: the sheet keeps them in eight bits either side
  // of none.
  let steep = 0;
  for (const [x, y, h] of waves) steep += ((x * x + y * y) * h * h) / 2;
  const scale = 0.2 / Math.sqrt(steep);
  for (const wave of waves) wave[2] *= scale;
  let high = 0;
  for (const [, , h] of waves) high += (h * h) / 2;
  return { waves, lift: 0.17 / Math.sqrt(high) };
}
const sea = spectrum();
const number = (v: number) =>
  Number.isInteger(v) ? v + ".0" : v.toPrecision(7);
// A colour of the page as the shaders write one.
const tone = (color: string) =>
  "vec3f(" +
  [1, 3, 5]
    .map((at) => number(parseInt(color.slice(at, at + 2), 16) / 255))
    .join(", ") +
  ")";

// Where in the numbers of `Globals`, below, the page writes what it tells the
// shaders. A test holds the two against each other.
export const SLOT = {
  origin: 4,
  size: 6,
  zoom: 8,
  px: 9,
  time: 10,
  opacity: 12,
  depth: 14,
  rise: 16,
  air: 17,
  grow: 18,
  flow: 24,
  idle: 25,
  beside: 27,
  spare: 28,
  close: 30,
  fine: 31,
  sky: 32,
  near: 36,
};
// How many numbers there are in all.
export const WORDS = 40;
// From here on what a review says of a file (`changeCode`) says that it is gone.
export const GONE = 4;

export const shaders = /* wgsl */ `
// What every pipeline is told of the view.
struct Globals {
  // The map onto the frame, in pixels: a point p lies at
  // (m.x * p.x + m.z * p.y, m.y * p.x + m.w * p.y) + origin.
  m: vec4f,
  origin: vec2f,
  // The size of the picture that is drawn, in pixels.
  res: vec2f,
  // Points of the page to a unit of the map, and pixels to a point.
  zoom: f32,
  px: f32,
  // The clock, in seconds.
  time: f32,
  // How far the view has come from the whole city to its single files.
  detail: f32,
  // How much of the city there is: it fades as the view goes into code.
  opacity: f32,
  // How far the rest of the city steps back for a selection.
  dim: f32,
  // What is added to the nearness of a thing, and what that is then
  // multiplied by, to make a depth between none and one of it ('place').
  depthA: f32,
  depthB: f32,
  // One, or less than none where heights point down: the image in the water.
  rise: f32,
  // How strongly the air of the night lies over the page. It goes as the code
  // comes in the place of the city, and so do the lights on it.
  air: f32,
  // How far the buildings have come from the height and the place they had.
  grow: f32,
  // Whether what stands in front of a lit building is drawn back.
  veil: f32,
  // The light on the water round the island: its middle and how far it
  // reaches either way, in pixels.
  pool: vec4f,
  // How far the lights of the idle city have come along the streets, in
  // units of the map, and how strongly they show.
  flow: f32,
  idle: f32,
  // How many pixels of the city's picture there are to a point, in which the
  // depths are told: the page of the names, for which 'px' is another number,
  // may have more.
  names: f32,
  // How much of the shade right beside a building there is.
  beside: f32,
  // Whatever the step at hand needs: in a frame the size of the chart of the
  // shore on the map, in a blur its stride, and in 'between' how much of the
  // second sheet there is.
  spare: vec2f,
  // How much the close sheet of the skyline is read instead of the other, and
  // how much of the finest detail there is to be.
  close: f32,
  fine: f32,
  // Where the skyline lies on the map, and one over its size, and the same of
  // the close sheet.
  sky: vec4f,
  near: vec4f,
};
@group(0) @binding(0) var<uniform> G: Globals;
// The skyline: how high the city stands round each place of the map, as
// parts of HIGH. Red is what stands right beside the place and green what
// stands in its neighbourhood; blue is the light the street lamps throw
// there. It is drawn once for a city (citySky.ts), from above, and
// spread; 'sky' says where on the map it lies.
@group(0) @binding(1) var skyline: texture_2d<f32>;
@group(0) @binding(2) var smoothly: sampler;
// The same for the part of the city a near view shows, in much finer
// cells. Its alpha is what stands within a step or two of a place: the
// dark line in which a wall meets the ground.
@group(0) @binding(3) var nearby: texture_2d<f32>;
const HIGH = 80.0;
// The shaders below throw away what they do not draw by putting all of its
// corners here: outside the picture, where the GPU drops it.
const nowhere = vec4f(2.0, 2.0, 2.0, 1.0);
// What a place of the map has about it: how high the city stands beside
// it and in its neighbourhood, and how much lamplight falls there.
// The sheet of a large city is coarse: a cell of it is wider than the
// shade beside a wall. Once the view is near enough for a cell to be
// three pixels, it is read through a smooth curve, four looks for one, so
// that no cell shows in a shade or in the round of a lamp's light. The
// sheet of a small city is fine enough to be read plainly from anywhere.
fn about(p: vec2f) -> vec4f {
  var close = vec4f(0.0);
  var much = 0.0;
  if (G.close > 0.0) {
    let uv = (p - G.near.xy) * G.near.zw;
    let edge = min(uv, 1.0 - uv);
    much = G.close * smoothstep(0.0, 0.05, min(edge.x, edge.y));
    if (much > 0.0) {
      close = look(nearby, uv, G.zoom * G.px > 3.0 * G.near.z * f32(textureDimensions(nearby).x)) * vec4f(HIGH * G.beside, HIGH, 1.0, HIGH);
      if (much >= 1.0) { return close; }
    }
  }
  // How many cells there are to a unit of the map. The sheet of a small city
  // has two, and one of a cell to a unit or less is that of a large one.
  let fine = G.sky.z * f32(textureDimensions(skyline).x);
  let t = look(skyline, (p - G.sky.xy) * G.sky.zw, fine < 1.1 && G.zoom * G.px > 3.0 * fine);
  return mix(vec4f(t.r * HIGH * G.beside, t.g * HIGH, t.b, 0.0), close, much);
}
// One place of a sheet, along a smooth curve where its cells are large: a
// cubic one through the four cells either way. A look between two cells is
// given their mean by the sampler, so two looks either way are enough, each
// placed by how the curve weighs its two cells.
fn look(sheet: texture_2d<f32>, uv: vec2f, smoothed: bool) -> vec4f {
  let size = vec2f(textureDimensions(sheet));
  if (smoothed) {
    let st = uv * size - 0.5;
    let f = fract(st);
    let i = st - f;
    let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
    let w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
    let w3 = f * f * f / 6.0;
    let g0 = w0 + w1;
    let g1 = 1.0 - g0;
    let a = (i - 0.5 + w1 / g0) / size;
    let b = (i + 1.5 + w3 / g1) / size;
    return g0.y * (g0.x * textureSampleLevel(sheet, smoothly, a, 0.0) + g1.x * textureSampleLevel(sheet, smoothly, vec2f(b.x, a.y), 0.0))
      + g1.y * (g0.x * textureSampleLevel(sheet, smoothly, vec2f(a.x, b.y), 0.0) + g1.x * textureSampleLevel(sheet, smoothly, b, 0.0));
  }
  return textureSampleLevel(sheet, smoothly, uv, 0.0);
}
// How dark the line is in which what stands beside a place meets the
// ground there.
fn seam(around: vec4f) -> f32 {
  return 0.3 * clamp(around.w / 2.5, 0.0, 1.0);
}
// Only how high the neighbourhood of a place stands, which is smooth
// enough for one look.
fn afar(p: vec2f) -> f32 {
  return textureSampleLevel(skyline, smoothly, (p - G.sky.xy) * G.sky.zw, 0.0).g * HIGH;
}
// How much of the sky a place has lost to what stands round it, for a
// place this high above the ground: to what is beside it and to its
// neighbourhood, each between none and all. 'soft' is how far over a
// place the city has to stand for all of that to be lost. The moon is
// one light and casts no shadow here; this is the other light of a
// night, the sky itself, which reaches the foot of a wall in a narrow
// street less than it reaches a roof. A low roof under a tower loses some
// of it along the tower, and the open ground loses none.
fn lost(around: vec2f, high: f32, soft: vec2f) -> vec2f {
  return clamp((around - vec2f(high)) / soft, vec2f(0.0), vec2f(1.0));
}
// The light of the street lamps, as it falls on the ground and on the
// foot of a wall. Lamps stand only along the roads many routes share, so
// a lit street is a busy one. From far off most of it is left out: a road
// is not a line of light. A selection has lights of its own, and these
// step back for them.
const lamplight = vec3f(0.72, 0.82, 1.0);
// How strongly a lamp lights what it falls on, and how much of its own
// colour it lays there first: the darkest road bed still shows a pool.
const LAMP = vec2f(2.4, 0.03);
// A face of this colour under so much of the sky and so much lamplight.
// The lamp lights what is there, so a pale lot answers it more than the
// dark road bed does.
fn lit(c: vec3f, sky: f32, lamp: f32) -> vec3f {
  return (c + LAMP.y * lamp) * (sky + lamplight * (LAMP.x * lamp));
}
fn lamps() -> f32 {
  return (0.3 + 0.7 * ease((G.zoom - 0.5) / 1.3)) * (1.0 - 0.6 * G.dim);
}

// A way on the map as one on the screen, and a point of the map as a point.
fn turned(d: vec2f) -> vec2f {
  return vec2f(G.m.x * d.x + G.m.z * d.y, G.m.y * d.x + G.m.w * d.y);
}
fn ground(p: vec2f) -> vec2f {
  return turned(p) + G.origin;
}
// A pixel of the picture at a depth, as the GPU counts both, and at the depth
// of what is this near.
fn pixel(s: vec2f, depth: f32) -> vec4f {
  return vec4f(s.x / G.res.x * 2.0 - 1.0, 1.0 - s.y / G.res.y * 2.0, depth, 1.0);
}
fn place(s: vec2f, near: f32) -> vec4f {
  return pixel(s, 1.0 - (near + G.depthA) * G.depthB);
}
// The moon stays where it is on the screen however the camera is turned:
// up and to the left, where the water shines back at it. A wall turned to
// the left of the window is the lit one, and one turned to the right is in
// its own shade.
// How directly a face whose foot runs along d on the map is lit, and how
// far a slope that falls along d leans away from the light.
const sun = vec2f(0.887, 0.461);
fn seen(d: vec2f) -> vec2f {
  let s = turned(d);
  return s / max(length(s), 1e-9);
}
fn facing(d: vec2f) -> f32 {
  let s = seen(d);
  return s.x * sun.y - s.y * sun.x;
}
fn rgb(r: f32, g: f32, b: f32) -> vec3f {
  return vec3f(r, g, b) / 255.0;
}
fn over(under: vec4f, top: vec4f) -> vec4f {
  return top + under * (1.0 - top.a);
}
fn ease(t: f32) -> f32 {
  let x = clamp(t, 0.0, 1.0);
  return x * x * (3.0 - 2.0 * x);
}
// How much of a pixel a band of half-width h covers at distance d from its
// middle line. A band thinner than a pixel covers its own width of it.
fn cover(h: f32, d: f32) -> f32 {
  return clamp(h - d + 0.5, 0.0, 1.0) - clamp(-h - d + 0.5, 0.0, 1.0);
}
// Four numbers between 0 and 1 for a place, as good as random and the same
// for the same place on every GPU.
fn hash(p: vec2f) -> vec4f {
  var q = fract(vec4f(p.xyxy) * vec4f(0.1031, 0.1030, 0.0973, 0.1099));
  q += dot(q, q.wzxy + 33.33);
  return fract((q.xxyz + q.yzzw) * q.zywx);
}
// Two triangles that make a rectangle, from 0 to 1 along it and from -1 to 1
// across.
const quad = array(
  vec2f(0.0, -1.0), vec2f(1.0, -1.0), vec2f(0.0, 1.0),
  vec2f(0.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
);
// The same from 0 to 1 both ways, and from -1 to 1 both ways.
fn square(corner: u32) -> vec2f {
  return quad[corner] * vec2f(1.0, 0.5) + vec2f(0.0, 0.5);
}
fn centred(corner: u32) -> vec2f {
  return quad[corner] * vec2f(2.0, 1.0) - vec2f(1.0, 0.0);
}

// ---- Ground: flat colour, water, green land ----

struct GroundIn {
  @location(0) pos: vec2f,
  @location(1) aux: vec2f,
  @location(2) color: vec4f,
  @location(3) kind: u32,
};
struct GroundOut {
  @builtin(position) clip: vec4f,
  @location(0) color: vec4f,
  @location(1) aux: vec2f,
  @location(2) at: vec2f,
  @location(3) @interpolate(flat) kind: u32,
  @location(4) map: vec2f,
};
@vertex fn groundVertex(v: GroundIn) -> GroundOut {
  var out: GroundOut;
  let p = v.pos;
  // Green land stands as high as the bits above its kind say, in sixteenths.
  let kind = v.kind & 0xffu;
  let s = ground(p) - vec2f(0.0, f32(v.kind >> 8u) / 16.0 * G.zoom * G.px * G.rise);
  out.clip = place(s, 0.0);
  out.color = v.color;
  out.aux = v.aux;
  out.at = s;
  out.kind = kind;
  out.map = p;
  return out;
}
// A soft unevenness over the map, between 0 and 1, no part of it finer than
// 'size'.
fn mottle(p: vec2f, size: f32) -> f32 {
  let q = p / size;
  let c = floor(q);
  let f = q - c;
  let t = f * f * (3.0 - 2.0 * f);
  let a = hash(c).x;
  let b = hash(c + vec2f(1.0, 0.0)).x;
  let d = hash(c + vec2f(0.0, 1.0)).x;
  let e = hash(c + vec2f(1.0, 1.0)).x;
  return mix(mix(a, b, t.x), mix(d, e, t.x), t.y);
}
@fragment fn groundFragment(i: GroundOut) -> @location(0) vec4f {
  var c = i.color;
  // Kinds: 0 a flat colour, 1 water, 4 green land (cityMesh.ts).
  if (i.kind == 4u) {
    // Woods and open grass, and the slope of the hill under them: the side
    // toward the moon is paler and the side away from it in its own shade.
    let slope = turned(i.aux) / (G.zoom * G.px);
    let woods = smoothstep(0.38, 0.62, 0.62 * mottle(i.map, 46.0) + 0.38 * mottle(i.map + 91.0, 17.0));
    // The crowns of a wood, as long as they are more than a pixel or two.
    let close = clamp(G.zoom * 1.6 - 0.35, 0.0, 1.0);
    var crowns = 0.0;
    if (close > 0.0) {
      crowns = (mottle(i.map, 5.0) - 0.5) * close;
    }
    var tone = mix(rgb(37.0, 55.0, 42.0), rgb(20.0, 37.0, 32.0), woods);
    tone *= 1.0 + 0.5 * crowns * woods;
    let lean = clamp(dot(slope, vec2f(0.76, 0.65)), -0.28, 0.42);
    c = vec4f(tone * (1.0 + 1.7 * lean), 1.0);
  }
  return vec4f(c.rgb * c.a, c.a);
}
// The light the land is under, laid over all of it at once when
// everything that makes it up has been painted: the ground between
// buildings sees less of the sky the higher they stand about it, and is
// lit where a lamp stands. It is one sheet over the island, so a place
// asks once however many things were laid on it. What comes out is the
// ground with a little of the lamp's own colour, times its light: the
// pipeline mixes it so (cityPipes.ts).
struct LightOut {
  @builtin(position) clip: vec4f,
  @location(0) map: vec2f,
};
@vertex fn lightVertex(@builtin(vertex_index) corner: u32) -> LightOut {
  var out: LightOut;
  let c = square(corner);
  out.map = G.sky.xy + c / G.sky.zw;
  out.clip = place(ground(out.map), 0.0);
  return out;
}
@fragment fn lightFragment(i: LightOut) -> @location(0) vec4f {
  let around = about(i.map);
  let dark = lost(around.xy, 0.0, vec2f(2.6, 26.0));
  let lamp = around.z * lamps();
  // Paving, road bed and lawn are not of one tone, seen from near: worn in
  // broad patches and rough in small ones. Nothing in it has an edge. It is
  // worked out here, once for a place, whatever has been laid on it.
  let near = G.fine * ease((G.zoom - 1.3) / 1.7);
  var worn = 1.0;
  if (near > 0.0) {
    worn += 0.26 * near * (0.6 * mottle(i.map, 7.0) + 0.4 * mottle(i.map + 37.0, 1.3) - 0.5);
  }
  return vec4f(worn * (vec3f((1.0 - dot(dark, vec2f(0.55, 0.38))) * (1.0 - seam(around))) + lamplight * (LAMP.x * lamp)), LAMP.y * lamp);
}
// The floors of the districts as the page under the code has them: the
// buildings are gone from there, and what they kept from the ground with
// them.
@fragment fn floorFragment(i: GroundOut) -> @location(0) vec4f {
  return vec4f(i.color.rgb * i.color.a, i.color.a);
}

// ---- Water ----
//
// The chart says how near the land is: red over the width of a beach and
// green over the width of the shelf the island stands on, each a half at
// the shore and nothing in open water. It is made once for a city and read
// once for a pixel, so the shallows cost a frame nothing to find.
@group(1) @binding(0) var chart: texture_2d<f32>;
@fragment fn landFragment() -> @location(0) vec4f {
  return vec4f(1.0);
}
@group(1) @binding(1) var sea: texture_2d<f32>;
// The sheet of the sea goes on where it ends.
@group(1) @binding(2) var evenly: sampler;
// The sheet of the sea, drawn once: the slope of the water in red and
// green and its height in blue, each about a half. A picture of it made
// smaller leaves out the waves too short to show in it, so that from far
// off the sea goes smooth and does not flicker.
const waves = array<vec4f, ${sea.waves.length}>(
${sea.waves.map((w) => "  vec4f(" + w.map(number).join(", ") + "),").join("\n")}
);
@fragment fn seaFragment(i: ScreenOut) -> @location(0) vec4f {
  var slope = vec2f(0.0);
  var height = 0.0;
  for (var k = 0; k < ${sea.waves.length}; k++) {
    let w = waves[k];
    let fits = length(w.xy);
    let kept = 1.0 - ease((fits - G.res.x / 6.0) / (G.res.x / 3.5 - G.res.x / 6.0));
    let a = 6.2832 * dot(w.xy, i.uv) + w.w;
    slope += w.xy * (w.z * kept * cos(a));
    height += w.z * kept * sin(a);
  }
  return vec4f(0.5 + slope, 0.5 + ${number(sea.lift)} * height, 1.0);
}
// The sheet laid over the water at one size, turned a little off the wind
// and drifting down it. Three or four of them at sizes that share no
// measure never line up twice, and that is what keeps the sea from being a
// pattern. The slope comes back as the map has it, with the height.
fn swell(p: vec2f, size: f32, turn: f32, pace: f32) -> vec3f {
  let c = cos(turn);
  let s = sin(turn);
  let q = vec2f(c * p.x + s * p.y, c * p.y - s * p.x) / size - vec2f(G.time * pace / size, 0.0);
  // The camera sees every part of the ground at one scale, so how small
  // the sheet is on screen is known without asking of each pixel.
  let small = log2(256.0 / (size * G.zoom * G.px)) + 0.5;
  let v = textureSampleLevel(sea, evenly, q, small).xyz - 0.5;
  return vec3f(c * v.x - s * v.y, s * v.x + c * v.y, v.z);
}
@fragment fn waterFragment(i: GroundOut) -> @location(0) vec4f {
  // One slope of moonlight across the island, the same for the sea and for
  // every channel, so that a channel opens into the sea without a seam.
  let d = (i.at - G.pool.xy) / G.pool.zw;
  let out = smoothstep(0.95, 2.4, length(d));
  let night = rgb(5.0, 13.0, 22.0);
  // Far from the island there is only the night, and nothing to work out.
  if (out > 0.995) {
    return vec4f(mix(rgb(8.0, 29.0, 42.0), night, 0.86), 1.0);
  }
  let near = textureSampleLevel(chart, evenly, clamp(i.aux, vec2f(0.0), vec2f(1.0)), 0.0).rg;
  // As far inland as a beach is wide there is land over it, which is
  // painted next: the water there is seen by nobody.
  if (near.r > 0.995) {
    return vec4f(night, 1.0);
  }
  // 0 at the shore, 1 where the bottom is out of sight.
  let beach = clamp(1.0 - 2.0 * near.r, 0.0, 1.0);
  let shelf = clamp(1.0 - 2.0 * near.g, 0.0, 1.0);
  var c = mix(rgb(14.0, 52.0, 67.0), rgb(8.0, 29.0, 42.0), ease(shelf));
  c = mix(rgb(28.0, 78.0, 87.0), c, ease(beach / 0.9));

  // The surface: the sheet of the sea at four sizes, the larger drifting
  // faster, as long waves outrun short ones. The largest says besides
  // where the wind is on the water and where it is not: the sea is rough
  // in patches and slack between them. Water lies stiller in the
  // shallows, and the open sea is quieter to look at the farther it is
  // from the land. Only the slope is needed, for the light it turns toward
  // the moon or away from it.
  let p = i.aux * G.spare;
  let wide = swell(p, 613.0, -0.47, 5.2);
  let gust = clamp(0.62 + 2.4 * wide.z, 0.3, 1.25);
  var s = 0.55 * wide + swell(p, 193.0, 0.41, 3.3);
  s += 0.85 * swell(p, 71.0, 0.13, 2.1);
  s += 0.6 * swell(p, 26.0, -0.23, 1.3);
  let slope = 2.1 * s.xy * gust * (0.4 + 0.6 * beach) * (1.0 - 0.6 * out);
  // The slope as the screen sees it, and how far it leans to the moon,
  // which stands up and to the left of the window wherever the camera is.
  let lean = turned(slope) / (G.zoom * G.px);
  let tilt = dot(lean, vec2f(-0.48, -0.88));
  c *= 1.0 + 0.055 * tilt;

  let t = clamp(0.5 + 0.4 * (0.48 * d.x + 0.88 * d.y), 0.0, 1.0);
  let bright = vec4f(rgb(155.0, 208.0, 238.0), 0.2);
  let mid = vec4f(rgb(63.0, 143.0, 176.0), 0.05);
  let dark = vec4f(rgb(4.0, 19.0, 31.0), 0.35);
  var sheen = select(mix(mid, dark, (t - 0.45) / 0.55), mix(bright, mid, t / 0.45), t < 0.45);
  // The moon's light is carried on the faces that lean toward it, and a
  // few of them throw it back whole: the glitter on the water, thickest on
  // the side the moon is on.
  let lit = 1.0 - t;
  sheen.a *= 1.0 + 0.4 * tilt * lit;
  var w = over(vec4f(c, 1.0), vec4f(sheen.rgb * sheen.a, sheen.a));
  let glint = ease((tilt - 0.85) / 0.6) * lit * lit * (0.35 + 0.65 * beach);
  w = vec4f(w.rgb + rgb(170.0, 214.0, 236.0) * 0.11 * glint, 1.0);
  // Where the water meets the land it runs up pale and draws back.
  let lap = clamp(0.1 + 0.3 * s.z, 0.04, 0.2);
  w = vec4f(mix(w.rgb, rgb(84.0, 126.0, 130.0), 0.42 * (1.0 - ease(beach / lap))), 1.0);
  // The open sea goes down into the night away from the island.
  return vec4f(mix(w.rgb, night, 0.86 * out), 1.0);
}

// ---- Lines: roads, banks, routes ----

struct LineIn {
  @builtin(vertex_index) corner: u32,
  @location(0) a: vec2f,
  @location(1) b: vec2f,
  @location(2) size: vec2f,
  @location(3) color: vec4f,
  @location(4) style: vec4u,
};
struct LineOut {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) shape: vec2f,
  @location(2) @interpolate(flat) color: vec4f,
};
// Styles, the first number of 'style' (cityMesh.ts): 0 a width in pixels, 1 a
// width on the map, 3 a line on a lot, 4 a route, whose ends are pixels too,
// and 5 a kerb. 'size' is the width and one number more that the style reads.
//
// The two ends of a line on screen.
fn ends(v: LineIn) -> array<vec2f, 2> {
  if (v.style.x == 4u) {
    return array(v.a * G.px, v.b * G.px);
  }
  return array(ground(v.a), ground(v.b));
}
// A corner of the rectangle a line is drawn in, a pixel wider than the line all
// round for its soft edge. 'lift' brings it nearer the camera than its ground.
fn span(v: LineIn, half: f32, color: vec4f, lift: f32) -> LineOut {
  var out: LineOut;
  if (color.a <= 0.0) {
    out.clip = nowhere;
    return out;
  }
  let e = ends(v);
  let d = e[1] - e[0];
  let len = length(d);
  let dir = select(vec2f(1.0, 0.0), d / max(len, 1e-6), len > 1e-4);
  let c = quad[v.corner];
  let reach = half + 1.0;
  let along = c.x * len + (c.x * 2.0 - 1.0) * reach;
  let s = e[0] + dir * along + vec2f(-dir.y, dir.x) * (c.y * reach);
  out.clip = place(s, s.y + lift);
  out.at = vec2f(along, c.y * reach);
  out.shape = vec2f(len, half);
  out.color = color;
  return out;
}
@vertex fn lineVertex(v: LineIn) -> LineOut {
  var color = v.color;
  var half = v.size.x * G.px * 0.5;
  if (v.style.x == 1u) {
    half *= G.zoom;
  }
  if (v.style.x == 5u) {
    // A kerb catches a little light, once it is near enough to be one.
    half = max(half * G.zoom, 0.35 * G.px);
    color.a *= ease((G.zoom - 1.1) / 1.2);
  }
  if (v.style.x == 4u) {
    // A route gives off more light the more trips share it.
    color = vec4f(color.rgb * (1.0 + v.size.y), color.a);
  }
  if (v.style.x == 3u) {
    // Lines on a lot come in with the zoom and with the size of the lot.
    let lot = v.size.y * G.zoom;
    half = min(1.1, 0.55 + G.zoom * 0.12) * G.px * 0.5;
    color.a = 0.3 * ease((G.zoom - 1.2) / 0.8) * ease((lot - 20.0) / 14.0);
  }
  return span(v, half, color, 2.0 * G.px);
}
@fragment fn lineFragment(i: LineOut) -> @location(0) vec4f {
  let x = i.at.x - clamp(i.at.x, 0.0, i.shape.x);
  let a = i.color.a * cover(i.shape.y, length(vec2f(x, i.at.y)));
  return vec4f(i.color.rgb * a, a);
}

// ---- Bridges ----

struct BridgeOut {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) a: vec2f,
  @location(2) @interpolate(flat) b: vec2f,
  @location(3) @interpolate(flat) shape: vec2f,
};
@vertex fn bridgeVertex(v: LineIn) -> BridgeOut {
  var out: BridgeOut;
  let a = ground(v.a);
  let b = ground(v.b);
  let width = clamp(G.zoom * (7.0 + log2(1.0 + v.size.y) * 0.85), 4.5, 20.0) * G.px;
  let drop = min(6.0, G.zoom * 2.5) * G.px;
  let d = b - a;
  let len = max(length(d), 1e-4);
  let dir = d / len;
  let c = quad[v.corner];
  let reach = width * 0.5 + drop + 3.0 * G.px;
  let s = a + dir * (c.x * len + (c.x * 2.0 - 1.0) * reach) + vec2f(-dir.y, dir.x) * (c.y * reach);
  out.clip = place(s, 0.0);
  out.at = s;
  out.a = a;
  out.b = b;
  out.shape = vec2f(width, drop);
  return out;
}
// A band with square ends.
fn deck(p: vec2f, a: vec2f, b: vec2f, half: f32) -> f32 {
  let d = b - a;
  let len = length(d);
  let dir = d / len;
  let q = p - a;
  let x = dot(q, dir);
  let y = dot(q, vec2f(-dir.y, dir.x));
  return cover(half, abs(y)) * clamp(min(x, len - x) + 0.5, 0.0, 1.0);
}
fn coat(under: vec4f, tone: vec3f, a: f32) -> vec4f {
  return over(under, vec4f(tone * a, a));
}
@fragment fn bridgeFragment(i: BridgeOut) -> @location(0) vec4f {
  let w = i.shape.x;
  let drop = i.shape.y;
  let p = i.at;
  var c = vec4f(0.0);
  c = coat(c, rgb(9.0, 24.0, 36.0), 0.54 * deck(p - vec2f(drop), i.a, i.b, w * 0.5 + G.px));
  // A shaded fascia sits below the road.
  c = coat(c, rgb(26.0, 42.0, 53.0), deck(p - vec2f(0.0, drop * 0.55), i.a, i.b, w * 0.5 + 0.5 * G.px));
  c = coat(c, rgb(16.0, 30.0, 44.0), deck(p, i.a, i.b, w * 0.5 + G.px));
  c = coat(c, rgb(77.0, 92.0, 98.0), deck(p, i.a, i.b, w * 0.5));
  c = coat(c, rgb(116.0, 132.0, 138.0), deck(p, i.a, i.b, w * 0.435));
  c = coat(c, rgb(37.0, 46.0, 55.0), deck(p, i.a, i.b, w * 0.375));
  let wide = clamp((w / G.px - 9.0) / 7.0, 0.0, 1.0);
  if (wide > 0.0) {
    let d = i.b - i.a;
    let len = length(d);
    let dir = d / len;
    let x = dot(p - i.a, dir);
    let y = dot(p - i.a, vec2f(-dir.y, dir.x));
    let inside = step(0.0, x) * step(x, len);
    let dash = step(fract(x / (9.0 * G.px)), 4.0 / 9.0) * cover(0.5 * G.px, abs(y)) * inside;
    c = coat(c, rgb(202.0, 212.0, 213.0), 0.5 * wide * dash);
    let posts = min(24.0, floor(len / (16.0 * G.px)));
    if (posts > 1.0) {
      let k = clamp(round(x / len * posts), 1.0, posts - 1.0);
      let post = cover(G.px, abs(x - k * len / posts)) * cover(G.px, abs(abs(y) - 0.456 * w));
      c = coat(c, rgb(192.0, 204.0, 203.0), wide * post);
    }
  }
  return c;
}

// ---- Trees ----

struct TreeOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) alpha: f32,
};
@group(1) @binding(0) var sheet: texture_2d<f32>;
@vertex fn treeVertex(@builtin(vertex_index) corner: u32, @location(0) pos: vec2f, @location(1) crown: vec2f) -> TreeOut {
  var out: TreeOut;
  let r = crown.x * G.zoom * G.px;
  var alpha = min(1.0, G.zoom / 1.4);
  // The second number of a crown holds which of the twelve pictures it has, 16
  // more for a tree by a shore, and above that the height of its ground in
  // quarters.
  let up = floor(crown.y / 32.0) / 4.0;
  var index = crown.y % 32.0;
  if (index >= 16.0) {
    index -= 16.0;
    alpha *= clamp((G.zoom - 0.45) * 2.0, 0.0, 1.0);
  }
  if (r < 0.65 * G.px || alpha <= 0.0) {
    out.clip = nowhere;
    return out;
  }
  let c = square(corner);
  let foot = ground(pos);
  let s = foot - vec2f(0.0, up * G.zoom * G.px * G.rise) + (c * 2.86 - vec2f(1.27, 1.66)) * r;
  // As near as where it stands, for the trees that grow among buildings.
  out.clip = place(s, foot.y + r + 2.0 * G.px);
  out.uv = (vec2f(index % 4.0, floor(index / 4.0)) + c) / vec2f(4.0, 3.0);
  out.alpha = alpha;
  return out;
}
@fragment fn treeFragment(i: TreeOut) -> @location(0) vec4f {
  return textureSample(sheet, smoothly, i.uv) * i.alpha;
}

// ---- Buildings ----

struct Building {
  // The shorter side of its lot.
  size: f32,
  // The height it had, and the one it is to have.
  was: f32,
  // The light a selection puts on it, as four bytes of colour and strength.
  lit: u32,
  tall: f32,
  // How far from here it stood in the city before this one.
  came: vec2f,
  // Whether it is the chosen one, and what a review says of its file ('told'
  // in BuildingOut).
  spare: vec2f,
};
const GONE = ${number(GONE)};
@group(1) @binding(0) var<storage, read> buildings: array<Building>;
// Where the buildings a selection has lit stand, and how near: the light
// each takes and the depth of the nearest of them at every pixel.
@group(1) @binding(1) var veil: texture_2d<f32>;
@group(1) @binding(2) var veilDepth: texture_depth_2d;
// The same picture at a quarter of the size, spread: whether any lit
// building is near a block of four pixels by four at all.
@group(1) @binding(3) var veilNear: texture_2d<f32>;
// A corner of a building has two places, on the plain prism over the lot and on
// its full form, and a height in each as a part of the building's. The alpha of
// its colour says how far across its face it lies, for the lines along edges.
// 'face' is the way the foot of the face runs, or on a flat roof the way from
// its middle. 'id' is the row of the building, with flags above its 24 bits,
// set in city/src/buildings.rs: 1 a roof, 2 the paving of its
// lot, 4 a wall, 8 a face of a pitched roof, 16 a roof that falls to one side,
// 32 the kerb of the lot, 64 a landmark, lit from below.
struct BuildingIn {
  @location(0) plain: vec2f,
  @location(1) full: vec2f,
  @location(2) heights: vec2f,
  @location(3) color: vec4f,
  @location(4) id: u32,
  @location(5) face: vec2f,
};
struct BuildingOut {
  @builtin(position) @invariant clip: vec4f,
  @location(0) color: vec3f,
  @location(1) edge: f32,
  @location(2) @interpolate(flat) lit: vec4f,
  @location(3) @interpolate(flat) roof: u32,
  @location(4) depth: f32,
  @location(5) @interpolate(flat) tall: f32,
  // How far this is the building that was chosen or is pointed at.
  @location(6) @interpolate(flat) chosen: f32,
  // What a review says of its file: 1 added, 2 modified, 3 moved and 4
  // removed, with how much of it is not as it was as the fraction; a half, if
  // it was left alone and depends on one that was not.
  @location(7) @interpolate(flat) told: f32,
  // Where on the map to ask how much of the sky is hidden, and how high
  // above the ground this is.
  @location(8) at: vec2f,
  @location(9) up: f32,
  // How high the neighbourhood stands that a wall looks out on.
  @location(10) far: f32,
};
fn building(v: BuildingIn) -> BuildingOut {
  var out: BuildingOut;
  let b = buildings[v.id & 0xffffffu];
  let flags = v.id >> 24u;
  // A building may be on its way from one height to another.
  let tall = mix(b.was, b.tall, G.grow);
  // A setback a few pixels wide or tall is noise: the building keeps to
  // its plain prism until there is room on screen for its form.
  var form = ease((b.size * G.zoom - 6.0) / 4.0) * ease((tall * G.zoom - 4.0) / 4.0);
  var lift = 0.0;
  if ((flags & 2u) != 0u) {
    form = min(0.13, 3.0 / max(b.size * G.zoom, 1e-3));
    lift = 0.5;
  }
  if ((flags & 32u) != 0u) { lift = 0.25; }
  // A building that stood elsewhere comes over from there as it rises.
  let spot = mix(v.plain, v.full, form);
  let s = ground(spot + b.came * (1.0 - G.grow));
  let part = mix(v.heights.x, v.heights.y, form);
  let h = part * tall * G.zoom * G.px * G.rise;
  out.clip = place(vec2f(s.x, s.y - h), s.y + h + lift);
  // A wall asks about the street it looks out on, a step in front of it:
  // what stands behind it is itself.
  out.at = spot;
  out.far = 0.0;
  if ((flags & 12u) != 0u) {
    let n = vec2f(v.face.y, -v.face.x);
    out.at += n * 4.5;
    // The neighbourhood changes slowly enough to be asked about at the
    // corners of a wall and not at every pixel of it.
    out.far = afar(spot + n * 9.0);
  }
  out.up = part * tall;
  var c = v.color.rgb;
  if ((flags & 4u) != 0u) {
    // A wall is one flat tone, set by how it stands to the light. The wall
    // toward the light and the one away from it are far enough apart for
    // the corner between them to show.
    // Of the walls that can be seen, the one turned most to the light is
    // a step under the roof and the one turned most away is under the
    // paving it stands on. A building is a solid by its three tones, roof
    // and lit wall and wall in shade, and is not taken for the ground
    // beside it.
    let t = clamp((facing(v.face) + 0.95) / 1.1, 0.0, 1.0);
    c *= (0.43 + 0.43 * t) * vec3f(0.92 + 0.08 * t, 0.98 + 0.02 * t, 1.08 - 0.07 * t);
  } else if ((flags & 24u) != 0u) {
    // A face of a pitched roof: paler than a wall, since it looks at the
    // sky. A roof that falls to one side is lit by how far it leans away.
    let light = select(facing(v.face) + 0.15, -0.75 * dot(seen(v.face), sun), (flags & 16u) != 0u);
    let t = 0.5 + 0.5 * clamp(light, -1.0, 1.0);
    c *= (0.66 + 0.4 * t) * vec3f(0.97 + 0.03 * t, 1.0, 1.04 - 0.04 * t);
  }
  if ((flags & 17u) == 1u) {
    // A flat roof is a little paler toward the moon and darker away from
    // it, evenly from edge to edge: a large one is a surface and not a
    // cut-out. Its corners know which way from its middle they lie.
    c *= 1.0 - 0.085 * dot(seen(v.face), sun);
  } else if ((flags & 4u) != 0u) {
    c *= 0.95 + 0.1 * mix(v.heights.x, v.heights.y, form);
  }
  if ((flags & 64u) != 0u) {
    // A landmark is lit from the ground: warm and bright at its foot,
    // and less so the higher the light has to reach.
    let up = 1.0 - mix(v.heights.x, v.heights.y, form);
    c *= (1.0 + 0.3 * up * up) * vec3f(1.03, 1.0, 0.95);
  }
  out.color = c;
  out.edge = v.color.a;
  out.lit = unpack4x8unorm(b.lit);
  // What the edge is the edge of: a roof, a wall or slope between two
  // corners, or nothing that has one.
  out.roof = select(select(0u, 2u, (flags & 12u) != 0u), 1u, (flags & 1u) != 0u);
  out.depth = -h;
  out.tall = tall * G.zoom * G.px * 0.85 + 6.0 * G.px;
  out.chosen = b.spare.x;
  out.told = b.spare.y;
  return out;
}
// A building whose file a review says is gone is not one of the buildings
// of the city: it hides nothing and nothing is kept from under it. It is
// drawn after them, as the trace of where it stood.
@vertex fn buildingVertex(v: BuildingIn) -> BuildingOut {
  var out = building(v);
  if (out.told >= GONE) { out.clip = nowhere; }
  return out;
}
@vertex fn traceVertex(v: BuildingIn) -> BuildingOut {
  var out = building(v);
  if (out.told < GONE) { out.clip = nowhere; }
  return out;
}
// A building as the trace of itself: a hair behind where it stands, a
// quarter of a pixel, too little to see and enough for the depth to tell.
const HAIR = 0.25;
@vertex fn glassVertex(v: BuildingIn) -> BuildingOut {
  var out = building(v);
  out.clip.z += HAIR * G.depthB;
  if (out.told >= GONE) { out.clip = nowhere; }
  return out;
}
// Only the buildings a selection has lit, for the picture of where they are.
@vertex fn litVertex(v: BuildingIn) -> BuildingOut {
  var out = building(v);
  if (out.lit.a <= 0.0) { out.clip = nowhere; }
  return out;
}
@fragment fn buildingMask(i: BuildingOut) -> @location(0) vec4f {
  return vec4f(i.lit.a);
}
// How wide the line of light along an edge is, and how much of the face it
// takes: on the edge of a roof and on a corner between walls. The width is
// in the pixels of the picture, not of the page: on a screen of two pixels
// a point the line is a hair and not a band twice as heavy.
const RIM = vec2f(1.3, 0.34);
// What a review draws each kind of change in: added, modified, moved,
// removed.
const tones = array(
  ${tone(colors.added)}, ${tone(colors.modified)}, ${tone(colors.moved)}, ${tone(colors.removed)},
);
const CORNER = vec2f(1.0, 0.24);
// How fast the place across a face changes from one pixel to the next:
// what the lines of light on roofs and corners are measured by. The GPU
// can only tell this before anything is decided about a fragment, so it
// is asked for first and handed on.
fn gauge(i: BuildingOut) -> f32 {
  return max(length(vec2f(dpdx(i.edge), dpdy(i.edge))), 1e-6);
}
fn shade(i: BuildingOut, g: f32) -> vec3f {
  var c = i.color;
  var taken = 0.41;
  // What the sky does not reach is darker: the foot of a wall most, a lot
  // or a yard beside a house nearly as much, and a roof only where
  // something taller stands over it.
  let around = about(i.at);
  if (i.roof == 1u) {
    c *= 1.0 - dot(lost(around.xy, i.up, vec2f(4.0, 26.0)), vec2f(0.35, 0.15));
  } else if (i.roof == 2u) {
    // A wall is hidden from the sky by what stands across its street:
    // right in front of it, which the sheet has a part of there, and in
    // the neighbourhood it looks out on.
    let dark = lost(vec2f(around.x * 1.5, i.far), i.up, vec2f(5.0, 26.0));
    // Lamplight reaches a few floors up a wall.
    // It ends in no line, and the foot of every wall is a little darker
    // than the rest of it.
    let soft = dark * dark * (3.0 - 2.0 * dark);
    c = lit(c, (1.0 - dot(soft, vec2f(0.5, 0.4))) * (1.0 - 0.16 * exp(-i.up / 3.0)), around.z * lamps() * exp(-i.up / 6.0));
  } else {
    let dark = lost(around.xy, i.up, vec2f(2.6, 26.0));
    c = lit(c, (1.0 - dot(dark, vec2f(0.5, 0.32))) * (1.0 - seam(around)), around.z * lamps());
  }
  if (i.roof == 1u) {
    // The edge of a roof takes a little light once the roof is wide enough
    // to carry a line.
    let rim = (1.0 - clamp(i.edge / g / RIM.x, 0.0, 1.0)) * ease((1.0 / g / G.px - 3.0) / 3.0);
    c = mix(c, rgb(234.0, 244.0, 255.0), RIM.y * rim);
    // The roofs catch a little more of a selection's light than the walls.
    taken = 0.5;
  } else if (i.roof == 2u && g > 1e-5) {
    // A corner of a building is a line of light too, fainter than the
    // roof's: where two walls of one tone meet, or one building stands in
    // front of another of its own tone, the line is all that parts them.
    // Each wall draws its half of the line, once it is wide enough.
    let near = min(i.edge, 1.0 - i.edge) / g;
    let corner = (1.0 - clamp(near / CORNER.x, 0.0, 1.0)) * ease((1.0 / g / G.px - 5.0) / 5.0);
    c = mix(c, rgb(214.0, 228.0, 246.0), CORNER.y * corner);
  }
  // A review gives a building whose file is not as it was the colour of
  // what was done to it, as its own colour: it keeps its three tones, and
  // the light of a selection falls on it as on any other. A file that
  // was added or moved is all of that colour, and one that was changed
  // the more of it the more of its lines were.
  let kind = u32(i.told);
  var held = 0.0;
  if (kind > 0u) {
    let tone = tones[kind - 1u];
    let body = 0.36 + 0.64 * clamp(max(c.r, max(c.g, c.b)) / 0.4, 0.0, 1.0);
    held = select(0.78, 0.5 + 0.28 * fract(i.told), kind == 2u);
    c = mix(c, tone * body * 0.86, held);
    held = 1.0;
  } else {
    // What depends on a changed file steps back half as far as the rest.
    held = fract(i.told);
  }
  // Choosing anything dims the rest of the city a little, and so does a
  // review: what it is about stays as it is.
  c = mix(c, rgb(4.0, 7.0, 11.0), G.dim * (1.0 - max(i.lit.a, held)));
  // What a selection reaches takes its colour as a tint, and stays a
  // building of the city. The chosen building itself is lit up: nearly
  // the whole of it goes to the light, and it keeps its form by its own
  // tones, the roof brightest and the wall in shade a good step under it.
  // Nothing else on the map is as light, so it is not one of the many.
  // Its roof is the lightest thing on the map and its walls stand well
  // under it, the one in shade at about half: a building lit whole would
  // be a white patch with no form.
  let wall = 0.4 + 0.5 * pow(clamp(max(c.r, max(c.g, c.b)) / 0.45, 0.0, 1.0), 1.5);
  let form = select(wall, max(wall, 0.92), i.roof == 1u);
  let tinted = mix(c, i.lit.rgb, i.lit.a * taken);
  let own = mix(c, i.lit.rgb * form, 0.92 * i.lit.a);
  return mix(tinted, own, clamp(i.chosen / max(i.lit.a, 1e-3), 0.0, 1.0));
}
// A building that stands in front of one a selection has lit is drawn back
// to a trace of itself, so that what was asked about can be seen: how far,
// for a pixel of it at this depth. 'scale' is the size of the picture of
// the lit buildings over the size of the one being drawn.
// The trace begins a few pixels outside the lit building and is whole at
// its edge: the opening has a soft rim, and reads as an opening.
const taps = array(
  vec2f(0.0, 0.0), vec2f(3.0, 0.0), vec2f(-3.0, 0.0), vec2f(0.0, 3.0), vec2f(0.0, -3.0),
  vec2f(4.0, 4.0), vec2f(-4.0, 4.0), vec2f(4.0, -4.0), vec2f(-4.0, -4.0),
);
fn drawnBack(i: BuildingOut, scale: f32) -> f32 {
  return drawnBackAt(i, scale, i.clip.z);
}
// The same for a fragment whose own depth is not where its building stands.
fn drawnBackAt(i: BuildingOut, scale: f32, z: f32) -> f32 {
  if (G.veil <= 0.0 || i.lit.a > 0.0) { return 0.0; }
  // Most of a city is nowhere near a lit building, and is told so by one
  // look at the small picture.
  if (textureLoad(veilNear, vec2i(i.clip.xy * scale) / 4, 0).r <= 0.0) { return 0.0; }
  let last = vec2i(textureDimensions(veil)) - vec2i(1);
  var sum = 0.0;
  for (var k = 0; k < 9; k++) {
    let q = clamp(vec2i(i.clip.xy * scale + taps[k] * G.px), vec2i(0), last);
    if (z < textureLoad(veilDepth, q, 0) - 1.5 * G.depthB) {
      sum += textureLoad(veil, q, 0).r;
    }
  }
  return 0.82 * G.veil * min(1.0, sum / 4.0);
}
// A fragment that may be thrown away has to be worked out before the GPU
// knows whether it is seen; one that cannot is only worked out where
// nothing stands in front of it. So the colour of a building is never
// thrown away. Where a selection has drawn buildings back, the city is
// drawn in two steps: first where the buildings stand that are not drawn
// back, which is as little as a fragment can be, and then their colour
// where the depth is their own, one fragment to a pixel.
@fragment fn buildingSolid(i: BuildingOut) -> @location(0) vec4f {
  if (drawnBack(i, 1.0) > 0.004) { discard; }
  return vec4f(0.0);
}
// The same for a picture that keeps no colour: what the lights of a city
// at rest are hidden by.
@fragment fn buildingStands(i: BuildingOut) {
  if (drawnBack(i, 1.0) > 0.004) { discard; }
}
@fragment fn buildingWhole(i: BuildingOut) -> @location(0) vec4f {
  return vec4f(shade(i, gauge(i)), 1.0);
}
// Where the nearest face of what was drawn back is, and nothing of it.
@fragment fn buildingBack(i: BuildingOut) -> @location(0) vec4f {
  if (drawnBackAt(i, 1.0, i.clip.z - HAIR * G.depthB) <= 0.004) { discard; }
  return vec4f(0.0);
}
// What was drawn back, laid over the scene as the trace it has become.
// Most of a city is not drawn back, and is let go before its colour is
// worked out.
@fragment fn buildingGlass(i: BuildingOut) -> @location(0) vec4f {
  let g = gauge(i);
  let back = drawnBackAt(i, 1.0, i.clip.z - HAIR * G.depthB);
  if (back <= 0.004) {
    discard;
    return vec4f(0.0);
  }
  return vec4f(shade(i, g), 1.0) * (1.0 - back);
}
// The trace of a building whose file is gone: its edges, and a breath of
// colour on its faces, at the height it stood at. What is behind it is
// seen through it. A selection that reaches it lights it like the rest.
@fragment fn buildingTrace(i: BuildingOut) -> @location(0) vec4f {
  let g = gauge(i);
  var line = 0.0;
  if (i.roof == 1u) {
    line = 1.0 - clamp((i.edge / g - 0.6 * G.px) / (1.2 * G.px), 0.0, 1.0);
  } else if (i.roof == 2u && g > 1e-5) {
    line = 1.0 - clamp((min(i.edge, 1.0 - i.edge) / g - 0.4 * G.px) / (1.0 * G.px), 0.0, 1.0);
  }
  // A face too small to carry a line is all line.
  line = max(line, 0.75 * (1.0 - ease((1.0 / g / G.px - 3.0) / 4.0)));
  // The roof a little fuller than the walls, so that it is a solid.
  let face = select(0.16, 0.3, i.roof == 1u) + 0.3 * i.lit.a;
  let tone = mix(tones[3], i.lit.rgb, i.lit.a * 0.75);
  let a = clamp(max(line, face), 0.0, 1.0);
  return vec4f(tone * a, a);
}
// Only what a selection lights gives off light. A roof is not a lamp, and
// a glow over every pale roof would blur the edges that tell them apart.
// A building drawn back does not stand in the way of the light either.
@fragment fn buildingGlow(i: BuildingOut) -> @location(0) vec4f {
  let g = gauge(i);
  if (drawnBack(i, 4.0) > 0.4) {
    discard;
    return vec4f(0.0);
  }
  // Every other building is only dark in front of the light.
  if (i.lit.a <= 0.0) { return vec4f(0.0, 0.0, 0.0, 1.0); }
  let c = shade(i, g);
  return vec4f(c * c * c * i.lit.a, 1.0);
}
// The water returns the buildings on its bank, fading with their height.
@fragment fn buildingMirror(i: BuildingOut) -> @location(0) vec4f {
  let t = clamp(i.depth / i.tall, 0.0, 1.0);
  let a = 0.13 * (1.0 - t) * (1.0 - t);
  return vec4f(rgb(169.0, 205.0, 238.0) * a, a);
}

// ---- The skyline ----
//
// The city from straight above, each place as high as what stands on it:
// the buildings in their full form at the heights they are on their way
// to, and the crowns of the trees. Where two things stand over one place
// the higher is kept.
struct HighOut {
  @builtin(position) clip: vec4f,
  @location(0) high: f32,
  @location(1) at: vec2f,
};
fn above(p: vec2f) -> vec4f {
  return pixel(ground(p), 0.0);
}
@vertex fn skylineVertex(v: BuildingIn) -> HighOut {
  var out: HighOut;
  let b = buildings[v.id & 0xffffffu];
  out.clip = above(v.full);
  out.high = v.heights.y * b.tall;
  // What a review says is gone stands in nobody's light.
  if (b.spare.y >= GONE) { out.clip = nowhere; }
  return out;
}
@fragment fn skylineFragment(i: HighOut) -> @location(0) vec4f {
  return vec4f(min(i.high / HIGH, 1.0));
}
@vertex fn crownVertex(@builtin(vertex_index) corner: u32, @location(0) pos: vec2f, @location(1) crown: vec2f) -> HighOut {
  var out: HighOut;
  let c = centred(corner);
  out.clip = above(pos + c * crown.x);
  out.high = 1.7 * crown.x;
  out.at = c;
  // A wood on a hill is painted dark under its trees already, and stands
  // over the streets and not among them.
  if (crown.y >= 32.0) { out.clip = nowhere; }
  return out;
}
// A crown is round, and highest in the middle.
@fragment fn crownFragment(i: HighOut) -> @location(0) vec4f {
  let d = dot(i.at, i.at);
  if (d >= 1.0) { discard; }
  return vec4f(min(i.high * sqrt(1.0 - d) / HIGH, 1.0));
}
// The light of a street lamp on the ground about it, as a lamp throws it
// from MAST units up: most under the lamp, and gone POOL units away. A
// lamp on a busier road is brighter.
const POOL = 14.0;
const MAST = 3.7;
@vertex fn poolVertex(v: PointIn) -> HighOut {
  var out: HighOut;
  let c = centred(v.corner);
  out.clip = above(v.pos.xy + c * POOL);
  out.high = min(1.0, 0.45 + 0.07 * v.size.x);
  out.at = c * POOL;
  return out;
}
@fragment fn poolFragment(i: HighOut) -> @location(0) vec4f {
  let d = length(i.at);
  let fall = pow(1.0 + d * d / (MAST * MAST), -1.5) * (1.0 - smoothstep(0.55 * POOL, POOL, d));
  return vec4f(0.0, 0.0, 0.6 * i.high * fall, 0.0);
}

// ---- Points: moving lights, warning lights, glints, lamps ----

struct PointIn {
  @builtin(vertex_index) corner: u32,
  @location(0) pos: vec3f,
  @location(1) size: vec2f,
  @location(2) inner: vec4f,
  @location(3) outer: vec4f,
  // 0 the head of a trip, 1 a warning light, 2 a glint on the water, 3 a lamp
  // and 4 the light on a landmark (cityMesh.ts).
  @location(4) kind: vec4u,
};
// 'at' is the place in the round of the light, in pixels from its middle, and
// 'shape' holds what the kind needs: how far it reaches and how strong it is.
struct PointOut {
  @builtin(position) clip: vec4f,
  @location(0) at: vec2f,
  @location(1) @interpolate(flat) shape: vec4f,
  @location(2) @interpolate(flat) inner: vec4f,
  @location(3) @interpolate(flat) outer: vec4f,
  @location(4) @interpolate(flat) kind: u32,
};
@vertex fn pointVertex(v: PointIn) -> PointOut {
  var out: PointOut;
  let kind = v.kind.x;
  var s: vec2f;
  var reach = vec2f(0.0);
  var lift = 2.0 * G.px;
  out.inner = v.inner;
  out.outer = v.outer;
  out.kind = kind;
  if (kind == 0u) {
    s = v.pos.xy * G.px;
    reach = vec2f(v.size.y * G.px + 1.0);
    out.shape = vec4f(v.size * G.px, 0.0, 0.0);
  } else if (kind == 1u) {
    // A small lamp on the roof, steady and dim, that flashes sharply and
    // dies away. From far it is small against its tower, as a real one is.
    let scale = (0.75 + 0.5 * ease((G.zoom - 1.0) / 3.0)) * G.px;
    let u = fract(G.time / 2.6 + v.size.x / 6.2832);
    let flash = select(exp(-(u - 0.035) / 0.14), u / 0.035, u < 0.035);
    s = ground(v.pos.xy) - vec2f(0.0, v.pos.z * G.zoom * G.px + 2.0 * scale);
    reach = vec2f((7.0 + 7.0 * flash) * scale);
    out.shape = vec4f(reach.x, scale, flash, G.air);
    lift = -1.0;
  } else if (kind == 4u) {
    // The floodlights of a landmark, on the ground round it.
    s = ground(v.pos.xy);
    reach = vec2f(max(1.7 * v.size.x * G.zoom, 10.0) * G.px);
    out.shape = vec4f(reach.x, G.air, 0.0, 0.0);
  } else if (kind == 2u) {
    // A short level stroke that comes and goes.
    let wave = sin(G.time * 1.5 + v.size.x);
    let strength = ease((wave - 0.25) / 0.75) * 0.54 * ease((G.zoom - 0.4) / 0.5);
    s = ground(v.pos.xy);
    reach = vec2f(clamp(0.9 + G.zoom * 0.55, 1.0, 3.2) * G.px + 1.0, G.px + 1.0);
    out.shape = vec4f(reach.x - 1.0, strength, 0.0, 0.0);
    if (strength <= 0.0) { reach = vec2f(0.0); }
  } else {
    // A lamp and its pool. Seen from far, fewer of them stay lit: each
    // knows the distance it is seen from, and comes on as the view nears.
    let i = v.size.x;
    let far = max(0.0, log2(16.0 / (30.0 * G.zoom)));
    var strength = min(1.0, 0.45 + 0.07 * i) * clamp(v.size.y + 1.0 - far, 0.0, 1.0);
    if (i < 7.0) { strength *= ease((G.detail - 0.4) / 0.2); }
    let unit = clamp(0.7 + G.zoom * 0.55, 1.0, 2.6) * G.px;
    s = ground(v.pos.xy);
    reach = vec2f(7.5 * unit);
    out.shape = vec4f(unit, strength, 0.0, 0.0);
    if (strength <= 0.0) { reach = vec2f(0.0); }
  }
  if (reach.x <= 0.0) {
    out.clip = nowhere;
    return out;
  }
  let c = centred(v.corner);
  out.at = c * reach;
  out.clip = place(s + c * reach, s.y + lift);
  // A warning light is seen over whatever stands in front of it.
  if (lift < 0.0) { out.clip.z = 0.0; }
  return out;
}
// The traffic of the idle city (flowSteps in cityMesh.ts). A row is one
// place a light may be on one street: 'row' holds where the street begins
// on its run, the step between its places, which of them this is and how
// much the street carries; 'ends' what the streets before and after carry.
const grain = ${number(grain)};
// How strongly a light of a rank shows on a street that carries so much, told
// in doublings; less than nothing for a street that carries none this way.
fn kept(carried: f32, rank: f32) -> f32 {
  if (carried < 0.0) { return 0.0; }
  let gap = ${number(GAP)} / (1.0 + ${number(CLOSER)} * carried);
  return clamp(rank + 1.0 - log2(gap / (grain * G.zoom)), 0.0, 1.0);
}
@vertex fn flowVertex(@builtin(vertex_index) corner: u32, @location(0) a: vec2f, @location(1) b: vec2f, @location(2) row: vec4f, @location(3) beside: vec3f) -> PointOut {
  var out: PointOut;
  out.clip = nowhere;
  let pace = row.y;
  let n = i32(ceil((row.x - G.flow) / pace)) + i32(row.z);
  let d = f32(n) * pace + G.flow - row.x;
  let len = distance(a, b);
  if (d >= len || G.idle <= 0.0) { return out; }
  let rank = min(12.0, round(log2(pace / grain)) + f32(min(countTrailingZeros(u32(n)), 12u)));
  // A light that the street ahead will not keep goes out on the way there,
  // and one the street behind did not carry comes on after the corner.
  let here = kept(row.w, rank);
  let reach = min(len * 0.5, 14.0 / G.zoom);
  let strength = min(
    mix(min(here, kept(beside.x, rank)), here, clamp(d / reach, 0.0, 1.0)),
    mix(min(here, kept(beside.y, rank)), here, clamp((len - d) / reach, 0.0, 1.0)),
  )
    // A light that would be gone a moment after it came is a flicker, not
    // traffic: a run has lights once it is long enough on screen for one
    // to be followed along it.
    * ease((beside.z * G.zoom - 50.0) / 70.0) * G.idle;
  if (strength <= 0.003) { return out; }
  let p0 = ground(a);
  let p1 = ground(b);
  let dir = (p1 - p0) / max(length(p1 - p0), 1e-6);
  // Each way keeps to its own side of the road.
  let s = mix(p0, p1, d / len) + vec2f(-dir.y, dir.x) * 0.9 * G.px;
  let c = centred(corner);
  let size = 3.0 * G.px + 1.0;
  out.at = c * size;
  out.clip = place(s + c * size, s.y + 2.0 * G.px);
  out.shape = vec4f(1.0 * G.px, 3.0 * G.px, 0.0, 0.0);
  // Kept low: these say that the roads are in use and which way, and the
  // roads, the lamps and a selection's own lights are read before them.
  out.inner = vec4f(rgb(206.0, 222.0, 240.0), 0.24 * strength);
  out.outer = vec4f(rgb(206.0, 222.0, 240.0), 0.03 * strength);
  out.kind = 0u;
  return out;
}
@fragment fn pointFragment(i: PointOut) -> @location(0) vec4f {
  let r = length(i.at);
  if (i.kind == 0u) {
    let halo = i.outer.a * cover(i.shape.y, r);
    let core = i.inner.a * cover(i.shape.x, r);
    return over(vec4f(i.outer.rgb * halo, halo), vec4f(i.inner.rgb * core, core));
  }
  if (i.kind == 1u) {
    let scale = i.shape.y;
    let flash = i.shape.z;
    let strength = i.shape.w;
    let red = rgb(255.0, 58.0, 40.0);
    // The light around the lamp, one smooth falloff.
    let t = r / i.shape.x;
    let fall = select(mix(0.28, 0.0, clamp((t - 0.3) / 0.7, 0.0, 1.0)), mix(0.69, 0.28, t / 0.3), t < 0.3);
    var c = vec4f(red, 1.0) * fall * strength * (0.4 + 0.6 * flash);
    // The lamp, and the white of it while it flashes.
    c = coat(c, red, strength * (0.8 + 0.2 * flash) * cover(2.6 * scale, r));
    c = coat(c, rgb(255.0, 225.0, 218.0), strength * flash * cover(1.4 * scale, r));
    return c;
  }
  if (i.kind == 4u) {
    // Warm, strongest at the foot of the monument and gone at the edge.
    let t = clamp(1.0 - r / i.shape.x, 0.0, 1.0);
    return vec4f(rgb(255.0, 214.0, 170.0) * (0.13 * t * t * i.shape.y), 0.0);
  }
  if (i.kind == 2u) {
    let a = i.shape.y * cover(i.shape.x, abs(i.at.x)) * cover(0.5 * G.px, abs(i.at.y));
    return vec4f(rgb(191.0, 230.0, 247.0) * a, a);
  }
  let d = r / i.shape.x;
  let pool = 0.05 * (1.0 - smoothstep(4.0, 7.5, d)) + 0.09 * (1.0 - smoothstep(1.2, 3.5, d));
  let core = 0.6 * cover(0.55 * i.shape.x, r);
  // Light is added to the road and takes nothing away from it.
  return vec4f((rgb(111.0, 159.0, 200.0) * pool + rgb(207.0, 230.0, 250.0) * core) * i.shape.y, 0.0);
}

// ---- Names ----

// A name is a piece of the sheet its letters were painted on once
// (nameSprites.ts), laid on the page in its own pixels. Where a building
// nearer the camera stands in front of it, it shows through faintly: a name
// belongs to the roof it is written on.
@group(1) @binding(0) var letters: texture_2d<f32>;
@group(1) @binding(1) var standing: texture_depth_2d;
struct NameOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) look: vec2f,
};
@vertex fn nameVertex(@builtin(vertex_index) corner: u32, @location(0) box: vec4f, @location(1) cut: vec4f, @location(2) look: vec4f) -> NameOut {
  var out: NameOut;
  let c = square(corner);
  let s = (box.xy + c * box.zw) * G.px;
  out.clip = pixel(s, 0.0);
  out.uv = (cut.xy + c * cut.zw) / vec2f(textureDimensions(letters));
  out.look = vec2f(look.x, select(-1.0, 1.0 - (look.y * G.names + G.depthA) * G.depthB, look.y >= 0.0));
  return out;
}
@fragment fn nameFragment(i: NameOut) -> @location(0) vec4f {
  var c = textureSample(letters, smoothly, i.uv) * i.look.x;
  if (i.look.y >= 0.0) {
    let q = vec2i(i.clip.xy / G.res * vec2f(textureDimensions(standing)));
    if (textureLoad(standing, q, 0) < i.look.y - 2.0 * G.depthB) { c *= 0.3; }
  }
  return c;
}

// ---- The frame: light that spills, air, and the page under it ----

struct ScreenOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
};
@vertex fn screenVertex(@builtin(vertex_index) i: u32) -> ScreenOut {
  var out: ScreenOut;
  let p = vec2f(f32(i32(i) / 2) * 4.0 - 1.0, f32(i32(i) % 2) * 4.0 - 1.0);
  out.clip = vec4f(p, 0.0, 1.0);
  out.uv = vec2f(p.x + 1.0, 1.0 - p.y) * 0.5;
  return out;
}
@group(1) @binding(0) var picture: texture_2d<f32>;
@group(1) @binding(1) var spill: texture_2d<f32>;
// A soft blur over nine pixels in a line with five looks: a look between two
// pixels is given both, and the offsets lie where they are weighed rightly.
const weights = array(0.2270270270, 0.3162162162, 0.0702702703);
const offsets = array(0.0, 1.3846153846, 3.2307692308);
fn blur(uv: vec2f, pace: vec2f) -> vec4f {
  var sum = textureSample(picture, smoothly, uv) * weights[0];
  for (var k = 1; k < 3; k++) {
    sum += textureSample(picture, smoothly, uv + pace * offsets[k]) * weights[k];
    sum += textureSample(picture, smoothly, uv - pace * offsets[k]) * weights[k];
  }
  return sum;
}
// For the chart of the island: the land spread one way by a given stride,
// and two spreads kept side by side.
@fragment fn spread(i: ScreenOut) -> @location(0) vec4f {
  return blur(i.uv, G.spare);
}
@fragment fn pair(i: ScreenOut) -> @location(0) vec4f {
  return vec4f(textureSample(picture, smoothly, i.uv).r, textureSample(spill, smoothly, i.uv).r, 0.0, 1.0);
}
// One sheet on its way to another: as much of the second as 'spare' says.
@fragment fn between(i: ScreenOut) -> @location(0) vec4f {
  return mix(textureSample(picture, smoothly, i.uv), textureSample(spill, smoothly, i.uv), G.spare.x);
}
// A picture kept in the alpha of a sheet that has the rest already.
@fragment fn inAlpha(i: ScreenOut) -> @location(0) vec4f {
  return vec4f(textureSample(picture, smoothly, i.uv).r);
}
@fragment fn blurAcross(i: ScreenOut) -> @location(0) vec4f {
  return blur(i.uv, vec2f(1.0 / f32(textureDimensions(picture).x), 0.0));
}
@fragment fn blurDown(i: ScreenOut) -> @location(0) vec4f {
  return blur(i.uv, vec2f(0.0, 1.0 / f32(textureDimensions(picture).y)));
}
// The ground of the city before, as it was drawn then, laid where the
// same ground lies in this view: the ground is flat, so a picture of it
// from one view is the picture from another, moved, turned and scaled.
struct Before {
  m: vec4f,
  origin: vec2f,
  res: vec2f,
};
@group(1) @binding(1) var<uniform> was: Before;
@fragment fn groundBefore(i: ScreenOut) -> @location(0) vec4f {
  let at = (mat2x2f(was.m.xy, was.m.zw) * (i.uv * G.res) + was.origin) / was.res;
  if (any(at < vec2f(0.0)) || any(at > vec2f(1.0))) { discard; }
  return textureSampleLevel(picture, smoothly, at, 0.0);
}
// The picture of the lit buildings made small, for 'drawnBack': first how
// much of them lies in each block of four pixels by four, and then how
// much lies in the blocks around a block, two on every side and one more
// to the right and below. That is as far as 'taps' reach on a screen of
// two pixels a point. Each look takes in two pixels by two.
@fragment fn veilBlocks(i: ScreenOut) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(picture));
  let c = floor(i.clip.xy) * 4.0 + 2.0;
  var sum = 0.0;
  for (var k = 0; k < 4; k++) {
    let o = vec2f(f32(k % 2), f32(k / 2)) * 2.0 - 1.0;
    sum += textureSampleLevel(picture, smoothly, (c + o) / size, 0.0).r;
  }
  return vec4f(sum);
}
@fragment fn veilAround(i: ScreenOut) -> @location(0) vec4f {
  let size = vec2f(textureDimensions(picture));
  let c = floor(i.clip.xy) + 0.5;
  var sum = 0.0;
  for (var k = 0; k < 9; k++) {
    let o = vec2f(f32(k % 3), f32(k / 3)) * 2.0 - 1.5;
    sum += textureSampleLevel(picture, smoothly, (c + o) / size, 0.0).r;
  }
  return vec4f(sum);
}
// The city as it was drawn when it last stood still, pixel for pixel.
@fragment fn standingStill(i: ScreenOut) -> @location(0) vec4f {
  return textureLoad(picture, vec2i(i.clip.xy), 0);
}
// A gradient through three stops, as premultiplied colour.
fn stops(t: f32, a: vec4f, at: f32, b: vec4f, c: vec4f) -> vec4f {
  let x = clamp(t, 0.0, 1.0);
  let v = select(mix(b, c, (x - at) / (1.0 - at)), mix(a, b, x / at), x < at);
  return vec4f(v.rgb * v.a, v.a);
}
// How strongly the light the city gives off lies over it.
const GLOW = 0.9;
@fragment fn frameFragment(i: ScreenOut) -> @location(0) vec4f {
  let p = i.uv * G.res;
  var c = textureSample(picture, smoothly, i.uv);
  c = vec4f(c.rgb + textureSample(spill, smoothly, i.uv).rgb * GLOW, c.a);
  // Light is kept as it adds up, past what the screen can show, and is
  // brought back here: the city keeps its tones and what is brighter than
  // they are rolls off toward white, so a road many routes share burns
  // paler and wider than a road with one.
  let knee = 0.72;
  c = vec4f(min(c.rgb, vec3f(knee)) + (1.0 - knee) * tanh(max(c.rgb - knee, vec3f(0.0)) / (1.0 - knee)), c.a);
  // Screen-space air: the far edge sinks into the night, the moon's corner
  // keeps a faint glow and a vignette closes the frame.
  // From far enough to see the whole island its far side stands in more
  // air than its near side: the dark is less dark there, and one tone
  // less far from another.
  let far = clamp((G.pool.y - p.y) / G.pool.w + 0.15, 0.0, 1.0);
  let whole = 1.0 - ease((G.pool.w / G.res.y - 0.6) / 0.7);
  let air = 0.3 * G.air * whole * far * sqrt(far);
  c = vec4f(mix(c.rgb, rgb(30.0, 46.0, 64.0) * c.a, air), c.a);
  c *= G.opacity;
  return over(c, textureSample(haze, smoothly, i.uv));
}
// The night over the page: how it veils what is under it, whatever that is. It
// changes with the size of the window and as the view goes into code, and is
// soft enough to be worked out on a small picture that every frame reads.
@group(1) @binding(2) var haze: texture_2d<f32>;
@fragment fn hazeFragment(i: ScreenOut) -> @location(0) vec4f {
  let p = i.uv * G.res;
  let reach = length(G.res);
  let far = stops(p.y / (G.res.y * 0.62), vec4f(rgb(7.0, 16.0, 29.0), 0.55), 0.5, vec4f(rgb(10.0, 21.0, 36.0), 0.19), vec4f(rgb(10.0, 21.0, 36.0), 0.0));
  let moon = stops(length(p - G.res * vec2f(-0.06, -0.1)) / (reach * 0.78), vec4f(rgb(157.0, 192.0, 234.0), 0.14), 0.4, vec4f(rgb(127.0, 166.0, 212.0), 0.047), vec4f(rgb(127.0, 166.0, 212.0), 0.0));
  let rim = stops((length(p - G.res * vec2f(0.48, 0.46)) / reach - 0.3) / 0.38, vec4f(rgb(5.0, 9.0, 14.0), 0.0), 0.6, vec4f(rgb(2.0, 4.0, 7.0), 0.32), vec4f(rgb(2.0, 4.0, 7.0), 0.78));
  return over(over(far * G.air, moon * G.air), rim * G.air);
}
`;
