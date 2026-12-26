import type { Place, Point } from "./types.ts";
import { smooth } from "./smooth.ts";
import { area } from "./parcels.ts";

// A folder that holds districts, summed up from them as the map names it.
export interface Group extends Point {
  id: string;
  name: string;
  parent?: Group;
  size: number;
  count: number;
  center: Point;
  depth: number;
  // It is no place of the city: it has none of what only a place has.
  level?: undefined;
}
// How the name of a district stands to those of the groups around it.
export interface District {
  size: number;
  standalone: boolean;
  sameName: boolean;
  // How far north of its middle its name is set, out of the way of cranes.
  lift?: number;
}

// Intermediate folders are map annotations. Keep them out of the dependency
// graph so that they do not change selection, ranking or street geometry.
export function places(folders: Place[]) {
  const groups = new Map<string, Group>(),
    districts = new Map<Place, District>();
  let total = 0;
  for (const p of folders) {
    const size = area(p.plot.poly);
    total += size;
    districts.set(p, { size } as District);
    let path = "",
      g: Group | undefined;
    for (const part of p.id.split("/").filter(Boolean)) {
      const parent = g;
      path += part + "/";
      g = groups.get(path);
      if (!g) {
        g = {
          id: path,
          name: part,
          parent,
          size: 0,
          count: 0,
          x: 0,
          y: 0,
        } as Group;
        groups.set(path, g);
      }
      g.size += size;
      g.count++;
      g.x += size * p.center.x;
      g.y += size * p.center.y;
    }
  }
  const regions: Group[] = [];
  for (const g of groups.values()) {
    if (g.count < 2 || g.size > total * 0.8) continue;
    if (
      g.parent &&
      g.parent.size <= total * 0.8 &&
      g.size > g.parent.size * 0.85
    )
      continue;
    g.center = { x: g.x / g.size, y: g.y / g.size };
    regions.push(g);
  }
  const visible = new Set(regions);
  const suffixes = new Map<string, number>();
  for (const g of regions) {
    let parent = g.parent;
    while (parent && !visible.has(parent)) parent = parent.parent;
    g.depth = parent ? parent.depth + 1 : 0;
    const parts = g.id.slice(0, -1).split("/");
    for (let i = 0; i < parts.length; i++) {
      const suffix = parts.slice(i).join("/");
      suffixes.set(suffix, (suffixes.get(suffix) ?? 0) + 1);
    }
  }
  for (const g of regions) {
    const parts = g.id.slice(0, -1).split("/");
    while (parts.length > 1 && suffixes.get(parts.slice(1).join("/")) === 1)
      parts.shift();
    g.name = parts.join("/");
  }
  for (const [p, d] of districts) {
    let group = groups.get(p.id);
    while (group && !visible.has(group)) group = group.parent;
    d.standalone = !group;
    d.sameName = group?.id === p.id;
  }
  return { regions, districts };
}

export function placeStyle(
  size: number,
  z: number,
  viewport: number,
  group: boolean,
  depth = 0,
) {
  const span = Math.sqrt(size) * z;
  const prominence = smooth(Math.log2(Math.max(1, span / 72)) / 2.45);
  const fade = 1 - smooth((span / viewport - 0.48) / 0.58);
  return {
    size: group
      ? 14 + (2 + prominence * 10) / (1 + depth * 0.65)
      : 11 + prominence * 3,
    opacity:
      smooth((span - (group ? 48 + 30 * depth : 28)) / (group ? 65 : 48)) *
      fade,
  };
}

// Where a name may stand, in the order to try: on the roof or the ground
// it names, just above the far edge of that roof (`crown`, for a raised
// building), a line higher, a line lower. A name that is up tries the place
// it has first, so that it does not wander. Each entry is [place, offset].
export function nameOffsets(pitch: number, crown: number | null, kept = 0) {
  const places = [
    [0, 0],
    [1, crown],
    [2, -pitch],
    [3, pitch],
  ].filter((place) => place[1] != null) as [slot: number, offset: number][];
  const first = places.findIndex((place) => place[0] === kept);
  if (first > 0) places.unshift(...places.splice(first, 1));
  return places;
}
