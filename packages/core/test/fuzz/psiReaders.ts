// Seeded fuzzing of the readers of a PSI partner's messages, run by Node
// directly (docs/TESTING.md, Fuzzing the PSI readers):
//
//   npm run fuzz:psi -w packages/core -- [--seed N]... [--target NAME]...
//     [--cases N | --seconds N] [--from CASE] [--jobs N] [--detail]
//
// Each target and seed runs in a child process, so a crash, a hang or a heap
// run dry is a finding rather than the end of the run. The logs of a pull
// request are public: without --detail a finding is stated as its target, its
// seed and the cases to rerun alone.

import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { caseSeed, Random, watchAllocations } from "./harness.ts";
import { TARGETS } from "./targets.ts";

import type { FuzzTarget } from "./harness.ts";

const DEFAULT_SEED = 1;
// The child states each case it reaches at least this often.
const CASES_PER_REPORT = 64;
const NO_PROGRESS_MS = 60_000;
const LARGEST_HEAP_MB = 768;
const LARGEST_RESIDENT_MB = 1_536;
const REPORT_FD = 3;

type Report =
  | { readonly setupFailed: true }
  | { readonly reached: number }
  | { readonly finding: number }
  | {
      readonly cases: number;
      readonly endings: Readonly<Record<string, number>>;
      readonly residentMb: number;
    };

type Outcome = "clean" | "finding" | "setup failure";

const { values: options } = parseArgs({
  options: {
    seed: { type: "string", multiple: true },
    target: { type: "string", multiple: true },
    cases: { type: "string" },
    seconds: { type: "string" },
    from: { type: "string", default: "0" },
    jobs: { type: "string", default: "2" },
    detail: { type: "boolean", default: false },
    child: { type: "boolean", default: false },
  },
});

function wholeNumber(name: string, text: string): number {
  const value = Number(text);
  if (text.trim() === "" || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`--${name} takes a whole number, not "${text}"`);
  return value;
}

function targetNamed(name: string): FuzzTarget {
  const target = TARGETS.find((candidate) => candidate.name === name);
  if (target === undefined)
    throw new Error(
      `no target is named ${name}; the targets are ` +
        TARGETS.map((candidate) => candidate.name).join(", "),
    );
  return target;
}

const from = wholeNumber("from", options.from);
const seconds =
  options.seconds === undefined
    ? undefined
    : wholeNumber("seconds", options.seconds);
const statedCases =
  options.cases === undefined ? undefined : wholeNumber("cases", options.cases);

const casesToRun = (target: FuzzTarget): number =>
  seconds === undefined ? (statedCases ?? target.pullRequestCases) : Infinity;

// --- one target and seed, in the child ---------------------------------------

function report(line: Report): void {
  writeSync(REPORT_FD, `${JSON.stringify(line)}\n`);
}

async function runCases(target: FuzzTarget, seed: number): Promise<void> {
  try {
    await target.prepare?.(seed);
  } catch (error) {
    if (options.detail) console.error(error);
    report({ setupFailed: true });
    process.exitCode = 1;
    return;
  }
  watchAllocations();
  const until = seconds === undefined ? undefined : Date.now() + 1000 * seconds;
  const cases = casesToRun(target);
  const endings: Record<string, number> = {};
  let done = 0;
  for (; done < cases; done++) {
    if (done % CASES_PER_REPORT === 0) {
      report({ reached: from + done });
      if (until !== undefined && Date.now() >= until) break;
    }
    try {
      const ending = await target.run(
        new Random(caseSeed(seed, target.name, from + done)),
      );
      endings[ending] = (endings[ending] ?? 0) + 1;
    } catch (error) {
      if (options.detail) console.error(error);
      report({ finding: from + done });
      process.exitCode = 1;
      return;
    }
  }
  const residentMb = Math.round(process.resourceUsage().maxRSS / 1024);
  report({ cases: done, endings, residentMb });
}

// --- the parent --------------------------------------------------------------

function runChild(target: FuzzTarget, seed: number): Promise<Outcome> {
  const passed = ["cases", "seconds", "from"] as const;
  const child = spawn(
    process.execPath,
    [
      `--max-old-space-size=${LARGEST_HEAP_MB}`,
      fileURLToPath(import.meta.url),
      "--child",
      `--target=${target.name}`,
      `--seed=${seed}`,
      ...passed.flatMap((name) =>
        options[name] === undefined ? [] : [`--${name}=${options[name]}`],
      ),
      ...(options.detail ? ["--detail"] : []),
    ],
    {
      stdio: options.detail
        ? ["ignore", "inherit", "inherit", "pipe"]
        : ["ignore", "ignore", "ignore", "pipe"],
    },
  );
  const startedAt = performance.now();
  let reached: number | undefined;
  let last: Report | undefined;
  let hung = false;
  const giveUp = (): void => {
    hung = true;
    child.kill("SIGKILL");
  };
  let timer = setTimeout(giveUp, NO_PROGRESS_MS);
  createInterface({
    input: child.stdio[REPORT_FD] as NodeJS.ReadableStream,
  }).on("line", (line) => {
    last = JSON.parse(line) as Report;
    if ("reached" in last) reached = last.reached;
    clearTimeout(timer);
    timer = setTimeout(giveUp, NO_PROGRESS_MS);
  });
  const name = `${target.name}, seed ${seed}`;
  // Prints what to rerun, as a command over every case the finding may lie in.
  const finding = (what: string, first: number, cases: number): Outcome => {
    console.log(
      `FINDING  ${name}: ${what}\n` +
        `  rerun: npm run fuzz:psi -w packages/core -- --target ${target.name} ` +
        `--seed ${seed} --from ${first} --cases ${cases} --detail`,
    );
    return "finding";
  };
  const outcome = (code: number | null): Outcome => {
    if (last !== undefined && "setupFailed" in last) {
      console.log(
        `SETUP FAILED  ${name}: no case ran; run it with --detail for the error`,
      );
      return "setup failure";
    }
    if (last !== undefined && "finding" in last)
      return finding(`case ${last.finding}`, last.finding, 1);
    const stopped = hung ? "no progress" : "the process ended";
    if (last !== undefined && "cases" in last) {
      const { cases, endings, residentMb } = last;
      if (code !== 0 || hung)
        return finding(`${stopped} after the last case`, from, cases);
      const taken = ((performance.now() - startedAt) / 1000).toFixed(1);
      const summary =
        `${cases} cases in ${taken} s, ${JSON.stringify(endings)}, ` +
        `${residentMb} MB resident`;
      if (residentMb > LARGEST_RESIDENT_MB)
        return finding(summary, from, cases);
      console.log(`ok  ${name}: ${summary}`);
      return "clean";
    }
    if (reached === undefined)
      return finding(`${stopped} before the first case`, from, 0);
    const cases = Math.min(
      CASES_PER_REPORT,
      from + casesToRun(target) - reached,
    );
    return finding(
      `${stopped} in the ${cases} cases from ${reached}`,
      reached,
      cases,
    );
  };
  return new Promise((resolve) => {
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(outcome(code));
    });
  });
}

async function runAll(): Promise<void> {
  const seeds = options.seed?.map((seed) => wholeNumber("seed", seed)) ?? [
    DEFAULT_SEED,
  ];
  const targets = options.target?.map(targetNamed) ?? TARGETS;
  const runs = seeds.flatMap((seed) =>
    targets.map((target) => ({ target, seed })),
  );
  const outcomes = new Set<Outcome>();
  const jobs = Math.max(1, wholeNumber("jobs", options.jobs));
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (let run = runs.shift(); run !== undefined; run = runs.shift())
        outcomes.add(await runChild(run.target, run.seed));
    }),
  );
  if (outcomes.has("finding"))
    console.log(
      "A reader broke a rule of the harness. Do not write what is wrong in a " +
        "public place: run the rerun command above on your own machine. To " +
        "narrow a range of cases, halve --cases, and where that half passes " +
        "move --from past it.",
    );
  if (outcomes.has("finding") || outcomes.has("setup failure"))
    process.exitCode = 1;
}

if (options.child)
  await runCases(
    targetNamed(options.target![0]!),
    wholeNumber("seed", options.seed![0]!),
  );
else await runAll();
