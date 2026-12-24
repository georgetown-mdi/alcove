import fs from "node:fs";

import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

/**
 * What the console says about a first authenticated contact with a partner:
 * the notice a run that pinned the certificate raises, and the failure a run
 * that could not record the pin stops on; and about a pin the partner's
 * certificate moved.
 *
 * The CLI's own messages name the configuration file the pin goes into, which
 * on a console run is a path inside the container the browser must never learn,
 * and the failures prescribe an edit of that file, which is not an action a
 * console operator can take. Each is rebuilt here from console copy plus, for
 * the notice, the recorded value read back out of the composed configuration
 * rather than parsed out of the CLI's sentence.
 */

/** The CLI warning source a first-contact pin rides (docs/spec/CLI_EVENTS.md). */
export const PARTNER_CERTIFICATE_PINNED_SOURCE = "partnerCertificatePinned";

/**
 * The fingerprint the run recorded, read from the configuration the console
 * composed for it. The CLI writes `signing.partner_fingerprint` and only then
 * emits the warning this answers, so the value is on file by the time it is
 * read.
 *
 * Re-validated against core's canonical shape: what comes back is a digest the
 * CLI derived, but it arrives through a file, and only a canonical value is
 * shown. Any read or parse failure answers `undefined` -- the notice then
 * states the pin without the value rather than failing the run, which has
 * already disclosed nothing and may still finish.
 */
export function recordedPartnerFingerprint(
  configPath: string,
): string | undefined {
  let parsed: unknown;
  try {
    parsed = parseSensitiveYaml(
      fs.readFileSync(configPath, "utf8"),
      "the composed exchange configuration",
    );
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object") return undefined;
  const signing = (parsed as { signing?: unknown }).signing;
  if (signing === null || typeof signing !== "object") return undefined;
  const value = (signing as { partner_fingerprint?: unknown })
    .partner_fingerprint;
  return typeof value === "string" && FINGERPRINT_REGEX.test(value)
    ? value
    : undefined;
}

/**
 * The console's own first-contact notice. It states what was pinned and its
 * fingerprint. Where the run's configuration is the
 * `alcove.yaml` in the working folder (`savedToWorkingFolder`), the pin is
 * saved there and the next exchange from that folder checks it. Otherwise the
 * run's configuration was composed into the run's own folder, and the notice
 * says the next run accepts any certificate again unless the
 * operator adds the value to that file by hand, the one place the pin is set.
 *
 * Names no path: the configuration the value went into is inside the
 * console's container, and this run's own files are the operator's downloads.
 * Where the event states the pinned certificate's ML-DSA-87 self-signature
 * was not checked (`mlDsa87NotChecked`), the notice ends on sentences saying
 * so and where it is checked.
 */
export function partnerCertificatePinnedNotice(
  fingerprint: string | undefined,
  savedToWorkingFolder = false,
  mlDsa87NotChecked = false,
): string {
  const adopted =
    "This exchange had no partner fingerprint on file, so it pinned the " +
    "signing certificate your partner presented";
  const qualifier = mlDsa87NotCheckedQualifier(
    "the pinned certificate",
    mlDsa87NotChecked,
  );
  if (savedToWorkingFolder)
    return (
      `${adopted}. ` +
      (fingerprint !== undefined
        ? `Your partner's fingerprint is ${fingerprint}. `
        : "") +
      "The pin is saved to alcove.yaml in your working folder, so the next " +
      "exchange from that folder checks your partner against it." +
      qualifier
    );
  return (
    (fingerprint !== undefined
      ? `${adopted}: ${fingerprint}. That fingerprint`
      : `${adopted}. Its fingerprint`) +
    " is not saved to your alcove.yaml, so the next exchange will again " +
    "accept whatever certificate your partner presents. " +
    (fingerprint !== undefined
      ? "To make it accept only this one, add it to alcove.yaml as " +
        "signing.partner_fingerprint."
      : "To make it accept only theirs, get their fingerprint from your " +
        "partner and add it to alcove.yaml as signing.partner_fingerprint.") +
    qualifier
  );
}

/**
 * The sentences the console's pin and move notices append where the event
 * states the certificate the run now trusts had only its ECDSA self-signature
 * checked, and nothing otherwise (docs/spec/SIGNED_RECEIPT.md, "Limits").
 * They name only the checks that send no data, and cover a run that writes no
 * receipt, since the event comes before the run knows whether it writes one.
 */
function mlDsa87NotCheckedQualifier(
  certificate: string,
  mlDsa87NotChecked: boolean,
): string {
  return mlDsa87NotChecked
    ? ` This run checked ${certificate}'s ECDSA signature only, since it ` +
        "cannot verify ML-DSA-87. To check its ML-DSA-87 signature, open " +
        "this run's receipt on the Verify an exchange " +
        "record page of the Alcove web app in Chromium, or run 'alcove receipt " +
        "verify' on it from the standard Alcove image, not the -fips " +
        "one. If this run writes no receipt, check the first receipt from " +
        "this partner that way before you rely on them."
    : "";
}

/**
 * The console's own wording for a first contact whose pin could not be
 * recorded, which the CLI refuses two ways: before connecting, where the
 * configuration's directory is not writable, and at the terms exchange, where
 * the adoption write itself fails. Neither sends any of this party's data.
 *
 * One sentence answers both, since what the operator has to do is the same:
 * each CLI message names the configuration file the pin goes into, and offers
 * an edit of that file or a writable mount of it -- a path inside this
 * container, and two remedies a console operator cannot act on, since the
 * console writes the configuration each run is driven by itself.
 */
export const PARTNER_PIN_UNRECORDABLE_FAILURE =
  "This exchange signs receipts and has no partner fingerprint on file, so it " +
  "has to record the certificate your partner presents - and this run could " +
  "not record it, so it stopped and sent none of your data. Check that your " +
  "working folder is writable, then run the exchange again. If you accepted " +
  "an invitation, a new one from your partner also works: accepting an " +
  "invitation that states their fingerprint pins it before the run.";

/** The CLI warning source of a moved pin the run recorded
 * (docs/spec/CLI_EVENTS.md). */
export const PARTNER_CERTIFICATE_MOVED_SOURCE = "partnerCertificateMoved";

/** The CLI warning source of a moved pin the run could not record. */
export const PARTNER_CERTIFICATE_MOVE_UNRECORDED_SOURCE =
  "partnerCertificateMoveUnrecorded";

/** The fingerprints of a moved pin, as the relayed event states them. */
export interface PartnerCertificateMoveFingerprints {
  predecessor: string;
  successor: string;
  dropped?: string;
}

/** What both console notices of a moved pin open with. */
const PARTNER_CERTIFICATE_MOVED_LEAD =
  "Your partner's signing certificate changed, and their pinned certificate " +
  "signed a statement naming the new one, so this run continues with it.";

/**
 * Where a moved pin went, for the console's notice of it: `saved` where the
 * CLI recorded it in the working folder's `alcove.yaml`, `unsaved` where a run
 * of that file could not record it, and `composed` where the run's
 * configuration was composed into the run's own folder, which no later run
 * reads.
 */
export type PartnerCertificateMoveRecording = "saved" | "unsaved" | "composed";

/**
 * The console's own notice of a pin a verified succession moved. A `saved`
 * move states the two values saved to the working folder's `alcove.yaml`. Any
 * other states the two settings, with `replacedOn` as the date, that record
 * the move there. An `unsaved` move names no cause, since the event does not
 * state one, and sends the operator to any change of the signing settings
 * before it offers the two. `move` is absent where the relayed event held no
 * valid fingerprints. Where the event states the successor's ML-DSA-87
 * self-signature was not checked (`mlDsa87NotChecked`), the notice ends on
 * sentences saying so and where it is checked.
 *
 * Names no path, as {@link partnerCertificatePinnedNotice} does not.
 */
export function partnerCertificateMoveNotice(
  move: PartnerCertificateMoveFingerprints | undefined,
  recording: PartnerCertificateMoveRecording,
  replacedOn: string,
  mlDsa87NotChecked = false,
): string {
  const qualifier = mlDsa87NotCheckedQualifier(
    "the new certificate",
    mlDsa87NotChecked,
  );
  if (recording === "saved")
    return (
      `${PARTNER_CERTIFICATE_MOVED_LEAD} ` +
      (move !== undefined
        ? `The new fingerprint, ${move.successor}, is saved to alcove.yaml ` +
          "in your working folder as signing.partner_fingerprint, and the " +
          `replaced one, ${move.predecessor}, as signing.partner_predecessor` +
          (move.dropped !== undefined
            ? `, in place of ${move.dropped}. `
            : ". ")
        : "The change is saved to alcove.yaml in your working folder. ") +
      "The next exchange from that folder checks your partner against the " +
      "new fingerprint." +
      qualifier
    );
  const unsaved = recording === "unsaved";
  return (
    `${PARTNER_CERTIFICATE_MOVED_LEAD} The change is not saved to ` +
    (unsaved ? "alcove.yaml in your working folder. " : "your alcove.yaml. ") +
    (move !== undefined
      ? `Pinned fingerprint: ${move.predecessor}. New fingerprint: ` +
        `${move.successor}. ` +
        (unsaved
          ? "Check whether the signing settings in alcove.yaml were changed " +
            "since this run started. If they were not changed on purpose, set "
          : "To save it, set ") +
        `signing.partner_fingerprint in alcove.yaml to ${move.successor}, ` +
        `and signing.partner_predecessor to fingerprint: ${move.predecessor} ` +
        `and replaced_on: ${replacedOn}.`
      : "To save it, get the new fingerprint from your partner and set it " +
        "in alcove.yaml as signing.partner_fingerprint.") +
    qualifier
  );
}
