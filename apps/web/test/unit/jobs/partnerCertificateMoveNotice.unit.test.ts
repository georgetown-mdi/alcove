import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { parseExchangeSpec, snakeizeKeys } from "@alcove/core";

import {
  JOB_FILE_NAMES,
  composedSigning,
  withOpenedPartnerPin,
} from "@jobContract/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { buildJobHandoff } from "@jobs/handoff";
import { isRelayedInformationSource } from "@jobContract/relayedNoticeSources";
import { mountedConfigurationDocument } from "@jobs/configLoad";
import { partnerCertificateMoveNotice } from "@jobs/partnerPinNotice";

import {
  STUB_CLI_PATH,
  STUB_CONFIG_FILE_TOKEN,
  TEST_INVITE_INPUT_NAME,
  TEST_SIGNALING_SERVER,
  VALID_SHARED_SECRET,
  inviteInputDir,
  trackScratchDirs,
  validIntent,
  validLinkageTerms,
  validWebrtcIntent,
} from "../../utils/jobFixtures";

import type {
  ComposedJobSigningChoice,
  JobCreateIntent,
} from "@jobContract/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";
import type { RelayEvent } from "@jobContract/relayEvent";

// What the console tells an operator about a pin the partner's certificate
// moved. The CLI's notice names the configuration file it was started with, a
// path inside this container, so the relay rebuilds it from console copy and
// the fingerprints the event states, and a configuration handed back keeps the
// replaced fingerprint the opened one held.

const PREDECESSOR = "P".repeat(42) + "A";
const SUCCESSOR = "N".repeat(42) + "A";
const DROPPED = "D".repeat(42) + "A";
const DATE = "2026-12-14";
const MOVE = { predecessor: PREDECESSOR, successor: SUCCESSOR };

/** A certificate-mode signing choice pinning `partnerFingerprint`. */
function pinnedSigning(partnerFingerprint: string): ComposedJobSigningChoice {
  return { mode: "certificate", partnerFingerprint };
}

const { scratchDir, cleanup } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.shutdown();
  cleanup();
});

describe("the console's notice of a moved pin", () => {
  test("a move saved to the working folder states both values saved there", () => {
    const notice = partnerCertificateMoveNotice(MOVE, "saved", DATE);
    expect(notice).toContain(
      `The new fingerprint, ${SUCCESSOR}, is saved to alcove.yaml in your ` +
        "working folder as signing.partner_fingerprint, and the replaced " +
        `one, ${PREDECESSOR}, as signing.partner_predecessor.`,
    );
    expect(notice).not.toContain(DATE);
  });

  test("a saved move that dropped an earlier replaced fingerprint names it", () => {
    expect(
      partnerCertificateMoveNotice(
        { ...MOVE, dropped: DROPPED },
        "saved",
        DATE,
      ),
    ).toContain(`as signing.partner_predecessor, in place of ${DROPPED}.`);
  });

  test("a move a run composed into its own folder states the two settings that save it", () => {
    const notice = partnerCertificateMoveNotice(MOVE, "composed", DATE);
    expect(notice).toContain("The change is not saved to your alcove.yaml.");
    expect(notice).toContain(
      `set signing.partner_fingerprint in alcove.yaml to ${SUCCESSOR}, and ` +
        `signing.partner_predecessor to fingerprint: ${PREDECESSOR} and ` +
        `replaced_on: ${DATE}.`,
    );
  });

  test("a move a run of the working folder could not save names no cause, sends the operator to any change of the signing settings, then states the two settings", () => {
    const notice = partnerCertificateMoveNotice(MOVE, "unsaved", DATE);
    expect(notice).toContain(
      "The change is not saved to alcove.yaml in your working folder.",
    );
    expect(notice).toContain(
      "Check whether the signing settings in alcove.yaml were changed since " +
        "this run started. If they were not changed on purpose, set " +
        `signing.partner_fingerprint in alcove.yaml to ${SUCCESSOR}, and ` +
        `signing.partner_predecessor to fingerprint: ${PREDECESSOR} and ` +
        `replaced_on: ${DATE}.`,
    );
    expect(notice).not.toContain("during this run");
  });

  test("without the event's fingerprints it states the change and no value", () => {
    for (const recording of ["saved", "unsaved", "composed"] as const) {
      const notice = partnerCertificateMoveNotice(undefined, recording, DATE);
      expect(notice).toContain("Your partner's signing certificate changed");
      expect(notice).not.toMatch(/[A-Za-z0-9_-]{43}/);
    }
  });

  test("a recorded move shows as information, an unrecorded one as a warning", () => {
    expect(isRelayedInformationSource("partnerCertificateMoved")).toBe(true);
    expect(isRelayedInformationSource("partnerCertificateMoveUnrecorded")).toBe(
      false,
    );
  });
});

/** The CLI's notice as it writes it, naming the file it wrote: what must not
 * reach the browser. */
const CLI_MOVED_NOTICE =
  "Your partner's signing certificate changed. Recorded the new fingerprint " +
  `${SUCCESSOR} as signing.partner_fingerprint in ${STUB_CONFIG_FILE_TOKEN}.`;

/** The stub environment of a run that reports a move under `source`, with
 * `move` as the event's field. */
function moveEnv(source: string, move: unknown): Record<string, string> {
  return {
    STUB_EXIT_CODE: "0",
    STUB_FD3_EVENTS: JSON.stringify([
      {
        v: 1,
        type: "warning",
        source,
        message: CLI_MOVED_NOTICE,
        partnerCertificateMove: move,
      },
      { v: 1, type: "result", resultWritten: true },
    ]),
  };
}

function managerOver(
  dataRoot: string,
  childEnv: Record<string, string>,
  extra: { jobRendezvousDir?: string; jobInputDir?: string } = {},
): JobManager {
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv,
    ...extra,
  });
  managers.push(manager);
  return manager;
}

async function finished(
  manager: JobManager,
  intent: JobCreateIntent,
): Promise<JobRecord> {
  const id = await manager.createJob(intent);
  await vi.waitFor(() => expect(manager.getJob(id)?.terminal).not.toBeNull(), {
    timeout: 20_000,
  });
  return manager.getJob(id)!;
}

function soleWarning(record: JobRecord): RelayEvent {
  const warnings = record.events
    .map((entry) => entry.event)
    .filter((event) => event.type === "warning");
  expect(warnings).toHaveLength(1);
  return warnings[0];
}

/** A certificate-mode run composed into its own folder, its child reporting
 * a move under `source`. */
async function composedRun(source: string, move: unknown): Promise<JobRecord> {
  const manager = managerOver(scratchDir("move-root"), moveEnv(source, move), {
    jobRendezvousDir: scratchDir("move-rvz"),
  });
  return finished(
    manager,
    validIntent({
      linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
      signing: pinnedSigning(PREDECESSOR),
    }),
  );
}

describe("the relayed notice of a moved pin", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(`${DATE}T12:00:00Z`));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test.each(["partnerCertificateMoved", "partnerCertificateMoveUnrecorded"])(
    "%s on a run composed into its own folder is not saved, and names no path",
    async (source) => {
      const record = await composedRun(source, MOVE);
      const notice = soleWarning(record);
      expect(notice.source).toBe(source);
      expect(notice.partnerCertificateMove).toEqual(MOVE);
      expect(notice.message).toContain(
        "The change is not saved to your alcove.yaml.",
      );
      expect(notice.message).toContain(SUCCESSOR);
      expect(notice.message).not.toContain(record.workdir);
      expect(notice.message).not.toContain(`/${JOB_FILE_NAMES.config}`);
    },
  );

  test("a field that is not two canonical fingerprints is dropped, and the notice states no value", async () => {
    const record = await composedRun("partnerCertificateMoved", {
      predecessor: PREDECESSOR,
      successor: PREDECESSOR,
    });
    const notice = soleWarning(record);
    expect(notice).not.toHaveProperty("partnerCertificateMove");
    expect(notice.message).toContain("The change is not saved");
    expect(notice.message).not.toContain(PREDECESSOR);
  });

  test.each([
    ["partnerCertificateMoved", "saved"],
    ["partnerCertificateMoveUnrecorded", "unsaved"],
  ] as const)(
    "%s on a run of the working folder's alcove.yaml reads as a move %s there",
    async (source, recording) => {
      const dataRoot = scratchDir("move-opened");
      fs.writeFileSync(
        path.join(dataRoot, JOB_FILE_NAMES.config),
        stringifyYaml(
          snakeizeKeys({
            connection: {
              channel: "webrtc",
              server: TEST_SIGNALING_SERVER,
              role: "inviter",
            },
            linkageTerms: validLinkageTerms(),
          }),
        ),
      );
      fs.writeFileSync(
        path.join(dataRoot, ".alcove.key"),
        JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
        { mode: 0o600 },
      );
      const manager = managerOver(dataRoot, moveEnv(source, MOVE), {
        jobInputDir: inviteInputDir(scratchDir),
      });
      manager.openMountedConfiguration();
      const { sharedSecret: _omitted, ...intent } = validWebrtcIntent({
        inputFile: { name: TEST_INVITE_INPUT_NAME },
        inputCsv: undefined,
      });
      const record = await finished(manager, {
        ...intent,
        mountedConfigurationOpened: true,
        signing: { mode: "certificate" },
      });
      expect(soleWarning(record).message).toBe(
        partnerCertificateMoveNotice(MOVE, recording, DATE),
      );
    },
  );
});

describe("a move to a certificate whose ML-DSA-87 self-signature was not checked", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(`${DATE}T12:00:00Z`));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("the notice ends on the qualifier only where the event states it", () => {
    for (const recording of ["saved", "unsaved", "composed"] as const) {
      const qualified = partnerCertificateMoveNotice(
        MOVE,
        recording,
        DATE,
        true,
      );
      const plain = partnerCertificateMoveNotice(MOVE, recording, DATE);
      expect(qualified.startsWith(plain)).toBe(true);
      expect(qualified.slice(plain.length)).toBe(
        " This run checked the new certificate's ECDSA signature only, " +
          "since it cannot verify ML-DSA-87. To check its ML-DSA-87 " +
          "signature, open this run's receipt on " +
          "the Verify an exchange record page of the Alcove web app in " +
          "Chromium, or run 'alcove verify-receipt' on it from the standard " +
          "Alcove image, not the -fips one. If this run writes no receipt, " +
          "check the first receipt from this partner that way before you " +
          "rely on them.",
      );
      expect(plain).not.toContain("ML-DSA-87");
    }
  });

  test.each(["partnerCertificateMoved", "partnerCertificateMoveUnrecorded"])(
    "%s relays the field and states the qualifier",
    async (source) => {
      const manager = managerOver(
        scratchDir("move-ml-dsa-root"),
        {
          STUB_EXIT_CODE: "0",
          STUB_FD3_EVENTS: JSON.stringify([
            {
              v: 1,
              type: "warning",
              source,
              message: CLI_MOVED_NOTICE,
              partnerCertificateMove: MOVE,
              mlDsa87SelfSignature: "notChecked",
            },
            { v: 1, type: "result", resultWritten: true },
          ]),
        },
        { jobRendezvousDir: scratchDir("move-ml-dsa-rvz") },
      );
      const record = await finished(
        manager,
        validIntent({
          linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
          signing: pinnedSigning(PREDECESSOR),
        }),
      );
      const notice = soleWarning(record);
      expect(notice.mlDsa87SelfSignature).toBe("notChecked");
      expect(notice.partnerCertificateMove).toEqual(MOVE);
      expect(notice.message).toBe(
        partnerCertificateMoveNotice(MOVE, "composed", DATE, true),
      );
    },
  );
});

describe("a configuration the CLI wrote a replaced fingerprint into", () => {
  const partnerPredecessor = { fingerprint: PREDECESSOR, replacedOn: DATE };
  const mountedDocument = mountedConfigurationDocument(
    stringifyYaml(
      snakeizeKeys({
        connection: { channel: "filedrop", path: "/srv/exchange/drop" },
        linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
        signing: {
          mode: "certificate",
          partnerFingerprint: SUCCESSOR,
          partnerPredecessor,
        },
      }),
    ),
  );

  test("a signed run of it composes the replaced fingerprint beside the pin", () => {
    const composed = withOpenedPartnerPin(
      validIntent({
        linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
        mountedConfigurationOpened: true,
        signing: { mode: "certificate" },
      }),
      mountedDocument.signing,
    );
    expect(composedSigning(composed, "/run/signing/identity.json")).toEqual({
      mode: "certificate",
      identityFile: "/run/signing/identity.json",
      partnerFingerprint: SUCCESSOR,
      partnerPredecessor,
    });
  });

  test("a pin the configuration marks unconfirmed is composed unconfirmed", () => {
    const composed = withOpenedPartnerPin(
      validIntent({
        linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
        mountedConfigurationOpened: true,
        signing: { mode: "certificate" },
      }),
      {
        mode: "certificate",
        partnerFingerprint: SUCCESSOR,
        partnerFingerprintConfirmed: false,
      },
    );
    expect(composedSigning(composed, "/run/signing/identity.json")).toEqual({
      mode: "certificate",
      identityFile: "/run/signing/identity.json",
      partnerFingerprint: SUCCESSOR,
      partnerFingerprintConfirmed: false,
    });
  });

  test.each([
    ["as read", false],
    ["converted to the console's paths", true],
  ])("a signing run of an opened configuration %s", (_how, converted) => {
    const handoff = buildJobHandoff(
      validIntent({
        linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
        signing: pinnedSigning(SUCCESSOR),
      }),
      undefined,
      {
        credentialPasted: false,
        filedropSplit: false,
        mountedDocument,
        mountedDocumentConverted: converted,
      },
    );
    if (handoff.template.kind !== "config")
      throw new Error("expected a configuration template");
    expect(
      parseExchangeSpec(parseYaml(handoff.template.yaml)).signing
        ?.partnerPredecessor,
    ).toEqual(partnerPredecessor);
  });
});
