---
name: follow-ups
description: The session's last step -- decide its potential follow-ups with a PM consult, then do the board work in one pass -- filings, updates, the rulings and their consequences -- then housekeeping, close the continuation brief, and state any final action item only the owner can take.
---

The owner's instruction this command stands for:

> For any potential follow-ups, form your own opinions on whether or not they
> should be filed, balancing their potential benefit to users and the product
> as a whole against their implementation and opportunity costs. Then consult
> with a PM. If you both agree, have the issues filed, ensuring that they
> receive an appropriate epic and implementation order. If any others issues
> are affected by a filing or work done in this session, ensure that they are
> properly updated. Try to do all of the board work in a single pass. Include
> consequences of decisions from the decision docket. After that is done, do
> any relevant housekeeping and state if there are any final action items that
> are not open questions carried on future project issues.

The owner revised the epic part on 2026-12-25, choosing the option that makes
an epic optional on filing: "Option 2 is fine."

## First

If `.claude/orchestration/ruleset.md` is not already in your context, read it
before proceeding -- it holds the session rules this command's steps assume.

## Steps

Run only when the owner invokes this command; never start the board pass
unasked. Keep this pass in messages of its own, apart from any docket item.
It is the session's last step: the board alone holds the state afterwards.

1. If any branch is still in flight, wind down first as
   `.claude/commands/wind-down.md` does, without its readiness report and final
   hold.
2. Read the session's pending file whole, and each docket's rulings file the
   continuation brief names (`.claude/commands/orchestrate.md`, First, step
   2); search the session log with `grep` only for the history a line needs.
   List every open thread the session turned up -- each potential follow-up
   in the pending file, PR bodies, review dispositions and agent reports, each
   confirmed review finding not fixed on a branch, each parked Decision item,
   each run still under way -- so none is left in prose alone. Each confirmed finding not
   fixed on a branch joins the potential follow-ups, and so does each
   shortlist candidate the continuation brief records as not taken: each is
   a board item already, so step 5 weighs it for an update, never a filing. For each potential follow-up,
   form your own opinion on whether to
   file it, weighing its benefit to users and the product against its
   implementation and opportunity costs, as `.claude/product-principles.md`
   sets out.
3. Consult the PM once over the whole list, through a `project-manager` spawn
   that holds the list, your opinion on each, the consequences of the docket's
   rulings, and the owner's instruction above quoted verbatim, with the
   paragraph under it on the 2026-12-25 revision. The quoted
   instruction is the owner's delegation for the batch: relayed verbatim in
   the spawn prompt, it licenses filing every item you and the PM agree on
   (`.claude/pm/ruleset.md`, Filing and updating items).
4. File only what you and the PM both agree on, each with an
   implementation order, and an epic where one clearly fits
   (`.claude/pm/ruleset.md`, Epic and order). Write every held follow-up's
   outcome on its line in the pending file, and for one a ledger entry names
   by slug, also in that entry, as the PM ruleset's Filing and updating items
   states. Raise a disagreement with the owner rather
   than settling it. One side conceding on evidence the other verified in the
   repository is agreement, not a disagreement to raise. A PM question that
   blocks nothing is carried in the filed item's Open questions and named in
   the report, never put to the owner mid-pass.
5. In the same pass, update every open item that a filing, the session's work,
   or a ruling affects, and write onto its item each ruling the session
   recorded -- the docket's in its rulings file, and each answer the owner
   gave mid-work in the pending file -- in
   its verbatim text with its consequences, a revised ruling with its
   revision, each body written under the `edit-issue.mjs --body-file`
   whole-body rule in `.claude/pm/ruleset.md`, Filing and updating items. A
   shortlist decision line the session did not take is written on its item as a
   dated line, "Decision item owed since <date>: write, schedule or drop.",
   keeping the date of such a line already there, and listed in the report as a
   docket entry for the next session. A handoff brief not yet written is written
   here, its path put on the item in place of any "Brief owed since" line and,
   when the run can start, its launch line in the report.
6. Do the relevant housekeeping: retire each finished worktree and each local
   branch the ruleset lets go, named or `worktree-agent-*`, as its Worktrees
   and checkouts section allows, and stop each watcher or background process
   the session started. Then read the merges and closes watchers logged
   without waking the session, in the file `.claude/scripts/watch-prs.mjs`'s
   header names (`scratch/watch-prs.logged`), take the `merged` step of the
   ruleset's Review flow for each `merged` line, and delete the file.
   Last, clean up `scratch/`. It keeps `review-rounds/`, every file a board
   item, a tracked file or the research index cites by path or bare filename,
   the current and previous sessions' files, and each hand-off with no result.
   In the primary checkout, run `node .claude/scripts/list-scratch-leftovers.mjs
   scratch research`, whose header states the whole rule, open the largest
   entries it lists, and take out any only copy of a measurement or a result.
   Put the rest, as literal paths, in `scratch/cleanup-list-<date -I>.txt` for
   step 8's report, and only what the owner approves is deleted.
7. Run `node .claude/scripts/close-session.mjs <the continuation brief>`, which
   makes its first line `Closed out <date -I>: the board alone holds the
   state.`, so the next `/orchestrate` starts from the board. It refuses while
   an open item its log or pending file names has a "Brief owed since" line:
   write that brief as step 5 says, then run it again.
   The session log and the pending file stay as they are.
8. Report in a few lines what was filed and updated. For each run still under
   way, print one sentence the owner can give a new session to watch it and
   act on its result. State the final action items: only what the owner alone
   can take and no board item carries, each with the one line the ruleset
   requires on why the session cannot; with none, say so in one line. Also
   list the delivered items the pending file lists, which the owner
   confirms and closes.
