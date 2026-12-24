# Routine events

For the planner of an audit day (`.claude/review-day/audit.md`, The planning step).
Never give this file to a tester.

Each is something that ordinarily happens at an agency and brings a person back to Alcove.
"Before" is the prior state the session sets up (`audit.md`, Step 2): `none`, `saved` (both partners ran the exchange and saved it), or `one behind` (saved, and the acceptor's browser holds the copy from before the latest run).

| Event | What happened at the agency | Before | What the files and cards need |
| --- | --- | --- | --- |
| `first-exchange` | An agreement was signed, and the first match is due. | `none` | One file each, and the same agreement on both cards. |
| `terms-differ` | The two agencies recorded the agreement differently. | `none` | One term differs between the cards, and one card holds the copy that governs. `paired-web-exchange/` is this event. |
| `reuse` | The next period's match is due with the same partner. | `saved` | An earlier and a current file each, with different people shared, so a result shows which file was used. |
| `schedule` | The agencies want the match to recur without arranging it each time. | `saved` | The cadence and first date on one card, or a limit on each that leaves the two to settle them. The trial browsers run nothing with nobody present (`audit.md`, Step 1, Browser settings), so the goal includes who does what when the date comes. |
| `column-change` | A column was added to one agency's extract or dropped from it, and the agreement was amended to match. | `saved` | Earlier files with the old columns and current ones with the new. Both cards hold the amendment. |
| `secret-resync` | The acceptor's computer was restored from an older copy, so the two no longer hold the same secret. | `one behind` | The card says only what that person would know, such as that IT restored the computer. |
| `late-file` | One agency's extract is not ready at the time the two agreed. | `saved` | The late file goes in the role directory as `later/<name>.csv`. The card says how many minutes after the start it is delivered, and not to open it sooner. The earlier period's file is there from the start. |
| `run-fails-partway` | A computer restarts or a connection drops during a run. | `none` or `saved` | Files of 20,000 rows each: a run of that size was still going after 100 seconds, and one of 40 rows ends in under 20 (dev container, measured 2026-12-24). One card says the page reloads, once, about a minute after the run starts; reloading then ended the run on both sides. |
