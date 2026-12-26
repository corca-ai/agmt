How the documents of this project are written and kept. ALWAYS CONSULT A HUMAN COLLEAGUE BEFORE YOU MODIFY THIS DOCUMENT.

## Purpose

People and agents should be able to skim the same documents quickly and trust them.

## Rules

- Treat documents like code: remove duplication, and state the intent briefly and clearly.
- Prefer a small document about one thing to a long one about several.
- Write what the code cannot tell: decisions, reasons, and what was tried and given up. Leave out the obvious.
- Link to the code for formulas, constants and procedures instead of copying them. If the code does not explain itself, improve its comments.
- Describe the present only. Git keeps the history.
- Give a measurement only where a decision rests on it.
- Say what a document contains, not that it must be read. The reader decides.
- Do not commit documents that can be generated.
- Do not cover up a problem of the system with a document. Fix it if it can be fixed.
- Keep `README.md` and `AGENTS.md` minimal and put details in `docs/`. Every document is one step from `AGENTS.md`.
- Write documents in English.
- Do not mention the names or contents of other private repositories.

## Structure

- Documents lie flat in `docs/`. A file name is written like a Wikipedia title, with spaces and only the first letter in upper case: `Map legend.md`.
- The file name is the title, so there is no `# Title`.
- The first paragraph summarises the document. `## Section` headings follow.
- Put a link inside a sentence that gives its context.

## Links to code

Link to a declaration by its name, so that the check fails when the code moves on:

```md
[`Tongue`](../src/languages.rs#Tongue)
[`Town::change()`](../src/town.rs#Town::change)
[`fanIn()`](../ui/mapRender.ts#fanIn)
```

## Checks

Run both after changing a document, and fix everything they report:

```sh
awiki lint docs/
node --test tests/docs.test.ts
```

[awiki.toml](awiki.toml) sets the rules of awiki. The [test](../tests/docs.test.ts) covers what awiki does not: that linked files exist and that every document is reached from the entry.
