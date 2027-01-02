import fs from "node:fs";
import path from "node:path";

import { vi } from "vitest";

import { windowsProgramPath } from "@alcove/party-files/windowsPrograms";

/** One run of the stubbed `icacls`. */
export interface IcaclsRun {
  /** What was in `target` as it ran: a file's bytes or a folder's entries. */
  held: number;
  kind: "file" | "folder";
  target: string;
  options: Array<string>;
}

/**
 * Stand in for Windows' `icacls` and `whoami` until `vi.unstubAllEnvs`, for the
 * owner-only writer under a stubbed Windows platform: an `icacls` that changes
 * nothing, or exits with `exitCode`, and the host's own `whoami`. Off Windows a
 * path with no `/` is a name on PATH, so each is a file in `directory` whose
 * whole name is the program's Windows path. Returns the runs so far.
 */
export function stubIcacls(
  directory: string,
  exitCode = 0,
): () => Array<IcaclsRun> {
  const log = path.join(directory, "runs");
  vi.stubEnv("PATH", [directory, process.env.PATH ?? ""].join(path.delimiter));
  fs.writeFileSync(
    path.join(directory, windowsProgramPath("whoami")),
    "#!/bin/sh\nexec whoami\n",
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(directory, windowsProgramPath("icacls")),
    "#!/bin/sh\n" +
      'if [ -d "$1" ]; then kind=folder; held=$(ls -A "$1" | wc -l)\n' +
      'else kind=file; held=$(wc -c <"$1"); fi\n' +
      `printf "%s\\n" "$kind" "$held" "$@" "" >>'${log}'\nexit ${exitCode}\n`,
    { mode: 0o755 },
  );
  return () => {
    if (!fs.existsSync(log)) return [];
    return fs
      .readFileSync(log, "utf8")
      .split("\n\n")
      .filter((run) => run !== "")
      .map((run) => {
        const [kind, held, target, ...options] = run.split("\n");
        return {
          kind: kind === "folder" ? "folder" : "file",
          held: Number(held),
          target,
          options,
        };
      });
  };
}
