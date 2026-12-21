import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { arch, availableParallelism, cpus, loadavg, platform } from "node:os";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** One measured call's resident memory, in bytes. */
export interface ResidentSetMemory {
  readonly measure: "resident set";
  readonly beforeBytes: number;
  readonly peakBytes: number;
  readonly addedLowerBytes: number;
  readonly addedUpperBytes: number;
  /** Whether the high-water mark was reset before the call. */
  readonly highWaterReset: boolean;
}

/** Forces a full collection of the calling thread's heap. */
export function collectGarbage(): void {
  setFlagsFromString("--expose-gc");
  (runInNewContext("gc") as () => void)();
}

const RESET_SLACK_BYTES = 1_048_576;

const statusBytes = (field: "VmRSS" | "VmHWM"): number => {
  const status = readFileSync("/proc/self/status", "utf8");
  const match = new RegExp(`^${field}:\\s+(\\d+) kB$`, "m").exec(status);
  if (!match) throw new Error(`/proc/self/status has no ${field}`);
  return Number(match[1]) * 1024;
};

/**
 * Measures the process's peak resident set between {@link begin} and
 * {@link end}, every thread included. Linux resets the high-water mark first
 * (/proc/self/clear_refs). Elsewhere, or if the reset fails, `highWaterReset`
 * is false: a peak above the earlier mark is still the call's, and one at it
 * leaves only an upper bound.
 */
export class ResidentSetMeter {
  private beforeBytes = 0;
  private highWaterBeforeBytes = 0;
  private highWaterReset = false;

  private residentBytes(): number {
    if (platform() === "linux") return statusBytes("VmRSS");
    if (platform() === "win32") return process.memoryUsage.rss();
    // On macOS process.memoryUsage.rss() is not the quantity maxRSS peaks at.
    const rss = execFileSync("ps", ["-o", "rss=", "-p", String(process.pid)], {
      encoding: "utf8",
    });
    return Number(rss) * 1024;
  }

  private highWaterBytes(): number {
    return platform() === "linux"
      ? statusBytes("VmHWM")
      : process.resourceUsage().maxRSS * 1024;
  }

  begin(): void {
    collectGarbage();
    if (platform() === "linux") {
      try {
        writeFileSync("/proc/self/clear_refs", "5");
        // Read back, since a kernel or container may accept the write and
        // leave the mark where it was.
        this.highWaterReset =
          this.highWaterBytes() - this.residentBytes() < RESET_SLACK_BYTES;
      } catch {
        this.highWaterReset = false;
      }
    }
    this.highWaterBeforeBytes = this.highWaterBytes();
    this.beforeBytes = this.residentBytes();
  }

  end(): ResidentSetMemory {
    const peakBytes = this.highWaterBytes();
    const added = Math.max(0, peakBytes - this.beforeBytes);
    const peakIsTheCalls =
      this.highWaterReset || peakBytes > this.highWaterBeforeBytes;
    return {
      measure: "resident set",
      beforeBytes: this.beforeBytes,
      peakBytes,
      addedLowerBytes: peakIsTheCalls ? added : 0,
      addedUpperBytes: added,
      highWaterReset: this.highWaterReset,
    };
  }
}

/** What a bench record states about the engine and machine it ran on. */
export interface HostDescription {
  readonly engineVersion: string;
  readonly host: string;
  readonly cpu: string;
  readonly hardwareThreads: number;
  readonly nodeVersion: string;
  readonly loadAverageOneMinute: number;
}

function hostName(): string {
  if (platform() !== "linux") return `${platform()}-${arch()}`;
  const { header } = process.report.getReport() as {
    header: { glibcVersionRuntime?: string };
  };
  return `linux-${arch()}-${header.glibcVersionRuntime ? "glibc" : "musl"}`;
}

/** This machine, and the engine whose package entry is at `engineEntryUrl`. */
export function describeHost(engineEntryUrl: string): HostDescription {
  const manifest = fileURLToPath(new URL("package.json", engineEntryUrl));
  return {
    engineVersion: (
      JSON.parse(readFileSync(manifest, "utf8")) as { version: string }
    ).version,
    host: hostName(),
    cpu: cpus()[0]?.model.trim() ?? "unknown",
    hardwareThreads: availableParallelism(),
    nodeVersion: process.version,
    loadAverageOneMinute: loadavg()[0]!,
  };
}

/** Flag `--name`'s `text` as a whole number of at least `least`, or a throw. */
export function wholeNumber(name: string, text: string, least: number): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < least)
    throw new Error(`--${name} takes a whole number of at least ${least}`);
  return value;
}
