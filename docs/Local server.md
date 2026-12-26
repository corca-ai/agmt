The server that `agmt` starts hands out the page and its cities, and answers a few read-only questions about the repository. Source code leaves through it, so who may ask is kept narrow.

## Two uses

- `agmt` keeps the city of one repository in `~/.cache/agmt/cities` and opens it, on the first free port from 4790. `agmt --help` lists its options.
- `agmt --serve [--bind <address>] [--port <port>]` serves the cities collected in `web/`. It is meant for working on this project. `?city=<name>` chooses the city.

Page files in the folder are preferred to those inside the program. With `--serve`, `npm run build` is therefore enough to see a new page.

## Routes

| Route                   | Answer                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `/at?city&rev`          | Makes the city of that commit and says where it is. It is not listed, and is removed after a while.                 |
| `/refs?city`            | The local branches and the main branch of each remote                                                               |
| `/between?city&from&to` | The commit where the two parted, and the files changed since                                                        |
| `/past?city`            | How far the past has come. `POST` starts making it. Only for a city opened with `agmt` whose past is not there yet. |

[`answer_to()`](../src/serve.rs#answer_to) checks each request and chooses its route. [compare.rs](../src/compare.rs) answers `/refs` and `/between`.

## Restrictions

- `agmt` answers only requests addressed to this computer by name, unless `--bind` opens it to others. Otherwise another site could point its own domain here and read the source.
- `POST /past` from the page of another origin is refused.
- Commits are accepted only as names of 40 digits, so that none can be read as an option of Git.
- Files that begin with a dot are not served. `web/.places.json` holds the locations of the repositories.
- How long a request may take ([`PATIENCE`](../src/serve.rs#PATIENCE)), how long it may be ([`LONGEST`](../src/serve.rs#LONGEST)) and how many connections are open at a time ([`CONNECTIONS`](../src/serve.rs#CONNECTIONS)) are limited. A program that misbehaves could otherwise use up the memory of the computer.
- `--serve` does not check the name, and with `--bind` everyone who can reach the given address can read the source. To see the city from another computer takes `https` as well, by way of a proxy for example: browsers offer WebGPU only there and at `localhost`.
