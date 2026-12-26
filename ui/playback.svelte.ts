import type { Building, Engine, Model, Plan, Project, Steps } from "./types.ts";
import type { cityGpu } from "./cityGpu.ts";
import { beside, here } from "./cityEngine.ts";
import { cityMeshSteps, type CityMesh } from "./cityMesh.ts";
import { buildingsOf } from "./mapRender.ts";
import { pause, sliced } from "./pause.ts";
import { projectGraphSteps, regraphSteps } from "./projectGraph.ts";
import type { projectRenderer } from "./projectRender.ts";

export type Renderer = ReturnType<typeof projectRenderer>;
export type Painter = NonNullable<Awaited<ReturnType<typeof cityGpu>>>;
// What draws a city, where it was made before the city is shown.
interface Ready {
  renderer: Renderer;
  mesh?: CityMesh;
}
export interface Next {
  project: Project;
  model: Model;
  ready: Ready | null;
}
// The work for one city, which may be given up.
interface Job {
  dropped: boolean;
}
// A commit a city is to be made of.
interface Wanted {
  sketch: Project;
  k: number;
  smoothly: boolean;
  behind: boolean;
}
// The page the cities are shown on (ProjectGraph.svelte).
interface Stage {
  readonly model: Model;
  readonly painter: Painter | null | undefined;
  // Whether a city may come over from the one before it.
  readonly smooth: boolean;
  // Whether the page is no longer there.
  readonly gone: boolean;
  renderer(model: Model, shapes: Building[]): Renderer;
  // Another city takes the place of the one shown.
  swap(next: Next, smoothly: boolean, same: boolean): void;
  // The buildings of the city shown come to their heights at a commit.
  lift(sketch: Project, smoothly: boolean): void;
}

// Everything here is in milliseconds.
//
// How long a commit is shown when they play at the first pace.
const DWELL = 1100;
// The least a change takes while the commits play: a shorter one reads as a
// jump.
const FLOW = 420;
// How long someone has to stay at a commit before what is in its files is
// asked for: going on along the commits must not ask for each of them.
const REST = 700;
// How long a city that could not be read is let be before it is asked for again.
const AGAIN = 3000;
// How long the page may be held by the making of a city before a frame has
// to be drawn.
const SLICE = 6;
// How many times faster than the first pace the commits can be played.
const PACES = [1, 4, 16, 32, 64, 128];

// The city at each of its commits, oldest first, when it was written with
// its past: it can be stepped through, and played. The city at each commit
// is laid out as that commit has it, a village where there are few files
// and a city where there are many. From one commit to the next most of it
// stays where it is, and what has to move comes over. `plan` is what one
// city leaves for the next to be laid out from.
//
// The city of a review is turned here too, to what it was before and to
// what it is after: that is another city made and shown in the same way.
export function playback(
  project: Project,
  first: Model,
  plan: Plan,
  page: Stage,
) {
  const past = project.past ?? [],
    line = project.timeline,
    sides = project.sides;
  // `at` is the commit that is shown; `made` is the one the city is made
  // of, with its lots and roads. They differ only while a large city is
  // on its way from one commit to another: its buildings come to the
  // heights of `at` at once, and the city is made of it a little later.
  let at = $state(project.at ?? 0),
    made = project.at ?? 0,
    playing = $state(false),
    // What the commit shown did: the files it added, changed and removed.
    changed = $state.raw<Project["changed"] | null>(null),
    // How many files there are at the commit shown.
    files = $state(first.levels[1].points.length),
    // How many times faster than the first pace the commits play.
    pace = $state(1),
    // Which side of a review is shown.
    side = $state("between");
  // How many files the city was opened with. The bar keeps room for a number
  // of this length, so that nothing in it moves while the commits play.
  const most = files;
  // Whether the city on screen was made from numbers alone, without what is
  // in its files. That is added when someone rests at a commit.
  let sketched = !!project.sketch;
  // Whether anyone has gone from the commit it was opened at.
  let went = false;
  if (line)
    line.at(at).then(
      (city: Project) => at === city.at && (changed = city.changed),
      () => {},
    );
  // From the second pace on nobody sees the fine details of buildings that
  // stand still. They are left out until the play stops.
  const hurried = () => playing && pace >= 4;
  // How long a change takes while the commits play: a little longer than
  // it is to the next commit, so that the city is still moving when the
  // next one begins and is never at rest between two.
  const flow = () => (playing ? Math.max((DWELL / pace) * 1.25, FLOW) : 0);
  // A city is made of a commit a part at a time, between the frames of
  // the city that is drawn, so that a large one does not hold the page
  // while it is made: its places and streets first, then what the GPU
  // draws of it. The commit asked for last is the one made next. Where a
  // city takes longer to make than a commit lasts, the buildings alone
  // follow the commits in between.
  let resting: ReturnType<typeof setTimeout> | undefined,
    // When what is in the files of a city could last not be read.
    missed = Infinity,
    // How many times a commit was asked for: an answer that comes after
    // another was asked for is not used.
    requests = 0,
    // The commit that waits to be made into a city.
    wanted: Wanted | null = null,
    making = false,
    // The commit shown last, in numbers.
    latest: Project | null = null;
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  // Does some work between the frames, and returns its result, or nothing if it
  // was given up on the way. `job` is the city the work is for: all the work for
  // a city is given up together. `still` says whether the work is wanted yet.
  // Without it, work is given up once another commit was asked for, except
  // during a play, which goes on with the city it has begun.
  const slowly = <T>(steps: Steps<T>, job: Job, still?: () => boolean) =>
    sliced(steps, SLICE, () => {
      if (still ? !still() : wanted && !playing) job.dropped = true;
      return page.gone || job.dropped;
    });
  // Runs the work that is left when the worker has found the streets, also
  // between frames. The layout keeps the promise and waits for it where it
  // needs the streets, so a failure is told there and not here.
  const aside = (job: Job, still?: () => boolean) => (steps: Steps<any>) => {
    const done = slowly(steps, job, still);
    done.catch(() => {});
    return done;
  };
  // Makes what draws a city that is laid out: its renderer and its mesh. Where
  // nothing draws, that is null, once the city has its streets. Nothing is
  // returned if the work was given up. With `bare` the mesh is made without its
  // fine details.
  async function makeReady(
    next: Model,
    job: Job,
    meshEngine: Engine | undefined,
    still?: () => boolean,
    bare = () => false,
  ): Promise<Ready | null | undefined> {
    if (!page.painter) {
      await next.pending;
      return next.streets ? null : undefined;
    }
    await pause();
    const shapes = buildingsOf(next);
    await pause();
    const ready: Ready = { renderer: page.renderer(next, shapes) };
    await pause();
    ready.mesh = await slowly(
      cityMeshSteps(next, shapes, meshEngine, bare()),
      job,
      still,
    );
    return ready.mesh && ready;
  }
  function swap(next: Next, k: number, smoothly: boolean, same: boolean) {
    made = k;
    page.swap(next, smoothly, same);
  }
  // The ground of each city has a number, and a city that is laid out the
  // same as the one before it gets the same number. `planned` is the ground
  // of the city laid out last and `drawn` that of the city on screen. They
  // can differ, since a city that is laid out is not always drawn.
  let grounds = 0,
    planned: number | undefined = 0,
    drawn: number | undefined = 0;
  // What the ground of the city laid out last was laid out from, as the
  // timeline names it.
  let shaped: object | undefined;
  // The worker that finds the streets, started with the first city that is
  // made here.
  let engine: Engine | undefined;
  // Two cities are made at a time, one behind the other. While the worker
  // finds the streets of one, its buildings are made, and the city after
  // it is laid out; when its streets come the rest of it is made and it is
  // drawn. Cities are drawn in the order they were laid out, and a third
  // is not laid out until the first of the two is drawn.
  async function make() {
    if (making) return;
    making = true;
    let last: Promise<void> | null = null;
    try {
      // A commit may be asked for while the last city is still being
      // finished. Then `making` is set and `show` starts nothing, so it has
      // to be made here.
      do {
        while (wanted && !page.gone) {
          const job: Wanted & Job = { ...wanted, dropped: false };
          wanted = null;
          // Where the cities are behind the commits, a commit that leaves
          // the ground as it is is not made into a city: it would look like
          // the last one, whose buildings are at the new heights already.
          // It is made when the play stops there.
          if (playing && job.behind && job.sketch.shape === shaped) continue;
          const next = await slowly(
            projectGraphSteps(
              job.sketch,
              plan,
              (engine ??= beside()),
              aside(job),
            ),
            job,
          );
          await last;
          if (page.gone) break;
          if (!next) continue;
          next.ground = next.same ? planned : ++grounds;
          planned = next.ground;
          shaped = job.sketch.shape;
          last = finish(job, next);
          // A failure is told where `last` is waited for.
          last.catch(() => {});
        }
        await last;
      } while (wanted && !page.gone);
    } catch (error) {
      console.error(error);
      playing = false;
    } finally {
      making = false;
    }
  }
  // The rest of a city that is laid out: what the GPU draws of it, and
  // the change to it.
  async function finish(job: Wanted & Job, next: Model) {
    const same = next.ground === drawn;
    // Where the ground is the same and the next commit waits already, the
    // city on screen will do: its buildings are at the new heights.
    if (same && playing && wanted) return;
    const ready = await makeReady(next, job, engine, undefined, hurried);
    if (page.gone || ready === undefined) return;
    // Putting the city on screen takes a while itself, so it gets a turn
    // of its own between two frames.
    await pause();
    if (page.gone) return;
    swap(
      { project: job.sketch, model: next, ready },
      job.k,
      job.smoothly,
      same,
    );
    drawn = next.ground;
    sketched = true;
    // The buildings go on to the commit that is shown, if it is a
    // later one by now.
    if (latest && latest.at !== job.k) page.lift(latest, job.smoothly);
    restSoon();
    await pause();
  }
  // Someone may have stopped at the commit that is shown.
  function restSoon() {
    clearTimeout(resting);
    if (!playing && !page.gone) resting = setTimeout(rest, REST);
  }
  // Goes to a commit.
  async function show(k: number, smoothly = true) {
    k = Math.max(0, Math.min(past.length - 1, k));
    clearTimeout(resting);
    if (!line || page.gone) return;
    went = true;
    at = k;
    const mine = ++requests;
    let sketch: Project;
    try {
      sketch = await line.at(k);
    } catch (error) {
      console.error(error);
      if (mine !== requests) return;
      // The server may be gone. The city shown stays, and so does its commit.
      playing = false;
      at = latest?.at ?? project.at!;
      restSoon();
      return;
    }
    if (page.gone || mine !== requests) return;
    latest = sketch;
    changed = sketch.changed;
    files = sketch.files.length;
    smoothly &&= page.smooth;
    page.lift(sketch, smoothly);
    if (k !== made || making) {
      // A commit that still waits to be made gives way to this one. That
      // one waits means that the cities are behind the commits.
      wanted = { sketch, k, smoothly, behind: !!wanted };
      make();
    } else restSoon();
  }
  // Someone has stopped at a commit, and the city on screen is made of it:
  // it is given what is in its files, so that they can be opened. This is
  // done between frames as well, so that the pointer still answers in a
  // large city. No worker is started only for this.
  async function rest() {
    const k = at,
      still = () =>
        !page.gone && !playing && !making && k === at && k === made && sketched;
    if (!still()) return;
    missed = Infinity;
    const whole = await line!
      .whole(k)
      .catch((error: unknown) => void console.error(error));
    if (!whole) missed = performance.now();
    if (!whole || whole.short || !still()) return;
    const job = { dropped: false },
      next = await slowly(regraphSteps(page.model, whole), job, still);
    if (!next) return;
    const ready = await makeReady(next, job, engine ?? here, still);
    if (ready === undefined || !still()) return;
    swap({ project: whole, model: next, ready }, k, page.smooth, true);
    sketched = false;
  }
  // Ends the play. `run` counts the plays, so that one that is ended while
  // it waits does nothing more when it wakes.
  let run = 0;
  function halt() {
    playing = false;
    run++;
  }
  function step(by: number) {
    halt();
    show(at + by);
  }
  // The slider was moved. The city follows it at once, without easing.
  function slide(k: number) {
    halt();
    show(k, false);
  }
  async function play() {
    if (playing || past.length < 2) {
      halt();
      show(at);
      return;
    }
    playing = true;
    const mine = ++run;
    // From the last commit there is nowhere to go but back to the first.
    if (at >= past.length - 1) {
      await show(0, false);
      await wait(DWELL / pace);
    }
    // The commits go by at the pace that was chosen, however long a city
    // takes to make: where the last step took longer than a commit is
    // given, the commits that were due in that time are passed over.
    let by = 1;
    while (playing && mine === run && !page.gone && at < past.length - 1) {
      const began = performance.now(),
        // The pace may be another one by the end of the step.
        dwell = DWELL / pace;
      await show(at + by);
      await wait(Math.max(0, dwell - (performance.now() - began)));
      by = Math.max(1, Math.round((performance.now() - began) / dwell));
    }
    // Whatever ended the play before its end has said what is to be shown.
    if (mine !== run) return;
    playing = false;
    show(at);
  }
  // Turns the city of a review to one of its sides.
  // `turns` counts them, so that a turn gives way to a later one.
  let turns = 0;
  async function turnTo(name: string) {
    if (!sides || name === side) return;
    side = name;
    const mine = ++turns,
      job = { dropped: false },
      still = () => mine === turns && !page.gone;
    const next = await slowly(
      projectGraphSteps(
        sides[name],
        plan,
        (engine ??= beside()),
        aside(job, still),
      ),
      job,
      still,
    );
    if (!next || !still()) return;
    const ready = await makeReady(next, job, engine, still);
    if (ready === undefined || !still()) return;
    await pause();
    if (!still()) return;
    swap(
      { project: sides[name], model: next, ready },
      made,
      page.smooth,
      false,
    );
  }
  return {
    past,
    most,
    get at() {
      return at;
    },
    get playing() {
      return playing;
    },
    get changed() {
      return changed;
    },
    get files() {
      return files;
    },
    get pace() {
      return pace;
    },
    get side() {
      return side;
    },
    // How long a commit is shown while the commits play.
    get dwell() {
      return DWELL / pace;
    },
    get went() {
      return went;
    },
    hurried,
    flow,
    step,
    slide,
    play,
    turnTo,
    faster() {
      pace = PACES[(PACES.indexOf(pace) + 1) % PACES.length];
    },
    // The city is on screen for the first time. If it was opened from its
    // numbers alone, it is now given what is in its files.
    seen() {
      if (sketched) requestAnimationFrame(() => setTimeout(rest));
    },
    // Code is looked at. If it could not be read the last time, because the
    // server was away or busy, it is asked for once more.
    again() {
      if (performance.now() - missed > AGAIN) rest();
    },
    close() {
      clearTimeout(resting);
      engine?.close?.();
    },
  };
}
export type Playback = ReturnType<typeof playback>;
