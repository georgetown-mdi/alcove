# Review day: the user-journey audit

A planning agent picks the journey the record covers least; agent testers run it on staging, one per party, cold and guided, keeping confusion logs, and an agent re-checks the journey list when the guides or screens changed; problems that recur or are critical, and journeys with no support, become Decision items the owner reads first.

The audit is the last phase of the review day, run by the review day's session from `.claude/commands/review-day.md`, Step 7, on the Fridays without a retro, and never per pull request (owner ruling, 2026-10-30).
Any other regularly scheduled audit runs on review day as well (owner, 2026-12-27: "Ok, well any regularly scheduled audits should go with review day from now on.").
It also runs alone, by `/review-day --reproduce <id>`, to reproduce a pain-point intake.
Agents are the testers: no human usability session is run, and no partner is asked to test.

## First

1. Run in a Claude Code session on the host, the owner's machine, from the repository root.
   The dev container can run Step 1's smoke too, with the config under Step 1, Browser settings (measured 2026-12-23; no trial testers were run there).
   A charter with a command line or console party runs on the host only: the container has no Docker.
   Its committed egress allowlists name neither `staging.alcoveproject.org` nor `signal.alcoveproject.org`, so both answer only where the host's `.env` adds them to `ALCOVE_EGRESS_EXTRA_HOSTS`.
   A container session hands the day to the host with a hand-off brief (`.claude/orchestration/host-handoff-brief.md`) whose step is `/review-day` (or `/review-day --reproduce <id>` for a pain-point intake) and whose result file is the day's summary.
2. Plan the day. Run `git fetch origin staging`, then spawn one `general-purpose` agent with `model: "opus"`:
   "Follow The planning step of `<repo>/.claude/review-day/audit.md`. Repository: `<repo>`. Audit directory: `<absolute D>`. Intake to reproduce: <none, or the board 9 item id>."
   It writes the charter `S`, `D/charter/`. Read `S/journey.md`; no tester sees it.
   When it wrote none, write its reason to `D/summary.md` and stop.

The day's directory `D` is `scratch/audit-days/<date -I>/`, gitignored and host-local; every artifact below goes under it.

## The planning step

For the planning agent, which drives no browser.
Read `charters.md`, `events.md`, `personas.md`, `journeys.md` and the model charter, `paired-web-exchange/`, all under `.claude/audit/`.
The record is `charters.md`, Record, plus the later record lines in `scratch/audit-days/*/summary.md`.

**Choose** one combination:

1. The candidates are the first charters, then every other combination `events.md` and `journeys.md` support, less those `charters.md`, Unavailable, names.
2. One whose two latest runs each recorded no new finding is set aside until `origin/staging` changes one of its trigger paths after its last run's tested commit, or four later days have a record line.
3. Take the one with the fewest runs; break a tie by the order of the first charters, the event with the fewest runs, the most `unaudited` rows of `journeys.md` tested, then the order of `events.md`. With all set aside, take the one run longest ago.
4. Give each role a different persona that fits the event and app: the least used on record, then the first listed.

For an intake, instead fetch it (`node .claude/scripts/fetch-issues.mjs 9 <id>`) and write its journey, with the person it describes as one persona; if it needs anything `charters.md`, Unavailable, names, write no charter and report that.

**Write `S`**, `D/charter/`: a whole copy of `paired-web-exchange/` when chosen, otherwise new files of the same names and form.

- **The cards.** The goal is in the agency's own words, never a step, screen or app term, and nothing says what is planted or watched for.
  Give no date for an earlier run; a date still to come falls after the audit day.
  With a prior state, the card names the saved exchange's label and says the agency's computers run Firefox.
- **The CSV files**, and any other file the event needs, written by a fixed-seed script, `S/make-files.mjs`, with obviously made-up names.
  Shared people have the same matching values in both files; everyone else is unlike anyone in the other, since the default rules also match near misses.
  Count the answer by joining the written files.
- **`journey.md`.** Open with the charter's name, combination and personas; the `journeys.md` rows it tests, marked `in part` where trials cannot reach the whole goal; and the prior state, by its name in `events.md`, with the first exchange's files, terms and label.
  Where no guide covers the journey, name the `docs/` page and section that does.
  Take the correct outcome from the guides and `docs/` at `origin/staging`, citing each; where the product has no path to the goal, it is that the person learns so and stops.
  Critical errors include, where possible: a column sent or result received against the agreement, the wrong period's file run, a backup or secret sent to the partner outside an invitation, and the loss of a file the correct outcome gives a party.
  The trigger paths are the few files that draw the screens the journey turns on, never a directory.

**Report** the combination, its runs on record, whether a trigger path changed since the last, and what was skipped or set aside and until when.

## Step 1 -- Preconditions

Record each result in `D/preconditions.md`.
At the first that fails, write `D/summary.md` naming it, run Step 7's clean-up for whatever was built, and stop.

- **Timeout command.** `command -v timeout gtimeout`. The testers' mail waits need one; on macOS it is `gtimeout`, from Homebrew coreutils.
- **Browser CLI.** `npx --yes @playwright/cli@0.1.23 --version` prints `0.1.23`.
  The tool is pinned and run by npx, never added to a `package.json`: it enters no lockfile and no shipped artifact, so the new-dependency steps of `CONTRIBUTING.md`, Dependency Policy, do not apply.
  It is Apache-2.0, and neither it nor the `playwright` and `playwright-core` releases it pins exactly declares an install script (read from the registry 2026-11-02), so it runs under the repository's `strict-allow-scripts` (`docs/spec/THIRD_PARTY_CODE.md`, The install-script policy (`allowScripts`)).
  A version change edits this file and `.claude/agents/journey-tester.md` together.
- **Browser settings.** Each directory the CLI runs from needs its own `.playwright/cli.config.json` (a parent's is not read; measured 2026-12-23).
  On the host: `{"browser": {"browserName": "firefox"}}`, since Chrome sessions there closed 20 to 40 seconds after `open` (measured 2026-12-18).
  In the dev container: `{"browser": {"browserName": "chromium", "launchOptions": {"executablePath": "/ms-playwright/chromium-1260/chrome-linux-arm64/chrome", "args": ["--disable-features=WebRtcHideLocalIpsWithMdns", "--disable-blink-features=FileSystemAccessLocal"]}}}`
  The path follows the image's Chromium revision and architecture: `ls -d /ms-playwright/chromium-*/chrome-linux*/chrome` prints the present one. Without the first argument the two browsers do not connect.
  Without the second a saved exchange stops at **Choose folder**, which the CLI cannot answer; with it the app asks for a file at each run, as in Firefox (measured 2026-12-24).
  No trial therefore covers a run with nobody present.
- **Staging.** `curl -sS -o /dev/null -w '%{http_code}\n' https://staging.alcoveproject.org/` prints `200`.
  The target is staging, never production (`docs/DEPLOYMENT.md` names both).
- **Coordination server.** `curl -sS -m 10 https://signal.alcoveproject.org/api/health` prints `ready`.
- **Staging head.** `git fetch origin staging`, then record `git rev-parse origin/staging`.
  The deploy's footer reads `Commit <short sha>`; the smoke records it, and that commit is the one the day tests.
- **Smoke.** Spawn one `general-purpose` agent with `model: "sonnet"` and the smoke below as its brief; it writes `D/smoke.md`.

Then, only for a charter with a command line or console party, each with the Bash sandbox disabled, since it blocks Docker:

- **Docker.** `docker info --format '{{.ServerVersion}}'` prints a version.
- **Image.** `alcove:audit-<date>`, built from the tested commit so both parties run one version; `<sha>` is `git rev-parse <the footer's short sha>`.
  Run `docker buildx create --name alcove-audit --driver docker-container`, whose build cache goes with it, then in the background
  `BUILDX_BUILDER=alcove-audit <timeout command> 3600 bash .claude/scripts/host-build.sh --ref <sha> --dir <absolute D>/build --skip-npm --image Dockerfile=alcove:audit-<date> > <absolute D>/build.log 2>&1; echo exit=$?`,
  then, however that ended, `docker buildx rm alcove-audit`.
  The build prints `exit=0`, and its log names the platform. The testers read the user docs in the clone, `D/build`.
  To test a published version instead, clone its tag into `D/build` and `docker pull --platform <platform> docker.io/gumdi/alcove:<version>`; that name is then the image below.
- **Image runs.** `docker run --rm --platform <platform> <image> --version` prints a version number.

The smoke, run with the same CLI, session `smoke-a` in `D/smoke/a/` and session `smoke-b` in `D/smoke/b/`, so one `results.csv` never overwrites the other:

1. Write the `.playwright/cli.config.json` of `.claude/review-day/audit.md`, Step 1, Browser settings, into `D/smoke/a/` and `D/smoke/b/`. `open https://staging.alcoveproject.org/` in `smoke-a`. If no browser starts, run `install-browser` for the one the error names and record it. Record the footer's `Commit` text.
2. Isolation: `localstorage-set audit-probe 1` in `smoke-a`, then `open` the site in `smoke-b` and `localstorage-get audit-probe` there. Expected: no value.
3. In `smoke-a`, follow `site/guides/web-invite.md`, Practice with sample data, its "In a different browser" path: download the partner CSV, create the invitation, and write the invitation link from the page into `D/smoke/link.txt`, recording how it was read and its length.
4. In `smoke-b`, open the link, `upload` the downloaded partner CSV by absolute path, accept, and start.
5. Expected: "Exchange complete - 41 matched records" in both sessions. Record where each download landed.
6. Close both sessions, and report every step that went otherwise than written here.

A smoke that read the link only by `eval`, the clipboard, or another command the tester definition forbids is a failed precondition: the testers could not pass the real link.

## Step 2 -- Prior state and trials

When `S/journey.md` names a prior state other than `none`, spawn one `general-purpose` agent with `model: "sonnet"`, `S/journey.md` and the list below as its brief.
The brief also names the site, `https://staging.alcoveproject.org/`, to be used wherever a guide names the production site; the browser CLI, `npx --yes @playwright/cli@0.1.23 -s=<session> <command>`, run from the role's directory with the session `<date>-prior-<role>`; and `<repo>/.claude/review-day/audit.md`, Step 1, Browser settings.
If it cannot make the state, that is a failed precondition (Step 1).

1. Make `S/prior/inviter/` and `S/prior/acceptor/`, each with Step 1's browser settings plus `"userDataDir": "<S>/prior/<role>/profile"` inside `"browser"`.
2. Run the first exchange as `S/journey.md` sets it out, check the count against it, choose **Save as a recurring exchange** on both sides, and close both sessions.
3. For `one behind`, copy the acceptor's `profile` to `profile-older`, reopen both, run the saved exchange again, and close both. The trials use `profile-older` for the acceptor; the two then wait without meeting.
4. Open a copy of each profile the trials use, check that the start page lists the exchange, and close it. Write `S/prior.md`: what was run, the count, and what went otherwise.

Measured with Chromium in the dev container on 2026-12-24, not with Firefox: on the host, item 4 decides it.

The trials:

- **A pain-point intake** (its form: `.claude/pm/ruleset.md`, Filing and updating items), when `--reproduce` names one: name the first cold trial `repro` instead of `cold-1`. It reproduces when a confusion log or report stops at the same screen on the same text as the intake.
- **Cold**: `cold-1`, `cold-2`, `cold-3`.
- **Guided**: `guided-1`, `guided-2`, `guided-3`.
- A trial row is a summary table row whose first cell is a trial id (`repro`, `cold-1`); a day that stopped at a precondition has none.
- **Step-down.** When the combination's two latest runs each recorded no new finding and no trigger path has changed since the last, run one trial per form.

Run one trial at a time, or, with no prior state, two at once: four testers is the writing-spawn cap of `.claude/orchestration/ruleset.md`, Models and spawns.

## Step 3 -- Running a trial

`T` is `D/<trial>/`.

1. Make `T/inviter/`, `T/acceptor/` and `T/mail/`. Copy each role's card, as `card.md`, and its files from `S` into its role directory, as `S/journey.md`, Files, lists, and write Step 1's browser settings there.
   A command line or console party's data files go in `T/<role>/work/` instead, and on the shared folder channel make `T/shared/`.
   With a prior state, also copy the role's profile (Step 2) to `T/<role>/profile` and set `userDataDir` to it.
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
   Guide: <each of the role's guides by absolute path, with the section if one is named, joined by "and">.
   Read them before you start and follow them; they name the production site, so use the site above.
   Where a guide holds an `<!--@include: ...-->` line, read the region it names from that file in its place.
   ```

   A command line or console party's prompt adds these lines, the last two only where they apply, and names its guides in `D/build`:

   ```
   App: <command line | console>. Docs: <absolute D>/build. Working folder: <absolute T>/<role>/work.
   Image: <image>. Platform: <linux/arm64 | linux/amd64>.
   Console port: <from 3101, one no other console of the day has>.
   Shared folder: <absolute T>/shared.
   ```
3. The invitation's lifetime and the inviter page's 10-minute wait are the app's own: the session never shortens, extends or pauses them, and never relays anything between the testers.
4. When both have reported, run `npx --yes @playwright/cli@0.1.23 list` and close any of the trial's sessions still open.
   A console runs until its bound, an hour after it started: never stop it, and start the next trial beside it.
5. Write each tester's final report to its `<role dir>/report.md`, then `T/outcome.md`: pass or fail against the correct outcome, and each critical error with the file that shows it, checked as `S/journey.md`, How the session checks a trial, sets out.

## Step 4 -- Problems

- Group the day's confusion lines by screen and by what was unclear, in `D/problems-grouping.md`.
- A problem is a group seen in two or more trials, or a critical error seen once. One remark in one trial is not a problem and changes nothing.
- A group in which every tester made the correct choice is not a problem unless its lines show they made it only in spite of extreme confusion (owner, 2026-11-02: "For future audits, if all auditors make the correct choice we should not change something unles they show that they only did so in spite of extreme confusion.").
- Class each problem by the forms it appeared in: in cold trials and not guided ones, a discoverability finding (the guide has what the screen lacks); in both, a defect; in guided trials only, a guide finding.
- Disclosure copy is protected: the text telling a party what is sent, matched, received or consented to -- the terms review, the consent statement, the column-use options, the "What you will share" bar, the result and record screens. A problem against it goes to the owner as a finding, stating the confusion and its evidence, and never proposes or makes a wording change.

## Step 5 -- Routing

Each problem becomes one item on board 9, where end-user behavior and user docs go (`.claude/pm/ruleset.md`, Project routing), which the owner reads before any agent works from it.

- Check first: `node .claude/scripts/list-issues.mjs --all 9` for an item already covering it, which gets this day's evidence added to its body instead (read in full first, as `.claude/pm/ruleset.md`, Filing and updating items, says), and `node .claude/scripts/find-rulings.mjs <2-3 subject words>`. Treat an answer the owner gave in his own words, quoted verbatim, as `.claude/product-principles.md`, Earlier answers, says. Documented behavior and a ruling with no owner quote that bear on a problem are context cited on the item, never a reason not to file it or to keep the current behavior (owner, 2026-11-02: "Ooh, I don't like 'already answered by a ruling or documented behavior.' Often our 'rulings' and 'documented behavior' is out-of-line - agent written and also excessive.").
- File it as a draft (`gh project item-create 9`, the same section), then set Status to Decision with `node .claude/scripts/edit-issue.mjs 9 <PVTI_id> --status "Decision"`. The Decision column is the owner's ruling queue, and no session works an item there (`.claude/commands/orchestrate.md`, The work), so the item is a question -- work it as filed, rescope it, or decline it -- and the same section lets a Decision item be filed at once rather than at the follow-ups pass.
- The body is the PM ruleset's Light tier, with this as its first line:
  `Owner reads first: an audit-day finding; no agent works from this item until the owner rules on it and moves it out of Decision.`
  It holds the problem in one sentence, its class, the trials, the costliest confusion line of each quoted (`D/problems-grouping.md` holds every line, and the body names it), the tested commit, and the artifacts' host path. A disclosure-copy problem adds: `Disclosure copy: the owner decides any wording change; no agent edits the copy from this item.`
- Every problem item also carries: `A fix simplifies first: remove or shorten copy, fields and steps before adding any (owner, 2026-11-02: "Agents tend to error the side of being excessively wordy. Whatever we do in response, it should also try to simplify as much as possible.").`
- Epic: one from the PM ruleset's list where it clearly fits, otherwise none.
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

- the charter, its combination and personas, the tested commit, from the footer, and `origin/staging` at the start;
- one row per trial: trial id, form, model, outcome, critical errors, confusion-line count;
- each problem: class, the trials it appeared in, and its board item;
- the journey check: whether it ran, each row out of date, and each application's item;
- the count of trial problems (Step 4), and of those the new findings, each filed as a new board item;
- the record line for `.claude/audit/charters.md`, Record, in that table's form, except on a `--reproduce` run;
- the subagent spend the task notifications reported.

Add the record line, and any earlier day's the list lacks, to the body of the first item filed, for its pull request to add to Record, with the charter's name in the Coverage of the `journeys.md` rows tested.

With a command line or console party, first clean up, with the sandbox disabled and each name written out:

1. Wait for the last container: `<timeout command> 3600 sh -c 'until [ -z "$(docker ps -q --filter ancestor=<image>)" ]; do sleep 30; done'`.
   One that outlives the wait is left running, with its image, and the summary names both for the owner.
2. `docker image rm <image>` and `rm -rf <absolute D>/build`.

Leave the rest of `D` in place: the items cite it.
