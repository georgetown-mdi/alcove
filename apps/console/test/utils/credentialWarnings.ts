import fs from "node:fs";

import { onTestFinished, vi } from "vitest";

import {
  getDiagnosticSink,
  setDiagnosticSink,
} from "@alcove/untrusted-text/logger";

/** The warnings the console logs until the test ends, one string each. */
export function loggedWarnings(): () => Array<string> {
  const lines: Array<string> = [];
  const previous = getDiagnosticSink();
  setDiagnosticSink((method, _prefix, args) => {
    if (method === "warn") lines.push(args.map(String).join(" "));
  });
  onTestFinished(() => setDiagnosticSink(previous));
  return () => lines;
}

/** Make every write of a record beside `credential` fail as a full disk does,
 * with an error whose message holds both paths. */
export function refuseRecordWrite(credential: string): void {
  const renameSync = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (String(to).startsWith(`${credential}.`))
      throw Object.assign(new Error(`ENOSPC: ${String(from)} ${String(to)}`), {
        code: "ENOSPC",
      });
    renameSync(from, to);
  });
}
