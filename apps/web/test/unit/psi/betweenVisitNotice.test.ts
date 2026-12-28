import { describe, expect, test } from "vitest";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  betweenVisitNotice,
  inputMissingNotice,
} from "@psi/managed/betweenVisitNotice";
import { REPEATED_MISS_TITLE } from "@psi/managed/managedFailureCopy";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { dateTimeLabel } from "@psi/formatting";
import { managedFailureNotified } from "@psi/managed/managedFailureNotice";

import { MANAGED_FAILURE_TIER_EVIDENCE } from "../../utils/managedFailureTierEvidence";
import { SFTP_RECORD_FIELDS } from "../../utils/sftpNoShow";
import { heldRecordFields } from "../../utils/heldRecords";
import { managedRecordFixture } from "../../utils/managedRecordFixture";
import { repeatedMisses } from "../../utils/repeatedMisses";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedFailureTier } from "@psi/managed/managedFailureTiers";
import type { ManagedLocalState } from "@psi/managed/managedLocalStateShape";
import type { MissCause } from "../../utils/repeatedMisses";

// What the installed runtime says between visits, read off the same bookkeeping the
// next visit reads: one notice per moment the design names, silence everywhere else,
// and a tag that fires an occurrence once and holds a standing state to one notice.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = "2026-07-14T09:00:00.000Z";
const NEXT_WINDOW = "2026-07-15T09:00:00.000Z";

function schedule(
  overrides: Partial<ManagedExchangeSchedule> = {},
): ManagedExchangeSchedule {
  return {
    anchor: "2026-07-01T09:00:00.000Z",
    intervalDays: 1,
    windowSeconds: 3600,
    nextWindow: NEXT_WINDOW,
    consecutiveMisses: 0,
    ...overrides,
  };
}

function record(
  overrides: Partial<ManagedExchangeRecord> = {},
): ManagedExchangeRecord {
  return managedRecordFixture({
    id: "riverbend",
    schedule: schedule(),
    ...overrides,
  });
}

function failed(
  failureKind: ManagedExchangeLastRun["failureKind"],
): ManagedExchangeLastRun {
  return { at: RUN_AT, outcome: "failed", failureKind };
}

describe("betweenVisitNotice: the completed run", () => {
  test("a run that staled the backup prompts the re-export", () => {
    const notice = betweenVisitNotice({
      record: record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "succeeded",
      now: NOW,
    });

    expect(notice?.kind).toBe("backup");
    expect(notice?.body).toContain("Riverbend quarterly");
    expect(notice?.body).toContain("back up this exchange");
  });

  describe("whose backup is current", () => {
    const noticeOf = (
      fields: Partial<Parameters<typeof betweenVisitNotice>[0]> = {},
    ) =>
      betweenVisitNotice({
        record: record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }),
        local: { backup: { backedUpAt: RUN_AT } },
        caughtUpMisses: 0,
        disposition: "succeeded",
        runAt: RUN_AT,
        now: NOW,
        ...fields,
      });

    test("gives the label and no other data of the run", () => {
      expect(noticeOf()).toEqual({
        kind: "succeeded",
        title: "A scheduled run finished",
        body: "Riverbend quarterly ran.",
        tag: `riverbend|succeeded:${RUN_AT}`,
      });
    });

    test("is tagged by its own run where the store holds an earlier one", () => {
      const runAt = "2026-07-15T09:00:00.000Z";
      expect(noticeOf({ runAt })?.tag).toBe(`riverbend|succeeded:${runAt}`);
      expect(noticeOf({ runAt, local: undefined })?.tag).toBe(
        `riverbend|backup:${runAt}`,
      );
    });

    test("says nothing where the run was not a scheduled one", () => {
      expect(noticeOf({ metByAnotherRun: true })).toBeUndefined();
    });
  });

  test("each run is its own occurrence, so two runs produce two tags", () => {
    const tagOf = (at: string) =>
      betweenVisitNotice({
        record: record({ lastRun: { at, outcome: "succeeded" } }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "succeeded",
        runAt: at,
        now: NOW,
      })?.tag;

    expect(tagOf(RUN_AT)).not.toBe(tagOf("2026-07-15T09:00:00.000Z"));
  });
});

describe("betweenVisitNotice: the missed window", () => {
  test("one miss is informational and names the next window", () => {
    const notice = betweenVisitNotice({
      record: record({
        schedule: schedule({ consecutiveMisses: 1 }),
        lastRun: { at: RUN_AT, outcome: "missed" },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });

    expect(notice?.kind).toBe("missed");
    expect(notice?.body).toBe(
      "Riverbend quarterly: your partner did not arrive in this run window. " +
        `The next window opens ${dateTimeLabel(new Date(NEXT_WINDOW))}. To ` +
        "run sooner, you and your partner can both choose Run exchange " +
        "before then. If you ran this exchange elsewhere, import it again " +
        "here to make it runnable.",
    );
  });

  test("a window that passed while this app was closed says so, not that the partner did not arrive", () => {
    const body = betweenVisitNotice({
      record: record({
        schedule: schedule({ consecutiveMisses: 1 }),
        lastRun: { at: RUN_AT, outcome: "missed", appNotRunning: true },
      }),
      local: undefined,
      caughtUpMisses: 1,
      now: NOW,
    })?.body;

    expect(body).toContain(
      "Riverbend quarterly: this app was not running during the window that " +
        `closed ${dateTimeLabel(new Date(RUN_AT))}.`,
    );
    expect(body).not.toContain("did not arrive");
  });

  test("the escalation threshold turns the copy into the coordination prompt", () => {
    const notice = betweenVisitNotice({
      record: record(repeatedMisses(schedule(), ["no-partner", "no-partner"])),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });

    expect(notice?.kind).toBe("repeated-misses");
    expect(notice?.title).toBe(REPEATED_MISS_TITLE);
    expect(notice?.body).toBe(
      "Riverbend quarterly: 2 scheduled runs were missed. Most " +
        "likely your schedule and your partner's open different " +
        "windows. Compare the next window in UTC, the repeat, and " +
        "the window length under Run schedule on this exchange's page with " +
        "your partner's, and check this device's clock. If you ran this " +
        "exchange elsewhere, import it again here to make it runnable.",
    );
  });

  test("the escalated tag names the standing state, not the window", () => {
    const escalated = (consecutiveMisses: number, nextWindow: string) =>
      betweenVisitNotice({
        record: record({
          schedule: schedule({ consecutiveMisses, nextWindow }),
        }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "missed",
        now: NOW,
      })?.tag;

    expect(escalated(2, NEXT_WINDOW)).toBe(
      escalated(3, "2026-07-16T09:00:00.000Z"),
    );
  });

  test("windows elapsed while the runtime was away earn one notice", () => {
    const notice = betweenVisitNotice({
      record: record(
        repeatedMisses(schedule(), Array<MissCause>(4).fill("not-running")),
      ),
      local: undefined,
      caughtUpMisses: 4,
      now: NOW,
    });

    expect(notice?.kind).toBe("repeated-misses");
    expect(notice?.body).toBe(
      "Riverbend quarterly: 4 scheduled runs were missed. This app was " +
        "not running for any of them. Turn on start at sign-in from the " +
        "installed app's menu, or open the app before each window. Keep this " +
        "device awake and online while each window is open. If you ran this " +
        "exchange elsewhere, import it again here to make it runnable.",
    );
  });
});

describe("a window whose input file is missing", () => {
  const CLOSES_AT = Date.parse("2026-07-14T10:00:00.000Z");

  test("says the file is missing and that the run starts once it is there", () => {
    expect(inputMissingNotice(record(), CLOSES_AT)).toEqual({
      kind: "input",
      title: "A scheduled run is waiting for its input file",
      body:
        "Riverbend quarterly: input.csv is missing from this exchange's " +
        "folder. The run starts once the file is there, before this window " +
        `closes ${dateTimeLabel(new Date(CLOSES_AT))}.`,
      tag: "riverbend|input-missing:2026-07-14T10:00:00.000Z",
    });
  });

  test("earns no second notice as it closes", () => {
    expect(
      betweenVisitNotice({
        record: record({ lastRun: { ...failed("input"), missingInput: true } }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      }),
    ).toBeUndefined();
  });
});

describe("betweenVisitNotice: the failures that need the operator", () => {
  /** The notice a failed window earns, whose title and tag per tier are
   * managedFailureNotice.test.ts's. */
  const noticeFor = (
    lastRun: ManagedExchangeLastRun,
    overrides: Partial<ManagedExchangeRecord> = {},
  ) =>
    betweenVisitNotice({
      record: record({ lastRun, ...overrides }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });

  const PINNED = `${"P".repeat(42)}A`;
  const PRESENTED = `${"Q".repeat(42)}A`;
  /** The notice for a refused certificate, on an exchange that pins
   * `partnerFingerprint`. */
  const refusedCertificate = (
    partnerFingerprint: string,
    side?: ManagedExchangeRecord["side"],
  ) =>
    noticeFor(
      {
        ...failed("refused-partner-certificate"),
        partnerCertificate: { pinned: PINNED, presented: PRESENTED },
      },
      {
        side,
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
          signing: {
            mode: "certificate",
            partnerFingerprint,
          },
        }),
        signingIdentity: { kind: "browser", fingerprint: `${"S".repeat(42)}A` },
      },
    );

  test.each(["inviter", "acceptor"] as const)(
    "the %s's scheduled run that refused a changed certificate sends the operator to the app to check it with the partner",
    (side) => {
      expect(refusedCertificate(PINNED, side)?.body).toBe(
        "Riverbend quarterly: Your partner presented a different signing " +
          "certificate. Open this app and check its fingerprint with your " +
          "partner. Later runs stop until this is settled.",
      );
    },
  );

  test("once the operator trusts the presented fingerprint, the notice says it is trusted and to run again", () => {
    const trusted = refusedCertificate(PRESENTED);
    expect(trusted?.title).toBe("The run could not be completed");
    expect(trusted?.body).toBe(
      "Riverbend quarterly: Your partner presented a signing certificate " +
        "other than the one this exchange holds for them. You have since " +
        "trusted its fingerprint. Open this app and run this exchange again.",
    );
    expect(refusedCertificate(`${"R".repeat(42)}A`)?.body).toContain(
      "Ask your partner to check how they sign",
    );
  });

  test.each([
    [
      "signing-identity-missing",
      "This browser does not hold its signing key. Open this app and " +
        "load it from its file under 'Signing keys'. Later runs stop " +
        "the same way until this is fixed.",
    ],
    [
      "partner-refused-certificate",
      "Your partner has a different signing fingerprint on file for you. Ask " +
        "them to check yours with you and trust it. Later runs stop the same " +
        "way until this is settled.",
    ],
  ] as const)("on an exchange that signs, %s gives its step", (kind, said) => {
    const signingIdentity = {
      kind: "browser",
      fingerprint: `${"S".repeat(42)}A`,
    } as const;
    expect(noticeFor(failed(kind), { signingIdentity })?.body).toBe(
      `Riverbend quarterly: ${said}`,
    );
  });

  test("a standing state's tag repeats, so the next window says nothing more", () => {
    const tagFor = (at: string) =>
      betweenVisitNotice({
        record: record({ lastRun: { ...failed("input"), at } }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      })?.tag;

    expect(tagFor(RUN_AT)).toBe(tagFor("2026-07-15T09:00:00.000Z"));
  });

  test("an input over the size limit names the limit and the command-line tool, and notifies apart from an unreadable file", () => {
    const oversized = noticeFor({ ...failed("input"), oversizedInput: true });
    expect(oversized?.body).toContain(
      "Your input file is larger than the 200 MB maximum. Put a CSV file " +
        "under 200 MB in place (input.csv in this exchange's folder, where it " +
        "has one). The command-line tool takes larger files.",
    );
    expect(oversized?.body).not.toContain("could not be read");
    const other = noticeFor(failed("input"));
    expect(other?.body).toContain("The input file could not be read.");
    expect(other?.body).not.toContain("200 MB");
    expect(oversized?.tag).not.toBe(other?.tag);
  });

  test("a shortfall names the separator only where the file was read as one column", () => {
    const oneColumn = noticeFor({
      ...failed("terms-shortfall"),
      singleColumnInput: true,
    })?.body;
    expect(oneColumn).toContain("was read as a single column");
    expect(oneColumn).toContain("Save it with this exchange's separator");
    expect(oneColumn).not.toContain("Use a file that has them");
    const plain = noticeFor(failed("terms-shortfall"))?.body;
    expect(plain).toContain(
      "Your input file lacks columns this exchange needs. Use a file that " +
        "has them",
    );
    expect(plain).not.toContain("separator");
  });

  test("the one-column reading fires its own notice over a plain shortfall", () => {
    // The two readings are different standing states with different remedies, so
    // the tag tells them apart: a shortfall that becomes a one-column reading
    // says so rather than being held to the notice already sent.
    const tagFor = (lastRun: ManagedExchangeLastRun) => noticeFor(lastRun)?.tag;

    expect(
      tagFor({ ...failed("terms-shortfall"), singleColumnInput: true }),
    ).not.toBe(tagFor(failed("terms-shortfall")));
  });

  test.each([
    [
      { tooLargeBound: "webrtc-message" },
      "was over the 256 MiB one WebRTC message can hold",
    ],
    [{}, "was too large"],
    [{ setUncounted: true }, "could not be counted"],
  ] as const)(
    "a too-large notice of %o says the set %s",
    (reading, problem) => {
      expect(noticeFor({ ...failed("too-large"), ...reading })?.body).toBe(
        "Riverbend quarterly: The set of values built from your input file " +
          `for a linkage key ${problem}, so that set was not sent. Split ` +
          "your input into smaller files, then open this app and set up one " +
          "exchange for each. Later runs stop the same way until this is fixed.",
      );
    },
  );

  test("a set that could not be counted fires its own notice over a too-large one", () => {
    expect(noticeFor({ ...failed("too-large"), setUncounted: true })?.tag).toBe(
      "riverbend|too-large:uncounted",
    );
  });

  test("a failure a restore explains stays as quiet as it is in the app", () => {
    expect(
      betweenVisitNotice({
        record: record({ lastRun: failed("auth") }),
        local: { imported: { importedAt: RUN_AT } },
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      }),
    ).toBeUndefined();
  });

  test("a transport drop is left to the next visit", () => {
    expect(
      betweenVisitNotice({
        record: record({ lastRun: failed("transport") }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      }),
    ).toBeUndefined();
  });

  test("a desynced window reports the same notice as a failed one", () => {
    const forDisposition = (disposition: "failed" | "desynced") =>
      betweenVisitNotice({
        record: record({ lastRun: failed("auth") }),
        local: undefined,
        caughtUpMisses: 0,
        disposition,
        now: NOW,
      });

    expect(forDisposition("desynced")).toEqual(forDisposition("failed"));
  });
});

describe("betweenVisitNotice: a window passed while a setting holds the runs", () => {
  test.each([
    {
      kind: "a url in its own relay",
      tag: "own-relay:turn:1",
      title: "Runs are held until a relay url is fixed",
      line:
        "Runs are held: a url in TURN server urls cannot be used. Correct it " +
        "under Connection settings on the exchange's page.",
    },
    {
      kind: "the coordination server of the accepting party",
      tag: "coordination-server:host",
      title: "Runs are held until a setting is corrected",
      line:
        "Runs are held: the coordination server in your partner's invitation " +
        "cannot be used. Ask your partner for a new invitation, and accept it.",
    },
    {
      kind: "a standardization step",
      tag: "configuration:standardization.0.steps.0.params",
      title: "Runs are held until a setting is corrected",
      line:
        'Runs are held: standardization, step 1 for "last_name" cannot be ' +
        "used. Open the exchange to see how to correct it.",
    },
  ])("$kind is named with its step", ({ kind, tag, title, line }) => {
    expect(
      betweenVisitNotice({
        record: record({
          ...heldRecordFields(kind),
          label: "Riverbend quarterly",
        }),
        local: undefined,
        caughtUpMisses: 0,
        heldWindows: 1,
        now: NOW,
      }),
    ).toEqual({
      kind: "setting-held",
      title,
      body: `Riverbend quarterly did not run in its last scheduled window. ${line}`,
      tag: `riverbend|setting-held:${tag}`,
    });
  });

  test("a hold corrected before the notice says nothing", () => {
    expect(
      betweenVisitNotice({
        record: record(),
        local: undefined,
        caughtUpMisses: 0,
        heldWindows: 1,
        now: NOW,
      }),
    ).toBeUndefined();
  });
});

describe("betweenVisitNotice: everything else stays quiet", () => {
  test("a window another context held says nothing", () => {
    expect(
      betweenVisitNotice({
        record: record(),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "unattempted",
        now: NOW,
      }),
    ).toBeUndefined();
  });

  test("a wake with no window and no accrued miss says nothing", () => {
    expect(
      betweenVisitNotice({
        record: record(),
        local: undefined,
        caughtUpMisses: 0,
        now: NOW,
      }),
    ).toBeUndefined();
  });

  test("an unlabelled exchange is named without inventing one", () => {
    const notice = betweenVisitNotice({
      record: record({
        label: "",
        lastRun: { at: RUN_AT, outcome: "succeeded" },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "succeeded",
      now: NOW,
    });

    expect(notice?.body).toContain("An unnamed exchange");
  });

  test("two exchanges in the same state hold tags of their own", () => {
    const tagFor = (id: string) =>
      betweenVisitNotice({
        record: record({ id, lastRun: failed("input") }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      })?.tag;

    expect(tagFor("riverbend")).not.toBe(tagFor("lakeside"));
  });
});

describe("betweenVisitNotice: a missed window after an interrupted key exchange", () => {
  const MARKED_AT = "2026-07-13T09:00:00.000Z";

  function missedAfterMarker(consecutiveMisses: number): ManagedExchangeRecord {
    return record({
      schedule: schedule({ consecutiveMisses }),
      lastRun: { at: RUN_AT, outcome: "missed" },
      rotationInFlightSince: MARKED_AT,
    });
  }

  test("names the probable partial rotation and the re-invite", () => {
    const notice = betweenVisitNotice({
      record: missedAfterMarker(1),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });

    expect(notice?.kind).toBe("partial-rotation");
    expect(notice?.body).toContain("Riverbend quarterly");
    expect(notice?.body).toMatch(/re-invite your partner/i);
  });

  test("tells an acceptor, whose app makes no invitation, to ask for one", () => {
    const body = (local: ManagedLocalState | undefined) =>
      betweenVisitNotice({
        record: {
          ...missedAfterMarker(1),
          side: "acceptor",
          ...(local && { rotationInFlightSince: undefined }),
        },
        local,
        caughtUpMisses: 0,
        disposition: "missed",
        now: NOW,
      })?.body;

    expect(body(undefined)).toMatch(/\. Ask your partner to re-invite you\.$/);
    expect(body({ imported: { importedAt: MARKED_AT } })).toMatch(
      /\. Otherwise ask your partner to re-invite you\.$/,
    );
  });

  test("holds every later miss to one notice: the tag is the standing state", () => {
    const tagAt = (consecutiveMisses: number) =>
      betweenVisitNotice({
        record: missedAfterMarker(consecutiveMisses),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "missed",
        now: NOW,
      })?.tag;

    expect(tagAt(1)).toBe(tagAt(3));
  });

  test("the partner, holding no marker, gets the plain miss notice", () => {
    const notice = betweenVisitNotice({
      record: record({
        schedule: schedule({ consecutiveMisses: 1 }),
        lastRun: { at: RUN_AT, outcome: "missed" },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });

    expect(notice?.kind).toBe("missed");
  });
});

describe("betweenVisitNotice: a missed window after a restore", () => {
  const restored: ManagedLocalState = {
    imported: { importedAt: "2026-07-13T00:00:00.000Z" },
  };

  function missedAfterImport(consecutiveMisses: number): ManagedExchangeRecord {
    return record({
      schedule: schedule({ consecutiveMisses }),
      lastRun: { at: RUN_AT, outcome: "missed" },
    });
  }

  test("names the possibly stale copy, the newest copy and the re-invite", () => {
    const notice = betweenVisitNotice({
      record: missedAfterImport(1),
      local: restored,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });

    expect(notice?.kind).toBe("imported");
    expect(notice?.body).toContain("Riverbend quarterly");
    expect(notice?.body).toContain("restored from a backup or key file");
    expect(notice?.body).toContain("import it");
    expect(notice?.body).toMatch(/re-invite your partner/i);
  });

  test("holds every later miss to one notice: the tag is the standing state", () => {
    const tagAt = (consecutiveMisses: number) =>
      betweenVisitNotice({
        record: missedAfterImport(consecutiveMisses),
        local: restored,
        caughtUpMisses: 0,
        disposition: "missed",
        now: NOW,
      })?.tag;

    expect(tagAt(1)).toBe(tagAt(3));
  });
});

describe("betweenVisitNotice: a missed window over SFTP", () => {
  const RESTORED: ManagedLocalState = {
    imported: { importedAt: "2026-07-13T00:00:00.000Z" },
  };

  function missedOverSftp(
    consecutiveMisses: number,
    fields: Partial<ManagedExchangeRecord> = {},
    local?: ManagedLocalState,
  ) {
    return betweenVisitNotice({
      record: record({
        ...SFTP_RECORD_FIELDS,
        schedule: schedule({ consecutiveMisses }),
        lastRun: { at: RUN_AT, outcome: "missed" },
        ...fields,
      }),
      local,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });
  }

  test("one miss names the next window and no import", () => {
    expect(missedOverSftp(1)?.body).toBe(
      "Riverbend quarterly: your partner did not arrive in this run window. " +
        `The next window opens ${dateTimeLabel(new Date(NEXT_WINDOW))}. To ` +
        "run sooner, you and your partner can both choose Run exchange " +
        "before then.",
    );
  });

  test("repeated misses name the schedule and the clock and no import", () => {
    const notice = missedOverSftp(
      2,
      repeatedMisses(schedule(), ["no-partner", "no-partner"]),
    );
    expect(notice?.kind).toBe("repeated-misses");
    expect(notice?.body).toBe(
      "Riverbend quarterly: 2 scheduled runs were missed. Most " +
        "likely your schedule and your partner's open different " +
        "windows. Compare the next window in UTC, the repeat, and " +
        "the window length under Run schedule on this exchange's page with " +
        "your partner's, and check this device's clock.",
    );
  });

  test.each<[string, Partial<ManagedExchangeRecord>, ManagedLocalState?]>([
    ["an import", {}, RESTORED],
    [
      "an interrupted key exchange",
      { rotationInFlightSince: "2026-07-13T09:00:00.000Z" },
    ],
  ])("after %s stays the plain miss", (_name, fields, local) => {
    expect(missedOverSftp(1, fields, local)).toEqual(missedOverSftp(1));
  });

  test("after an import and a handshake that failed since, takes the notice WebRTC takes", () => {
    const fields: Partial<ManagedExchangeRecord> = {
      standingCondition: { since: "2026-07-13T09:00:00.000Z", kind: "auth" },
    };
    const overWebrtc = missedOverSftp(
      1,
      {
        ...fields,
        exchangeFile: record().exchangeFile,
        sftpRelayUrl: undefined,
      },
      RESTORED,
    );
    expect(overWebrtc?.kind).toBe("imported");
    expect(missedOverSftp(1, fields, RESTORED)).toEqual(overWebrtc);
  });
});

describe("betweenVisitNotice: what the plain miss asks for", () => {
  const MISSED: ManagedExchangeLastRun = { at: RUN_AT, outcome: "missed" };
  const EARLIER = "2026-07-13T09:00:00.000Z";
  const OPENS =
    "Riverbend quarterly missed a scheduled run window. The next window " +
    `opens ${dateTimeLabel(new Date(NEXT_WINDOW))}.`;
  const ELSEWHERE =
    "If you ran this exchange elsewhere, import it again here to make it " +
    "runnable.";
  const RUN_SOONER =
    "To run sooner, you and your partner can both choose Run exchange " +
    "before then.";
  const OPEN_APP = "Open this app to see what this exchange needs.";

  const UNNOTIFIED: Partial<Record<ManagedFailureTier, "nothing" | "open">> = {
    none: "nothing",
    missed: "nothing",
    transport: "nothing",
    "shard-stalled": "nothing",
    "partner-stopped-responding": "nothing",
    "custody-unreadable": "open",
    storage: "open",
    expired: "open",
  };

  function expectMiss(
    fields: Partial<ManagedExchangeRecord>,
    needs: "nothing" | "open",
  ): void {
    const bodyOf = (channel: Partial<ManagedExchangeRecord>) => {
      const notice = betweenVisitNotice({
        record: record({
          ...fields,
          ...channel,
          schedule: schedule({ consecutiveMisses: 1 }),
        }),
        local: undefined,
        caughtUpMisses: 1,
        now: NOW,
      });
      expect(notice?.kind).toBe("missed");
      expect(notice?.title).toBe("A scheduled run did not happen");
      expect(notice?.tag).toBe(`riverbend|missed:${NEXT_WINDOW}`);
      return notice?.body;
    };
    const step = needs === "nothing" ? RUN_SOONER : OPEN_APP;
    expect(bodyOf({})).toBe(`${OPENS} ${step} ${ELSEWHERE}`);
    expect(bodyOf(SFTP_RECORD_FIELDS)).toBe(`${OPENS} ${step}`);
  }

  test("the cases below hold every tier no window's end notifies of", () => {
    const tiers = Object.keys(
      MANAGED_FAILURE_TIER_EVIDENCE,
    ) as Array<ManagedFailureTier>;
    expect(Object.keys(UNNOTIFIED).sort()).toEqual(
      tiers
        .filter(
          (tier) => tier === "none" || !managedFailureNotified(tier, "miss"),
        )
        .sort(),
    );
  });

  test.each(
    Object.entries(UNNOTIFIED).map(([tier, needs]) => ({ tier, needs })),
  )("over a $tier reading: $needs", ({ tier, needs }) => {
    const [{ lastRun, expires }] =
      MANAGED_FAILURE_TIER_EVIDENCE[tier as ManagedFailureTier];
    expectMiss({ lastRun, expires }, needs);
  });

  test.each(["auth", "storage"] as const)(
    "over a standing %s condition, says to open the app",
    (kind) => {
      expectMiss(
        { lastRun: MISSED, standingCondition: { since: EARLIER, kind } },
        "open",
      );
    },
  );

  test("over a partner's failed save a run has succeeded since, says to open the app", () => {
    expectMiss(
      {
        lastRun: MISSED,
        recentRuns: [
          MISSED,
          { at: "2026-07-13T10:00:00.000Z", outcome: "succeeded" },
        ],
        standingCondition: { since: EARLIER, kind: "partner-storage" },
      },
      "open",
    );
  });
});

describe("betweenVisitNotice: a partner terms change the run did not take on", () => {
  const stored: ManagedLocalState = {
    termsProposal: {
      proposedAt: RUN_AT,
      partnerTerms: getDefaultLinkageTerms("Agency A"),
      delta: { received: { added: ["county"], removed: [] }, otherTerms: [] },
    },
  };
  const notice = (local: ManagedLocalState | undefined) =>
    betweenVisitNotice({
      record: record({ lastRun: failed("terms-change") }),
      local,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });

  test("with a proposal stored, asks the operator to apply or decline it", () => {
    expect(notice(stored)?.kind).toBe("terms-change");
    expect(notice(stored)?.body).toContain(
      "Open this app to apply their terms, or send them a terms update with " +
        "yours. Runs stop until one of you applies the other's.",
    );
  });

  test("with none stored, says their terms were declined and names no apply control", () => {
    expect(notice(undefined)?.kind).toBe("terms-change");
    expect(notice(undefined)?.body).toContain("theirs were declined");
    expect(notice(undefined)?.body).toContain(
      "run it again to accept their terms",
    );
  });
});
