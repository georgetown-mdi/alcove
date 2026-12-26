import { jobEmptyResponse, jobJsonResponse } from "@jobs/gate";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";

import type { JsonLineChildResult } from "@jobs/jsonLineChild";

/**
 * A route's answer to a CLI command run over the working folder's
 * `alcove.yaml` for the JSON line it prints: `{ present: false }` where the
 * name holds nothing, and otherwise `{ present: true, ...line }`, the line
 * passed through as printed. A refusal by `command` is a `400 { error,
 * cliMessage }`, `error` being `refused` and `cliMessage` the command's
 * labelled stderr tail or null where it wrote none, and a child that could not
 * run or printed no line this console reads is a `500`.
 */
export function jsonLineResponse(
  result: { kind: "absent" } | JsonLineChildResult<object>,
  { command, refused }: { command: string; refused: string },
): Response {
  switch (result.kind) {
    case "absent":
      return jobJsonResponse({ present: false });
    case "printed":
      return jobJsonResponse({ present: true, ...result.line });
    case "refused":
      return jobJsonResponse(
        {
          error: refused,
          cliMessage: refusalCliMessage(command, result.stderrTail),
        },
        400,
      );
    case "failed":
      return jobEmptyResponse(500);
  }
}
