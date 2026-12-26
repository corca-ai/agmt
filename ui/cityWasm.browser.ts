// The Rust of `city/` as it was built, for the page: the build puts it inside.
// `#city-wasm` in package.json chooses between this file and cityWasm.node.ts.
import bytes from "../target/city/wasm32-unknown-unknown/release/city.wasm";
export default bytes;
