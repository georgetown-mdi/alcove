#!/usr/bin/env node
// `node scripts/cores-in-use.mjs`: the CPU cores in use in this container, or
// on the whole machine when run outside one, averaged over five seconds. It
// reads `usage_usec` from the cgroup v2 cpu.stat: a container's own leaves out
// the rest of the machine, which the load average counts, and on a Linux
// machine outside one the file covers all of it. With no such file (macOS,
// Windows, cgroup v1) it reads the whole machine's CPU times instead, and says
// so. The spawn hold in .claude/orchestration/ruleset.md reads this command,
// and run-checks.mjs takes the same reading across each check it runs.

import { readFileSync } from "node:fs";
import { availableParallelism, cpus } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/**
 * Where a cgroup v2 container finds its own CPU accounting; outside a
 * container the file is the whole machine's.
 */
export const CPU_STAT = "/sys/fs/cgroup/cpu.stat";

const SAMPLE_SECONDS = 5;

/**
 * The CPU time used so far, as `{scope, cpuMs, atMs}`: `scope` is "container"
 * when read from the cgroup file `statPath`, or "machine" when summed over
 * `machineCpus`. Null when neither can be read.
 */
export function readCpuTime({
  statPath = CPU_STAT,
  machineCpus = cpus,
  now = () => performance.now(),
} = {}) {
  let stat = "";
  try {
    stat = readFileSync(statPath, "utf8");
  } catch {
    // No cgroup v2 file; the machine's own times are read below.
  }
  const usage = /^usage_usec (\d+)$/m.exec(stat);
  if (usage)
    return { scope: "container", cpuMs: Number(usage[1]) / 1000, atMs: now() };
  const all = machineCpus();
  if (all.length === 0) return null;
  const cpuMs = all.reduce(
    (sum, { times }) => sum + times.user + times.nice + times.sys + times.irq,
    0,
  );
  return { scope: "machine", cpuMs, atMs: now() };
}

/**
 * The average cores in use between two {@link readCpuTime} readings, or null
 * when either is missing, they differ in scope, or no time passed.
 */
export function coresBetween(start, end) {
  if (!start || !end || start.scope !== end.scope) return null;
  const elapsed = end.atMs - start.atMs;
  return elapsed > 0 ? Math.max(0, end.cpuMs - start.cpuMs) / elapsed : null;
}

/** The command's one line for `cores` in use of `cpuCount`. */
export function describeCores(cores, scope, cpuCount = availableParallelism()) {
  if (cores === null) return "The CPU in use could not be read here.";
  const where =
    scope === "container"
      ? "in this container, or on the whole machine when run outside one"
      : "on the whole machine (no cgroup v2 cpu.stat here, so other programs count)";
  return `${cores.toFixed(1)} of ${cpuCount} cores in use ${where}, over ${SAMPLE_SECONDS} s.`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const start = readCpuTime();
  await delay(SAMPLE_SECONDS * 1000);
  console.log(describeCores(coresBetween(start, readCpuTime()), start?.scope));
}
