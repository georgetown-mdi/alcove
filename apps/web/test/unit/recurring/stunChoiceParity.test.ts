import { describe, expect, test } from "vitest";

import { STUN_CHOICE_CASES } from "@alcove/connection-settings/testing/stunChoiceCases";

import {
  CLI_BUILT_IN_STUN_URI,
  stunExportLine,
} from "@recurring/managedCronExportModel";

import type { ConnectionConfig } from "@alcove/connection-settings/connection";

// The web half of the STUN choice parity set (the library module
// imported above states what it holds). `apps/web` may not import `apps/cli`,
// so each app drives the set from its own test tree; the CLI half is
// apps/cli/test/unit/connection/stunChoiceParity.test.ts, compared against the
// same connections and so against each other. A change to the export's choice
// here leaves that one failing until the run asks the server the export names.

/** The url the export's line names in parentheses as the server a run asks. */
function namedStunUrl(
  connection: (typeof STUN_CHOICE_CASES)[number]["connection"],
): string {
  const exported: ConnectionConfig = {
    channel: "webrtc",
    server: { host: "signaling.example.org" },
    role: "inviter",
    ...connection,
  };
  const line = stunExportLine(exported, "alcove.yaml");
  const named = /\((stuns?:[^)]*)\)/.exec(line);
  if (named === null)
    throw new Error(`the export line names no STUN url: ${line}`);
  return named[1];
}

describe("the export names the server the shared STUN choice set names", () => {
  for (const one of STUN_CHOICE_CASES) {
    test(one.because, () => {
      expect(namedStunUrl(one.connection)).toBe(
        one.chosen ?? CLI_BUILT_IN_STUN_URI,
      );
    });
  }
});
