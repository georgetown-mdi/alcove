import fs from "node:fs";
import path from "node:path";

import { vi } from "vitest";

/** One run of the stubbed `icacls`. */
export interface IcaclsRun {
  /** The size of the file it was given, in bytes, as it ran. */
  bytes: number;
  file: string;
  options: Array<string>;
}

/**
 * Put an `icacls` that changes nothing first on the PATH until
 * `vi.unstubAllEnvs`, for the owner-only writer under a stubbed Windows
 * platform. Returns the runs so far.
 */
export function stubIcacls(directory: string): () => Array<IcaclsRun> {
  const log = path.join(directory, "runs");
  fs.writeFileSync(
    path.join(directory, "icacls"),
    '#!/bin/sh\nprintf "%s\\n" "$(wc -c <"$1" | tr -d " ")" "$@" "" >>' +
      `'${log}'\n`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", [directory, process.env.PATH ?? ""].join(path.delimiter));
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
