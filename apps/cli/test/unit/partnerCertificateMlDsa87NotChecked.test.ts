import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import type { PinnedCertificateSelfSignature } from "@alcove/core/exchange/signingChecks";

import type { WarningEvent } from "@alcove/cli-contract";

import YAML from "yaml";

import { buildPartnerCertificatePinnedEvent } from "../../src/eventStream";
import { partnerCertificatePinHandler } from "../../src/protocol";

import type { EventStreamEmitter } from "../../src/eventStream";

// A pin set to a certificate whose ML-DSA-87 self-signature this run could not
// check is told as such: a field on the event and one sentence in the message
// (docs/spec/CLI_EVENTS.md, "A pin whose ML-DSA-87 self-signature was not
// checked").

const FINGERPRINT = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

const QUALIFIER =
  "This run checked the pinned certificate's ECDSA signature only, since it " +
  "cannot verify ML-DSA-87. To check its ML-DSA-87 signature, run " +
  "'alcove record verify' on this run's receipt from the " +
  "standard Alcove image, not the -fips one. If this run writes no " +
  "receipt, check the first receipt from this partner that way before you " +
  "rely on them.";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-pin-ml-dsa-"));
});

afterEach(() => {
  fs.chmodSync(dir, 0o700);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A certificate-mode configuration with no pin. */
function writeConfig(): string {
  const configPath = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    configPath,
    [
      "signing:",
      "  mode: certificate",
      "  identity_file: /run/signing/alcove-signing-identity.json",
      YAML.stringify({
        linkage_terms: snakeizeKeys(getDefaultLinkageTerms("Agency A")),
      }),
    ].join("\n"),
  );
  return configPath;
}

/** The stderr lines and the built events the handler produces. */
function sinks() {
  const lines: Array<string> = [];
  const events: Array<WarningEvent> = [];
  const emitter = {
    partnerCertificatePinned: (
      message: string,
      selfSignature: PinnedCertificateSelfSignature,
    ) =>
      events.push(buildPartnerCertificatePinnedEvent(message, selfSignature)),
  } as unknown as EventStreamEmitter;
  const log = {
    info: (text: string) => lines.push(text),
    warn: (text: string) => lines.push(text),
  } as never;
  const emit = (fn: (e: EventStreamEmitter) => void) => fn(emitter);
  return { lines, events, log, emit };
}

/** Raise the pin notice with `selfSignature`. */
function raise(selfSignature: PinnedCertificateSelfSignature) {
  const out = sinks();
  partnerCertificatePinHandler(
    writeConfig(),
    out.log,
    out.emit,
  )(FINGERPRINT, selfSignature);
  expect(out.events).toHaveLength(1);
  expect(out.lines).toHaveLength(1);
  return { event: out.events[0]!, line: out.lines[0]! };
}

describe("a pinned certificate whose ML-DSA-87 self-signature was not checked", () => {
  test("holds the field and ends on the qualifier, on both sinks", () => {
    const { event, line } = raise("ml-dsa-87-not-checked");
    expect(event.source).toBe("partnerCertificatePinned");
    expect(event.mlDsa87SelfSignature).toBe("notChecked");
    expect(event.message.endsWith(` ${QUALIFIER}`)).toBe(true);
    expect(event.unescapedMessage?.endsWith(QUALIFIER)).toBe(true);
    expect(line.endsWith(QUALIFIER)).toBe(true);
  });

  test("with every self-signature verified holds neither", () => {
    const { event, line } = raise("verified");
    expect(event.source).toBe("partnerCertificatePinned");
    expect(event).not.toHaveProperty("mlDsa87SelfSignature");
    expect(event.message).not.toContain("ML-DSA-87");
    expect(line).not.toContain("ML-DSA-87");
  });
});
