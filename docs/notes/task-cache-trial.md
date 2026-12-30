---
title: "A Task Cache for the Local Check"
---

# Task cache trial: whether to adopt Turborepo or Nx

_Status: measured. The recommendation is to adopt neither, with core as one
package or split into several. On 2026-12-22 the owner ratified adopting
neither, for now. "Core" here is the library while it was one package.
See [docs/notes/README.md](README.md)._

## The question

A task cache such as Turborepo or Nx hashes the input files a task declares (one
package's build, typecheck or test suite). When it has seen the hash, it restores
the recorded result instead of running the task, and the worktrees of one clone
can share it. Would one save enough CPU time on local checks to be worth
adopting, today or once core is several packages?

The local check is `npm run check:changed`. It rebuilds stale packages, formats,
lints and typechecks what a change touches, runs the repository check scripts,
and runs the unit tests the change selects. Its lint, format and typecheck stages
already keep caches that carry across worktrees.

## The answer

No. Outside the repository check scripts, a shared cache saves about 10
CPU-seconds of a 260 CPU-second run (4%), and about 6 when the files each test
suite actually reads are counted as its inputs.

- The whole saving is 40 CPU-seconds a run (15%), 29 of them in check scripts.
- That part needs no new tool. A check that declares what it reads
  (`CHECK_INPUTS` in `scripts/check-changed.mjs`) is skipped when a change does
  not touch it. Few checks declare their inputs; declaring the rest is a
  possible follow-on.
- The cache adds little because the check already selects by what a change
  reaches, so what it selects usually has a new hash. The build, the typechecks
  and the core, CLI and web test files hit 8% of the time or less, check scripts
  54%.

## Figures

The figures come from a replay of 215 commits made on 2026-12-21 and 2026-12-22,
amended and rebased-away ones included, 38 of them touching core's source. It
assumes one check run per commit and one cache shared by all of them in time
order, of the check as it stood on 2026-12-22. The units are CPU-seconds in a
10-CPU development container with other work running.

**The costs are modelled** from timings of each test file, suite and typecheck.
Against four real runs of the check (55, 116, 186 and 153 CPU-seconds), the model
is 6% to 37% high, and 21% high over the four together. Where the excess sits was
not traced; a high model is more likely to flatter the cache than to hide a
saving.

In parentheses: with each suite's traced file reads counted as inputs (core's own
suite was not traced).

| Mean per run                                       | CPU-seconds   | Saved                     |
| -------------------------------------------------- | ------------- | ------------------------- |
| The check as it is                                 | 260           |                           |
| With a shared cache keyed by each package's inputs | 220 (225)     | 40 (35)                   |
| Check scripts skipped by what they read, no cache  | 229           | 31                        |
| Whole package tasks with a cache, no selection     | 1,204 (1,399) | costs 4.6 (5.4) times     |
| Core as 19 packages, selection plus cache          | 249 (253)     | 13 (9) outside the checks |

## Core split into several packages

The replay also used a trial map of core's modules into 19 packages with no
dependency cycle, compiled as source with no build.

- Run whole with a cache, a core package's test suite hits 83% of the time,
  against 70% for core as one package.
- The apps depend on every package, so their test suites gain nothing.
- With the test selection kept, the saving outside check scripts rises from 10
  to 13 CPU-seconds a run (6 to 9).
- The split row's total includes an unmeasured estimate of 150 CPU-seconds of
  app tests per change to core's source, and typecheck costs estimated from line
  counts.

## Turborepo trial

Turborepo 2.11.17, telemetry off and remote cache disabled, running 14 tasks: the
build of core and `cli-contract`, and the typecheck and unit tests of every
workspace but core.

- A cold run took 828 to 866 CPU-seconds. An unchanged rerun took 0.2, with 14 of
  14 hits, in the same worktree and in a second one. Core's restored build output
  was byte-identical, and the cache held 2.3 MB.
- Two worktrees writing the cache at once, four times, raised no error. This is
  weak evidence: the build dropped each trial edit, so both wrote the same
  output.
- On recent commits, a dry run showed it rerunning whole suites where the check
  runs a selection.

### Wrong hits

Each of these reused a cached pass, 4 tasks of 4 in the first two:

- Node 24 in place of Node 26. The Node version was not part of the hash.
- `docs/CLI.md` emptied, while the `cli-contract` suite run directly fails. The
  trial's declared inputs left out Markdown files.
- A changed environment variable under `--env-mode=loose`. Under the default
  mode the variable is withheld from the task instead.

Declared inputs are the risk in general: the CLI's suite reads 828 files outside
its own folder, 583 of them under `apps/web/src`.

### Setup traps

- `.turbo` must be git-ignored, or its logs enter the hash and nearly every task
  misses.
- The default inputs put core's test files in the hash of its build.

## What would change the answer

- Local checks going back to whole suites. Whole tasks hit often: build 75%,
  typecheck 68%, core tests 70%, CLI tests 45% and web tests 50% (27% and 23%
  for the last two with traced reads).
- A cache shared with CI, which runs whole suites and could reach rates like
  those.
- The apps no longer depending on every core package.

## Not measured

- Nx. The replay's ceiling was too small to justify a second trial.
- CI, or a remote cache.
- Core's own suite and the script tests under Turborepo.
- Turborepo with no network, cache eviction, and repeat checks of one commit.
- A hash per test file over its own imports. The replay bounds its saving at 36
  CPU-seconds a run, 16 of them in script tests, where that hash is unsafe
  because they run scripts and read documents. Neither tool was tried that way.
- The check after later speed-ups to the slowest tests. The timings predate
  them, and cheaper tests leave a cache less to save.
