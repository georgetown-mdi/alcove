import { describe, expect, test } from "vitest";

import { CONFIG_SETTING_PROBLEM_TEXT } from "@alcove/cli-contract";

import {
  KEPT_CONFIGURATION_CONSENT,
  KEPT_CONFIGURATION_INTRO,
  KEPT_CONFIGURATION_NAME_NOTE,
  KEPT_CONFIGURATION_REMEDY,
  acceptorOfferedControls,
  acceptorSentIdentity,
  keptColumnsReviewLine,
  keptConfigurationReview,
  keptIdentityLine,
  keptTermsLines,
} from "@exchange/keptConfigurationReviewModel";
import { acceptorKeptLaunchBlockedReason } from "@exchange/acceptorColumnsModel";
import { consoleAcceptReview } from "@console/consoleAcceptReview";

import { REVIEWED_TERMS } from "@alcove/testkit/reviewedInvitation";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { KeptReviewLine } from "@exchange/keptConfigurationReviewModel";
import type { ReviewedKeptConfiguration } from "@alcove/cli-contract";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

// Over an alcove.yaml kept in the console's working folder, the accept page
// shows the CLI's own account of what accepting changes in it and which of
// its settings govern the run, and withholds every control the run would
// ignore. A fresh folder's page is unchanged.

const REFERENCE = "00000000-0000-4000-8000-000000000001";

const PINNED = "A".repeat(43);
const INVITED = "B".repeat(43);

const KEPT: ReviewedKeptConfiguration = {
  secret: "replaced",
  secretExpires: "2099-01-01T00:00:00.000Z",
  partnerPinReplaced: { pinned: PINNED, invitation: INVITED },
  invitationRelay: "set",
  retainModeSettings: ["retain_files", "lockless_rendezvous"],
  keptSettings: [
    {
      setting: "coordinationServer",
      invitation: "peers.partner.test:443/peerjs",
      kept: "peers.own.test:443/peerjs",
    },
  ],
  allowedRelays: ["relay.own.test:3478"],
  relayAllowances: [
    { kind: "turn", url: "turn:relay.partner.test:3478", allowed: false },
    { kind: "turn", url: "turn:relay.own.test:3478", allowed: true },
  ],
  columnsSent: ["email", "phone"],
  signing: { mode: "certificate", identityFile: "/run/signing/id.json" },
};

function opened(keptConfiguration?: ReviewedKeptConfiguration) {
  const review = consoleAcceptReview(
    {
      kind: "held",
      invitationReference: REFERENCE,
      demoSiteLink: false,
      review: REVIEWED_TERMS,
      ...(keptConfiguration !== undefined ? { keptConfiguration } : {}),
    },
    new Date("2026-01-01T00:00:00.000Z"),
  );
  if (review.kind !== "ready") throw new Error("not opened");
  return review.invitation;
}

/** `line` as the page reads it, each quoted value in brackets. */
function read(line: KeptReviewLine): string {
  return line
    .map((segment) =>
      typeof segment === "string" ? segment : `[${segment.code}]`,
    )
    .join("");
}

describe("the accept page over a kept alcove.yaml", () => {
  test("opens with the CLI's account of the take", () => {
    expect(opened(KEPT)).toMatchObject({
      source: "reviewed",
      keptConfiguration: KEPT,
    });
  });

  test("states the secret and the pin replaced, with both fingerprints", () => {
    const changes = keptConfigurationReview(KEPT).changes.map(read);
    expect(changes).toContain(
      "The shared secret your key holds is replaced with this invitation's. " +
        "It expires [2099-01-01T00:00:00.000Z].",
    );
    expect(changes).toContain(
      `The partner signing fingerprint your alcove.yaml pins, [${PINNED}], ` +
        `is replaced with this invitation's, [${INVITED}].`,
    );
    expect(changes).toContain(
      "The relay this invitation names is recorded in the file.",
    );
    expect(changes).toContain(
      "These file-handling settings are turned on, as the invitation asks: " +
        "[retain_files], [lockless_rendezvous].",
    );
  });

  test("states the settings of the file that govern the run, each invitation relay marked", () => {
    const governing = keptConfigurationReview(KEPT).governing.map(read);
    expect(governing).toEqual([
      "Allowed relays: [relay.own.test:3478].",
      "This invitation's relay [turn:relay.partner.test:3478] is left out by these allowed relays.",
      "This invitation's relay [turn:relay.own.test:3478] is kept by these allowed relays.",
      "Columns sent to your partner for each matched row: [email], [phone].",
      "Receipts: a signed receipt both parties and an auditor can check, " +
        "signed with the signing key file [/run/signing/id.json].",
      "Coordination server: the file keeps [peers.own.test:443/peerjs] " +
        "over this invitation's [peers.partner.test:443/peerjs].",
    ]);
  });

  test("escapes an address or a folder that holds a look-alike or invisible character", () => {
    const review = keptConfigurationReview({
      ...KEPT,
      keptSettings: [
        {
          setting: "sftpServer",
          invitation: "sft\u0440\u200e.partner.test",
          kept: "s\u00edtio.own.test",
        },
        {
          setting: "folder",
          invitation: "/dr\u043ep\u2028\u00ad",
          kept: "/drop",
        },
      ],
      allowedRelays: ["r\u0435lay.partner.test"],
      relayAllowances: [
        {
          kind: "turn",
          url: "turn:r\u0435lay.partner.test:3478",
          allowed: false,
        },
      ],
    });
    const lines = review.governing.map(read);
    expect(lines).toContain("Allowed relays: [r\\u0435lay.partner.test].");
    expect(lines).toContain(
      "SFTP server: the file keeps [s\\xedtio.own.test] over this " +
        "invitation's [sft\\u0440\\u200e.partner.test].",
    );
    expect(lines).toContain(
      "Folder: the file keeps [/drop] over this invitation's " +
        "[/dr\\u043ep\\u2028\\xad].",
    );
    expect(lines).toContain(
      "This invitation's relay [turn:r\\u0435lay.partner.test:3478] is left " +
        "out by these allowed relays.",
    );
  });

  test("shows two long folders that differ only at the end whole", () => {
    const folder = `/${"d".repeat(300)}`;
    const review = keptConfigurationReview({
      ...KEPT,
      keptSettings: [
        {
          setting: "folder",
          invitation: `${folder}/theirs`,
          kept: `${folder}/ours`,
        },
      ],
    });
    expect(review.governing.map(read)).toContain(
      `Folder: the file keeps [${folder}/ours] over this invitation's ` +
        `[${folder}/theirs].`,
    );
  });

  test("states a first secret and pin, and a file setting no relays, columns or signing", () => {
    const first: ReviewedKeptConfiguration = {
      secret: "stored",
      partnerPinWritten: INVITED,
      keptSettings: [],
      signing: { mode: "none" },
    };
    const review = keptConfigurationReview(first);
    expect(review.changes.map(read)).toEqual([
      "This invitation's shared secret is saved as your key.",
      `Your alcove.yaml pins this invitation's partner signing fingerprint, [${INVITED}].`,
    ]);
    expect(review.governing.map(read)).toEqual([
      "Allowed relays: the file sets none, so a run may use any relay.",
      "Columns sent: the file declares no columns, so your data file decides them.",
      "Receipts: none, only the ordinary unsigned record.",
    ]);
    expect(read(keptColumnsReviewLine(first))).toBe(
      "Columns sent: the file declares no columns, so your data file decides them.",
    );
  });

  test("states signed receipts where accepting turns them on in a file that does not sign", () => {
    const review = keptConfigurationReview({
      ...KEPT,
      signing: { mode: "none" },
      setsCertificateSigning: {
        identityFile: "/data/key.json",
        fingerprint: "F",
      },
    });
    expect(review.changes.map(read)).toContain(
      "Signed receipts are turned on, with the signing key file [/data/key.json].",
    );
    expect(review.governing.map(read)).toContain(
      "Receipts: a signed receipt both parties and an auditor can check, " +
        "signed with the signing key file [/data/key.json].",
    );
  });

  test.each(["asking", "unanswered"] as const)(
    "states nothing of receipts as checked while a new review is %s",
    (state) => {
      const governing = keptConfigurationReview(KEPT, state).governing;
      expect(
        governing.map(read).filter((line) => line.startsWith("Receipts:")),
      ).toEqual(["Receipts: not checked since your signing key was made."]);
    },
  );

  test("withholds every control the kept file overrides", () => {
    expect(acceptorOfferedControls(opened(KEPT))).toEqual({
      name: false,
      duplicateMatching: false,
      columns: false,
      cleaning: false,
      allowedRelays: false,
      fileHandling: false,
      receipts: false,
    });
  });

  // alcove accept over a kept alcove.yaml uses its linkage_terms.identity and
  // linkage_terms.deduplicate whatever --identity or --deduplicate states.
  test("sends no name, so alcove accept takes the kept file's own", () => {
    expect(acceptorSentIdentity(opened(KEPT), "")).toBeUndefined();
    expect(acceptorSentIdentity(opened(KEPT), "Accepting Org")).toBeUndefined();
  });

  test("words its copy plainly, with no dash a reader sees", () => {
    for (const text of [
      KEPT_CONFIGURATION_INTRO,
      KEPT_CONFIGURATION_NAME_NOTE,
      KEPT_CONFIGURATION_REMEDY,
      KEPT_CONFIGURATION_CONSENT,
      ...keptConfigurationReview(KEPT).changes.map(read),
      ...keptConfigurationReview(KEPT).governing.map(read),
    ])
      expect(text).not.toMatch(/[–—]/);
  });

  test("holds the launch only on the step's own blocks, never on the columns", () => {
    const none = {
      offline: false,
      deduplicatePairRefused: false,
      deduplicateChangedAfterConsent: false,
      connectionBlocked: false,
      exchangeFilesProblems: [],
      connectionTuningProblems: [],
      runDiagnosticsProblems: [],
      receiptsProblems: [],
    };
    expect(acceptorKeptLaunchBlockedReason(none)).toBeUndefined();
    expect(
      acceptorKeptLaunchBlockedReason({
        ...none,
        connectionTuningProblems: ["Say why."],
      }),
    ).toEqual({
      line: "Resolve the connection-tuning settings above before you can start. The problem: Say why.",
      kind: "refused",
    });
  });
});

describe("the accept page over a fresh working folder", () => {
  test("opens with no account and offers every control", () => {
    const invitation: AcceptableInvitation = opened();
    expect(invitation).not.toHaveProperty("keptConfiguration");
    expect(acceptorOfferedControls(invitation)).toEqual({
      name: true,
      duplicateMatching: true,
      columns: true,
      cleaning: true,
      allowedRelays: true,
      fileHandling: true,
      receipts: true,
    });
  });

  test("sends the committed name as this party's label", () => {
    expect(acceptorSentIdentity(opened(), "Accepting Org")).toBe(
      "Accepting Org",
    );
  });
});

describe("the kept file's identity and deduplicate on the accept page", () => {
  const SHOWN: WorkingFolderSettingsAnswer = {
    kind: "shown",
    settings: [
      { key: "connection.channel", source: "file", value: "sftp" },
      { key: "linkage_terms.identity", source: "file", value: "Kept Org" },
      { key: "linkage_terms.deduplicate", source: "file", value: true },
    ],
  };

  test("states both as the CLI's listing of the file gives them", () => {
    expect(keptTermsLines(SHOWN).map(read)).toEqual([
      "[linkage_terms.identity]: [Kept Org]",
      "[linkage_terms.deduplicate]: [true]",
    ]);
    expect(keptIdentityLine(SHOWN)).toEqual([
      { code: "linkage_terms.identity" },
      ": ",
      { code: "Kept Org" },
    ]);
  });

  test("marks a value the file does not state and a setting it does not list", () => {
    const answer: WorkingFolderSettingsAnswer = {
      kind: "shown",
      settings: [
        { key: "linkage_terms.deduplicate", source: "default", value: false },
      ],
    };
    expect(keptTermsLines(answer).map(read)).toEqual([
      "[linkage_terms.identity]: [not set]",
      "[linkage_terms.deduplicate]: [false (default)]",
    ]);
  });

  test("states a problem the command found with a setting, in its words", () => {
    const answer: WorkingFolderSettingsAnswer = {
      kind: "shown",
      settings: [
        {
          key: "linkage_terms.identity",
          source: "file",
          value: "<your name>",
          problems: ["placeholder"],
        },
      ],
    };
    expect(read(keptIdentityLine(answer) ?? [])).toBe(
      `[linkage_terms.identity]: [<your name>] Problem: ${CONFIG_SETTING_PROBLEM_TEXT.placeholder}`,
    );
  });

  test("states nothing where the page holds no listing of the file", () => {
    for (const answer of [
      undefined,
      { kind: "absent" },
      { kind: "unavailable" },
      { kind: "refused", error: "refused", detail: null },
    ] satisfies Array<WorkingFolderSettingsAnswer | undefined>) {
      expect(keptTermsLines(answer)).toEqual([]);
      expect(keptIdentityLine(answer)).toBeUndefined();
    }
  });

  test("leaves the CLI's account of the file as it was", () => {
    expect(keptConfigurationReview(KEPT).governing).toHaveLength(6);
  });
});
