import { describe, expect, it } from "vitest";

import { DIAGNOSTIC_RATE_LIMIT_WINDOW_MS } from "@alcove/peerjs-broker/diagnostics";

import { RELAY_FAULT_REPORT_WINDOW_MS } from "../src/protocol.ts";

describe("the relay's fault report window", () => {
  it("uses the signaling broker's diagnostics window", () => {
    expect(RELAY_FAULT_REPORT_WINDOW_MS).toBe(DIAGNOSTIC_RATE_LIMIT_WINDOW_MS);
  });
});
