# Review day: the user-journey audit

Agent testers run one journey scenario on staging in two browser sessions, cold and guided, keeping confusion logs, and an agent re-checks the journey list when the guides or screens changed; problems that recur or are critical, and journeys with no support, become Decision items the owner reads first.

The audit is the last phase of the review day, run by the review day's session from `.claude/commands/review-day.md`, Step 7, on the Fridays without a retro, and never per pull request (owner ruling, 2026-10-30).
It also runs alone, by `/review-day --reproduce <id>`, to reproduce a pain-point intake.
Agents are the testers: no human usability session is run, and no partner is asked to test.

## First

1. Run in a Claude Code session on the host, the owner's machine, from the repository root.
   The dev container can run Step 1's smoke too, with the browser config under Step 1, Browser CLI (measured 2026-12-23; no trial testers were run there).
   Its committed egress allowlists name neither `staging.alcoveproject.org` nor `signal.data-bridge.org`, so both answer only where the host's `.env` adds them to `ALCOVE_EGRESS_EXTRA_HOSTS`.
   A container session hands the day to the host with a hand-off brief (`.claude/orchestration/host-handoff-brief.md`) whose step is `/review-day` (or `/review-day --reproduce <id>` for a pain-point intake) and whose result file is the day's summary.
2. Choose the day's scenario `S`, a directory under `.claude/audit/` holding a `journey.md`.
   A scenario's last run is the newest `scratch/audit-days/*/summary.md` with trial rows that names it; one naming no scenario ran `paired-web-exchange`.
   Run `git fetch origin staging` first.
   Take a scenario never run first; else one whose trigger paths (its `journey.md`, Trigger paths) changed between its last run's tested commit and `origin/staging`; else the one run longest ago. Among several, take the one run longest ago.
   Read `S/journey.md`: the journey, what is planted, the correct outcome and the critical errors. No tester sees it.

The day's directory `D` is `scratch/audit-days/<date -I>/`, gitignored and host-local; every artifact below goes under it.

## Step 1 -- Preconditions

Record each result in `D/preconditions.md`.
At the first that fails, write `D/summary.md` naming it, and stop.

- **Timeout command.** `command -v timeout gtimeout`. The testers' mail waits need one; on macOS it is `gtimeout`, from Homebrew coreutils.
- **Browser CLI.** `npx --yes @playwright/cli@0.1.23 --version` prints `0.1.23`.
  The tool is pinned and run by npx, never added to a `package.json`: it enters no lockfile and no shipped artifact, so the new-dependency steps of `CONTRIBUTING.md`, Dependency Policy, do not apply.
  It is Apache-2.0, and neither it nor the `playwright` and `playwright-core` releases it pins exactly declares an install script (read from the registry 2026-11-02), so it runs under the repository's `strict-allow-scripts` (`docs/spec/THIRD_PARTY_CODE.md`, The install-script policy (`allowScripts`)).
  A version change edits this file and `.claude/agents/journey-tester.md` together.
  In the dev container, each directory the CLI runs from needs its own `.playwright/cli.config.json` (a parent's is not read; measured 2026-12-23):
  `{"browser": {"browserName": "chromium", "launchOptions": {"executablePath": "/ms-playwright/chromium-1259/chrome-linux-arm64/chrome", "args": ["--disable-features=WebRtcHideLocalIpsWithMdns"]}}}`
  The path follows the image's Chromium revision and architecture; without `args` the two browsers do not connect.
- **Staging.** `curl -sS -o /dev/null -w '%{http_code}\n' https://staging.alcoveproject.org/` prints `200`.
  The target is staging, never production (`docs/DEPLOYMENT.md` names both).
- **Coordination server.** `curl -sS -m 10 https://signal.data-bridge.org/api/health` prints `ready`.
- **Staging head.** `git fetch origin staging`, then record `git rev-parse origin/staging`.
  The deploy's footer reads `Commit <short sha>`; the smoke records it, and that commit is the one the day tests.
- **Smoke.** Spawn one `general-purpose` agent with `model: "sonnet"` and the smoke below as its brief; it writes `D/smoke.md`.

The smoke, run with the same CLI, session `smoke-a` in `D/smoke/a/` and session `smoke-b` in `D/smoke/b/`, so one `results.csv` never overwrites the other:

1. In the dev container, first write the `.playwright/cli.config.json` that `.claude/review-day/audit.md`, Step 1, Browser CLI, gives into `D/smoke/a/` and `D/smoke/b/`. `open https://staging.alcoveproject.org/` in `smoke-a`. If no browser starts, run `install-browser` for the one the error names and record it. Record the footer's `Commit` text.
2. Isolation: `localstorage-set audit-probe 1` in `smoke-a`, then `open` the site in `smoke-b` and `localstorage-get audit-probe` there. Expected: no value.
3. In `smoke-a`, follow `site/guides/web-invite.md`, Practice with sample data, its "In a different browser" path: download the partner CSV, create the invitation, and write the invitation link from the page into `D/smoke/link.txt`, recording how it was read and its length.
4. In `smoke-b`, open the link, `upload` the downloaded partner CSV by absolute path, accept, and start.
5. Expected: "Exchange complete - 41 matched records" in both sessions. Record where each download landed.
6. Close both sessions, and report every step that went otherwise than written here.

A smoke that read the link only by `eval`, the clipboard, or another command the tester definition forbids is a failed precondition: the testers could not pass the real link.

## Step 2 -- The trial matrix

- **A pain-point intake** (its form: `.claude/pm/ruleset.md`, Filing and updating items), when `--reproduce` names one: fetch it (`node .claude/scripts/fetch-issues.mjs 9 <id>`) and run one reproduction trial, `repro`, first, in the cold form. Add to the card of the party the person was a goal sentence saying what the person was trying, never a step. It reproduces when a confusion log or report stops at the same screen on the same text as the intake.
- **Cold**: `cold-1`, `cold-2`, `cold-3`.
- **Guided**: `guided-1`, `guided-2`, `guided-3`.
- A trial row is a summary table row whose first cell is a trial id (`repro`, `cold-1`); a day that stopped at a precondition has none.
- **Step-down.** When the two latest earlier summaries of `S` with trial rows each found no problem, run one trial per form, until a commit on staging since the tested commit of the last day that ran `S` changes one of its trigger paths, which restores three.

Run one trial at a time, or two at once: four testers is the writing-spawn cap of `.claude/orchestration/ruleset.md`, Models and spawns.

## Step 3 -- Running a trial

`T` is `D/<trial>/`.

1. Make `T/inviter/`, `T/acceptor/` and `T/mail/`. Copy each role's card, as `card.md`, and its CSV from `S` into its role directory, as `S/journey.md`, Files, lists.
2. Spawn both testers in one message, in the background, each `subagent_type: "journey-tester"` (its definition pins Opus). The prompt is this and nothing more -- no step, hint or term, since the card is the tester's whole brief:

   ```
   Role: <inviter | acceptor>. Form: <cold | guided>.
   Trial directory: <absolute T>. Role directory: <absolute T>/<role>.
   Browser session: <date>-<trial>-<role>. Site: https://staging.alcoveproject.org/
   Timeout command: <timeout | gtimeout>.
   Your partner starts at the same time.
   ```

   The guided form adds two lines, naming the role's guides from `S/journey.md`, Guides:

   ```
   Guide: <each of the role's guides as <repo>/site/guides/<name>, joined by "and">.
   Read them before you start and follow them; they name the production site, so use the site above.
   Where a guide holds an `<!--@include: ...-->` line, read the region it names from that file in its place.
   ```
3. The invitation's lifetime and the inviter page's 10-minute wait are the app's own: the session never shortens, extends or pauses them, and never relays anything between the testers.
4. When both have reported, run `npx --yes @playwright/cli@0.1.23 list` and close any of the trial's sessions still open.
5. Write each tester's final report to its `<role dir>/report.md`, then `T/outcome.md`: pass or fail against the correct outcome, and each critical error with the file that shows it, checked as `S/journey.md`, How the session checks a trial, sets out.

## Step 4 -- Problems

- Group the day's confusion lines by screen and by what was unclear, in `D/problems-grouping.md`.
- A problem is a group seen in two or more trials, or a critical error seen once. One remark in one trial is not a problem and changes nothing.
- A group in which every tester made the correct choice is not a problem unless its lines show they made it only in spite of extreme confusion (owner, 2026-11-02: "For future audits, if all auditors make the correct choice we should not change something unles they show that they only did so in spite of extreme confusion.").
- Class each problem by the forms it appeared in: in cold trials and not guided ones, a discoverability finding (the guide has what the screen lacks); in both, a defect; in guided trials only, a guide finding.
- Disclosure copy is protected: the text telling a party what is sent, matched, received or consented to -- the terms review, the consent statement, the column-use options, the "What you will share" bar, the result and record screens. A problem against it goes to the owner as a finding, stating the confusion and its evidence, and never proposes or makes a wording change.

## Step 5 -- Routing

Each problem becomes one item on board 9, where end-user behavior and user docs go (`.claude/pm/ruleset.md`, Project routing), which the owner reads before any agent works from it.

- Check first: `node .claude/scripts/list-issues.mjs --all 9` for an item already covering it, which gets this day's evidence added to its body instead (read in full first, as `.claude/pm/ruleset.md`, Filing and updating items, says), and `node .claude/scripts/find-rulings.mjs <2-3 subject words>`. A ruling or documented behavior that bears on a problem is context cited on the item, never a reason not to file it or to keep the current behavior (owner, 2026-11-02: "Ooh, I don't like 'already answered by a ruling or documented behavior.' Often our 'rulings' and 'documented behavior' is out-of-line - agent written and also excessive.").
- File it as a draft (`gh project item-create 9`, the same section), then set Status to Decision with `node .claude/scripts/edit-issue.mjs 9 <PVTI_id> --status "Decision"`. The Decision column is the owner's ruling queue, and no session works an item there (`.claude/commands/orchestrate.md`, The work), so the item is a question -- work it as filed, rescope it, or decline it -- and the same section lets a Decision item be filed at once rather than at the follow-ups pass.
- The body is the PM ruleset's Light tier, with this as its first line:
  `Owner reads first: an audit-day finding; no agent works from this item until the owner rules on it and moves it out of Decision.`
  It holds the problem in one sentence, its class, the trials, the costliest confusion line of each quoted (`D/problems-grouping.md` holds every line, and the body names it), the tested commit, and the artifacts' host path. A disclosure-copy problem adds: `Disclosure copy: the owner decides any wording change; no agent edits the copy from this item.`
- Every problem item also carries: `A fix simplifies first: remove or shorten copy, fields and steps before adding any (owner, 2026-11-02: "Agents tend to error the side of being excessively wordy. Whatever we do in response, it should also try to simplify as much as possible.").`
- Epic: the audit findings epic once the owner ratifies one; until then, none.
- A pain-point intake the day reproduced is now a problem: add the reproduction to its item, which stays in Decision.

## Step 6 -- The journey check

`.claude/audit/journeys.md` lists the user journeys and their coverage, with the commit it was checked at and its watched paths.
The last check is the newest `scratch/audit-days/*/journeys-check.md`, whose first line names the commit it read; with none, it is the list's own commit.
Run the check when `git log --oneline <the last check's commit>..<the tested commit> -- <the watched paths>` prints a line; otherwise the summary says it did not run.

- Spawn one `general-purpose` agent with `model: "opus"`. Its brief: re-check every row of `journeys.md` against the guides, the web app's screens and the CLI's commands, read at the tested commit through `git show <sha>:<path>`, and add the journeys a user would attempt that it lacks. It writes `D/journeys-check.md`, opening `Checked at commit: <the tested commit>.`, then each row out of date, and each journey `unsupported`, each with its evidence (`path:line` or the guide's words).
- Each `unsupported` journey is a problem of its own class, `unsupported`, routed as Step 5 routes problems, but grouped: one Decision item per application, listing its journeys with their evidence. A row out of date is named in that application's item, filed for it when the application has no unsupported journey.
- A journey or row an earlier day's `journeys-check.md` already reported is not filed again: its item exists.
- The day writes the board and `scratch/`, never the tree: the list is corrected by the pull request that works the item.

## Step 7 -- The summary

Write `D/summary.md` and end by printing its path:

- the scenario `S`, the tested commit, from the footer, and `origin/staging` at the start;
- one row per trial: trial id, form, model, outcome, critical errors, confusion-line count;
- each problem: class, the trials it appeared in, and its board item;
- the journey check: whether it ran, each row out of date, and each application's item;
- the count of problems, and the trials per form the next run of `S` takes under the step-down rule;
- the subagent spend the task notifications reported.

Leave `D` in place: the items cite it.
