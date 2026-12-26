import type { Place } from "./types.ts";

// The words the panels and cards share.

// What a thing of the map is called, and where it is.
export function called(p: Place) {
  // The key of a type has its kind and its position in it, which are not
  // part of its name.
  if (p.level === 2) return { name: p.name, place: p.parent.id };
  // The top folder has no path of its own and goes by the city.
  if (p.id === "./") return { name: p.name, place: "" };
  // The path of a folder ends with a slash.
  const path = p.level === 0 ? p.id.slice(0, -1) : p.id,
    cut = path.lastIndexOf("/");
  return cut < 0
    ? { name: path, place: "" }
    : { name: path.slice(cut + 1), place: path.slice(0, cut) };
}
// The same in one line, for a list. The code of a file outside every
// declaration goes by the file.
export const fullName = (p: Place) =>
  p.level < 2 ? p.id : p.whole ? p.parent.id : p.parent.id + "::" + p.name;
// How long a file is, or the files of a folder together. A file whose contents
// the city leaves out has a length that nobody knows.
export function lengthOf(p: Place) {
  const known = (p.level === 0 ? p.children : [p]).filter((f) => !f.unread);
  return known.length
    ? amount(
        known.reduce((n, f) => n + (f.lines || 0), 0),
        "line",
      )
    : "contents left out";
}
// A number with what it counts: "1 file", "1,234 files". A word that does not
// take an s is given both ways.
export const amount = (n: number, one: string, many = one + "s") =>
  n.toLocaleString() + " " + (n === 1 ? one : many);
// What the user does to select a building.
export const press = globalThis.matchMedia?.("(hover: none)")?.matches
  ? "Tap"
  : "Click";
