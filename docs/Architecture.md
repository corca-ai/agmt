The analyser reads a repository and writes a city as pieces; the page fetches the pieces, lays the city out and draws it. The browser, not the analyser, decides where things stand and where roads run.

## From a repository to the screen

1. [`run()`](../src/open.rs#run) finds the repository and starts the program a second time to analyse it. The memory a large repository takes is returned when that process ends.
2. [`work_tree()`](../src/source.rs#work_tree) or [`commit()`](../src/source.rs#commit) chooses the files, and [`parse_after()`](../src/parse.rs#parse_after) reads declarations and calls with the grammar of each [`Tongue`](../src/languages.rs#Tongue). [parse.rs](../src/parse.rs) itself reads Rust, TypeScript and JavaScript, and [walk.rs](../src/walk.rs) leads to the readers of the others.
3. [`analyse()`](../src/analyse.rs#analyse) links the files by the rules in [Dependency analysis](<Dependency analysis.md>). For the past, [`Town`](../src/town.rs#Town) keeps the links up to date from commit to commit.
4. [`write()`](../src/store.rs#write) stores the result as pieces named by their content. [Incremental analysis](<Incremental analysis.md>) gives the reason for the names.
5. [`openCity()`](../ui/load.ts#openCity) fetches the pieces and [`projectGraph()`](../ui/projectGraph.ts#projectGraph) makes places and links of them.
6. [`layoutSteps()`](../ui/mapLayout.ts#layoutSteps) divides the land and [`streetSteps()`](../ui/streets.ts#streetSteps) finds the roads, following [City layout](<City layout.md>).
7. [`projectRenderer()`](../ui/projectRender.ts#projectRenderer) and [`cityGpu()`](../ui/cityGpu.ts#cityGpu) draw the city as described in [Rendering](Rendering.md).

[ProjectGraph.svelte](../ui/ProjectGraph.svelte) holds the camera, the selection and the drawing of frames. [`playback()`](../ui/playback.svelte.ts#playback) makes the cities of other commits and plays them. The bar, the legend, the search and the panels are components of their own that are given what they show.

## Three parts

- `src/` is the analyser and the server, in Rust.
- `ui/` is the page, in TypeScript and Svelte. Its only libraries are Svelte and Prism. [types.ts](../ui/types.ts) describes the objects its files share.
- `city/` is the Rust that the page runs as WebAssembly. It does work that takes numbers and gives numbers: finding roads ([`Roads`](../city/src/streets.rs#Roads)) and building meshes ([`build()`](../city/src/buildings.rs#build)). There is no wasm-bindgen, since only arrays of numbers cross the border.

## Workers

- A worker finds the roads and makes the meshes ([`beside()`](../ui/cityEngine.ts#beside)). Tests, and pages that cannot start a worker, call the same module directly ([`here`](../ui/cityEngine.ts#here)), with the same result.
- Helper workers share the search for roads in a large city ([`sharer()`](../ui/cityFarm.ts#sharer)). The worker has to wait for them in the middle of its work, so answers come through shared memory rather than messages. Shared memory needs the headers for cross-origin isolation; without them the worker searches alone.
- Long work on the page's own thread is cut into pieces that run between frames ([`sliced()`](../ui/pause.ts#sliced)).
