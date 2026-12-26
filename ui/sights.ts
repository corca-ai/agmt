import type { Model, Place, Point, Size } from "./types.ts";

// The things on the map that the legend lists. The user can visit those of a
// kind one after another, or name one in the address.
export type Sight = "cranes" | "beacons" | "landmarks" | "bridges" | "parks";

// A piece of ground to look at, where there is no file to choose.
export interface Ground {
  center: Point;
  plot: Size;
}

// One of them: a file to be chosen, or a piece of ground.
export function sight(
  model: Model,
  kind: Sight,
  i: number,
): { file?: Place; ground?: Ground } | undefined {
  if (kind === "bridges") {
    const bridge = model.bridges[i];
    if (!bridge) return;
    const { a, b, length } = bridge;
    return {
      ground: {
        center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        plot: { w: length * 3, h: length * 2 },
      },
    };
  }
  if (kind === "parks") {
    const ground = model.parks[i];
    return ground && { ground };
  }
  const file = model[kind][i];
  return file && { file };
}

// The one the address names, if any: `#?crane=2` is the second crane.
export function sightAsked(
  params: URLSearchParams,
): [kind: Sight, i: number] | undefined {
  for (const [name, kind] of [
    ["crane", "cranes"],
    ["bridge", "bridges"],
    ["park", "parks"],
  ] as [string, Sight][])
    if (params.has(name)) return [kind, Number(params.get(name)) - 1];
}
