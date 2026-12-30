# The host pull

A daily timer on the relay host that brings it to the tip of `main`: a tree made from that commit's signed archive, then the broker's and the relay's install scripts.
Nothing outside the host can start it or reach the host through it: it has no token or key, and every request it makes is an anonymous read of this public repository.

It is opt-in.
Neither [`infra/relay/install.sh`](../relay/install.sh) nor [`infra/broker/install.sh`](../broker/install.sh) installs it, so a host built from either reference follows this repository's `main` only when its operator installs this directory as well.

## The two archive forms

The archive signed for a commit has one of two forms, and `pull.sh` takes either.
It tells them apart by the names of the archive's members, read only after the signature verifies:

- **Core's build**: the part of `@alcove/core` the broker and the WebSocket relay import.
  It has `untrusted-text.esm.js` at its top and nothing a host tree must have.
  The tree is a git checkout of `main` with the build unpacked into it and the broker workspace installed by `npm ci`.
- **A host tree**: everything the host runs, which is both services as one file each, `infra/broker`, `infra/relay`, `infra/host-pull`, `infra/tmpfiles.d` and the licence texts.
  It has no `untrusted-text.esm.js`, and has `services/broker.mjs`, `services/websocket-relay.mjs`, `infra/broker/install.sh`, `infra/relay/install.sh`, `infra/host-pull/pull.sh` and `infra/tmpfiles.d/alcove-maintenance.conf`.
  The tree is made from the archive alone: git fetches no files and `npm` is not run.
  The archive must keep the scripts' execute permission, because the pull runs them from the tree and only an executable file starts.

Each has a `SHA256SUMS` manifest at its top.
An archive of neither form is refused, and the reason names the members that rule both out.
`.github/workflows/broker_core_build.yaml` publishes a host tree ([docs/RELEASES.md](../../docs/RELEASES.md#the-broker-core-build)).
A host can still have a tree made from core's build on disk, and a rollback goes back to it like any other ([What a run does](#what-a-run-does), step 6).

### An installed `pull.sh` that takes core's build alone

A pull never rewrites the installed `pull.sh`, and an older one takes core's build alone.
It refuses a host tree, and the host stays on the commit it runs: that script unpacks the archive into a staged tree, finds no `untrusted-text.esm.js`, removes the staged tree and records `refused`, before it switches the link or runs an install script.
It does so on every run, and the deployment check reports the refusal, until the host has a newer `pull.sh`.

`grep HOST_TREE_MEMBERS /opt/alcove-host-pull/pull.sh` prints nothing on such a host.
Run a newer copy's `infra/host-pull/install.sh` there once, as root ([Install](#install), step 2):

- `/opt/alcove-broker/src/infra/host-pull/install.sh`, where the same `grep` over the `pull.sh` beside it prints a line; or
- the one in an archive verified and unpacked as [`infra/broker/README.md`, Install](../broker/README.md#install), step 5, describes.

## What a run does

1. Reads the tip of `main` with `git ls-remote` over HTTPS.
   When the deployed marker, `/var/lib/alcove-host-pull/deployed`, and the broker's tree link, `/opt/alcove-broker/src`, both name that commit, the run records `unchanged` and stops.
   Only a run whose installs and `verify.sh` all passed writes the marker; Install step 1 writes its first value.
   Otherwise the run takes every step below, even when the link already names the tip because an earlier run switched it and did not finish installing.
   A tree already on disk for the tip is never reused: step 4 stages a new one and replaces it.
2. Reads the tip's GitHub Actions workflow runs from GitHub's API without a token: `GET /repos/georgetown-mdi/alcove/actions/runs?head_sha=<commit>&event=push&per_page=100`, reading further pages while the answer's `total_count` is larger than the runs read, up to 10 pages.
   The commit's runs on the `staging` branch do not count: a newer push to `staging` can cancel them, and the push to `main` runs the same tests again.
   The project site's staging preview ([`site_deploy.yaml`](../../.github/workflows/site_deploy.yaml)) and the infrastructure applies ([`infra_relay.yaml`](../../.github/workflows/infra_relay.yaml), [`infra_hosted.yaml`](../../.github/workflows/infra_hosted.yaml)) run on `staging` alone, so none of them gates the pull.
   A run that GitHub lists with no branch name counts.
   The tip is green when at least one run counts and every one that does has completed with conclusion `success`, except that a run completed as `cancelled` counts when a run of the same workflow on the same branch completed as `success`.
   That is how a run cancelled as a duplicate looks when the commit is pushed twice to one branch.
   A run's workflow is its `workflow_id`, the number GitHub assigns its workflow file, not its `name`, which a workflow can set per run and two files can share.
   A cancelled run with no such twin, and a run with any other conclusion, such as `failure` or `timed_out`, refuse the tip.
   Runs triggered by any other event, such as the scheduled nightly workflows or Dependabot's, do not gate the pull.
   The check of the deployed web app's files ([`served_assets_check.yaml`](../../.github/workflows/served_assets_check.yaml)) is one of these: `workflow_run` starts it when a deploy or a release ends, so its failure shows as a failed run of its own and the pull goes ahead.
   The deploy's and the release's own runs are push runs and do gate it, their checks of the served `security.txt` among them.
3. Downloads `alcove-broker-core-<commit>.tar.gz` and its Sigstore bundle from the `broker-core-build` prerelease ([docs/RELEASES.md](../../docs/RELEASES.md#the-broker-core-build)) and verifies the signature with the command in [`infra/broker/README.md`, Install](../broker/README.md#install), step 5.
   The identity is the publishing workflow on `refs/heads/main`, and `--certificate-github-workflow-sha` is the tip from step 1, so a correctly signed archive of any other commit is refused, whichever its form, before it is unpacked or anything in it runs.
4. Makes a new tree, `/opt/alcove-broker/trees/<commit>`, as [the archive's form](#the-two-archive-forms) says.
   For either form it first refuses an archive holding an absolute path, a path with a `..` component, or anything but files and directories.
   It then unpacks the archive and refuses it unless the SHA-256 lines of the files, `SHA256SUMS` aside, are exactly its lines (a leading `./` or binary `*` aside), then makes the tree owned by root and readable by all.

   For core's build, it fetches `main` into the tree and goes no further unless the fetched commit is the tip from step 1, unpacks the build into the tree's `packages/core/dist`, and installs the broker workspace with `npm ci --ignore-scripts` at low priority.
   No package's install script runs: in the broker workspace's dependencies only `esbuild`, through `tsx`, and `tsx`'s optional, darwin-only `fsevents` (which Linux skips) declare one, and the broker started without it when that was measured, at `esbuild` 0.28.1.
5. Points `/opt/alcove-broker/src` at the new tree, restarts `alcove-broker.service` if it is running, and runs the tree's `infra/broker/install.sh`, then its `infra/relay/install.sh`, which ends with `verify.sh`.
   When both pass, it writes the tip to the deployed marker and trees are removed as step 7 says.
6. When the restart, either install script or `verify.sh` fails, it rolls back: it points `/opt/alcove-broker/src` at the tree of the commit the deployed marker names, whichever form that tree was made from, restarts the broker and runs that tree's two install scripts again.
   When they pass, it removes the tip's tree and records `rolled-back`; when they fail, it records `rollback-failed` and stops, removing nothing.
   It rolls back only to the tree the marker names.
   When the marker is absent or names the tip, or the marked commit's tree is not a directory under `/opt/alcove-broker/trees`, it does not roll back: it records `failed` and leaves the link on the tip's tree.
   The marker keeps the previous commit, so the next run takes the tip again from step 2.
7. Before step 4, removes every tree it created except the deployed commit's, so at most two exist at once: the deployed commit's and the one being staged.
   After an update the two on disk are the new deployed commit's and the one deployed before it, until the next run's removal; a rollback uses only the tree the marker names (step 6).
   It removes a tree only when it created that tree itself and lists its commit in `/var/lib/alcove-host-pull/created-trees`, and never the tree the link or the marker names.
   It builds each path it removes from a listed commit, `/opt/alcove-broker/trees/<commit>`, never from a pattern, and ignores a line of the list that is not a full commit.
   A tree it did not create, such as the one [`infra/broker/README.md`, Install](../broker/README.md#install) unpacks by hand, stays until the operator removes it, except that when the tip's own path already holds a tree, the pull replaces it with one made from the verified archive of the same commit.

It never builds core.
It never runs code from a tree it is about to replace: the timer runs the copy of `pull.sh` this directory's `install.sh` put under `/opt/alcove-host-pull`.

## When it runs

The timer fires every day at 09:30 UTC, and a run is stopped at one hour: after the certificate renewals and the OS update, and before the daily verification, as [`infra/relay/README.md`, The daily schedule](../relay/README.md#the-daily-schedule) lists them.
The unit runs `pull.sh` under the host's maintenance lock that every daily job and a host hand-off take, so a pull never runs beside one of them; when the lock is still held after two hours, the unit fails without running `pull.sh`.
`pull.sh` also takes a lock of its own, `/var/lib/alcove-host-pull/lock`, so two pulls never overlap.
The service is also ordered after `alcove-relay-os-update.service`, so a pull that starts while an OS update is still running waits for it to finish.
A host that is down at 09:30 skips the day rather than pulling at boot.

## Outcomes

| outcome | exit | when |
| --- | --- | --- |
| `unchanged` | 0 | the tip of `main` is the deployed commit |
| `skipped` | 0 | a workflow run that step 2 counts has not completed, none has started yet, the prerelease does not yet have the tip's archive, or `main` moved during the run |
| `refused` | 1 | a workflow run that step 2 counts completed with another conclusion, other than a cancelled run beside its successful twin, the signature does not verify, the archive is of neither form or holds a member step 4 refuses, the checkout of `main` already has a `packages/core/dist`, or the unpacked files do not match `SHA256SUMS` |
| `failed` | 1 | a step could not run: a download, the fetch, `npm ci`, a precondition below, the installs at the tip when there was no deployed commit to roll back to, or the run was stopped by a signal, such as `timeout`'s at the run's one-hour maximum |
| `rolled-back` | 1 | the installs at the tip failed, and both install scripts and `verify.sh` passed again on the deployed commit |
| `rollback-failed` | 1 | the installs at the tip failed, and so did those on the deployed commit; the units are as far as the second attempt got |
| `updated` | 0 | both install scripts and `verify.sh` passed on the new commit |

Every run writes its outcome to `/var/lib/alcove-host-pull/status`, renamed into place and readable by all, outside `/root` and `/home` so a unit run under `ProtectHome=` can read it:

```text
deployed_commit=<the commit in the deployed marker: the last whose installs passed>
linked_commit=<the commit /opt/alcove-broker/src links to>
main_commit=<the tip of main this run read>
outcome=<one of the outcomes above>
reason=<one line, also in the journal>
time=<the run's end, UTC>
```

After `rolled-back` or `rollback-failed`, `main_commit` is the commit whose installs failed and `reason` names the step that failed on it, then the rollback's result.

`journalctl -u alcove-host-pull.service` shows each step of every run.

The broker publishes the deployed marker's commit and the record's `outcome` and `time`, and nothing else from either file, as headers on its `/api/health` answer, which [the deployment check](../broker/README.md#the-deployment-check) reads every night.

## Install

On a host already set up as [`infra/broker/README.md`, Install](../broker/README.md#install) and [`infra/relay/README.md`](../relay/README.md) describe, with Node and Cosign in `/usr/local/bin`.
`pull.sh` also needs `git`, which reads the tip of `main`, and `npm`, which only a tree made from core's build uses, and stops as `failed` without either: install `git` from the host's packages, and link the Node tarball's `npm` into `/usr/local/bin` beside `node`.

1. Write the deployed marker, so that a first run whose installs fail is rolled back to the tree the host runs:

   ```sh
   commit="$(basename "$(readlink /opt/alcove-broker/src)")"
   install -d -m 755 /var/lib/alcove-host-pull
   printf '%s\n' "${commit}" > /var/lib/alcove-host-pull/deployed
   ```

   Write it only when the relay's `install.sh` last ran from that same tree, so that a rollback reinstalls what the host ran.
   Without the marker, a first run whose installs fail is not rolled back.

   `pull.sh` refuses to run while `/opt/alcove-broker/src` is a directory, or a link to anything but a tree under `/opt/alcove-broker/trees`; the broker's Install, steps 5 and 6, replaces a directory with such a link.
   The broker unit's `WorkingDirectory=` has not yet been measured through the link on a host.

   The pull never removes that tree, because it did not create it: remove it by hand once the marker names another commit.
2. As root, run this directory's `install.sh` from the tree the host runs: `/opt/alcove-broker/src/infra/host-pull/install.sh`.
   It installs `pull.sh` and `workflow-runs.mjs` under `/opt/alcove-host-pull` and the service and timer under `/etc/systemd/system`, and enables nothing.
   Run it again from a newer tree to update the pull itself: a pull never rewrites its own copy.
3. Enable the timer: `systemctl enable --now alcove-host-pull.timer`.
   To pull once by hand: `systemctl start alcove-host-pull.service`.

## Limits

- **A failing commit is tried every day.** A commit whose installs fail is rolled back, then staged and installed again by the next day's run, until `main` moves or its installs pass.
  Each such run restarts the relay's services twice.
- **A rollback restores the units, not every file.** It runs the previous tree's install scripts, which converge what they install; a file the newer commit's scripts added and the older ones do not name stays on the host.
- **Relayed exchanges drop on an update.** `infra/relay/install.sh` restarts coturn, the 443 front and the registrar on every run, which drops allocations in progress. The pull installs only when `main` moved, and a rollback runs it a second time.
- **Two trees on disk.** A host tree is about 1.3 MB unpacked (measured on 2026-12-23). One made from core's build holds its `node_modules`, and the host's free disk after two of those has not been measured. A run that ends `rollback-failed` leaves the tip's tree, and the next run removes it before staging. A run that ends `failed` leaves the link on the tip's tree, which stays until the link moves to another tree.
- **Each install script is cut off after 5 minutes 15 seconds, and killed 30 seconds later if it ignores the stop.** Each runs in a session of its own, and when it fails or is cut off, the script and every descendant still in its process group are killed before the run goes on. A forward attempt and a rollback run two scripts each. A script that hangs is an ordinary failure and is rolled back. `ALCOVE_HOST_PULL_INSTALL_TIMEOUT` can only lower the bound; an unset, zero, non-numeric or larger value uses the default. `ALCOVE_HOST_PULL_KILL_AFTER` sets the wait before the kill and likewise can only lower it.
- **A probe in its own process group is not killed.** Relay `verify.sh` runs its probes through `timeout`, which starts a process group of its own, so a probe still running when an install fails (each at most its own timeout, the longest 60 seconds) can still be running when the rollback restarts the relay. They are read-only checks.
- **A run can still outlast its one-hour maximum.** A run whose unbounded steps (cosign trust fetches, restarts, git, tar and checksum steps) or many pages of push runs push it past the hour is stopped by the unit's `timeout` mid-step and recorded `failed`, not rolled back. The next run retries the full path, and [the deployment check](../broker/README.md#the-deployment-check) reports the failed run.
- **Node is not updated.** The host's Node is the tarball under `/usr/local/lib/nodejs`, which neither this pull nor the OS updates touch.
- **A tree made from core's build is not signed whole.** Only the build is. What binds the rest of the tree to `main` is the fetch over HTTPS from github.com and the check that the fetched commit is the tip `git ls-remote` named. Every file of a host tree is covered by the archive's signature; the installed `pull.sh`, Node, the operating system's packages and the container images are not.
- **A host tree's two service files rest on the build.** Before signing, the signing job compares every file taken from git with a clean checkout of the commit; `services/broker.mjs` and `services/websocket-relay.mjs` are built, so they rest on the build and its locked dependencies.
- **The old broker unit meets the new tree for a moment.** The link moves and the broker restarts before `infra/broker/install.sh` installs the tree's own unit, so when the two trees differ in form, the restarted broker fails to start until that script replaces the unit, which it does only after its checks, the front's image pull and `nginx -t`, and any renewal that is due. A rollback to a tree of the other form has the same gap. How long it lasts has not been measured on a host.

## The files

| path | what it is |
| --- | --- |
| `pull.sh` | One run, as above. Installed as `/opt/alcove-host-pull/pull.sh` |
| `workflow-runs.mjs` | Reads the pages of the workflow-runs answer and prints whether the commit's push runs outside `staging` passed, are pending or did not pass; `pull.sh` runs it with the host's Node |
| `alcove-host-pull.service`, `.timer` | Run `pull.sh` daily, under the maintenance lock, as above |
| `install.sh` | Installs the three above; enables nothing |

[`scripts/host-pull.test.mjs`](../../scripts/host-pull.test.mjs) and [`scripts/host-pull-rollback.test.mjs`](../../scripts/host-pull-rollback.test.mjs) drive `pull.sh` through each outcome against a fixture host with `git`, `curl`, `cosign`, `npm`, `systemctl`, both install scripts and `verify.sh` stubbed, with archives of both forms, the one `scripts/pack-relay-host.mjs` packs among them, including a rollback after each failing step, a rollback from each form to the other, a rollback that fails, and the trees kept over three updates; `host-pull.test.mjs` also holds the service to the installed `pull.sh` under the lock; [`scripts/relay-host-schedule.test.mjs`](../../scripts/relay-host-schedule.test.mjs) holds the timer to the daily schedule.
