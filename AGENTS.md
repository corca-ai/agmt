agmt analyses a Git repository with Rust and Tree-sitter and draws it as a city in the browser. A file is a building, a folder a district, and a dependency a road.

## Essentials

- `cargo build` puts the page in `web/` inside the program, so a change to the page needs `npm run build` before it.
- Give the analyser `--write` or `--json` in scripts and tests. Without either it starts a server and does not return.
- A city holds the source of the repository it was made from. Publishing `web/packs` publishes that source.
- An analysis writes nothing into the repository it reads.
- Every colour on the map has one meaning, listed in [Map legend](<docs/Map legend.md>).
- Code comments are full English sentences without abbreviations, and say above all why. The design of a module is told in the comments of its file, not in the docs.

## Documents

Product:

- [Usage](docs/Usage.md) covers the command, the languages and the search.
- [Map legend](<docs/Map legend.md>) defines what everything on the map says about the code, and what says nothing.
- [Design principles](<docs/Design principles.md>) holds the decisions about looks, motion and controls, with their reasons.
- [Change review](<docs/Change review.md>) describes how the difference between two commits is shown as one city.

Implementation:

- [Architecture](docs/Architecture.md) follows a repository to the screen and names the file responsible for each step.
- [Dependency analysis](<docs/Dependency analysis.md>) defines which dependencies are linked and which are left out on purpose.
- [Incremental analysis](<docs/Incremental analysis.md>) explains how work done once is not done again, and what is kept on disk.
- [City layout](<docs/City layout.md>) holds the rules that place a file, and what keeps it in place between commits.
- [Rendering](docs/Rendering.md) covers how the GPU draws the city and the decisions about the cost of a frame.
- [Commit playback](<docs/Commit playback.md>) covers how the past is made and played without stops.
- [Local server](<docs/Local server.md>) lists the HTTP routes and who may use them.

Work:

- [Build and test](<docs/Build and test.md>) has the commands to build, run and check.
- [Release](docs/Release.md) describes how one tag becomes a release.
- [Documentation guide](<docs/Documentation guide.md>) holds the rules for writing and changing these documents.
