import type { Model, Place, Project, View } from "./types.ts";
import { sourceY } from "./projectCode.ts";
import { identity } from "./spatial.ts";
import { symbolZoom } from "./cityCamera.ts";

// What is kept of how the page was left, and what its address asks for. The
// view of a city is kept for as long as the tab is open, and a few choices
// that hold for every city are kept for good.

// The address names what to go to after its `#`: `#?symbol=<name of a file or
// a declaration>`, or something to visit (`sightAsked`).
export const hashParams = () =>
  new URLSearchParams(location.hash.split("?")[1]);

// The name the view of a city is kept under.
export const viewKey = (project: Project) =>
  "agmt:dependencies:" +
  location.pathname +
  ":" +
  project.project +
  (project.review ? ":review" : "");

// Whether a city of which only the numbers are known (`sketch`) is enough to
// open the page with. It is not where the address or the view that was kept
// leads to something inside a file.
export function plainly(city: Project) {
  const symbol = hashParams().get("symbol"),
    kept = readView(viewKey(city));
  if (symbol && !city.byPath.has(symbol)) return false;
  return !kept || !(kept.selected?.level === 2 || kept.z >= symbolZoom);
}

// A view as it is kept. It is told from the middle of the window, so that it
// holds in a window of another size.
export function viewState(
  view: View,
  width: number,
  height: number,
  picked: Place | null,
  scroll: any,
) {
  const { x, y, z } = view;
  const selected = picked && {
    level: picked.level,
    file: picked.parent.id,
    key: identity(picked),
    screenX: x - width / 2 + picked.x * 1.4 * z,
    screenY: y - height / 2 + sourceY(picked, z) * z,
  };
  return { dx: x - width / 2, dy: y - height / 2, z, selected, scroll };
}

// The view that was kept, for a window and a city as they are now. Nothing,
// if none was kept.
export function restoreView(
  saved: any,
  width: number,
  height: number,
  model: Model,
) {
  if (
    !saved ||
    ![saved.dx, saved.dy, saved.z].every(Number.isFinite) ||
    saved.z <= 0
  )
    return;
  const { dx, dy, z, selected: s } = saved;
  let picked: Place | null = null,
    x = width / 2 + dx,
    y = height / 2 + dy;
  if (s) {
    const candidates =
      s.level === 2
        ? model.files.get(s.file)?.children
        : model.levels[s.level]?.points;
    picked = candidates?.find((p: Place) => identity(p) === s.key) ?? null;
    // The selection may stand elsewhere in the city by now. It is shown at
    // the place on the screen it had.
    if (picked && Number.isFinite(s.screenX) && Number.isFinite(s.screenY)) {
      x += s.screenX - (dx + picked.x * 1.4 * z);
      y += s.screenY - (dy + sourceY(picked, z) * z);
    }
  }
  return { view: { x, y, z }, picked, scroll: picked ? saved.scroll : null };
}

export function readView(key: string) {
  try {
    return JSON.parse(sessionStorage.getItem(key)!);
  } catch {
    return null;
  }
}
export function writeView(key: string, state: any) {
  try {
    sessionStorage.setItem(key, JSON.stringify(state));
  } catch {
    /* Storage may be disabled. */
  }
}

// The choices that hold for every city.
export function recall(key: string) {
  try {
    return localStorage.getItem("agmt." + key);
  } catch {
    return null;
  }
}
export function remember(key: string, value: string) {
  try {
    localStorage.setItem("agmt." + key, value);
  } catch {
    /* Storage may be disabled. */
  }
}
