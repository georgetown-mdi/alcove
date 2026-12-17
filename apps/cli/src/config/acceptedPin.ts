import { partnerPinConfirmed } from "@alcove/core";
import type { SigningConfig } from "@alcove/core";

import { isMap } from "yaml";

import {
  configFileRefusal,
  editConfigInPlace,
  normalizeKeyPathSpelling,
  PARTNER_PIN_CONFIRMED_WRITE,
  writeConfigInPlace,
} from "./persist";

/**
 * What {@link persistAcceptedPartnerFingerprint} did to a configuration's
 * `signing.partner_fingerprint`: wrote it where none was, replaced a
 * different one, or found it already pinned.
 */
export type AcceptedPinRefresh = "set" | "replaced" | "unchanged";

/**
 * A pin an acceptance is about to replace: the fingerprint on file and the
 * different one the invitation states.
 */
export interface PartnerPinReplacement {
  /** The configuration's `signing.partner_fingerprint`. */
  pinned: string;
  /** The fingerprint the invitation states. */
  invitation: string;
}

/**
 * The replacement accepting an invitation stating `inviterSigningFingerprint`
 * makes to a configuration pinning `pinnedFingerprint`, or `undefined` where
 * there is no pin on file, the invitation states none, or the two are equal:
 * the cases {@link persistAcceptedPartnerFingerprint} reports other than
 * `"replaced"`.
 */
export function partnerPinReplacement(
  pinnedFingerprint: string | undefined,
  inviterSigningFingerprint: string | undefined,
): PartnerPinReplacement | undefined {
  if (
    pinnedFingerprint === undefined ||
    inviterSigningFingerprint === undefined ||
    pinnedFingerprint === inviterSigningFingerprint
  )
    return undefined;
  return { pinned: pinnedFingerprint, invitation: inviterSigningFingerprint };
}

/**
 * The `signing` block a configuration an acceptance writes takes from an
 * invitation stating the inviter's fingerprint: the pin, unconfirmed until a
 * run's certificate check passes against it, under `mode: none` until the
 * operator turns signing on, so the first signed run already verifies against
 * it. Given `identityFile` (`accept --identity-file`), the block signs with
 * that file, as `alcove config set --identity-file IDENTITY_FILE
 * signing.mode=certificate` would set it.
 */
export function acceptedSigningBlock(
  inviterSigningFingerprint: string,
  identityFile?: string,
): SigningConfig {
  return identityFile === undefined
    ? {
        mode: "none",
        partnerFingerprint: inviterSigningFingerprint,
        partnerFingerprintConfirmed: false,
      }
    : {
        mode: "certificate",
        partnerFingerprint: inviterSigningFingerprint,
        partnerFingerprintConfirmed: false,
        identityFile,
      };
}

/**
 * Whether the pin a run holds after an acceptance of an invitation stating
 * `inviterSigningFingerprint` into a configuration whose `signing` block is
 * `kept` is confirmed: a pin the invitation sets or replaces is not, and one
 * it leaves as it is keeps the configuration's mark.
 */
export function acceptedPinConfirmed(
  kept: SigningConfig | undefined,
  inviterSigningFingerprint: string | undefined,
): boolean {
  if (
    inviterSigningFingerprint !== undefined &&
    inviterSigningFingerprint !== kept?.partnerFingerprint
  )
    return false;
  return partnerPinConfirmed(kept);
}

/**
 * Whether accepting an invitation stating `inviterSigningFingerprint` leaves
 * this party unsigned under a partner that signs: an invitation states a
 * fingerprint only where its inviter signs receipts, and a signing party
 * refuses a partner that presents no certificate, so the exchange is refused
 * on both sides until this party signs too. `keptSigningMode` is the signing
 * mode of the configuration an acceptance keeps, `undefined` where it keeps
 * none or the kept one has no `signing` block; a configuration an acceptance
 * writes is {@link acceptedSigningBlock}, which does not sign.
 */
export function partnerSignsWhereYouDoNot(
  inviterSigningFingerprint: string | undefined,
  keptSigningMode: SigningConfig["mode"] | undefined,
): boolean {
  return (
    inviterSigningFingerprint !== undefined && keptSigningMode !== "certificate"
  );
}

/**
 * Write the fingerprint an accepted invitation states into
 * `signing.partner_fingerprint` of the existing configuration at
 * `configPath`, replacing any pin on file: accepting a new invitation is how
 * a pin changes. A pin set or replaced is marked unconfirmed
 * (`signing.partner_fingerprint_confirmed: false`), and one already on file
 * keeps its mark. A configuration with no `signing` block takes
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
      const signing: unknown = doc.get("signing");
      if (signing === undefined || signing === null) {
        outcome = "set";
        doc.set(
          "signing",
          doc.createNode({
            mode: "none",
            partner_fingerprint: inviterSigningFingerprint,
            partner_fingerprint_confirmed: false,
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
      normalizeKeyPathSpelling(configPath, doc, PARTNER_PIN_CONFIRMED_WRITE);
      doc.setIn(PARTNER_PIN_CONFIRMED_WRITE, false);
    },
    { writes: [field, PARTNER_PIN_CONFIRMED_WRITE], write: false },
  );
  if (outcome !== "unchanged") writeConfigInPlace(configPath, serialized);
  return outcome;
}
