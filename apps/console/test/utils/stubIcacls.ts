import fs from "node:fs";
import path from "node:path";

import { vi } from "vitest";

import { windowsProgramPath } from "@alcove/party-files/windowsPrograms";

/** One run of the stubbed `icacls`. */
export interface IcaclsRun {
  /** The size of the file it was given, in bytes, as it ran. */
  bytes: number;
  file: string;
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
    '#!/bin/sh\nprintf "%s\\n" "$(wc -c <"$1" | tr -d " ")" "$@" "" >>' +
      `'${log}'\nexit ${exitCode}\n`,
    { mode: 0o755 },
  );
  return () => {
    if (!fs.existsSync(log)) return [];
    return fs
      .readFileSync(log, "utf8")
      .split("\n\n")
      .filter((run) => run !== "")
      .map((run) => {
        const [bytes, file, ...options] = run.split("\n");
        return { bytes: Number(bytes), file, options };
      });
  };
}
