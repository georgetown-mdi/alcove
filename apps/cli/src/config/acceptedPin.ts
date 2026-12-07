import type { SigningConfig } from "@alcove/core";

import { isMap } from "yaml";

import { writeFileOwnerOnly } from "../fileUtils";
import {
  configFileRefusal,
  editConfigInPlace,
  normalizeKeyPathSpelling,
} from "./persist";

/**
 * What {@link persistAcceptedPartnerFingerprint} did to a configuration's
 * `signing.partner_fingerprint`: wrote it where none was, replaced a
 * different one, or found it already pinned.
 */
export type AcceptedPinRefresh = "set" | "replaced" | "unchanged";

/**
 * The `signing` block a configuration an acceptance writes takes from an
 * invitation stating the inviter's fingerprint: the pin, under `mode: none`
 * until the operator turns signing on, so the first signed run already
 * verifies against it.
 */
export function acceptedSigningBlock(
  inviterSigningFingerprint: string,
): SigningConfig {
  return { mode: "none", partnerFingerprint: inviterSigningFingerprint };
}

/**
 * Write the fingerprint an accepted invitation states into
 * `signing.partner_fingerprint` of the existing configuration at
 * `configPath`, replacing any pin on file: accepting a new invitation is how
 * a pin changes. A configuration with no `signing` block takes
 * {@link acceptedSigningBlock}. Every other key is left as it is, through
 * {@link editConfigInPlace}, and the file is written only when the pin
 * changed.
 *
 * @throws {UsageError} when `signing` is present but not a mapping, or the
 *   file cannot be read, parsed, or written.
 */
export function persistAcceptedPartnerFingerprint(
  configPath: string,
  inviterSigningFingerprint: string,
): AcceptedPinRefresh {
  // Widened by the assertion: the edit callback assigns it, which control-flow
  // narrowing does not follow.
  let outcome = "unchanged" as AcceptedPinRefresh;
  const field = ["signing", "partner_fingerprint"];
  const serialized = editConfigInPlace(
    configPath,
    (doc) => {
      normalizeKeyPathSpelling(configPath, doc, field);
      const signing: unknown = doc.get("signing");
      if (signing === undefined || signing === null) {
        outcome = "set";
        doc.set(
          "signing",
          doc.createNode({
            mode: "none",
            partner_fingerprint: inviterSigningFingerprint,
          }),
        );
        return;
      }
      if (!isMap(signing))
        throw configFileRefusal(
          configPath,
          "could not be updated to pin the inviter's signing fingerprint: " +
            "signing must be a mapping.",
        );
      const existing: unknown = doc.getIn(field);
      if (existing === inviterSigningFingerprint) return;
      outcome =
        existing === undefined || existing === null ? "set" : "replaced";
      doc.setIn(field, inviterSigningFingerprint);
    },
    { write: false },
  );
  if (outcome !== "unchanged") writeFileOwnerOnly(configPath, serialized);
  return outcome;
}
