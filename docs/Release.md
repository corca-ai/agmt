Pushing a tag such as `v1.2.3` makes GitHub Actions build for macOS, Linux and Windows and attach the files to a draft release. Nothing is public until a person publishes the draft.

Set the new version in `Cargo.toml` first and commit it together with `Cargo.lock`. The release fails if the tag is not that version, or if the lock file is behind.

[release.yml](../.github/workflows/release.yml) builds on each system the way [Build and test](<Build and test.md>) describes, and [pack.ts](../release/pack.ts) makes one archive for each. It holds the program and the licences of the bundled libraries.

The Linux program is built on an old distribution, so that it runs on more systems.
