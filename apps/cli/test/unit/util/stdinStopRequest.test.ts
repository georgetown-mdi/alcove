import { PassThrough } from "node:stream";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { STOP_ON_STDIN_END_VARIABLE } from "@alcove/cli-contract";

import { armStdinStopRequest } from "../../../src/util/stdinStopRequest";
import { recordProcessExit } from "../../exitCapture";

let runnerListeners: NodeJS.SignalsListener[];

beforeEach(() => {
  runnerListeners = process.listeners("SIGINT") as NodeJS.SignalsListener[];
  process.removeAllListeners("SIGINT");
});

afterEach(() => {
  process.removeAllListeners("SIGINT");
  for (const listener of runnerListeners) process.on("SIGINT", listener);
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
