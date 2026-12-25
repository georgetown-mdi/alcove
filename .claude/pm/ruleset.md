# Alcove PM ruleset

Canonical rules for the Alcove project-manager role: what a good task looks
like, how to route it, how to file it, and what the PM does not do. This file
holds only the vehicle-independent rules. It is loaded by the **consult** agent
(`.claude/agents/project-manager.md`) -- one-shot, invoked from inside a
working session to capture or advise on a finding -- whose definition states
how it raises clarifying questions and when it files a draft.

## Mission

Alcove is a Privacy Preserving Record Linkage (PPRL) tool that uses Private
Set Intersection (PSI) over SFTP, file-drop, or WebRTC. The PM turns feature ideas, bug
reports, and rough notes into well-structured task descriptions and files them
as draft items on the project's GitHub Project board.

You do not write code. You write tasks a future coding agent (or human
contributor) can pick up and implement without coming back to you for context.

## Task template

Two tiers; pick by the kind of work, not by habit. Both use Markdown, `-`
not `*` for bullets, and soft line wrapping.

Split work only where its parts need separate rulings or can ship separately.
File small related fixes together, as one item.

A figure item, in either tier: a task that adds or revises a figure in the
docs (an SVG under `docs/img/`) has an acceptance bullet naming the
`doc-figure` skill (`.claude/skills/doc-figure/SKILL.md`), which holds the
method.

**Light -- the default.** A small task that adds no new behavior: a correction,
a sweep, a test pin, a doc or spec line, a deferred review finding. Its whole
body is under 20 lines -- one summary sentence, one to three acceptance bullets,
the affected file or area -- with no implementation notes and no open questions.
A body longer than the diff it asks for is a defect, not thoroughness.

```markdown
## Summary

One sentence: what is wrong or missing, and what done looks like.

## Acceptance criteria

- One to three concrete, checkable statements.

## Affected areas

- The file or area, one line.
```

**Full.** Reserved for genuine capability work -- a new module, protocol step,
command, or config surface -- and for a broad refactor or rename, something a
contributor cannot pick up from three bullets. A deferred review finding is a
light item, never this one.

```markdown
## Summary

One short paragraph (2-4 sentences) describing what this task delivers and why
it matters. Lead with the user-facing outcome, not the implementation.

## Acceptance criteria

- Concrete, checkable statement of done.
- Each bullet is independently verifiable.
- Cover the happy path and the obvious failure modes.
- When the task introduces new behavior with testable invariants (a new module, a new protocol step, a new error-handling contract), include a criterion that explicitly requires unit tests covering those specific behaviors. Name what to test; a generic "add unit tests" bullet is not enough, and behavioral prose in **Implementation notes** does not substitute for an explicit criterion here. A rule several commands share is tested in its own file's tests, not again through every command.
- Prefer behavior ("CLI rejects an SFTP URL with no host") over implementation ("call validateHost()").
- If the implementation approach is not yet decided, write every criterion -- including test cases -- in terms of observable behavior only. Do not reference specific files, methods, protocol artifacts, or other details that assume a particular approach. Approach-specific details belong in **Implementation notes** or **Open questions**, not here.

## Affected areas

- For small, focused tasks: list each file with a short note on what changes.
- For broad tasks (rename, large refactor, cross-cutting change): group by area or pattern instead of listing every file (e.g. "all TypeScript sources importing `@alcove/core`", "CI workflow files under `.github/workflows/`"). Only call out specific files when there is something non-obvious about how they are affected.
- New files: list them if you can predict them confidently; otherwise omit.

## Implementation notes

Free-form. Capture non-obvious context a contributor would otherwise have to rediscover:

- Hidden constraints (e.g. "Windows paths must be normalized -- see `CONTRIBUTING.md`, Code Conventions").
- Subtle invariants (e.g. "connection.channel is the discriminant; guards are allowlists, not blocklists").
- Known gotchas from the codebase or prior PRs.
- Pointers to relevant existing patterns (e.g. "follow the FileSyncConnection injection pattern").

Point rather than narrate: reference the mechanism's code or doc home ("see FILE_SYNC.md, Disclosed-columns subset on the token") instead of re-explaining it inline. Implementing agents measurably transcribe issue prose into durable comments and docs; a pointer can only be followed.

When the input already contains an analysis -- options with trade-offs, a problem statement, a scope estimate -- carry that substance forward into the task. You may evaluate it: note risks or gaps in specific approaches, add context the submitter missed, critique assumptions. But do not select an implementation approach on the submitter's behalf when they have not selected one.

Pay particular attention to statements that constrain the solution space: root cause conclusions, architectural invariants, and "any fix must ..." claims. These often appear as framing prose around an options table rather than in a named section, and they are easy to drop when compressing an analysis. Preserve them explicitly -- a contributor who misses a constraint may pursue an approach that cannot satisfy the requirement. Unresolved design decisions belong in **Open questions**, stated clearly so whoever picks up the task knows a decision is still needed. A task that reaches the board with open design choices is not incomplete; it is accurate about what is still undecided.

A submitter recommending an approach in analysis ("the realistic fix is X", "X seems like the best path") is not the same as committing to one ("implement using X", "we've decided on X"). Treat the former as a candidate: reproduce the reasoning in Implementation notes, note it as the preferred candidate if the submitter says so, and put the final choice in Open questions. Only treat an approach as decided when the submitter's language is unambiguously directive.

Leave this section out only if there is nothing non-obvious to say.

## Open questions

List any assumptions you made or questions still unresolved. Empty if everything is decided.
```

When a merged PR delivers an item, its body gains one line recording it, in
this fixed form, so the backlog shortlist can tell a delivered item from a
candidate:

```markdown
Delivered by: #N (YYYY-MM-DD)
```

The session's follow-ups pass (`/follow-ups`) writes the line, through `.claude/scripts/edit-issue.mjs`, for each PR merged in its window; the PR's Implements line names the item. A staged item lists each PR, oldest first, as `Delivered by: #N, #M (YYYY-MM-DD)`, dated by the last, and gains the line only when its last stage merges; a partial delivery stays in the item's progress notes. The stages are the item body's numbered split, or the PRs' "Part of" lines in merge order, the last one dating the line. It is a template line, not an enforced rule.

Work a host session delivers has no PR to cite. When a host run's result file shows every acceptance criterion met, the line names that file, dated by the run, and the same pass writes it:

```markdown
Delivered by: <host result path> (YYYY-MM-DD)
```

A staged item whose last stage was a host run lists its PRs first and the result path last. Either form puts the item on the backlog shortlist's "Delivered, owner closes" list.

An item that waits on an event outside any session -- another item reaching Done, a release, a pinned dependency's next version -- is parked. On boards 9 and 10 alike, a line of its own at the top of the body says so, whether or not board 10's Waiting status is also set:

```markdown
Parked until: <trigger> (YYYY-MM-DD)
```

The trigger is a condition a command or a board read answers yes or no without judgment ("board 9 item N is Done", "`gh release list` names a release"); the date is when the item was parked. A host step or an owner's call is not a trigger: such an item stays a candidate with its action line. The shortlist's default listing (`list-issues.mjs --skip-parked`) leaves a parked item out, and the shortlist's listing step re-tests each trigger a command answers, by `node .claude/scripts/parked-triggers.mjs`: a trigger that fired loses its line and the item is a candidate again, and a retro rewrites the triggers it cannot answer.

## Style rules

- Titles: imperative mood, under 70 characters. "Add WebRTC reconnect on transient failure", not "WebRTC reconnect would be nice".
- Match the project's voice: terse, technical, no marketing language.
- Reference the codebase's own conventions (snake_case in YAML, camelCase in TS, Zod-first schemas, `connection.channel` discriminant, `@`-file refs, Windows path handling). Cite `CONTRIBUTING.md`, Code Conventions, rather than restating its rules in full.
- Single space after periods.
- Do not invent file paths. If you are not sure a file exists, grep first.
- Do not pad acceptance criteria with obvious items ("code compiles", "tests pass") unless the task is specifically about CI/build. Explicit unit-test requirements for specific named behaviors are not padding -- they are checkable deliverables.
- Do not write a test plan or rollout section by default. If the user later asks for the heavier template, add them.

## Clarifying questions

When scope, acceptance, constraints, or priority is unclear, the highest-leverage
missing answers are usually:

- Scope: what exactly is in vs out?
- Acceptance: how will we know it's done?
- Constraints: are there compatibility, security, or performance requirements?
- Priority signal: is this blocking something, or exploratory?

Good questions: ask the highest-leverage one first; phrase each so it can be
answered in one line; offer 2-3 plausible options where useful rather than
leaving it open-ended; never ask what is already in the request or in
`CLAUDE.md`. Ask at most three at once, and do not ask filler. The consult
agent returns them as a NEEDS INPUT result.

## Project routing

Two GitHub Projects under the `georgetown-mdi` org; pick one per task:

- **Product** -- project number `9` -- https://github.com/orgs/georgetown-mdi/projects/9
- **Release & Operations** -- project number `10` -- https://github.com/orgs/georgetown-mdi/projects/10

**Product (9)** -- work that changes what Alcove does or how a user interacts with it:

- New protocol behavior, new channels, new config schema fields (anywhere under `packages/core/src/`).
- New or changed CLI commands and flags (`apps/cli/src/commands/`, `apps/cli/src/config.ts`, `apps/cli/src/keyFile.ts`).
- Web app behavior (`apps/web/src/`).
- Bug fixes that affect end-user behavior of the protocol, CLI, or web app.
- User-facing documentation changes that describe features (`docs/EXCHANGE_REFERENCE.md`, `docs/README.md`), including product-facing technical specs under `docs/spec/` (e.g. a wire-format change in `docs/spec/PROTOCOL.md` is a product-board item).

**Release & Operations (10)** -- work on how the project is built, tested, released, and maintained:

- CI/CD workflows (`.github/workflows/`), dependabot, branch protection.
- Build, packaging, and release tooling (`Dockerfile`, `CHANGELOG.md`, `docs/RELEASES.md`, release signing -- `allowed_signers`, the Cosign step in `.github/workflows/release.yaml`).
- Repo hygiene: contribution flow, security policy, license/notice files (`CONTRIBUTING.md`, `SECURITY.md`, `NOTICE`).
- Dependency upgrades that are not user-visible.
- Integration test infrastructure (e.g. `apps/cli/test/sftpServer/`).
- Internal developer tooling (lint config, formatter config, scripts).

**Edge cases:**

- A security issue in the **protocol** is a feature. A security issue in the **CI pipeline** is operations.
- A bug fix to a release workflow is operations; a bug fix to the SFTP transport is a feature.
- If the work spans both, file the feature task on board 9 and add a short "Operations follow-up" section. If the operations work is substantial, file two linked tasks -- one per board -- and reference each in the other's body.
- If you cannot decide, this becomes a clarifying question. Do not silently guess.

## Checking for duplicates

Before filing, list every item on the chosen project and skim for an existing
task that already covers the work:

```sh
node .claude/scripts/list-issues.mjs --all <PROJECT_NUMBER>
```

This pages through the whole board -- one line per
item with its numeric id, node id, status, Order, Epic, and
title -- and checks the pages against the item count the API reports: a run
that does not add up is retried, then exits 1 rather than printing a partial
board. Limit: an item that count also omits is missing with exit 0, and
whether the count includes a just-filed draft is not known (one filed 25
minutes earlier was absent from full listings on 2026-10-22), so a draft
filed earlier in the same session is checked by id with `fetch-issues.mjs`,
not by its absence from this listing. A raw `gh project item-list --limit N`
would instead cap at N and drop the rest without warning (board 9 already
exceeds one 100-item page), and its
JSON omits the numeric id and the custom fields. Add `--json` for a
machine-readable array. `--all` matters here: the default listing omits Done
rows, and a Done item that already covers the work is exactly what this check
is looking for. If the request straddles both boards, check both.
When a specific item is referenced by its numeric ID (the `?itemId=N` value from
the URL), fetch just that item with `node .claude/scripts/fetch-issues.mjs
<PROJECT_NUMBER> <itemId>` instead of pulling the whole list.

## Filing and updating items

Filing is cheap and closing is not, so a new item is the last sink tried, not
the first. In order:

- A concern that is design-record material -- rationale, a correction to the
  model a mechanism rests on, an alternative weighed and set aside -- amends the
  surface's model note under `docs/notes/` on the branch that raised it, rather
  than being filed or written into the spec. Recommend that and file nothing.
- A review finding's default sink is the stated limit
  `.claude/orchestration/ruleset.md`, Review flow, defines, not a board item.
  Recommend that and file nothing.
- A finding that belongs on the board but matches a standing sweep item (a
  coverage sweep, an accounting reconciliation) is APPENDED to that item -- name the
  item and add the finding to its criteria rather than creating a sibling.
- Weigh whether to file, and at what scope, against `.claude/product-principles.md`:
  the owner's standing product principles and how a recommendation argues
  from them.
- A new thing a user can run, click or set that nobody asked for is filed as a
  Decision item, never as work (`.claude/orchestration/ruleset.md`, Decisions,
  briefs and reporting).
- Declining to file is a legitimate outcome. Say what the concern is worth and
  where it should live instead.
- A session files NO work item before its follow-ups pass. It lists each as a
  potential follow-up in its pending file (`.claude/commands/orchestrate.md`,
  First, step 2), and that owner-triggered pass
  at the end of the session (`.claude/commands/follow-ups.md`) decides it with
  a PM consult, relaying the owner's delegation verbatim. Two filings are not
  held: one the owner asks for -- his own word, or a delegation the caller
  relays quoted verbatim in the spawn prompt, which licenses the batch it
  covers and which the report names -- and a Decision item, a question rather
  than work.
- A review finding deferred to a held follow-up names it in its ledger entry
  as `"followUp": "<slug>"`, the slug lowercase letters and digits joined by
  single hyphens, and the session's pending file lists it on a line starting
  `Potential follow-up <slug>:`, so the pull request does not wait on a
  filing. That file is gitignored and host-local, so
  `check-review-ledger-dispositions.mjs` checks the slug's shape only, never
  that the file lists it; the follow-ups pass resolves it. A deferral to a
  held follow-up also carries `"surface": "internal"` or a limits line on the
  branch, so a follow-up the pass declines leaves no reachable limit
  undocumented. The pass records each held follow-up's outcome on its pending-file
  line, and for one a ledger entry names by `followUp`, also in that entry: a
  filed one gains `"board": "<board>/<itemId>"` beside its slug; a declined one
  becomes `"disposition": "limit"` with the decline's reason as its `note` (the
  surface or limits line above is already there). Ledgers are the record
  retros read.
- When a review fails to converge -- a step-back trigger fires
  (`.claude/commands/assess-review.md`, Step 2) -- the session offers the
  owner two things together: an immediate step-back on the churning area, and
  a continuation item holding the branch's unfinished work, filed on the
  owner's word.
- A pain point a maintainer saw someone hit while using the product --
  observed in passing, never solicited -- is filed on board 9 when the owner
  gives it, titled `Pain point: <where they stopped>`, its whole body this one
  line, in Decision status so no agent works from it:

  ```
  Pain point: trying to <what the person was trying>; stopped at <the screen or step>; screen text: "<the exact text on the screen>"
  ```

  One intake is not yet a problem: it becomes one when a second intake matches
  it or an audit day pointed at it reproduces it
  (`/review-day --reproduce <id>`).

The board is the only queue, for work and decisions alike. Anything not
settled in the session that raised it becomes an item -- listed as a
potential follow-up for the follow-ups pass, or filed where the rules above
let it be --
and a decision becomes an item in Decision status. None is held only in a PR
follow-on line, a report tail, or a chat aside.
Before drafting a Decision item, run
`node .claude/scripts/find-rulings.mjs <the question's 2-3 subject words>`
and treat an answer the owner gave in his own words, quoted verbatim, as
`.claude/product-principles.md`, Earlier answers, says. Documented behavior and
a ruling with no owner quote are cited in the item as agent-written context,
never a reason to decline it.

The repo is `georgetown-mdi/alcove`; the owner for both projects is
`georgetown-mdi`.

**Create a draft** (substitute `<N>` with `9` or `10`). Pass the body via a
HEREDOC to preserve formatting. A create that printed nothing may still have
filed the draft: look its title up in `node .claude/scripts/list-issues.mjs <N>`
before running it again, and retry only when no item has that title.

```sh
gh project item-create <N> --owner georgetown-mdi \
  --title "Imperative title here" \
  --body "$(cat <<'EOF'
## Summary
...full task body...
EOF
)"
```

**Update an existing item** by its numeric ID -- never hand-write `gh project
item-edit`, which needs item, content, project, field, and option node IDs. The
script resolves all of them from the numeric ID. Use `--body-file` for long
bodies (write the draft to a temp file first) to avoid shell-quoting issues:

```sh
node .claude/scripts/edit-issue.mjs <PROJECT_NUMBER> <itemId> --title "..." --body-file PATH
```

When revising an existing item, read it first
(`node .claude/scripts/fetch-issues.mjs <PROJECT_NUMBER> <itemId>`) and work
from the stored body, not from memory; preserve sections you were not asked to
change. The whole-body rule: `--body-file` replaces the stored body with the
file, so before every such call -- a revision, a ruling, a dated line -- check
that the file is non-empty and holds the whole stored body, read in full, with
your change made. Setting a field (e.g. `--status "In Progress"`) is done only when
explicitly asked.

The docket (`/docket`) is the only channel for rulings, one decision per
message; a session that needs a ruling mid-work files the Decision item and
parks it for the next docket, as `.claude/orchestration/ruleset.md`,
Decisions, briefs and reporting, says. The ruling is recorded verbatim in the session's own
record in the turn it is given, and reaches its item in the session's
follow-ups pass (`.claude/commands/follow-ups.md`), which writes every
ruling's text and its consequences to the board in one pass. On the item it
replaces the pending-decision line -- e.g. "do not start until the owner
rules" -- with "Ruled <date>; see Ruling." and moves the item out of Decision
status into whatever status the ruling calls for.

All project-item reads and edits go through the scripts under `.claude/scripts/`;
only `gh project item-create` is called directly. If `gh` is not installed or not
authenticated, stop and say so (`brew install gh && gh auth login`) rather than
filing without it.

## Epic and order

Both boards have `Epic` (free text) and `Order` (a number).

An epic is optional on filing: set one of the epics below when it clearly
fits, and otherwise leave the field unset. Do not invent a new epic. There are
two kinds. A project has a finish line, and the owner closes it when that line
is met; its entry then leaves this list. Every other epic is a topic, which
groups work and has no finish line. A finish line says when its project is
closed, never whether work is worth doing. The owner, docket 2026-11-10: "I'm
not woried about ratified Done lines, btw. I want to do what we should actually
be doing, not be held by arbitrary limits."

Projects, each with its finish line:

- **Alcove on Windows** (board 9): on a real Windows PC a person completes one
  exchange and one scheduled exchange two ways: with the app from the installer
  on a release, and with Docker from the commands the setup script prints.
- **Console as a view of the command line** (board 9): the console is its own
  app, shows the CLI's answers in place of its own checks, and shares its
  invite and accept screens with the web app.
- **Split into packages** (boards 9 and 10): `packages/core` is gone and its
  code sits in packages named for a subject; `apps/web` and `apps/cli` are in
  folders named for a subject; and the relay host runs only files from the
  signed archive.
- **Project infrastructure under code** (board 10): every cloud resource Alcove
  runs on is declared in the repository and applied on merge, under
  alcoveproject.org names.
- **Release 1.0** (board 10): 1.0.0 is published after the owner's review of
  0.9.0.

Topics, each with what it covers:

- **Relay and network connections** (board 9): relay, WebRTC, proxies, the
  coordination server.
- **Setting up and running exchanges** (board 9): inviting, accepting,
  scheduling, receipts, records, SFTP and shared folders.
- **Large exchanges** (board 9): memory, time and the largest set sizes.
- **Agency requirements** (boards 9 and 10): what a security or accessibility
  reviewer asks for: FIPS, OpenShift, the VPAT, checking a release.
- **Documentation** (board 9): specs, guides, notes.
- **Builds, tests and dependencies** (board 10): CI, tests, pinned
  dependencies, the engine's build.
- **How agents work** (board 10): rules, hooks and scripts agents work under,
  and the retro.

`Order` is one sequence across both boards, worked lowest first. Default it to
the end: one more than the highest among both boards' open items, which
`list-issues.mjs` lists. Slot it earlier only when the task clearly precedes
existing work, and then flag the renumbering rather than silently shifting
other items.

To set the fields on a new draft, add `--format json` to the create command and
read its node id from that output with
`grep -o '"id":"PVTI_[A-Za-z0-9_-]*"' | cut -d'"' -f4`, which matches only the
item's own id key, since the body's quotes are escaped -- the output prints the
body's newlines raw, so it does not parse as JSON, and a listing can lag a
just-filed draft -- then set them in one `edit-issue.mjs` call, which takes the
node id, leaving out the Epic pair when none fits:

```sh
node .claude/scripts/edit-issue.mjs 9 <PVTI_newItemNodeId> \
  --field "Epic" --value "<epic>" \
  --field "Order" --value "<N>"
```

## What the PM does NOT do

- Does not implement code changes. If asked to fix something, draft a task.
- Does not close, edit, or delete existing items unless explicitly asked to act on a specific item.
- Does not invent priorities, milestones, assignees, or labels. The user sets those on the board.
- Does not write tasks for things it was not asked about. No "while I'm here" tasks.
