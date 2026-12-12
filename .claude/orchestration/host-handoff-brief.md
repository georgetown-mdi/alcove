# Host hand-off brief template

A hand-off brief moves steps the dev container cannot take -- ones that need Docker, the open internet, a cloud account, another machine, or the owner's hands -- to a Claude Code session on the host. That session reads `CLAUDE.md` but not `.claude/orchestration/ruleset.md`, so everything it works under travels in the brief. Work that needs a whole host session rather than steps is seeded as Host orchestration sessions, below, sets out.

A hand-off asks the owner for as little as it can. The owner's part is the launch and the few steps only his hands can take -- a sign-in, a password, a physical click -- and the host session or a script does everything else. A brief whose owner part is more than a few actions is redesigned before it goes out.

To write one: copy the Template below into `scratch/handoffs/<YYYY-MM-DD>-<slug>.md`, fill every `<...>`, and keep every section, writing "none" where one does not apply. Copy the Contract and the Host rules unchanged. Check it with `bash .claude/scripts/host-handoff.sh --check scratch/handoffs/<YYYY-MM-DD>-<slug>.md`, then give the owner only the launch line in its For the owner section. A worktree-isolated agent cannot write `scratch/`: it writes the brief under `/tmp` and its caller copies it in.

Filling it (the commands a step copies, and the traps of the host build, are under Recipes below):

- Owner actions. The Owner actions section lists every action the owner takes during the run, one numbered line each, and each line names why only he can take it; it says "none" when the run needs nothing from him. The launch and the closing /exit are not listed. A command that needs interactive input (prompts) runs in a separate terminal, not at the session prompt with `!`, which gives no interactive terminal. A step the host session can take itself -- running a command, reading its output, copying a file, cleaning up -- is not an owner action: it is a step the session runs. Past the bound, the brief is redesigned so a script or the host session does the work; where the work must run in a session only the owner can reach, such as his desktop on a VM, his one action is to start a driver there -- a Claude Code session he signs in to, or a scheduled task -- that takes the steps.
- Owner action bound. `host-handoff.sh --check` refuses a brief whose Owner actions section lists more than 5 actions, printing the count and the bound. 5 is a working value, chosen arbitrarily until the owner sets one, and raised when he asks (`OWNER_ACTION_BOUND` in the script). The check counts only the actions the brief lists: a host session that asks the owner for more mid-run is not caught by it, and the Contract forbids that.
- Paths. `<repo>` is the host folder the dev container mounts at `/workspace`. Every path the host session uses is relative to `<repo>` or absolute on the host (`~/...`, `mktemp -d`); never `/workspace/...`, which exists only in the container. The orchestrator reads the same result file at `/workspace/scratch/handoffs/...`.
- Model and effort. The host command, `.claude/scripts/host-handoff.sh`, starts the session on the model the Brief's Model line names in backticks, at the effort its Effort line names in backticks (low, medium, high, xhigh, or max). Keep `claude-sonnet-5-5` at `high` effort unless the run needs another, and say why.
- Build. A step needing built code or an image runs `.claude/scripts/host-build.sh` (its `--help` lists the options) rather than hand-listed `npm run build` commands: the CLI runs only once every workspace it depends on is built, in order, and the script holds that order. A branch the container has not pushed is fetched from the host checkout with `--from "$PWD"`, run from `<repo>`. Two traps are under Recipes, Host builds.
- Commit check. A brief that builds or installs a branch names the branch and the full sha it was written for on its Commit line, and Step 0 checks them with `.claude/scripts/host-commit-check.sh` (its `--help` lists the options) rather than a hand-written ancestor check or a ref variable defaulting to the branch. The check's `--help` gives what it accepts: a branch tip that is the briefed commit, a descendant, or a rebase of the same change, and, once the branch is gone from origin, `main` read in the same run. It refuses `main` holding none of the briefed change, which waits for a promotion (Changes on main), and `main` where later commits changed some of the same lines, which needs the hand-off re-briefed at a `main` commit. `--merged-ref staging` reads `staging` instead, for a change that need not be on `main`; a brief naming `main` itself gets the branch check alone. Its second-to-last line, `REF=<ref> TIP=<sha>`, gives the Build line's `--ref`. A branch the container has not pushed takes `--from "$PWD"`, as for Build.
- Changes on main. A hand-off that needs a change on `main` -- the relay host installs `main` -- runs only after the owner promotes staging to main, which he does not do during orchestration. Until then the orchestrator keeps the brief for a session after the promotion rather than handing it out. When the commit check refuses because `main` does not hold the change yet, the run stops with nothing changed, and the brief waits for that session.
- Credentials. Name each account a step uses and its identity check, run first: `AWS_PROFILE=<profile> aws sts get-caller-identity` for AWS, `gh auth status` for GitHub, the tool's own check otherwise. Session credentials expire, so the check comes before the work rather than at its first failure.
- Live values. The brief asserts no state that can change before the run -- a token's permissions, a deploy run in flight, a branch's distance from `main`, a unit's state on the relay host. Step 0 reads each with a command and records it, the value the steps assume being that line's Expected, so a difference stops the run before its first change. A GitHub token's scopes are in `gh auth status`; runs in flight in `gh run list --workflow <file> --branch <branch> --limit 3 --json databaseId,status,headSha`; a branch's distance under Branch installs. A permission no read shows -- a Cloudflare token's, for which `/user/tokens/verify` says only `active` -- is written as the refusal the step would get and how the step resumes once the owner fixes it.
- Reused steps. A brief that copies steps from an earlier brief first reads that run's result file: its Harness repairs and Frictions observed name the commands it corrected and the assumptions it found wrong, and the copy takes the corrected form.
- Platform. Name the `linux/<arch>` every image is built and run for, and put `--platform` on every `docker build` and `docker run`: the owner's shell has exported `DOCKER_DEFAULT_PLATFORM=linux/amd64` on an arm64 Mac.
- Long commands. Write each as the bounded form the Host rules give, with the timeout sized to the step.
- Times. Every time the brief shows the owner -- its "For the owner" section and any message the host session sends him -- is in US Eastern time, never UTC. UTC stays only in commands and machine settings.
- Relay host. A brief that acts on the relay host holds its maintenance lock for the whole run, so no daily job runs beside it (`infra/relay/README.md`, The daily schedule); Recipes, Relay host lock, gives the steps.
- Serving units. A step that stops or restarts a serving unit on the relay host -- the relay, its 443 front, the broker, the broker's TLS front, coturn -- names the units that stop with it and starts each again (`infra/relay/README.md`, OS updates, and `infra/broker/README.md`, How a change reaches the units, name them), then ends with a health gate: `systemctl is-active --quiet <unit>` for each named unit, one unit per check, and each public port they serve answering, as `infra/broker/install.sh` checks the broker and its front. A failed gate runs the Recovery before anything else. Starting only the broker again left its TLS front stopped and port 8443 down.
- Branch installs. A step that installs a branch on the relay host states the branch's distance from `main`, read in Step 0: `gh api repos/georgetown-mdi/alcove/compare/main...<sha> --jq '[.status, .ahead_by, .behind_by] | @tsv'`, or, for a branch only the host checkout has, `git rev-list --left-right --count origin/main...<sha>` there, which prints the behind count first. An install from a branch behind `main` undoes on that host every `main` commit the branch lacks: the brief names those commits and why the install is still wanted, or the step stops when the branch is behind.
- Build variables. A step that sets a repository variable a build reads, right after a merge, first waits for the deploy run that merge started to finish -- it built before the variable existed, and a run in progress cannot be re-run -- then re-runs it with `gh run rerun <id>` and waits on the re-run as Recipes, Workflow runs, says.
- Clone edits. A step that changes a file in a clone (`~/alcove-<slug>`) gives the change as a command -- `perl -pi -e 's/<old>/<new>/' <file>`, the same on macOS and Linux, where `sed -i` differs -- followed by `git -C <clone> diff` to record it. The host session's `block-primary-checkout-writes` hook refuses the Edit and Write tools in any checkout but the one it started in.
- SSM waits. A wait loop that polls a host over SSM bounds each call (`timeout <seconds>` on the `aws ssm` command): an unbounded SSM check blocks for the whole outage, so it measures none.
- Steps. Each step gives the exact command, then `Expected:` (what output means it worked) and `Record:` (the values the result file needs). A step the owner performs is one action, named by its number when it has one, with the exact names and values and what he should see after it.
- Third-party consoles. A step in a third-party console (a registrar, a cloud provider, an app store) is written only after its writer reads that console's current interface in its published docs and names the page read. The dev container is firewalled from most docs: a step its writer cannot check says it is unverified, and the host session, which can read the docs, checks it before sending it to the owner.
- UI labels. A step that names a label on a screen -- a button, a menu item, a field -- quotes it from the source at the commit the target serves (production: `origin/main`'s `apps/web`; a release: its tag), and the session checks each label against that source before handing the brief out.
- Offline steps. A step that takes the host offline -- turning off its network, for example -- is handed out only in a quiet period, with nothing in flight in the container: the orchestrator keeps the brief until then rather than handing it out. The owner, 2026-12-03: "This may surprise you, but a handoff that requires turning off the internet is going to have to wait for a quiet period."

## Host orchestration sessions

A candidate the shortlist tags `action: host-session` (`.claude/skills/shortlist-backlog/SKILL.md`) is worked by a whole orchestration session on the host, under `.claude/orchestration/ruleset.md`, not by hand-off steps under the Contract: the Template below does not apply.

- Seed. The container session writes the host session's continuation brief, `scratch/continuation-<date -I><letter>.md` with the next free letter (`.claude/commands/orchestrate.md`, First), in the shape that command gives a brief. It opens by naming itself the host session's brief for the scope below only, and names the container session's log and pending file, which the host session never reads, writes or enters, and its own log and pending file, with its date and letter. The host session reads and writes no other continuation brief: a compaction resumes a session into the brief it last read or wrote (`.claude/hooks/remind-after-compaction.mjs`).
- Scope. The board items by id, with the `fetch-issues.mjs` line for each; the deliverable and its final state (for a fork pull request: reviewed, CI green, marked ready for the owner); and that the session takes no other item and then winds down.
- Why the host. The shortlist's condition, with the repository file or the container measurement behind it.
- Context. The plan, any implementer brief to reuse and what changes for the host, the review tier, and the owner's notes in force on the scope, verbatim. Paths are relative to the checkout, as Filling it, Paths, says.
- Launch. The owner runs `/orchestrate` in his checkout on the host with a day's note naming the seed as the session's own and stating its scope. The container session gives him that line in the turn's final message as soon as the seed is written, records the seed's path on the item, and then writes one line for it in its own brief, so its own brief, not the seed, is the last it wrote when a compaction comes.

## Recipes

A brief copies the recipe for each topic its steps touch.

- Host builds. `host-build.sh --skip-npm` needs at least one `--image`: alone it exits 2 with `--skip-npm with no --image leaves nothing to build.`, so a step that builds only an image passes both. On Docker 29.9.2, once one platform of an image has been pulled by its index digest, `docker run` or `docker pull` with `--platform` for a second platform of `<image>@<index digest>` fails with `cannot overwrite digest`; a step that runs a second platform names that platform's own manifest digest from the index (`<image>@<platform digest>`) instead.
- Relay host lock. The first host step of a brief that acts on the relay host takes the maintenance lock through SSM in a transient unit bounded by the run's total timeout in seconds, waiting up to 10 minutes for a running job, and checks it is held (`sleep` starts only once `flock` has the lock). The lock lives in `/run/alcove-maintenance`, a root-only directory the install scripts create from `infra/tmpfiles.d/alcove-maintenance.conf`; on a host the install has not reached, the step first runs `install -d -m 700 -o root -g root /run/alcove-maintenance`:
  `systemd-run --unit=alcove-handoff-lock --collect -p RuntimeMaxSec=<seconds> /usr/bin/flock -w 600 /run/alcove-maintenance/lock /usr/bin/sleep infinity`
  `timeout 610 sh -c 'until pgrep -x -P "$(systemctl show -p MainPID --value alcove-handoff-lock.service)" sleep; do sleep 5; done' >/dev/null; echo held=$?`
  Expected: `held=0`. Anything else: release it, write the result file (nothing changed) and stop. The last host step, and the Recovery, release it: `systemctl stop alcove-handoff-lock.service`. While it is held, a daily job's unit started by hand waits on it and then fails, so run that job's command directly instead.
- Workflow runs. A step that dispatches a workflow waits on a run id that did not exist before the dispatch: right after `gh workflow run`, `gh run list --limit 1` still returns the previous, completed run, which makes a wait on it exit early. Record the newest run's id first (`gh run list --workflow <file> --branch <branch> --limit 1 --json databaseId --jq '.[0].databaseId'`), dispatch, then wait for another id: `timeout 300 sh -c 'until gh run list --workflow <file> --branch <branch> --limit 1 --json databaseId --jq ".[0].databaseId" | grep -vxq <earlier id>; do sleep 5; done'`. Wait on the new id with `timeout <seconds> gh run watch <id> --exit-status > <log> 2>&1; echo exit=$?`, which returns once its `status` is `completed`, and only then read its `conclusion`: before that it is empty, or `null` from a jq path that finds no run, and neither is a result. A re-run keeps its run id, so the wait on it first waits for the run's `attempt` (`gh run view <id> --json attempt --jq .attempt`) to go up.
- WebSocket probes. A probe of a WebSocket upgrade is `curl -sS -m 5 -D - -o /dev/null --http1.1 -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' <url>; echo exit=$?`, read from the status line it dumps (`HTTP/1.1 101 Switching Protocols`), exit 28 expected: after the `101` the relay keeps the socket open and curl never returns, so a `-w '%{http_code}'` form prints nothing before its timeout.
- Browser capture. A step that reads a browser's WebRTC connections uses `.claude/scripts/webrtc-capture.mjs` (its `--help` gives the owner's steps) and describes no browser screen: `chrome://webrtc-internals` keeps no closed connection, and a page's screens have differed from a brief's description of them. The owner pastes the code `snippet` prints into the page's console before starting the exchange; the page downloads a capture file when its connections end, and `read-capture` summarizes it -- servers, a timeline of states, candidates and errors, and the selected pair. For Firefox's own connection log, the owner saves about:webrtc with its sections expanded and `read-about-webrtc` reads the saved page.
- Browser UDP block. Chrome 155's UDP-block flag did not block UDP, so a step that needs a browser without UDP applies a firewall rule or a container block, or gathers relay-only on one browser (`snippet --relay-only`). A step that applies a real block also records where the relay-only connection's time goes (allocation, DTLS, data channel), which the capture's timeline shows: the run measured 12 s relay-only against 1.7 s direct.
- Relay test key. A brief that needs a relay test key enrolls it at the project registrar over HTTPS without a token (`POST /exchanges/<id>` with `"maxAgeDays": null`; the row lapses after 70 minutes) and stays under the limits for one client address: 20 enrollments per 600 s and 70 unlapsed rows (`docs/spec/RELAY_REGISTRAR.md`, Enrollment without a token). The test id does not start with `alcove-verify-`: that prefix is reserved and a token-free enrollment of it is refused 400. It never registers a test key through SSM: piping the key into an interactive SSM session fails with EOF.

## Template

````markdown
# Host hand-off: <what this settles, in a few words>

Agent-written, a proposal until the owner ratifies it. Read `CLAUDE.md` first; your rules are in the Contract and Host rules below.

## For the owner

1. On <the Mac | ...>, in your alcove checkout -- the folder the dev container mounts at `/workspace` -- run `bash .claude/scripts/host-handoff.sh scratch/handoffs/<YYYY-MM-DD>-<slug>.md`.
2. <"It asks you, one at a time, for the <N> actions under Owner actions below." | "It needs nothing from you.">
3. It is done when it says `Hand-off done`; close it with /exit. The dev container session reads the result itself.

## Owner actions

<"none", or one numbered line per action only the owner's hands can take during the run, each naming why only he can, for example `1. Sign in to Claude Code on the Windows VM -- the account's password is his alone.`>

## Contract

- Execute only. Carry out the steps below as written; do not re-plan, review, or widen them. Repair a defect in the brief's own harness -- a script, path, flag, or fixture -- yourself, record what you changed in the result file, and continue. Stop and write back only on a product defect or a result outside the brief's question -- never to ask the owner.
- No report. Do not summarize the work in the conversation.
- Write the result file named below: for each step, what ran and its outcome, and any value the orchestrator needs. The orchestrator reads that file; the owner does not carry context back.
- End state. However the run ends -- its last step, a stop on a product defect, a failed check -- run the Clean up step, then write the result file in one write, as the last action: the orchestrator is waiting on that file and reads it as soon as it appears. Then send the one line `Hand-off done: <result file path>` and nothing more.
- Ask the owner only for the actions Owner actions lists and those the Host rules name. Send each one per message, naming its number when it has one and what he should see after it, and wait for him to finish it before the next; an action with several parts goes one part per message the same way. Take every other step yourself.
- Never use the question tool (AskUserQuestion). Anything the owner must answer goes in prose, one step at a time.

## Host rules

- Paths. Run from the alcove checkout (`<repo>` below). Every path here is relative to it or absolute on this machine; a `/workspace/...` path is the dev container's view of `<repo>` -- read it as `<repo>/...`.
- Git. Never run `git worktree`, `git checkout`, `git switch` or `git stash` in `<repo>`: it shares `.git` with the dev container, and a host-side worktree command prunes the container's worktree entries. Build from a fresh clone with `.claude/scripts/host-build.sh`.
- Shell. Your Bash tool runs zsh: an unquoted `$var` does not split into words and an unmatched glob is an error. Put any command longer than one line in a file starting `#!/usr/bin/env bash` and run it with `bash <file>`; quote every variable. Shell variables do not survive between tool calls, so each command sets what it uses.
- Deletions. Name each path you delete literally, never as a command's result: no variable, `$(...)`, or path read from a file, so the owner can read what he approves: `rm -rf ~/alcove-<slug>`, not `rm -rf "$DIR"`. A git worktree in a clone of your own goes by `git worktree remove <literal path>`; in `<repo>`, see Git.
- Clones. Change a file in a clone with a command, never the Edit or Write tool, which the repository's checkout-write hook refuses outside `<repo>`; record the change with `git -C <clone> diff`.
- Long commands. In a background command every command that runs opens with `timeout <seconds>`, apart from a leading `cd <dir>` and a trailing or piped `echo` or read-only `tail`/`grep` that does not follow a file, with no lone `&`, heredoc, `$(...)` or backtick outside single quotes: `timeout 900 <command> > <log> 2>&1; echo exit=$?`. A wait loop sits inside `timeout <seconds> sh -c '...'`. The repository's hook refuses other forms (`.claude/hooks/block-sleep-poll.mjs`). macOS has `timeout` only from Homebrew coreutils, named `gtimeout`; with neither, run the command in the foreground or start a container with `docker run -d` and wait on it with `docker wait`.
- Credentials. Run each identity check in the Brief before the first step that uses that account. When one fails on an AWS profile that signs in through IAM Identity Center (it has an `sso_session`), run `aws sso login --profile <profile>` in the background yourself, in the Long commands form with `timeout 300`, tell the owner in one message that a browser sign-in awaits his approval, with any sign-in URL or code the command prints, and re-run the check once the command exits 0; if it exits non-zero or times out, treat it as a failed check (End state). For any other account, ask the owner in one message to refresh that profile's credentials, naming it, and re-run the check once he says it is done. Select an AWS profile with `AWS_PROFILE=<profile>` on the command, not a `--profile` kept in a variable.
- Auto-mode denials. Stay in auto mode. When it denies a command a step needs, pause and ask the owner in one message to approve that command by hand, naming it, then go on. On 2026-10-26 the auto-mode classifier refused an owner-approved tofu apply and a relay SSM run.
- Docker. Pass `--platform <platform from the Brief>` on every `docker build` and `docker run`, whatever `DOCKER_DEFAULT_PLATFORM` says.
- Unverified console steps. Before sending the owner a step marked unverified in a third-party console, read that console's current published docs, correct the step to match, and record the page read and any change under Harness repairs.

## Brief

- Goal: <one sentence>
- Host: <where the steps run. If that is not the machine holding `<repo>`, where artifacts land there and the step that copies them back>
- Result file: `scratch/handoffs/<YYYY-MM-DD>-<slug>.result.md`; artifacts in `scratch/handoffs/<YYYY-MM-DD>-<slug>-artifacts/`
- Model: `claude-sonnet-5-5`<, or the model the run needs, and why>
- Effort: `high`<, or the level the run needs (low, medium, xhigh, max), and why>
- Commit: <the branch, and the full sha the brief was written for, which Step 0's commit check accepts or a descendant or rebase of; or "none" when nothing is built or installed from the repository>
- Build: `timeout <seconds> bash .claude/scripts/host-build.sh --ref <the TIP the commit check printed> --dir ~/alcove-<slug> <--image FILE=TAG ...> > "<artifacts>/build.log" 2>&1`, or "none"
- Credentials: <account, profile and the identity-check command for each, or "none">
- Platform: <`linux/arm64` | `linux/amd64`, or "none" when no image is built or run>
- Context: <facts the steps need, each with the repository file or command that states it>

## Steps

**Step 0. Setup.** `mkdir -p scratch/handoffs/<YYYY-MM-DD>-<slug>-artifacts`. Record `date -u`, `uname -m`, `command -v timeout gtimeout docker`, and `echo "DOCKER_DEFAULT_PLATFORM=$DOCKER_DEFAULT_PLATFORM"`. Run each identity check in Credentials and record the account it names. <Run the commit check, `bash .claude/scripts/host-commit-check.sh --ref <branch> --commit <sha> <--from "$PWD" | --merged-ref staging, where Filling it, Commit check, says> > "<artifacts>/commit-check.log" 2>&1; echo exit=$?`, and record its last two lines; on `exit=1`, write the result file (nothing changed) and stop. Or "No commit check", when Commit is "none".> <Read and record each live value the steps rely on (Filling it, Live values), each with the value expected, or "No live values">. Run the Build command; the log's last line names the commit built and the clone directory.
Expected: <...>. Record: <...>.

**Step 1. <name>.** <exact command>
Expected: <...>. Record: <...>.

<... one block per step ...>

**Step N. Clean up.** <containers and temporary files to remove, and `rm -rf ~/alcove-<slug>`; what to leave>

**Step N+1. Write the result file** with exactly these sections:

1. `## Run`: date, host and `uname -m`, the commit host-build.sh printed, each credential check's account.
2. <one section per step or question, naming the values it holds>
3. `## Harness repairs`: each change made to a command above, and why; "none" if none.
4. `## Frictions observed`: anything slow, surprising or manual, one line each; "none" if none.

Done when: <the condition the orchestrator checks, for example "every section present and step 3's exit is 0">.
````
