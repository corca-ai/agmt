// Measures where the time of a frame goes, on the device it is opened on.

type Draw = "draw" | "drawIndexed";
// Whether a call that draws is left out, by its name and what it was given.
type Skip = (method: Draw, given: number[]) => boolean;
// Each trial: what it is called, whether the map moves, and what it changes,
// returning what puts that back.
type Trial = [name: string, moving: boolean, change?: () => () => void];

// A meter laid over the page when its address asks for one (`?meter`), for
// a device that has no tools for looking into a page, such as a tablet. It moves
// the map about by itself, a few seconds at a time, each time with one
// thing left out, and writes down how the frames came: how many a second,
// how long the page's own work took over each, and how long the GPU took
// from being handed a frame to having drawn it. What it leaves out says
// where the time of a frame goes on that device.
//
// `nudge(dx, dy)` moves the map as a hand would.
export function meter(
  host: HTMLElement,
  nudge: (dx: number, dy: number) => void,
) {
  const box = document.createElement("pre");
  box.style.cssText =
    "position:absolute;left:50%;top:8px;transform:translateX(-50%);z-index:9;margin:0;" +
    "padding:10px 14px;background:#000d;color:#dfe;font:12px/1.5 ui-monospace,Menlo,monospace;" +
    "border-radius:8px;pointer-events:none;white-space:pre;max-width:96vw;overflow:hidden";
  host.append(box);
  const lines: string[] = [];
  const say = (line: string, last = false) => {
    if (last) lines[lines.length - 1] = line;
    else lines.push(line);
    box.textContent = lines.join("\n");
  };

  // How long the GPU takes over what it is handed.
  let gpu: number[] = [];
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (...given) {
    const began = performance.now(),
      done = submit.apply(this, given);
    this.onSubmittedWorkDone().then(
      () => gpu.push(performance.now() - began),
      () => {},
    );
    return done;
  };
  // What is left out of a frame.
  let skip: Skip | null = null;
  for (const method of ["draw", "drawIndexed"] as Draw[]) {
    const draw = GPURenderPassEncoder.prototype[method];
    GPURenderPassEncoder.prototype[method] = function (
      this: GPURenderPassEncoder,
      ...given: any
    ) {
      if (!skip?.(method, given)) draw.apply(this, given);
    };
  }
  const without = (left: Skip) => () => {
    skip = left;
    return () => (skip = null);
  };
  // How long the page works for a frame.
  let script = 0;
  const later = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (work) =>
    later((time) => {
      const began = performance.now();
      work(time);
      script += performance.now() - began;
    });

  const hidden = (...which: string[]) => {
    const layers = which.flatMap((query) => [
      ...host.querySelectorAll<HTMLElement>(query),
    ]);
    for (const layer of layers) layer.style.visibility = "hidden";
    return () => {
      for (const layer of layers) layer.style.visibility = "";
    };
  };
  // A kind of drawing is told by the number of its corners: six for the
  // rectangles of roads and lights, and three for one triangle over the whole
  // screen. What is drawn by a list of corners is a mesh.
  const trials: Trial[] = [
    ["at rest", false],
    ["moving", true],
    ["moving, no grain over it", true, () => hidden(".grain")],
    [
      "moving, 2D layers hidden",
      true,
      () => hidden("canvas:not(.city)", ".grain"),
    ],
    ["moving, nothing drawn", true, without(() => true)],
    [
      "moving, no quads (roads, lights)",
      true,
      without((method, [count]) => method === "draw" && count === 6),
    ],
    [
      "moving, no meshes (buildings, land)",
      true,
      without((method) => method === "drawIndexed"),
    ],
    [
      "moving, no full-screen passes",
      true,
      without((method, [count]) => method === "draw" && count === 3),
    ],
    ["moving, again", true],
  ];
  const middle = (list: number[]) =>
    list.sort((a, b) => a - b)[list.length >> 1] ?? 0;
  function run(k: number) {
    if (k === trials.length) return say("done");
    const [name, moving, change] = trials[k],
      back = change?.();
    say(name + " …");
    // The first frames after a change still pay for it, and are not counted.
    setTimeout(() => {
      gpu = [];
      script = 0;
      const stamps: number[] = [],
        began = performance.now();
      let angle = 0;
      (function frame(now) {
        stamps.push(now);
        if (performance.now() - began < 2500) {
          if (moving) {
            angle += 0.12;
            nudge(7 * Math.cos(angle), 7 * Math.sin(angle));
          }
          return later(frame);
        }
        const gaps = stamps.slice(1).map((t, i) => t - stamps[i]),
          count = gaps.length || 1;
        say(
          name.padEnd(38) +
            (1000 / (gaps.reduce((a, b) => a + b, 0) / count))
              .toFixed(0)
              .padStart(4) +
            " frames/s  worst gap " +
            Math.max(0, ...gaps)
              .toFixed(0)
              .padStart(3) +
            " ms  page " +
            (script / count).toFixed(1).padStart(5) +
            " ms  GPU " +
            middle(gpu).toFixed(1).padStart(5) +
            " ms (" +
            gpu.length +
            ")",
          true,
        );
        back?.();
        run(k + 1);
      })(began);
    }, 400);
  }
  const canvases = [...host.querySelectorAll("canvas")]
    .map((c) => c.width + "×" + c.height)
    .join("  ");
  say(
    innerWidth +
      "×" +
      innerHeight +
      " at " +
      devicePixelRatio +
      "  isolated " +
      !!globalThis.crossOriginIsolated +
      "  threads " +
      navigator.hardwareConcurrency,
  );
  say("canvases " + canvases);
  navigator.gpu
    ?.requestAdapter()
    .then((adapter) => {
      const { vendor, architecture, device, description } = adapter?.info ?? {};
      say(
        "GPU " +
          [vendor, architecture, device, description].filter(Boolean).join(" "),
      );
    })
    .catch(() => {})
    .finally(() => setTimeout(run, 2500, 0));
}
