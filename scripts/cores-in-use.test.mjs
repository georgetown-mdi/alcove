import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { coresBetween, describeCores, readCpuTime } from "./cores-in-use.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cores-in-use-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const cpu = (user, idle) => ({
  times: { user, nice: 0, sys: 0, irq: 0, idle },
});

describe("the cores in use", () => {
  it("come from the container's own usage_usec, not the machine's CPU times", () => {
    const statPath = join(dir, "cpu.stat");
    const read = (usec, atMs) => {
      writeFileSync(statPath, `usage_usec ${usec}\nuser_usec 7\n`);
      return readCpuTime({
        statPath,
        machineCpus: () => [cpu(atMs * 9, 0)],
        now: () => atMs,
      });
    };
    const start = read(1_000_000, 0);
    const end = read(13_500_000, 5000);

    expect(start.scope).toBe("container");
    expect(coresBetween(start, end)).toBeCloseTo(2.5);
  });

  it("come from the whole machine's busy time where there is no cgroup v2 file", () => {
    const read = (busyMs, atMs) =>
      readCpuTime({
        statPath: join(dir, "absent"),
        machineCpus: () => [cpu(busyMs, 50), cpu(busyMs, 90)],
        now: () => atMs,
      });
    const start = read(100, 0);

    expect(start.scope).toBe("machine");
    expect(coresBetween(start, read(850, 1000))).toBeCloseTo(1.5);
  });

  it("are null when nothing could be read, the scope changed or no time passed", () => {
    const missing = readCpuTime({
      statPath: join(dir, "absent"),
      machineCpus: () => [],
    });
    const at = (scope, atMs) => ({ scope, cpuMs: atMs, atMs });

    expect(missing).toBeNull();
    expect(coresBetween(missing, at("machine", 1))).toBeNull();
    expect(coresBetween(at("container", 0), at("machine", 1))).toBeNull();
    expect(coresBetween(at("machine", 1), at("machine", 1))).toBeNull();
  });

  it("are printed with what they cover", () => {
    expect(describeCores(1.26, "container", 10)).toBe(
      "1.3 of 10 cores in use in this container, or on the whole machine when run outside one, over 5 s.",
    );
    expect(describeCores(4, "machine", 10)).toContain("on the whole machine");
    expect(describeCores(null, undefined, 10)).toContain("could not be read");
  });
});
