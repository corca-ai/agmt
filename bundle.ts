// Builds the page in `ui/` into `web/`: one script with everything in it,
// styles and city engine included. It also tidies the cities that lie in
// `web/` beside it. With PLAIN=1 in the environment the script is left
// readable. It is run from the root of the project (`npm run build`).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { build, transform, type BuildOptions, type Plugin } from "esbuild";
import { compile, compileModule } from "svelte/compiler";

const read = (name: string) => readFileSync("web/" + name, "utf8");
// Writes a file only where it is different: the program that carries the page
// is built again when one of its files is written.
function put(name: string, text: string) {
  if (!existsSync("web/" + name) || read(name) !== text)
    writeFileSync("web/" + name, text);
}

const svelte: Plugin = {
  name: "svelte",
  setup(builder) {
    builder.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
      const result = compile(readFileSync(path, "utf8"), {
        filename: path,
        generate: "client",
        css: "injected",
        runes: true,
      });
      for (const warning of result.warnings)
        console.warn(path, warning.message);
      return { contents: result.js.code };
    });
    // Runes outside a component. The compiler reads them without types.
    builder.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
      const { code } = await transform(readFileSync(path, "utf8"), {
        loader: "ts",
        target: "esnext",
      });
      return { contents: compileModule(code, { filename: path }).js.code };
    });
  },
};

// One script and everything it imports, as text.
async function bundle(entry: string, options: BuildOptions = {}) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "iife",
    minify: !process.env.PLAIN,
    ...options,
  });
  return outputFiles![0].text;
}

// The part of the page that is written in Rust is built first: the page
// carries the module inside it, and tests read it from where it is built.
execFileSync(
  "cargo",
  [
    "build",
    "--release",
    "--quiet",
    "--target",
    "wasm32-unknown-unknown",
    "--manifest-path",
    "city/Cargo.toml",
    "--target-dir",
    "target/city",
  ],
  { stdio: "inherit" },
);
// The worker is written into the page as text and started from there, so
// the page is one script to serve. The module is sent to it when it starts.
const worker = await bundle("ui/cityWorker.ts");
put(
  "app.js",
  await bundle("ui/main.ts", {
    conditions: ["svelte", "browser"],
    // The module is carried as text and read back in a way browsers of a
    // few years ago know as well.
    target: "es2022",
    loader: { ".wasm": "binary" },
    define: {
      "process.env.NODE_ENV": '"production"',
      __CITY_WORKER__: JSON.stringify(worker),
    },
    plugins: [svelte],
  }),
);
// The page asks for its files by what is in them, so a browser may keep each.
// Every version of the Rust compiler makes another script, so the page with
// these names is not kept in Git.
put(
  "index.html",
  readFileSync("ui/index.html", "utf8").replace(
    /style\.css|app\.js/g,
    (file) => {
      const hash = createHash("sha256").update(read(file)).digest("hex");
      return file + "?v=" + hash.slice(0, 16);
    },
  ),
);

// A city as web/manifest.json lists it, with the pieces it stands on. The
// analyser lists a city there itself when it writes one into web/.
interface City {
  main: string;
  packs: string[];
  timeline?: string;
}
// A city whose record is gone is taken off the list.
const listed: City[] = existsSync("web/manifest.json")
  ? (JSON.parse(read("manifest.json")).cities ?? [])
  : [];
const cities = listed.filter(
  (city) => city.packs && existsSync("web/" + city.main),
);
put("manifest.json", JSON.stringify({ cities }));

// A piece no listed city stands on is cleared away once it has lain for ten
// minutes: the analyser may have written it a moment ago for a city it has
// yet to list.
const WAIT = 600_000;
const used = new Set(
  cities.flatMap(({ main, packs, timeline }) => [main, ...packs, timeline]),
);
mkdirSync("web/packs", { recursive: true });
for (const name of readdirSync("web/packs")) {
  const path = "web/packs/" + name;
  if (
    /^[a-f0-9]{32}\.bin$/.test(name) &&
    !used.has("packs/" + name) &&
    Date.now() - statSync(path).mtimeMs > WAIT
  )
    unlinkSync(path);
}
