import { describe, expect, test } from "vitest";

import { STUN_CHOICE_CASES } from "@alcove/core/testing/config/stunChoiceCases";

import {
  WERIFT_BUILT_IN_STUN_URI,
  buildPeerConfiguration,
  iceServersFromConnection,
} from "../../../src/connection/webrtc/weriftPeer";

// The CLI half of the STUN choice parity set (`@alcove/core/testing`, whose
// module header states what it holds). `apps/web` may not import `apps/cli`,
// so each app drives the set from its own test tree; the web half is
// apps/web/test/unit/recurring/stunChoiceParity.test.ts, compared against the
// same connections and so against each other. A run whose choice changes here
// leaves that one failing until the export names the server the run asks.

const RUN_CREDENTIAL = {
  username: "1893456000:run",
  credential: "run-credential",
  expiresAt: new Date("2030-01-01T00:00:00Z"),
};

const SILENT = { warn: () => {}, info: () => {} };

function chosenStunUrl(
  connection: (typeof STUN_CHOICE_CASES)[number]["connection"],
): string {
  const configuration = buildPeerConfiguration(
    iceServersFromConnection(connection, RUN_CREDENTIAL),
    SILENT,
  );
  for (const server of configuration.iceServers ?? []) {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    const stun = urls.find((url) => /^stuns?:/i.test(url));
    if (stun !== undefined) return stun;
  }
  return WERIFT_BUILT_IN_STUN_URI;
}

describe("the run asks the server the shared STUN choice set names", () => {
  for (const one of STUN_CHOICE_CASES) {
    test(one.because, () => {
      expect(chosenStunUrl(one.connection)).toBe(
        one.chosen ?? WERIFT_BUILT_IN_STUN_URI,
      );
    });
  }
});
