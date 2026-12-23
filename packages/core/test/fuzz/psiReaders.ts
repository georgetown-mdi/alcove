// Seeded fuzzing of the readers of a PSI partner's messages, run by Node
// directly (docs/TESTING.md, Fuzzing the PSI readers):
//
//   npm run fuzz:psi -w packages/core -- [--seed N]... [--target NAME]...
//     [--cases N | --seconds N] [--from CASE] [--jobs N] [--detail]
//
// Each target and seed runs in a child process, so a crash, a hang or a heap
// run dry is a finding rather than the end of the run. The logs of a pull
// request are public: without --detail a finding is stated as its target,
// seed and case alone.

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
  | { readonly reached: number }
  | { readonly finding: number }
  | {
      readonly cases: number;
      readonly endings: Readonly<Record<string, number>>;
      readonly residentMb: number;
    };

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
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(`--${name} takes a whole number, not ${text}`);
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

// --- one target and seed, in the child ---------------------------------------

function report(line: Report): void {
  writeSync(REPORT_FD, `${JSON.stringify(line)}\n`);
}

async function runCases(target: FuzzTarget, seed: number): Promise<void> {
  await target.prepare?.();
  watchAllocations();
  const from = wholeNumber("from", options.from);
  const until =
    options.seconds === undefined
      ? undefined
      : Date.now() + 1000 * wholeNumber("seconds", options.seconds);
  const cases =
    until !== undefined
      ? Infinity
      : options.cases === undefined
        ? target.pullRequestCases
        : wholeNumber("cases", options.cases);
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

function runChild(target: FuzzTarget, seed: number): Promise<boolean> {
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
  let reached = 0;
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
  return new Promise((resolve) => {
    child.on("close", () => {
      clearTimeout(timer);
      const name = `${target.name}, seed ${seed}`;
      if (last !== undefined && "cases" in last) {
        const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
        const small = last.residentMb <= LARGEST_RESIDENT_MB;
        console.log(
          `${small ? "ok" : "FINDING"}  ${name}: ${last.cases} cases in ` +
            `${seconds} s, ${JSON.stringify(last.endings)}, ` +
            `${last.residentMb} MB resident`,
        );
        resolve(small);
        return;
      }
      const at =
        last !== undefined && "finding" in last
          ? `case ${last.finding}`
          : `${hung ? "no progress" : "the process ended"} in the ` +
            `${CASES_PER_REPORT} cases from ${reached}`;
      console.log(`FINDING  ${name}: ${at}`);
      resolve(false);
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
  let clean = true;
  const jobs = Math.max(1, wholeNumber("jobs", options.jobs));
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (let run = runs.shift(); run !== undefined; run = runs.shift())
        if (!(await runChild(run.target, run.seed))) clean = false;
    }),
  );
  if (clean) return;
  console.log(
    "A reader broke a rule of the harness. Do not write what is wrong in a " +
      "public place: rerun the target, seed and case above with --detail on " +
      "your own machine (--target NAME --seed N --from CASE --cases 1).",
  );
  process.exitCode = 1;
}

if (options.child)
  await runCases(
    targetNamed(options.target![0]!),
    wholeNumber("seed", options.seed![0]!),
  );
else await runAll();
