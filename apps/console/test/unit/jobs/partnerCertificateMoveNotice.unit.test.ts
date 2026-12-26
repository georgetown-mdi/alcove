import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { isRelayedInformationSource } from "@alcove/console-job-api/relayedNoticeSources";
import { partnerCertificateMoveNotice } from "@jobs/partnerPinNotice";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  STUB_CONFIG_FILE_TOKEN,
  openedConfigurationRun,
  validIntent,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type {
  ComposedJobSigningChoice,
  JobCreateIntent,
} from "@alcove/console-job-api/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";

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
    for (const recording of ["saved", "unsaved"] as const) {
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
 * `move` as the event's field and `extra` beside it. */
function moveEnv(
  source: string,
  move: unknown,
  extra: Record<string, unknown> = {},
): Record<string, string> {
  return {
    STUB_EXIT_CODE: "0",
    STUB_FD3_EVENTS: JSON.stringify([
      {
        v: 1,
        type: "warning",
        source,
        message: CLI_MOVED_NOTICE,
        partnerCertificateMove: move,
        ...extra,
      },
      { v: 1, type: "result", resultWritten: true },
    ]),
  };
}

function managerOver(
  dataRoot: string,
  childEnv: Record<string, string>,
): JobManager {
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv,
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

/** A certificate-mode run of the opened configuration, its child running under
 * `childEnv`. */
async function openedRun(
  childEnv: Record<string, string>,
): Promise<{ dataRoot: string; record: JobRecord }> {
  const dataRoot = scratchDir("move-root");
  const manager = managerOver(dataRoot, childEnv);
  const record = await finished(
    manager,
    openedConfigurationRun(
      dataRoot,
      validIntent({
        linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
        signing: pinnedSigning(PREDECESSOR),
      }),
      { sharedFolder: scratchDir("move-shared") },
    ),
  );
  return { dataRoot, record };
}

describe("the relayed notice of a moved pin", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(`${DATE}T12:00:00Z`));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a field that is not two canonical fingerprints is dropped, and the notice states no value", async () => {
    const { record } = await openedRun(
      moveEnv("partnerCertificateMoveUnrecorded", {
        predecessor: PREDECESSOR,
        successor: PREDECESSOR,
      }),
    );
    const notice = soleWarning(record);
    expect(notice).not.toHaveProperty("partnerCertificateMove");
    expect(notice.message).toContain("The change is not saved");
    expect(notice.message).not.toContain(PREDECESSOR);
  });

  test.each([
    ["partnerCertificateMoved", "saved"],
    ["partnerCertificateMoveUnrecorded", "unsaved"],
  ] as const)(
    "%s reads as a move %s in the working folder's alcove.yaml, and names no path",
    async (source, recording) => {
      const { dataRoot, record } = await openedRun(moveEnv(source, MOVE));
      const notice = soleWarning(record);
      expect(notice.source).toBe(source);
      expect(notice.partnerCertificateMove).toEqual(MOVE);
      expect(notice.message).toBe(
        partnerCertificateMoveNotice(MOVE, recording, DATE),
      );
      expect(notice.message).toContain(SUCCESSOR);
      expect(notice.message).not.toContain(dataRoot);
      expect(notice.message).not.toContain(`/${JOB_FILE_NAMES.config}`);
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
    for (const recording of ["saved", "unsaved"] as const) {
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
          "Chromium, or run 'alcove record verify' on it from the standard " +
          "Alcove image, not the -fips one. If this run writes no receipt, " +
          "check the first receipt from this partner that way before you " +
          "rely on them.",
      );
      expect(plain).not.toContain("ML-DSA-87");
    }
  });

  test.each([
    ["partnerCertificateMoved", "saved"],
    ["partnerCertificateMoveUnrecorded", "unsaved"],
  ] as const)(
    "%s relays the field and states the qualifier",
    async (source, recording) => {
      const { record } = await openedRun(
        moveEnv(source, MOVE, { mlDsa87SelfSignature: "notChecked" }),
      );
      const notice = soleWarning(record);
      expect(notice.mlDsa87SelfSignature).toBe("notChecked");
      expect(notice.partnerCertificateMove).toEqual(MOVE);
      expect(notice.message).toBe(
        partnerCertificateMoveNotice(MOVE, recording, DATE, true),
      );
    },
  );
});
