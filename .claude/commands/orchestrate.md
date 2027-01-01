---
name: orchestrate
description: Start or resume an orchestration session -- load the session rules and the newest continuation brief, then enter the state the brief records, by default working the backlog on boards 9 and 10, until the owner names another state.
---

    /orchestrate [the day's notes]

The owner's standing instruction for an orchestration session, less what the ruleset and the other commands already state.
The same command resumes the session after a compaction the owner runs by hand and starts the next one after a `/clear`:
the resume message is this command, never a continuation brief's path handed to the owner.
An automatic compaction needs no resume message: the session carries on from the brief, as `.claude/orchestration/ruleset.md`, Session lifecycle, sets out.

## The day's notes

$ARGUMENTS

The text above is the owner's note for the session -- a parked pull request, the session model, anything unusual; an empty line means none.
Add it to the continuation brief's owner notes, never replacing what is there, so a resume that omits it keeps it.
## First

1. Read `.claude/orchestration/ruleset.md`.
2. When a continuation brief exists, read this session's own: the one a day's note or the compaction reminder in the context names, or else the newest:
   the line `ls -t scratch | grep -m1 '^continuation-.*\.md$'` prints in the primary checkout, newest by modification time.
   A brief whose first line begins `Closed out`, as the follow-ups pass leaves it, is history: start from the board, and keep this session's brief in a new file.
   Any other brief is this session's own, resumed after a compaction or a `/clear`: keep it, and enter the state it records, as that state's command sets out; with none recorded, the state is Working.
   A new brief is `scratch/continuation-<date -I>.md`, with the next letter added (`b`, `c`) when that name is taken.
   The session keeps three files under `scratch/`, the two beside the brief taking its date and letter:
   - The brief is a state document, rewritten in place when anything in it changes and never appended to as a timeline:
     the state; the owner's notes still in force, in his words; each branch in flight on one entry, cut to one line or deleted when it merges; the background tasks, the `watch-prs.mjs` watch named by its `--list` file, never by its task id, so neither re-arming it nor adding a pull request rewrites anything; the queue and the next step; and the paths of the other two files and of each docket's rulings file.
     It shrinks as work lands.
   - `session-log-<date -I>.md` is append-only, for history no resume needs: what landed, what was tried, what an agent reported.
     No resume reads it; the docket and the follow-ups pass search it with `grep` when they need history.
     Its name must not begin `continuation-`, or the line above would pick it as the brief.
   - `pending-<date -I>.md` collects what waits for the follow-ups pass, which reads it whole: each answer and ruling the owner gives outside a docket, verbatim, potential follow-ups, and the shortlist's delivered list.
3. Run `node .claude/scripts/assessment-signals.mjs`.
   Each failing workflow or open alert no board item covers (`.claude/pm/ruleset.md`, Checking for duplicates) goes in the pending file as a potential follow-up; a due review day or retro goes in your report to the owner, who starts it on the host.
4. When the session starts from the board, run the `shortlist-backlog` skill, and before any new work write each handoff brief it lists as owed and give the owner its launch line, as that skill's Afterward sets out.
5. If you have questions before you start, ask them now and wait for the answers.

## The work

- Orchestrate the backlog on boards 9 and 10: items in Backlog or Todo, never the Decision column.
  That column is the owner's ruling queue, and its items are never yours to implement or settle.
- Pick items that deliver value to users and the product and that can be developed at once without interfering with each other.
  Do not avoid hard work, above all work that unblocks other streams.
- Work autonomously, using your discretion.
  Delegate the writing: implementation and every fix, /assess-review's triage edits included, go to `implementer` spawns with self-contained briefs, each passing the model the tier test in `.claude/orchestration/ruleset.md`, Models and spawns, sets, and you edit nothing on any branch.
  Delegate the reading: exploration of an issue's surface goes to a spawn that returns a compact digest, so your own context holds diff stats, `fetch-issues.mjs` output and agent reports, and stays free for planning, decisions and analysis.
- The owner delegates the task and review budgets to you: raise one when the raise delivers value to users or the product, recorded as `.claude/commands/assess-review.md`, Step 2, sets out.
- In the dev container, a candidate the shortlist tags `action: host-session` leaves this session's work:
  seed its host session in the same session and give the owner the launch line as soon as the seed is written, never behind container work, and held only while he is unavailable, as Pings sets out (`.claude/orchestration/host-handoff-brief.md`, Host orchestration sessions).
- A single step that needs resources outside the container -- Docker, the open internet -- is a handoff to start, not a question to ask:
  write its brief when the step comes up and give the owner the launch line as soon as the run can start, held only while he is unavailable, as Pings sets out.
  A step on a lab host is the session's own while the lab route is open (`.claude/orchestration/host-handoff-brief.md`).
- The rest -- working on as pull requests merge and across compactions, parking decisions, and the docket and follow-ups only on the owner's trigger -- is `.claude/orchestration/ruleset.md`, Session lifecycle.

## Pings

The owner, 2026-12-17: "I'd like it if agents could notify me if they needed my input for a blocker, if a host-handoff was ready, or if Fable use needed to be authorized."

- Call `PushNotification` once for each question that blocks a branch in flight and once for each host launch line, naming the branch or the brief, just before the final message that states it in full.
- Ping him the same way at the keyboard and on Remote Control: he rarely has this session's terminal in front.
  The owner, 2026-12-17: "I often switch back and forth periodically and see if it needs me, so pinging me when I'm needed might be helpful."
- He is unavailable only when he says that word: "I'll literally say "unavailable" when I mean it, from here on out." Silence does not count.
  Record it in the continuation brief's owner notes, with a line for each blocking question and launch line held. Until his next message, send no ping, hold each blocking question and launch line, and go on with other work; then present what was held first and delete the note and those lines.
  The owner, the same day: "things should hold until I'm available."
- The ping never replaces the final message: the tool skips it while the owner is at the terminal, and a skipped ping is not sent again.
- A Fable spawn takes no call: its approval is a permission prompt, which Claude Code notifies him of itself.
  While he is unavailable, hold the spawn as well: the prompt would stop the session until he answers.
- Nothing else is pinged: not progress, a finished branch, or a decision parked for the docket.
- Only the orchestrating session pings. A spawned agent returns its blocker to its caller.
