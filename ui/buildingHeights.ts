import type { Building, Point } from "./types.ts";

type Row = ArrayLike<number>;
// The buildings on their way from the heights `was` to the heights `to`.
interface Change {
  to: number[];
  was: Row;
  // How long it has been under way and how long it takes, in milliseconds.
  t: number;
  step: number;
  // How fast it starts (`eased`).
  slope: number;
  // Whether no frame has been drawn of it yet.
  fresh?: boolean;
}

// How long a change takes where nothing else is asked for, in milliseconds.
const STEP = 620;

// The heights of the buildings on their way from one commit to the next. The
// buildings keep their forms: those that were not there rise from the ground,
// those that will not be there sink into it, and the rest come to their new
// heights. `height` of each of `shapes` is what it stands at in this frame.
export function buildingHeights(shapes: Building[]) {
  let change: Change | null = null,
    // How far from its place each building stood in the city before, east and
    // south by turns.
    came: Row | null = null,
    // How much of that way was left when the change under way began, and how
    // long the ways of all the buildings are together.
    left = 0,
    reach = 0,
    // Whether the heights have moved since they were last put in `tall`.
    moved = true;
  // The heights in one row, for the loops that ask for all of them.
  const tall = new Float64Array(shapes.length);
  // Where a place of the city lay in the city before, as how far that is from
  // where it lies now: its name comes over with it.
  const drifts = new Map<object, Point>();
  // This city has just taken the place of the one before it. `was` is what
  // each building stood at there, and `from` how far from its place it stood:
  // it comes over from there as it rises. `ms` is how long that takes, and
  // `force` how fast things moved in the city before (`moving`): they go on
  // moving here.
  function arrive(
    was: Row,
    from: Row | null | undefined,
    ms = STEP,
    force = 0,
  ) {
    const to = shapes.map(({ height }) => height);
    reach = 0;
    let trip = 0;
    for (const [i, shape] of shapes.entries()) {
      shape.height = was[i];
      trip += Math.abs(to[i] - was[i]);
      if (!from || !(from[2 * i] || from[2 * i + 1])) continue;
      drifts.set(shape.p, { x: from[2 * i], y: from[2 * i + 1] });
      reach += Math.hypot(from[2 * i], from[2 * i + 1]);
    }
    change = { to, was, ...begin(ms, force, trip + reach) };
    came = from ?? null;
    left = drifts.size ? 1 : 0;
    moved = true;
  }
  // A change from one commit to the next comes to rest at its end, but it
  // does not have to start from rest: changes that follow each other
  // closely should read as one movement and not as a row of starts and
  // stops. `slope` is the speed it starts at, as a share of the whole way
  // in the whole time: none gives the plain ease of a change from rest,
  // three is the most that never overshoots.
  function eased({ t, step, slope: s }: Change) {
    const u = Math.min(1, t / step);
    return ((s - 2) * u + (3 - 2 * s)) * u * u + s * u;
  }
  // What is under way: how far everything still has to go, taken
  // together, times the share of that it covers in a millisecond.
  function moving() {
    if (!change) return 0;
    const u = Math.min(1, change.t / change.step),
      s = change.slope,
      rest = 1 - eased(change);
    if (rest <= 1e-4) return 0;
    let far = reach * away();
    for (const [i, shape] of shapes.entries())
      far += Math.abs(change.to[i] - shape.height);
    return (
      (far * ((3 * (s - 2) * u + 2 * (3 - 2 * s)) * u + s)) / change.step / rest
    );
  }
  // The start of a change of `ms` that has `trip` to cover in all and
  // takes over what was moving with `force`. All of it starts at one
  // speed, so that speed is the one that keeps as much moving as was:
  // where the change only goes on with what was under way, nothing is
  // seen of the handing over, and where most of it is new it starts
  // nearly from rest. What was going too fast to take as long as that is
  // given less time, down to six tenths of it.
  function begin(ms: number, force: number, trip: number) {
    let slope = trip > 0 && force > 0 ? (force * ms) / trip : 0;
    if (slope > 3) {
      ms = Math.max((3 * trip) / force, ms * 0.6);
      slope = Math.min(3, (force * ms) / trip);
    }
    // The frame it is begun in may have been a long one: that time is
    // not its own.
    return { t: 0, step: ms, slope, fresh: true };
  }
  // How much of its way each building still has to come, of the whole.
  function away() {
    if (!left || !change) return 0;
    return left * (1 - eased(change));
  }
  // The buildings set out for the heights `to`, each in the form it has.
  // Returns what they stand at and how much of its way from another place each
  // still has to come, or nothing where they are on their way there already.
  function stand(to: number[], atOnce = false, ms = STEP * 0.55) {
    const was = shapes.map((shape) => shape.height);
    // Where every building is at the height asked for, or on its way to
    // it, there is nothing to begin: what is under way goes on as it is.
    if (
      !atOnce &&
      to.every(
        (next, i: number) =>
          next === (change ? change.to[i] : shapes[i].height),
      )
    )
      return null;
    // A building that is on its way from another place goes on from
    // where it has come to.
    const force = moving();
    left = away();
    let trip = reach * left;
    for (const [i, next] of to.entries()) trip += Math.abs(next - was[i]);
    change = {
      to,
      was,
      ...(atOnce ? { t: 0, step: 1, slope: 0 } : begin(ms, force, trip)),
    };
    return { was, left };
  }
  // Moves the change on by `elapsed` ms and says how far the heights have
  // come.
  function advance(elapsed: number) {
    const grow = grown(elapsed);
    if (moved) {
      for (let k = 0; k < shapes.length; k++) tall[k] = shapes[k].height;
      moved = !!change;
    }
    return grow;
  }
  function grown(elapsed: number) {
    if (!change) return 1;
    moved = true;
    if (change.fresh) {
      change.fresh = false;
      // Without motion a change is over in its first frame.
      if (elapsed < Infinity) elapsed = Math.min(elapsed, 16);
    }
    change.t += elapsed;
    const { to } = change,
      grow = eased(change);
    for (const [i, shape] of shapes.entries())
      shape.height = change.was[i] + (to[i] - change.was[i]) * grow;
    if (change.t >= change.step) change = null;
    return grow;
  }
  return {
    tall,
    drifts,
    arrive,
    stand,
    advance,
    away,
    moving,
    get came() {
      return came;
    },
    // The heights the buildings are on their way between, if they are, and
    // how much of their way from another place was left when they set out.
    get way(): { was: number[]; to: number[]; left: number } | null {
      return change && { was: Array.from(change.was), to: change.to, left };
    },
    get changing() {
      return !!change;
    },
  };
}
