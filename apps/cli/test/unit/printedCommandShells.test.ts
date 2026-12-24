import os from "node:os";

import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  shownCommandWord,
  wholeCommandArgument,
} from "@alcove/party-files/commandLine";

import {
  PASTING_SHELLS,
  PASTING_TIMEOUT_MS,
  recordingAlcove,
} from "../pastedCommand";
import type { RecordingAlcove } from "../pastedCommand";

// What each shell makes of a path in a printed command. The limits docs/CLI.md
// states for Windows (The working directory) are the cases below where a shell
// changes the path, run on the real shells by nightly_platform.yaml.

let alcove: RecordingAlcove;

beforeAll(() => {
  alcove = recordingAlcove();
}, PASTING_TIMEOUT_MS);

afterAll(() => alcove.remove());

const ENV = { ALCOVE_PASTED: "expanded" };

const inFolder = (name: string) => `C:\\exchange\\${name}\\alcove.yaml`;

/** `path` as `alcove` gets it from each form a printed command gives it in. */
function pathsRead(shell: string, path: string): string[] {
  const line = `alcove terms ${shownCommandWord(`--config-file=${path}`)} ${wholeCommandArgument(`@${path}`)} signing.identity_file=${wholeCommandArgument(path)}`;
  const [command, flag, reference, setting, ...rest] = alcove.paste(
    shell,
    line,
    {
      cwd: os.tmpdir(),
      env: ENV,
    },
  );
  expect(command).toBe("terms");
  expect(rest).toEqual([]);
  expect(flag).toMatch(/^--config-file=/);
  expect(reference).toMatch(/^@/);
  expect(setting).toMatch(/^signing\.identity_file=/);
  return [
    flag!.slice("--config-file=".length),
    reference!.slice(1),
    setting!.slice("signing.identity_file=".length),
  ];
}

const isPowerShell = (shell: string) => shell !== "cmd.exe" && shell !== "sh";

describe.each(PASTING_SHELLS)("a path in a command pasted into %s", (shell) => {
  test.each([
    "plain",
    "my exchange",
    "it's",
    "50% done",
    "R&D (2026)",
    "a,b;c=d",
    "a^b!c",
    "user@host",
    "@home",
    "share$",
    "#1 [x] {y}",
  ])(
    "is read as printed for a folder named %s",
    (name) => {
      const path = inFolder(name);
      expect(pathsRead(shell, path)).toEqual([path, path, path]);
    },
    PASTING_TIMEOUT_MS,
  );

  test.each([
    {
      holds: "%NAME% of a set variable",
      name: "%ALCOVE_PASTED%",
      changed: shell === "cmd.exe" ? "expanded" : undefined,
    },
    {
      holds: "$NAME",
      name: "a$alcovePasted",
      changed: isPowerShell(shell) ? "a" : undefined,
    },
    {
      holds: "a backtick",
      name: "a`z",
      changed: isPowerShell(shell) ? "az" : undefined,
    },
    {
      holds: "a double quote",
      name: 'Pat "PJ" Jones',
      changed: shell === "powershell.exe" ? "Pat PJ Jones" : undefined,
    },
  ])(
    "is read as the shell changes it where it holds $holds",
    ({ name, changed }) => {
      const read = inFolder(changed ?? name);
      expect(pathsRead(shell, inFolder(name))).toEqual([read, read, read]);
    },
    PASTING_TIMEOUT_MS,
  );

  test.runIf(isPowerShell(shell))(
    "is read as typed in single quotes, whatever PowerShell expands",
    () => {
      const path = inFolder("my a$alcovePasted a`z %ALCOVE_PASTED%");
      expect(
        alcove.paste(shell, `alcove terms --config-file='${path}'`, {
          cwd: os.tmpdir(),
          env: ENV,
        }),
      ).toEqual(["terms", `--config-file=${path}`]);
    },
    PASTING_TIMEOUT_MS,
  );
});
