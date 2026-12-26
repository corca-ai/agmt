A review shows what a branch or a commit changed as one city. It compares with the commit where the two parted, and stands added and deleted files together in one layout.

## What it is compared with

A branch picked under `Compare…` is compared with the commit where it left the main branch, not with the tip of that branch. Only the work of the branch shows, without what happened on the main branch meanwhile. Clicking the name of a commit compares it with the commit before. Uncommitted work cannot be reviewed. The address is `?city=<name>&to=<end>&from=<end>`, where an end is a branch or the full name of a commit; without `from` it is the main branch.

The [Local server](<Local server.md>) reads the branches and the difference from the repository. It neither fetches nor checks out.

## One city

[`together()`](../ui/review.ts#together) joins the files of both sides, and they are laid out once. Added files stand where they belong and deleted files keep a lot of their own. `Before`, `Changes` and `After` move the buildings the way [Commit playback](<Commit playback.md>) does.

| Colour | Meaning                                                       |
| ------ | ------------------------------------------------------------- |
| Green  | Added                                                         |
| Yellow | Changed. The larger the share of changed lines, the stronger. |
| Purple | Moved or renamed                                              |
| Red    | Removed. It stands as a trace that can be seen through.       |

These are colours of the buildings themselves, not of light, so that changes stay visible while a selection lights up its dependencies. Unchanged buildings are dimmed, and those that depend on a changed file less so: that is where the change may have broken something. No cranes are shown.

A deleted file can still be opened, with its code from before the deletion and the dependencies that led to it.
