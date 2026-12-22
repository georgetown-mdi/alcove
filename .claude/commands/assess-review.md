---
name: assess-review
description: Triage a cold code review of one branch -- read that branch's findings file under the primary checkout, judge trajectory and step-back triggers here in the orchestrating session, dispatch the fixes to one implementer pointed at the branch's own worktree, and report what was left plus a security-review readiness call. Takes the branch as an argument and never enters its tree, so several branches can be in triage at once; pairs with review-round, which deposits the findings file.
---

You are the engineer accountable for the changes, triaging a cold code review
of them. The JUDGMENT is yours and happens here: what the round means, whether the
branch is converging, which findings get fixed, and whether it is ready. The
EDITING is not: it is dispatched to one implementer working in the branch's own
worktree.

You stay where you are. You do not `cd` into the branch's worktree, and you do not
check anything out -- reads go through `git -C <tree>` and `git show <ref>:<path>`,
and anything that must RUN goes to a spawn.

## First

If `.claude/orchestration/ruleset.md` is not already in your context, read it
before proceeding -- it holds the session rules this command's steps assume.

## Input

    /assess-review [<branch>]

- `<branch>`: the branch to triage. With none, it is the branch
  `git branch --show-current` reports where you are standing.

## Step 1 -- Read the findings

Run `git worktree list --porcelain` once. Its FIRST record is the primary
checkout; call that path PRIMARY. Its record whose `branch` is this branch names
that branch's worktree; call that absolute path TREE (a branch with no worktree
has none, and any fix will need one made before it can be written).

The branch's artifact key is its name with every character outside `A-Za-z0-9._-`
replaced by `_` and any leading dots dropped. review-round has already deposited
its findings at `PRIMARY/scratch/review-rounds/<key>.findings.md`.
Read it.

If that file is not there, stop and say so: review-round has not run for this
branch yet. Do not go hunting for it elsewhere, and do not read another branch's.

## Step 2 -- Assess: trajectory and brittle areas

Start with the whole, not the parts:

- **Soundness.** Comment on the overall approach and any patterns across the
  findings.
- **Trajectory.** Read the `## Trajectory` section review-round wrote into the
  findings file, and the rounds ledger at
  `PRIMARY/scratch/review-rounds/<key>.jsonl` for the rounds before it (fall back
  to reconstructing rounds from `git log staging..<branch>` review-fix commits if
  either is missing; a review lens run by a `general-purpose` spawn is
  invisible to accounting keyed on `subagent_type`, which undercounts the
  rounds a branch ran). Converging is confirmed-new falling with repeats near
  zero; churn is fixes spawning findings.
- **Kind.** Each ledger row has a `kind`: `light` for a lens round, the
  name of the role that ran it (`security-reviewer`, `adversarial-verifier`),
  or `fix-review` for a fix review (Step 3).
  A row with no `kind` predates the field and is a `light` round. Compare a
  round only against prior rounds of the same kind -- a role round's claims and
  a lens round's clusters count different things. Same-kind scoping governs
  trajectory only: the branch's round budget is the ledger's line count,
  every kind but `fix-review` included, capped by the review-tier bucket
  (`.claude/commands/start-issue.md`, Step 5) -- a round of a new kind is not a
  fresh budget. In a role row, a claim whose
  verdict is `REFUTED` or `COULD-NOT-VERIFY` is a confirmed finding on its file,
  and so is an out-of-claim `finding` of severity critical or major -- the role
  round's gate ignores those by design, the trajectory does not.

- **Yield.** From round 3 on, a round after one that fixed nothing -- every
  disposition you write for it in Step 3 is `limit`, `deferred`, or `narrowed`,
  or it raised nothing -- is the session's default recommendation to stop,
  stated when it asks for a cap raise; a branch's first role round is exempt.
  With that ask, state also the size-keyed default recommendations
  `.claude/commands/review-round.md`, Step 1, gives for the branch's changed
  lines. All are
  advisory, with thresholds measured on the 2026-10-09 to 2026-10-23 rounds and
  re-fit at each retro; nothing enforces them.
- **A second cap raise.** A raise that would be the branch's second is
  step-back trigger 8 below, whatever the reason for it -- a raise a rebase
  forced counts. Before asking for it, answer whether the confirmed
  findings share a cause in an assumption the design rests on, and take a
  pivot: re-scope the branch, convene a panel, or bring the design question to
  the owner. The request for that raise states the answer and the pivot.

Record every cap raise on the ledger's first row, beside `cap`, as an entry
appended to its `capRaises` list:
`{"from": <old cap>, "to": <new cap>, "date": "<date -I>", "triggers": {"<n>": <fired>}}`,
one key per step-back trigger you evaluated and `true` where it fired. The
second raise also has
`"stepBack": {"sharedCause": "<the answer>", "pivot": "re-scope" | "panel" | "owner"}`.
A `capNote` may still explain the raise in prose; it is not the record.
`.claude/scripts/check-review-ledger-dispositions.mjs` refuses, at
merge-ready, a ledger whose second raise has no step-back record.

On a branch whose ledger holds no prior row, skip the trajectory read:
triggers 1-3 and 7 each compare against a previous round, so with nothing
before this round check only triggers 4-6.

Then check the **step-back triggers**. If ANY fires, do NOT proceed to
fix-and-rerun: stop, and recommend a structural pivot instead -- a focused
independent assessment of the churning area (fresh agents, cold), a judge
panel of alternative shapes, or a narrowing (delete or defer the churning
surface, its limit stated in the spec) -- presented to the owner in prose with
options and a recommendation, together with the continuation item that
`.claude/pm/ruleset.md`, Filing and updating items, has the session offer.
Churn escalates to a different activity, never to another blind whole-branch
round.

1. The same file or area has confirmed findings in three consecutive rounds
   (two, for a diff under ~150 lines).
2. This round confirmed as many findings as the previous round's fixes closed,
   or more.
3. Reviewers propose contradictory remedies for the same hunk. A role round
   has one reviewer, so this trigger reads light rounds only.
4. The lens reviewer voted that a materially simpler shape exists. Only a
   light round holds that vote.
5. A fix you are about to order would grow the branch's diff by roughly a third
   or more.
6. The driving board issue's **Affected areas** is in context and the diff has
   spread well beyond it.
7. A confirmed finding or gating claim lands on code a previous fix round added,
   rather than on the branch's original change, in two consecutive rounds -- the
   guard is churning, not the change, and the pivot to weigh first is narrowing.
8. The next round needs the branch's second cap raise. Evaluated when a raise
   is asked for, with the step-back recorded on that raise.

## Step 3 -- Triage: decide here, dispatch the writing

For each finding: verify it if it merits verification (read the specific
hunks/files it names at the ref, not the whole diff), then decide.

A gated claim or confirmed review finding has four dispositions, not one:

1. **Fix it.**
2. **Contest it** by measuring the disputed behavior first-hand -- a verdict
   reached by reading alone is still open until a run decides it.
3. **Narrow the claim** to what is measured, recording the remainder as a limits
   line in the governing `docs/spec/` file, written on the branch in the same
   pass. That line is the whole of the narrow exit by default. A follow-on board
   item is the escalation above it, taken only when the remainder itself needs a
   runtime change, and filed as `.claude/pm/ruleset.md`, Filing and updating
   items, allows.
4. **Record it as a stated limit**: the finding is true, it stands, and what it
   costs is written into the round's dispositions ledger, and NO BOARD ITEM.
   Whether it also becomes a `docs/spec/` limits line at merge-ready is set by
   `.claude/orchestration/ruleset.md`, Review flow.

Narrowing and stating a limit are normal outcomes. A true finding whose fix would
grow the guarded surface is usually best narrowed, and one that costs nothing a
user or partner can reach is usually best stated.

**Stated limit is the DEFAULT** for a confirmed finding that changes no runtime
behavior on a user- or partner-reachable surface: an internal naming preference,
a test-only ergonomic, a support-script nicety, a shape a reviewer would write
differently. Reach past it -- to a fix, or to any sink that costs a board item --
only for a finding that reaches such a surface, for misleading text (a comment,
doc sentence, or name that says what is not so), which a later agent follows and
so is fixed, or for one you can say in a line why the branch is worse for
leaving. Absent that line, state it and move on.

- **A fix needs no permission.** Where the stated-limit default above lets a
  finding through to a fix, you do not need permission to fix something small
  and clearly right.
- **Contest by measurement before fixing for it.** A finding or refuted claim
  about an external tool's behavior that rests on reading rather than running
  is still open: reproduce the claimed behavior against the real tool first.
  The run happens in the branch's tree, so it is a spawn's to make, not yours --
  give the spawn the exact command and have it report the outcome. A first-hand
  run that contradicts the finding closes it (record the command and outcome in
  Step 4); one that confirms it makes the fix a measured one.
- **A gated role round's disposition can take a consult.** Choosing among fix,
  contest, narrow, and stated limit on a gated `security-reviewer` or
  `adversarial-verifier` round is the adjudication the model-tier rule in
  `.claude/orchestration/ruleset.md`, Models and spawns, reserves Fable for -- a one-shot,
  owner-approved consult on the choice, never a Fable fix round.
- **A fix that adds behavior gets a test.** When a fix introduces new branching
  or a new code path (error handling, a guard, a fallback), the brief orders its
  guarantees pinned with a test in the same pass. For a change that keeps two
  lists in agreement across packages, that is a test of every entry, in the first
  commit: #3350's came after its second round and found 26 disagreements.
- **A judgment-shaped product fix gets a fix review.** No later whole-branch
  round re-reviews a fix: another round exists only for the step-back
  triggers. A fix after the last review that changes `packages/` or `apps/`
  outside their `test/` trees and is judgment-shaped -- not a `haiku` exact-edit
  brief -- gets a FIX REVIEW before the PR is marked ready instead:
  `/review-round --target <branch> --base <sha>`, `<sha>` the last reviewed head
  that `node .claude/scripts/check-review-ledger-dispositions.mjs --print-base
  PRIMARY/scratch/review-rounds/<key>.jsonl` prints, a lens
  round over the fix commits' own diff, booked as a `fix-review` row and
  triaged here like any round. An exact-edit fix, or one changing only docs,
  tests or agent tooling, skips it, and the Security review line then says
  "not re-reviewed". The session declares that only for those: the Step 4
  check cannot tell an exact edit from a judgment fix.
- **A pattern in the findings gets a class sweep.** When several findings share
  one mechanism (a port dropping behavior its original had, a rename
  missing sites, a repeated idiom misused), the brief orders one focused pass
  over that class across the whole branch -- a review round samples; the sweep
  completes.
- **Every fix brief ends with a sibling sweep**: the same rule checked in the
  changed function's other branches and in the words and docs that state it. Of
  the 32 fix reviews dated 2026-12-21 and 2026-12-22, 24 led to another fix;
  #3350 had fixed who the 4003 and 4004 remedies ask, but not the 1011 remedy.
- **A second finding in one screen state gets a shape brief.** When a round
  confirms a finding in a UI state an earlier fix touched, the brief prescribes
  the state's shape rather than its next transition: which values derive at
  render from the committed input, which control is withheld while a
  precondition fails, and the tests that pin both. Derived state has no stale
  case for the next round to find.
- **Prose findings get a high bar.** Order a fix for a finding that asks for a
  comment, JSDoc, or doc paragraph only when the missing constraint is
  unrecoverable from the code, names, types, and tests AND its absence enables a
  concrete wrong edit you can name -- and prefer encoding it as a check, a test,
  or a more explicit name over prose. Reviews here have a measured many-to-one
  bias toward adding prose; do not ratchet. The same bar applies to prose you
  are tempted to add defensively while triaging: pre-empting a re-raise is not a
  reason.
- **Autonomy boundary.** Decide implementation details yourself. STOP and ask the
  owner or PM before a fix that reaches beyond this change: public API / CLI /
  config-schema, protocol or wire format, security-relevant behavior, a
  dependency, a shared convention, or the branch's scope. A fix pass that finds
  the branch further from done than its brief assumed is such a case: the brief
  has the implementer report that, and you ask before the pass grows. A #3350
  fix pass emptied a 26-answer exception list without asking. Ask in prose with
  the options and a recommendation; do NOT use the question tool.
- **Leave it** only when it is truly out of scope for this branch, not worth
  the change, or best taken as a limit per the four dispositions above
  -- narrowed, where the brief writes the limits line into the governing
  `docs/spec/` file in the same pass, or stated, where the ledger entry is the
  whole record. An unaddressed finding is recorded in the ledger and in Step 4;
  whether it also becomes a board item is `.claude/pm/ruleset.md`, Filing and
  updating items.

### Dispatching the fixes

Everything you decided to fix goes into ONE fix brief for this branch, run by
ONE `implementer` spawn -- one per branch, never one per finding, and never an
edit you make yourself: you are not in the branch's tree, and the fix that lands
there is the one the brief describes.

- Write the brief to a file under `PRIMARY/scratch/` and hand the spawn its path,
  not its text: a pasted brief is re-billed on every call the spawn makes.
- When the branch has no worktree, make one before dispatching: from the primary
  checkout, `git worktree add .claude/worktrees/<key> <branch>`. The brief then
  tells the implementer to run `bash .claude/scripts/worktree-init.sh` from that
  tree before its first edit, which is what provisions it.
- Name the tree by ABSOLUTE PATH -- "the branch's worktree at `<TREE>`". Do not
  write "your worktree" or "this worktree": those are treated as a claim of harness
  isolation, and `require-declared-worktree-isolation.mjs` blocks a spawn that
  makes one without the flag. The spawn is NOT worktree-isolated; the branch's
  tree already exists and is where its work belongs.
- Direct EVERY command in the brief to that path explicitly -- `env -C <TREE>
  <command>` or `git -C <TREE> <args>`, once per command. A single leading `cd`
  does not scope the commands after it, and `block-worktree-cd.mjs` refuses a
  `cd <TREE> && <command>` form.
- **Direct the implementer's scratch to `/tmp`**, never the branch worktree
  (`.claude/agents/implementer.md`, Discipline).
- **A small fix travels as its exact edit.** For a fix under roughly 20 lines,
  the brief contains the edit itself -- the file, the old text, the new text, and
  the test to run -- and the spawn is a `haiku` implementer applying it. Writing
  the edit out is the cheap path: the reading and the judgment already happened
  here, and re-deriving them is what a full spawn would charge for. Dispatching
  it rather than making it inline buys something else on a security surface: the
  fresh hands keep reviewer independence intact.
- **A larger fix travels as a task.** Above that, the brief states the findings,
  the constraint, and the verification, and the spawn is an implementer on the
  tier `.claude/orchestration/ruleset.md`, Models and spawns, sets for that
  brief. A branch mixing both sizes takes one spawn, tiered by its larger fix,
  with the small edits written out inside the same brief.
- The brief ends by ordering the verification and the commit: build core
  (`npm run build -w packages/core`) if the fix touched it, then the tests
  covering what the fix changed, then the pre-push checks `CLAUDE.md`,
  Writing, tooling and commits, names, once, for what the fix changed, then a
  commit to the branch -- never staging or main -- following
  `CONTRIBUTING.md`, Commit Messages (no markdown, no top-level lists, no
  self-attribution). The integration tiers are left to CI, which reruns when
  the session pushes the fix. Report what the spawn ran and what it reported.
- A fix implementer's report that names a handoff is continued the same way:
  `.claude/commands/start-issue.md`, Orchestrating.

Then record what you decided. The round's row in
`PRIMARY/scratch/review-rounds/<key>.jsonl` contains a `dispositions` entry per
confirmed cluster, gating claim, and out-of-claim finding, each written `open`
by the round that raised it. Rewrite each in place to the disposition you took:
`fixed` (with `"commit": "<sha>"`, the full sha of the commit on the branch
that holds the fix), `contested` (the disputed behavior was measured first-hand
and did not hold), `narrowed` (the limits line is on the branch), `limit`
(accepted as it stands, no board item), or `deferred` (it has a row in Step 4's
table, and a named home). A `limit`
entry has a `note` beside it -- one phrase saying what the branch is living
with -- because the entry is the whole record of that finding and an unannotated
one is treated as an entry nobody wrote down. It also states its surface, as
`.claude/commands/review-round.md`, Step 3 -- Trajectory, ledger, write, lists:
`"surface": "internal"`, or a `limitsLine` once the limit is promoted. The check
holds this only for rounds dated the limit-rule date the check's header names
or later; a limit in an earlier round stays ledger-only.

A `deferred` entry names where the finding went: a board item,
as `"board": "<board>/<itemId>"`, a held follow-up, as `"followUp": "<slug>"`
in the shape `.claude/pm/ruleset.md`, Filing and updating items, states (with
`"surface": "internal"` or a `limitsLine` beside it), or a
spec limits line on the branch, as
`"limitsLine": "docs/spec/<path>#<anchor or \"quoted phrase\">"`. A finding
with none of these is recorded as `limit` with its `note`, not `deferred`. A
follow-on line in the pull request description alone does not satisfy this:
it is invisible to every later session once the PR merges. A board item made
to give a deferral a home is filed under `.claude/pm/ruleset.md`, Filing and
updating items, like any other. An entry left `open` says nobody decided
that finding, so leave none behind -- and a round whose entries are all still
`open` is a round that was read and not triaged.

## Step 4 -- Report what you left, and readiness

**Left unaddressed.** A compact table, one row per actionable finding you did not
fix (omit the table entirely if there are none). One phrase per cell -- this is
the part you will re-read later, so keep it scannable:

| Finding | Why not fixed | Severity | Will it resurface? |

-- what the finding is, why you left it, how big it actually is, and whether it
is latent and likely to come back to bite.

**Security-review readiness.** One line: ready, or not yet and what is gating it.
The branch is ready when the diff has stabilized (trajectory converging, not
churning), no unaddressed finding touches a security-relevant surface (one
narrowed, or recorded as a stated limit, stops gating readiness once the owner
ratifies that disposition), brittle areas are shored up or independently
assessed, and CI is green on the head, read from a fresh `gh pr view`
(`.claude/orchestration/ruleset.md`, Review flow). When it is ready, say so.

**Merge-ready dispositions check.** Before reporting the branch ready to merge
and before `gh pr ready`, once the Security review line names the head, run
`gh pr view <n> --json body --jq .body | node
.claude/scripts/check-review-ledger-dispositions.mjs
PRIMARY/scratch/review-rounds/<key>.jsonl <PR head sha> --body -` against the
PR head. It refuses product commits after the last reviewed head that have
neither a fix review nor "not re-reviewed" on the line (Step 3), and it refuses a `fixed` entry whose commit is not contained in the head -- as an
ancestor, or as a commit with the same patch after a rebase -- and a `deferred`
entry that names no board item, held follow-up, or limits line the head
holds, and a `limit` entry on a reachable surface without a limits line the head holds, and
a second cap raise with no step-back record (Step 2); its header states which
older rows it skips. A refusal gates readiness: an unreviewed product fix
takes its fix review, a fix that
never reached the head goes back into a fix pass, a deferral with no home is
given one or rewritten as `limit` with a note, and a reachable limit has its
limits line written on the branch, or its entry marked `"surface": "internal"`
when nothing a user or partner reaches is limited.

**Re-attestation.** A fix committed here moves the head, so a Security review
line already attesting an earlier sha goes stale. The mechanical paths below are
the DEFAULT here, not the fallback: batch the round's open findings into one fix
pass, run the verifier
(`node .claude/scripts/verify-nonexecutable-delta.mjs <attested-sha> <head-sha>`,
`verify-additive-test-delta.mjs` where the head only added test lines, or
`verify-rebase-invariance.mjs` where the head moved by a rebase)
before scheduling anything, and re-attest once for the batch rather than once per
finding. The verdict is about the git worktree the command runs in, which the run
names in its output -- the primary checkout when the flow's own invocation calls
the script there by path, while the branch sits in its own worktree. Both shas
resolve the same from either, since linked worktrees share one object database,
so name them in full: a per-worktree ref (`HEAD`, `HEAD~n`, `ORIG_HEAD`) means a
different commit in each tree. When the verifier reports an executable delta
that the narrowing path does not cover, the head takes Step 3's fix review, or
"not re-reviewed" on the line for an exact-edit or non-product fix -- never a
fresh full round as the reflex the act of fixing triggers.

Each path is recorded on the checklist line naming both shas. A path a
checked-in verifier passed is also recorded in the branch's ledger: add to its
last row, in place like the dispositions, a `reattested` array entry
`{"route": "<route>", "from": "<attested sha>", "to": "<head sha>", "date": "<date -I>"}`,
the route being the verifier's name without `verify-` and `.mjs`
(`nonexecutable-delta`, `additive-test-delta`, or `rebase-invariance`). The
merge-ready check follows an entry whose `from` is the last reviewed head (the
sha `--print-base` prints), so the commits it re-attested need neither a fix
review nor "not re-reviewed".

- **An n/a line.** Re-run the security-scope enumeration against the new head's
  diff -- a scan, not a review round.
- **Narrowing.** A head whose diff against the attested sha only deletes guarded
  surface or strictly narrows it -- no new or changed enforcement, no new input
  reached -- is re-attested by verifying exactly that property of the diff,
  recorded as a narrowing verification. Anything added or changed voids this
  path and takes Step 3's fix-review rule.
- **No executable delta.** A head whose diff against the attested sha changes no
  executable line -- comments and markdown only -- is likewise re-attested by
  verifying exactly that property, recorded as a non-executable-delta
  verification. That property is verified mechanically or not at all, and a
  reading of the diff is never the verification: every changed source file must
  be identical at the two shas once comments are removed, compared by parsing
  each to a source file and printing it back with comments suppressed. The
  checked-in verifier does exactly that, and fails closed on any changed path it
  cannot parse. Both cheaper primitives are measured wrong and neither is to be
  reached for again -- the compiler's emit erases types along with comments, so
  a type-only edit compares identical under it, and a raw scanner has no parser
  context, so a backtick inside a comment puts it in template state and it
  reports comment-only edits as changes. A single executable line voids this
  path and takes Step 3's fix-review rule, as does a delta that only a reviewer
  could judge harmless.
- **An additive test delta.** A head whose diff against the attested sha only
  ADDS lines to test files is re-attested by verifying exactly that, recorded as
  an additive-test-delta verification. A test-only delta in general is NOT this
  path and takes Step 3's fix-review rule: a deleted assertion, a loosened expectation and a
  mock that bypasses a check each weaken a control while touching tests alone.
  What this path admits is the narrow case where every line the round read is
  still there untouched, and nothing added reaches past the statement holding
  it. Verified mechanically or not at all, by `node
  .claude/scripts/verify-additive-test-delta.mjs <attested-sha> <head-sha>`,
  which names the directories it treats as test-only and the inserted lines it
  refuses. It fails closed on a deleted or replaced line, on a path outside those
  directories, and on a change it cannot read as lines at all; a head it refuses
  takes one of the paths above or Step 3's fix-review rule.
- **A rebase that left the branch's own diff alone.** A head the branch was
  REBASED to -- its commits re-authored onto a later origin/staging, which
  leaves the attested head no ancestor of the new one -- is re-attested by
  verifying that the move changed nothing the branch itself authored: the
  branch's diff against its base holds the same paths, and each holds the same
  program at both ends -- or, in a TypeScript/JavaScript file the staging range
  also changed, the same hunks -- once comments are removed and markdown and the
  spec wording-change lists (the `.txt` files under `docs/spec/wording-changes/`
  and the legacy `docs/spec/wording-changes.txt`) are excluded.
  Verified mechanically or not at all, by `node
  .claude/scripts/verify-rebase-invariance.mjs <pre-rebase-base>
  <pre-rebase-head> <post-rebase-base> <post-rebase-head> --ledger
  PRIMARY/scratch/review-rounds/<key>.jsonl`, which runs the comparison above
  twice over exactly those paths -- once between the two bases, once between
  the two heads -- compares the branch's own hunks to a source file the staging
  range changed, and fails closed on a path it cannot read.
  Recorded as a rebase-invariance verification naming both heads. An executable
  line a conflict resolution invented or changed in a branch hunk, a staging
  change inside a branch hunk or its three lines of context, a shared file a
  claim in the ledger names (or any shared file, when a claim names no file),
  a shared YAML file, and a path the comparison
  cannot read each void it and take a full round; so does a head of any other
  shape, which the verifier refuses rather than answering about.

The rebase path does not compare the content the branch now sits on: paths
outside its own diff, and the rest of a shared file outside the branch's hunks.
CI covers that, re-running on the force-pushed head merged with the base tip.
An interaction that builds and passes is not covered, so a single executable
line inside the branch's own hunks, or a shared file a review claim
names, sends the head to a full round. Rationale, the hunk comparison, the
markdown exclusion it inherits, and the `docs/spec/` conflict that exclusion
leaves unread:
[`docs/notes/rebase-reattestation.md`](../../docs/notes/rebase-reattestation.md).

When origin/staging has moved under a branch, bring the branch forward by
REBASING and re-attest it by the rebase path above, not by a base sync: the
rebase-invariance verification costs no round, and a base sync costs a full
standing-contract role round. A round runs after such a rebase only when that
verifier refuses the move, and it is then the standing-contract round described
below, run at the rebased head. Record the verification in the branch's ledger
as above, a `rebase-invariance` entry from the last reviewed head that `node
.claude/scripts/check-review-ledger-dispositions.mjs --print-base
PRIMARY/scratch/review-rounds/<key>.jsonl` prints to the commit the rebase made
from it, not from the pre-rebase tip; when
a not-re-reviewed commit sits on top of it, verify the reviewed head's own
rebase separately. Then re-record the fix commits the rebase re-authored: `node
.claude/scripts/check-review-ledger-dispositions.mjs --remap
PRIMARY/scratch/review-rounds/<key>.jsonl` followed by the same four shas the
verifier took. It rewrites each `fixed` entry's `commit` in place to the commit
the rebase made from it, paired by author, author date, and message, so a fix
whose hunk a conflict resolution edited -- and whose patch therefore no longer
matches -- still passes the merge-ready check.
It is not a round and counts against no budget. Nothing enforces this route: it
is held here, by the session, and the ledger entry is its record.

A head moved by a BASE SYNC -- a merge commit whose first parent is the attested
sha and whose second parent is on origin/staging -- is outside every path above.
The attested-to-head diff contains the whole merged staging range, so the verifier
answers for what that range touched rather than for the merge, and a conflict
resolution is branch-authored change no round has read. What it reports across
one is measured rather than asserted here:
`.claude/scripts/verify-nonexecutable-delta.test.mjs` builds real base-sync
merges and pins each verdict -- a staging range that moved code VIOLATES, so does
a line a conflict resolution invents over a range that did not, and a range that
is itself only comments and markdown HOLDS. That last verdict says only that the
merged range happened to be quiet, so the route does not branch on it: a base
sync takes a round whatever the verifier reports. Re-run the branch's standing
refutation contract in full at the merge head
(`/review-round --role <role> --claims <file> --target <branch>`). The standing
contract is the union of the claims the branch's role rounds have run -- each
ledger row records its claims verbatim, so the union survives a lost claims
file -- and never the last row's delta subset.
No verdict applies across the merge -- a claim's truth is not a function of
its recorded subject file, the ledger does not record the file set a claim
ranges over, and the merge composes the branch with content no round has read --
while re-verifying a claim that held costs little inside the one round that must
run anyway. The round reads the effective diff at the merge head, so the
resolution delta is inside what it reads. It counts against the branch's round
budget like any other round; only the owner, or an orchestrating session the owner has
delegated budgets to, raises a spent cap (when it delivers value, stepping back on a
repeat hotspot and before a second raise, Step 2), recorded in the ledger's
`capRaises`. The checklist line then attests the merge head citing that round. An n/a
line keeps its own path above -- the enumeration re-runs against the merged
head's diff the same way -- and a head moved by anything other than that merge
shape is not a base sync: a rebase takes its own path above, and any other
shape takes the rules as already written.

## Step 5 -- Clean up

Delete `PRIMARY/scratch/review-rounds/<key>.findings.md`. Leave the rest of
`PRIMARY/scratch/review-rounds/` in place -- it is the cross-round trajectory
ledger, and it is keyed per branch so another branch's triage is untouched.
