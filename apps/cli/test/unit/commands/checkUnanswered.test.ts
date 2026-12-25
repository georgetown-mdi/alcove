import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { CHECK_PROBLEMS_EXIT_CODE } from "@alcove/cli-contract";

import { buildCli } from "../../../src/cliParser";
import { saveKeyFile } from "../../../src/keyFile";
import { armProcessReturnGate } from "../../../src/util/exitGate";
import { signedReceiptsOffCommandLine } from "../../signedReceiptsOffLine";
import { sharedFolderAsOpened } from "../../platformPaths";

// A folder on a hung mount: each stat or access of a path under one named
// `never-answers` is a request that never completes.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const neverAnswers = (target: unknown): boolean =>
    String(target).includes("never-answers");
  const patched = {
    ...actual,
    stat: ((target: string, ...rest: unknown[]) =>
      neverAnswers(target)
        ? new Promise(() => {})
        : (actual.stat as (...a: unknown[]) => unknown)(
            target,
            ...rest,
          )) as typeof actual.stat,
    access: ((target: string, ...rest: unknown[]) =>
      neverAnswers(target)
        ? new Promise(() => {})
        : (actual.access as (...a: unknown[]) => unknown)(
            target,
            ...rest,
          )) as typeof actual.access,
  };
  return { ...patched, default: patched };
});

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expects_output: true, share_with_partner: false },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

const GATE_BUDGET_MS = 100;

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-check-hung-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * Run `alcove check` as `src/index.ts` does, arming the process-return gate
 * once the command promise settles, and report in order each stdout write
 * handed to the reader, each exit, and what reached stderr. `process.exit`
 * does not return, so an exit before settlement ends the run there and no
 * gate is armed.
 */
async function runAsEntryPoint(args: string[]): Promise<{
  events: string[];
  stdout: string;
  stderr: string;
}> {
  const events: string[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  let settled = false;
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    events.push(`exit ${code ?? 0}`);
    if (!settled) throw new Error(`exit:${code ?? 0}`);
  }) as never);
  vi.spyOn(process.stdout, "write").mockImplementation(((
    chunk: string | Uint8Array,
    encodingOrDone?: unknown,
    done?: unknown,
  ) => {
    stdout.push(String(chunk));
    const callback =
      typeof encodingOrDone === "function" ? encodingOrDone : done;
    setImmediate(() => {
      events.push("stdout drained");
      if (typeof callback === "function") (callback as () => void)();
    });
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderr.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  const writeSync = fs.writeSync;
  vi.spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    ...rest: unknown[]
  ) => {
    if (fd !== 2)
      return (writeSync as (...a: unknown[]) => number)(fd, ...rest);
    const buf = rest[0] as Buffer;
    stderr.push(buf.toString("utf8"));
    return buf.length;
  }) as typeof fs.writeSync);

  let exited = false;
  try {
    await buildCli(args).parseAsync();
  } catch (err) {
    if (!(err instanceof Error) || !/^exit:\d+$/.test(err.message)) throw err;
    exited = true;
  }
  settled = true;
  if (!exited) {
    armProcessReturnGate(GATE_BUDGET_MS);
    await new Promise((resolve) => setTimeout(resolve, GATE_BUDGET_MS * 3));
  }
  return { events, stdout: stdout.join(""), stderr: stderr.join("") };
}

test.each([[[]], [["--json"]]])(
  "a shared folder that never answers ends the check with exit 78 once the output is out, with no held-process notice (%o)",
  async (extra) => {
    const hung = path.join(dir, "never-answers");
    const configFile = path.join(dir, "alcove.yaml");
    fs.writeFileSync(
      configFile,
      YAML.stringify({
        connection: {
          channel: "filedrop",
          path: hung,
          options: { server_connect_timeout_ms: 50 },
        },
        linkage_terms: LINKAGE_TERMS,
      }),
    );
    const { events, stdout, stderr } = await runAsEntryPoint([
      "check",
      "--config-file",
      configFile,
      ...extra,
    ]);
    expect(stdout).toContain(sharedFolderAsOpened(hung));
    expect(stderr).not.toContain("still held open");
    expect(stderr).not.toContain("report this");
    expect(events).toEqual([
      "stdout drained",
      `exit ${CHECK_PROBLEMS_EXIT_CODE}`,
    ]);
  },
);

test("a signing key that never answers with receipts off ends a clean check with exit 0", async () => {
  const shared = path.join(dir, "shared");
  fs.mkdirSync(shared);
  saveKeyFile(path.join(dir, ".alcove.key"), {
    sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM",
  });
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: {
        channel: "filedrop",
        path: shared,
        options: { server_connect_timeout_ms: 500 },
      },
      linkage_terms: LINKAGE_TERMS,
      signing: {
        mode: "none",
        identity_file: path.join(dir, "never-answers", "identity.json"),
      },
    }),
  );
  const { events, stdout } = await runAsEntryPoint([
    "check",
    "--config-file",
    configFile,
  ]);
  expect(stdout).toContain("no problems found");
  expect(stdout.split("\n")).toContain(
    signedReceiptsOffCommandLine(configFile),
  );
  expect(events).toEqual(["stdout drained", "exit 0"]);
});
