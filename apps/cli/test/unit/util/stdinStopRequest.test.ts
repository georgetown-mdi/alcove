import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  STOPPED_RUN_RECORD_LIMIT_MS,
  STOP_ON_STDIN_END_VARIABLE,
} from "@alcove/cli-contract";

import { armStdinStopRequest } from "../../../src/util/stdinStopRequest";
import { recordProcessExit } from "../../exitCapture";

const SIGNALS = ["SIGINT", "SIGTERM"] as const;
let runnerListeners: NodeJS.SignalsListener[][];

beforeEach(() => {
  vi.useFakeTimers();
  runnerListeners = SIGNALS.map(
    (signal) => process.listeners(signal) as NodeJS.SignalsListener[],
  );
  for (const signal of SIGNALS) process.removeAllListeners(signal);
});

afterEach(() => {
  SIGNALS.forEach((signal, index) => {
    process.removeAllListeners(signal);
    for (const listener of runnerListeners[index]) process.on(signal, listener);
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ended = (stream: PassThrough): Promise<void> =>
  new Promise((resolve) => stream.once("end", () => resolve()));

test.each([undefined, "", "0", "true"])(
  "the variable at %j leaves standard input alone",
  (value) => {
    const environment = { [STOP_ON_STDIN_END_VARIABLE]: value };
    const standardInput = vi.fn(() => new PassThrough());
    armStdinStopRequest(environment, standardInput);
    expect(standardInput).not.toHaveBeenCalled();
  },
);

test("the end of standard input interrupts the run once, and its handler owns the exit", async () => {
  const exit = recordProcessExit();
  const interrupted = vi.fn();
  process.on("SIGINT", interrupted);
  const environment = { [STOP_ON_STDIN_END_VARIABLE]: "1", PATH: "/bin" };
  const stdin = new PassThrough();
  armStdinStopRequest(environment, () => stdin);
  expect(environment).toEqual({ PATH: "/bin" });
  expect(interrupted).not.toHaveBeenCalled();

  const end = ended(stdin);
  stdin.end("ignored");
  await end;
  stdin.emit("error", new Error("closed"));

  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(interrupted).toHaveBeenCalledWith("SIGINT");
  expect(exit).not.toHaveBeenCalled();
});

test("a read error on it interrupts the run too", () => {
  const interrupted = vi.fn();
  process.on("SIGINT", interrupted);
  const stdin = new PassThrough();
  armStdinStopRequest({ [STOP_ON_STDIN_END_VARIABLE]: "1" }, () => stdin);
  stdin.emit("error", new Error("the pipe broke"));
  expect(interrupted).toHaveBeenCalledTimes(1);
});

test("with no interrupt handler installed the process exits 130", async () => {
  const exit = recordProcessExit();
  const stdin = new PassThrough();
  armStdinStopRequest({ [STOP_ON_STDIN_END_VARIABLE]: "1" }, () => stdin);
  const end = ended(stdin);
  stdin.end();
  await end;
  expect(exit).toHaveBeenCalledExactlyOnceWith(130);
});

test("a run still going 9 s after the request is terminated, once", () => {
  const interrupted = vi.fn();
  const terminated = vi.fn();
  process.on("SIGINT", interrupted);
  process.on("SIGTERM", terminated);
  const stdin = new PassThrough();
  armStdinStopRequest({ [STOP_ON_STDIN_END_VARIABLE]: "1" }, () => stdin);
  vi.advanceTimersByTime(60_000);
  expect(terminated).not.toHaveBeenCalled();

  stdin.emit("error", new Error("closed"));
  vi.advanceTimersByTime(8_999);
  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(terminated).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(terminated).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  vi.advanceTimersByTime(60_000);
  expect(interrupted).toHaveBeenCalledTimes(1);
  expect(terminated).toHaveBeenCalledTimes(1);
});

test("a run that goes on to write its record is terminated at the limit, once", async () => {
  vi.resetModules();
  const fresh = await import("../../../src/util/stdinStopRequest");
  const interrupted = vi.fn(() => fresh.putOffSecondSignal());
  const terminated = vi.fn(() => fresh.putOffSecondSignal());
  process.on("SIGINT", interrupted);
  process.on("SIGTERM", terminated);
  const stdin = new PassThrough();
  fresh.armStdinStopRequest({ [STOP_ON_STDIN_END_VARIABLE]: "1" }, () => stdin);

  stdin.emit("error", new Error("closed"));
  expect(interrupted).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(STOPPED_RUN_RECORD_LIMIT_MS - 1);
  expect(terminated).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(terminated).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(2 * STOPPED_RUN_RECORD_LIMIT_MS);
  expect(terminated).toHaveBeenCalledTimes(1);
});

test("putting off the second signal of a run nothing asked to stop sends none", async () => {
  vi.resetModules();
  const fresh = await import("../../../src/util/stdinStopRequest");
  const terminated = vi.fn();
  process.on("SIGTERM", terminated);
  fresh.putOffSecondSignal();
  vi.advanceTimersByTime(2 * STOPPED_RUN_RECORD_LIMIT_MS);
  expect(terminated).not.toHaveBeenCalled();
});

test("with no terminate handler installed that run exits 143", () => {
  const exit = recordProcessExit();
  process.on("SIGINT", () => undefined);
  const stdin = new PassThrough();
  armStdinStopRequest({ [STOP_ON_STDIN_END_VARIABLE]: "1" }, () => stdin);
  stdin.emit("error", new Error("closed"));
  vi.advanceTimersByTime(9_000);
  expect(exit).toHaveBeenCalledExactlyOnceWith(143);
});

test("a process that stops at the request is not held for the second signal", () => {
  const source = new URL(
    "../../../src/util/stdinStopRequest.ts",
    import.meta.url,
  ).href;
  // It stops by running out of work, so a timer that held it would show.
  const script = `
    import { armStdinStopRequest } from ${JSON.stringify(source)};
    const work = setInterval(() => {}, 1000);
    process.on("SIGINT", () => { console.log("SIGINT"); clearInterval(work); });
    process.on("SIGTERM", () => console.log("SIGTERM"));
    armStdinStopRequest();
  `;
  const child = spawnSync(
    process.execPath,
    [
      "--import",
      pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href,
      "--input-type=module",
      "--eval",
      script,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, [STOP_ON_STDIN_END_VARIABLE]: "1" },
      input: "",
    },
  );
  expect(child.stderr).toBe("");
  expect(child.stdout).toBe("SIGINT\n");
  expect(child.status).toBe(0);
});
