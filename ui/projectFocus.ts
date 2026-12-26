import type { Color, Link, Place, Street } from "./types.ts";
import { selectionAt } from "./projectGraph.ts";

// What is lit when something on the map is chosen or pointed at, in which
// colour, and how one selection passes into the next.

export const inColor = "#84c7fe",
  outColor = "#f5c476",
  // What depends on the chosen thing and is depended on by it too: a
  // colour of its own, and not a pale one that is taken for the chosen
  // thing itself.
  bothColor = "#c4a8ff",
  // The chosen thing is the one white thing on the map.
  chosenColor = "#ffffff",
  // The chosen piece of a road, between what comes into it and what leaves.
  viaColor = "#ffffff";

// What a chosen place reaches at one level, and the colour each is lit in.
export interface Focus {
  focus?: Place;
  near: Map<Place, Color>;
  edges: Map<Link, Color>;
  // Links between two places that depend on each other. They are drawn apart.
  reciprocal: Set<Link>;
  // The piece of road, where one is chosen.
  via?: Street;
  // How strongly the selection shows, while it comes and goes.
  emphasis?: number;
}
export type Resolve = ReturnType<typeof projectFocus>;
interface Tint {
  color: Color;
  alpha: number;
}
export type Paint = ReturnType<
  ReturnType<typeof focusTransition>["begin"]
>["paint"];
type Target = Place | null | undefined;

// The map, its symbols and the lines over the code all light what this says.
// It is worked out for the current target only, and for a level once the camera
// has reached it.
export function projectFocus() {
  let target: Target,
    levels: Focus[] = [];
  return function resolve(point: Target, level: number): Focus {
    if (point !== target) {
      target = point;
      levels = [];
    }
    if (levels[level]) return levels[level];
    if (point?.road) return (levels[level] = through(point, point.road, level));
    const links = point ? selectionAt(point, level) : null;
    const focus = links?.focus;
    const reciprocal = new Set<Link>(),
      incoming = new Map<Place, Map<Place, Link>>();
    const near = new Map<Place, Color>(),
      edges = new Map<Link, Color>();
    function add(arc: Link, inside: Place, outside: Place, color: Color) {
      edges.set(arc, color);
      if (color === inColor) {
        if (!incoming.has(outside)) incoming.set(outside, new Map());
        incoming.get(outside)!.set(inside, arc);
      } else {
        const reverse = incoming.get(outside)?.get(inside);
        if (reverse && reverse !== arc) {
          reciprocal.add(reverse);
          reciprocal.add(arc);
        }
      }
      const previous = near.get(outside);
      near.set(outside, previous && previous !== color ? bothColor : color);
      if (inside !== focus) near.set(inside, "#e0e6ec");
    }
    if (links) {
      for (const arc of links.incoming) add(arc, arc.b, arc.a, inColor);
      for (const arc of links.outgoing) add(arc, arc.a, arc.b, outColor);
    }
    return (levels[level] = {
      focus,
      near,
      edges,
      reciprocal,
    });
  };
}

// A piece of road stands between the files that send dependencies over it
// and the files those reach. The road takes the place of the selection: what
// comes into it is blue and what leaves it is amber, as for a building.
function through(
  focus: Place,
  { street, arcs }: NonNullable<Place["road"]>,
  level: number,
): Focus {
  const near = new Map<Place, Color>(),
    edges = new Map<Link, Color>();
  if (level === 1)
    for (const arc of arcs) {
      edges.set(arc, outColor);
      for (const [p, color] of [
        [arc.a, inColor],
        [arc.b, outColor],
      ] as [Place, Color][]) {
        const previous = near.get(p);
        near.set(p, previous && previous !== color ? bothColor : color);
      }
    }
  return {
    focus,
    near,
    edges,
    reciprocal: new Set(),
    via: street,
  };
}

// Interpolate each frame from the last displayed shade. Reversing a hover
// mid-transition starts from the current color without delaying the camera.
export function shade(from: Color | undefined, to: Color, step: number) {
  if (!from || from === to || step >= 1) return to;
  const a = parseInt(from.slice(1), 16),
    b = parseInt(to.slice(1), 16);
  let value = 0;
  for (const shift of [16, 8, 0]) {
    const start = (a >> shift) & 255,
      end = (b >> shift) & 255;
    value = (value << 8) + Math.round(start + (end - start) * step);
  }
  return "#" + value.toString(16).padStart(6, "0");
}
// How colours and strengths pass from one selection to the next: a frame says
// how it would have each thing (`paint`) and is told how it is by now.
export function focusTransition() {
  // How long a change of the selection takes, in milliseconds.
  const DURATION = 260;
  let lastTarget: Target,
    lastHover: Target,
    remaining = 0,
    initialized = false;
  let previous = new Map<string, Map<object, Tint>>();
  return {
    begin(target: Target, hover: Target, elapsed: number) {
      if (initialized && (target !== lastTarget || hover !== lastHover))
        remaining = DURATION;
      initialized = true;
      lastTarget = target;
      lastHover = hover;
      const step = remaining ? Math.min(1, elapsed / remaining) : 1;
      remaining = Math.max(0, remaining - elapsed);
      const old = previous;
      previous = new Map();
      // A thing is known by its `key` and by the `channel` it is painted in,
      // since the same place may be a lit building and a symbol at once.
      function paint(
        channel: string,
        key: object,
        // A thing that has no colour of its own is painted for its strength.
        color: Color | null,
        alpha = 1,
      ): Tint {
        const before = old.get(channel)?.get(key);
        const value = {
          color: shade(before?.color, color!, step),
          alpha:
            step === 1
              ? alpha
              : (before?.alpha ?? 0) * (1 - step) + alpha * step,
        };
        if (!previous.has(channel)) previous.set(channel, new Map());
        previous.get(channel)!.set(key, value);
        return value;
      }
      return { step, paint };
    },
    // Something other than the selection has changed what is lit: it
    // comes and goes over the same time.
    stir() {
      if (initialized) remaining = DURATION;
    },
    get animating() {
      return remaining > 0;
    },
  };
}
