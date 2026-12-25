---
name: retro
description: Run the fortnightly retrospective on the host -- price the window with the kit, read each earlier ruling against its predicted number, count the owner's turns and the previous filings' landings by script, scan the upstream harness changes, replay every proposal that states a number, then walk the owner through the improvement areas one at a time, filing what he rules.
---

    /retro [notes: the window's end, a scout to add this once]

A retro runs on the Fridays without a review day, on the owner's machine, over both transcript stores, in one sitting; never a cloud or scheduled agent (owner ruling, 2026-10-23).
It reads records and changes rules.
It is not an orchestration session: it has none of the five lifecycle states, no continuation brief, no compact-prep, no wind-down, no shortlist, and no follow-ups pass.
It writes the board and `scratch/`, never the tree: a rule or script it wants is a board item for the container.

## First

1. If `.claude/orchestration/ruleset.md` is not already in your context, read it before proceeding.
   Its Models and spawns and its Decisions, briefs and reporting sections bind every spawn and presentation here.
   Its Session lifecycle does not apply: the docket and follow-ups triggers gate nothing in a retro.
2. The retro's directory `D` is `scratch/retro-review-<date -I>/`, gitignored and host-local.
   `D/STATE.md` is the retro's only running record: the window, each step's result in one line, the owner's words verbatim, and what runs next.
   After a compaction, `/retro` resumes from it.
3. The previous retro's directory is the baseline: its kit outputs under `R1/` (its owner-turn labels in `R1/classed.json`), its `filed.txt`, and its STATE.md, which names the window's end.
   Read its anchor from the retro item on board 10: it names the cut, the baseline, the rulings due a reading, and whether this retro runs the practice comparison.

## Step 1 -- The window

Cut: the previous retro's end. End: now.
PRs: `gh pr list --state all --search "created:>=<cut>"` as `map.mjs`'s header gives.
Before extracting, confirm each store's oldest transcript predates the cut and record any gap.
Exclude this session and the previous retro's from every process measure.

## Step 2 -- The scripted reading

No judgment here; bare scripts, or one Sonnet spawn where a script is not yet a kit step, its scope the one output that step would write.

- The kit's four steps over both stores into `D/R1/`, its follow-up step `followups.mjs` into `D/R1/` and into the baseline's directory if it has no `followups.json`, then the review-day reader `review-day.mjs` over the window's review days into `D/R1/review-day.json`, with `--all-projects D/ALL/ --project <the host store's alcove project directory name> --project -workspace`, then the escaped-defect step below, then its trend step `trend.mjs --baseline <the baseline's R1/> --current D/R1/ --review-day D/R1/review-day.json` (`.claude/scripts/README.md`, `retro/`).
  `D/ALL/` is every project of both stores, for the project share: `aggregate.mjs --root <the store's projects directory>` once per store, then `cost.mjs --out-dir D/ALL/` over the two.
  The trend table is per-day beside per-PR, the fixed size cuts 65 / 451 / 1,203 changed lines, a bootstrap interval over days on every ratio with its half-width as the smallest change one window can detect, and a row called moved only when 1.0 lies outside it.
  Rows: spend per day; merged PRs per day; cost per merged PR, standardized to the baseline's size mix; owner turns per day and per PR; main-session cost and calls per PR; wakes per PR, all and watch-prs; re-orientation dollars per compaction boundary; review apparatus plus fix implementers per PR; majors per lens round and the verifier's refuted share; the instruction files' bytes at each window's start and end; compactions manual and auto, and owner turns on compaction; implementer runs with peak context over 500k; follow-ups per 100 merged PRs, planned and unplanned, leaving out PRs titled Bump and links made only through package manifests or image pins; escaped defects per 100 merged PRs, and the share of them a review round had raised, leaving out the defects whose source PR has no ledger; docket count, owner turns and share; the review day's dollars per unit by lens and its escape count; the audit day's problems found and fixed.
  The step prints a row it cannot measure as not measured with its reason; when the reason is that the baseline's output predates an input, re-run the kit's steps over the baseline window into its directory first.
  The escaped-defect rows are the exception: the baseline is not labelled after the fact, and where its directory has no `escapes.json` they print this window's value and interval as the baseline for the next retro.
- The tool-call index `tool-calls.mjs` over both stores into `D/IDX/`, its `--cut` the baseline window's: one line per tool call and per model request, for the scouts' scripts to count from.
- The escaped-defect step, over `D/R1/` only, needs no owner turn:
  1. `escapes.mjs prepare --dir D/R1/ --prs <the PR file followups.mjs read>` writes `D/R1/escape-input.json`: each unplanned follow-up, its source PRs, and each source's review-ledger clusters and findings, or why it has none.
     The PR file names each PR's head branch when written with `--json number,body,headRefName` (`followups.mjs`'s header).
  2. One Sonnet spawn (`model: "sonnet"`), its scope `D/R1/escape-input.json`, reads each follow-up's diff and its sources' (`git show <sha>`) and writes `D/R1/escape-labels.json` in the shape `.claude/scripts/README.md`, `retro/`, gives.
     Per follow-up: `defect` when it corrects what a source got wrong (a bug, a wrong claim or message, a broken or missing check), `continuation` when it extends, moves or reworks a source's lines as further work; a one-line reason; and for a defect, the name of the one listed cluster that names the same defect, or null.
     Its examples of a defect fix, from the 2026-12-11 window: #2715, #2794, #2833 and #2935.
  3. `escapes.mjs join --dir D/R1/` checks each named cluster against the ledgers and writes `D/R1/escapes.json`, each defect raised, not raised or no ledger.
     A labels file it refuses goes back to the labeler with the problems it lists.
- The owner-turn step `owner-turns.mjs` over both stores into `D/R1/`, with `--baseline <the baseline's R1/>`: every owner turn labelled by script, the tallies (turns per active day and per PR with intervals, the like-for-like class table, merge relays, docket spans and their turn share, rulings that take the recommendation by phrase, the regex clusters), and `owner-judge.txt`, the turns that need judgment.
  Where the baseline's labels are elsewhere (the 2026-12-11 retro's are in its `B/classed.json`), name the file with `--baseline-classed`.
- The landings step `landings.mjs --items <the baseline's filed.txt> --prs <the PR bodies file followups.mjs read as its --prs> --out D/R1/landings.json`: each item the previous retro filed, its status, its delivering PR and its criteria for grading.
  Where the baseline has no `filed.txt`, write it first from its STATE.md's filings, one `<board>/<itemId>` a line.
- `node scripts/check-expiry-dates.mjs --expiring-before <the retro after this one>`: each entry it lists is a renewal or a deletion, per its header, filed below.
- The ledger quartiles against the thresholds `review-round.md` quotes: a re-fit is filed only when a quartile moved more than 20%.
- Parked triggers: the shortlist's listing step re-tests each trigger a command answers.
  Run `node .claude/scripts/parked-triggers.mjs 9 10` once; each trigger it prints as cannot answer is rewritten, and each fired one is unparked, in the filing below.
- Agent-memory notes written or changed since the cut, in the container store and the host folder: each is a repository rule, an owner preference or a host-local fact.
  A rule names the repo file that binds its reader and is moved there, as `CLAUDE.md`, Boards and PM, requires; the store keeps only owner preferences and host-local facts.
- Commands, skills, hooks and scripts added since the cut, and their uses in the transcripts; one with no real use in two retros is proposed for retirement.

File the reading's mechanical corrections now through one `project-manager` spawn, its scope the list this step wrote and one board write each: fired triggers unparked, a verdict an item waits on, a memory rule's move, a retirement, an expiry renewal or deletion, a threshold re-fit.

## Step 3 -- The standing scouts and the triggered ones

One brief, `D/BRIEF.md`, shared ground rules then one section per scout:
read-only outside `D/<id>/`; full coverage where a script can do it and a stated frame where reading is needed; a stated bound is a result; every claim opened at its evidence; impact in dollars per window, owner turns per window, or defect risk on a named surface; no earlier retro report read except the baseline named; a final reply under 600 tokens.
Each section states a scope bound the agent can hold -- what to read and how much -- in place of a dollar cap; Step 6 prices every agent afterwards with the kit.
Spawn them in one message, each with a literal model; hold a spawn as `.claude/orchestration/ruleset.md`, Models and spawns, says.

- A, rulings and the trend table (Opus). Scope: each ruling owed a reading plus each moved row; at most one kit re-run per ruling.
  For each ruling of the previous retro that states a number, met, missed or inconclusive, read by mechanism and within the fixed size cuts, never by the aggregate alone; each moved row of the trend table with its cause named or marked unexplained.
- B, owner turns (Opus). Scope: the turns `D/R1/owner-judge.txt` lists and nothing else, about 370 judgments; open a turn's transcript only where its PREV line cannot decide it.
  Label each cue hit and each sampled turn a correction or not, with a correction's tag, and each listed docket ruling took, took with a rider, took a revised recommendation, differed, no recommendation in view, or not a ruling.
  From those labels and `D/R1/owner-turns.json`: corrections per active day and per PR against the baseline, the sample's miss rate with its interval, each correction cluster counted against the baseline its rule was written for, and the docket rulings that differed from the recommendation.
  A rule whose cluster did not shrink is named for revision or deletion.
- C, landings (Sonnet). Scope: the criteria `D/R1/landings.json` lists, about four tool calls per item, by grep or `git log` against `origin/staging`.
  Grade each criterion met, partly or not, with its evidence; the status and delivering PR are the step's, not re-derived.
- U, upstream changes (Sonnet, every retro, on the host for its web access). Scope: the Claude Code changelog and release notes for the versions published in the window, read for settings keys, hooks, tools, subagents, compaction, sandbox, permissions and the transcript format; Anthropic's model and API release notes and deprecations for the window; at most about ten pages beyond those; one script over both stores.
  Privacy: no search query or fetched URL holds the owner's name, the project's name, its repository, or text from it; search for general topics only.
  List each change with its source and version, the project file and line it touches, and whether it needs action.
  Beside the list, the transcript-measured signals by Claude Code version, main session and agents apart, with the version each first appears in each store: the share of tool-calling messages with two or more parallel tool calls (an assistant message grouped by its message.id, its `tool_use` blocks counted across its entries, read with `aggregate.mjs`'s `fileLineBatches`), and any signal a listed change predicts.
  A signal that moved between two versions with no published change to explain it is reported as such.
- P, practice comparison (Opus, on the host for its web access), run when the anchor says this retro runs it, which is every second retro. Scope: at most about 15 web sources read and at most 10 findings in full, the rest one line each.
  Sources: Anthropic's published guidance on Claude Code and agentic coding, then the documentation of two or three other well-known coding harnesses, each with its URL and date or version.
  Privacy: no search query or fetched URL holds the owner's name, the project's name, its repository, or text from it; search for general topics only.
  What we do: `.claude/settings.json`, the hooks' headers, the agents' frontmatter, the commands' first lines, `CLAUDE.md`, both rulesets, and the kit's numbers in `D/R1/`.
  Each finding: the practice and its source, what we do instead (file and line), whether we are behind, level or ahead, and what adopting it would save or cost per window, with the number's basis.

Then, from the reading and A's report, at most two dimension scouts (Opus), only for a moved row no ruling predicted or a missed number whose cause A could not name; each brief's scope names the stores or files it classifies by script and at most about 30 spans or items read by hand.
Named candidates: compaction losses and the optimum; the main session's triage share.
A harness-behavior question goes to a Sonnet `claude-code-guide` lookup, its scope the one question and the documentation pages that answer it.
A plan critic runs only when the retro's standing shape changes, its scope the plan and the files it changes.

## Step 4 -- The replay

One Opus spawn, `D/REPLAY.md`, its scope every numbered line of the scouts' Proposals sections and one second route each: every proposal that states a number, replayed by a second route (its own scan, git, the kit's outputs as instrument data); HOLDS, REVISED with the replayed number, or REFUTED.
A refuted proposal is dropped.
A revised one uses the replayed number from here on.

## Step 5 -- Walk the improvement areas

The retro's output is what the owner rules on its improvement areas, not a list of filings.

1. Set the areas by their share of the window's spend and owner turns: each component the kit prices with its share (implementers, the main session, review and fixes), owner turns, and the quality signals (corrections, follow-ups, escapes, landings).
   Group every surviving lead under its area.
2. Before an area is put to him, run any measurement or probe it needs inside the retro, as a script or a spawn with its scope stated.
3. Put each area to him one issue per message, in prose: what the mechanism is and why it exists, its data, the options with their cost in his turns and in dollars and what each means for the product, and a recommendation.
   An area holding several issues is several messages.
   An issue revising a ruling he gave in his own words opens with the ruling as he gave it and what its number did, by what mechanism.
   Never open one with AskUserQuestion.
4. Record his words verbatim in `D/STATE.md`.
   File what he rules through one `project-manager` spawn per area, its scope that area's rulings, each item with an order, an epic where one clearly fits, and the number it predicts and the window it is read in; the PM consult writes a ruling on an existing item to that item at once.
   Append each filed item to `D/filed.txt`, one `<board>/<itemId>` a line, which the next retro's landings step reads.

## Step 6 -- Close

- Append the previous rulings' verdicts to their items.
- Rewrite the retro item to the next anchor: the cut (this retro's end), the baseline (`D/R1/`), the rulings due a reading with their numbers, any triggered scout still to run, and whether the next retro runs the practice comparison (yes when this one did not).
  Present it as a record; it is a decision only when a real option exists.
- Price the retro with the kit (`aggregate.mjs --only <this session>`, then `cost.mjs`) and append the line to the item: each agent by scout and step, the main session, owner turns.
  The line states the retro's dollars and, beside them, its share of the weekly allowance, from `review-day.mjs --retro-start <this session's start> --retro-end <now> --retro-usd <its dollars>`; when the reader has no reading for the window it states the dollars alone and says so.
- Delete the retro's temporary directories by literal path.
  Leave `D` in place: the next retro's baseline and the items cite it.
