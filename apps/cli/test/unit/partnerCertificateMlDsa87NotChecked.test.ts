import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import type { PinnedCertificateSelfSignature } from "@alcove/core/exchange/signingChecks";

import { isWarningEventPartnerCertificateMove } from "@alcove/cli-contract";
import type {
  WarningEvent,
  WarningEventPartnerCertificateMove,
} from "@alcove/cli-contract";

import YAML from "yaml";

import {
  buildPartnerCertificateMoveEvent,
  buildPartnerCertificatePinnedEvent,
} from "../../src/eventStream";
import {
  partnerCertificateMoveHandlers,
  partnerCertificatePinHandler,
} from "../../src/protocol";

import type { EventStreamEmitter } from "../../src/eventStream";

// A pin set or moved to a certificate whose ML-DSA-87 self-signature this run
// could not check is told as such on each of the three notices: a field on
// the event and one sentence in the message (docs/spec/CLI_EVENTS.md, "A pin
// whose ML-DSA-87 self-signature was not checked").

const PREDECESSOR = "WiJHb37O9YMHrcF0R6g0UXgzAjW60jWYVSTgqA326yg";
const SUCCESSOR = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";
const MOVE = { predecessor: PREDECESSOR, successor: SUCCESSOR };

function qualifier(certificate: string): string {
  return (
    `This run checked ${certificate}'s ECDSA signature only, since it cannot ` +
    "verify ML-DSA-87. To check its ML-DSA-87 signature, run " +
    "'alcove receipt verify' on this run's receipt from the " +
    "standard Alcove image, not the -fips one. If this run writes no " +
    "receipt, check the first receipt from this partner that way before you " +
    "rely on them."
  );
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-pin-ml-dsa-"));
});

afterEach(() => {
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A certificate-mode configuration, pinning `pin` where given. */
function writeConfig(pin: string | undefined): string {
  const configPath = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configPath,
    [
      "signing:",
      "  mode: certificate",
      "  identity_file: /run/signing/alcove-signing-identity.json",
      ...(pin === undefined ? [] : [`  partner_fingerprint: ${pin}`]),
      YAML.stringify({
        linkage_terms: snakeizeKeys(getDefaultLinkageTerms("Agency A")),
      }),
    ].join("\n"),
  );
  return configPath;
}

/** The stderr lines and the built events the handlers produce. */
function sinks() {
  const lines: Array<string> = [];
  const events: Array<WarningEvent> = [];
  const emitter = {
    partnerCertificatePinned: (
      message: string,
      selfSignature: PinnedCertificateSelfSignature,
    ) =>
      events.push(buildPartnerCertificatePinnedEvent(message, selfSignature)),
    partnerCertificateMove: (
      source: "partnerCertificateMoved" | "partnerCertificateMoveUnrecorded",
      message: string,
      move: WarningEventPartnerCertificateMove,
      selfSignature?: PinnedCertificateSelfSignature,
    ) =>
      events.push(
        buildPartnerCertificateMoveEvent(source, message, move, selfSignature),
      ),
  } as unknown as EventStreamEmitter;
  const log = {
    info: (text: string) => lines.push(text),
    warn: (text: string) => lines.push(text),
  } as never;
  const emit = (fn: (e: EventStreamEmitter) => void) => fn(emitter);
  return { lines, events, log, emit };
}

/** Run the notice `source` names with `selfSignature`. */
function raise(
  source:
    | "partnerCertificatePinned"
    | "partnerCertificateMoved"
    | "partnerCertificateMoveUnrecorded",
  selfSignature: PinnedCertificateSelfSignature,
) {
  const out = sinks();
  if (source === "partnerCertificatePinned") {
    partnerCertificatePinHandler(
      writeConfig(undefined),
      out.log,
      out.emit,
    )(PREDECESSOR, selfSignature);
  } else {
    // A file with no pin on it does not take the move, so the unrecorded
    // notice follows.
    const handlers = partnerCertificateMoveHandlers(
      writeConfig(
        source === "partnerCertificateMoved" ? PREDECESSOR : undefined,
      ),
      out.log,
      out.emit,
      () => new Date("2026-12-16T12:00:00Z"),
    );
    if (!handlers.onPartnerCertificateMoved(MOVE, selfSignature))
      handlers.onPartnerCertificateMoveUnrecorded(MOVE, selfSignature);
  }
  expect(out.events).toHaveLength(1);
  expect(out.lines).toHaveLength(1);
  return { event: out.events[0]!, line: out.lines[0]! };
}

const SOURCES = [
  ["partnerCertificatePinned", "the pinned certificate"],
  ["partnerCertificateMoved", "the new certificate"],
  ["partnerCertificateMoveUnrecorded", "the new certificate"],
] as const;

describe("a certificate whose ML-DSA-87 self-signature was not checked", () => {
  test.each(SOURCES)(
    "%s holds the field and ends on the qualifier, on both sinks",
    (source, subject) => {
      const { event, line } = raise(source, "ml-dsa-87-not-checked");
      expect(event.source).toBe(source);
      expect(event.mlDsa87SelfSignature).toBe("notChecked");
      expect(event.message.endsWith(` ${qualifier(subject)}`)).toBe(true);
      expect(event.unescapedMessage?.endsWith(qualifier(subject))).toBe(true);
      expect(line.endsWith(qualifier(subject))).toBe(true);
    },
  );

  test.each(SOURCES)(
    "%s names only the receipt check, for a run with a receipt and one without",
    (source) => {
      const { event, line } = raise(source, "ml-dsa-87-not-checked");
      for (const text of [event.message, line]) {
        expect(text).not.toContain("run an exchange");
        expect(text).toContain(
          "run 'alcove receipt verify' on this run's receipt",
        );
        expect(text).toContain(
          "If this run writes no receipt, check the first receipt from this " +
            "partner",
        );
      }
    },
  );

  test.each(SOURCES)(
    "%s with every self-signature verified holds neither",
    (source) => {
      const { event, line } = raise(source, "verified");
      expect(event.source).toBe(source);
      expect(event).not.toHaveProperty("mlDsa87SelfSignature");
      expect(event.message).not.toContain("ML-DSA-87");
      expect(line).not.toContain("ML-DSA-87");
    },
  );

  test.each(SOURCES.slice(1))(
    "%s keeps the field beside the move, which its validator still accepts",
    (source) => {
      const { event } = raise(source, "ml-dsa-87-not-checked");
      expect(
        isWarningEventPartnerCertificateMove(event.partnerCertificateMove),
      ).toBe(true);
      expect(event.partnerCertificateMove).not.toHaveProperty(
        "mlDsa87SelfSignature",
      );
    },
  );
});
