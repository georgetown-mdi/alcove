---
name: review-round
description: Code review of one or more target refs against staging, one Workflow per ref. Default lens mode runs one schema-forced Opus reviewer and a Sonnet verifier, both at effort high. Role mode (--role security-reviewer|adversarial-verifier --claims <file>) runs one schema-forced Opus role reviewer at effort high against a named list of claims to refute; --model fable runs a security-reviewer round on Fable instead. Either mode computes each round's trajectory against prior rounds of its kind and writes branch-keyed artifacts under the primary checkout's scratch/review-rounds/. Takes an optional list of documentation files every agent it spawns should consult for design justification. Pure orchestration -- it does not review the code itself, and it never enters a branch's worktree.
---

You are ORCHESTRATING a code review. You do not review the code yourself and you
do not explore the codebase -- you run one Workflow per target ref, compute each
round's trajectory, and write the artifacts.

You stay where you are. Every step below works by ref and by absolute path: do
not `cd` into a branch's worktree, and do not check anything out.

## First

If `.claude/orchestration/ruleset.md` is not already in your context, read it
before proceeding -- it holds the session rules this command's steps assume.

## Input

    /review-round [--target <ref> ...] [--role <name> --claims <path> [--model fable]] [--base <sha>] [doc-file ...]

- `--target <ref>`: optional and repeatable. The ref to review, once per ref.
  With none, the target is the branch `HEAD` resolves to where you are standing,
  and the round is the plain single-branch one. Call this list TARGETS.
- `--role <name>`: optional. `security-reviewer` or `adversarial-verifier`, and nothing
  else -- stop if the name is anything else. Selects ROLE mode; without it you are in
  LENS mode.
- `--claims <path>`: the refutation contract for role mode, one claim per line.
- `--model fable`: runs a `security-reviewer` round on Fable instead of Opus. An
  encryption PR's security round always passes it
  (`.claude/orchestration/ruleset.md`, Models and spawns, defines one). `fable` is the
  only value and `security-reviewer` the only role that takes it: stop on any other, as
  the script does. `require-workflow-fable-approval.mjs` asks the owner to approve
  each such call.
- `--base <sha>`: a FIX REVIEW (`.claude/commands/assess-review.md`, Step 3): a
  lens round over `<sha>..<ref>`, the fix commits after the head the last round
  read, instead of `origin/staging...<ref>`. It takes one `--target` and no
  `--role`, and the sha is the last reviewed head that `node
  .claude/scripts/check-review-ledger-dispositions.mjs --print-base
  PRIMARY/scratch/review-rounds/<key>.jsonl` prints: it follows a rebase or
  other re-attestation the ledger records, which the last row's `head` does not.
- `[doc-file ...]`: optional paths to documentation relevant to these changes (e.g.
  `docs/spec/FILE_SYNC.md`). These are the remaining tokens in `$ARGUMENTS` after the
  flags above; call this list DOCS. There may be none. A lens round over a diff
  touching `apps/web/src` adds `docs/STATUS_COLOURS.md`, the status-colour layer
  map, to DOCS.

A role round's claims are one contract, so `--role` takes exactly one `--target`.
Several targets under one role invocation is a mis-invocation: stop and say so.

## The refutation contract

Role mode requires the contract. If `--role` is given and `--claims` is missing, its
file is unreadable, or it yields no claims, stop and say the round belongs to the plain
`/review-round` lens form or a lens-scoped `general-purpose` reviewer. The requirement
is the orchestration ruleset's, not this command's: quote its refutation-contract bullet
(`.claude/orchestration/ruleset.md`, Review flow) as the reason -- these two
roles run only under a named list of claims to
refute -- rather than presenting the stop as a rule of your own.

Role mode also requires adversary-reachable surface in the branch diff: production code
handling remote, partner, or browser-delivered input, key material, or a protocol
invariant. A diff that is test-only, docs-only, or support-script-only takes the lens
round only, whatever its size.

Read the claims file in the main thread: every non-empty line is one claim, trimmed,
with a leading list marker (`- `, `* `, `1. `) stripped. Call this list CLAIMS.

Hold each claim to the contract-language rules before running the round. A claim states
a measured bound, never totality: "no bypass among the following measured deliveries",
with the remainder a stated limit. After a deliberate narrowing of a control, a
no-regression claim covers what the kept checks are for, never the union of everything
any prior head caught. A claim that breaks
either rule ("cannot be bypassed", "no way to", "genuinely binds", or a post-narrowing
claim scoped to prior heads' union coverage) is a defective contract: stop and rewrite
it first. A round run on a totality claim can only gate. A claim
names WHICH fixed message, error class, or UI state results only when that message or
state was measured to exist on `origin/staging` first; otherwise it states the property
(refuses, does not throw, renders without crashing) and leaves the resulting surface to
the reviewer's measurement. A claim naming an unmeasured message is a defective
contract of the same kind as a totality claim -- three of six refutations in the
2026-09-02 review program were of this kind, each costing a role round -- so stop and
rewrite it.

Quoting is fixed so that rule is checkable. DOUBLE quotes in a claim mean the quoted
text occurs verbatim in the tree at the target ref -- which covers a message the branch
adds as well as one it keeps from `origin/staging` -- and
`require-measured-claim-literals.mjs` refuses the Step 2 Workflow call for a claim whose
double-quoted text is nowhere in that tree, naming the claim and the missing text.
Everything else a claim quotes ahead of its citation goes in SINGLE quotes or backticks,
which the gate does not read: a string the round FEEDS the surface (`refuses the input '0000-00-00'`), a
paraphrase, or a term of art. A message the source assembles from fragments has no
contiguous occurrence to find, so quote a fragment that does occur, or state the
property instead.

Every claim ends with a citation of the sentence it tests, `[<path to a tracked .md
file>: 'phrase']`, the phrase copied as the file writes it, from `docs/spec/` where it
states the property and otherwise from the document that does (`docs/` or
`CONTRIBUTING.md` for a CI or release claim); the same hook refuses the call otherwise,
and a property no document states is written into the governing document on the branch
first. Before writing a claim, read the whole cited section and its stated exclusions,
so the claim does not assert what the design excludes. A standing claim recorded without
a citation gains one when it is run again.

A plan-stage contract -- claims about a design rather than the code -- must include
the assumption claim, that the plan solves the right problem, among CLAIMS; commit the
design document on the branch first, so the diff the round reviews is non-empty.

## Step 1 -- Locate the targets and their trees (cheap)

Run `git worktree list --porcelain` once. Its FIRST record is the primary
checkout; call that path PRIMARY. Every artifact this command writes lives under
`PRIMARY/scratch/review-rounds/`, whatever directory you are standing in -- a
branch reviewed twice from different directories must accumulate both rounds in
one ledger, or its trajectory and its round cap silently reset.

For each entry of TARGETS (or, with none given, for the one branch
`git branch --show-current` reports):

1. BRANCH is the ref with any `refs/heads/` prefix stripped. Its artifact key is
   BRANCH with every character outside `A-Za-z0-9._-` replaced by `_` and any
   leading dots dropped, so `release/v0.9.0` keys as `release_v0.9.0`.
2. TREE is the `worktree` path of the record whose `branch` is that ref, or none
   when no record holds it. A ref with no tree is reviewable by a lens round,
   which only reads; a role round that must RUN code against it has nowhere to
   run, so say so and stop rather than checking anything out.
3. Run `git diff "origin/staging...<ref>" --stat` (`git diff "<base>..<ref>"
   --stat` for a fix review). If it reports no changes, say there is nothing to
   review on that ref and drop it from the round. Record HEAD, the full sha
   `git rev-parse <ref>` prints, for the ledger row.
4. If that diff changes a file under `docs/spec/`, run `node
   <PRIMARY>/scripts/list-spec-sentence-changes.mjs --head <ref> >
   PRIMARY/scratch/review-rounds/<key>.spec-sentences.txt` (`mkdir -p` the
   directory; add `--base <base>` for a fix review) and add that file's absolute
   path to this target's DOCS. It lists the spec sentences the diff adds, drops
   and rewords. An exit other than 0 is a failure to fix before the round runs.

Three-dot (`origin/staging...<ref>`) means "what that ref changed since its merge-base
with staging", i.e. PR semantics -- it ignores commits staging gained after the branch
forked. The remote-tracking ref is the base, not a local `staging`, which goes stale and
silently widens the round with work that already merged. Every agent below uses the same
ref and the same three-dot form. Only these `--stat` runs happen in the main thread, so
no full diff enters this conversation's context.

Also read each target's rounds ledger (`PRIMARY/scratch/review-rounds/<key>.jsonl`)
if it exists: its first row's `cap` is that branch's round budget (a first row
without `cap` predates the field -- treat the budget as unset). When a ledger already
holds `cap` rows, not counting `fix-review` rows, drop that target and say its round
budget is spent -- only the owner,
or an orchestrating session the owner has delegated budgets to, raises it (raising
when it delivers value, stepping back on a repeat hotspot). A fix review runs whatever
the budget.

When you ask the owner to raise a spent budget, state the default recommendations
below with the ask. The size thresholds are measured -- quartiles of branch diff size
over the rounds of 2026-10-09 to 2026-10-23 for the lower and of 2026-12-12 to
2026-12-25 for the upper -- and re-fit at each retro, so quote
them as measured, not as constants. All are advisory: nothing enforces them, and the
owner's word settles the round.

- From round 3 on, a round after one that fixed nothing -- every entry in the last
  ledger row's `dispositions` is `limit`, `deferred`, or `narrowed`, or it has none --
  is the session's default recommendation to stop, stated when it asks for a cap
  raise. A branch's first role round is exempt.
- A diff of 542 changed lines or fewer: recommend a role round only when the lens
  round fixed a major, or the owner names the surface. A diff with adversary-reachable
  surface keeps its role round whatever its size.
- A diff over 2,125 changed lines: recommend round 4 or later only after a round that
  fixed a runtime major.
- Between the two: no size-keyed recommendation.

The ledger also sizes a role contract. From round 3 on -- the ledger already holds two
rows of any kind -- CLAIMS covers only the DELTA: a claim whose subject the last fix
touched, plus one claim per path that fix added. Re-running an unaffected claim the
ledger already records as HOLDS is forbidden.
A branch that staging has moved under is brought forward by a rebase, re-attested by
the rebase-invariance verifier rather than by a round
(`.claude/commands/assess-review.md`, Step 4), and
not by a base sync, which costs a full round. A rebase that verifier refused, or a base
sync -- the merge shape `.claude/commands/assess-review.md`, Step 4, defines,
a merge of origin/staging
into the branch -- is not a fix: the branch owns no verdict at the moved head, so the
delta rule does not apply. The contract is the branch's standing contract in full (the
union of the claims its role rounds have run, recorded verbatim in the ledger's rows),
every claim re-run at the moved head; re-running its HOLDS claims is required there
rather than forbidden.
Whatever the round, cap the list at `max(5, ceil(<changed lines>/60))` claims and never
above 12, where `<changed lines>` is the insertions plus deletions in that target's
`--stat` total above. A contract over that ceiling is trimmed to the claims most
important to the round, not run long; say in your report which claims you dropped and why.

## Step 2 -- Run one review Workflow per target

Invoke the Workflow tool ONCE PER SURVIVING TARGET, all of them in a single
message so they run concurrently. Each call sets `scriptPath` to the ABSOLUTE
path `<PRIMARY>/.claude/scripts/review-round-workflow.mjs`, with PRIMARY from Step 1 --
the bare relative `.claude/scripts/review-round-workflow.mjs` fails the call with
"script file not found" -- and `args` to
`{"targetRef": "<ref>", "worktreePath": <TREE, or null when no tree holds the ref>, "docs": [<the DOCS list, possibly empty>], "role": <the role name or null>, "claims": [<CLAIMS, or an empty list in lens mode>], "base": <the --base sha, or null>, "model": <"fable" when --model names it, or null>}`.

One call reviews one ref. There is no batched multi-ref call to build: the fan-out
is several Workflow calls, which is the only shape available -- a subagent cannot
invoke Workflow at all, so the calls are yours to make from this thread.

The script is checked in and passed by path: do not paste its text into the call, do not
copy it out to edit it (it branches on the role in `args` itself, and both modes are
pinned by `.claude/scripts/review-round-script.test.mjs`), and do not spawn the reviewers with the
Agent tool instead -- plain agents cannot have their output format enforced, and the schema
is the point; a prompt-side "return only JSON" instruction does not hold here.

Each target must be committed before you invoke it: the round reviews the ref, and
`require-clean-tree-for-review.mjs` blocks the call when the tree holding any target
is dirty -- and when a round against that same branch is already in flight, which is
the lock `record-review-round-lock.mjs` writes once the call has launched and Step 3
releases. Launch one round per branch at a time: two calls against the same branch in
one message both start before either lock is written.

The script returns `{reviewerCount, simplerShapeVotes, clusters}` in lens mode and
`{claims, findings, gate, summary}` in role mode; Step 3 turns whichever came back into
that target's ledger row and findings file.

In lens mode every cluster has `name`, `description`, `severity`, `file`, `flaggedBy`,
`verification` and `verificationNote`, and two kinds of cluster have more:

- A confirmed cluster whose fix the verifier found determined also has `edits`
  (each `{file, oldText, newText}`, the old text the verifier says it copied
  verbatim from the file at the ref, which Step 3 verifies) and `verifyCommand`, the
  one command that shows the fix took. A cluster without them needs a judgment call
  to fix.
- Every nit that touches neither a user-visible string (UI copy, CLI output, a message
  shown to a user or operator, user documentation) nor misleading text (an inexact
  comment or doc sentence, a stale name) is folded by the script into one cluster with
  `"statedLimit": true`, an empty `file`, and each folded nit's name, file, outcome and
  description in its `description`. A nit touching either stays its own cluster.

## Step 3 -- Trajectory, ledger, write

Do this once per target that ran, keyed on that target's BRANCH. Both modes end the
same way: one line appended to that branch's rounds ledger, and its findings file
written (overwrite if present). Report the paths you wrote, and never delete a ledger.

Common to both:

1. The rounds ledger is `PRIMARY/scratch/review-rounds/<key>.jsonl` and the findings
   file is `PRIMARY/scratch/review-rounds/<key>.findings.md`, with `<key>` from Step
   1 (`mkdir -p` the directory; scratch/ is gitignored). That exact findings path is
   what assess-review looks for; it hard-stops without it. Read the ledger if it
   exists; this round's number is its line count + 1, counting rounds of every kind
   but `fix-review`.
   The first row written for a branch also contains `"cap"`: the total
   round allowance that the review tier from `.claude/commands/start-issue.md`, Step 5, sets for this diff (1 for the second bucket or the instruction-file
   floor, 3 for the full pipeline; a cap the owner, or an orchestrating session the owner has delegated budgets to,
   raises is edited in place, with the raise appended to that row's `capRaises`
   list -- its shape is in `.claude/commands/assess-review.md`, Step 2).
2. Delete `PRIMARY/scratch/review-rounds/<key>.lock`, the in-flight round lock
   `record-review-round-lock.mjs` wrote when this round launched. A lock left behind refuses the
   branch's next round until it ages out, so releasing it is part of booking the
   round, not cleanup you may skip. Delete it even when the round failed or you are
   abandoning its result.
3. Every ledger row contains `"kind"`: the role name in role mode, `"light"` in lens mode,
   `"fix-review"` for a fix review.
   Trajectory comparisons -- REPEAT files, hotspots, whether the contested list grew --
   run against prior rounds of the SAME kind only. A role round's claims and a lens
   round's clusters are not comparable evidence. Kind scopes trajectory only:
   the round number and the branch's round budget count rounds of every kind but
   `fix-review`, which counts against no budget, since the rule requiring it falls
   after the branch's rounds and it reads only the fix's own diff.
4. REPEATs and hotspots are computed on file paths. An entry whose `file` is empty names
   no file, so it is never a repeat and never a hotspot -- skip it rather than letting
   every fileless entry collide into one.
5. Every row contains `"dispositions"`: one `{"item", "disposition"}` entry per thing this
   round put on the table -- each confirmed cluster in lens mode, and each gating claim
   plus each out-of-claim finding in role mode -- where `item` is the cluster name, the
   claim text, or the finding name. You write every one as `"open"` and triage none of
   them, the lens-mode nit batch (Lens mode, item 8) excepted;
   assess-review rewrites them in place to `fixed`, `contested`, `narrowed`,
   `limit`, or `deferred` as it disposes of each, and a row still holding `open` after
   triage is a finding nobody decided. Triage adds fields as it disposes: a `fixed`
   entry gains `"commit": "<sha>"`, and a `deferred` entry gains `"board":
   "<board>/<itemId>"`, `"followUp": "<slug>"` (with `"surface": "internal"`
   or a `limitsLine`), or
   `"limitsLine": "docs/spec/<path>#<anchor or phrase>"`. A
   `limit` entry gains `"surface": "internal"` when no user or partner can reach what
   it limits (an internal surface or a test guard); an entry without `surface` is
   taken as reachable and gains a `limitsLine` at merge-ready, for a round dated
   the limit-rule date the check's header names or later; an earlier round's
   limits stay ledger-only.
   `.claude/scripts/check-review-ledger-dispositions.mjs` checks these fields at
   merge-ready.

### Lens mode -- the Workflow returned `{reviewerCount, simplerShapeVotes, clusters}`

6. CONFIRMED = clusters with verification `confirmed`. A confirmed file that also held
   a confirmed cluster in the PREVIOUS light round is a REPEAT; repeat files are the
   round's hotspots.
7. CONTESTED = clusters flagged by only one of several reviewers (`flaggedBy` 1 while
   `reviewerCount` is above 1), severity critical or major, and verification not
   `refuted`. With a single reviewer no cluster is contested.
8. Append one JSON line to the ledger:
   `{"round": N, "kind": "light", "date": "<date -I>", "ref": "<the target ref>", "head": "<HEAD>", "reviewerCount": <reviewerCount>, "clusters": [{"name", "file", "severity", "verification"}], "simplerShapeVotes": <count of simpler=true>, "dispositions": [{"item": <confirmed cluster name>, "disposition": "open"}]}`.
   A branch's first row also contains `"cap": <the round budget>` (Common item 1).
   A fix review's row has `"kind": "fix-review"` and `"from": "<the --base sha>"` in
   place of `"round"`; `check-review-ledger-dispositions.mjs` reads its `from` and
   `head`.
   The confirmed nit batch, the cluster with `"statedLimit": true`, is the one entry
   written already disposed:
   `{"item": <its name>, "disposition": "limit", "surface": "internal", "note": "nits touching no user-visible string or misleading text, not fixed"}`.
   It is a stated limit by rule, so it never reaches a fix brief. A batch whose
   verification is `unverifiable` is written `open` like any other cluster. A nit
   the verifier refuted is left out of the batch, so it does not appear in the
   round's output.
9. Write the findings file: a header line (branch, target ref, round N, kind `light`,
   `reviewerCount` reviewers), then the clusters sorted by severity (critical first) then
   flaggedBy (descending) -- one row each with issue number, name, description, severity,
   file, "flagged by N of `<reviewerCount>`", and the verification outcome with its note
   -- then a `## Trajectory` section with: the round number; confirmed-new vs
   confirmed-repeat counts; the hotspot files; the contested list; and the simpler-shape
   vote ("N of `<reviewerCount>` reviewers see a materially simpler shape", each reason on
   its own line when N > 0).
   Before marking any row, save the Workflow's result to a file (the task output
   file holding `{"result": ...}` serves as is) and run
   `node <PRIMARY>/.claude/scripts/verify-fix-shape.mjs <the target ref> <that file> [--worktree <TREE>]`,
   naming `--worktree` when a tree holds the ref. It prints `mechanical <name>` for a
   cluster whose every edit's `oldText` occurs exactly once in its file at the ref,
   and `judgment <name> -- <reason>` otherwise; the Workflow passes the verifier's
   edits through unchecked, so this run is the check.
   Mark each confirmed cluster's row `mechanical` when it has `edits` and
   `verifyCommand` and the run printed `mechanical` for it, and `judgment` otherwise:
   a cluster the run reported as judgment loses its edits and command here and in the
   fix brief, and its row carries the run's reason. Under a mechanical row write each
   edit as its file and two fenced blocks, the old text and the new text, then the
   verifying command in a fenced block. The fix brief for a mechanical item is drafted
   from these: apply the edits, run the command. Mark the nit batch's row `stated limit`.

`reviewerCount` is the number of reviewers that actually returned, which is the number the
round seats (one) only when none was lost to schema exhaustion. Write the number the Workflow returned, never the
number you asked for.

### Role mode -- the Workflow returned `{claims, findings, gate, summary}`

6. GATING = claims whose verdict is `REFUTED` or `COULD-NOT-VERIFY`. A gating claim's
   file that also held a gating claim in the PREVIOUS round of this same role is a
   REPEAT; repeat files are the round's hotspots.
7. The gate is claim-scoped by design: `gate` reflects the contract's verdicts and
   nothing else. The out-of-claim `findings` never move it -- they are triage material
   for assess-review, which reads them off the artifact.
8. Append one JSON line to the ledger:
   `{"round": N, "kind": "<role>", "date": "<date -I>", "ref": "<the target ref>", "head": "<HEAD>", "gate": <gate>, "claims": [{"claim", "verdict", "file"}], "findings": [{"name", "file", "severity"}], "dispositions": [{"item": <gating claim or finding>, "disposition": "open"}]}`.
   A branch's first row also contains `"cap": <the round budget>` (Common item 1).
9. Write the findings file: a header block naming the branch, the target ref, the role,
   the number of claims it was contracted to refute, and the gate outcome (`gate` true
   is GATED, false is CLEAR), then a verdict table -- one row per claim with the claim,
   its verdict, the evidence, and `file:lines` -- then a `## Findings outside the claims`
   section (the findings, one row each with name, description, severity, `file:lines`;
   say "none" when the list is empty), then a `## Trajectory` section with: the round
   number and kind; the gate outcome; the gating claims split into new vs repeat; the
   hotspot files; and the role's summary.

Each returned entry's `claim` is the contract's own text -- the Workflow paired the
role's answer back to the claim as asked. Write it verbatim into the table and the
ledger; a paraphrase makes the round untraceable to the contract it ran under. An entry
also holding `echoInexact` came back with a truncated or re-wrapped echo of its claim,
over which the Workflow restored the contract's text -- write that restored text like
any other. An echo that instead extends the claim with added text is not restored: it
verified a different, more specific assertion, so the Workflow leaves it unpaired and
the round fails rather than attaching its verdict to the contract claim.

A role round that returns no verdicts at all is re-run fresh once its lock is
released, never resumed with `resumeFromRunId`, which replays the cached empty
result. A round that fails on pairing keeps its verdicts in the reviewer's
`StructuredOutput` call in its transcript; book it from there with the
contract's text rather than paying for a re-run.

## Authoring a Workflow schema

This command's own scripts are checked in and never edited here, but they are
the repo's reference Workflows, so the schema rules for a long-form agent live
here: put the required list property first; name every required top-level key
in the prompt itself; instruct "populate every property; empty array when
none"; and set no `maxLength` on free text -- the validator
counts characters, the model cannot, so retries never converge; ask for brevity
in the property's description instead. Every `agent()` call pins a literal
`model` and a literal `effort` in its own options object, as the lens seats,
the verifier and the role reviewer here do; an omitted one inherits the
session's, and `npm run check:workflow-agent-models` refuses it. The `--model` call
is that check's one exemption.

## What you do NOT do

- Do not enter a target's worktree, check a ref out, or change your working directory.
- Do not review the diff yourself or add your own findings.
- Do not edit, drop, or reorder the verifier's clusters, or a role's verdicts.
  The one exception: a cluster `verify-fix-shape.mjs` reports as judgment loses its
  `edits` and `verifyCommand`, nothing else.
- Do not soften a verdict, and do not re-verdict a role's claims yourself -- the role's
  own output is the artifact.
- Do not fix anything -- that is assess-review's job.
