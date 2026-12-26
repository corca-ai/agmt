import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

// What awiki does not say of the docs: that the files they link to are there,
// and that every document is one step from the entry. The names of
// declarations in the links are checked by awiki.
//
// A document goes by its path from the root, with slashes on every system,
// as the links have it.
const root = join(import.meta.dirname, "..");
const docs = readdirSync(join(root, "docs"))
  .filter((name) => name.endsWith(".md"))
  .map((name) => "docs/" + name);

// The files a document links to.
function links(path: string) {
  const text = readFileSync(join(root, path), "utf8")
    // An example in a block of code is no link.
    .replace(/^```[^]*?^```/gm, "");
  return [...text.matchAll(/\]\((?:<([^>]+)>|([^)\s]+))\)/g)]
    .map(([, angled, plain]) => angled ?? plain)
    .filter((to) => !/^[a-z]+:/.test(to))
    .map((to) => decodeURI(to.split("#")[0]))
    .map((to) => posix.join(posix.dirname(path), to));
}

test("every link of the docs goes to a file that is there", () => {
  for (const path of ["README.md", "AGENTS.md", ...docs])
    for (const file of links(path))
      assert.ok(existsSync(join(root, file)), `${path} links to ${file}`);
});

test("every document is linked from the entry document", () => {
  const entry = new Set(links("AGENTS.md"));
  for (const path of docs) assert.ok(entry.has(path), path);
});
