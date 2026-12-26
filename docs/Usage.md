agmt shows a Git repository as a city in your browser; this page covers the command, the languages it reads and what it keeps on your computer.

## Start

Run it in any Git repository:

```sh
agmt
```

It reads the repository and opens the city. Everything happens on your computer:
nothing is uploaded, and nothing is written into the repository.

So what a partial clone lacks is not fetched either. Files that Git does not
have are shown as unavailable, ages may be wrong, and there is no past to play.
Comparing needs the files of both commits.

```sh
agmt ~/code/project                  # a repository in another folder
agmt sveltejs/kit                    # a public one on GitHub, cloned first
agmt https://gitlab.com/owner/name   # one on another host
agmt --rev v1.0                      # as it was at a tag, branch or commit
agmt --history 500                   # with its last 500 commits to play
agmt --no-open                       # print the address, open no browser
agmt --help                          # all options
```

To play the past, press **Load history** on the page. Past cities
are made only when you ask for them, and the page shows the progress.

## What you need

- Git
- macOS, Linux or Windows
- A browser with WebGPU, such as a current Chrome, Edge or Safari

## Find your way

Rest the pointer on anything to see what it is and what a click does. **Legend**
explains the map and **?** lists the main gestures and keys.

The search box takes parts of names and paths; all words have to match.
`calls:foo` finds what calls `foo`, and `called-by:foo` finds what `foo` calls.

Pick a branch under **Compare…**, or click the name of a commit, to see what it
changed.

## Languages

TypeScript, JavaScript, Svelte, Vue, Astro, Rust, Python, Go, C, C++, Zig,
Java, Kotlin, Scala, C#, PHP, Ruby and Swift.

The city leaves out files that Git ignores and folders that a tool fills, such
as `node_modules`.

Calls, uses of types and inheritance are found by reading the source. No
compiler runs, so a call whose target the source does not settle is left out,
and sometimes a call is drawn to the wrong function. Languages that say less
about types, such as Ruby, show fewer.

## What it keeps

Cities and clones are kept in `~/.cache/agmt` (or `$XDG_CACHE_HOME/agmt`), so
the next start is quick. The folder is safe to delete.
