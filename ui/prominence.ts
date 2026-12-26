// Which places matter most, and which of them are shown when there is no room
// for all.
import type { Link, Place } from "./types.ts";

// How much each point is depended on: the number of distinct points that
// depend on it, then the weight of those dependencies to part ties. The same
// count sets the height of a building, so the names shown first belong to
// the tallest. A link is shown in the order of its own weight.
export function prominence(points: Place[], links: Link[]) {
  const steps = prominenceSteps(points, links);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

// The same, a part at a time, for a city with many points.
export function* prominenceSteps(points: Place[], links: Link[]) {
  const place = new Map<Place, number>(),
    count = new Uint32Array(points.length),
    total = new Float64Array(points.length);
  for (let i = 0; i < points.length; i++) place.set(points[i], i);
  yield;
  for (let i = 0; i < links.length; i++) {
    if (i % 16384 === 16383) yield;
    const arc = links[i];
    arc.flow = arc.a === arc.b ? 0 : arc.weight;
    if (!arc.flow) continue;
    const at = place.get(arc.b);
    if (at === undefined) continue;
    count[at]++;
    total[at] += arc.weight;
  }
  yield;
  const scores = new Map<Place, number>();
  for (let i = 0; i < points.length; i++) {
    if (i % 16384 === 16383) yield;
    const weight = total[i];
    scores.set(points[i], 1 + count[i] + weight / (1 + weight));
  }
  return scores;
}

// Dimensions are CSS pixels: changing display scale alone should not change
// how many readable names fit on the same viewport.
export function displayBudget(w: number, h: number) {
  const area = w * h;
  return {
    nodes: Math.max(1, Math.round(area / 13000)),
    labels: Math.round(area / 26000),
    edges: Math.round(area / 16500),
  };
}

interface Entry<T> {
  item: T;
  score: number;
  index: number;
}
// The `limit` items with the highest scores, highest first, kept in a bounded
// heap. One without a score is left out: so a symbol off the screen gives way to
// less prominent ones when the user zooms into their file.
export function best<T>(
  items: Iterable<T>,
  limit: number,
  score: (item: T) => number | undefined,
): T[] {
  if (limit <= 0) return [];
  const heap: Entry<T>[] = [];
  const less = (a: Entry<T>, b: Entry<T>) =>
    a.score < b.score || (a.score === b.score && a.index > b.index);
  let index = 0;
  for (const item of items) {
    const value = score(item);
    index++;
    if (!value || (heap.length === limit && value <= heap[0].score)) continue;
    const entry = { item, score: value, index };
    if (heap.length < limit) {
      let i = heap.length;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (!less(entry, heap[parent])) break;
        heap[i] = heap[parent];
        i = parent;
      }
      heap[i] = entry;
    } else {
      let i = 0;
      while (i * 2 + 1 < limit) {
        let child = i * 2 + 1;
        if (child + 1 < limit && less(heap[child + 1], heap[child])) child++;
        if (!less(heap[child], entry)) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = entry;
    }
  }
  return heap
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((e) => e.item);
}

// Give sparse regions a chance before filling remaining slots globally.
export function selectVisible<P extends { sx: number; sy: number }>(
  points: P[],
  count: number,
  w: number,
  h: number,
  score: (p: P) => number,
) {
  if (count <= 0) return [];
  const winners = new Map<number, { p: P; value: number }>();
  const quota = Math.round(count / 2);
  const cell = Math.sqrt((w * h) / quota);
  const columns = Math.ceil(w / cell) + 1;
  const global = best(points, count, (p: P) => {
    const value = score(p);
    if (!value) return 0;
    const key = Math.floor(p.sy / cell) * columns + Math.floor(p.sx / cell);
    const prev = winners.get(key);
    if (!prev || value > prev.value) winners.set(key, { p, value });
    return value;
  });
  const regional = best(winners.values(), quota, (v) => v.value).map(
    (v) => v.p,
  );
  return [...new Set([...regional, ...global])].slice(0, count);
}

// Keep history local to a renderer. It never changes the graph or its layout.
export function stableVisibility<P = Place>() {
  let current = new Set<P>(),
    pending = new Map<P, number>(),
    levels = new Map<P, number>(),
    initialized = false;
  let animating = false;
  return {
    weight(point: P) {
      return current.has(point) ? 1.3 : 1;
    },
    update(ranked: P[], limit: number, forced: Set<P>, elapsed: number) {
      const dt = initialized ? elapsed : Infinity;
      initialized = true;
      const next = new Set<P>(),
        waiting = new Map<P, number>();
      const wanted = ranked.slice(0, limit);
      for (const p of wanted) {
        const age = (pending.get(p) ?? 0) + dt;
        if (current.has(p) || age >= 80 || current.size < limit) next.add(p);
        else waiting.set(p, age);
      }
      // A short excursion over a cell boundary should not evict its winner.
      for (const p of current) {
        if (next.size >= limit) break;
        next.add(p);
      }
      current = next;
      pending = waiting;
      const visible = new Set([...current, ...forced]);
      const fading: P[] = [],
        opacity = new Map<P, number>();
      animating = waiting.size > 0;
      for (const p of visible) {
        const value = forced.has(p)
          ? 1
          : Math.min(1, (levels.get(p) ?? 0) + dt / 160);
        if (value < 1) animating = true;
        opacity.set(p, value);
      }
      for (const [p, level] of levels) {
        if (visible.has(p)) continue;
        const value = level - dt / 160;
        if (value <= 0) continue;
        fading.push(p);
        opacity.set(p, value);
        animating = true;
      }
      levels = opacity;
      return { visible, fading, opacity };
    },
    get animating() {
      return animating;
    },
  };
}
