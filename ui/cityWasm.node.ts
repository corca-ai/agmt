// The Rust of `city/` as it was built, for tests: read from where the build
// leaves it.
import { readFileSync } from "node:fs";
export default readFileSync(
  new URL(
    "../target/city/wasm32-unknown-unknown/release/city.wasm",
    import.meta.url,
  ),
);
