import { describe, expect, test } from "vitest";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  COMPROMISE_ACKNOWLEDGE_LABEL,
  DOES_NOT_ADD_UP_OPTION,
} from "@psi/managed/managedFailureConfirmation";
import {
  REPEATED_MISS_TITLE,
  SINGLE_COLUMN_DELIMITER_REMEDY,
} from "@psi/managed/managedFailureCopy";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { dateTimeLabel } from "@psi/formatting";

import { managedRunTierFailure } from "@recurring/managedRunLaunchModel";

import { SFTP_RECORD_FIELDS } from "../../utils/sftpNoShow";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedFailureTier } from "@psi/managed/managedFailureTiers";
import type { ManagedLocalState } from "@psi/managed/managedLocalStateShape";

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

/** The in-app alert's title for a tier, which the notification's title holds to. */
function alertTitle(tier: ManagedFailureTier): string {
  const failure = managedRunTierFailure(tier, record(), undefined);
  if (!("title" in failure))
    throw new Error(`the ${tier} tier has no alert title`);
  return failure.title;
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

  test("a run whose backup is current says nothing", () => {
    const local: ManagedLocalState = { backup: { backedUpAt: RUN_AT } };

    expect(
      betweenVisitNotice({
        record: record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }),
        local,
        caughtUpMisses: 0,
        disposition: "succeeded",
        now: NOW,
      }),
    ).toBeUndefined();
  });

  test("each run is its own occurrence, so two runs produce two tags", () => {
    const first = betweenVisitNotice({
      record: record({ lastRun: { at: RUN_AT, outcome: "succeeded" } }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "succeeded",
      now: NOW,
    });
    const second = betweenVisitNotice({
      record: record({
        lastRun: { at: "2026-07-15T09:00:00.000Z", outcome: "succeeded" },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "succeeded",
      now: NOW,
    });

    expect(first?.tag).not.toBe(second?.tag);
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
    expect(notice?.body).toContain("Otherwise no action is needed");
    expect(notice?.body).toContain("next window opens");
  });

  test("one miss names the import a copy run elsewhere needs, ahead of the all-clear", () => {
    const body = betweenVisitNotice({
      record: record({
        schedule: schedule({ consecutiveMisses: 1 }),
        lastRun: { at: RUN_AT, outcome: "missed" },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    })?.body;

    expect(body).toContain(
      "If you ran this exchange elsewhere, import it again here to make it " +
        "runnable. Otherwise no action is needed; the next window runs as " +
        "scheduled.",
    );
  });

  test("the escalation threshold turns the copy into the coordination prompt", () => {
    const notice = betweenVisitNotice({
      record: record({
        schedule: schedule({ consecutiveMisses: 2 }),
        lastRun: { at: RUN_AT, outcome: "missed" },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });

    expect(notice?.kind).toBe("repeated-misses");
    expect(notice?.title).toBe(REPEATED_MISS_TITLE);
    expect(notice?.body).toBe(
      "Riverbend quarterly: 2 scheduled runs in a row have not happened, " +
        "most likely because your schedule and your partner's open " +
        "different windows. Compare the next window in UTC, the repeat, and " +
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
      record: record({ schedule: schedule({ consecutiveMisses: 4 }) }),
      local: undefined,
      caughtUpMisses: 4,
      now: NOW,
    });

    expect(notice?.kind).toBe("repeated-misses");
    expect(notice?.body).toContain("4 scheduled runs in a row");
  });
});

describe("betweenVisitNotice: the window an answer held back", () => {
  /** The record a skipped window leaves: the answered condition, and the window's
   * own outcome where a run's would have been. */
  function skipped(): ManagedExchangeRecord {
    return record({
      lastRun: { at: RUN_AT, outcome: "skipped" },
      standingCondition: {
        since: "2026-07-13T09:00:00.000Z",
        kind: "auth",
        response: { kind: "compromise", at: "2026-07-13T10:00:00.000Z" },
      },
    });
  }

  test("names the exchange, what stopped the run, and the way back", () => {
    const notice = betweenVisitNotice({
      record: skipped(),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "skipped",
      now: NOW,
    });

    expect(notice?.kind).toBe("skipped");
    expect(notice?.body).toBe(
      "Riverbend quarterly skipped a scheduled run because on " +
        `${dateTimeLabel(new Date("2026-07-13T10:00:00.000Z"))} you answered ` +
        '"Something does not add up" about a failed run. Once your partner ' +
        "confirms on a trusted channel, open it in Recurring exchanges and " +
        'choose "Partner confirmed on another channel", or remove it.',
    );
  });

  test("states the answer, its date, and the screen and control that clear it", () => {
    const notice = betweenVisitNotice({
      record: skipped(),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "skipped",
      now: NOW,
    });

    expect(notice?.body).toContain(`"${DOES_NOT_ADD_UP_OPTION}"`);
    // The answer's own instant, not the skipped window's or the failure's.
    expect(notice?.body).toContain(
      `on ${dateTimeLabel(new Date("2026-07-13T10:00:00.000Z"))} you answered`,
    );
    expect(notice?.body).not.toContain(
      dateTimeLabel(new Date("2026-07-13T09:00:00.000Z")),
    );
    expect(notice?.body).toContain("open it in Recurring exchanges");
    expect(notice?.body).toContain(`"${COMPROMISE_ACKNOWLEDGE_LABEL}"`);
  });

  test("leaves the date out rather than inventing one where the record holds no answer", () => {
    const notice = betweenVisitNotice({
      record: record({ lastRun: { at: RUN_AT, outcome: "skipped" } }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "skipped",
      now: NOW,
    });

    expect(notice?.kind).toBe("skipped");
    expect(notice?.body).toContain(
      'because you answered "Something does not add up"',
    );
  });

  test("is not the miss notice, whatever the misses beside it", () => {
    const notice = betweenVisitNotice({
      record: skipped(),
      local: undefined,
      // A wake that found windows elapsed before this one still reports the
      // answer holding the schedule, not another quiet miss.
      caughtUpMisses: 3,
      disposition: "skipped",
      now: NOW,
    });

    expect(notice?.kind).toBe("skipped");
  });

  test("holds every window it skips to one notice: the tag is the standing state", () => {
    const first = betweenVisitNotice({
      record: skipped(),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "skipped",
      now: NOW,
    });
    const second = betweenVisitNotice({
      record: record({
        lastRun: { at: "2026-07-15T09:00:00.000Z", outcome: "skipped" },
        standingCondition: {
          since: "2026-07-13T09:00:00.000Z",
          kind: "auth",
          response: { kind: "compromise", at: "2026-07-13T10:00:00.000Z" },
        },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "skipped",
      now: NOW,
    });

    expect(first?.tag).toBe(second?.tag);
  });
});

describe("betweenVisitNotice: the failures that need the operator", () => {
  const cases: Array<{
    tier: ManagedFailureTier;
    lastRun: ManagedExchangeLastRun;
    local?: ManagedLocalState;
  }> = [
    { tier: "input", lastRun: failed("input") },
    { tier: "terms-shortfall", lastRun: failed("terms-shortfall") },
    { tier: "too-large", lastRun: failed("too-large") },
    { tier: "unexplained", lastRun: failed("auth") },
    {
      tier: "partner-channel-not-reliable",
      lastRun: failed("partner-channel-not-reliable"),
    },
  ];

  for (const { tier, lastRun } of cases)
    test(`the ${tier} tier reports in the next visit's own words`, () => {
      const notice = betweenVisitNotice({
        record: record({ lastRun }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });

      expect(notice?.kind).toBe(tier);
      expect(notice?.title).toBe(alertTitle(tier));
      expect(notice?.tag).toContain(tier);
    });

  test("a scheduled run that refused its partner's data channel says so, that every later window stops the same way, and the remedy", () => {
    const notice = betweenVisitNotice({
      record: record({ lastRun: failed("partner-channel-not-reliable") }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });

    expect(notice).toEqual({
      kind: "partner-channel-not-reliable",
      title: "Your partner's data channel was refused",
      body:
        "Riverbend quarterly stopped because your partner opened a data " +
        "channel that can lose or reorder messages, so this run refused it, " +
        "and every later window stops the same way. Ask your partner to " +
        "connect with the Alcove web app or command-line application, then " +
        "run the exchange again.",
      tag: "riverbend|partner-channel-not-reliable",
    });
  });

  test("a scheduled run of an exchange that signs names each signing stop and its remedy", () => {
    const signingRecord = (lastRun: ManagedExchangeLastRun) =>
      record({
        lastRun,
        exchangeFile: {
          ...record().exchangeFile,
          signing: { mode: "certificate", partnerFingerprint: "P".repeat(43) },
        },
        signingIdentity: { kind: "browser", fingerprint: "S".repeat(43) },
      });
    const noticeFor = (failureKind: ManagedExchangeLastRun["failureKind"]) =>
      betweenVisitNotice({
        record: signingRecord(failed(failureKind)),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });

    const missing = noticeFor("signing-identity-missing");
    expect(missing?.kind).toBe("signing-identity-missing");
    expect(missing?.title).toBe(
      "This browser did not hold the signing identity",
    );
    expect(missing?.body).toContain("stopped before connecting");
    expect(missing?.body).toContain("under 'Signing identities'");

    const stopped = noticeFor("partner-stopped-signing");
    expect(stopped?.kind).toBe("partner-stopped-signing");
    expect(stopped?.title).toBe("Your partner did not sign");
    expect(stopped?.body).toContain("turn off 'Sign a receipt'");

    const refused = noticeFor("refused-partner-certificate");
    expect(refused?.kind).toBe("refused-partner-certificate");
    expect(refused?.title).toBe(
      "Your partner's signing certificate was refused",
    );

    const pinnedOther = noticeFor("partner-refused-certificate");
    expect(pinnedOther?.title).toBe(
      "Your partner has a different fingerprint for you",
    );
  });

  test("a refused partner certificate sends neither side to a new invitation", () => {
    for (const side of ["inviter", "acceptor"] as const) {
      const notice = betweenVisitNotice({
        record: record({
          side,
          lastRun: failed("refused-partner-certificate"),
        }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });
      expect(notice?.body).toBe(
        "Riverbend quarterly stopped because the signing certificate your " +
          "partner presented is damaged, for another name, or not the one " +
          "this exchange holds for them, and every later window stops the " +
          "same way. Ask your partner to check how they sign. If they now " +
          "sign with another identity, the next run that meets it shows both " +
          "fingerprints and offers to trust theirs.",
      );
      expect(notice?.body).not.toMatch(/invit/);
    }
  });

  test("a scheduled run's refusal of a changed certificate sends the operator to the page to trust it, and never trusts it itself", () => {
    const pinned = `${"P".repeat(42)}A`;
    const presented = `${"Q".repeat(42)}A`;
    const stored = record({
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
        signing: { mode: "certificate", partnerFingerprint: pinned },
      }),
      signingIdentity: { kind: "browser", fingerprint: `${"S".repeat(42)}A` },
      lastRun: {
        ...failed("refused-partner-certificate"),
        partnerCertificate: { pinned, presented },
      },
    });
    const notice = betweenVisitNotice({
      record: stored,
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });
    expect(notice?.title).toBe(
      "Your partner presented a different signing certificate",
    );
    expect(notice?.body).toBe(
      "Riverbend quarterly stopped because your partner presented a signing " +
        "certificate other than the one this exchange holds for them, and " +
        "every later window stops the same way. Open this exchange's page " +
        "and check the presented fingerprint with your partner: choose " +
        "'Trust the presented fingerprint' there if they changed signing " +
        "identity, or ask them to sign with the identity on file.",
    );
    expect(stored.exchangeFile.signing?.partnerFingerprint).toBe(pinned);
  });

  test.each(["inviter", "acceptor"] as const)(
    "the %s's scheduled run that met the certificate its partner replaced asks for the current one",
    (side) => {
      const pinned = `${"P".repeat(42)}A`;
      const presented = `${"Q".repeat(42)}A`;
      const notice = betweenVisitNotice({
        record: record({
          side,
          exchangeFile: composeManagedExchangeFile({
            connection: { channel: "webrtc", host: "signaling.example.org" },
            linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
            signing: {
              mode: "certificate",
              partnerFingerprint: pinned,
              partnerPredecessor: {
                fingerprint: presented,
                replacedOn: "2026-06-30",
              },
            },
          }),
          signingIdentity: {
            kind: "browser",
            fingerprint: `${"S".repeat(42)}A`,
          },
          lastRun: {
            ...failed("refused-partner-certificate"),
            partnerCertificate: { pinned, presented },
          },
        }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });
      expect(notice?.title).toBe(
        "Your partner presented a different signing certificate",
      );
      expect(notice?.body).toBe(
        "Riverbend quarterly stopped because your partner presented a " +
          "signing certificate other than the one this exchange holds for " +
          "them, and every later window stops the same way. Your partner " +
          "presented the signing certificate they replaced, which this " +
          "exchange records as replaced on 2026-06-30. Ask them to sign " +
          "with their current one.",
      );
    },
  );

  test("once the operator trusts the presented fingerprint, the notice says it is trusted and to run again", () => {
    const pinned = `${"P".repeat(42)}A`;
    const presented = `${"Q".repeat(42)}A`;
    const noticeAtPin = (pin: string) =>
      betweenVisitNotice({
        record: record({
          exchangeFile: composeManagedExchangeFile({
            connection: { channel: "webrtc", host: "signaling.example.org" },
            linkageTerms: managedRecordFixture().exchangeFile.linkageTerms,
            signing: { mode: "certificate", partnerFingerprint: pin },
          }),
          signingIdentity: {
            kind: "browser",
            fingerprint: `${"S".repeat(42)}A`,
          },
          lastRun: {
            ...failed("refused-partner-certificate"),
            partnerCertificate: { pinned, presented },
          },
        }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });
    const trusted = noticeAtPin(presented);
    expect(trusted?.title).toBe(
      "Your partner presented a different signing certificate",
    );
    expect(trusted?.body).toBe(
      "Riverbend quarterly stopped because your partner presented a signing " +
        "certificate other than the one this exchange holds for them. You " +
        "trusted the presented fingerprint, and this exchange now holds it " +
        "for your partner. Run this exchange again.",
    );
    const neither = noticeAtPin(`${"R".repeat(42)}A`);
    expect(neither?.title).toBe(
      "Your partner's signing certificate was refused",
    );
    expect(neither?.body).toContain("Ask your partner to check how they sign");
  });

  test("a scheduled run that could not mint from its Cloudflare TURN key names the token and the setting, under the alert's title", () => {
    const notice = betweenVisitNotice({
      record: record({
        lastRun: failed("turn-provider-credential"),
        ownRelay: {
          turn: [],
          stun: [],
          provider: {
            provider: "cloudflare",
            keyId: "0123456789abcdef0123456789abcdef",
          },
        },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });

    expect(notice).toEqual({
      kind: "turn-provider-credential",
      title: alertTitle("turn-provider-credential"),
      body:
        "Riverbend quarterly stopped before connecting: it could not get a " +
        "TURN credential from Cloudflare, because this browser has no API " +
        "token saved for the exchange's TURN key or Cloudflare refused the " +
        "token or key id. Later windows stop the same way. Open this app and " +
        "set or check the key id and API token under Connection settings on " +
        "the exchange's page.",
      tag: "riverbend|turn-provider-credential",
    });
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

  test("a stamped one-column shortfall states the delimiter remedy", () => {
    // The generic shortfall copy sends the operator to renegotiate terms with
    // their partner, which is the wrong move for a file separated by something
    // other than the delimiter this record reads it by.
    const notice = betweenVisitNotice({
      record: record({
        lastRun: { ...failed("terms-shortfall"), singleColumnInput: true },
      }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });

    expect(notice?.kind).toBe("terms-shortfall");
    expect(notice?.title).toBe(alertTitle("terms-shortfall"));
    expect(notice?.body).toContain("was read as a single column");
    expect(notice?.body).toContain(SINGLE_COLUMN_DELIMITER_REMEDY);
    expect(notice?.body).not.toContain("use a file that can");
  });

  test("a shortfall with no stamped reading keeps the agreed-keys copy", () => {
    const notice = betweenVisitNotice({
      record: record({ lastRun: failed("terms-shortfall") }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });

    expect(notice?.body).toContain("use a file that can");
    expect(notice?.body).not.toContain(SINGLE_COLUMN_DELIMITER_REMEDY);
  });

  test("the one-column reading fires its own notice over a plain shortfall", () => {
    // The two readings are different standing states with different remedies, so
    // the tag tells them apart: a shortfall that becomes a one-column reading
    // says so rather than being held to the notice already sent.
    const tagFor = (lastRun: ManagedExchangeLastRun) =>
      betweenVisitNotice({
        record: record({ lastRun }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      })?.tag;

    expect(
      tagFor({ ...failed("terms-shortfall"), singleColumnInput: true }),
    ).not.toBe(tagFor(failed("terms-shortfall")));
  });

  test("a too-large refusal names splitting your input", () => {
    const lastRun: ManagedExchangeLastRun = failed("too-large");
    const notice = betweenVisitNotice({
      record: record({ lastRun }),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });
    const alert = managedRunTierFailure(
      "too-large",
      record({ lastRun }),
      undefined,
    );
    if (!("title" in alert)) throw new Error("expected the too-large alert");

    expect(notice?.kind).toBe("too-large");
    expect(notice?.title).toBe(alert.title);
    expect(notice?.body).toContain("built from your input file");
    expect(notice?.body).toContain(
      "Split your input into smaller files and set up one exchange for each.",
    );
    expect(notice?.body).not.toMatch(/partner/i);
  });

  describe("a too-large notice names the bound the refusal recorded", () => {
    const bodyFor = (lastRun: ManagedExchangeLastRun) =>
      betweenVisitNotice({
        record: record({ lastRun }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      })?.body;

    test("the title names a browser limit only for the WebRTC message bound", () => {
      const titleFor = (lastRun: ManagedExchangeLastRun) =>
        betweenVisitNotice({
          record: record({ lastRun }),
          local: undefined,
          caughtUpMisses: 0,
          disposition: "failed",
          now: NOW,
        })?.title;
      expect(
        titleFor({ ...failed("too-large"), tooLargeBound: "webrtc-message" }),
      ).toBe("Your file is too large for a browser exchange");
      expect(titleFor(failed("too-large"))).toBe(
        "Your file is too large to send",
      );
    });

    test("the WebRTC message bound, with its size", () => {
      expect(
        bodyFor({ ...failed("too-large"), tooLargeBound: "webrtc-message" }),
      ).toBe(
        "Riverbend quarterly stopped because the set of values built from your " +
          "input file was over the 256 MiB one WebRTC message can hold, and " +
          "every later window stops the same way. Split your input into " +
          "smaller files and set up one exchange for each.",
      );
    });

    test("no bound, for a record that does not say which", () => {
      const body = bodyFor(failed("too-large"));
      expect(body).toBe(
        "Riverbend quarterly stopped because the set of values built from your " +
          "input file was too large, and every later window stops the same " +
          "way. Split your input into smaller files and set up one exchange " +
          "for each.",
      );
      expect(body).not.toMatch(/WebRTC|distinct/);
    });

    test("no bound, and the failed count, for a set that could not be counted", () => {
      const lastRun: ManagedExchangeLastRun = {
        ...failed("too-large"),
        setUncounted: true,
      };
      const notice = betweenVisitNotice({
        record: record({ lastRun }),
        local: undefined,
        caughtUpMisses: 0,
        disposition: "failed",
        now: NOW,
      });
      const alert = managedRunTierFailure(
        "too-large",
        record({ lastRun }),
        undefined,
      );
      if (!("title" in alert)) throw new Error("expected the too-large alert");
      expect(notice?.title).toBe(
        "The values built from your file could not be counted",
      );
      expect(notice?.title).toBe(alert.title);
      expect(notice?.body).toBe(
        "Riverbend quarterly stopped because the set of values built from your " +
          "input file could not be counted, and every later window stops the " +
          "same way. Split your input into smaller files and set up one " +
          "exchange for each.",
      );
    });

    test("a set that could not be counted fires its own notice over a too-large one", () => {
      const tagFor = (lastRun: ManagedExchangeLastRun) =>
        betweenVisitNotice({
          record: record({ lastRun }),
          local: undefined,
          caughtUpMisses: 0,
          disposition: "failed",
          now: NOW,
        })?.tag;
      expect(tagFor({ ...failed("too-large"), setUncounted: true })).not.toBe(
        tagFor({ ...failed("too-large"), tooLargeBound: "webrtc-message" }),
      );
    });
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

  test("names the probable partial rotation and the re-invite, under the alert's title", () => {
    const notice = betweenVisitNotice({
      record: missedAfterMarker(1),
      local: undefined,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });

    expect(notice?.kind).toBe("partial-rotation");
    expect(notice?.title).toBe(alertTitle("partial-rotation"));
    expect(notice?.body).toContain("Riverbend quarterly");
    expect(notice?.body).toContain("re-invite your partner");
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

  test("names the possibly stale copy, the newest copy and the re-invite, under the alert's title", () => {
    const notice = betweenVisitNotice({
      record: missedAfterImport(1),
      local: restored,
      caughtUpMisses: 0,
      disposition: "missed",
      now: NOW,
    });

    expect(notice?.kind).toBe("imported");
    expect(notice?.title).toBe(alertTitle("imported"));
    expect(notice?.body).toContain("Riverbend quarterly");
    expect(notice?.body).toContain("restored from a backup or key file");
    expect(notice?.body).toContain("import it");
    expect(notice?.body).toContain("re-invite your partner");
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
      "Riverbend quarterly missed a scheduled run window. The next window " +
        `opens ${dateTimeLabel(new Date(NEXT_WINDOW))}. No action is needed; ` +
        "the next window runs as scheduled.",
    );
  });

  test("repeated misses name the schedule and the clock and no import", () => {
    const notice = missedOverSftp(2);
    expect(notice?.kind).toBe("repeated-misses");
    expect(notice?.body).toBe(
      "Riverbend quarterly: 2 scheduled runs in a row have not happened, " +
        "most likely because your schedule and your partner's open " +
        "different windows. Compare the next window in UTC, the repeat, and " +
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
    expect(notice(stored)?.body).toContain("apply or decline the change");
  });

  test("with none stored, says the change was declined and names no apply", () => {
    expect(notice(undefined)?.kind).toBe("terms-change");
    expect(notice(undefined)?.body).toContain("the change was declined");
    expect(notice(undefined)?.body).not.toMatch(/apply/i);
  });
});
