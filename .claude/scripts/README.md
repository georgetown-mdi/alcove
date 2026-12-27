# .claude/scripts/

Executables an agent session or the harness runs, on request rather than on a
push:

- the project-board tooling every board read and write goes through
  (`fetch-issues.mjs`, `edit-issue.mjs`, `list-issues.mjs`, `list-epic.mjs`),
  and `lib/projectItems.mjs` under them.
  `lib/stubbedBoardRun.mjs` runs one of them as a child process against the
  GraphQL stand-in in `lib/graphqlFetchStub.mjs`, so a suite asserts its exit
  code and output offline
- `parked-triggers.mjs`, run by the shortlist's listing step: it re-tests
  each parked item's trigger a board read or command answers
- `find-rulings.mjs`, run before a Decision item is filed or docketed: it
  searches both boards in every status, the docs and rules at
  `origin/staging`, the staging log, and `scratch/` for a standing owner
  ruling on the question's subject words. Its output stays under 29,000
  characters, so it needs no `| head`: a first line gives each section's
  matches and the number cut, then the owner-quoted lines, then the rest, and
  the first line says when owner-quoted lines alone passed the limit.
  `--section <name>` (`board`, `cited`, `docs`, `records`, `commits`,
  `scratch`) prints one section in full. It reuses a board listing for 10
  minutes, kept in the primary checkout's `scratch/`, and then prints when the
  listing was read; `--fresh` lists both boards again and replaces the kept
  listings
- `close-session.mjs`, run at the end of `/follow-ups`: it marks the session's
  continuation brief closed, and refuses while an open item the session log or
  the pending file names has a "Brief owed since" line
- `list-scratch-leftovers.mjs`, run in the `/follow-ups` housekeeping: it lists
  each entry of `scratch/` that no keep rule covers, with its literal path and
  size, then what it keeps and why. It deletes nothing
- `context-size.mjs`, which prints the session's context size in tokens, read
  from the usage of the last model call in the session's transcript, against
  the compaction window `.claude/settings.json` sets
- `assessment-signals.mjs`, run at the start of an orchestration session: it
  prints the scheduled workflows whose latest runs on the default branch end
  in consecutive failures, the open Dependabot and code-scanning alerts, and
  which of the two alternating Friday runs is due, the retro or the review
  day. It reads through `gh` and `git` only, and exits 1 when `gh` fails
- `worktree-init.sh`, which places a fresh worktree on its branching base and
  provisions its `node_modules`
- `host-build.sh`, which a host session runs from a hand-off brief to build a
  commit in a fresh clone -- the workspaces the CLI needs and, on request,
  Docker images -- without touching the checkout it shares with the dev
  container
- `host-commit-check.sh`, which a host session runs in a hand-off brief's
  Step 0 to check that the branch the brief names still carries the briefed
  commit -- as a descendant or a rebase with the same patch id -- or, once the
  branch has merged and is gone, that `main` holds it
- the hand-off commands around a brief: `host-handoff.sh`, the owner's one
  command on the host, which starts a Claude Code session on the brief's model
  (Sonnet by default) at the brief's effort (high by default) pointed at the
  brief and ends saying whether the result file exists, its
  `--check` reading a brief in the dev container before it is handed out,
  and both refusing one that lists more owner actions than its bound;
  `wait-handoff-result.mjs`, which the dev container session runs in the
  background under `timeout` until the result file is written; and
  `webrtc-capture.mjs`, which a host session runs for a browser step: it
  prints the capture code the owner pastes into a page's console and
  summarizes the file the page downloads, or a saved Firefox about:webrtc page
- `watch-prs.mjs`, which the session runs in the background under `timeout`
  over the pull requests marked ready or about to be: it exits at the
  first poll finding an event not already reported -- CI green or red on
  the head, a job waiting on a deployment approval, a conflict, a merge, a
  close -- and prints one line per event, recording each in a state file under
  the primary checkout's `scratch/` so a re-armed watch does not report it
  again. A session runs one over all its pull requests, named in a `--list`
  file it reads at every poll, so `--add` puts one under a watch already
  running. The merge or close of a pull request no `--parent` names ends no
  watch
- `wait-run.mjs`, which a session runs under `timeout` to wait for one GitHub
  Actions run, in place of `gh run watch`: it reads the run with one request per
  poll, prints the run's id, attempt and conclusion, and exits 0 on success
  alone. `--attempt` waits for a re-run's attempt. A run that does not exist,
  HTTP 401, a `gh` not installed, or a first read that fails with no HTTP status
  (`gh` not signed in, or a dropped connection) ends it with exit 2
- `format-squash-message.mjs`, which rewraps the draft body of the squash
  message a pull request lands as, drops the markdown and list markers a
  commit message does not take, reports what it cannot fix without rewriting
  the body, and with `--fenced` prints the body as the code-fenced
  pull-request comment it is posted as. It holds the wrap column, which the
  reminder hook takes from here rather than restate it. The subject is the PR
  title, whose budget
  [`squashSubjectBudget.mjs`](../../scripts/lib/squashSubjectBudget.mjs) holds
  for the PR checklist check and the PR-title hook
- `prepare-dependabot-pr.mjs`, which gives a Dependabot pull request a title
  that fits the budget and a body whose checklist passes
  `scripts/check-pr-checklist.mjs`, with Dependabot's text below it. The
  Security review resolution is a required argument. It prints the result, and
  sets it with `--apply`
- `verify-nonexecutable-delta.mjs`, which decides whether a review attestation
  survives a moved head; `verify-rebase-invariance.mjs`, which decides the same
  question for a head moved by a rebase; and `verify-additive-test-delta.mjs`,
  which decides it for a head that only added lines to test files.
  `verify-fix-shape.mjs` checks, as `/review-round` books a lens round, that each
  edit the round proposes as mechanical finds its old text exactly once at the
  reviewed ref.
  `check-review-ledger-dispositions.mjs` checks, at merge-ready, that a
  branch's review ledger names a fix commit the PR head contains for every
  `fixed` finding, a home for every `deferred` one, a spec limits line for
  every `limit` on a reachable surface, a step-back record on a second cap
  raise, and a fix review or "not re-reviewed" declaration for product commits
  after the last review. It and `verify-rebase-invariance.mjs` read a ledger through
  `lib/reviewLedger.mjs`.
  `lib/gitFixture.mjs` holds the throwaway repositories the suites drive real git
  through
- `measure-pr-checks.mjs`, which measures the wall clock a pull request pays for
  its checks and names the critical path that gates the merge. It makes several
  hundred GitHub API calls, so it is asked for explicitly:
  `npm run measure:pr-checks -- [runs]`. With no arguments it prints its usage
  rather than starting a run
- `*-workflow.mjs`, the Workflow script bodies `/review-round`, `/panel`,
  `/docket`, and the review day invoke by absolute path. Each is a script
  BODY, not a module: the harness injects `args`, `agent`, `parallel`, and
  `pipeline`, and takes the top-level `return` as the run's result. No ES module
  parser accepts that, so eslint ignores them and the test beside each one
  compiles it into a function to drive it. The workflow scripts import and
  require nothing (asserted by their tests), because the harness refuses a
  script that does; work that needs a file or a command runs in a script beside
  it (`verify-fix-shape.mjs` states why). `lib/workflowScriptHarness.mjs` holds
  the compiling and the argument shapes their tests share.
- `review-day-workflow.mjs`, one workflow of review-day slices: per slice an
  Opus reviewer, then a verifier (Opus for lens 2, Sonnet otherwise) unless
  the reviewer found nothing, then one Opus triage over the workflow. Its
  arguments are `{day, wf, jobs: [{id, lens}]}`, `day` the absolute path of
  the day's directory; its prompts point each agent at its brief under
  `.claude/review-day/`.
- `judgment-call-controversy-workflow.mjs`, the controversy scoring `/docket`
  runs while building its list: one Sonnet gatherer per session lists the judgment
  calls taken since the last docket (and reports any it found but did not list),
  two independent Opus lenses judge each one and each line of the session's own closing list, and the result splits every
  session's lines and the closing list into those either lens flags and
  those both score uncontroversial, which are not presented. Its arguments
  and result are in `.claude/commands/docket.md`, Build the list.
- the deliberating panel's scripts (`/panel --deliberate`), run by the
  `panel-chair` agent and its panelists in an answer directory whose layout
  `lib/panelAnswers.mjs` states: `panel-answer-check.mjs`, the check every
  answer file passes; `panel-relay.mjs`, which prints every message the chair
  sends a panelist and the round to run next; and `panel-record.mjs`, which
  writes the panel's record and checks the answers are the panelists' own.
  `lib/panelFixture.mjs` builds the answer directories their suites drive
- `retro/`, the spend kit a retro runs over the Claude Code transcript stores.
  `aggregate.mjs` reads one store into per-session usage, owner turns,
  denials and PR mentions over a window; `cost.mjs` prices the aggregates
  with `pricing.json` (list rates, whose source and date its `_source`
  states) into spend by model, store, component and day; `map.mjs` attributes
  that spend to the window's pull requests; `analyze.mjs` measures the review
  apparatus, implementers and session length over it; `followups.mjs` finds
  the window's follow-up PRs from git blame; `escapes.mjs` prepares each
  unplanned follow-up for a Sonnet labeler and joins its labels to the
  source PRs' review ledgers; `review-day.mjs` joins the
  review days' records to the PRs that delivered each item (its board
  `Delivered by:` line, else a merged PR's Implements line) and those PR
  costs, with each day's share of the weekly allowance by account and, given
  a cost run over every project, the window's share of all projects' spend;
  `trend.mjs` compares the window with a baseline window's output, row by
  row, each ratio with the smallest change one window can detect, and adds
  rows from the review-round ledgers and the instruction files' sizes in
  git. Every input -- store
  paths, window bounds, PR range, output directory -- is an argument, and
  each script states its own in its header. `--exclude` and `--only` take a
  session id or the start of one. The transcript parsing rules are
  in `aggregate.mjs`'s header, each with a synthetic fixture in
  `aggregate.test.mjs` built by `transcriptFixtures.mjs`. One window, two
  stores, compared with a baseline directory the same steps wrote:

  ```sh
  node .claude/scripts/retro/aggregate.mjs --store <a> --cut <iso> --end <iso> \
    --pr-range <lo-hi> --out <dir>/<a>.json --root <a's projects dir>
  node .claude/scripts/retro/aggregate.mjs --store <b> ... --out <dir>/<b>.json ...
  node .claude/scripts/retro/cost.mjs --out-dir <dir> <dir>/<a>.json <dir>/<b>.json
  node .claude/scripts/retro/map.mjs --dir <dir> --prs <prs.json> --pr-range <lo-hi>
  node .claude/scripts/retro/analyze.mjs --dir <dir>
  node .claude/scripts/retro/followups.mjs --repo . --ref origin/staging \
    --pr-range <lo-hi> --prs <bodies.json> --dir <dir>
  node .claude/scripts/retro/review-day.mjs --days <review days dir> \
    --cut <date> --end <date> --pr-cost <dir>/pr-cost.json \
    --followups <dir>/followups.json --prs <bodies.json> \
    --out <dir>/review-day.json
  node .claude/scripts/retro/escapes.mjs prepare --dir <dir> --prs <bodies.json> \
    [--ledgers <review-rounds dir>]
  # the Sonnet labeler: <dir>/escape-input.json -> <dir>/escape-labels.json
  node .claude/scripts/retro/escapes.mjs join --dir <dir> \
    [--ledgers <review-rounds dir>]
  node .claude/scripts/retro/trend.mjs --baseline <baseline dir> --current <dir> \
    --review-day <dir>/review-day.json [--ledgers <review-rounds dir>]
  ```

  The escaped-defect step labels each unplanned follow-up a defect fix or a
  continuation. `escapes.mjs prepare` writes `escape-input.json`: each
  follow-up's sha, day and changed files, and each source PR's sha, head
  branch (from `<bodies.json>`, written with `headRefName`) and the clusters
  and findings its review ledgers list, `{ name, file, severity }`, or a note
  that it has none. The labeler, whose brief is `.claude/commands/retro.md`,
  Step 2, reads both diffs and writes `escape-labels.json`, a JSON array with
  one entry per follow-up:

  ```json
  [
    {
      "pr": 1234,
      "label": "defect",
      "reason": "one line",
      "raisedBy": "the listed cluster name, or null"
    }
  ]
  ```

  `label` is `defect` or `continuation`; `raisedBy` is read only for a
  defect. `escapes.mjs join` refuses a labels file that misses a follow-up,
  labels one twice or names one the input does not list, and writes
  `escapes.json`: each follow-up with its label, reason and `raised`, which
  for a defect is `raised` when `raisedBy` names a cluster in a source
  branch's ledger on a file the follow-up changed, `no ledger` when no source
  has a ledger, and `not raised` otherwise, with a `check` saying why a named
  cluster did not count. `trend.mjs` reads `escapes.json` for its two
  escaped-defect rows.

  `tool-calls.mjs` writes a compact index of both stores, one line per tool
  call (its input, wait, error and output size) and one per model request, for
  a scout's own counts:

  ```sh
  node .claude/scripts/retro/tool-calls.mjs --cut <iso> --end <iso> \
    --out-dir <index dir> --project host=<a's project dir> \
    --root container=<b's projects dir> --exclude <session>
  ```

  For the project share, aggregate every project of a store
  (`aggregate.mjs --root <projects dir>`) into a second directory, price it
  with `cost.mjs`, and pass it to `review-day.mjs` as
  `--all-projects <dir> --project <the alcove project dir>`.

  `analyze.mjs --call-index` reads a per-store table whose shape its header
  gives; `tool-calls.mjs` does not write it.

  Two steps leave a scout only what a script cannot judge. `owner-turns.mjs`
  extracts every owner turn from both stores with `aggregate.mjs`'s
  owner-turn rules, labels each by script (`ownerClasses.mjs`), and writes
  the tallies: turns per active day and per PR with intervals, the class
  table like for like with the baseline's `classed.json`, merge relays,
  docket spans and their turn share, rulings that take the recommendation
  by phrase, and the regex clusters. Its
  `owner-judge.txt` lists the turns for judgment: correction cue hits, a
  seeded 150-turn sample of the rest, and the docket rulings the script
  could not sort. `landings.mjs` lists each item a retro filed with its board
  status, its delivering PR (its `Delivered by:` line, else a merged PR's
  Implements or Part of line, through `lib/implementsLine.mjs`, each PR
  marked `pr-body` or `part-of` by its line's verb) and its
  acceptance criteria for grading:

  ```sh
  node .claude/scripts/retro/owner-turns.mjs --cut <iso> --end <iso> \
    --kit <dir> --out-dir <dir> --project host=<a's project dir> \
    --root container=<b's projects dir> --exclude <session> \
    --baseline <baseline dir>
  node .claude/scripts/retro/landings.mjs --items <previous retro's filed.txt> \
    --prs <bodies.json> --out <dir>/landings.json
  ```

  Every retro figure follows the same accounting rules. Equivalent tokens
  are a call's cost in its model's input tokens: its cost at the rates in
  `pricing.json` over the model's input rate. `cost.mjs` reports them per
  model as `eqTok`. Reviewers are ranked by cost per behaviour-changing
  finding or not at all, never by cost per finding, which ranks first the
  reviewer raising the most cheap findings. Counting a streamed message once
  by its message.id and requestId, and reading the workflow agents'
  transcripts beside the subagents', are in `aggregate.mjs`'s header.
  `/retro` (`.claude/commands/retro.md`) runs the kit.

Tests sit beside their subject, in the vitest project named `claude-scripts`:

```sh
npx vitest run --project claude-scripts
```

## What belongs here, and what belongs next door

The directory is decided by who RUNS the file, not by what the file reads.

- A session or the harness runs it: here.
- CI or a contributor runs it against the repository, including a check whose
  whole subject is `.claude/` or `CLAUDE.md`: [`scripts/`](../../scripts/README.md).
- Claude Code runs it on a tool event, deciding whether the call proceeds:
  [`.claude/hooks/`](../hooks).
