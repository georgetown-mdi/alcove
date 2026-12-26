# Audit charters and what ran

For the session running an audit day and its planner (`.claude/review-day/audit.md`).
Never give this file to a tester.

A charter's combination is its event (`events.md`), the app each partner uses with the inviter's first, and the channel.
The planner writes the cards, files and answer for it fresh each day.

## First charters

The planner takes these in order before any combination of its own.

| Charter | Event | Apps | Channel |
| --- | --- | --- | --- |
| `cli-invites-web` | `first-exchange` | CLI, web | WebRTC |
| `console-runs-once` | `first-exchange` | console, CLI | SFTP |
| `web-schedule` | `schedule` | web, web | WebRTC |
| `web-failed-run` | `run-fails-partway` | web, web | WebRTC |
| `paired-web-exchange` | `terms-differ` | web, web | WebRTC |

`paired-web-exchange` keeps its files in the directory of that name, which are the model for every other charter's.

## Unavailable

The planner skips a combination or journey with any of these:

- A command line or console party with a prior state other than `none`: `.claude/review-day/audit.md`, Step 2, makes saved exchanges in browser profiles only.
- A person who stops or restarts the console or a command: no agent stops a process (`CLAUDE.md`, Spawns and reports).
- The SFTP channel, until `.claude/review-day/audit.md`, Step 1, names a test SFTP server and the relay in front of it.

## Record

One line for each charter run, oldest first, written by the day into its summary (`audit.md`, Step 7).
A pull request that works one of a day's items adds the lines that item's body holds.
A run started with `--reproduce` writes no line and is not counted.
New findings are the trial problems (`audit.md`, Step 4) the day filed as new board items; the journey check's items are not counted, and evidence added to an existing item is not one.

| Date | Charter | Event; apps; channel | Personas | Tested commit | Trials | New findings | Trigger paths |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-11-02 | `paired-web-exchange` | `terms-differ`; web, web; WebRTC | its own cards | `89b788d` | 9 | 17 | `apps/web/src` |
| 2026-12-18 | `paired-web-exchange` | `terms-differ`; web, web; WebRTC | its own cards | `13904da` | 6 | 0 | `apps/web/src` |
