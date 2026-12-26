<script lang="ts">
  // The page: the city on its canvases, the camera over it, what is selected
  // in it, and the drawing of frames. The bar, the legend, the search and the
  // panels are components of their own, which are given what they show.
  import type {
    Building,
    Link,
    Model,
    Place,
    Plan,
    Point,
    Project,
    Refs,
    Site,
    Status,
    View,
  } from "./types.ts";
  import type { ActiveCall } from "./inlineCalls.ts";
  import type { Panel } from "./projectCode.ts";
  import { cityEnd, depth, near, turn, facing } from "./cityCamera.ts";
  import { cityGpu } from "./cityGpu.ts";
  import type { CityMesh } from "./cityMesh.ts";
  import {
    viewState,
    restoreView,
    readView,
    writeView,
    viewKey,
    hashParams,
    recall,
    remember,
  } from "./projectView.ts";
  import { drawCodeLinks } from "./codeLinks.ts";
  import { onMount, untrack, tick } from "svelte";
  import { meter } from "./meter.ts";
  import { tips } from "./tips.ts";
  import {
    constrain,
    graphWheel,
    pan,
    zoom as zoomAtPointer,
    overview,
    travelShare,
  } from "./viewport.ts";
  import { projectRenderer } from "./projectRender.ts";
  import { standing } from "./timeline.ts";
  import ProjectCode from "./ProjectCode.svelte";
  import {
    cameraStep,
    filePanel,
    centerCode,
    codeZoom,
    columnZoom,
    foldedZoom,
    nextCodeZoom,
    sourceLayout,
    sourceY,
    samePage,
    lineAnchor,
    transitionAnchor,
  } from "./projectCode.ts";
  import CityBar from "./CityBar.svelte";
  import MapControls from "./MapControls.svelte";
  import MapKey from "./MapKey.svelte";
  import MapTip from "./MapTip.svelte";
  import PlaceInfo from "./PlaceInfo.svelte";
  import ReviewList from "./ReviewList.svelte";
  import { playback, type Next } from "./playback.svelte.ts";
  import type { Painter, Renderer } from "./playback.svelte.ts";
  import { pastAsked } from "./pastAsked.svelte.ts";
  import { press } from "./placeText.ts";
  import { sight, sightAsked } from "./sights.ts";
  import type { Ground, Sight } from "./sights.ts";
  import { seek } from "./model.ts";
  import { identity } from "./spatial.ts";
  import { colors as CHANGE, survey, SIDES } from "./review.ts";
  import { branches } from "./load.ts";

  interface Props {
    project: Project;
    plan: Plan;
    model: Model;
    shapes: Building[];
    mesh?: CityMesh;
    grown?: () => Promise<void>;
    left?: Left;
  }
  // What the user is in the middle of (`leaving`).
  interface Left {
    query: string;
    paused: boolean;
    helping: boolean;
    typing: boolean;
  }
  type Timer = ReturnType<typeof setTimeout>;
  // A zoom that goes on over several events, and what it holds in its place.
  interface Gesture extends Point {
    view: View;
    target: Place | null | undefined;
    inward: boolean;
    goal?: View;
    time?: number;
  }
  // Only Safari has these events.
  interface GestureEvent extends MouseEvent {
    scale: number;
  }

  // The colours of what a search found, and of the files that the commit
  // being played added and changed.
  const FOUND = "#ff8fd6",
    ADDED = CHANGE.added,
    MODIFIED = "#f2b457";
  // Lists that scroll by themselves: over them the wheel does not move the map.
  const LISTS = ".project-neighbors, #results, .review-rows, .city-key.open";

  // `model` is the city laid out before the page was made (main.ts), with its
  // buildings and its mesh, and `plan` is what one layout leaves for the next
  // to start from. `grown` puts the city with its past in the place of this one,
  // and `left` is what the user was doing in the one before (`leaving`).
  let {
    project: opened,
    plan,
    model: first,
    shapes,
    mesh,
    grown,
    left,
  }: Props = $props();
  // The city shown. Playing and reviewing put another in its place (`swap`).
  let project = $state.raw<Project>(untrack(() => opened));
  let model = $state.raw<Model>(untrack(() => first));
  // How many times another city has taken the place of the one shown.
  let swaps = $state(0);

  // Whether the system asks for less motion. That can change at any time.
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");

  // The canvases, from the lowest to the highest: the city, what the page
  // draws over it itself, the names, and the links between lines of code.
  let host: HTMLElement,
    city: HTMLCanvasElement,
    canvas: HTMLCanvasElement,
    lettering: HTMLCanvasElement,
    links: HTMLCanvasElement,
    renderer: Renderer,
    // What draws the city on the GPU, once there is one.
    painter: Painter | null | undefined;
  // The city is drawn by the GPU, or not at all.
  let unsupported = $state<boolean | "lost">(false);
  // Whether the page has been taken down.
  let gone = false;

  // The camera: where it is, where it is going, and the place it keeps
  // steady on the way.
  let view: View,
    goal: View,
    anchor: Place | null | undefined,
    width = 0,
    height = 0,
    // The view of the whole island (`overview`), and its scale.
    home: View,
    fitScale: number;
  // Which way the camera is told to face, and which way it faces by now. A
  // city that takes the place of another on the same page (main.ts) is seen
  // from the side the other was seen from.
  let heading = facing(),
    bearing = $state(facing());
  // Whether the city is seen otherwise than whole.
  let away = $state(false);
  // Whether the city is seen, and not only what is written in a file.
  let showCity = $state(true);

  // `hover` is whatever lies under the pointer, a piece of road included.
  // A selected road is kept apart in `via`: `picked` is always a place the
  // camera can travel to and the view can be saved with.
  let hover = $state.raw<Place | null>(null),
    picked = $state.raw<Place | null>(null),
    via = $state.raw<Place | null>(null);
  let pinned = $derived(via ?? picked);
  // Null where nothing is selected and nothing lies under the pointer. It is
  // typed as if it were always there because every reader checks that first,
  // mostly by way of `pinned`, which the type checker cannot follow.
  let info = $derived((pinned ?? hover) as Place);
  // Which list of dependencies is unfolded in the panel of the selection.
  let list = $state<"" | "incoming" | "outgoing">("");
  // The call that is selected in the code.
  let activeCall = $state.raw<ActiveCall | null>(null);
  // Where the pointer is, so that what lies under it is told beside it.
  let pointer = $state.raw<Point & { left?: boolean; above?: boolean }>({
    x: 0,
    y: 0,
  });

  // The files whose code is on the screen.
  let panels = $state.raw<Panel[]>([]);
  // How far the reader has moved from the middle of the selection within its
  // code, so that coming back to it leads to the same lines.
  let reading: { dx: number; dy: number } | null = null;

  let keyOpen = $state(recall("key") === "open"),
    // The list of gestures and keys, shown in the place of the legend.
    helping = $state(untrack(() => left?.helping ?? false));
  // Someone who has not selected anything yet is told, once, that they can.
  let met = $state(!!recall("met"));
  function meet() {
    if (!met) remember("met", "1");
    met = true;
  }

  let controls: ReturnType<typeof MapControls>,
    query = $state(untrack(() => left?.query ?? ""));
  // How many times the files that stand have changed within one city. A search
  // is made again then, since it leaves out the files that are not there.
  let lifts = $state(0);
  const sought = $derived.by(() => {
    lifts;
    return query.trim() ? seek(model, query) : null;
  });

  // A review shows what lies between two commits as one city. It can be
  // turned to the city before, to the city after, and back.
  const review = untrack(() => project.review),
    sides = untrack(() => project.sides);
  let // The one kind of change that is listed, or "" for all of them.
    only = $state<Status | "">(""),
    listed = $state(true),
    // The branches of the repository, where a server can tell them.
    refs = $state.raw<Refs | null>(review ?? null);
  // The files the review is about, district by district.
  const changes = $derived(review ? survey(model, only) : null);

  // A village is looked at from nearer before it gives way to its code.
  near(untrack(() => 0.3 / model.size));

  // The commits of the city, to be stepped through and played.
  const play = untrack(() =>
    playback(project, model, plan, {
      get model() {
        return model;
      },
      get painter() {
        return painter;
      },
      get smooth() {
        return !calm.matches && showCity && !!painter;
      },
      get gone() {
        return gone;
      },
      renderer: (next, shapes) =>
        projectRenderer(canvas.getContext("2d")!, next, shapes),
      swap,
      lift,
    }),
  );
  const past = play.past;
  const asked = pastAsked(untrack(() => project.project), () => grown!());

  // ---- The whole island in the window ----

  // Whether the whole island is what is being looked at.
  const atHome = () =>
    !!home && goal.z === home.z && goal.x === home.x && goal.y === home.y;
  // The view of the whole island with what stands on it, from the side the
  // camera is told to face. The list of a review takes its room from the
  // window where that is wide enough for both.
  function wholeView(w = width, h = height) {
    const now = facing();
    turn(heading);
    const whole = overview(
      model,
      w - (review && listed && w > 900 ? 312 : 0),
      h,
      renderer?.shapes,
    );
    turn(now);
    return whole;
  }
  function measureHome() {
    home = wholeView();
    fitScale = home.z;
  }
  function fit() {
    list = "";
    hover = null;
    anchor = picked;
    goal = home;
    schedule();
  }
  // The city can be turned. The camera goes round the middle of the window,
  // and what fits the window depends on which way it faces. `atOnce` leaves
  // out the easing: a hand is turning it.
  function face(angle: number, atOnce = calm.matches) {
    const fitted = atHome();
    heading = Math.atan2(Math.sin(angle), Math.cos(angle));
    if (atOnce) {
      turn(heading);
      bearing = facing();
    }
    hover = null;
    measureHome();
    if (fitted) goal = home;
    schedule();
  }
  // Folds the list of a review away or brings it back. The island is fitted
  // to the room that is left.
  function foldList() {
    const fitted = atHome();
    listed = !listed;
    measureHome();
    if (fitted) goal = home;
    schedule();
  }
  // Fits the canvases and the view to the window, and says whether anything had
  // to change.
  function resize() {
    const w = host.clientWidth,
      h = host.clientHeight;
    if (!w || !h) return false;
    // No canvas of the GPU can be larger than 8192 pixels either way, which a
    // window over several screens is.
    const ratio = Math.min(
      2,
      window.devicePixelRatio || 1,
      8192 / Math.max(w, h),
    );
    if (width === w && height === h && canvas.width === Math.round(w * ratio))
      return false;
    for (const layer of [canvas, links]) {
      layer.width = Math.round(w * ratio);
      layer.height = Math.round(h * ratio);
      layer.getContext("2d")!.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    // The names are painted for the pixels of the page they go on.
    lettering.width = canvas.width;
    lettering.height = canvas.height;
    // The city is drawn with four samples a pixel and keeps its light in
    // sixteen bits a channel. A very large window is given fewer pixels, or
    // it would take many times the memory.
    const fine = Math.min(ratio, Math.sqrt(6.5e6 / (w * h)));
    city.width = Math.round(w * fine);
    city.height = Math.round(h * fine);
    const whole = wholeView(w, h);
    if (!view || atHome()) goal = whole;
    else
      goal = {
        x: goal.x + (w - width) / 2,
        y: goal.y + (h - height) / 2,
        z: goal.z,
      };
    home = whole;
    fitScale = whole.z;
    width = w;
    height = h;
    view = goal;
    schedule();
    return true;
  }
  // The window has another size, or it was carried to a screen with finer or
  // coarser pixels. The second changes no size on the page, and only a question
  // about the pixels there are now tells of it.
  let pixels: MediaQueryList | undefined;
  function windowChanged() {
    pixels?.removeEventListener("change", windowChanged);
    pixels = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    pixels.addEventListener("change", windowChanged);
    if (!resize()) return;
    // A canvas is empty once it has another size, and the browser is about to
    // show it: in the next frame it would be too late to draw.
    cancelAnimationFrame(frame);
    draw(performance.now());
  }

  // ---- Selecting and going to places ----

  function choose(p: Place | null) {
    list = "";
    activeCall = null;
    revealGoal = null;
    unfound = null;
    if (p?.road) {
      via = p;
      p = null;
    } else via = null;
    if (p !== picked) reading = null;
    if (p || via) {
      meet();
      // Where there is no room for both, the selection goes before the legend.
      if (width <= 700) keyOpen = helping = false;
    }
    picked = p;
    hover = null;
    schedule();
  }
  // Escape closes what the search found, then the help, then a list, then the
  // selection.
  function back() {
    if (controls.fold()) return;
    if (helping) helping = false;
    else if (list) list = "";
    else if (picked || via) choose(null);
  }
  function moveTo(p: Place, z: number) {
    anchor = p;
    hover = null;
    goal = {
      x: width / 2 - p.x * z * 1.4,
      y: height / 2 - sourceY(p, z) * z,
      z,
    };
    if (p.level >= 1 && z >= foldedZoom) {
      if (
        z >= codeZoom(p) &&
        reading &&
        Number.isFinite(reading.dx) &&
        Number.isFinite(reading.dy)
      ) {
        goal.x += reading.dx;
        goal.y += reading.dy;
      } else if (p.level === 1) {
        // A file that is longer than the window is read from its first line.
        const offset = Math.max(
          0,
          (sourceLayout(p, z).sourceHeight - height) / 2 + 92,
        );
        if (offset) anchor = { level: 2, parent: p, line: 1, y: p.y } as Place;
        goal.y += offset;
      }
    }
    schedule();
  }
  // Whether a place is not there at the commit shown. The city may be a few
  // commits behind, and its lists still lead to files that are gone by now.
  const missing = (p: Place) => !!(p.absent || p.parent?.absent);
  // Selects a place and goes to where a place of its kind is seen well.
  function follow(place: Place) {
    if (missing(place)) return;
    choose(place);
    const scale = [Math.min(1.35, Math.max(fitScale, view.z)), 4.8, columnZoom][
      place.level
    ];
    moveTo(place, scale);
  }
  // Selects a file and goes to it, but stays far enough away to show where
  // in the city it stands.
  function look(file: Place) {
    if (missing(file)) return;
    choose(file);
    moveTo(
      file,
      Math.min(
        4.5,
        Math.max(
          fitScale,
          (Math.min(width, height) * 0.25) / Math.max(file.tile.w, file.tile.h),
        ),
      ),
    );
  }
  // Goes one step further in: to a district, to the outline of a file, or to
  // its code.
  function enter(p: Place | null | undefined) {
    if (!p || p.road) return;
    if (p.level === 0)
      moveTo(
        p,
        Math.max(3, Math.min(6, Math.min(width / 3, height / 2.2) / p.r)),
      );
    else if (p.level === 1 && p.plain === false && view.z < columnZoom * 0.9999)
      moveTo(p, columnZoom);
    else if (!p.card?.atLimit) moveTo(p, nextCodeZoom(p, view.z));
  }
  const read = (p: Place) => moveTo(p, nextCodeZoom(p, view.z));
  // Goes to one of the things the legend lists: to the next one of its kind,
  // unless the caller says which.
  let visited: Partial<Record<Sight, number>> = {};
  function visit(
    kind: Sight,
    i = ((visited[kind] ?? -1) + 1) % model[kind].length,
  ) {
    const found = sight(model, kind, i);
    if (!found) return;
    visited[kind] = i;
    if (found.file) look(found.file);
    else showGround(found.ground!);
  }
  function showGround(ground: Ground) {
    choose(null);
    anchor = gesture = null;
    const z = Math.min(
      5.8,
      (width * 0.38) / ground.plot.w,
      (height * 0.44) / ground.plot.h,
    );
    goal = {
      x: width / 2 - ground.center.x * z,
      y: height / 2 - ground.center.y * z,
      z,
    };
    schedule();
  }
  // Goes through the files a commit added or changed, one more each time.
  let changedIndex = -1,
    changedPaths: string[] = [];
  function showChanged(paths: string[]) {
    // Another list begins with its first file.
    if (paths !== changedPaths) changedIndex = -1;
    changedPaths = paths;
    const found = paths
      .map((path) => model.files.get(path))
      .filter((file) => !!file);
    if (!found.length) return;
    changedIndex = (changedIndex + 1) % found.length;
    look(found[changedIndex]);
  }
  // Goes to what the address names, and says whether it names anything.
  function visitHash() {
    const params = hashParams(),
      named = sightAsked(params);
    if (named) {
      visit(...named);
      return true;
    }
    const key = params.get("symbol") ?? "",
      target = model.symbols.get(key) ?? model.files.get(key);
    if (target) follow(target);
    return !!target;
  }

  // ---- Calls in the code ----

  function showSites(key: string) {
    const callee = model.symbols.get(key);
    if (!callee) return;
    choose(callee);
    list = "incoming";
  }
  function visitSite(arc: Link, [line, , column]: Site) {
    const caller = arc.a;
    if (missing(caller)) return;
    choose(caller);
    reading = null;
    activeCall = {
      file: caller.parent,
      owner: caller.id,
      to: arc.b.id,
      line,
      column,
    };
    moveTo(
      {
        level: 2,
        parent: caller.parent,
        x: caller.x,
        y: caller.y,
        line,
      } as Place,
      codeZoom(caller),
    );
    revealGoal = goal;
  }
  function focusCall(owner: string, path: string, bottom: number) {
    const caller = model.symbols.get(owner);
    if (!caller) return;
    choose(caller);
    activeCall = { file: caller.parent, path };
    // A call opened at the bottom of the window is given a few readable lines.
    const edge =
      host.getBoundingClientRect().top + height - Math.min(108, height * 0.18);
    if (bottom > edge - 96) {
      anchor = gesture = null;
      goal = constrain(
        { ...view, y: view.y - Math.min(160, height * 0.28) },
        width,
        height,
        model,
      );
      schedule();
    }
  }
  function showDefinition(key: string) {
    const definition = model.symbols.get(key);
    if (!definition) return;
    choose(definition);
    reading = null;
    moveTo(definition, codeZoom(definition));
  }
  // The view a selected call is waited for in. When the camera is there and
  // the code has been loaded and laid out, the call is moved into the window
  // if it is cut off at the side. This is done once: after that the reader
  // scrolls undisturbed.
  let revealGoal: View | null | undefined;
  function revealCall() {
    if (!revealGoal || goal !== revealGoal || view !== goal) return;
    const token = host.querySelector(
      '.source-row .seq-token[aria-current="location"]',
    );
    if (!token) return;
    revealGoal = null;
    const rect = token.getBoundingClientRect();
    const panel = token.closest(".graph-code")!.getBoundingClientRect();
    const bounds = host.getBoundingClientRect();
    if (
      rect.right > Math.min(panel.right, bounds.right) - 8 ||
      rect.left < bounds.left + 8
    ) {
      goal = {
        ...view,
        x: view.x + bounds.left + width / 2 - (rect.left + rect.right) / 2,
      };
      schedule();
    }
  }
  // The links between lines are drawn once the panels have been laid out,
  // however often that is asked for before.
  let linksQueued = false;
  function updateLinks() {
    if (linksQueued) return;
    linksQueued = true;
    tick().then(() => {
      linksQueued = false;
      if (host) revealCall();
      if (
        links &&
        host &&
        drawCodeLinks(links, host, panels, renderer.codeFocus)
      )
        schedule();
    });
  }

  // ---- Drawing ----

  let frame: number,
    previous: number | undefined;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function draw(now: number) {
    frame = 0;
    const since = now - (previous ?? now - 16),
      elapsed = Math.max(1, Math.min(32, since)),
      // What changes over a set time goes by the clock even where the
      // frames come slowly: a change that should be over when the next
      // commit comes is over then, whatever the frame rate.
      lapse = Math.max(1, Math.min(100, since));
    previous = now;
    moveCamera(elapsed);
    const turning = turnCamera(elapsed);
    painter?.hurry(play.hurried());
    renderer.render(
      view,
      width,
      height,
      hover,
      pinned,
      calm.matches ? Infinity : lapse,
      anchor,
      view !== goal || drag || panning || turning,
    );
    showCity = depth(view.z) < cityEnd;
    away = !atHome();
    updateTraffic(now);
    if (renderer.animating) schedule();
    if (panels.length || renderer.panels.length) updateLinks();
    panels = renderer.panels;
    if (panels.length) play.again();
    keepReading();
  }
  function moveCamera(elapsed: number) {
    if (view === goal) return;
    const share = calm.matches ? 1 : travelShare(view, goal, elapsed);
    // Buildings, links and the pointer all go by this one view.
    const dx = goal.x - view.x,
      dy = goal.y - view.y,
      dz = goal.z - view.z;
    view =
      share === 1 ||
      Math.abs(dx) + Math.abs(dy) + Math.abs(dz) * model.radius < 0.2
        ? goal
        : cameraStep(view, goal, share, anchor);
    if (view !== goal) schedule();
  }
  // The camera comes round to where it was told to face by the shorter way,
  // quickly at first. Says whether it is still on its way.
  function turnCamera(elapsed: number) {
    if (facing() === heading) return false;
    const left = Math.atan2(
      Math.sin(heading - facing()),
      Math.cos(heading - facing()),
    );
    const turning = Math.abs(left) > 0.002 && !calm.matches;
    turn(turning ? facing() + left * (1 - Math.exp(-elapsed / 90)) : heading);
    bearing = facing();
    if (turning) schedule();
    return turning;
  }
  function keepReading() {
    if (!picked || picked.level < 1) return;
    const file = picked.level === 2 ? picked.parent : picked;
    if (panels.some((panel) => panel.p === file && panel.box.atLimit))
      reading = {
        dx: view.x - width / 2 + picked.x * view.z * 1.4,
        dy: view.y - height / 2 + sourceY(picked, view.z) * view.z,
      };
  }

  let paused = $state(untrack(() => left?.paused ?? calm.matches)),
    trafficFrame: number,
    // The time the moving lights have run, and when it was last counted.
    clock = 0,
    lastTime: number | null | undefined;
  // The picture is painted again for every frame of the camera, and
  // between them only as often as the traffic needs: the lights on the
  // roads move by themselves and keep to thirty frames a second.
  function animateTraffic(now: number) {
    if (lastTime != null && now - lastTime < 1000 / 30 - 1) {
      trafficFrame = requestAnimationFrame(animateTraffic);
      return;
    }
    updateTraffic(now);
  }
  function updateTraffic(now: number) {
    cancelAnimationFrame(trafficFrame);
    // A pause, or a city out of sight, does not run the clock on.
    if (!paused && lastTime)
      clock += Math.min(100, Math.max(0, now - lastTime));
    lastTime = now;
    renderer.paint(clock);
    if (renderer.lively && !paused)
      trafficFrame = requestAnimationFrame(animateTraffic);
  }
  function stopLights(stop: boolean) {
    paused = stop;
    lastTime = null;
    schedule();
  }

  // Gives the city to the GPU to draw. The browser may take the GPU device
  // back while the page is open. The picture would then stand still for
  // good, with only what the page draws itself still moving over it, so the
  // city is given to a new device. After three losses in half a minute no
  // other is asked for.
  let losses: number[] = [];
  function paint(ready?: CityMesh) {
    const given = model;
    cityGpu(city, given, renderer.shapes, lettering, ready).then(
      (made) => {
        if (gone) return void made?.destroy();
        painter = made;
        // After a loss there may be no GPU for a while.
        if (!made) return void (unsupported = losses.length ? "lost" : true);
        // The city may have gone on to another commit meanwhile.
        if (model !== given) made.replace(model, renderer.shapes);
        renderer.attach(made);
        schedule();
        play.seen();
        made.departed.then((taken) => {
          if (!taken || gone || painter !== made) return;
          const now = performance.now();
          losses = losses.filter((at) => now - at < 30000);
          losses.push(now);
          if (losses.length < 3) paint();
          else unsupported = "lost";
        });
      },
      () => (unsupported = true),
    );
  }

  // ---- Another city in the place of this one ----

  // The files lit on the map: what a search found, or else what the commit
  // did. The latter shows only once someone has gone to a commit, so that
  // the city looks the same before and after its code has been loaded.
  function marks() {
    const found = new Map<Place, string>();
    if (sought) {
      for (const file of sought.files) found.set(file, FOUND);
      return found;
    }
    if (!play.went) return found;
    const mark = (paths: string[] | undefined, color: string) => {
      for (const path of paths ?? []) {
        const file = model.files.get(path);
        if (file && !file.absent) found.set(file, color);
      }
    };
    mark(play.changed?.modified, MODIFIED);
    mark(play.changed?.added, ADDED);
    return found;
  }
  $effect(() => {
    const found = !!sought;
    untrack(() => {
      if (!renderer) return;
      renderer.mark(marks(), found);
      schedule();
    });
  });
  // A selected declaration that the city shown says nothing of, since only its
  // numbers are known yet. Its file is selected until the rest has come.
  let unfound: Place | null = null;
  // The same file in the city shown now. On the other side of a review a moved
  // file has its other name.
  const sameFile = ({ id, diff }: Place) =>
    model.files.get(id) ?? model.files.get(diff?.was ?? diff?.now ?? "");
  // The same place in the city shown now, if it is still there. The lines above
  // a declaration may have changed, so it is not known by its key.
  function again(place: Place | null) {
    if (!place) return null;
    if (place.level === 0)
      return model.levels[0].points.find((p) => p.id === place.id) ?? null;
    const file = sameFile(place.level === 1 ? place : place.parent);
    if (!file || place.level === 1) return file ?? null;
    const found = file.children.find((p) => identity(p) === identity(place));
    if (!found && project.sketch) unfound = place;
    return found ?? file;
  }
  // Another city takes the place of this one: the same repository at
  // another commit, or the same commit with what is in its files. Each
  // building starts from where it is and from the height it stands at,
  // and the names that are up stay up. `same` says that nothing of the
  // ground is different.
  let swapped = 0,
    // Whether the city on screen was made without its finish.
    bare = false;
  function swap(next: Next, smoothly: boolean, same: boolean) {
    // Where the cities follow each other more slowly than the commits, a
    // change takes as long as it was since the last one.
    const since = performance.now() - swapped,
      span = play.playing
        ? Math.max(play.flow(), since < 3000 ? Math.min(since, 1600) : 0)
        : 0;
    // The ground as it was drawn last fades into the new ground, with its
    // roads and water. The buildings do not: they travel from where they
    // stood and are never seen through. The old picture is gone by the time
    // the next commit comes, unless that is too soon to be seen going.
    if (smoothly && (!same || bare))
      painter?.hold(
        span ? Math.max(200, Math.min(play.dwell, 600)) : 320,
        !span ? "ease-out" : play.pace > 1 ? "linear" : "ease-in-out",
      );
    // A building that was still on its way is taken from where it had
    // come to, and goes on as fast as it was going.
    const { from: coming, left, force } = renderer.coming,
      stood = new Map(
        renderer.shapes.map((s, i: number) => [
          s.p.id,
          {
            height: s.height,
            x: s.p.center.x + (coming ? coming[2 * i] * left : 0),
            y: s.p.center.y + (coming ? coming[2 * i + 1] * left : 0),
          },
        ]),
      ),
      names = renderer.names(),
      chosen = unfound ?? picked,
      // Whether only what is in the files has come to the city shown. Then the
      // list that is unfolded stays so, since the selection is the same.
      filled = project.sketch && next.project.at === project.at && !unfound,
      // Someone who looks at the whole island goes on looking at the
      // whole of it as it grows; someone who has gone nearer stays.
      fitted = atHome(),
      // The code that is being read, or that the camera is on its way to.
      pages = [picked?.level === 2 ? picked.parent : picked]
        .concat(panels.map((panel) => panel.p))
        .map((p) => p?.level === 1 && filePanel(p, goal, width, height))
        .filter((panel) => !!panel),
      page = pages.find(inMiddle),
      seen = page && filePanel(page.p, view, width, height),
      resting = view === goal;
    keepPanel();
    project = next.project;
    model = next.model;
    swaps++;
    swapped = performance.now();
    near(0.3 / model.size);
    // What draws it may have been made beforehand, and its mesh with it.
    const ready = next.ready;
    renderer =
      ready?.renderer ?? projectRenderer(canvas.getContext("2d")!, model);
    renderer.wear(names, smoothly);
    // The whole of the new city is measured with its buildings at the
    // heights they come to.
    measureHome();
    if (fitted || goal.z < fitScale) goal = home;
    // A file may stand elsewhere at another commit. Someone who reads it goes
    // on reading it, and is not left before an empty piece of land.
    const readOn = page && sameFile(page.p);
    if (readOn && !readOn.absent) {
      goal = samePage(page, goal, readOn);
      if (resting) view = goal;
      else if (seen) view = samePage(seen, view, readOn);
    }
    // The height each building starts from, and how far it is from its place.
    const shapes = renderer.shapes,
      was = new Array(shapes.length),
      from = new Float32Array(2 * shapes.length);
    for (const [i, s] of shapes.entries()) {
      const old = stood.get(s.p.id);
      was[i] = old?.height ?? 0;
      if (!old || !smoothly) continue;
      from[2 * i] = old.x - s.p.center.x;
      from[2 * i + 1] = old.y - s.p.center.y;
    }
    if (painter) {
      bare = !!ready?.mesh?.bare;
      painter.replace(model, shapes, was, same, from, ready?.mesh);
      renderer.attach(painter);
    }
    renderer.arrive(was, from, span || undefined, smoothly ? force : 0);
    renderer.mark(marks(), !!sought);
    hover = via = null;
    anchor = gesture = activeCall = revealGoal = unfound = null;
    // The links between the lines go with the code they lead to.
    if (panels.length) updateLinks();
    panels = [];
    picked = again(chosen);
    if (!filled || !picked) list = "";
    visited = {};
    changedIndex = -1;
    schedule();
  }
  // The panel is made anew with every city. Whoever goes through it with the
  // keyboard stays at the same button, and a list stays where it was scrolled to.
  async function keepPanel() {
    const label = (button: Element) => button.textContent!.replace(/\d/g, ""),
      focused = document.activeElement?.closest(".project-info button"),
      held = focused && label(focused),
      scrolled = host.querySelector(".project-neighbors")?.scrollTop;
    await tick();
    const neighbors = host.querySelector(".project-neighbors");
    if (neighbors && scrolled) neighbors.scrollTop = scrolled;
    if (held != null)
      [...host.querySelectorAll<HTMLElement>(".project-info button")]
        .find((button) => label(button) === held)
        ?.focus({ preventScroll: true });
  }
  // The buildings of the city that is drawn come to the heights they
  // have at a commit, and those of files that are not there sink. No city
  // is made, so this follows a hand along the commits however fast.
  function lift(sketch: Project, smoothly: boolean) {
    const now = standing(sketch);
    for (const p of model.files.values()) p.absent = !now.there(p.id);
    lifts++;
    renderer.stand(
      (p: Place) => now.floors(p.id),
      !smoothly,
      play.flow() || undefined,
    );
    renderer.mark(marks(), !!sought);
    if (picked && missing(picked)) choose(null);
    schedule();
  }

  // ---- Zooming ----

  let gesture: Gesture | null | undefined;
  // Whether a place is a file or something in one.
  const inFile = (p: Place | null | undefined): p is Place =>
    !!p && p.level >= 1;
  // What a zoom at a point of the window is about.
  function zoomTarget(x: number, y: number) {
    const under = renderer.hit(x, y),
      hit = under?.road ? undefined : under;
    if (inFile(hit)) return hit;
    const center = renderer.hit(width / 2, height / 2);
    if (
      inFile(center) &&
      panels.some(
        (panel) =>
          panel.box.opacity > 0 &&
          (panel.p === center || panel.p === center.parent),
      )
    )
      return center;
    // The pointer can be in a file but between its labels. The file whose
    // boundary it is in goes before a selection elsewhere.
    if (view.z >= columnZoom / 2) {
      for (const file of model.files.values()) {
        if (file.absent) continue;
        const dx = (x - view.x) / view.z / 1.4 - file.x,
          dy = (y - view.y) / view.z - file.y;
        if (dx * dx + dy * dy <= file.r * file.r)
          return picked?.parent === file ? picked : file;
      }
    }
    return hit ?? picked;
  }
  // The code in the middle of the window.
  const middlePanel = () => panels.find(inMiddle);
  const inMiddle = ({ box: b }: Panel) =>
    b.opacity > 0 &&
    b.left <= width / 2 &&
    b.left + b.width >= width / 2 &&
    b.top <= height / 2 &&
    b.top + b.height >= height / 2;
  function beginZoom(
    x: number,
    y: number,
    inward: boolean,
    wheel: boolean,
  ): Gesture {
    const target = transitionAnchor(
      view,
      zoomTarget(x, y),
      anchor,
      picked,
      width,
      height,
    );
    const center = middlePanel();
    const file = target?.level === 2 ? target.parent : target;
    // Inside the code of a file the line in the middle of the window is held,
    // and elsewhere the line under the pointer.
    const inCode = center && center.p === file && view.z >= foldedZoom;
    return {
      view: wheel ? view : goal,
      x,
      y,
      target: inCode
        ? lineAnchor(target, panels, width / 2, height / 2)
        : view.z < foldedZoom
          ? target
          : lineAnchor(target, panels, x, y),
      inward,
    };
  }
  function zoom(x: number, y: number, factor: number, wheel = false) {
    hover = null;
    const now = performance.now();
    // Turns of the wheel that follow each other closely keep the same place
    // in the city, even when it moves under the pointer meanwhile.
    if (
      !wheel ||
      !gesture ||
      gesture.goal !== goal ||
      now - gesture.time! > 220 ||
      Math.hypot(x - gesture.x, y - gesture.y) > 12 ||
      gesture.inward !== factor > 1
    )
      gesture = beginZoom(x, y, factor > 1, wheel);
    if (!inFile(gesture.target) && goal.z * factor > columnZoom)
      gesture.target = zoomTarget(x, y);
    anchor = gesture.target;
    const limit = inFile(anchor) ? codeZoom(anchor) : model.maxReadZoom;
    const z = Math.min(
      Math.max(goal.z, limit),
      Math.max(fitScale * 0.75, goal.z * factor),
    );
    if (z === goal.z) return;
    goal = zoomAtPointer(
      gesture.view,
      gesture.x,
      gesture.y,
      z,
      width,
      height,
      model,
      home,
    );
    if (anchor?.level === 2 && goal.z > fitScale) {
      goal.y +=
        (sourceY(anchor, gesture.view.z) - sourceY(anchor, goal.z)) * goal.z;
    }
    goal = centerCode(gesture.view, goal, anchor, width, height);
    gesture.goal = goal;
    gesture.time = now;
    schedule();
  }

  // ---- Wheel, trackpad and pointers ----

  // Where on the map an event of the mouse happened.
  function position(e: MouseEvent) {
    const bounds = canvas.getBoundingClientRect();
    return { x: e.clientX - bounds.left, y: e.clientY - bounds.top };
  }
  // A hand has moved the map: the zoom before is over, and nothing but the
  // unfolding of a file still holds a place steady.
  function letGo() {
    gesture = null;
    if (view.z <= columnZoom || view.z >= foldedZoom) anchor = null;
  }
  // Moves the map at once. The wheel does not say when it stops, so the map
  // counts as moving until nothing has come for a moment.
  let panning = false,
    panTimer: Timer | undefined;
  function panBy(dx: number, dy: number) {
    hover = null;
    panning = true;
    clearTimeout(panTimer);
    panTimer = setTimeout(() => {
      panning = false;
      schedule();
    }, 90);
    view = goal = pan(view, dx, dy, width, height, model);
    schedule();
  }
  // Whether the Control key is really held: a pinch on a trackpad comes as a
  // turn of the wheel that claims it is (`graphWheel`).
  let controlDown = false,
    pinchScale: number | null = null;
  function control(e: Event) {
    if ((e as KeyboardEvent).key === "Control" || e.type === "blur")
      controlDown = e.type === "keydown";
    if (e.type === "blur") pinchScale = null;
  }
  function wheel(e: WheelEvent) {
    if ((e.target as Element).closest(LISTS)) return;
    e.preventDefault();
    if (pinchScale !== null) return;
    const input = graphWheel(e, width, height, controlDown);
    if (input.factor != null) {
      const { x, y } = position(e);
      if (input.factor !== 1) zoom(x, y, input.factor, true);
      return;
    }
    letGo();
    panBy(-input.dx, -input.dy);
  }
  // Safari tells of a pinch on a trackpad in events of its own. On a tablet it
  // sends them for two fingers on the screen as well, which `move` follows.
  function pinch(e: GestureEvent) {
    e.preventDefault();
    if (pointers.size) return;
    if (e.type === "gesturestart") pinchScale = e.scale;
    else if (e.type === "gestureend") pinchScale = null;
    else if (pinchScale && e.scale > 0) {
      const { x, y } = position(e);
      zoom(x, y, e.scale / pinchScale, true);
      pinchScale = e.scale;
    }
  }
  const pinchEvents = ["gesturestart", "gesturechange", "gestureend"];
  const controlEvents = ["keydown", "keyup", "blur"];

  // The fingers or buttons that are down, and where each was last.
  const pointers = new Map<number, Point>();
  let drag = $state(false),
    // Where the last of them went down, and whether it turns the city.
    origin: Point,
    spinning = false;
  function down(e: PointerEvent) {
    if (e.button !== 0 && e.button !== 2) return;
    // The other button, or Alt, turns the city where the first moves it.
    if (!pointers.size) spinning = showCity && (e.button === 2 || e.altKey);
    goal = view;
    canvas.setPointerCapture(e.pointerId);
    origin = position(e);
    pointers.set(e.pointerId, origin);
    if (pointers.size > 1) drag = true;
  }
  function point(e: PointerEvent) {
    const pos = position(e);
    if (e.pointerType !== "touch")
      pointer = {
        ...pos,
        // The card goes to the other side near the edges of the window.
        left: pos.x > width - 300,
        above: pos.y > height - 110,
      };
    const under = renderer.hit(pos.x, pos.y) ?? null;
    if (hover === under) return;
    hover = under;
    schedule();
  }
  function move(e: PointerEvent) {
    const prev = pointers.get(e.pointerId);
    if (!prev) return point(e);
    const pos = position(e);
    // A click may tremble by a few pixels without becoming a drag.
    if (!drag && Math.hypot(pos.x - origin.x, pos.y - origin.y) < 4) return;
    drag = true;
    if (pointers.size === 1) letGo();
    hover = null;
    pointers.set(e.pointerId, pos);
    if (spinning) {
      // The near side of the city follows the hand.
      face(heading - (pos.x - prev.x) * 0.006, true);
      return;
    }
    const other = [...pointers.values()].find((p) => p !== pos);
    const midpoint = (p: Point) =>
      other ? { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 } : p;
    const from = midpoint(prev);
    if (other) {
      const scale =
        Math.hypot(pos.x - other.x, pos.y - other.y) /
        Math.max(1, Math.hypot(prev.x - other.x, prev.y - other.y));
      zoom(from.x, from.y, scale);
      if (inFile(anchor) && goal.z >= foldedZoom) {
        view = goal;
        schedule();
        return;
      }
    }
    const to = midpoint(pos);
    view = goal = pan(goal, to.x - from.x, to.y - from.y, width, height, model);
    schedule();
  }
  function up(e: PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    if (!drag && e.type === "pointerup" && e.button === 0) {
      const { x, y } = position(e);
      choose(renderer.hit(x, y) ?? null);
    }
    if (!pointers.size && drag) {
      drag = false;
      schedule();
    }
  }

  // ---- Keys ----

  // Keys that work wherever the focus is, except in a field.
  function shortcuts(e: KeyboardEvent) {
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === "k") {
      e.preventDefault();
      controls.find();
      return;
    }
    // The slider of the commits is a field too, but nothing is typed into it.
    // A list of branches keeps the focus after it was closed, and Escape has no
    // meaning of its own there.
    const typing =
      (key === "escape" ? "" : "select, ") + "textarea, input:not([type=range])";
    if ((e.target as Element | null)?.matches?.(typing)) return;
    // With one of these a key is the browser's, which zooms the page by them.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const side = sides && SIDES[Number(key) - 1];
    if (key === "escape") back();
    else if (key === "?") helping = !helping;
    else if (key === "f") fit();
    else if (side) play.turnTo(side[0]);
    else if (key === "/") {
      e.preventDefault();
      controls.find();
    } else if (
      // These two press what has the focus.
      !(key === "enter" || key === " ") ||
      !(e.target as Element | null)?.matches?.("button, a")
    )
      moveByKey(e, key);
  }
  function moveByKey(e: KeyboardEvent, key: string) {
    if (key === "+" || key === "=") zoom(width / 2, height / 2, 1.6);
    else if (key === "-") zoom(width / 2, height / 2, 1 / 1.6);
    else if (key === "enter") enter(picked);
    else if (showCity && key === "q") face(heading - Math.PI / 4);
    else if (showCity && key === "e") face(heading + Math.PI / 4);
    else if (showCity && key === "n") face(0);
    else if (past.length > 1 && key === ",") play.step(-1);
    else if (past.length > 1 && key === ".") play.step(1);
    else if (past.length > 1 && key === " ") play.play();
    else return;
    e.preventDefault();
  }

  // ---- The page comes and goes ----

  const storageKey = untrack(() => viewKey(project));
  function saveView() {
    if (!view) return;
    // Someone who was looking at the whole island comes back to the whole
    // of it, whatever size it was at the commit they left it at.
    const whole = atHome();
    writeView(storageKey, {
      ...viewState(view, width, height, picked, reading),
      whole,
    });
  }
  // What the city that takes the place of this one goes on with. Its past may
  // take minutes to be made, and comes in the middle of anything: without this
  // the rest of a word that is typed into the search would be taken for keys.
  export function leaving(): Left {
    return { query, paused, helping, typing: controls.typing() };
  }
  // The address goes before the view that was kept from the last visit. A city
  // that takes the place of another on the same page (without `grown`) is seen
  // as the other was left.
  function openView() {
    if (grown && visitHash()) return;
    const kept = readView(storageKey),
      saved = restoreView(kept, width, height, model);
    if (!saved) return;
    if (!kept.whole) view = goal = saved.view;
    choose(saved.picked);
    anchor = saved.picked;
    reading = saved.scroll;
  }
  onMount(() => {
    if (grown && !review && !project.timeline) asked.ask(false);
    if (!review)
      branches(project.project).then((found) => !gone && (refs = found));
    canvas.focus({ preventScroll: true });
    renderer = projectRenderer(canvas.getContext("2d")!, model, shapes);
    paint(mesh);
    resize();
    openView();
    if (left?.typing) controls.find(false);
    renderer.mark(marks(), !!sought);
    window.addEventListener("pagehide", saveView);
    // With `?meter` in the address the map is moved as a hand on the wheel
    // would move it, and the frames are timed.
    if (new URLSearchParams(location.search).has("meter")) meter(host, panBy);
    const quiet = tips(host);
    const observer = new ResizeObserver(windowChanged);
    observer.observe(host);
    const motionChanged = () => stopLights(calm.matches);
    calm.addEventListener("change", motionChanged);
    host.addEventListener("wheel", wheel, { passive: false });
    for (const type of pinchEvents)
      host.addEventListener(type, pinch as EventListener, { passive: false });
    for (const type of controlEvents)
      window.addEventListener(type, control, true);
    return () => {
      gone = true;
      play.close();
      asked.end();
      painter?.destroy();
      saveView();
      quiet();
      window.removeEventListener("pagehide", saveView);
      observer.disconnect();
      pixels?.removeEventListener("change", windowChanged);
      calm.removeEventListener("change", motionChanged);
      clearTimeout(panTimer);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(trafficFrame);
      host.removeEventListener("wheel", wheel);
      for (const type of pinchEvents)
        host.removeEventListener(type, pinch as EventListener);
      for (const type of controlEvents)
        window.removeEventListener(type, control, true);
    };
  });
</script>

<div class="project-graph" bind:this={host}>
  <canvas
    class="city"
    bind:this={city}
    aria-hidden="true"
    style="pointer-events:none"
  ></canvas>
  <canvas
    bind:this={canvas}
    tabindex="0"
    aria-label="Map of the repository as a city. Scroll or drag to move, Shift and scroll or pinch to zoom, Alt and drag or Q and E to turn, F for the whole city."
    class:drag
    class:over={!!hover}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onpointerleave={() => {
      hover = null;
      schedule();
    }}
    oncontextmenu={(e) => e.preventDefault()}
    ondblclick={(e) => {
      const { x, y } = position(e);
      enter(renderer.hit(x, y));
    }}
  ></canvas>
  <canvas bind:this={lettering} aria-hidden="true" style="pointer-events:none"
  ></canvas>
  {#each panels as panel (swaps + ":" + panel.p.id)}
    <ProjectCode
      {project}
      {updateLinks}
      {showDefinition}
      {focusCall}
      {showSites}
      {activeCall}
      {schedule}
      selected={info?.road ? null : info}
      point={panel.p}
      accent={panel.accent}
      box={panel.box}
      active={info === panel.p || info?.parent === panel.p}
    />
  {/each}
  <canvas bind:this={links} aria-hidden="true" style="pointer-events:none"
  ></canvas>
  {#if showCity}
    <div class="grain" aria-hidden="true"></div>
  {/if}
  {#if showCity || past.length > 1}
    <CityBar
      {project}
      {review}
      {play}
      {asked}
      {refs}
      {showCity}
      bind:only
      bind:listed
      {showChanged}
    />
  {/if}
  {#if changes}
    <ReviewList
      {changes}
      {only}
      {listed}
      beside={keyOpen || helping}
      {picked}
      {foldList}
      {follow}
      {look}
    />
  {/if}
  {#if showCity && unsupported}
    <div class="city-hint" role="alert">
      {unsupported === "lost"
        ? "The browser keeps losing the GPU that draws this map. Reload the page to try again."
        : window.isSecureContext
          ? "This map needs WebGPU, which is not available here. Try a current Chrome, Edge or Safari."
          : "This map needs WebGPU, which browsers offer only at localhost and over https."}
    </div>
  {:else if showCity}
    {#if !met && !info && !keyOpen && !helping}
      <!-- Gone for good once something has been selected. -->
      <div class="first-hint">
        {press} a building to see what uses it and what it uses
      </div>
    {/if}
    {#if hover && !drag}
      <MapTip {hover} {pinned} {pointer} />
    {/if}
    <MapKey
      {model}
      commits={past.length}
      bind:open={keyOpen}
      bind:helping
      {paused}
      toggleLights={() => stopLights(!paused)}
      {visit}
    />
  {/if}
  <MapControls
    bind:this={controls}
    bind:query
    {sought}
    {showCity}
    {away}
    {bearing}
    {follow}
    {fit}
    {face}
  />
  <!-- After a change of the city the selection is the same file, and
       often the same object with more in it, so the panel is made anew. -->
  {#key swaps}
    {#if pinned || (info && !showCity)}
      <PlaceInfo
        {info}
        {pinned}
        {picked}
        {panels}
        bind:list
        {choose}
        {follow}
        {enter}
        {read}
        {visitSite}
      />
    {/if}
  {/key}
</div>

<svelte:window onkeydown={shortcuts} onhashchange={visitHash} />
