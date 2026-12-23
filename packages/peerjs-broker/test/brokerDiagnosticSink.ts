import { getLogger } from "@alcove/untrusted-text/logger";

import type { SignalingDiagnosticSink } from "../src/contrib/index.ts";

const log = getLogger("peerjs-broker");

/**
 * A broker diagnostic sink that writes through a prefixed
 * `@alcove/untrusted-text` logger, so a test capturing that package's
 * diagnostic sink picks the broker's lines out by their context. The text
 * arrives escaped, capped and rate limited from the broker's diagnostics
 * module, so it is written as it stands.
 */
export const brokerDiagnosticSink: SignalingDiagnosticSink = (message) => {
  log.warn(message);
};
