The page is built first and the program second. Rust 1.90 or later, Node.js 24.15 or later, Git and the `wasm32-unknown-unknown` target are needed.

## Build

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run build
cargo build --release
./target/release/agmt
```

[Usage](Usage.md) covers what the program does then. [bundle.ts](../bundle.ts) builds `city/` as WebAssembly and puts it into `web/app.js`. It also makes `web/index.html` from [ui/index.html](../ui/index.html). [build.rs](../build.rs) then puts the page in `web/` into the program. Node.js runs the TypeScript of scripts and tests directly by removing its types, so only syntax that can be erased is allowed.

## Develop

With cities written into `web/` and served from there, only the page has to be built again:

```sh
cargo run --release -- <repository> --write --history 1000
cargo run --release -- --serve
npm run build
```

`--name` gives a city another name, so one repository can have several.

## Check

```sh
cargo test
cargo test --manifest-path city/Cargo.toml --target-dir target/city
cargo clippy --all-targets -- -D warnings
cargo clippy --manifest-path city/Cargo.toml --target-dir target/city --all-targets -- -D warnings
cargo fmt --check
cargo fmt --check --manifest-path city/Cargo.toml
npm test
npm run check
npx prettier --check "*.ts" "ui/*.ts" "tests/*.ts" "release/*.ts" "*.md" "docs/*.md"
```

- `npm test` builds the page first and holds it against the program that was built last. Build the program before it: without one, that test is skipped.
- `npm run check` checks the types.
- After changing how dependencies are linked, analyse a real repository with `AGMT_CHECK=1` and `--history`. [Incremental analysis](<Incremental analysis.md>) says what is compared.
- Tests make real Git repositories in a temporary folder. They do not imitate the analyser.
- Parts of a city are compared with [`same()`](../tests/fixtures.ts#same), not with `assert.equal`, which takes all the memory of the computer to write out how two of them differ.
- [Documentation guide](<Documentation guide.md>) has the checks for documents.

GitHub Actions runs the [same checks on macOS, Linux and Windows](../.github/workflows/test.yml).
