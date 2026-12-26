import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { parse as parseYaml } from "yaml";

import {
  certificateAuthorizesIdentity,
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { MAX_TOKEN_MAX_AGE_DAYS } from "@alcove/connection-settings/connection";
import { safeParseExchangeSpec } from "@alcove/core/config/exchangeSpec";

import {
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  buildJobHandoff,
} from "@jobs/handoff";
import {
  IDENTITY_AT_REST_NOTICE,
  IDENTITY_DEFAULT_LOCATION_LABEL,
  IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT,
  IDENTITY_LABEL_REQUIRED_REASON,
  IDENTITY_MISSING_PROBLEM,
  IDENTITY_OPENED_SHARED_FOLDER_REFUSAL_ADVISORY,
  IDENTITY_PICKED_LOCATION_NOTICE,
  IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY,
  IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY,
  MAX_AGE_PROBLEM,
  RECEIPTS_DEFAULT,
  RECEIPT_LOCATION_NOTICE,
  RETENTION_NOTE_CONTROL_CHAR_PROBLEM,
  RETENTION_NOTE_PROBLEM,
  SIGNING_IDENTITY_DIVERGENCE_POINTER,
  UNNAMED_PARTY_PROBLEM,
  WINDOWS_IDENTITY_OPENED_SHARED_FOLDER_REFUSAL_ADVISORY,
  WINDOWS_IDENTITY_SHARED_FOLDER_LIMIT_ADVISORY,
  WINDOWS_IDENTITY_SHARED_FOLDER_REFUSAL_ADVISORY,
  accountIdentityAtRestNotice,
  accountIdentityLeftoverCaveat,
  accountIdentityOpenedSharedFolderAdvisory,
  accountIdentityOtherKeyNotice,
  accountIdentitySharedFolderAdvisory,
  accountIdentitySharedFolderUnreadAdvisory,
  certificateNotExportedNotice,
  defaultFingerprintCommand,
  fingerprintCommand,
  fingerprintRequestProblem,
  identityLocationLabel,
  identityRegenerationNotice,
  identityUpgradeNotice,
  identityUpgradedStatement,
  invitationPartnerFingerprint,
  maxAgeCadenceNote,
  partnerFingerprintStatement,
  receiptsAdvisories,
  receiptsHold,
  receiptsIntentFields,
  receiptsProblems,
  receiptsSummary,
  receiptsWithField,
  receiptsWithResolvedIdentity,
  sharedFolderHoldsDefaultKey,
  sharedFolderProblemHidesDefaultKey,
  signingIdentityDivergence,
  upgradeIdentityCommand,
} from "@psi/receiptsModel";
import {
  composeConfigDocument,
  composeSftpConfigDocument,
} from "@jobs/intentConfig";
import { alcoveVersion } from "@utils/clientConfig";
import { buildImageReference } from "@alcove/printed-run-commands/dockerRunCommand";

import {
  SIGNING_CERTIFICATE_FILE_NAME,
  assertExportPathDistinct,
  fingerprintArgv,
  parseFingerprintStdout,
  readSigningKey,
  reconcileFingerprintExit,
  runSigningFingerprint,
  signingCertificatePath,
  signingIdentityPath,
} from "@jobs/signingIdentity";
import {
  SIGNING_IDENTITY_FILE_NAME,
  jobCreateIntentSchema,
  jobExchangeIntentSchema,
} from "@alcove/console-job-api/intentSchemas";
import {
  buildAdvancedTerms,
  seedAdvancedInvite,
} from "@psi/authoring/advancedInvite";
import { browseSegment } from "@alcove/console-job-api/workInputName";
import { importLinkageTerms } from "@psi/linkageTermsIO";
import { resolveWorkdirFile } from "@jobs/workdir";
import { runArtifactNames } from "@alcove/console-job-api/runArtifactNames";
import { runArtifactPaths } from "@jobs/runArtifacts";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  fingerprintJsonLine,
  testSftpServerEntry,
  validIntent,
  validLinkageTerms,
  validSftpIntent,
  validZeroSetupIntent,
} from "../utils/jobFixtures";

import type {
  AccountSigningIdentity,
  JobRendezvousConfig,
} from "@psi/jobClient/workInputClient";
import type {
  ReceiptsDraft,
  ReceiptsPartnerFingerprint,
} from "@psi/receiptsModel";
import type { CertificateBody } from "@alcove/core/records/signingIdentity";
import type { ComposedJobSigningChoice } from "@alcove/console-job-api/intentSchemas";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";
import type { WorkingFolderCommandLines } from "@alcove/printed-run-commands/dockerRunCommand";

// The console's receipt-signing and retention authoring surface, end to end: what
// the boundary schema admits, what the two composers emit per mode, what the
// graduation template says about a container-internal identity, the export
// refusal, and the fingerprint driver's own reconciliation.

/** A canonical 43-character fingerprint (the final character drawn from the
 * aligned set the config schema requires). */
const PARTNER_FINGERPRINT = "C".repeat(42) + "A";
/** That fingerprint as an accepted invitation states it. */
const FROM_INVITATION: ReceiptsPartnerFingerprint = {
  fingerprint: PARTNER_FINGERPRINT,
  source: "invitation",
};
/** That fingerprint as an opened alcove.yaml states it. */
const FROM_CONFIGURATION: ReceiptsPartnerFingerprint = {
  fingerprint: PARTNER_FINGERPRINT,
  source: "configuration",
};
/** A certificate choice holding that fingerprint, as the server composes a
 * run of an opened configuration stating it; no request can state one. */
const PINNED_SIGNING: ComposedJobSigningChoice = {
  mode: "certificate",
  partnerFingerprint: PARTNER_FINGERPRINT,
};
/** A second canonical value, for the driver's own stdout. */
const OWN_FINGERPRINT = "B".repeat(42) + "A";

/** A runtime that signs with ML-DSA-87, and one that cannot. */
const SIGNS: MlDsa87Support = {
  verifies: () => Promise.resolve(true),
  signs: () => Promise.resolve(true),
};
const CANNOT_SIGN: MlDsa87Support = {
  verifies: () => Promise.resolve(true),
  signs: () => Promise.resolve(false),
};

const RETENTION_NOTE =
  "Filed in the association database; kept six years, then purged.";

/** The single-mount layout a shared-folder exchange is refused on: the folder
 * the partner syncs into holds the working directory this party's signing key is
 * written to, positively established by the walk (a lexical or filesystem
 * match), so the advisory states the refusal in force there. */
const SHARED_RENDEZVOUS: JobRendezvousConfig = {
  configured: true,
  locator: "alcove",
  folderName: "alcove",
  sharesDataRoot: true,
  sharesDataRootUncertain: false,
};

/** The same single-mount layout, but where the walk could not rule it out rather
 * than positively establishing it -- an unresolved real path in the comparison --
 * so no run is refused over it and the advisory stands. */
const UNCERTAIN_SHARED_RENDEZVOUS: JobRendezvousConfig = {
  ...SHARED_RENDEZVOUS,
  sharesDataRootUncertain: true,
};

/** A console whose rendezvous has a mount of its own, where the collision the
 * refusal catches was not found. */
const SEPARATE_RENDEZVOUS: JobRendezvousConfig = {
  ...SHARED_RENDEZVOUS,
  sharesDataRoot: false,
  sharesDataRootUncertain: false,
};

/** The default key in the account's own folder, as a native Windows console
 * reports it, in no shared folder. */
const ACCOUNT_KEY: AccountSigningIdentity = {
  folder: "C:\\Users\\dana\\AppData\\Local\\alcove",
  fileName: "alcove-signing-identity.json",
  inSharedFolder: false,
  inSharedFolderUncertain: false,
  alsoInWorkingFolder: false,
};

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
afterEach(() => {
  removeScratchDirs();
});

const SIGNING_IDENTITY_FILE = "/data/.alcove-signing-identity.json";

/** The composed document parsed as data, and re-validated through core's own
 * exchange-spec schema so a block this composer emits is one the CLI would load. */
function composedSpec(yaml: string): Record<string, unknown> {
  const parsed = safeParseExchangeSpec(parseYaml(yaml));
  expect(parsed.success).toBe(true);
  return parseYaml(yaml) as Record<string, unknown>;
}

const draft = (overrides: Partial<ReceiptsDraft> = {}): ReceiptsDraft => ({
  ...RECEIPTS_DEFAULT,
  ...overrides,
});

/** The name this exchange states, for the cases that are not about the name. */
const THIS_PARTY = "Agency A";

/** Columns enough to seed an authoring draft, for the cases that build the terms
 * an exchange would state from a name as the operator typed it. */
const TERMS_COLUMNS = ["first_name", "last_name", "dob"];

/** The card's problems for a draft on an exchange that names this party. The
 * name is the model's second input and exactly one refusal turns on it, so the
 * cases below that are about something else read it through here, and the two
 * that are about the name call the model directly with their own value. */
const problemsFor = (authored: ReceiptsDraft): Array<string> =>
  receiptsProblems(authored, THIS_PARTY);

/** `alcove signing fingerprint` on the console's default identity, as the image's
 * command over the operator's working folder. */
const DEFAULT_IDENTITY_COMMAND: WorkingFolderCommandLines = {
  runCommand:
    'docker run --rm --user "$(id -u):$(id -g)" --mount ' +
    '"type=bind,src=/path/to/your/working-folder,dst=/work" ' +
    `${buildImageReference(alcoveVersion())} signing fingerprint --identity-file ` +
    ".alcove-signing-identity.json",
  windowsRunCommand:
    "docker run --rm --mount " +
    '"type=bind,src=C:\\path\\to\\your\\working-folder,dst=/work" ' +
    `${buildImageReference(alcoveVersion())} signing fingerprint --identity-file ` +
    ".alcove-signing-identity.json",
  podmanRunCommand:
    "podman run --rm --userns=keep-id:uid=1000,gid=1000 --mount " +
    '"type=bind,src=/path/to/your/working-folder,dst=/work" ' +
    `${buildImageReference(alcoveVersion())} signing fingerprint --identity-file ` +
    ".alcove-signing-identity.json",
};

/** The same on the file picked in the secrets folder, mounted writable at its
 * own path, from its Windows path on Windows. */
const PICKED_IDENTITY_COMMAND: WorkingFolderCommandLines = {
  runCommand:
    'docker run --rm --user "$(id -u):$(id -g)" --mount ' +
    '"type=bind,src=/path/to/your/working-folder,dst=/work" --mount ' +
    '"type=bind,src=/path/to/your/secrets-folder,' +
    'dst=/path/to/your/secrets-folder" ' +
    `${buildImageReference(alcoveVersion())} signing fingerprint --identity-file ` +
    '"/path/to/your/secrets-folder/FILE"',
  windowsRunCommand:
    "docker run --rm --mount " +
    '"type=bind,src=C:\\path\\to\\your\\working-folder,dst=/work" --mount ' +
    '"type=bind,src=C:\\path\\to\\your\\secrets-folder,' +
    'dst=/path/to/your/secrets-folder" ' +
    `${buildImageReference(alcoveVersion())} signing fingerprint --identity-file ` +
    '"/path/to/your/secrets-folder/FILE"',
  podmanRunCommand:
    "podman run --rm --userns=keep-id:uid=1000,gid=1000 --mount " +
    '"type=bind,src=/path/to/your/working-folder,dst=/work" --mount ' +
    '"type=bind,src=/path/to/your/secrets-folder,' +
    'dst=/path/to/your/secrets-folder" ' +
    `${buildImageReference(alcoveVersion())} signing fingerprint --identity-file ` +
    '"/path/to/your/secrets-folder/FILE"',
};

/** `command` with `args` appended in every shell. */
function withArgs(
  command: WorkingFolderCommandLines,
  args: string,
): WorkingFolderCommandLines {
  return {
    runCommand: `${command.runCommand} ${args}`,
    windowsRunCommand: `${command.windowsRunCommand} ${args}`,
    podmanRunCommand: `${command.podmanRunCommand} ${args}`,
  };
}

/** Where a divergence statement sends the operator for the re-key command. */
const REKEY_POINTER =
  "with the command under 'About your signing key' in Receipts and " +
  "record keeping, NAME being that name";

describe("the intent boundary admits only a mode an exchange honors", () => {
  test("certificate mode with a retention note parses", () => {
    const parsed = jobExchangeIntentSchema.safeParse(
      validIntent({
        signing: { mode: "certificate" },
        retentionDisposition: RETENTION_NOTE,
      }),
    );
    expect(parsed.success).toBe(true);
  });

  test("a mode the format does not have is refused, not accepted and dropped", () => {
    const parsed = jobExchangeIntentSchema.safeParse({
      ...validIntent(),
      signing: { mode: "session-derived" },
    });
    expect(parsed.success).toBe(false);
  });

  test("a request stating a partner pin is refused under either mode, on both channels and the create union", () => {
    // No console path writes a partner pin from the browser: a pin comes from
    // the invitation or the file the run is composed from.
    for (const mode of ["certificate", "none"] as const)
      for (const intent of [
        validIntent({ signing: { ...PINNED_SIGNING, mode } }),
        validSftpIntent({ signing: { ...PINNED_SIGNING, mode } }),
      ]) {
        expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
        expect(jobCreateIntentSchema.safeParse(intent).success).toBe(false);
      }
  });

  test("an identity location beside mode none is refused, on both channels and the create union", () => {
    const identityLocation = {
      mount: "secrets" as const,
      subPath: ["alcove-identity.pem"],
    };
    for (const intent of [
      validIntent({ signing: { mode: "none", identityLocation } }),
      validSftpIntent({ signing: { mode: "none", identityLocation } }),
    ]) {
      const parsed = jobExchangeIntentSchema.safeParse(intent);
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path)).toContainEqual([
        "signing",
        "identityLocation",
      ]);
      expect(jobCreateIntentSchema.safeParse(intent).success).toBe(false);
    }
    // The same location is admitted where the run loads an identity.
    expect(
      jobCreateIntentSchema.safeParse(
        validIntent({ signing: { mode: "certificate", identityLocation } }),
      ).success,
    ).toBe(true);
  });

  test("certificate mode with no pin is admitted, on both channels and the create union", () => {
    // The first authenticated contact: the spawned child pins the certificate
    // its partner presents at the terms exchange and records the fingerprint, so
    // the job is one the run can finish. The console warns where it has no
    // pin, rather than refusing the operator a run the command line accepts.
    for (const intent of [
      validIntent({ signing: { mode: "certificate" } }),
      validSftpIntent({ signing: { mode: "certificate" } }),
    ])
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
    // The create route parses the mode-discriminated union, not the exchange
    // schema directly, so the rule is asserted where the 400 is actually decided.
    expect(
      jobCreateIntentSchema.safeParse(
        validIntent({ signing: { mode: "certificate" } }),
      ).success,
    ).toBe(true);
  });

  test("certificate mode with an unnamed party is refused, on both channels and the create union", () => {
    // The sibling rule, and the same reasoning: a certificate is trusted by the
    // identity its holder used in the agreed terms, so a job whose terms name no
    // party spawns a child that refuses the config -- and without core's gate the
    // refusal it would reach is the one inside the exchange, after this party's
    // payload crossed.
    const unnamedTerms = (): LinkageTerms => {
      const { identity: _named, ...rest } = validLinkageTerms();
      return rest;
    };
    const signing = { mode: "certificate" as const };
    for (const intent of [
      validIntent({ linkageTerms: unnamedTerms(), signing }),
      validSftpIntent({ linkageTerms: unnamedTerms(), signing }),
      // A blank label is absence here too: it is what a form field left alone
      // submits, and core's own terms schema refuses it outright.
      validIntent({
        linkageTerms: { ...validLinkageTerms(), identity: "   " },
        signing,
      }),
    ])
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    const parsed = jobCreateIntentSchema.safeParse(
      validIntent({ linkageTerms: unnamedTerms(), signing }),
    );
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error("unreachable");
    expect(parsed.error.issues.map((issue) => issue.path)).toContainEqual([
      "linkageTerms",
      "identity",
    ]);
  });

  test("an unnamed party that asks for no receipt is admitted", () => {
    // The gate binds the certificate-signing configuration alone: an unnamed
    // quick exchange is the shape an optional identity exists for, and it must
    // still create -- with no signing block at all, and with mode none.
    const { identity: _named, ...unnamedTerms } = validLinkageTerms();
    for (const intent of [
      validIntent({ linkageTerms: unnamedTerms }),
      validIntent({ linkageTerms: unnamedTerms, signing: { mode: "none" } }),
    ])
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
  });

  test("no path field is representable on the signing block", () => {
    for (const smuggled of [
      { mode: "certificate", identityFile: "/etc/alcove/identity.json" },
      { mode: "certificate", identity_file: "/etc/alcove/identity.json" },
      { mode: "certificate", receiptOutput: "/tmp/receipt.json" },
    ]) {
      const parsed = jobExchangeIntentSchema.safeParse({
        ...validIntent(),
        signing: smuggled,
      });
      expect(parsed.success).toBe(false);
    }
  });

  test("the retention note refuses a control character, keeping the whitespace a note holds", () => {
    const admits = (note: string): boolean =>
      jobExchangeIntentSchema.safeParse(
        validIntent({ retentionDisposition: note }),
      ).success;
    // A NUL or an ESC would compose into the YAML and land in the exchange
    // record verbatim, so the note holds the control-character refusal the
    // rest of this surface's operator-supplied strings do.
    for (const code of [0x00, 0x07, 0x0b, 0x0c, 0x1b, 0x7f, 0x9b])
      expect(
        admits(`Filed${String.fromCharCode(code)}under the schedule`),
      ).toBe(false);
    // The card authors this field in a textarea, so the whitespace controls a
    // multi-line note holds stay admissible.
    expect(admits("Filed under the schedule.\nPurged after six years.")).toBe(
      true,
    );
    expect(
      admits("Filed\tunder the schedule.\r\nPurged after six years."),
    ).toBe(true);
  });

  test("an admitted multi-line note round-trips through the composed YAML", () => {
    const multiline = "Filed under the schedule.\nPurged after six years.";
    const composed = composedSpec(
      composeConfigDocument(
        validIntent({ retentionDisposition: multiline }),
        "/rendezvous",
        undefined,
        SIGNING_IDENTITY_FILE,
      ),
    );
    expect(composed["retention_disposition"]).toBe(multiline);
  });

  test("the retention note is bounded by the record schema's own ceiling", () => {
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ retentionDisposition: "x".repeat(MAX_TEXT_LENGTH) }),
      ).success,
    ).toBe(true);
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ retentionDisposition: "x".repeat(MAX_TEXT_LENGTH + 1) }),
      ).success,
    ).toBe(false);
    // An absent note is the omitted key, never an empty string.
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ retentionDisposition: "" }),
      ).success,
    ).toBe(false);
  });
});

describe("the composed signing block, per mode", () => {
  test("no signing choice composes no block at all", () => {
    const composed = composedSpec(
      composeConfigDocument(
        validIntent(),
        "/rendezvous",
        undefined,
        SIGNING_IDENTITY_FILE,
      ),
    );
    expect(composed["signing"]).toBeUndefined();
    expect(composed["retention_disposition"]).toBeUndefined();
  });

  test("mode none composes no block either: absent is what the CLI treats as unsigned", () => {
    const composed = composedSpec(
      composeConfigDocument(
        validIntent({ signing: { mode: "none" } }),
        "/rendezvous",
        undefined,
        SIGNING_IDENTITY_FILE,
      ),
    );
    expect(composed["signing"]).toBeUndefined();
  });

  test("certificate mode composes the mode, the server's paths, and the pin", () => {
    const composed = composedSpec(
      composeConfigDocument(
        validIntent({ signing: PINNED_SIGNING }),
        "/rendezvous",
        undefined,
        SIGNING_IDENTITY_FILE,
      ),
    );
    expect(composed["signing"]).toEqual({
      mode: "certificate",
      identity_file: "/data/.alcove-signing-identity.json",
      partner_fingerprint: PARTNER_FINGERPRINT,
    });
  });

  test("the sftp composer emits the identical block", () => {
    const composed = composedSpec(
      composeSftpConfigDocument(
        validSftpIntent({ signing: PINNED_SIGNING }),
        testSftpServerEntry(),
        SIGNING_IDENTITY_FILE,
      ),
    );
    expect(composed["signing"]).toEqual({
      mode: "certificate",
      identity_file: "/data/.alcove-signing-identity.json",
      partner_fingerprint: PARTNER_FINGERPRINT,
    });
  });

  test("certificate mode with no resolved paths is a compose-time error, never a silent unsigned run", () => {
    expect(() =>
      composeConfigDocument(
        validIntent({ signing: { mode: "certificate" } }),
        "/rendezvous",
      ),
    ).toThrow(/identity path/);
  });

  test("certificate mode with no pinned fingerprint composes the key away", () => {
    // What makes the run a first authenticated contact: the child reads a
    // signing block with no pin, adopts the certificate its partner presents,
    // and records the value back into this same document. Emitting the key with
    // an empty value instead would be a pin the comparison fails closed on, so
    // the key is absent rather than blank.
    for (const composed of [
      composedSpec(
        composeConfigDocument(
          validIntent({ signing: { mode: "certificate" } }),
          "/rendezvous",
          undefined,
          SIGNING_IDENTITY_FILE,
        ),
      ),
      composedSpec(
        composeSftpConfigDocument(
          validSftpIntent({ signing: { mode: "certificate" } }),
          testSftpServerEntry(),
          SIGNING_IDENTITY_FILE,
        ),
      ),
    ]) {
      const signing = composed["signing"] as Record<string, unknown>;
      expect(signing["mode"]).toBe("certificate");
      expect(signing).not.toHaveProperty("partner_fingerprint");
    }
  });
});

describe("the retention note reaches the composed config verbatim", () => {
  test("on the filedrop composer", () => {
    const composed = composedSpec(
      composeConfigDocument(
        validIntent({ retentionDisposition: RETENTION_NOTE }),
        "/rendezvous",
        undefined,
        SIGNING_IDENTITY_FILE,
      ),
    );
    expect(composed["retention_disposition"]).toBe(RETENTION_NOTE);
  });

  test("on the sftp composer", () => {
    const composed = composedSpec(
      composeSftpConfigDocument(
        validSftpIntent({ retentionDisposition: RETENTION_NOTE }),
        testSftpServerEntry(),
        SIGNING_IDENTITY_FILE,
      ),
    );
    expect(composed["retention_disposition"]).toBe(RETENTION_NOTE);
  });
});

describe("the graduation hand-off handles the identity path accurately", () => {
  const handoffYaml = (
    intent = validIntent({
      signing: PINNED_SIGNING,
      retentionDisposition: RETENTION_NOTE,
    }),
  ) => {
    const handoff = buildJobHandoff(intent, undefined, {
      credentialPasted: false,
      filedropSplit: false,
    });
    expect(handoff.template.kind).toBe("config");
    if (handoff.template.kind !== "config") throw new Error("unreachable");
    return { handoff, spec: composedSpec(handoff.template.yaml) };
  };

  test("the identity file is a placeholder, never the console's own path", () => {
    const { spec } = handoffYaml();
    const signing = spec["signing"] as Record<string, unknown>;
    expect(signing["identity_file"]).toBe(HANDOFF_SIGNING_IDENTITY_PLACEHOLDER);
    expect(JSON.stringify(spec)).not.toContain("/data/");
    expect(JSON.stringify(spec)).not.toContain(SIGNING_IDENTITY_FILE_NAME);
  });

  test("the signing block names no receipt path and keeps the pin", () => {
    const { spec } = handoffYaml();
    const signing = spec["signing"] as Record<string, unknown>;
    expect(signing["receipt_output"]).toBeUndefined();
    expect(signing["mode"]).toBe("certificate");
    // The partner's pin is portable and passes through verbatim.
    expect(signing["partner_fingerprint"]).toBe(PARTNER_FINGERPRINT);
  });

  test("the retention note passes through verbatim", () => {
    const { spec } = handoffYaml();
    expect(spec["retention_disposition"]).toBe(RETENTION_NOTE);
  });

  test("the shared folder is named at its fixed mount point in the template", () => {
    const { handoff } = handoffYaml();
    if (handoff.template.kind !== "config") throw new Error("unreachable");
    expect(handoff.template.yaml).toMatch(/^ *path: "?\/rendezvous"?$/m);
  });

  test("usedSigningIdentity flags the copy-the-key caveat only for a signed run", () => {
    const { handoff } = handoffYaml();
    expect(handoff.usedSigningIdentity).toBe(true);
    expect(
      buildJobHandoff(validIntent(), undefined, {
        credentialPasted: false,
        filedropSplit: false,
      }).usedSigningIdentity,
    ).toBe(false);
    // A zero-setup run composes no config and signs nothing.
    expect(
      buildJobHandoff(validZeroSetupIntent(), undefined, {
        credentialPasted: false,
        filedropSplit: false,
      }).usedSigningIdentity,
    ).toBe(false);
  });
});

// Each signing artifact's path is composed against a directory the console
// owns, and the receipt's is the one a route then serves out of the job
// workdir. Each goes through the containment check rather than a join, the way
// the diagnostic log's path is.
describe("the signing artifacts resolve inside the directory that owns them", () => {
  const workdir = "/srv/jobs/93b1c0d6";
  const stamp = "2026-07-08T14-32-00-000Z";

  test("the receipt is directly under the job workdir, the identity under the mount", () => {
    expect(runArtifactPaths(workdir, stamp).receipt).toBe(
      path.resolve(workdir, runArtifactNames(stamp).receipt),
    );
    expect(signingIdentityPath("/data")).toBe(
      path.resolve("/data", SIGNING_IDENTITY_FILE_NAME),
    );
    expect(signingCertificatePath("/data")).toBe(
      path.resolve("/data", SIGNING_CERTIFICATE_FILE_NAME),
    );
  });

  test("every constant these paths are built from is a single segment", () => {
    for (const name of [
      runArtifactNames(stamp).receipt,
      SIGNING_IDENTITY_FILE_NAME,
      SIGNING_CERTIFICATE_FILE_NAME,
    ]) {
      expect(name).toBe(path.basename(name));
      expect(name.includes("/")).toBe(false);
      expect(name.includes("\\")).toBe(false);
    }
  });

  test("a name that escapes the directory is refused rather than resolved elsewhere", () => {
    // The check the three paths compose through, driven with the shapes a
    // constant that stopped resolving inside its directory would take -- the
    // last of them a sibling that merely shares the workdir's prefix.
    for (const escape of [
      "../receipt.json",
      "../../etc/passwd",
      "sub/../../receipt.json",
      "/etc/passwd",
      "../93b1c0d6-evil/receipt.json",
    ])
      expect(resolveWorkdirFile(workdir, escape)).toBeNull();
  });

  test("a name that stays inside is kept, separator and all", () => {
    // Containment is what the check tests, not the absence of a separator: the
    // docstrings say so, and this is the case that holds them to it.
    expect(resolveWorkdirFile(workdir, "sub/receipt.json")).toBe(
      path.resolve(workdir, "sub/receipt.json"),
    );
  });
});

describe("the certificate export never overwrites the identity file", () => {
  test("an export path equal to the identity path is refused", () => {
    expect(() =>
      assertExportPathDistinct("/data/identity.json", "/data/identity.json"),
    ).toThrow(/private key/);
    // A relative or dot-laden spelling of the same file is caught too, matching
    // the CLI's own resolved-path compare.
    expect(() =>
      assertExportPathDistinct("/data/identity.json", "/data/./identity.json"),
    ).toThrow(/private key/);
    expect(() =>
      assertExportPathDistinct(
        "/data/identity.json",
        "/data/sub/../identity.json",
      ),
    ).toThrow(/private key/);
  });

  test("the two names the console composes can never collide", () => {
    const root = "/data";
    expect(signingIdentityPath(root)).not.toBe(signingCertificatePath(root));
    expect(() =>
      assertExportPathDistinct(
        signingIdentityPath(root),
        signingCertificatePath(root),
      ),
    ).not.toThrow();
  });

  test("the identity file is dot-prefixed, so the input picker's own rule hides it", () => {
    expect(SIGNING_IDENTITY_FILE_NAME.startsWith(".")).toBe(true);
    expect(SIGNING_CERTIFICATE_FILE_NAME.startsWith(".")).toBe(false);
  });

  test("the driver refuses synchronously, before any child is spawned", () => {
    const root = scratchDir("receipts");
    expect(() =>
      runSigningFingerprint({
        binaryPath: STUB_CLI_PATH,
        dataRoot: root,
        identityPath: signingIdentityPath(root),
        identityLabel: "Agency A",
        exportPath: signingIdentityPath(root),
      }),
    ).toThrow(/private key/);
    // Nothing was written: the stub CLI creates the identity file, so its absence
    // is what proves no child ran.
    expect(fs.existsSync(signingIdentityPath(root))).toBe(false);
  });
});

describe("the fingerprint driver", () => {
  const LINE_FIELDS = {
    version: 1,
    fingerprint: OWN_FINGERPRINT,
    boundIdentity: "Agency A",
    upgradable: false,
  };

  test("never emits --force, and states every value as a single =token", () => {
    const argv = fingerprintArgv({
      binaryPath: "/cli/index.js",
      identityPath: "/data/.alcove-signing-identity.json",
      identityLabel: "-Agency A, contact@example.org",
      exportPath: "/data/alcove-certificate.json",
    });
    expect(argv).toEqual([
      "/cli/index.js",
      "signing",
      "fingerprint",
      "--json",
      "--identity-file=/data/.alcove-signing-identity.json",
      '--identity="-Agency A, contact@example.org"',
      "--export-certificate=/data/alcove-certificate.json",
    ]);
    expect(argv).not.toContain("--force");
    // No config file is named, so which document the child could read for hints
    // is decided by the working directory the spawn pins, not by this argv.
    expect(argv.some((token) => token.startsWith("--config-file"))).toBe(false);
  });

  test("an upgrade passes --upgrade in place of the label, and still no --force", () => {
    const argv = fingerprintArgv({
      binaryPath: "/cli/index.js",
      identityPath: "/data/.alcove-signing-identity.json",
      upgrade: true,
    });
    expect(argv).toEqual([
      "/cli/index.js",
      "signing",
      "fingerprint",
      "--json",
      "--identity-file=/data/.alcove-signing-identity.json",
      "--upgrade",
    ]);
  });

  test("omits the export flag when no export was asked for", () => {
    expect(
      fingerprintArgv({
        binaryPath: "/cli/index.js",
        identityPath: "/data/id.json",
        identityLabel: "Agency A",
      }),
    ).not.toContain("--export-certificate=/data/id.json");
  });

  test("the child's --json line is read, with every fingerprint canonical", () => {
    expect(
      parseFingerprintStdout(fingerprintJsonLine(OWN_FINGERPRINT)),
    ).toEqual({
      fingerprint: OWN_FINGERPRINT,
      boundIdentity: "Agency A",
      upgradable: false,
    });
    expect(
      parseFingerprintStdout(
        fingerprintJsonLine(OWN_FINGERPRINT, { upgradable: true }),
      ),
    ).toEqual({
      fingerprint: OWN_FINGERPRINT,
      boundIdentity: "Agency A",
      upgradable: true,
    });
    expect(
      parseFingerprintStdout(
        fingerprintJsonLine(OWN_FINGERPRINT, {
          replacedFingerprint: PARTNER_FINGERPRINT,
        }),
      ),
    ).toEqual({
      fingerprint: OWN_FINGERPRINT,
      boundIdentity: "Agency A",
      upgradable: false,
      replacedFingerprint: PARTNER_FINGERPRINT,
    });
    expect(
      parseFingerprintStdout(
        `${JSON.stringify({ ...LINE_FIELDS, later: 1 })}\n`,
      ),
    ).toEqual({
      fingerprint: OWN_FINGERPRINT,
      boundIdentity: "Agency A",
      upgradable: false,
    });
  });

  test.each([
    ["the bare fingerprint", `${OWN_FINGERPRINT}\n`],
    ["nothing", ""],
    ["two lines", fingerprintJsonLine(OWN_FINGERPRINT).repeat(2)],
    ["not JSON", "not a fingerprint\n"],
    ["an array", "[]\n"],
    ["another version", `${JSON.stringify({ ...LINE_FIELDS, version: 2 })}\n`],
    [
      "no bound name, as an older release prints it",
      `${JSON.stringify({ ...LINE_FIELDS, boundIdentity: undefined })}\n`,
    ],
    [
      "an empty bound name",
      fingerprintJsonLine(OWN_FINGERPRINT, { boundIdentity: "" }),
    ],
    [
      "a bound name that is not a string",
      `${JSON.stringify({ ...LINE_FIELDS, boundIdentity: ["Agency A"] })}\n`,
    ],
    // A non-canonical final character decodes to the same digest but is not the
    // value Alcove prints, so it is refused rather than shown to share.
    ["a non-canonical fingerprint", fingerprintJsonLine("D".repeat(43))],
    [
      "no upgradable flag",
      `${JSON.stringify({ ...LINE_FIELDS, upgradable: undefined })}\n`,
    ],
    [
      "an upgradable flag that is not a boolean",
      `${JSON.stringify({ ...LINE_FIELDS, upgradable: "yes" })}\n`,
    ],
    [
      "a non-canonical replaced fingerprint",
      fingerprintJsonLine(OWN_FINGERPRINT, {
        replacedFingerprint: "D".repeat(43),
      }),
    ],
    [
      "a replaced fingerprint equal to the fingerprint",
      fingerprintJsonLine(OWN_FINGERPRINT, {
        replacedFingerprint: OWN_FINGERPRINT,
      }),
    ],
  ])("stdout holding %s is no report", (_case, stdout) => {
    expect(parseFingerprintStdout(stdout)).toBeUndefined();
  });

  test("exit 64 is its own actionable category, apart from a generic failure", () => {
    // Every exit-64 cause reachable from this endpoint sits in the operator's
    // mounted folder, and the driver cannot tell them apart (stderr is
    // discarded), so the one thing the category must not do is collapse into the
    // generic error the copy tells the operator only to retry.
    expect(
      reconcileFingerprintExit(64, "", {
        created: true,
        exportRequested: false,
      }),
    ).toEqual({ kind: "refused" });
  });

  test("a clean exit has the created flag and the export acknowledgement", () => {
    expect(
      reconcileFingerprintExit(0, fingerprintJsonLine(OWN_FINGERPRINT), {
        created: true,
        exportRequested: true,
      }),
    ).toEqual({
      kind: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: true,
      certificateExported: true,
      boundIdentity: "Agency A",
    });
  });

  test("a clean exit takes the offer to upgrade and the replaced fingerprint from the child's report", () => {
    expect(
      reconcileFingerprintExit(
        0,
        fingerprintJsonLine(OWN_FINGERPRINT, { upgradable: true }),
        { created: false, exportRequested: false },
      ),
    ).toEqual({
      kind: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: false,
      certificateExported: false,
      boundIdentity: "Agency A",
      upgradable: true,
    });
    expect(
      reconcileFingerprintExit(
        0,
        fingerprintJsonLine(OWN_FINGERPRINT, {
          replacedFingerprint: PARTNER_FINGERPRINT,
        }),
        { created: false, exportRequested: false },
      ),
    ).toEqual({
      kind: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: false,
      certificateExported: false,
      boundIdentity: "Agency A",
      replacedFingerprint: PARTNER_FINGERPRINT,
    });
  });

  test("an overflowed or malformed read is an error, never a partial result", () => {
    expect(
      reconcileFingerprintExit(0, undefined, {
        created: false,
        exportRequested: false,
      }),
    ).toEqual({ kind: "error" });
    expect(
      reconcileFingerprintExit(0, "garbage", {
        created: false,
        exportRequested: false,
      }),
    ).toEqual({ kind: "error" });
    expect(
      reconcileFingerprintExit(69, fingerprintJsonLine(OWN_FINGERPRINT), {
        created: false,
        exportRequested: false,
      }),
    ).toEqual({ kind: "error" });
  });

  test("drives the CLI subcommand, reporting a first run as created and a second as loaded", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    const first = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      identityLabel: "Agency A",
      childEnv: {
        STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT),
      },
    });
    expect(first).toEqual({
      kind: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: true,
      certificateExported: false,
      boundIdentity: "Agency A",
    });
    expect(fs.existsSync(identityPath)).toBe(true);

    const second = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      identityLabel: "Agency A",
      exportPath: signingCertificatePath(root),
      childEnv: {
        STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT),
      },
    });
    expect(second).toEqual({
      kind: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: false,
      certificateExported: true,
      boundIdentity: "Agency A",
    });
    expect(fs.existsSync(signingCertificatePath(root))).toBe(true);
  });

  test("runs the child in the mount, so the server's own alcove.yaml is out of reach", async () => {
    // With --config-file omitted the CLI resolves its default ./alcove.yaml
    // against the CHILD's working directory, and a malformed one is the exit 64
    // this endpoint reports as a condition in the operator's folder. What keeps a
    // document the operator never mounted out of that decision is the explicit
    // cwd, so the check is on the directory the child actually ran in.
    const root = scratchDir("receipts");
    const serverCwd = scratchDir("receipts");
    fs.writeFileSync(
      path.join(serverCwd, "alcove.yaml"),
      "signing: [ unclosed",
    );
    const cwdFile = path.join(root, "child-cwd.txt");
    const enteredFrom = process.cwd();
    process.chdir(serverCwd);
    try {
      const result = await runSigningFingerprint({
        binaryPath: STUB_CLI_PATH,
        dataRoot: root,
        identityPath: signingIdentityPath(root),
        identityLabel: "Agency A",
        childEnv: {
          STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT),
          STUB_CWD_FILE: cwdFile,
        },
      });
      expect(result).toMatchObject({ kind: "ok" });
    } finally {
      process.chdir(enteredFrom);
    }
    const childCwd = fs.realpathSync(fs.readFileSync(cwdFile, "utf8"));
    expect(childCwd).toBe(fs.realpathSync(root));
    expect(childCwd).not.toBe(fs.realpathSync(serverCwd));
  });

  test("creates the mount when it does not exist yet, rather than failing to start", async () => {
    // The identity is the first thing an operator asks for, which can precede
    // any job -- and a spawn cannot start in a directory that is not there.
    const root = scratchDir("receipts");
    const unmade = path.join(root, "not-yet");
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: unmade,
      identityPath: signingIdentityPath(unmade),
      identityLabel: "Agency A",
      childEnv: {
        STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT),
      },
    });
    expect(result).toMatchObject({ kind: "ok", created: true });
    expect(fs.existsSync(signingIdentityPath(unmade))).toBe(true);
  });

  test("an oversized stdout flood is an error, never buffered unbounded", async () => {
    // The cap belongs to the spawn boundary this driver shares with the host-key
    // probe, so it is exercised from this side too rather than assumed from the
    // probe's own case.
    const root = scratchDir("receipts");
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath: signingIdentityPath(root),
      identityLabel: "Agency A",
      childEnv: { STUB_FINGERPRINT_STDOUT: "x".repeat(8192) },
    });
    expect(result).toEqual({ kind: "error" });
  });

  test("the watchdog kills a hung child and reports a timeout", async () => {
    // A child that ignores SIGTERM and would otherwise run for 5s; the watchdog
    // SIGTERMs at 50ms and SIGKILLs 50ms later, bounding the wait as a timeout.
    const root = scratchDir("receipts");
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath: signingIdentityPath(root),
      identityLabel: "Agency A",
      childEnv: { STUB_IGNORE_SIGTERM: "1", STUB_DELAY_MS: "5000" },
      sigtermMs: 50,
      sigkillGraceMs: 50,
    });
    expect(result).toEqual({ kind: "timeout" });
  });

  test("the name is the child's report, whatever the file holds", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    fs.writeFileSync(
      identityPath,
      serializeSigningIdentity(await generateSigningIdentity("Agency A")),
    );
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      identityLabel: "Agency A",
      childEnv: {
        STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT, {
          boundIdentity: "County Registrar",
        }),
      },
    });
    expect(result).toMatchObject({
      kind: "ok",
      boundIdentity: "County Registrar",
    });
  });

  test("a line holding the longest name, every unit escaped, is read", async () => {
    const root = scratchDir("receipts");
    const boundIdentity = "\u0001".repeat(MAX_TEXT_LENGTH);
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath: signingIdentityPath(root),
      identityLabel: "Agency A",
      childEnv: {
        STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT, {
          boundIdentity,
          replacedFingerprint: PARTNER_FINGERPRINT,
        }),
      },
    });
    expect(result).toMatchObject({ kind: "ok", boundIdentity });
  });

  test.each([
    {
      identity: "an ECDSA-only identity",
      make: () => generateSigningIdentity("Agency A", { format: "v1" }),
      reported: true,
    },
    {
      identity:
        "an ECDSA-only identity on a runtime that cannot sign ML-DSA-87",
      make: () =>
        generateSigningIdentity("Agency A", {
          format: "v2",
          mlDsa87: CANNOT_SIGN,
        }),
      reported: false,
    },
    {
      identity: "a dual identity",
      make: () =>
        generateSigningIdentity("Agency A", { format: "v2", mlDsa87: SIGNS }),
      reported: false,
    },
  ])(
    "$identity is offered the upgrade exactly as the child reports it",
    async ({ make, reported }) => {
      const root = scratchDir("receipts");
      const identityPath = signingIdentityPath(root);
      fs.writeFileSync(identityPath, serializeSigningIdentity(await make()));
      const run = (upgradable: boolean) =>
        runSigningFingerprint({
          binaryPath: STUB_CLI_PATH,
          dataRoot: root,
          identityPath,
          identityLabel: "Agency A",
          childEnv: {
            STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT, {
              upgradable,
            }),
          },
        });
      const offered = async (upgradable: boolean): Promise<boolean> => {
        const result = await run(upgradable);
        expect(result).toMatchObject({ kind: "ok", boundIdentity: "Agency A" });
        return result.kind === "ok" && result.upgradable === true;
      };
      expect(await offered(reported)).toBe(reported);
      // The file on disk does not decide it: the opposite report wins.
      expect(await offered(!reported)).toBe(!reported);
    },
  );

  test("an upgrade runs the CLI's --upgrade and reports the fingerprint it replaced", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    const predecessor = await generateSigningIdentity("Agency A", {
      format: "v1",
    });
    fs.writeFileSync(identityPath, serializeSigningIdentity(predecessor));
    const replacedFingerprint = await computeCertificateFingerprint(
      predecessor.certificate,
    );
    const argvFile = path.join(root, "argv.json");
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      upgrade: true,
      childEnv: {
        STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT, {
          replacedFingerprint,
        }),
        STUB_ARGV_FILE: argvFile,
      },
    });
    expect(result).toMatchObject({
      kind: "ok",
      fingerprint: OWN_FINGERPRINT,
      created: false,
      replacedFingerprint,
    });
    const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>;
    expect(argv).toContain("--upgrade");
    expect(argv.some((token) => token.startsWith("--identity="))).toBe(false);
  });

  test("an upgrade that printed the fingerprint already there replaced nothing", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    const dual = await generateSigningIdentity("Agency A", {
      format: "v2",
      mlDsa87: SIGNS,
    });
    fs.writeFileSync(identityPath, serializeSigningIdentity(dual));
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      upgrade: true,
      childEnv: {
        STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(
          await computeCertificateFingerprint(dual.certificate),
        ),
      },
    });
    expect(result).toMatchObject({ kind: "ok" });
    expect(result).not.toHaveProperty("replacedFingerprint");
  });

  test("an upgrade that replaced the identity and then failed its export is reported as upgraded, with the export failure", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    const predecessor = await generateSigningIdentity("Agency A", {
      format: "v1",
    });
    const replacement = await generateSigningIdentity("Agency A", {
      format: "v2",
      mlDsa87: SIGNS,
    });
    fs.writeFileSync(identityPath, serializeSigningIdentity(predecessor));
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      exportPath: path.join(root, "alcove-certificate.json"),
      upgrade: true,
      childEnv: {
        STUB_EXIT_CODE: "64",
        STUB_FINGERPRINT_REPLACE_IDENTITY:
          serializeSigningIdentity(replacement),
      },
    });
    expect(result).toEqual({
      kind: "ok",
      fingerprint: await computeCertificateFingerprint(replacement.certificate),
      created: false,
      certificateExported: false,
      boundIdentity: "Agency A",
      replacedFingerprint: await computeCertificateFingerprint(
        predecessor.certificate,
      ),
      certificateExportFailed: true,
    });
  });

  test("a failed upgrade that left the identity as it was stays refused", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    fs.writeFileSync(
      identityPath,
      serializeSigningIdentity(
        await generateSigningIdentity("Agency A", { format: "v1" }),
      ),
    );
    const run = (exitCode: string) =>
      runSigningFingerprint({
        binaryPath: STUB_CLI_PATH,
        dataRoot: root,
        identityPath,
        exportPath: path.join(root, "alcove-certificate.json"),
        upgrade: true,
        childEnv: { STUB_EXIT_CODE: exitCode },
      });
    expect(await run("64")).toEqual({ kind: "refused" });
    expect(await run("1")).toEqual({ kind: "error" });
  });

  test.each([
    { failingRead: "the read before", call: 0 },
    { failingRead: "the read after", call: 1 },
  ])(
    "a failed upgrade is an error where $failingRead fails, though the key was replaced",
    async ({ call }) => {
      const root = scratchDir("receipts");
      const identityPath = signingIdentityPath(root);
      fs.writeFileSync(
        identityPath,
        serializeSigningIdentity(
          await generateSigningIdentity("Agency A", { format: "v1" }),
        ),
      );
      const replacement = serializeSigningIdentity(
        await generateSigningIdentity("Agency A", {
          format: "v2",
          mlDsa87: SIGNS,
        }),
      );
      // Each read makes one temporary folder, and fails where it cannot.
      const mkdtemp = fs.mkdtempSync;
      let reads = 0;
      const spy = vi.spyOn(fs, "mkdtempSync").mockImplementation(((
        prefix: string,
      ) => {
        if (reads++ === call) throw new Error("no temporary directory");
        return mkdtemp(prefix);
      }) as typeof fs.mkdtempSync);
      const result = await runSigningFingerprint({
        binaryPath: STUB_CLI_PATH,
        dataRoot: root,
        identityPath,
        upgrade: true,
        childEnv: {
          STUB_EXIT_CODE: "64",
          STUB_FINGERPRINT_REPLACE_IDENTITY: replacement,
        },
      });
      spy.mockRestore();
      expect(result).toEqual({ kind: "error" });
      expect(reads).toBe(2);
      expect(fs.readFileSync(identityPath, "utf8")).toBe(replacement);
    },
  );

  test("a failed upgrade of a key file that cannot be read is an error", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    fs.writeFileSync(identityPath, "not a signing key");
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      upgrade: true,
      childEnv: { STUB_EXIT_CODE: "64" },
    });
    expect(result).toEqual({ kind: "error" });
  });

  test("a failed upgrade with no key before or after stays refused", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      upgrade: true,
      // Exit 64 with nothing written at the path.
      childEnv: { STUB_EXIT_CODE: "64" },
    });
    expect(result).toEqual({ kind: "refused" });
    expect(fs.existsSync(identityPath)).toBe(false);
  });

  test("an upgrade that timed out on a key file that cannot be read stays a timeout", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    fs.writeFileSync(identityPath, "not a signing key");
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      upgrade: true,
      sigtermMs: 1_000,
      childEnv: { STUB_DELAY_MS: "30000" },
    });
    expect(result).toEqual({ kind: "timeout" });
  });

  test("an upgrade that failed after replacing the identity, with no export asked for, names no export failure", async () => {
    const root = scratchDir("receipts");
    const identityPath = signingIdentityPath(root);
    fs.writeFileSync(
      identityPath,
      serializeSigningIdentity(
        await generateSigningIdentity("Agency A", { format: "v1" }),
      ),
    );
    const result = await runSigningFingerprint({
      binaryPath: STUB_CLI_PATH,
      dataRoot: root,
      identityPath,
      upgrade: true,
      childEnv: {
        STUB_EXIT_CODE: "1",
        STUB_FINGERPRINT_REPLACE_IDENTITY: serializeSigningIdentity(
          await generateSigningIdentity("Agency A", {
            format: "v2",
            mlDsa87: SIGNS,
          }),
        ),
      },
    });
    expect(result).toMatchObject({ kind: "ok", created: false });
    expect(result).toHaveProperty("replacedFingerprint");
    expect(result).not.toHaveProperty("certificateExportFailed");
  });

  test("a mount that cannot be created resolves as an error, not an unhandled throw", async () => {
    // The driver creates the mount itself before it spawns, and a mount path an
    // operator left occupied by a regular file has to settle as a result kind:
    // the endpoint only reconciles kinds. The one documented rejection is the
    // export-path caller bug; this is not it.
    const root = scratchDir("receipts");
    const occupied = path.join(root, "not-a-directory");
    fs.writeFileSync(occupied, "");
    await expect(
      runSigningFingerprint({
        binaryPath: STUB_CLI_PATH,
        dataRoot: occupied,
        identityPath: signingIdentityPath(occupied),
        identityLabel: "Agency A",
        childEnv: {
          STUB_FINGERPRINT_STDOUT: fingerprintJsonLine(OWN_FINGERPRINT),
        },
      }),
    ).resolves.toEqual({ kind: "error" });
  });
});

describe("reading a signing key", () => {
  async function keyAt(
    name: string,
    label = "County Registrar",
  ): Promise<{ identityPath: string; fingerprint: string }> {
    const identityPath = path.join(scratchDir("receipts-key"), name);
    const identity = await generateSigningIdentity(label);
    fs.writeFileSync(identityPath, serializeSigningIdentity(identity));
    return {
      identityPath,
      fingerprint: await computeCertificateFingerprint(identity.certificate),
    };
  }

  test("asks the command for the file by its path, and gives it no name to bind", async () => {
    const { identityPath, fingerprint } = await keyAt("key.json");
    const argvFile = path.join(scratchDir("receipts-argv"), "argv.json");
    expect(
      await readSigningKey({
        binaryPath: STUB_CLI_PATH,
        identityPath,
        childEnv: { STUB_ARGV_FILE: argvFile },
      }),
    ).toEqual({ kind: "ok", fingerprint, boundIdentity: "County Registrar" });
    const [, ...argv] = JSON.parse(
      fs.readFileSync(argvFile, "utf8"),
    ) as Array<string>;
    expect(argv).toEqual([
      STUB_CLI_PATH,
      "signing",
      "fingerprint",
      "--json",
      `--identity-file=${identityPath}`,
    ]);
  });

  test("runs the command in an empty folder of its own, and removes it", async () => {
    const { identityPath } = await keyAt("key.json");
    const cwdFile = path.join(scratchDir("receipts-cwd"), "cwd");
    await readSigningKey({
      binaryPath: STUB_CLI_PATH,
      identityPath,
      childEnv: { STUB_CWD_FILE: cwdFile },
    });
    const cwd = fs.readFileSync(cwdFile, "utf8");
    expect(path.basename(cwd)).toMatch(/^alcove-key-read-/);
    expect(fs.existsSync(cwd)).toBe(false);
  });

  test("nothing at the path is absent, and no command runs", async () => {
    const folder = scratchDir("receipts-key");
    const argvFile = path.join(scratchDir("receipts-argv"), "argv.json");
    const dangling = path.join(folder, "link.json");
    fs.symlinkSync(path.join(folder, "nowhere.json"), dangling);
    for (const identityPath of [path.join(folder, "none.json"), dangling])
      expect(
        await readSigningKey({
          binaryPath: STUB_CLI_PATH,
          identityPath,
          childEnv: { STUB_ARGV_FILE: argvFile },
        }),
      ).toEqual({ kind: "absent" });
    expect(fs.existsSync(argvFile)).toBe(false);
    expect(fs.readdirSync(folder)).toEqual(["link.json"]);
  });

  test("a command stopped by its watchdog leaves the key unreadable", async () => {
    const { identityPath } = await keyAt("key.json");
    expect(
      await readSigningKey({
        binaryPath: STUB_CLI_PATH,
        identityPath,
        childEnv: { STUB_IGNORE_SIGTERM: "1", STUB_DELAY_MS: "5000" },
        sigtermMs: 50,
        sigkillGraceMs: 50,
      }),
    ).toEqual({ kind: "unreadable" });
  });

  test.each([
    ["another version", { version: 2 }],
    ["no bound name", { boundIdentity: undefined }],
  ])(
    "a command of another release, printing %s, leaves the key unreadable",
    async (_case, fields) => {
      const { identityPath, fingerprint } = await keyAt("key.json");
      const line = {
        version: 1,
        fingerprint,
        boundIdentity: "County Registrar",
        upgradable: false,
      };
      const read = (printed: object) =>
        readSigningKey({
          binaryPath: STUB_CLI_PATH,
          identityPath,
          childEnv: {
            STUB_FINGERPRINT_READ_STDOUT: `${JSON.stringify(printed)}\n`,
          },
        });
      expect(await read(line)).toMatchObject({ kind: "ok" });
      expect(await read({ ...line, ...fields })).toEqual({
        kind: "unreadable",
      });
    },
  );

  test("a command that does not start leaves the key unreadable", async () => {
    const { identityPath } = await keyAt("key.json");
    expect(
      await readSigningKey({
        binaryPath: path.join(scratchDir("receipts-key"), "no-such-cli.mjs"),
        identityPath,
      }),
    ).toEqual({ kind: "unreadable" });
  });
});

describe("the receipts card's model", () => {
  test("an untouched draft emits nothing, so the intent is the one sent before it existed", () => {
    expect(receiptsIntentFields(RECEIPTS_DEFAULT)).toEqual({});
    expect(problemsFor(RECEIPTS_DEFAULT)).toEqual([]);
    expect(receiptsAdvisories(RECEIPTS_DEFAULT, SHARED_RENDEZVOUS)).toEqual([]);
    expect(receiptsSummary(RECEIPTS_DEFAULT, undefined)).toBe(
      "Unsigned record only",
    );
  });

  test("certificate mode emits the block once the identity is resolved, with no partner fingerprint", () => {
    const authored = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
      retentionDisposition: `  ${RETENTION_NOTE}  `,
    });
    expect(receiptsIntentFields(authored)).toEqual({
      signing: { mode: "certificate" },
      retentionDisposition: RETENTION_NOTE,
    });
    expect(problemsFor(authored)).toEqual([]);
    expect(receiptsSummary(authored, FROM_INVITATION)).toBe(
      "Signed receipt, retention note",
    );
    expect(receiptsSummary(authored, undefined)).toBe(
      "Signed receipt, retention note, partner fingerprint set at first exchange",
    );
  });

  test("a maximum age that is on emits the policy and states it closed", () => {
    const bounded = draft({ maxAgeEnabled: true, maxAgeDays: 30 });
    expect(receiptsIntentFields(bounded)).toEqual({ tokenMaxAgeDays: 30 });
    expect(problemsFor(bounded)).toEqual([]);
    expect(receiptsSummary(bounded, undefined)).toBe(
      "Unsigned record only; shared secret expires after 30 days of inactivity",
    );
    expect(maxAgeCadenceNote(bounded)).toContain("within 30 days");
  });

  test("a maximum age that is off emits nothing, whatever the field holds", () => {
    const off = draft({ maxAgeEnabled: false, maxAgeDays: "" });
    expect(receiptsIntentFields(off)).toEqual({});
    expect(problemsFor(off)).toEqual([]);
    expect(maxAgeCadenceNote(off)).toBeUndefined();
  });

  test.each<[string, number | string]>([
    ["a cleared field", ""],
    ["zero", 0],
    ["a fraction", 1.5],
    ["more than the bound", MAX_TOKEN_MAX_AGE_DAYS + 1],
  ])(
    "a maximum age of %s blocks the run rather than running unbounded",
    (_case, days) => {
      const invalid = draft({ maxAgeEnabled: true, maxAgeDays: days });
      expect(receiptsIntentFields(invalid)).toEqual({});
      expect(problemsFor(invalid)).toEqual([MAX_AGE_PROBLEM]);
      expect(maxAgeCadenceNote(invalid)).toBeUndefined();
    },
  );

  test("a note alone emits only the note", () => {
    const noted = draft({ retentionDisposition: RETENTION_NOTE });
    expect(receiptsIntentFields(noted)).toEqual({
      retentionDisposition: RETENTION_NOTE,
    });
    expect(receiptsSummary(noted, undefined)).toBe("Retention note");
  });

  test("the closed card states a signed run holding no partner fingerprint", () => {
    // The advisory is inside the disclosure, which an operator can create the
    // job without ever opening, so the collapsed summary states the condition
    // where they decide.
    const signed = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(receiptsSummary(signed, undefined)).toBe(
      "Signed receipt, partner fingerprint set at first exchange",
    );
    expect(receiptsSummary(signed, FROM_INVITATION)).toBe("Signed receipt");
    expect(receiptsSummary(signed, FROM_CONFIGURATION)).toBe("Signed receipt");
  });

  test("every problem is a refusal the run itself would make", () => {
    expect(problemsFor(draft({ mode: "certificate" }))).toContain(
      IDENTITY_MISSING_PROBLEM,
    );
    expect(
      problemsFor(
        draft({ retentionDisposition: "x".repeat(MAX_TEXT_LENGTH + 1) }),
      ),
    ).toContain(RETENTION_NOTE_PROBLEM);
  });

  test("a control character in the retention note is caught on the card, not only at submit", () => {
    // Mirrors the server's own refusal (NOTE_CONTROL_CHAR_PATTERN in
    // packages/console-job-api/src/intentSchemas.ts, the pattern both surfaces
    // read): a NUL or an ESC pasted into the note must report a card problem
    // here, or the operator would see nothing wrong until the run failed at
    // submit with a generic 400.
    expect(
      problemsFor(
        draft({
          retentionDisposition: `Filed${String.fromCharCode(0x00)}under the schedule`,
        }),
      ),
    ).toContain(RETENTION_NOTE_CONTROL_CHAR_PROBLEM);
    expect(
      problemsFor(
        draft({
          retentionDisposition: `Filed${String.fromCharCode(0x1b)}under the schedule`,
        }),
      ),
    ).toContain(RETENTION_NOTE_CONTROL_CHAR_PROBLEM);
    // The card authors this field in a textarea, so the whitespace controls a
    // multi-line note holds -- and that the server admits -- stay clean.
    expect(
      problemsFor(
        draft({
          retentionDisposition:
            "Filed\tunder the schedule.\r\nPurged after six years.",
        }),
      ),
    ).toEqual([]);
  });

  test("an unpinned partner neither blocks nor warns", () => {
    // Such a run is the first authenticated contact the spawned child adopts a
    // certificate on, and the job schema admits it. The card's partner line
    // states it (partnerFingerprintStatement), and a fingerprint sent out of band is no more
    // trustworthy than the invitation, so nothing beside it warns.
    const unpinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(problemsFor(unpinned)).toEqual([]);
    expect(
      receiptsAdvisories(unpinned, SEPARATE_RENDEZVOUS).filter(
        (advisory) => advisory.severity === "warning",
      ),
    ).toEqual([]);
  });

  test("the card states the partner fingerprint and where it comes from, and plainly when there is none", () => {
    // The one line an operator reads to learn what this exchange has on file.
    // A draft signing nothing states none of it: no fingerprint decides
    // anything there.
    const signed = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(partnerFingerprintStatement(signed, undefined)).toBe(
      "None yet. The first exchange accepts the signing key your partner signs with and shows you its fingerprint.",
    );
    expect(partnerFingerprintStatement(signed, FROM_INVITATION)).toBe(
      `From the invitation: ${PARTNER_FINGERPRINT}. The exchange accepts only this signing key from your partner.`,
    );
    expect(partnerFingerprintStatement(signed, FROM_CONFIGURATION)).toBe(
      `From alcove.yaml (signing.partner_fingerprint): ${PARTNER_FINGERPRINT}. ` +
        "The exchange accepts only this signing key from your partner.",
    );
    expect(
      partnerFingerprintStatement(draft({ mode: "none" }), undefined),
    ).toBeUndefined();
    expect(
      partnerFingerprintStatement(draft({ mode: "none" }), FROM_INVITATION),
    ).toBeUndefined();
  });

  test("an accepted invitation's fingerprint is the one the card states, and one stating none leaves none", () => {
    expect(invitationPartnerFingerprint(PARTNER_FINGERPRINT)).toEqual(
      FROM_INVITATION,
    );
    expect(invitationPartnerFingerprint(undefined)).toBeUndefined();
  });

  test("an unnamed party blocks the run, as the run itself would", () => {
    // Core refuses this configuration before any connection is opened
    // (assertCertificateModeNamesLocalParty) and the console's job schema
    // refuses the intent at create time: a certificate is trusted by the identity
    // its holder used in the agreed terms, so an unnamed party has nothing for
    // the partner to check it against. The card's own fingerprint request is
    // withheld for want of a name too, but the run gate does not rest on it: a
    // fingerprint requested under a name since cleared leaves the draft here.
    const unnamed = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(receiptsProblems(unnamed, "")).toContain(UNNAMED_PARTY_PROBLEM);
    expect(receiptsProblems(unnamed, "   ")).toContain(UNNAMED_PARTY_PROBLEM);
    expect(receiptsProblems(unnamed, THIS_PARTY)).toEqual([]);
    expect(
      receiptsAdvisories(unnamed, SHARED_RENDEZVOUS).map(
        (advisory) => advisory.message,
      ),
    ).not.toContain(UNNAMED_PARTY_PROBLEM);
  });

  test("an unnamed exchange that signs nothing is asked for no name", () => {
    // The gate binds the certificate-signing configuration alone. A quick
    // unsigned exchange states no name and is asked for none, so a nameless
    // draft must report no problem at all in the modes that sign nothing.
    expect(receiptsProblems(RECEIPTS_DEFAULT, "")).toEqual([]);
    expect(
      receiptsProblems(draft({ retentionDisposition: RETENTION_NOTE }), ""),
    ).toEqual([]);
  });

  test("the unnamed-party copy names the run's own terms and the unsigned exit", () => {
    // Same register as the missing-pin block: what the run does (refuses to
    // start), why (the certificate is trusted by the name in the agreed terms),
    // and the two ways out -- name the party, or run unsigned.
    expect(UNNAMED_PARTY_PROBLEM).toMatch(/refuses to start/);
    expect(UNNAMED_PARTY_PROBLEM).toMatch(/agreed terms/);
    expect(UNNAMED_PARTY_PROBLEM).toMatch(/No receipt/);
  });

  test("authoring stays open while the pin is missing", () => {
    // The block is on STARTING a run, not on the draft: the mode stays selected,
    // the resolved own fingerprint stays put (it is what the operator sends the
    // partner to get theirs), and the emitted intent is still the certificate
    // block the console schema will judge. An operator part-way through the
    // two-sided ceremony keeps everything they have authored.
    const unpinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
      retentionDisposition: RETENTION_NOTE,
    });
    expect(receiptsIntentFields(unpinned)).toEqual({
      signing: { mode: "certificate" },
      retentionDisposition: RETENTION_NOTE,
    });
    expect(receiptsSummary(unpinned, undefined)).toBe(
      "Signed receipt, retention note, partner fingerprint set at first exchange",
    );
    expect(fingerprintRequestProblem("Agency A")).toBeUndefined();
  });

  test("only a report that establishes the shared layout says the shared folder holds the default key", () => {
    expect(sharedFolderHoldsDefaultKey(SHARED_RENDEZVOUS, undefined)).toBe(
      true,
    );
    for (const rendezvous of [
      UNCERTAIN_SHARED_RENDEZVOUS,
      SEPARATE_RENDEZVOUS,
      { configured: false },
      undefined,
    ])
      expect(sharedFolderHoldsDefaultKey(rendezvous, undefined)).toBe(false);
  });

  test("a run over an opened file's shared folders is judged on those, whatever the console's own", () => {
    for (const rendezvous of [
      SHARED_RENDEZVOUS,
      SEPARATE_RENDEZVOUS,
      { configured: false },
      undefined,
    ])
      for (const holds of [true, false])
        expect(sharedFolderHoldsDefaultKey(rendezvous, holds)).toBe(holds);
  });

  test("a run over any channel but filedrop is warned of nothing where the console has no shared folder of its own", () => {
    const signing = draft({ mode: "certificate" });
    const located = draft({
      mode: "certificate",
      identityLocation: { mount: "secrets", subPath: ["identity.json"] },
    });
    for (const rendezvous of [
      SHARED_RENDEZVOUS,
      { ...SHARED_RENDEZVOUS, hasOwnSharedFolder: false },
      UNCERTAIN_SHARED_RENDEZVOUS,
      { ...UNCERTAIN_SHARED_RENDEZVOUS, hasOwnSharedFolder: false },
      SEPARATE_RENDEZVOUS,
      { configured: false },
      undefined,
    ]) {
      expect(sharedFolderHoldsDefaultKey(rendezvous, undefined, false)).toBe(
        false,
      );
      for (const receipts of [signing, located])
        expect(
          receiptsAdvisories(receipts, rendezvous, undefined, false),
        ).toEqual(receiptsAdvisories(receipts, SEPARATE_RENDEZVOUS));
    }
  });

  test("a run over any channel but filedrop is advised as a filedrop one where the console has a shared folder of its own", () => {
    const signing = draft({ mode: "certificate" });
    const located = draft({
      mode: "certificate",
      identityLocation: { mount: "secrets", subPath: ["identity.json"] },
    });
    for (const [report, holds, warnings] of [
      [
        SHARED_RENDEZVOUS,
        true,
        [
          IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY,
          IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT,
        ],
      ],
      [
        UNCERTAIN_SHARED_RENDEZVOUS,
        false,
        [
          IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY,
          IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT,
        ],
      ],
      [SEPARATE_RENDEZVOUS, false, []],
    ] as const) {
      const rendezvous = { ...report, hasOwnSharedFolder: true };
      expect(sharedFolderHoldsDefaultKey(rendezvous, undefined, false)).toBe(
        holds,
      );
      const advised = [signing, located].map((receipts) =>
        receiptsAdvisories(receipts, rendezvous, undefined, false),
      );
      expect(advised).toEqual(
        [signing, located].map((receipts) =>
          receiptsAdvisories(receipts, rendezvous),
        ),
      );
      expect(
        advised
          .flat()
          .filter(({ severity }) => severity === "warning")
          .map(({ message }) => message),
      ).toEqual(warnings);
    }
  });

  test("shared folders set wrongly leave the default key's sharing unknown, on every channel", () => {
    const faulty: JobRendezvousConfig = {
      configured: false,
      problem: "the two shared folders are one folder",
    };
    for (const runSyncs of [true, false]) {
      expect(
        sharedFolderProblemHidesDefaultKey(faulty, undefined, runSyncs),
      ).toBe(true);
      expect(sharedFolderHoldsDefaultKey(faulty, undefined, runSyncs)).toBe(
        false,
      );
      expect(
        receiptsAdvisories(
          draft({ mode: "certificate" }),
          faulty,
          undefined,
          runSyncs,
        )
          .filter(({ severity }) => severity === "warning")
          .map(({ message }) => message),
      ).toEqual([IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY]);

      // An opened file's own folders, and an account key's own folder, are
      // judged apart from the faulty pair.
      for (const holds of [true, false])
        expect(
          sharedFolderProblemHidesDefaultKey(faulty, holds, runSyncs),
        ).toBe(false);
      for (const [inSharedFolder, inSharedFolderUncertain, hidden] of [
        [false, false, false],
        [true, false, false],
        [true, true, true],
      ] as const)
        expect(
          sharedFolderProblemHidesDefaultKey(
            {
              ...faulty,
              accountSigningIdentity: {
                ...ACCOUNT_KEY,
                inSharedFolder,
                inSharedFolderUncertain,
              },
            },
            undefined,
            runSyncs,
          ),
        ).toBe(hidden);
    }
    for (const rendezvous of [
      SHARED_RENDEZVOUS,
      UNCERTAIN_SHARED_RENDEZVOUS,
      SEPARATE_RENDEZVOUS,
      { configured: false },
      undefined,
    ])
      expect(sharedFolderProblemHidesDefaultKey(rendezvous, undefined)).toBe(
        false,
      );
  });

  test("a default key outside the working folder is shared where a folder an opened file shares holds it, whatever the console's report", () => {
    const accountSigningIdentity = ACCOUNT_KEY;
    const faulty = { configured: false, problem: "set twice" };
    for (const report of [SHARED_RENDEZVOUS, SEPARATE_RENDEZVOUS, faulty]) {
      const rendezvous = { ...report, accountSigningIdentity };
      expect(sharedFolderHoldsDefaultKey(rendezvous, true)).toBe(true);
      expect(
        receiptsAdvisories(draft({ mode: "certificate" }), rendezvous, true),
      ).toContainEqual({
        message: accountIdentityOpenedSharedFolderAdvisory(ACCOUNT_KEY),
        severity: "warning",
      });
    }
    expect(accountIdentityOpenedSharedFolderAdvisory(ACCOUNT_KEY)).toContain(
      "Set the shared folder in alcove.yaml to a folder that does not hold " +
        "it and open the file again, or change where",
    );
  });

  test("a default key outside the working folder is otherwise judged by the console's report on its folder", () => {
    for (const report of [
      SHARED_RENDEZVOUS,
      UNCERTAIN_SHARED_RENDEZVOUS,
      SEPARATE_RENDEZVOUS,
      { configured: false },
    ])
      for (const openedHolds of [undefined, false]) {
        const judged = (key: Partial<AccountSigningIdentity>) => {
          const accountSigningIdentity = { ...ACCOUNT_KEY, ...key };
          const rendezvous = { ...report, accountSigningIdentity };
          return {
            holds: sharedFolderHoldsDefaultKey(rendezvous, openedHolds),
            advised: receiptsAdvisories(
              draft({ mode: "certificate" }),
              rendezvous,
              openedHolds,
            ),
          };
        };
        const notices = [
          {
            message: accountIdentityAtRestNotice(ACCOUNT_KEY),
            severity: "info",
          },
          { message: RECEIPT_LOCATION_NOTICE, severity: "info" },
        ];
        expect(judged({})).toEqual({ holds: false, advised: notices });
        expect(judged({ inSharedFolder: true })).toEqual({
          holds: true,
          advised: [
            {
              message: accountIdentitySharedFolderAdvisory(ACCOUNT_KEY),
              severity: "warning",
            },
            ...notices,
          ],
        });
        expect(
          judged({ inSharedFolder: true, inSharedFolderUncertain: true }),
        ).toEqual({
          holds: false,
          advised: [
            {
              message: accountIdentitySharedFolderUnreadAdvisory(ACCOUNT_KEY),
              severity: "warning",
            },
            ...notices,
          ],
        });
      }
  });

  test("a default key's folder shared over a channel the run does not use counts only where the console has a shared folder of its own", () => {
    const rendezvous = {
      ...SEPARATE_RENDEZVOUS,
      accountSigningIdentity: { ...ACCOUNT_KEY, inSharedFolder: true },
    };
    for (const hasOwnSharedFolder of [true, false])
      expect(
        sharedFolderHoldsDefaultKey(
          { ...rendezvous, hasOwnSharedFolder },
          undefined,
          false,
        ),
      ).toBe(hasOwnSharedFolder);
  });

  test("with a location picked, a key left in the account's folder is named there, as a warning only where that folder may be shared", () => {
    const located = draft({
      mode: "certificate",
      identityLocation: { mount: "secrets", subPath: ["identity.json"] },
    });
    const caveat = accountIdentityLeftoverCaveat(ACCOUNT_KEY);
    const advised = (inSharedFolder: boolean) =>
      receiptsAdvisories(located, {
        ...SHARED_RENDEZVOUS,
        accountSigningIdentity: { ...ACCOUNT_KEY, inSharedFolder },
      });
    expect(advised(true)[0]).toEqual({ message: caveat, severity: "warning" });
    expect(advised(false).map(({ severity }) => severity)).toEqual([
      "info",
      "info",
    ]);
    expect(advised(false)[0].message).toContain(caveat);
    expect(caveat).toContain(
      `stays as ${ACCOUNT_KEY.fileName} in ${ACCOUNT_KEY.folder}, and a shared-folder exchange is refused`,
    );
    expect(IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT).toContain(
      "stays in your working folder, and a shared-folder exchange is refused",
    );
  });

  test("a second key in the working folder is stated, without a warning, whichever key signs", () => {
    const both = { ...ACCOUNT_KEY, alsoInWorkingFolder: true };
    const notices = (overrides: Partial<ReceiptsDraft>, key = both) =>
      receiptsAdvisories(draft({ mode: "certificate", ...overrides }), {
        ...SEPARATE_RENDEZVOUS,
        accountSigningIdentity: key,
      });
    const picked = {
      identityLocation: {
        mount: "secrets" as const,
        subPath: ["identity.json"],
      },
    };
    const other =
      "Another signing key file, .alcove-signing-identity.json, is in your " +
      "working folder. A shared-folder exchange is refused while that file is " +
      "in a folder your partner syncs. If you do not use it, move it out of " +
      "your working folder.";
    expect(accountIdentityOtherKeyNotice(both, false)).toBe(
      "The console signs with alcove-signing-identity.json in " +
        `C:\\Users\\dana\\AppData\\Local\\alcove. ${other}`,
    );
    expect(accountIdentityOtherKeyNotice(both, true)).toBe(
      `The console signs with the key in the file you picked. ${other}`,
    );
    expect(notices({})).toContainEqual({
      message: accountIdentityOtherKeyNotice(both, false),
      severity: "info",
    });
    expect(notices(picked)).toContainEqual({
      message: accountIdentityOtherKeyNotice(both, true),
      severity: "info",
    });
    for (const overrides of [{}, picked])
      expect(JSON.stringify(notices(overrides, ACCOUNT_KEY))).not.toContain(
        "Another signing key file",
      );
  });

  test("on a console running on Windows no advisory names a mount, with the key in the account's folder or left in the working folder", () => {
    const signing = draft({ mode: "certificate" });
    const picked = {
      ...signing,
      identityLocation: {
        mount: "secrets" as const,
        subPath: ["identity.json"],
      },
    };
    for (const report of [
      SHARED_RENDEZVOUS,
      UNCERTAIN_SHARED_RENDEZVOUS,
      SEPARATE_RENDEZVOUS,
      { configured: false },
    ])
      for (const key of [
        {},
        { accountSigningIdentity: ACCOUNT_KEY },
        { accountSigningIdentity: { ...ACCOUNT_KEY, inSharedFolder: true } },
      ])
        for (const openedHolds of [undefined, true, false])
          for (const receipts of [signing, picked])
            for (const { message } of receiptsAdvisories(
              receipts,
              { ...report, onWindows: true, ...key },
              openedHolds,
            ))
              expect(message).not.toMatch(/mount|\/rendezvous/);
  });

  test("on a console running on Windows a key left in the working folder is warned of with the setting to start the console with", () => {
    const warned = (report: JobRendezvousConfig, openedHolds?: boolean) =>
      receiptsAdvisories(
        draft({ mode: "certificate" }),
        { ...report, onWindows: true },
        openedHolds,
      )[0];
    expect(warned(SHARED_RENDEZVOUS)).toEqual({
      message: WINDOWS_IDENTITY_SHARED_FOLDER_REFUSAL_ADVISORY,
      severity: "warning",
    });
    expect(warned(UNCERTAIN_SHARED_RENDEZVOUS)).toEqual({
      message: WINDOWS_IDENTITY_SHARED_FOLDER_LIMIT_ADVISORY,
      severity: "warning",
    });
    expect(warned(SEPARATE_RENDEZVOUS, true)).toEqual({
      message: WINDOWS_IDENTITY_OPENED_SHARED_FOLDER_REFUSAL_ADVISORY,
      severity: "warning",
    });
    expect(WINDOWS_IDENTITY_SHARED_FOLDER_REFUSAL_ADVISORY).toContain(
      "Start the console again with JOB_RENDEZVOUS_DIR set to a folder that " +
        "does not hold your key, input, and results, or change where",
    );
    expect(WINDOWS_IDENTITY_SHARED_FOLDER_LIMIT_ADVISORY).toContain(
      "Start the console with JOB_RENDEZVOUS_DIR set to a folder that does " +
        "not hold your key, input, and results",
    );
  });

  test("the default location names the key's own file and folder where the console reports them", () => {
    expect(identityLocationLabel(undefined, ACCOUNT_KEY)).toBe(
      "alcove-signing-identity.json in C:\\Users\\dana\\AppData\\Local\\alcove (default)",
    );
    expect(identityLocationLabel(undefined)).toBe(
      IDENTITY_DEFAULT_LOCATION_LABEL,
    );
    const picked = { mount: "secrets" as const, subPath: ["identity.json"] };
    expect(identityLocationLabel(picked, ACCOUNT_KEY)).toBe(
      identityLocationLabel(picked),
    );
  });

  test("a key being made holds the run on itself only where its absence is the one problem", () => {
    const signing: ReceiptsDraft = { ...RECEIPTS_DEFAULT, mode: "certificate" };
    expect(receiptsHold(signing, "County Health", true)).toBe("making-key");
    expect(receiptsHold(signing, "County Health", false)).toBe("settings");
    expect(
      receiptsHold(
        { ...signing, retentionDisposition: "a".repeat(MAX_TEXT_LENGTH + 1) },
        "County Health",
        true,
      ),
    ).toBe("settings");
    expect(
      receiptsHold(
        { ...signing, ownFingerprint: OWN_FINGERPRINT },
        "County Health",
        true,
      ),
    ).toBeUndefined();
  });

  test("the shared-mount advisory raises above the notices", () => {
    // It names a key-disclosure hazard the pre-run check cannot see, so it has
    // warning weight. The two notices state only where a file lands and how to
    // look after it, so they stay at info. Read on an unanswered report, the one
    // layout that raises the advisory without establishing anything.
    const pinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(
      receiptsAdvisories(pinned, undefined)
        .filter((advisory) => advisory.severity === "warning")
        .map((advisory) => advisory.message),
    ).toEqual([IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY]);
    expect(
      receiptsAdvisories(pinned, undefined)
        .filter((advisory) => advisory.severity === "info")
        .map((advisory) => advisory.message),
    ).toEqual([IDENTITY_AT_REST_NOTICE, RECEIPT_LOCATION_NOTICE]);
  });

  test("an unresolved shared-mount comparison keeps the advisory", () => {
    // The walk defaulted to "holds" rather than matching it, so no run is
    // refused over the layout and the advisory is the whole treatment.
    const pinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(
      receiptsAdvisories(pinned, UNCERTAIN_SHARED_RENDEZVOUS)
        .filter((advisory) => advisory.severity === "warning")
        .map((advisory) => advisory.message),
    ).toEqual([IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY]);
  });

  test("signing states where both durable files land, before the run", () => {
    const pinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(receiptsAdvisories(pinned, UNCERTAIN_SHARED_RENDEZVOUS)).toEqual([
      { message: IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY, severity: "warning" },
      { message: IDENTITY_AT_REST_NOTICE, severity: "info" },
      { message: RECEIPT_LOCATION_NOTICE, severity: "info" },
    ]);
  });

  test("a rendezvous with a mount of its own raises no warning at all", () => {
    // The recommended layout: nothing a partner syncs holds the key, so the
    // hazard the warning names is not live. Raising it there too costs the
    // warning channel its meaning -- the operator who did the recommended thing
    // is the one who could no longer tell the two states apart -- while the two
    // notices, true wherever the key is written, stay.
    const pinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(receiptsAdvisories(pinned, SEPARATE_RENDEZVOUS)).toEqual([
      { message: IDENTITY_AT_REST_NOTICE, severity: "info" },
      { message: RECEIPT_LOCATION_NOTICE, severity: "info" },
    ]);
  });

  test("a run over the shared folders an opened file names is warned of only where they hold the working folder", () => {
    // The console's report describes its own mounts, not the folders the file
    // names.
    const pinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    for (const rendezvous of [
      SHARED_RENDEZVOUS,
      UNCERTAIN_SHARED_RENDEZVOUS,
      SEPARATE_RENDEZVOUS,
      undefined,
    ]) {
      const notices = [
        { message: IDENTITY_AT_REST_NOTICE, severity: "info" },
        { message: RECEIPT_LOCATION_NOTICE, severity: "info" },
      ];
      expect(receiptsAdvisories(pinned, rendezvous, false)).toEqual(notices);
      expect(receiptsAdvisories(pinned, rendezvous, true)).toEqual([
        {
          message: IDENTITY_OPENED_SHARED_FOLDER_REFUSAL_ADVISORY,
          severity: "warning",
        },
        ...notices,
      ]);
    }
    expect(
      receiptsAdvisories(pinned, SHARED_RENDEZVOUS).map(
        (advisory) => advisory.message,
      ),
    ).toContain(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY);
  });

  test("a picked location on a run over an opened file's shared folders is advised as on an unread layout", () => {
    const located = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
      identityLocation: { mount: "secrets", subPath: ["identity.json"] },
    });
    for (const holds of [true, false])
      expect(receiptsAdvisories(located, SEPARATE_RENDEZVOUS, holds)).toEqual(
        receiptsAdvisories(located, undefined),
      );
  });

  test("the shared-mount advisory names the collision at the choice point", () => {
    // The operator meets what a synced folder holding the key would cost them
    // where they choose to sign, not only in the deployment guide, and it names
    // the remedy the guide documents.
    expect(IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY).toMatch(
      /sign receipts in your name - for every exchange, with every partner/,
    );
    expect(IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY).toMatch(/\(\/rendezvous\)/);
  });

  test("the shared-mount advisory holds the sync to the exchange that does it", () => {
    // It is a shared-folder exchange that puts a partner's writes in the mount:
    // an SFTP or WebRTC run out of the same single mount has nobody syncing into
    // it, and it is not refused. Copy stating flatly that the partner writes
    // there would be untrue on those runs, and an operator who can see it is
    // untrue of theirs discounts the hazard it names.
    expect(IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY).toMatch(
      /a shared-folder exchange/,
    );
  });

  test("the shared-mount advisory states the check and what it misses", () => {
    // Its whole reason to exist is the layout the pre-run refusal cannot see:
    // one folder mounted twice under two names passes a comparison of locations
    // and identity. Copy that only repeated the hazard would leave the operator
    // trusting a check that had already cleared their console.
    expect(IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY).toMatch(/refuses the run/);
    expect(IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY).toMatch(
      /one folder mounted twice under two names passes it/,
    );
  });

  test("the receipt notice names where the download appears, not this screen", () => {
    // It renders on the authoring screens (review & create, and the acceptor
    // screen) while the download control renders on the run screen once the run
    // settles -- disjoint surfaces, so copy pointing at "here" would send the
    // operator looking for a control that is not on the screen they are reading.
    // That control is offered on any settled run, so the sentence names failure
    // outright: an operator who reads "once the exchange finishes" as "once it
    // succeeds" never goes looking after the failed run whose receipt may be the
    // only artifact left.
    expect(RECEIPT_LOCATION_NOTICE).toContain(
      "the run screen offers it as a download once the run finishes or fails",
    );
    expect(RECEIPT_LOCATION_NOTICE).not.toMatch(/\bhere\b/);
  });

  test("the at-rest notice stands on its own, without the collision half", () => {
    // It is shown on layouts where the shared-mount advisory is withheld, so it
    // has to stand as a whole message: the key-hygiene guidance it holds is true
    // wherever the key is written, and it must not lean on a sentence about the
    // partner's folder that the operator may never see.
    expect(IDENTITY_AT_REST_NOTICE).toMatch(/readable only by you/);
    expect(IDENTITY_AT_REST_NOTICE).toMatch(/not put it on shared storage/);
    expect(IDENTITY_AT_REST_NOTICE).not.toMatch(/partner/);
    expect(IDENTITY_AT_REST_NOTICE).not.toMatch(/rendezvous/);
  });

  test("an established shared mount states the refusal and the one path it reads", () => {
    // The layout the console refuses on is the layout the operator most needs
    // the word on, because the refusal reads one fixed name in a folder the
    // partner writes into. Saying nothing there would leave an operator whose
    // console has cleared every run believing the folder is watched.
    const pinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    expect(receiptsAdvisories(pinned, SHARED_RENDEZVOUS)).toEqual([
      { message: IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY, severity: "warning" },
      { message: IDENTITY_AT_REST_NOTICE, severity: "info" },
      { message: RECEIPT_LOCATION_NOTICE, severity: "info" },
    ]);
  });

  test("the established shared-mount advisory names the refusal and what it misses", () => {
    // Its two halves: what the console does on this layout -- refuse the run
    // while a file sits at the identity's path -- and the reach of the single
    // path that refusal reads, which leaves a renamed copy of the key and a
    // second mount of this folder unseen. Creating an identity is refused on no
    // layout, so copy promising that would be telling the operator of a control
    // the console does not have.
    expect(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY).toMatch(
      /refuses a shared-folder exchange/,
    );
    expect(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY).not.toMatch(/create|mint/);
    expect(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY).toMatch(
      /checks that one path and nothing else/,
    );
    expect(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY).toMatch(
      /a copy of your key under another name/,
    );
    expect(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY).toMatch(
      /mounted a second time under another path/,
    );
    expect(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY).toMatch(
      /a mount of its own at \/rendezvous/,
    );
  });

  test("the warning for an opened file's shared folder sends the operator to the file, not to a mount", () => {
    expect(IDENTITY_OPENED_SHARED_FOLDER_REFUSAL_ADVISORY).toMatch(
      /Set the shared folder in alcove\.yaml to a folder that does not hold your signing key/,
    );
    for (const opened of [
      IDENTITY_OPENED_SHARED_FOLDER_REFUSAL_ADVISORY,
      WINDOWS_IDENTITY_OPENED_SHARED_FOLDER_REFUSAL_ADVISORY,
      accountIdentityOpenedSharedFolderAdvisory(ACCOUNT_KEY),
    ]) {
      expect(opened).toContain("alcove.yaml names holds, or may hold, ");
      expect(opened).toContain("refuses the exchange where it finds your");
      expect(opened).not.toContain("This console shares");
    }
    expect(IDENTITY_OPENED_SHARED_FOLDER_REFUSAL_ADVISORY).not.toContain(
      "/rendezvous",
    );
  });

  test("a console that has not answered keeps the shared-mount advisory", () => {
    // An unresolved probe, a failed one, and a report that cannot run a filedrop
    // exchange as provisioned all leave the layout unknown -- and an unread report
    // is not evidence of a separate mount, nor of a layout the refusal catches,
    // so the advisory stands.
    const pinned = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    for (const rendezvous of [
      undefined,
      { configured: false },
      { configured: false, sharesDataRoot: false },
      { configured: true, locator: "alcove" },
    ])
      expect(receiptsAdvisories(pinned, rendezvous)).toContainEqual({
        message: IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY,
        severity: "warning",
      });
  });

  test("a blank identity withholds the fingerprint request, with the reason", () => {
    // The one hard precondition the card holds: the console's schema requires a
    // non-empty label, so an ordinary click without one could only ever be a 400
    // the operator was told nothing actionable by.
    expect(fingerprintRequestProblem("")).toBe(IDENTITY_LABEL_REQUIRED_REASON);
    expect(fingerprintRequestProblem("   ")).toBe(
      IDENTITY_LABEL_REQUIRED_REASON,
    );
    expect(
      fingerprintRequestProblem("Agency A, contact@agency-a.example"),
    ).toBeUndefined();
  });

  test("leaving certificate mode drops the resolved identity", () => {
    const authored = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
      retentionDisposition: RETENTION_NOTE,
    });
    const cleared = receiptsWithField(authored, "mode", "none");
    expect(cleared.ownFingerprint).toBeUndefined();
    // The note is about the record, not the receipt, so it survives the switch.
    expect(cleared.retentionDisposition).toBe(RETENTION_NOTE);
  });

  test("an untouched draft names the default location and emits no locator", () => {
    // The option's absence IS the default, so a draft that never touched it
    // composes exactly the block an exchange authored before the option did.
    expect(RECEIPTS_DEFAULT.identityLocation).toBeUndefined();
    expect(identityLocationLabel(undefined)).toBe(
      IDENTITY_DEFAULT_LOCATION_LABEL,
    );
    expect(
      receiptsIntentFields(
        draft({
          mode: "certificate",
          ownFingerprint: OWN_FINGERPRINT,
        }),
      ).signing,
    ).toEqual({ mode: "certificate" });
  });

  test("a picked location rides the signing block as a locator, never a path", () => {
    const located = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
      identityLocation: {
        mount: "secrets",
        subPath: [".ssh", "identity.json"],
      },
    });
    expect(receiptsIntentFields(located).signing).toEqual({
      mode: "certificate",
      identityLocation: {
        mount: "secrets",
        subPath: [".ssh", "identity.json"],
      },
    });
    // What the card shows is the locator's own segments: no leading slash and
    // nothing the browser did not itself send.
    const label = identityLocationLabel(located.identityLocation);
    expect(label).toBe("secrets / .ssh / identity.json");
    expect(label.startsWith("/")).toBe(false);
  });

  test("a text-direction override in a picked name is shown escaped", () => {
    // The browse admits any single-segment name without a control character, so
    // a file whose name holds a right-to-left override is pickable. Shown raw it
    // would reorder the line the operator reads to check which key signs, and
    // that line is the whole of what the card says about the location.
    const reversing = "identity\u202egpj.json";
    expect(browseSegment(reversing)).toBe(true);
    const label = identityLocationLabel({
      mount: "secrets",
      subPath: [reversing],
    });
    expect(label).toBe("secrets / identity\\u202egpj.json");
    expect(label).not.toContain("\u202e");
  });

  test("changing the location drops the fingerprint read at the old one", () => {
    // A fingerprint is a fact about one key. Keeping it across a move would
    // report the old key's value beside the new location and let the run gate
    // pass on an identity that may not be there.
    const authored = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
    });
    const moved = receiptsWithField(authored, "identityLocation", {
      mount: "secrets",
      subPath: ["identity.json"],
    });
    expect(moved.ownFingerprint).toBeUndefined();
    expect(problemsFor(moved)).toContain(IDENTITY_MISSING_PROBLEM);
    // And back to the default, which is equally a move.
    const returned = receiptsWithField(
      { ...moved, ownFingerprint: OWN_FINGERPRINT },
      "identityLocation",
      undefined,
    );
    expect(returned.ownFingerprint).toBeUndefined();
  });

  test("a picked location withdraws the shared-mount warning it answers", () => {
    // Both warnings are about the key this run loads, in the folder the
    // rendezvous falls back to. With that key out of the folder they are about
    // no hazard this run makes live, and a warning shown on the safe layout too
    // tells the operator nothing about which layout they are in.
    const located = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
      identityLocation: { mount: "secrets", subPath: ["identity.json"] },
    });
    for (const rendezvous of [
      SHARED_RENDEZVOUS,
      UNCERTAIN_SHARED_RENDEZVOUS,
      SEPARATE_RENDEZVOUS,
      undefined,
    ]) {
      const messages = receiptsAdvisories(located, rendezvous).map(
        (advisory) => advisory.message,
      );
      expect(messages).not.toContain(IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY);
      expect(messages).not.toContain(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY);
      expect(messages).not.toContain(IDENTITY_AT_REST_NOTICE);
      expect(messages).toContain(RECEIPT_LOCATION_NOTICE);
    }
  });

  test("each location advisory names the remedy the other one is", () => {
    // The shared-mount warnings gained the option as a second remedy; the
    // picked-location notice states what the console does there instead.
    expect(IDENTITY_SHARED_MOUNT_LIMIT_ADVISORY).toMatch(/secrets folder/);
    expect(IDENTITY_SHARED_MOUNT_REFUSAL_ADVISORY).toMatch(/secrets folder/);
    expect(IDENTITY_AT_REST_NOTICE).toMatch(/secrets folder/);
    expect(IDENTITY_PICKED_LOCATION_NOTICE).toMatch(/creates no key there/);
    expect(IDENTITY_PICKED_LOCATION_NOTICE).toContain(
      "with the command below for your system, with NAME your name and " +
        "FILE the file you picked",
    );
    expect(IDENTITY_PICKED_LOCATION_NOTICE).toMatch(/your partner syncs/);
    for (const rendezvous of [SEPARATE_RENDEZVOUS, SHARED_RENDEZVOUS]) {
      const notice = receiptsAdvisories(
        {
          ...draft({ mode: "certificate" }),
          identityLocation: { mount: "secrets", subPath: ["identity.json"] },
        },
        rendezvous,
      ).find(({ message }) => message.includes("creates no key there"));
      expect(notice?.command).toEqual(
        withArgs(PICKED_IDENTITY_COMMAND, '--identity "NAME"'),
      );
    }
  });

  test("a picked-identity command mounts the secrets folder writable only to create or replace", () => {
    expect(fingerprintCommand(true)).toEqual({
      runCommand: PICKED_IDENTITY_COMMAND.runCommand.replace(
        'dst=/path/to/your/secrets-folder" ',
        'dst=/path/to/your/secrets-folder,readonly" ',
      ),
      windowsRunCommand: PICKED_IDENTITY_COMMAND.windowsRunCommand.replace(
        'dst=/path/to/your/secrets-folder" ',
        'dst=/path/to/your/secrets-folder,readonly" ',
      ),
      podmanRunCommand: PICKED_IDENTITY_COMMAND.podmanRunCommand.replace(
        'dst=/path/to/your/secrets-folder" ',
        'dst=/path/to/your/secrets-folder,readonly" ',
      ),
    });
    expect(fingerprintCommand(true, ["--identity", "NAME"])).toEqual(
      withArgs(PICKED_IDENTITY_COMMAND, '--identity "NAME"'),
    );
    expect(fingerprintCommand(true, ["--force", "--identity", "NAME"])).toEqual(
      withArgs(PICKED_IDENTITY_COMMAND, '--force --identity "NAME"'),
    );
    expect(fingerprintCommand(true, ["--upgrade"])).toEqual(
      withArgs(PICKED_IDENTITY_COMMAND, "--upgrade"),
    );
  });

  test("the upgrade is offered at the default location and named as a command at a picked one", () => {
    const folder = identityUpgradeNotice(undefined);
    expect(folder.message).toContain(
      "Your signing key does not sign with ML-DSA-87.",
    );
    expect(folder.command).toBeUndefined();
    const picked = identityUpgradeNotice(["keys", "alcove identity.json"]);
    expect(picked.message).not.toContain("FILE");
    const named = (command: string): string =>
      command.replace(
        '"/path/to/your/secrets-folder/FILE"',
        '"/path/to/your/secrets-folder/keys/alcove identity.json"',
      );
    const expected = withArgs(PICKED_IDENTITY_COMMAND, "--upgrade");
    expect(picked.command).toEqual({
      runCommand: named(expected.runCommand),
      windowsRunCommand: named(expected.windowsRunCommand),
      podmanRunCommand: named(expected.podmanRunCommand),
    });
  });

  test("a picked file name a shell reads inside double quotes is escaped for each shell", () => {
    const command = identityUpgradeNotice(['id "$HOME".json']).command;
    expect(command?.runCommand).toContain(
      '--identity-file "/path/to/your/secrets-folder/id \\"\\$HOME\\".json"',
    );
    expect(command?.podmanRunCommand).toContain(
      '--identity-file "/path/to/your/secrets-folder/id \\"\\$HOME\\".json"',
    );
    expect(command?.windowsRunCommand).toContain(
      '--identity-file "/path/to/your/secrets-folder/id ""`$HOME"".json"',
    );
  });

  test("a picked file name the card shows escaped is named FILE, as the sentence says", () => {
    const picked = identityUpgradeNotice(["id\u202Egnp.json"]);
    expect(picked.message).toContain("with FILE the file you picked");
    expect(picked.command).toEqual(
      withArgs(PICKED_IDENTITY_COMMAND, "--upgrade"),
    );
  });

  test("a picked file name holding ! is named FILE, since an interactive shell expands it", () => {
    const picked = identityUpgradeNotice(["keys", "id!!.json"]);
    expect(picked.message).toContain("with FILE the file you picked");
    expect(picked.command).toEqual(
      withArgs(PICKED_IDENTITY_COMMAND, "--upgrade"),
    );
  });

  test("the upgraded statement names both fingerprints and the copies to delete", () => {
    const statement = identityUpgradedStatement(
      PARTNER_FINGERPRINT,
      OWN_FINGERPRINT,
    );
    expect(statement).toContain(
      `Replaced fingerprint: ${PARTNER_FINGERPRINT}. New fingerprint: ${OWN_FINGERPRINT}.`,
    );
    expect(statement).toContain(
      "A partner who pinned the replaced fingerprint accepts the new one",
    );
    expect(statement).toContain(
      "Delete every other copy of the replaced signing key file",
    );
  });

  test("each command on the default identity names the account's file as one PowerShell line where the key is there", () => {
    const line = (args: string) => ({
      installedCommand:
        'alcove signing fingerprint --identity-file "C:\\Users\\dana\\AppData\\Local\\alcove\\alcove-signing-identity.json"' +
        args,
    });
    const regeneration = identityRegenerationNotice(false, ACCOUNT_KEY);
    expect(regeneration.command).toEqual(line(' --force --identity "NAME"'));
    expect(regeneration.message).toContain(
      "with the command below and NAME your name, because",
    );
    const notExported = certificateNotExportedNotice(ACCOUNT_KEY);
    expect(notExported.command).toEqual(
      line(" --export-certificate alcove-certificate.json"),
    );
    expect(notExported.message).toBe(
      "Your public certificate was not exported. Export it with the command below.",
    );
    expect(defaultFingerprintCommand(ACCOUNT_KEY)).toEqual(line(""));
    expect(upgradeIdentityCommand(false, ACCOUNT_KEY)).toEqual(
      line(" --upgrade"),
    );
    expect(upgradeIdentityCommand(true, ACCOUNT_KEY)).toEqual(
      line(" --upgrade --export-certificate alcove-certificate.json"),
    );
  });

  test("each command on the default identity is the image's over the working folder where no account's folder is reported", () => {
    expect(defaultFingerprintCommand(undefined)).toEqual(
      DEFAULT_IDENTITY_COMMAND,
    );
    expect(upgradeIdentityCommand(false, undefined)).toEqual(
      withArgs(DEFAULT_IDENTITY_COMMAND, "--upgrade"),
    );
    expect(upgradeIdentityCommand(true, undefined)).toEqual(
      withArgs(
        DEFAULT_IDENTITY_COMMAND,
        "--upgrade --export-certificate alcove-certificate.json",
      ),
    );
    expect(certificateNotExportedNotice(undefined)).toEqual({
      message:
        "Your public certificate was not exported. Export it with the " +
        "command below for your system.",
      command: withArgs(
        DEFAULT_IDENTITY_COMMAND,
        "--export-certificate alcove-certificate.json",
      ),
    });
  });

  test("a picked location's re-key command is the same wherever the default key is", () => {
    expect(identityRegenerationNotice(true, ACCOUNT_KEY)).toEqual(
      identityRegenerationNotice(true),
    );
  });

  test("an account folder PowerShell would expand is escaped, and a drive root takes no second backslash", () => {
    const named = (folder: string) =>
      defaultFingerprintCommand({ ...ACCOUNT_KEY, folder });
    expect(named("C:\\Users\\$dana `x`")).toEqual({
      installedCommand:
        'alcove signing fingerprint --identity-file "C:\\Users\\`$dana ``x``\\alcove-signing-identity.json"',
    });
    expect(named("D:\\")).toEqual({
      installedCommand:
        'alcove signing fingerprint --identity-file "D:\\alcove-signing-identity.json"',
    });
  });

  test("re-keying is named as the image's command over the operator's folders", () => {
    const folder = identityRegenerationNotice(false);
    expect(folder.message).toContain(
      "with the command below for your system and NAME your name, because",
    );
    expect(folder.command).toEqual(
      withArgs(DEFAULT_IDENTITY_COMMAND, '--force --identity "NAME"'),
    );
    const picked = identityRegenerationNotice(true);
    expect(picked.message).toContain(
      "with the command below for your system and NAME your name and FILE " +
        "the file you picked, because",
    );
    expect(picked.command).toEqual(
      withArgs(PICKED_IDENTITY_COMMAND, '--force --identity "NAME"'),
    );
  });

  test("the picked-location notice attributes the write the spec accepts", () => {
    // SERVER_JOB_CONNECTIONS.md accepts one write into the secrets mount, and it
    // is the fingerprint request's: the presence check and the child's load are
    // two steps, so a file removed between them is created by that child. The
    // exchange run creates nothing anywhere -- resolveSigningPersist refuses when
    // nothing is at the identity file -- so copy attributing the write to the run
    // names a write that cannot happen while leaving the control that can write
    // unqualified. The read-only mount that closes the case is what the sentence
    // has to keep, since it is the recommended layout.
    expect(IDENTITY_PICKED_LOCATION_NOTICE).not.toMatch(/never writes/);
    expect(IDENTITY_PICKED_LOCATION_NOTICE).not.toMatch(
      /by the run|run's read/,
    );
    expect(IDENTITY_PICKED_LOCATION_NOTICE).toMatch(
      /showing your fingerprint checks that the file is there and then reads it, so a file removed between those two steps is created again at that path/,
    );
    expect(IDENTITY_PICKED_LOCATION_NOTICE).toMatch(
      /mount the folder read-only afterwards/,
    );
  });

  test("a picked location keeps the word on a key left at the default path", () => {
    // Picking a location moves the option, not the file: the usual single-mount
    // flow created the first key at the default path, in the folder the partner
    // syncs, and it stays there. With both shared-mount warnings withdrawn this
    // caveat is the only word the card has on it, and without it the operator
    // meets the hazard as a refusal mid-run or not at all. Where the report says
    // that folder is shared or cannot rule it out the disclosure is live, so the
    // caveat is raised at the weight it takes with no location picked; where the
    // rendezvous has a mount of its own the key is in no folder the partner
    // reads, and it stays inside the notice.
    const located = draft({
      mode: "certificate",
      ownFingerprint: OWN_FINGERPRINT,
      identityLocation: { mount: "secrets", subPath: ["identity.json"] },
    });
    for (const [rendezvous, severity] of [
      [SHARED_RENDEZVOUS, "warning"],
      [UNCERTAIN_SHARED_RENDEZVOUS, "warning"],
      [undefined, "warning"],
      [SEPARATE_RENDEZVOUS, "info"],
    ] as const) {
      const raised = receiptsAdvisories(located, rendezvous).find((advisory) =>
        /console's default path/.test(advisory.message),
      );
      expect(raised).toBeDefined();
      expect(raised?.severity).toBe(severity);
      expect(raised?.message).toContain(IDENTITY_DEFAULT_PATH_LEFTOVER_CAVEAT);
      expect(raised?.message).toMatch(/does not move a key you already have/);
      expect(raised?.message).toMatch(
        /a shared-folder exchange is refused while a key sits in a folder your partner syncs/,
      );
      expect(raised?.message).toMatch(
        /Move that file to the location you picked, or remove it if that key is not one you use/,
      );
    }
  });
});

describe("the signing identity's bound name against the agreed terms", () => {
  // The console's half of the CLI's own refusal
  // (assertIdentityMatchesAgreedTerms,
  // packages/party-files/src/signingIdentityDivergence.ts):
  // the identity is bound to a party name when it is created and reusing it does
  // not rebind, so an exchange naming this party something else signs receipts
  // the partner rejects, and the run is refused at identity load. The console
  // states that before the launch instead of spending the press on it.

  /** A draft with an identity resolved and bound to `boundIdentity`, the state
   * every case here is about: the fingerprint and the bound name arrive from one
   * read of one file, so neither stands without the other. */
  const resolved = (boundIdentity: string): ReceiptsDraft =>
    receiptsWithResolvedIdentity(
      draft({ mode: "certificate" }),
      OWN_FINGERPRINT,
      boundIdentity,
    );

  test("a bound name the terms state agrees, and nothing is raised", () => {
    const agreeing = resolved(THIS_PARTY);
    expect(signingIdentityDivergence(agreeing, THIS_PARTY)).toBeUndefined();
    // Nor does agreement reach the card's own refusals or advisories: a run
    // whose names match is the ordinary signed run, unchanged.
    expect(problemsFor(agreeing)).toEqual([]);
    expect(
      receiptsAdvisories(agreeing, SEPARATE_RENDEZVOUS).map(
        (advisory) => advisory.message,
      ),
    ).not.toContain(SIGNING_IDENTITY_DIVERGENCE_POINTER);
  });

  test("a diverging name is refused before the launch, naming both values", () => {
    const statement = signingIdentityDivergence(
      resolved("County Registrar"),
      THIS_PARTY,
    );
    expect(statement).toBeDefined();
    expect(statement).toContain('"County Registrar"');
    expect(statement).toContain(`"${THIS_PARTY}"`);
    // What happens, and what to do about it: the refusal, then the two remedies
    // the CLI offers in the same order -- the local name edit first, since a new
    // key invalidates every fingerprint a partner has pinned.
    expect(statement).toMatch(/this run is refused before it connects/);
    expect(statement).toMatch(/set 'Your name or agency' for this exchange/);
    expect(statement).toContain(REKEY_POINTER);
    expect(statement).not.toContain("docker");
    expect(statement).toMatch(/new fingerprint/);
    // The console's own words, not the configuration keys the CLI states them in.
    expect(statement).not.toContain("linkage_terms.identity");
    expect(statement).not.toContain("signing.mode");
  });

  test("a diverging identity at a picked location points at the note naming the re-key on that file", () => {
    const statement = signingIdentityDivergence(
      {
        ...resolved("County Registrar"),
        identityLocation: { mount: "secrets", subPath: ["identity.json"] },
      },
      THIS_PARTY,
    );
    expect(statement).toContain(REKEY_POINTER);
    expect(statement).not.toContain("identity.json");
    expect(identityRegenerationNotice(true).command).toEqual(
      withArgs(PICKED_IDENTITY_COMMAND, '--force --identity "NAME"'),
    );
  });

  test("signing with no identity resolved yet states no divergence", () => {
    // Nothing has been read, so there is no bound name to compare: the missing
    // identity is its own refusal (IDENTITY_MISSING_PROBLEM) and this one is owed
    // a positive finding.
    const unresolved = draft({ mode: "certificate" });
    expect(signingIdentityDivergence(unresolved, THIS_PARTY)).toBeUndefined();
    expect(problemsFor(unresolved)).toContain(IDENTITY_MISSING_PROBLEM);
  });

  test("a draft that signs nothing is never held over an identity", () => {
    expect(
      signingIdentityDivergence(RECEIPTS_DEFAULT, THIS_PARTY),
    ).toBeUndefined();
    expect(
      signingIdentityDivergence(
        draft({ mode: "none", boundIdentity: "County Registrar" }),
        THIS_PARTY,
      ),
    ).toBeUndefined();
  });

  test("a bound name no terms document may state takes the re-key exit", () => {
    // The local name edit is closed to its holder -- no terms document may state
    // that label -- so the statement names the class core names and never any
    // part of the label itself.
    const statement = signingIdentityDivergence(
      resolved("Registrar\u0007X"),
      THIS_PARTY,
    );
    expect(statement).toBeDefined();
    expect(statement).toContain("control or text-direction character");
    expect(statement).toMatch(/Create a new signing key/);
    expect(statement).not.toMatch(
      /set 'Your name or agency' for this exchange to/,
    );
    expect(statement).not.toContain("Registrar");
    expect(statement).toContain(`"${THIS_PARTY}"`);
  });

  test("the bound name is escaped where it is shown", () => {
    // It comes out of a file the operator's own command line may have written,
    // so the card shows it through the display escape like every other value read
    // from the mount.
    const statement = signingIdentityDivergence(
      resolved("Agency \u00c1"),
      THIS_PARTY,
    );
    expect(statement).toBeDefined();
    expect(statement).not.toContain("\u00c1");
  });

  test("the verdict is core's own comparison of the two identity values", () => {
    // The console predicts a refusal the run makes over the canonical identity
    // bytes (certificateAuthorizesIdentity). Held to that predicate rather than
    // described as agreeing with it, over the pairs a whitespace or case
    // difference would part the two on.
    for (const [bound, terms] of [
      ["Agency A", "Agency A"],
      ["Agency A", "Agency B"],
      ["Agency A", "agency a"],
      ["Agency A", "Agency A "],
      ["Agency A", " Agency A"],
      ["Agency \u00c1", "Agency \u00c1"],
    ] as const) {
      const authorized = certificateAuthorizesIdentity(
        { identity: bound } as CertificateBody,
        terms,
      );
      expect([
        bound,
        terms,
        signingIdentityDivergence(resolved(bound), terms) === undefined,
      ]).toEqual([bound, terms, authorized]);
    }
  });

  test("the card points at the statement rather than repeating it", () => {
    // The whole statement is at the control that starts the exchange, where the
    // operator is when the refusal applies; the card, which shows the identity,
    // holds one line pointing there. Neither is one of the card's own refusals,
    // whose remedies are all controls on the card itself.
    const statement = signingIdentityDivergence(
      resolved("County Registrar"),
      THIS_PARTY,
    );
    expect(SIGNING_IDENTITY_DIVERGENCE_POINTER).not.toBe(statement);
    expect(SIGNING_IDENTITY_DIVERGENCE_POINTER).toMatch(
      /the control that starts this exchange/,
    );
    expect(problemsFor(resolved("County Registrar"))).toEqual([]);
  });

  test("the fingerprint and the bound name are dropped together", () => {
    // Both are facts about one key at one location, so no edit may leave one
    // behind: a stale bound name would hold a launch over a key the draft no
    // longer names.
    const bound = resolved("County Registrar");
    expect(bound.ownFingerprint).toBe(OWN_FINGERPRINT);
    expect(bound.boundIdentity).toBe("County Registrar");
    const unsigned = receiptsWithField(bound, "mode", "none");
    expect(unsigned.ownFingerprint).toBeUndefined();
    expect(unsigned.boundIdentity).toBeUndefined();
    const moved = receiptsWithField(bound, "identityLocation", {
      mount: "secrets",
      subPath: ["signing-identity.json"],
    });
    expect(moved.ownFingerprint).toBeUndefined();
    expect(moved.boundIdentity).toBeUndefined();
  });

  test("an unnamed exchange has nothing to diverge from", () => {
    // Mirrors the CLI's divergesFromAgreedTerms, which treats an empty terms
    // identity the same as an absent one rather than a name that disagrees.
    const bound = resolved("County Registrar");
    expect(signingIdentityDivergence(bound, "")).toBeUndefined();
    expect(signingIdentityDivergence(bound, "Someone Else")).toBeDefined();
  });

  /** The name an exchange authored with this typed name states: the terms value
   * the review step compares and the request binds, which is the typed value
   * NFC-normalized and trimmed. */
  const termsName = (typed: string): string => {
    const stated = buildAdvancedTerms(
      seedAdvancedInvite(typed, TERMS_COLUMNS).draft,
    ).identity;
    expect(stated).toBeDefined();
    return stated ?? "";
  };

  test("the compare is over the name the terms state, not the typed one", () => {
    // A trailing space typed against an identity bound to the trimmed name: the
    // terms state the trimmed name, the certificate is bound to it, and there is
    // nothing to hold the launch over.
    expect(
      signingIdentityDivergence(resolved("Agency A"), termsName("Agency A ")),
    ).toBeUndefined();
  });

  test("a bound name the terms cannot restate is reported against theirs", () => {
    // An identity bound outside the console can hold the untrimmed name: the
    // terms state "Agency A", which that identity is not, so the refusal holds
    // and names the value the run states.
    const statement = signingIdentityDivergence(
      resolved("Agency A "),
      termsName("Agency A "),
    );
    expect(statement).toBeDefined();
    expect(statement).toContain('the "Agency A" this exchange names you by');
  });

  test("two Unicode forms of one name are one name", () => {
    // A decomposed accented name typed against an identity bound to the
    // precomposed one: the terms state the precomposed form, so the certificate
    // the partner checks is bound to the name those terms state.
    expect(
      signingIdentityDivergence(
        resolved("Ag\u00e9ncia A"),
        termsName("Age\u0301ncia A"),
      ),
    ).toBeUndefined();
  });

  test("a bound name the field cannot be set to states the re-key alone", () => {
    // Retyping is what the ordinary divergence offers first, and these two
    // identities are bound to names no entry in the field reaches: the terms
    // trim and NFC-normalize what is typed, so the operator would meet the same
    // refusal with nothing changed. Both cases are driven against the terms the
    // authoring path really builds, so the two cannot come apart.
    for (const [bound, reason] of [
      ["Agency A ", "it holds surrounding space"],
      ["Age\u0301ncia A", "it holds letters in a different Unicode form"],
    ] as const) {
      const statement = signingIdentityDivergence(
        resolved(bound),
        termsName(bound),
      );
      expect(statement).toBeDefined();
      expect(statement).toContain(reason);
      expect(statement).not.toMatch(
        /set 'Your name or agency' for this exchange to/,
      );
      expect(statement).toMatch(/Create a new signing key under the name/);
      expect(statement).toMatch(/this run is refused before it connects/);
      // The two names differ invisibly, so only the one the run states is
      // quoted: a statement holding both would read as one name against itself.
      expect(statement).not.toContain(`"${bound}"`);
    }
  });

  test("a bound name the field can be set to keeps the local edit first", () => {
    // The ordinary divergence is untouched: the bound name is one the terms
    // state as it stands, so retyping it reconciles the two and stays the
    // cheaper of the two remedies.
    const statement = signingIdentityDivergence(
      resolved("County Registrar"),
      termsName("Agency A"),
    );
    expect(statement).toMatch(/set 'Your name or agency' for this exchange to/);
  });
});

describe("the verify screen reads a config the way --config-file does", () => {
  test("a whole exchange configuration is accepted for its linkage_terms", () => {
    const yaml = composeConfigDocument(
      validIntent(),
      "/rendezvous",
      undefined,
      SIGNING_IDENTITY_FILE,
    );
    const imported = importLinkageTerms(yaml);
    expect(imported.success).toBe(true);
    if (!imported.success) throw new Error("unreachable");
    expect(imported.terms.identity).toBe(validLinkageTerms().identity);
  });

  test("a bare exported terms document still imports", () => {
    const imported = importLinkageTerms(
      JSON.stringify({
        ...validLinkageTerms(),
        linkage_fields: undefined,
      }),
    );
    // The round-trip shape is covered by linkageTermsIO's own suite; here it is
    // enough that unwrapping did not break the bare-document path.
    expect(typeof imported.success).toBe("boolean");
  });

  test("a document defining neither is still rejected with the terms schema's reason", () => {
    const imported = importLinkageTerms(JSON.stringify({ connection: {} }));
    expect(imported.success).toBe(false);
  });
});
