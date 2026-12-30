import fs from "node:fs";

import { FINGERPRINT_REGEX } from "@alcove/signing/signing";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

/**
 * What the console says about a first authenticated contact with a partner:
 * the notice a run that pinned the certificate raises, and the failure a run
 * that could not record the pin stops on.
 *
 * The CLI's own messages name the configuration file the pin goes into, which
 * on a console run is a path inside the container the browser must never learn,
 * and the failures prescribe an edit of that file, which is not an action a
 * console operator can take. Each is rebuilt here from console copy plus, for
 * the notice, the recorded value read back out of the run's configuration
 * rather than parsed out of the CLI's sentence.
 */

/** The CLI warning source a first-contact pin rides (docs/spec/CLI_EVENTS.md). */
export const PARTNER_CERTIFICATE_PINNED_SOURCE = "partnerCertificatePinned";

/**
 * The fingerprint the run recorded, read from the configuration it ran over.
 * The CLI writes `signing.partner_fingerprint` and only then
 * emits the warning this answers, so the value is on file by the time it is
 * read.
 *
 * Re-validated against `@alcove/signing`'s canonical shape: what comes back is
 * a digest the CLI derived, but it arrives through a file, and only a canonical
 * value is shown. Any read or parse failure answers `undefined` -- the notice
 * then states the pin without the value rather than failing the run, which has
 * already disclosed nothing and may still finish.
 */
export function recordedPartnerFingerprint(
  configPath: string,
): string | undefined {
  let parsed: unknown;
  try {
    parsed = parseSensitiveYaml(
      fs.readFileSync(configPath, "utf8"),
      "the exchange configuration",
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
 * The console's own first-contact notice. It states what was pinned, its
 * fingerprint, and that the pin is saved to the working folder's `alcove.yaml`,
 * where the next exchange from that folder checks it.
 *
 * Names no path: the configuration the value went into is inside the
 * console's container, and this run's own files are the operator's downloads.
 * Where the event states the pinned certificate's ML-DSA-87 self-signature
 * was not checked (`mlDsa87NotChecked`), the notice ends on sentences saying
 * so and where it is checked.
 */
export function partnerCertificatePinnedNotice(
  fingerprint: string | undefined,
  mlDsa87NotChecked = false,
): string {
  const qualifier = mlDsa87NotChecked ? ML_DSA_87_NOT_CHECKED_QUALIFIER : "";
  return (
    "This exchange had no partner fingerprint on file, so it pinned the " +
    "signing certificate your partner presented. " +
    (fingerprint !== undefined
      ? `Your partner's fingerprint is ${fingerprint}. `
      : "") +
    "The pin is saved to alcove.yaml in your working folder, so the next " +
    "exchange from that folder checks your partner against it." +
    qualifier
  );
}

/**
 * The sentences the pin notice appends where the event states the pinned
 * certificate had only its ECDSA self-signature checked
 * (docs/spec/SIGNED_RECEIPT.md, "Limits"). They name only the checks that send
 * no data, and cover a run that writes no receipt, since the event comes
 * before the run knows whether it writes one.
 */
const ML_DSA_87_NOT_CHECKED_QUALIFIER =
  " This run checked the pinned certificate's ECDSA signature only, since it " +
  "cannot verify ML-DSA-87. To check its ML-DSA-87 signature, open " +
  "this run's receipt on the Verify an exchange " +
  "record page of the Alcove web app in Chromium, or run 'alcove record " +
  "verify' on it from the standard Alcove image, not the -fips " +
  "one. If this run writes no receipt, check the first receipt from " +
  "this partner that way before you rely on them.";

/**
 * The console's own wording for a first contact whose pin could not be
 * recorded, which the CLI refuses two ways: before connecting, where the
 * configuration's directory is not writable, and at the terms exchange, where
 * the adoption write itself fails. Neither sends any of this party's data.
 *
 * One sentence answers both, since what the operator has to do is the same:
 * each CLI message names the configuration file the pin goes into, and offers
 * an edit of that file or a writable mount of it by a path inside this
 * container, which the browser must not learn.
 */
export const PARTNER_PIN_UNRECORDABLE_FAILURE =
  "This exchange signs receipts and has no partner fingerprint on file, so it " +
  "has to record the certificate your partner presents - and this run could " +
  "not record it, so it stopped and sent none of your data. Check that your " +
  "working folder is writable, then run the exchange again. If you accepted " +
  "an invitation, a new one from your partner also works: accepting an " +
  "invitation that states their fingerprint pins it before the run.";
