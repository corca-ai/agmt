Playback shows the city commit by commit. The past is made only when the user asks for it; playing draws from numbers alone, and a commit where it stops is filled in with code.

## Making the past

Load history on the page, or `--history <count>`, makes the past. It is never started without having been asked for, since it takes long and much memory in a large repository. A repository whose past was asked for once gets it again, to the same count, when it is next opened; only new commits cost time then.

Only first parents are followed. A merged branch is one merge, not each of its commits.

The analyser writes only the last commit in full. Of the earlier ones it writes just the numbers needed to draw the city, in the format described at the top of [timeline.ts](../ui/timeline.ts). Dates are written as moments rather than as days ago, so files that were not touched are not written again.

## One motion

- Each commit is built from the files of that commit. No land is kept free for files that do not exist yet.
- A change lasts until the next commit arrives, and the next change takes over its motion. With a visible beat of change and rest, the city would read as slides rather than as growth.
- Following the hand comes first. Heights and marks change at once, while land and roads are built behind and catch up. In a large city played fast, the land changes once every few commits.
- Only the land cross-fades. Buildings travel to their place without turning transparent, and names follow what they name.
- If the whole island was in view, it stays in view as it grows. If the user had zoomed in, the camera is left alone, except that a file being read stays in the window when it moves elsewhere.

Cities are built two at a time, overlapping between the page's thread and the worker. When building falls behind, commits that do not touch the land are skipped. The city where playback stops is always built. [City layout](<City layout.md>) explains why it equals the city opened directly.

## A commit at rest

When playback rests on a commit, the page asks the [Local server](<Local server.md>) for the city of that commit and fills in declarations and code without moving anything. Where only the files are hosted, without the server, code opens for the last commit alone.

The last commit of a repository as large as the Linux kernel does not fit into a browser with all its declarations. Such a city is always drawn from numbers and opens only with a past, but the code of its files can still be read ([`openCity()`](../ui/load.ts#openCity)).
