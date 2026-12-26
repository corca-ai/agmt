A file or commit that has been read once is not read again. Everything kept is named by its content or its commits, so an equal name can be reused whichever branch it was made on.

## How work is saved

- Files are known by their Git blob names. Only unknown files are parsed, and the result is stored in [`Kept`](../src/kept.rs#Kept). In a work tree, only files that Git reports as modified, new or unmerged are read from disk.
- `--rev` reads straight from the Git repository without a checkout, so the branch being worked on is left alone.
- The age of lines comes from one pass over the history ([`History`](../src/history.rs#History)). `git blame` would walk the history again for every file.
- The next version of a file is parsed only where its lines changed ([`parse()`](../src/again.rs#parse)). If either version has a syntax error it is parsed from the start, because the tree may then depend on where parsing began.
- For the past, only the links that a commit can move are found again ([`Town::change()`](../src/town.rs#Town::change)). A changed `package.json` counts for this too, though it does not stand in the city.
- Groups of files are cut where a hash of the path says so, not by count ([`groups()`](../src/store.rs#groups)). Adding or removing one file leaves the other groups as they were.

With `AGMT_CHECK=1` every commit is also linked in full and compared with the incremental result. `--times` shows how long each step takes.

## What is kept

| Place                                          | Content                                 |
| ---------------------------------------------- | --------------------------------------- |
| `~/.cache/agmt/<repository>/facts`             | What was read from files                |
| `~/.cache/agmt/<repository>/history`           | Ages of lines and history of changes    |
| `~/.cache/agmt/<repository>/commits`, `played` | Patches and playback records of commits |
| `~/.cache/agmt/cities`                         | Cities opened with `agmt`               |
| `~/.cache/agmt/repositories`                   | Repositories cloned from an address     |
| `web/packs`                                    | Pieces of cities written with `--write` |

All of it may be deleted and is made again by the next analysis. A new build of the analyser reads files anew, since it does not trust what another build has kept, and removes what that build read from the same repository.

The oldest files and commits of a repository are dropped when too much is kept of it. When a repository is read for the first time, all that is kept of others that nobody has used for a month is dropped. When a city is opened for the first time, those that nobody has opened for a month or that another build made are dropped. Cloned repositories stay.
