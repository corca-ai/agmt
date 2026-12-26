// Makes the archives of a release out of the programs that were built for it.
//
//   node release/pack.ts <folder of programs>
//
// The folder has one program for each system, named `agmt-<system>`. The
// archives are written into `dist/`. It is run from the root of the project.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

const built = process.argv[2];
if (!built) throw new Error("Usage: node release/pack.ts <folder of programs>");
const SYSTEMS = [
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "windows-x64",
];

// What `cargo metadata` says of a package, as far as it is read here. One
// without a source is part of this project.
interface Package {
  name: string;
  version: string;
  license: string;
  authors: string[];
  repository: string | null;
  source: string | null;
  manifest_path: string;
}

// The licences of everything the program is made of, as one text.
function notices() {
  const told: string[] = [];
  // Adds every licence in the folder of a package, those deeper in it too:
  // they are for the work of others that the package has in it. What it keeps
  // in node_modules is not in the program. Returns whether the package has a
  // licence of its own, at the top of its folder.
  const add = (title: string, folder: string) => {
    const found = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
      .filter(
        (file) =>
          /^(licen[sc]e|copying|notice)/i.test(basename(file)) &&
          !file.split(sep).includes("node_modules"),
      )
      .sort();
    for (const file of found)
      told.push(
        `${title}: ${file}\n\n${readFileSync(join(folder, file), "utf8")}`,
      );
    return found.some((file) => dirname(file) === ".");
  };
  // The terms of the MIT licence are the same for everyone but for the name.
  const terms = readFileSync("LICENSE", "utf8").replace(
    /^Copyright.*\n\n/m,
    "",
  );
  for (const manifest of ["Cargo.toml", "city/Cargo.toml"]) {
    const { packages }: { packages: Package[] } = JSON.parse(
      execFileSync(
        "cargo",
        [
          "metadata",
          "--format-version",
          "1",
          "--locked",
          "--manifest-path",
          manifest,
        ],
        // The answer is some megabytes long.
        { maxBuffer: 1 << 28, encoding: "utf8" },
      ),
    );
    for (const p of packages) {
      if (!p.source) continue;
      const title = `${p.name} ${p.version} (${p.license})`;
      if (add(title, dirname(p.manifest_path))) continue;
      // Some packages name their licence and leave its text out.
      if (!/\bMIT\b/.test(p.license))
        throw new Error("There is no licence text in " + title);
      told.push(
        [title, `By ${p.authors.join(", ")}\n${p.repository}`, terms].join(
          "\n\n",
        ),
      );
    }
  }
  // What the page is bundled with, and what Svelte brings along.
  for (const p of ["svelte", "clsx", "esm-env", "prismjs"])
    if (!add(p, join("node_modules", p)))
      throw new Error("There is no licence text in " + p);
  return told.join("\n\n" + "-".repeat(72) + "\n\n");
}

rmSync("dist", { recursive: true, force: true });
const licences = notices();
for (const system of SYSTEMS) {
  const windows = system.startsWith("windows");
  const program = join(built, "agmt-" + system);
  if (!existsSync(program)) throw new Error("There is no " + program);
  const folder = join("dist", system);
  mkdirSync(folder, { recursive: true });
  const own = join(folder, windows ? "agmt.exe" : "agmt");
  copyFileSync(program, own);
  // A file that GitHub hands from one job to the next is no longer marked as
  // a program.
  chmodSync(own, 0o755);
  copyFileSync("LICENSE", join(folder, "LICENSE"));
  writeFileSync(join(folder, "THIRD_PARTY_LICENSES"), licences);
  // Each system opens its own kind of archive with a click.
  const archive = `agmt-${system}.${windows ? "zip" : "tar.gz"}`;
  if (windows)
    execFileSync("zip", ["-qr", "../" + archive, "."], { cwd: folder });
  else execFileSync("tar", ["-czf", "../" + archive, "."], { cwd: folder });
}
