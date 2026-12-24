import { execFileSync, execSync } from "node:child_process";
import type { ExecSyncOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The shells an operator pastes a printed command into on this system. */
export const PASTING_SHELLS: ReadonlyArray<string> =
  process.platform === "win32"
    ? ["cmd.exe", "powershell.exe", "pwsh.exe"]
    : ["sh"];

/** Time for several shells to start, each taking seconds on a CI runner. */
export const PASTING_TIMEOUT_MS = 60_000;

const RECORD_ARGUMENTS = `
const fs = require("node:fs");
const path = require("node:path");
const [, command, ...rest] = process.argv;
fs.writeFileSync(
  process.env.PASTED_ARGUMENTS_FILE,
  JSON.stringify([path.basename(command), ...rest]),
);
process.exit(0);
`;

/** An `alcove` program that records its arguments and does nothing else. */
export interface RecordingAlcove {
  /**
   * The arguments `alcove` gets where `line` is pasted into `shell` in the
   * folder `cwd`, with `env` added to the environment.
   */
  paste: (
    shell: string,
    line: string,
    options: { cwd: string; env?: Record<string, string> },
  ) => string[];
  remove: () => void;
}

/**
 * Set up a {@link RecordingAlcove}. It is Node.js itself under the name
 * `alcove`, since the installed Windows command is a program rather than a
 * script and a script's arguments are read a second time by Command Prompt.
 */
export function recordingAlcove(): RecordingAlcove {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-pasted-"));
  const recorder = path.join(root, "record.cjs");
  const record = path.join(root, "arguments.json");
  fs.writeFileSync(recorder, RECORD_ARGUMENTS);
  if (process.platform === "win32")
    fs.copyFileSync(process.execPath, path.join(root, "alcove.exe"));
  else fs.symlinkSync(process.execPath, path.join(root, "alcove"));
  return {
    paste(shell, line, { cwd, env }) {
      fs.rmSync(record, { force: true });
      runLine(shell, line, {
        cwd,
        env: {
          ...process.env,
          ...env,
          PATH: `${root}${path.delimiter}${process.env.PATH ?? ""}`,
          NODE_OPTIONS: `--require ${JSON.stringify(recorder)}`,
          PASTED_ARGUMENTS_FILE: record,
        },
      });
      return JSON.parse(fs.readFileSync(record, "utf8")) as string[];
    },
    remove: () =>
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 }),
  };
}

/** Run `line` in `shell`: Node.js hands Command Prompt and `sh` a line as it
 * stands, and PowerShell takes one encoded. */
function runLine(
  shell: string,
  line: string,
  options: Pick<ExecSyncOptions, "cwd" | "env">,
): void {
  if (shell === "sh" || shell === "cmd.exe")
    execSync(line, { ...options, shell, stdio: "pipe" });
  else
    execFileSync(
      shell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(line, "utf16le").toString("base64"),
      ],
      { ...options, stdio: "pipe" },
    );
}
