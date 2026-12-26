import type { CityMesh } from "./cityMesh.ts";
import type { CityBuffers, Kit } from "./cityPipes.ts";
import { MASK, SAMPLES, SHEET, workbench } from "./cityPipes.ts";
import { SLOT } from "./cityShaders.ts";

// How high the city stands round every place, which is how much of the sky
// that place cannot see. Everything that stands is drawn from above, as high
// as it is, and spread twice: a little, for what is right beside a place, and
// a long way, for its neighbourhood. That is far too much work for a frame,
// so it is kept on a sheet that a frame only reads.
//
// There are two such sheets. One holds the whole city. The other, the close
// one, holds the part of it that a near view shows, in cells fine enough for
// the shade at the foot of a building.

// The city the sheets are made of. `buildings` is the group that tells the
// shaders the heights.
export interface Standing {
  mesh: CityMesh;
  buffers: CityBuffers;
  buildings: GPUBindGroup;
}
// A sheet of cells, laid over a stretch of the map.
interface Cells {
  columns: number;
  rows: number;
  // How much of the map a cell covers.
  cell: number;
}
type MakeSheet = (
  format: GPUTextureFormat,
  usage: number,
  sampleCount?: number,
) => GPUTexture;
// The sheet of the whole city.
interface Whole {
  // The stretch of the map it lies over.
  over: CityMesh["skyline"];
  // What a frame reads.
  shown: GPUTexture;
  view: GPUTextureView;
  // What `shown` sets out from and what it is on its way to. These and
  // `work`, the pictures it is worked out on, are there only while the city
  // changes.
  from: GPUTexture | null;
  to: GPUTexture | null;
  work: GPUTexture[] | null;
  // What `shown` is painted from: `to` alone, or `from` and `to` mixed.
  arrived: GPUBindGroup | null;
  mixed: GPUBindGroup | null;
  // How much of `to` it shows, and when it was last painted.
  along: number | undefined;
  painted: number;
}
// The close sheet, and the corner of the map it lies at.
interface Close {
  shown: GPUTexture;
  view: GPUTextureView;
  work: GPUTexture[] | null;
  x: number;
  y: number;
  made: number;
}

// How far one pass of the blur in the shaders spreads a picture, in steps of
// its stride.
const SPREAD = 1.637;
// How far the city is spread, in units of the map: for what stands beside a
// place, for its neighbourhood, and on the close sheet for the line in which
// a wall meets the ground.
const BESIDE = 2.2,
  NEIGHBOURHOOD = 9,
  FOOT = 0.9;
// Where one commit follows another sooner than this many milliseconds, the
// skyline is worked out only this often: a commit changes little of it.
const APART = 200;
// How many milliseconds the city has to be left alone before the pictures the
// sheets are worked out on are given up. They take several times the memory
// of the sheets themselves.
const KEEP = 3000;
const CLOSE = { columns: 2048, rows: 2048, w: 1024, h: 1024, cell: 0.5 };

const between = (low: number, value: number, high: number) =>
  Math.min(high, Math.max(low, value));

// `view` is the buffer through which the shaders are told each step, and
// `group` the group that holds it. `rebind` is called when there is another
// sheet to read, and `changed` when a sheet shows something else than before.
export function citySky(
  kit: Kit,
  view: GPUBuffer,
  group: GPUBindGroup,
  rebind: (whole?: GPUTextureView, close?: GPUTextureView) => void,
  changed: () => void,
) {
  const { device, pipes, bind } = kit,
    { told, tell, stage, redraw, lookDown, spread } = workbench(
      kit,
      view,
      group,
    );
  let mesh: CityMesh,
    buffers: CityBuffers,
    buildings: GPUBindGroup,
    // Whether the city changes so fast that nobody could see its finest
    // detail.
    hurried = false;

  const makeSheet =
    ({ columns, rows }: Cells): MakeSheet =>
    (format, usage, sampleCount = 1) =>
      device.createTexture({
        size: [columns, rows],
        format,
        sampleCount,
        usage,
      });
  // The pictures a sheet is worked out on: everything that stands, with its
  // edges smoothed and then with one sample to a cell, a picture to spread
  // through, and the two spreads.
  function workings(make: MakeSheet) {
    const { RENDER_ATTACHMENT, TEXTURE_BINDING } = GPUTextureUsage;
    return [
      make(MASK, RENDER_ATTACHMENT, SAMPLES),
      ...[0, 1, 2, 3].map(() =>
        make(MASK, RENDER_ATTACHMENT | TEXTURE_BINDING),
      ),
    ];
  }
  // Works out how high the city stands round every place of a stretch of the
  // map, onto the sheet `to`. `told` already says where the stretch lies.
  // The close sheet is told besides what stands within a step of a place.
  function paint(
    cell: number,
    work: GPUTexture[],
    to: GPUTexture,
    close = false,
  ) {
    const [many, high, half, near, far] = work.map((t) => t.createView());
    stage({ view: many, resolveTarget: high, storeOp: "discard" }, (pass) => {
      pass.setPipeline(pipes.skyline);
      pass.setBindGroup(1, buildings);
      pass.setVertexBuffer(0, buffers.buildings);
      pass.setIndexBuffer(buffers.buildingIndex, "uint32");
      pass.drawIndexed(mesh.buildings.count);
      // The groves come last among the trees.
      const [from, groves] = mesh.ranges.groves,
        [, trees] = mesh.ranges.trees;
      if (trees + groves) {
        pass.setPipeline(pipes.crowns);
        pass.setVertexBuffer(0, buffers.trees);
        pass.draw(6, from + groves);
      }
    });
    // Across and then down, each round twice as far as the one before: the
    // first is short enough for the next to find nothing sharp. `sigma` is
    // how far all of them spread it together, in units of the map.
    const widely = (
      from: GPUTextureView,
      to: GPUTextureView,
      sigma: number,
    ) => {
      let rounds = 1,
        reach = 1;
      while (sigma / cell / (SPREAD * reach) > 1.25)
        reach = Math.sqrt((4 ** ++rounds - 1) / 3);
      const pace = sigma / cell / (SPREAD * reach);
      for (let k = 0; k < rounds; k++)
        spread(k ? to : from, half, to, pace * 2 ** k);
    };
    widely(high, near, BESIDE);
    widely(high, far, NEIGHBOURHOOD);
    stage({ view: to.createView() }, (pass) => {
      redraw(pipes.paired, bind("pair", near, far))(pass);
      // The lamps light the ground they stand on.
      const [from, count] = mesh.ranges.lamps;
      if (!count) return;
      pass.setPipeline(pipes.pools);
      pass.setVertexBuffer(0, buffers.points);
      pass.draw(6, count, 0, from);
    });
    if (!close) return;
    widely(high, near, FOOT);
    stage(
      { view: to.createView(), loadOp: "load" },
      redraw(pipes.inAlpha, bind("picture", near)),
    );
  }

  // The sheet of the whole city.
  //
  // Buildings on their way to other heights take the shade about them along:
  // the sheet sets out from what it showed (`from`) for what is to stand
  // (`to`), and is as far along as they are.
  let whole: Whole | null = null,
    // Whether what is to stand is yet to be worked out.
    stale = false,
    // Whether the buildings have set out anew since the last frame.
    handed = false,
    // Whether the sheet shown is still on its way.
    mixing = false,
    // How far the buildings had come when the sheet set out.
    base = 0,
    // When what is to stand was last worked out.
    worked = -Infinity,
    idle: ReturnType<typeof setTimeout> | number = 0;
  // Gives up everything but the sheet that is shown.
  function release() {
    if (!whole) return;
    for (const t of [...(whole.work ?? []), whole.from, whole.to]) t?.destroy();
    whole.work = whole.from = whole.to = whole.arrived = whole.mixed = null;
  }
  function settle() {
    if (stale || mixing) idle = setTimeout(settle, KEEP);
    else release();
  }
  // The sheet for the land the city lies on now, and whether it lies there
  // for the first time.
  function laid(): [sheet: Whole, fresh: boolean] {
    const over = mesh.skyline,
      { columns, rows, x, y, w, h } = over,
      was = whole?.over;
    if (
      whole &&
      was!.columns === columns &&
      was!.rows === rows &&
      was!.x === x &&
      was!.y === y &&
      was!.w === w &&
      was!.h === h
    )
      return [whole, false];
    if (!whole || was!.columns !== columns || was!.rows !== rows) {
      const { RENDER_ATTACHMENT, TEXTURE_BINDING, COPY_SRC } = GPUTextureUsage;
      stale = true;
      mixing = false;
      release();
      whole?.shown.destroy();
      const shown = makeSheet(over)(
        SHEET,
        RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_SRC,
      );
      whole = {
        over,
        shown,
        view: shown.createView(),
        from: null,
        to: null,
        work: null,
        arrived: null,
        mixed: null,
        along: undefined,
        painted: -Infinity,
      };
      rebind(whole.view, closer?.view);
    }
    whole.over = over;
    lookDown(over);
    return [whole, true];
  }
  // Brings the sheet up to the buildings as they are at this frame, which
  // have come `grow` of the way to their heights. Returns what it has to be
  // painted from in this frame, if at all; `view` then tells how much of it.
  function follow(grow: number, now: number) {
    if (!stale && !handed && !mixing) return null;
    const { RENDER_ATTACHMENT, TEXTURE_BINDING, COPY_DST } = GPUTextureUsage,
      [sheet, fresh] = laid(),
      make = makeSheet(sheet.over);
    // A sheet of other land has nothing to set out from, and buildings that
    // are where they are to be have nothing to take it along.
    const moving = !fresh && grow < 1,
      due =
        stale &&
        (!moving || !sheet.to || now - worked >= (hurried ? 4 : 1) * APART);
    if (moving && (handed || due)) {
      // It sets out again from what it shows.
      sheet.from ??= make(SHEET, TEXTURE_BINDING | COPY_DST);
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToTexture(
        { texture: sheet.shown },
        { texture: sheet.from },
        [sheet.over.columns, sheet.over.rows],
      );
      device.queue.submit([encoder.finish()]);
      base = grow;
      mixing = true;
      sheet.along = undefined;
    }
    handed = false;
    if (due) {
      stale = false;
      worked = now;
      clearTimeout(idle);
      idle = setTimeout(settle, KEEP);
      sheet.work ??= workings(make);
      if (!sheet.to) {
        sheet.to = make(SHEET, RENDER_ATTACHMENT | TEXTURE_BINDING);
        sheet.arrived = sheet.mixed = null;
      }
      paint(sheet.over.cell, sheet.work, sheet.to);
      mixing = true;
      sheet.along = undefined;
      if (!moving) base = 1;
    }
    if (!mixing) return null;
    const along =
      moving && base < 1 ? between(0, (grow - base) / (1 - base), 1) : 1;
    if (along >= 1) mixing = false;
    // A shade moves slowly: on its way it is painted thirty times a second
    // at the most, and once more where it arrives.
    else if (now - sheet.painted < 30) return null;
    if (along === sheet.along) return null;
    sheet.along = along;
    sheet.painted = now;
    told.set([along, 0], SLOT.spare);
    tell();
    changed();
    const to = () => sheet.to!.createView();
    return along >= 1
      ? (sheet.arrived ??= bind("pair", to(), to()))
      : (sheet.mixed ??= bind("pair", sheet.from!.createView(), to()));
  }

  // The close sheet. It holds a good deal more than the window and is made
  // again when the view leaves it. It is of a city that stands still: while
  // buildings are on their way the sheet of the whole city is read, and the
  // close one comes back when they have arrived.
  let closer: Close | null = null,
    // Whether the city is no longer the one the close sheet was made of.
    spoilt = true,
    // How much it is read in place of the other.
    much = 0,
    // How much of the shade right beside a building there is.
    beside = 1,
    ticked = 0,
    // Whether either of the two is still changing.
    arriving = false,
    putAway: ReturnType<typeof setTimeout> | number = 0;
  // The stretch of the map in the window, and below it as far as a building
  // that rises into the window may stand.
  function windowed(globals: Float32Array) {
    const [a, b, c, d, ox, oy, W, H, z, r] = globals,
      det = a * d - b * c,
      low = H + mesh.tallest * z * r;
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const [x, y] of [
      [0, 0],
      [W, 0],
      [0, low],
      [W, low],
    ]) {
      const u = (d * (x - ox) - c * (y - oy)) / det,
        v = (a * (y - oy) - b * (x - ox)) / det;
      left = Math.min(left, u);
      right = Math.max(right, u);
      top = Math.min(top, v);
      bottom = Math.max(bottom, v);
    }
    return { left, top, right, bottom };
  }
  // Makes the close sheet round the middle of what the window shows.
  function closeOn(x: number, y: number, now: number) {
    const { RENDER_ATTACHMENT, TEXTURE_BINDING } = GPUTextureUsage,
      make = makeSheet(CLOSE);
    if (!closer) {
      const shown = make(SHEET, RENDER_ATTACHMENT | TEXTURE_BINDING);
      closer = { shown, view: shown.createView(), work: null, x, y, made: now };
      rebind(whole?.view, closer.view);
    }
    const sheet = closer;
    sheet.work ??= workings(make);
    // Whole steps, so that a place falls in the same cell again.
    sheet.x = 8 * Math.round((x - CLOSE.w / 2) / 8);
    sheet.y = 8 * Math.round((y - CLOSE.h / 2) / 8);
    sheet.made = now;
    const before = told.slice();
    lookDown({ ...CLOSE, x: sheet.x, y: sheet.y });
    paint(CLOSE.cell, sheet.work, sheet.shown, true);
    // The frame may still have to paint the sheet of the whole city, which
    // reads what was told for that.
    told.set(before);
    tell();
    spoilt = false;
    changed();
    clearTimeout(putAway);
    putAway = setTimeout(() => {
      for (const t of sheet.work ?? []) t.destroy();
      sheet.work = null;
    }, KEEP);
  }
  // Makes the close sheet if the view needs one, and tells `globals` where it
  // lies and how much of it is read.
  function near(globals: Float32Array, now: number) {
    const since = Math.min(100, now - ticked);
    ticked = now;
    const { left, top, right, bottom } = windowed(globals);
    // It comes in as the window gets narrower than 820 units of the map, and
    // is all there at 660.
    const span = Math.max(right - left, bottom - top),
      room = between(0, (820 - span) / 160, 1),
      settled =
        !hurried && globals[SLOT.grow] >= 1 && globals[SLOT.opacity] > 0;
    if (settled && room > 0) {
      const edge = 0.05 * CLOSE.w,
        outside =
          !closer ||
          left < closer.x + edge ||
          top < closer.y + edge ||
          right > closer.x + CLOSE.w - edge ||
          bottom > closer.y + CLOSE.h - edge;
      if (spoilt || (outside && now - closer!.made > 150))
        closeOn((left + right) / 2, (top + bottom) / 2, now);
    }
    const to = settled && !spoilt ? room : 0;
    // It comes and goes in a quarter of a second.
    much += between(-since / 250, to - much, since / 250);
    if (closer)
      globals.set([closer.x, closer.y, 1 / CLOSE.w, 1 / CLOSE.h], SLOT.near);
    globals[SLOT.close] = much * much * (3 - 2 * much);
    globals[SLOT.fine] = hurried ? 0 : 1;
    // The shade beside a building is drawn where the building is to stand.
    // In a city that hurries none has got there yet, and the shade would lie
    // on the open ground as a stain.
    const shade = hurried ? 0.12 : 1;
    beside += between(-since / 400, shade - beside, since / 400);
    globals[SLOT.beside] = beside;
    arriving = much !== to || beside !== shade;
  }
  return {
    follow,
    near,
    // Another city, or the same one with other buildings.
    build(next: Standing) {
      ({ mesh, buffers, buildings } = next);
      stale = handed = spoilt = true;
    },
    // The buildings have set out for other heights.
    stand() {
      stale = handed = spoilt = true;
    },
    hurry(on: boolean) {
      hurried = on;
    },
    // The sheet of the whole city, for the frame to paint.
    get sheet() {
      return whole!.view;
    },
    get arriving() {
      return arriving;
    },
    destroy() {
      clearTimeout(idle);
      clearTimeout(putAway);
    },
  };
}
