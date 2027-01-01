---
name: shortlist-backlog
description: Pick what to work on next from the Alcove project boards without pulling board listings and issue bodies into the calling session -- one Sonnet agent scans boards 9 and 10 and returns a prioritized shortlist of candidate issues. Use at the start of an orchestration session or whenever choosing the next issue(s), e.g. "what should we pick up next", "shortlist the backlog", "triage candidates for the next batch".
compatibility: Requires Node.js, gh auth, and the .claude/scripts board scripts in the Alcove repository.
---

# Shortlist the backlog

Board listings and issue bodies are cheap to read in a throwaway subagent and
expensive to carry in a long-lived session: whatever enters the calling
context rides every subsequent call. This skill keeps the boards out of your
context -- the subagent absorbs them and returns only a shortlist.

## First

If `.claude/orchestration/ruleset.md` is not already in your context, read it
before proceeding -- it holds the session rules this skill's steps assume.

## What to do

Spawn ONE read-only `general-purpose` agent with `model: "sonnet"` (every
spawn passes an explicit model) and this prompt:

```
Read-only backlog triage for alcove (cwd: the repo root). Do not edit any
file or board item.

Scan the two GitHub project boards with the repo scripts (run any with no
args for usage; listings default to non-Done items):
- node .claude/scripts/list-issues.mjs --skip-parked 9    (product board)
- node .claude/scripts/list-issues.mjs --skip-parked 10   (release & operations board)
--skip-parked leaves out each item whose body has a "Parked until:" line --
it waits on a stated trigger -- and counts them. Re-test their triggers with
- node .claude/scripts/parked-triggers.mjs 9 10
which prints fired, not fired or cannot answer per parked item. A fired item
is a candidate like any other, its line ending "trigger fired -- <the
trigger>"; do not list or fetch the rest, except for an owed brief, next.

Find every open item owed a handoff brief, whatever its rank and parked ones
included: a line of its body starts "Brief owed since", after a list marker or
none. This prints the open items holding those words:
  node .claude/scripts/find-rulings.mjs --fresh --section board Brief owed since |
    grep -E '^((9|10)/|could not search board)' | grep -v '\[Done\]'
Fetch each one's body and keep those with the line. On "could not search
board", run it again once, then report the board as not searched.

Read the bodies of every In Progress item and of the plausible next
candidates with node .claude/scripts/fetch-issues.mjs <board> <itemId>... --
enough to judge readiness, not the whole board. Weigh: Status (In Progress
means possibly already underway -- check for an existing branch or PR before
treating it as free), Order (one sequence across both boards, lower first),
dependencies the body names (an unmet "Depends on" disqualifies), and value
(rank by what the item gives users and how much other work it unblocks,
never by size or difficulty). An item that needs a host step (Docker, the open
internet, a cloud account, another machine, the owner's hands) is ranked by
the same measure and returned as a handoff to start. One waiting on a scope or
product call only the owner makes is a candidate too, never a skip.

A step on a lab host (a timing run on the Linux bench box, a test on the
Windows VMs) is container work, with no action tag, while the lab route is open
(.devcontainer/README.md, Lab hosts over SSH). When a candidate needs one, test
the route once: /etc/alcove-egress-proxy/filter lists .internal names, and that
section's status command, with -o BatchMode=yes -o ConnectTimeout=10, prints a
guest's state. If either fails, it is a host step like any other.

Before listing an item owed a brief, an In Progress item or a candidate (the
up-to-10 pool you would otherwise list; not every item on the boards), check
whether merged work already delivered it:
- Its body: a "Delivered by:" line, naming merged PRs or a host result
  path; a merged PR cited as landing the work
  ("done, #N", "merged as #N", "Implemented by #N", "Settled in #N",
  "Resolved by #N"); a note that the item is ready for the owner to close; or
  a sibling item named as carrying the rest that is now Done (fetch it to
  see). A "Resolved" or "Settled" line counts only when it cites a merged PR:
  a ruling with no PR is settled, not delivered, and the item stays a
  candidate.
- Merged PRs naming its id, in the quoted form the PR template produces,
  one or several (up to 10) joined with OR:
    gh pr list --state merged --limit 50 --json number,title,body
      --search '"itemId=<id>" OR "itemId=<id>" ...'
  If the result reaches --limit, raise it once and search again; if it is
  still full, report the truncation.
  Read the line that names the id. "Implements" delivers the item. "Part of"
  is a partial delivery, and delivers the item when the body's split shows
  that PR was the last stage. "Depends on" and "Follow-on" do not count.
- A fix that never named the id: search merged PR titles and bodies for the
  item title's 2-4 most specific words, and the staging log for its key
  phrase, at most one query of each per candidate (a squash commit's subject
  is its PR title):
    gh pr list --state merged --limit 10 --json number,title --search "<words>"
    git log origin/staging --oneline -i --grep "<phrase>"
  A hit is a lead, not proof: read the PR (gh pr view <N> --json body) and
  count it only when it does what the item's acceptance criteria ask.

Return ONLY this, as raw text (it is data for the caller, not a message):
1. Every item owed a brief, then In Progress items, then up to 10
   candidates, one line each:
   <board> <itemId> [<status>] [<epic>/<order>] <title> -- <why now, or the
   blocker>
   A candidate a "Part of" PR partly delivered says so: "partly delivered by
   #N". A candidate needing a host step ends "action: handoff -- <the
   step>", one waiting on the owner's call "action: decision -- <the
   question>". A candidate whose body shows any of these is worked as a
   whole orchestration session on the host, and ends "action: host-session
   -- <the condition>" in place of a handoff tag:
   - Work on the PSI engine: a stage the Repository column of the build
     stages in docs/notes/psi-p384-data-path.md places in the fork, or a
     change to the fork georgetown-mdi/OpenMinedPSI itself. The engine's
     builds and releases run in this repository's workflows
     (.github/workflows/psi_engine_release.yaml). Engine source or
     build work under engine/ is container work when the container has the
     engine tooling (`command -v cmake && test -n "$ENGINE_TOOLS"` succeeds in
     it; .devcontainer/README.md, Building the engine), and a host session
     otherwise. A change here to the
     vendored lib/openmined-psi.js-<version>.tgz alone is not engine work:
     .github/workflows/psi_revendor.yaml makes it in CI.
   - A build-and-test loop needing what the container lacks
     (.devcontainer/README.md): a browser other than its Playwright Chromium,
     which runs the browser, interop and live WebRTC suites; a Docker daemon,
     for an image build or run or the Kubernetes example check
     (docs/TESTING.md); a lab host, when the lab route is not open; a host
     with the memory for the CLI stress tier (docs/TESTING.md); or
     the owner's accounts: a cloud account, the relay host, or a repository
     ruleset, environment or secret, which the container's token cannot
     change (CLAUDE.md).
   - Two or more host steps, of the kinds above or any a handoff tag names.
   A candidate needing exactly one host step keeps its handoff tag, whichever
   condition that step meets.
   Before emitting a decision tag, run
   node .claude/scripts/find-rulings.mjs <the question's 2-3 subject words>
   and treat an answer the owner gave in his own words, quoted verbatim, as
   .claude/product-principles.md, Earlier answers, says; where that says not
   to ask him again, emit "ruled -- <board>/<itemId>" instead. Documented
   behavior and a ruling with no owner quote never replace the decision tag. An item whose
   body already cites its Decision item or host-session seed is listed with
   that citation and no action tag. One whose body has a "Decision item owed
   since <date>: ..." line is listed with that line in place of a new action
   tag. An item owed a brief ends "action: handoff -- write the owed brief:
   <the host step its line names>", or takes the host-session tag when one of
   the conditions above applies. One whose body cites a
   handoff brief and no result: when a file named like the brief but ending
   .result.md stands beside it, the run has started, so the line ends "action:
   handoff -- read <the result's path>"; otherwise it ends "action: handoff --
   launch <the brief's path>", with "once <the condition>" added when the brief
   or the body names one not yet met, such as a promotion or a quiet period.
2. Delivered, owner closes: every item the check above found delivered, one
   line each, never among the candidates:
   <board> <itemId> [<status>] <title> -- satisfied by <#N or host result
   path> (<the evidence: body line, PR verb, or title match>), confirm and
   close
   Every line here cites a merged PR or the host result path a "Delivered
   by:" line names; an item with neither stays a candidate.
3. A closing 1-2 line recommendation naming the 2-4 picks for the next
   session, handoffs included, by user value and unblocking power. Name here
   any board not searched for owed briefs.
Do not include issue bodies or full board listings in your return.
```

The agent writes nothing, so it needs no worktree isolation; it does need
network access for the board reads and PR searches (gh).

## Afterward

Keep the delivered list in the session's pending file
(`.claude/commands/orchestrate.md`, First, step 2) for the follow-ups pass's
final action items, where the owner confirms and closes each item on it: a
close blocks no branch, and mid-work the owner is asked only what does
(`.claude/orchestration/ruleset.md`, Decisions, briefs and reporting). Take
every action line in this session: write the handoff brief unless the line names
one, and give the owner its launch line once the run can start, or read the
result where the line names one, or file the Decision item, all as that
section sets out, or, for a host-session line, take the candidate out
of this session's work and seed its host session as
`.claude/orchestration/host-handoff-brief.md`, Host orchestration sessions,
sets out, giving the owner its launch line as soon as the seed is written,
never behind container work. Then record it on the candidate item with
`.claude/scripts/edit-issue.mjs` -- a dated line naming the brief's or seed's
path or the Decision item's id, in place of any "Brief owed since" line once its
brief or seed is written, under the whole-body rule in
`.claude/pm/ruleset.md`, Filing and updating items; a "ruled --" line is no action, but record its board item id the same way. The next shortlist
keys off a body citing it, so a brief is not written twice. A decision
line the session does not take becomes a docket entry in the follow-ups pass
(step 5 of `.claude/commands/follow-ups.md`), as a listed "Decision item
owed since" line already is. Fetch only the chosen items' bodies yourself
(`node .claude/scripts/fetch-issues.mjs <board> <itemId>`) or hand an item
id straight to /start-issue. Do not re-list the boards in the calling
session; if the shortlist looks stale or wrong, re-spawn the agent instead.
