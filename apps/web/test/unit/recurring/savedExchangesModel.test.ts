import { describe, expect, test } from "vitest";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  relayRegistrationPendingLine,
  removedBackupNote,
  savedExchangeRow,
  savedExchangeRows,
} from "@recurring/savedExchangesModel";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { NO_STANDING_CONDITION } from "@psi/managed/managedExchangeRecord";
import { applyManagedExchangeLastRun } from "@psi/managed/managedRecordLastRun";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { dateTimeLabel } from "@psi/formatting";

import {
  SFTP_RECORD_FIELDS,
  SFTP_RECORD_FINGERPRINT,
} from "../../utils/sftpNoShow";
import { PRESENTED_FINGERPRINT } from "../../utils/managedFailureTierEvidence";
import { managedRecordFixture as record } from "../../utils/managedRecordFixture";
import { repeatedMisses } from "../../utils/repeatedMisses";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";

// The saved-exchanges run list's display derivation, tested in Node: the side
// label, the one-line status from `lastRun` and `expires`, the derived backup
// state. The status is a plain last-run summary --
// the tiered desync/attack copy is a later item, so a failed run displays
// neutrally here.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");

describe("savedExchangeRow", () => {
  test("names the side and a status with no finished run", () => {
    const row = savedExchangeRow(record({ side: "inviter" }), undefined, NOW);
    expect(row.sideLabel).toBe("You sent the invitation");
    expect(row.status).toBe("No run since you saved it");
    expect(row.expired).toBe(false);
  });

  test("an exchange that ran before its last run was dropped is not called never run", () => {
    const statusAfter = (entry: ManagedExchangeLastRun) =>
      savedExchangeRow(record({ recentRuns: [entry] }), undefined, NOW).status;
    const at = "2026-07-10T09:00:00.000Z";
    expect(statusAfter({ at, outcome: "succeeded" })).toBe(
      "No run since the new invitation",
    );
    expect(
      statusAfter({ at, outcome: "failed", failureKind: "terms-change" }),
    ).toBe("No run since this exchange was last changed");
  });

  test("the acceptor side is named for the operator", () => {
    expect(
      savedExchangeRow(record({ side: "acceptor" }), undefined, NOW).sideLabel,
    ).toBe("You accepted");
  });

  test("a succeeded run names its date", () => {
    const row = savedExchangeRow(
      record({
        lastRun: { at: "2026-07-10T09:00:00.000Z", outcome: "succeeded" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/^Last run succeeded /);
  });

  test("a skipped window whose answer has been settled names the skip, not a run", () => {
    const row = savedExchangeRow(
      record({
        lastRun: { at: "2026-07-10T09:00:00.000Z", outcome: "skipped" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/^A scheduled run was skipped /);
  });

  test("an unexplained auth failure displays as a check-with-partner line, never attack framing", () => {
    const row = savedExchangeRow(
      record({
        lastRun: {
          at: "2026-07-10T09:00:00.000Z",
          outcome: "failed",
          failureKind: "auth",
        },
      }),
      undefined,
      NOW,
    );
    // The list's quiet form of the unexplained tier: the accurate lead, not
    // the attack checklist (that lives on the exchange's own surface).
    expect(row.status).toMatch(/check with your partner/i);
    expect(row.status).not.toMatch(/attack|tamper|desync|impersonat/i);
  });

  test("a recorded storage failure displays as its specific benign line", () => {
    const row = savedExchangeRow(
      record({
        lastRun: {
          at: "2026-07-10T09:00:00.000Z",
          outcome: "failed",
          failureKind: "storage",
        },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(
      /^Last run could not be saved .*; the next run may still reach your partner$/,
    );
  });

  test("a set too large to send displays as its own line, with no retry", () => {
    const row = savedExchangeRow(
      record({
        lastRun: {
          at: "2026-07-10T09:00:00.000Z",
          outcome: "failed",
          failureKind: "too-large",
        },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/your file is too large to send/i);
    expect(row.status).not.toMatch(/browser/i);
    expect(row.status).toMatch(/; split your input$/);
    expect(row.status).not.toMatch(/did not complete|attack|tamper|desync/i);
  });

  test("a too-large run over the WebRTC message bound names the bound", () => {
    const row = savedExchangeRow(
      record({
        lastRun: {
          at: "2026-07-10T09:00:00.000Z",
          outcome: "failed",
          failureKind: "too-large",
          tooLargeBound: "webrtc-message",
        },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(
      /your file is too large for a browser exchange/i,
    );
    expect(row.status).toMatch(/; split your input$/);
    expect(row.status).not.toMatch(/partner/i);
  });

  test("a run whose set could not be counted says so and names no bound", () => {
    const row = savedExchangeRow(
      record({
        lastRun: {
          at: "2026-07-10T09:00:00.000Z",
          outcome: "failed",
          failureKind: "too-large",
          setUncounted: true,
        },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(
      /^Last run stopped: the values built from your file could not be counted \(/,
    );
    expect(row.status).toMatch(/; split your input$/);
    expect(row.status).not.toMatch(/too large|browser/i);
  });

  test.each([
    {
      name: "over the size limit",
      marker: { oversizedInput: true as const },
      lead: "Last run stopped: your input file is larger than the 200 MB maximum",
      step: "; put a smaller file in place or use the command-line tool",
    },
    {
      name: "with no file in the folder",
      marker: { missingInput: true as const },
      lead: "Last run stopped: there was no input.csv in this exchange's folder",
      step: "; put the file there",
    },
    {
      name: "with neither marker",
      marker: {},
      lead: "Last run could not use your input file",
      step: "; check that it is a CSV file and, if this exchange has a folder, that this app can open it",
    },
  ])("an input failure $name", ({ marker, lead, step }) => {
    const at = "2026-07-10T09:00:00.000Z";
    const row = savedExchangeRow(
      record({
        lastRun: { at, outcome: "failed", failureKind: "input", ...marker },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toBe(`${lead} (${dateTimeLabel(new Date(at))})${step}`);
  });

  test("a window that passed while the app was closed is told apart from a partner who did not arrive", () => {
    const at = "2026-07-10T09:00:00.000Z";
    const statusOf = (marker: { appNotRunning?: true }) =>
      savedExchangeRow(
        record({ lastRun: { at, outcome: "missed", ...marker } }),
        undefined,
        NOW,
      ).status;
    const when = dateTimeLabel(new Date(at));
    expect(statusOf({ appNotRunning: true })).toBe(
      `This app was not running during the window that closed ${when}`,
    );
    expect(statusOf({})).toBe(`Your partner did not arrive (${when})`);
  });

  test.each([
    [
      "sftp-sign-in",
      "the sign-in to the SFTP server did not succeed",
      "check the key or password, and if it is wrong or this keeps happening, replace it on the exchange's page or ask the server's administrator",
    ],
    [
      "sftp-sign-in-key-unusable",
      "this browser could not sign with the exchange's SFTP sign-in key",
      "replace it on its page",
    ],
    [
      "sftp-sign-in-missing",
      "it had no key or password it could use for the SFTP server",
      "give one on its page",
    ],
  ] as const)(
    "a run that ended %s names it and the step",
    (failureKind, what, step) => {
      const at = "2026-07-10T09:00:00.000Z";
      const row = savedExchangeRow(
        record({ lastRun: { at, outcome: "failed", failureKind } }),
        undefined,
        NOW,
      );
      expect(row.status).toBe(
        `Last run stopped: ${what} (${dateTimeLabel(new Date(at))}); ${step}`,
      );
    },
  );

  test.each([
    [
      "names the page to check it on",
      SFTP_RECORD_FINGERPRINT,
      "check it on the exchange's page",
    ],
    [
      "says to run again once the saved one is another",
      `SHA256:${"C".repeat(43)}`,
      "you have since changed the saved server or fingerprint, so run this exchange again",
    ],
  ])("a changed SFTP server key %s", (_name, refusedOver, step) => {
    const at = "2026-07-10T09:00:00.000Z";
    const stored = record({
      ...SFTP_RECORD_FIELDS,
      lastRun: {
        at,
        outcome: "failed",
        failureKind: "sftp-server-key-changed",
        changedServerKey: {
          saved: [refusedOver],
          presented: PRESENTED_FINGERPRINT,
        },
      },
    });
    expect(savedExchangeRow(stored, undefined, NOW).status).toBe(
      `Last run stopped: the SFTP server's fingerprint has changed (${dateTimeLabel(new Date(at))}); ${step}`,
    );
  });

  test("an SFTP server that kept ending the connection names it and whom to ask", () => {
    const at = "2026-07-10T09:00:00.000Z";
    const stored = record({
      ...SFTP_RECORD_FIELDS,
      lastRun: { at, outcome: "failed", failureKind: "sftp-sessions-cut-off" },
    });
    expect(savedExchangeRow(stored, undefined, NOW).status).toBe(
      `Last run stopped: the SFTP server kept ending the connection (${dateTimeLabel(new Date(at))}); ` +
        "ask whoever runs it about its limit on how long a connection may last",
    );
  });

  test("an SFTP server that sent too much names it and the step", () => {
    const at = "2026-07-10T09:00:00.000Z";
    const stored = record({
      ...SFTP_RECORD_FIELDS,
      lastRun: {
        at,
        outcome: "failed",
        failureKind: "sftp-server-sent-too-much",
      },
    });
    expect(savedExchangeRow(stored, undefined, NOW).status).toBe(
      `Last run stopped: the SFTP server made this browser hold more data at once than the browser allows (${dateTimeLabel(new Date(at))}); ` +
        "run it again, and if this keeps happening, tell the server's administrator",
    );
  });

  test("an SFTP server refusing connections names it and the step", () => {
    const at = "2026-07-10T09:00:00.000Z";
    const row = savedExchangeRow(
      record({
        lastRun: {
          at,
          outcome: "failed",
          failureKind: "sftp-connections-refused",
        },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toBe(
      "Last run stopped: the SFTP server was refusing connections " +
        `(${dateTimeLabel(new Date(at))}); wait a few minutes, then try again`,
    );
  });

  test.each([
    [
      "partner-data-unusable",
      "Last run sent your records, but your partner's data could not be used",
      "contact your partner, since the next run sends your records again",
    ],
    [
      "other-run-files",
      "Last run stopped: files from another run were in the exchange folder",
      "run it from its page to see which",
    ],
  ] as const)(
    "a %s run states what happened and the step",
    (failureKind, happened, step) => {
      const at = "2026-07-14T09:00:00.000Z";
      const row = savedExchangeRow(
        record({ lastRun: { at, outcome: "failed", failureKind } }),
        undefined,
        NOW,
      );
      expect(row.status).toBe(
        `${happened} (${dateTimeLabel(new Date(at))}); ${step}`,
      );
    },
  );

  test.each([
    [
      { failureKind: "no-direct-connection", noDirectConnectionRelay: "none" },
      "Last run stopped: your networks did not allow a direct connection",
      '; on its page, choose "Set a relay" under Connection settings',
    ],
    [
      { failureKind: "transport", defaultRelayOff: true },
      "Last run did not complete",
      `; on its page, turn on "${DEFAULT_RELAY_SWITCH_LABEL}" under Connection settings`,
    ],
    [{ failureKind: "transport" }, "Last run did not complete", ""],
  ] as const)("a run that did not connect, %o", (reading, happened, step) => {
    const at = "2026-07-14T09:00:00.000Z";
    const row = savedExchangeRow(
      record({ lastRun: { at, outcome: "failed", ...reading } }),
      undefined,
      NOW,
    );
    expect(row.status).toBe(
      `${happened} (${dateTimeLabel(new Date(at))})${step}`,
    );
  });

  test("a linkage shortfall displays as its own quiet line, not the input file's", () => {
    const row = savedExchangeRow(
      record({
        lastRun: {
          at: "2026-07-10T09:00:00.000Z",
          outcome: "failed",
          failureKind: "terms-shortfall",
        },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/settle the terms/i);
    // Not the input tier's line: putting the file back is not this state's remedy.
    expect(row.status).not.toMatch(/could not use your input file/i);
    expect(row.status).not.toMatch(/attack|tamper|desync/i);
  });

  test("an input file read as one column names the separator and the setting that changes it", () => {
    const at = "2026-07-10T09:00:00.000Z";
    const stored = record({
      lastRun: {
        at,
        outcome: "failed",
        failureKind: "terms-shortfall",
        singleColumnInput: true,
      },
    });
    expect(savedExchangeRow(stored, undefined, NOW).status).toBe(
      "Last run stopped before connecting: your input file was read as a " +
        `single column (${dateTimeLabel(new Date(at))}); the file may use ` +
        "another separator, which you can choose under the exchange's Local " +
        "settings",
    );
  });

  test.each([
    [
      "one folder against two",
      { setting: "retain-files" as const, thisSideOn: false },
      "you may use one folder while your partner uses two, or the reverse; " +
        "see the exchange's page",
    ],
    [
      "folders changed since",
      { setting: "retain-files" as const, thisSideOn: true },
      "you have since changed this exchange's folders, so run it again",
    ],
    [
      "another setting",
      { setting: "lockless-rendezvous" as const, thisSideOn: false },
      "see the exchange's page",
    ],
    ["no setting stored", undefined, "see the exchange's page"],
  ])(
    "a partner that handles the files differently displays as that, not as a connection problem: %s",
    (_name, fileHandling, step) => {
      const at = "2026-07-10T09:00:00.000Z";
      const stored = record({
        ...SFTP_RECORD_FIELDS,
        lastRun: {
          at,
          outcome: "failed",
          failureKind: "file-handling-mismatch",
          fileHandling,
        },
      });
      expect(savedExchangeRow(stored, undefined, NOW).status).toBe(
        "Last run stopped: your partner handles the exchange files " +
          `differently (${dateTimeLabel(new Date(at))}); ${step}`,
      );
    },
  );

  test("a partner no-show displays as the arrival line, never a window or a connection problem", () => {
    const row = savedExchangeRow(
      record({
        lastRun: { at: "2026-07-10T09:00:00.000Z", outcome: "missed" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/partner did not arrive/i);
    // The same line stands for an attended run whose wait expired, so it names no
    // window and no connection fault on this device.
    expect(row.status).not.toMatch(/window|connection/i);
    expect(row.status).not.toMatch(/attack|tamper|desync/i);
  });

  test("an auth failure on a restored record displays as the benign restore line", () => {
    const local: ManagedLocalState = {
      imported: { importedAt: "2026-07-09T00:00:00.000Z" },
    };
    const row = savedExchangeRow(
      record({
        lastRun: {
          at: "2026-07-10T09:00:00.000Z",
          outcome: "failed",
          failureKind: "auth",
        },
      }),
      local,
      NOW,
    );
    expect(row.status).toMatch(/restored from a backup or key file/i);
    expect(row.status).not.toMatch(/attack|tamper|desync/i);
  });

  test("a lapsed secret is flagged and named in the status", () => {
    const row = savedExchangeRow(
      record({ expires: "2026-07-01T00:00:00.000Z" }),
      undefined,
      NOW,
    );
    expect(row.expired).toBe(true);
    expect(row.status).toMatch(/expired/);
    expect(row.status).toMatch(/re-invite/);
  });
});

describe("savedExchangeRow backup state", () => {
  // Currency is structural: a rotation clears the marker atomically and an export
  // binds its bytes to the marker, so the row derives state from marker presence
  // alone, independent of the record's lastRun.
  test("no marker at all is backup-needed", () => {
    expect(savedExchangeRow(record(), undefined, NOW).backup).toEqual({
      kind: "backup-needed",
    });
  });

  test("a present marker displays as backed-up, including its date", () => {
    const local: ManagedLocalState = {
      backup: { backedUpAt: "2026-07-10T09:00:00.000Z" },
    };
    const row = savedExchangeRow(record(), local, NOW);
    expect(row.backup.kind).toBe("backed-up");
  });

  test("a present marker displays as backed-up regardless of the last run's instant", () => {
    // A marker chronologically before the last successful run still displays
    // as backed-up: the rotation would have cleared a stale marker, so a
    // marker present at all is by construction current.
    const local: ManagedLocalState = {
      backup: { backedUpAt: "2026-07-09T09:00:00.000Z" },
    };
    const row = savedExchangeRow(
      record({
        lastRun: { at: "2026-07-10T09:00:00.000Z", outcome: "succeeded" },
      }),
      local,
      NOW,
    );
    expect(row.backup.kind).toBe("backed-up");
  });

  test("a folder marker holds the folder and file a scheduled run wrote; a download's holds neither", () => {
    const folder = savedExchangeRow(
      record(),
      {
        backup: {
          backedUpAt: "2026-07-10T09:00:00.000Z",
          savedAs: {
            kind: "folder",
            folderName: "Riverbend exchange",
            fileName: "riverbend-backup.alcove.json",
          },
        },
      },
      NOW,
    );
    expect(folder.backup).toMatchObject({
      kind: "backed-up",
      folderBackup: {
        kind: "folder",
        folderName: "Riverbend exchange",
        fileName: "riverbend-backup.alcove.json",
      },
    });
    const downloaded = savedExchangeRow(
      record(),
      {
        backup: {
          backedUpAt: "2026-07-10T09:00:00.000Z",
          savedAs: { kind: "downloaded", fileName: "riverbend.alcove.json" },
        },
      },
      NOW,
    );
    expect(downloaded.backup).not.toHaveProperty("folderBackup");
  });
});

describe("removedBackupNote", () => {
  const UNTIL_PARTNER_REPLACES_COPY =
    "Until your partner removes their copy or replaces it with a new " +
    "invitation, anyone who can read";

  test("names the folder and file a scheduled run wrote, and that removing leaves it", () => {
    expect(
      removedBackupNote(true, {
        kind: "folder",
        folderName: "Riverbend exchange",
        fileName: "riverbend-backup.alcove.json",
      }),
    ).toBe(
      'Removing leaves the backup "riverbend-backup.alcove.json" in the ' +
        `folder "Riverbend exchange". ${UNTIL_PARTNER_REPLACES_COPY} it can ` +
        "run this exchange as you, so delete it if you no longer need it.",
    );
  });

  test("names the working folder where the marker kept no folder name", () => {
    expect(
      removedBackupNote(true, {
        kind: "folder",
        fileName: "riverbend-backup.alcove.json",
      }),
    ).toContain(
      'Removing leaves the backup "riverbend-backup.alcove.json" in your ' +
        "working folder.",
    );
  });

  test("keeps the held-file wording for any other backup, and says nothing without one", () => {
    expect(removedBackupNote(true, undefined)).toBe(
      `${UNTIL_PARTNER_REPLACES_COPY} a backup file of this exchange can run ` +
        "it as you. Delete any you no longer need.",
    );
    expect(removedBackupNote(false, undefined)).toBeUndefined();
  });
});

describe("savedExchangeRow schedule lines", () => {
  // NOW is 2026-07-14T12:00Z: window 0 of this daily cadence opened an hour before
  // it and closes two hours after, so NOW sits inside a window.
  const daily: ManagedExchangeSchedule = {
    anchor: "2026-07-14T11:00:00.000Z",
    intervalDays: 1,
    windowSeconds: 10_800,
    nextWindow: "2026-07-14T11:00:00.000Z",
    consecutiveMisses: 0,
  };

  test("a record with no schedule has no schedule lines at all", () => {
    // Nothing about scheduling exists for an exchange nobody scheduled, so the row
    // is exactly what it was before schedules were shown.
    expect(savedExchangeRow(record(), undefined, NOW).schedule).toBeUndefined();
  });

  test("an open window is named as open, with when it closes", () => {
    const row = savedExchangeRow(record({ schedule: daily }), undefined, NOW);
    expect(row.schedule?.dueLine).toMatch(/^Run window open now, until /);
    expect(row.schedule?.miss).toBeUndefined();
  });

  test("between windows the next one is named, not the one that passed", () => {
    // This cadence's window opened at 06:00 and closed at 09:00, three hours
    // before NOW: the row names tomorrow's window rather than today's.
    const row = savedExchangeRow(
      record({
        schedule: {
          ...daily,
          anchor: "2026-07-13T06:00:00.000Z",
          nextWindow: "2026-07-13T06:00:00.000Z",
        },
      }),
      undefined,
      NOW,
    );
    expect(row.schedule?.dueLine).toMatch(/^Next run window: /);
  });

  test("one miss stays quiet; the second puts the coordination line on the row", () => {
    const once = savedExchangeRow(
      record({ schedule: { ...daily, consecutiveMisses: 1 } }),
      undefined,
      NOW,
    );
    expect(once.schedule?.miss).toBeUndefined();

    const twice = savedExchangeRow(
      record(repeatedMisses(daily, ["no-partner", "no-partner"])),
      undefined,
      NOW,
    );
    // The list's short form of the coordination state: the count and the likely
    // cause, the steps left to the exchange's own surface.
    expect(twice.schedule?.miss).toEqual({
      lead: "2 scheduled runs were missed.",
      detail: "Your schedule may not line up with your partner's.",
      link: "Compare schedules",
    });

    const asleep = savedExchangeRow(
      record(repeatedMisses(daily, ["not-running", "not-running"])),
      undefined,
      NOW,
    );
    expect(asleep.schedule?.miss).toEqual({
      lead: "2 scheduled runs were missed.",
      detail: "This app was not running for any of them.",
      link: "See the steps",
    });
  });

  test("a lapsed secret keeps its window line beside the lapse", () => {
    // The two states compose rather than one suppressing the other: a lapse is
    // recovered by a re-invite, which keeps the cadence the partnership agreed on, so
    // the row names the lapse AND where the recurrence stands.
    const row = savedExchangeRow(
      record({ expires: "2026-07-01T00:00:00.000Z", schedule: daily }),
      undefined,
      NOW,
    );
    expect(row.expired).toBe(true);
    expect(row.status).toMatch(/expired/);
    expect(row.schedule?.dueLine).toMatch(/^Run window open now, until /);
  });
});

describe("savedExchangeRows", () => {
  test("derives a row per record in store order, joined to local state", () => {
    const local = new Map<string, ManagedLocalState>([
      ["two", { backup: { backedUpAt: "2026-07-12T09:00:00.000Z" } }],
    ]);
    const rows = savedExchangeRows(
      [record({ id: "one" }), record({ id: "two" })],
      local,
      NOW,
    );
    expect(rows.map((row) => row.id)).toEqual(["one", "two"]);
    expect(rows[0].backup.kind).not.toBe("backed-up");
    expect(rows[1].backup.kind).toBe("backed-up");
  });
});

// A standing condition takes the row's line wherever the record's own bookkeeping
// has no failure to show, so the state keeps its place in the list across every
// later no-show and success rather than being consumed by the first one.

describe("savedExchangeRow: a standing condition", () => {
  const standingAt = "2026-07-10T09:00:00.000Z";
  const missedAt = "2026-07-12T09:00:00.000Z";

  test("an unexplained handshake failure still names the state after a no-show", () => {
    const row = savedExchangeRow(
      record({
        lastRun: { at: missedAt, outcome: "missed" },
        standingCondition: { since: standingAt, kind: "auth" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/^A run failed and is unexplained /);
    expect(row.status).toMatch(/check with your partner$/);
  });

  test("it names the condition's own instant, not the no-show's", () => {
    const row = savedExchangeRow(
      record({
        lastRun: { at: missedAt, outcome: "missed" },
        standingCondition: { since: standingAt, kind: "auth" },
      }),
      undefined,
      NOW,
    );
    const runRow = savedExchangeRow(
      record({ lastRun: { at: standingAt, outcome: "succeeded" } }),
      undefined,
      NOW,
    );
    // The succeeded row phrases the same instant, so the two agree on the date
    // wording without this test pinning a locale format.
    const [phrased] = /\d.*$/.exec(runRow.status) ?? [];
    expect(phrased).toBeDefined();
    expect(row.status).toContain(phrased as string);
  });

  test("a persist failure names the re-invite recovery after a no-show", () => {
    const row = savedExchangeRow(
      record({
        lastRun: { at: missedAt, outcome: "missed" },
        standingCondition: { since: standingAt, kind: "storage" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/^A run could not save this exchange's secret /);
    expect(row.status).toMatch(/re-invite to reconnect$/);
  });

  describe("across a run that heals a failed save", () => {
    const failedSave = {
      at: standingAt,
      outcome: "failed",
      failureKind: "storage",
      nextRunHeals: true,
    } as const;
    const healedAt = "2026-07-13T09:00:00.000Z";

    test("names the next run at the failed run", () => {
      const row = savedExchangeRow(
        record({
          lastRun: failedSave,
          standingCondition: { since: standingAt, kind: "storage" },
        }),
        undefined,
        NOW,
      );
      expect(row.status).toMatch(/^Last run could not be saved /);
      expect(row.status).toMatch(/the next run can still reach your partner$/);
    });

    test("keeps naming it after a no-show", () => {
      const row = savedExchangeRow(
        record({
          lastRun: { at: missedAt, outcome: "missed" },
          recentRuns: [{ at: missedAt, outcome: "missed" }, failedSave],
          standingCondition: { since: standingAt, kind: "storage" },
        }),
        undefined,
        NOW,
      );
      expect(row.status).toMatch(
        /^A run could not save this exchange's secret .*; the next run can still reach your partner$/,
      );
    });

    test("says the next run may reach the partner where an acceptor's failed save recorded no heal", () => {
      const row = savedExchangeRow(
        record({
          side: "acceptor",
          lastRun: {
            at: standingAt,
            outcome: "failed",
            failureKind: "storage",
          },
          standingCondition: { since: standingAt, kind: "storage" },
        }),
        undefined,
        NOW,
      );
      expect(row.status).toMatch(/the next run may still reach your partner$/);
    });

    test("says a run since then succeeded once the heal ran, and names the heal on a cleared row", () => {
      const healed = {
        at: healedAt,
        outcome: "succeeded",
        healedCutRotation: true,
      } as const;
      const standing = savedExchangeRow(
        record({
          lastRun: healed,
          recentRuns: [healed, failedSave],
          standingCondition: { since: standingAt, kind: "storage" },
        }),
        undefined,
        NOW,
      );
      expect(standing.status).toMatch(
        /^A run could not save this exchange's secret .*; a run since then succeeded; clear this on the exchange's page$/,
      );
      const cleared = savedExchangeRow(
        record({ lastRun: healed, recentRuns: [healed, failedSave] }),
        undefined,
        NOW,
      );
      expect(cleared.status).toMatch(
        /^Last run succeeded .* and recovered from a run that stopped partway; read its note on the exchange's page$/,
      );
    });

    test("names the re-invite once a handshake after the success failed closed", () => {
      const healed = { at: healedAt, outcome: "succeeded" } as const;
      const auth = {
        at: "2026-07-13T10:00:00.000Z",
        outcome: "failed",
        failureKind: "auth",
      } as const;
      const row = savedExchangeRow(
        record({
          lastRun: auth,
          recentRuns: [auth, healed, failedSave],
          standingCondition: { since: standingAt, kind: "storage" },
        }),
        undefined,
        NOW,
      );
      expect(row.status).not.toMatch(/a run since then succeeded/);
      expect(row.status).toMatch(
        /^A run could not save this exchange's secret .*; re-invite to reconnect$/,
      );
    });

    test("names the re-invite where a handshake failed closed before the success", () => {
      const healed = { at: healedAt, outcome: "succeeded" } as const;
      const auth = {
        at: "2026-07-12T10:00:00.000Z",
        outcome: "failed",
        failureKind: "auth",
      } as const;
      const row = savedExchangeRow(
        record({
          lastRun: healed,
          recentRuns: [healed, auth, failedSave],
          standingCondition: { since: standingAt, kind: "storage" },
        }),
        undefined,
        NOW,
      );
      expect(row.status).not.toMatch(/a run since then succeeded/);
      expect(row.status).toMatch(
        /^A run could not save this exchange's secret .*; re-invite to reconnect$/,
      );
    });
  });

  test("the partner's failed save does not read as settled by a success after a failed-closed handshake", () => {
    const succeeded = {
      at: "2026-07-13T09:00:00.000Z",
      outcome: "succeeded",
    } as const;
    const auth = {
      at: missedAt,
      outcome: "failed",
      failureKind: "auth",
    } as const;
    const row = savedExchangeRow(
      record({
        side: "acceptor",
        lastRun: succeeded,
        recentRuns: [succeeded, auth],
        standingCondition: { since: standingAt, kind: "partner-storage" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).not.toMatch(/a run since then succeeded/);
    expect(row.status).toMatch(
      /^Your partner could not save the new secret .*; re-invite to reconnect$/,
    );
  });

  test("the partner's failed save with no run listed after it keeps its no-run-can-reach line", () => {
    const row = savedExchangeRow(
      record({
        side: "acceptor",
        lastRun: { at: missedAt, outcome: "missed" },
        standingCondition: { since: standingAt, kind: "partner-storage" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(
      /^Your partner could not save the new secret .*; no run can reach them until you re-invite$/,
    );
  });

  test("the partner's failed save clears itself on a successful run, and the row names the heal", () => {
    const partnerFailed = applyManagedExchangeLastRun(
      record({ side: "acceptor" }),
      { at: standingAt, outcome: "failed", failureKind: "partner-storage" },
      Date.parse(standingAt),
      NOW,
    );
    expect(savedExchangeRow(partnerFailed, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner could not save the new secret /,
    );
    const missed = applyManagedExchangeLastRun(
      partnerFailed,
      { at: missedAt, outcome: "missed" },
      Date.parse(missedAt),
      NOW,
    );
    expect(savedExchangeRow(missed, undefined, NOW).status).toMatch(
      /^Your partner could not save the new secret /,
    );
    const healed = applyManagedExchangeLastRun(
      missed,
      {
        at: "2026-07-13T09:00:00.000Z",
        outcome: "succeeded",
        healedCutRotation: true,
      },
      Date.parse("2026-07-13T08:00:00.000Z"),
      NOW,
    );
    expect(healed.standingCondition).toEqual(NO_STANDING_CONDITION);
    expect(savedExchangeRow(healed, undefined, NOW).status).toMatch(
      /^Last run succeeded .* and recovered from a run that stopped partway/,
    );
  });

  test("a later successful run does not return the row to a green line", () => {
    const row = savedExchangeRow(
      record({
        lastRun: { at: missedAt, outcome: "succeeded" },
        standingCondition: { since: standingAt, kind: "auth" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/^A run failed and is unexplained /);
  });

  test("a lapsed bound still takes the line: expiry is never attack framing", () => {
    const row = savedExchangeRow(
      record({
        expires: "2026-07-13T00:00:00.000Z",
        lastRun: { at: missedAt, outcome: "missed" },
        standingCondition: { since: standingAt, kind: "auth" },
      }),
      undefined,
      NOW,
    );
    expect(row.status).toBe("Shared secret expired; re-invite to run again");
    expect(row.expired).toBe(true);
  });

  test("a restore since the last success explains a standing handshake failure", () => {
    const restored: ManagedLocalState = {
      imported: { importedAt: "2026-07-09T00:00:00.000Z" },
    };
    const row = savedExchangeRow(
      record({
        lastRun: { at: missedAt, outcome: "missed" },
        standingCondition: { since: standingAt, kind: "auth" },
      }),
      restored,
      NOW,
    );
    expect(row.status).toBe(
      "Restored from a backup or key file; import your newest copy or re-invite",
    );
  });

  test("a no-show after a restore, with no condition standing, reads as the restored copy", () => {
    const row = savedExchangeRow(
      record({ lastRun: { at: missedAt, outcome: "missed" } }),
      { imported: { importedAt: "2026-07-09T00:00:00.000Z" } },
      NOW,
    );
    expect(row.status).toBe(
      "Restored from a backup or key file; import your newest copy or re-invite",
    );
  });

  test("a no-show over SFTP after a restore reads as a no-show", () => {
    const row = savedExchangeRow(
      record({
        ...SFTP_RECORD_FIELDS,
        lastRun: { at: missedAt, outcome: "missed" },
      }),
      { imported: { importedAt: "2026-07-09T00:00:00.000Z" } },
      NOW,
    );
    expect(row.status).toMatch(/^Your partner did not arrive \(/);
  });
});

describe("a configuration-only row", () => {
  /** The record a command-line configuration installs: the same fixture without
   * the secret, which is the whole of what withholds the run. */
  function configurationOnly(): ManagedExchangeRecord {
    const { sharedSecret: _sharedSecret, ...rest } = record();
    return rest;
  }

  test("says what this browser holds and where the exchange runs", () => {
    const row = savedExchangeRow(configurationOnly(), undefined, NOW);

    expect(row.configurationOnly).toBe(true);
    expect(row.status).toBe(
      "Configuration only - edit it here, run it with Alcove",
    );
  });

  test("has no backup state and no lapse: there is no secret to have either", () => {
    const row = savedExchangeRow(configurationOnly(), undefined, NOW);

    expect(row.backup.kind).toBe("not-applicable");
    expect(row.expired).toBe(false);
  });

  test("a row holding the secret is not configuration only", () => {
    expect(savedExchangeRow(record(), undefined, NOW).configurationOnly).toBe(
      false,
    );
  });

  test("a configuration on a channel this app does not run names it and withholds Run", () => {
    const { sharedSecret: _sharedSecret, side: _side, ...rest } = record();
    const row = savedExchangeRow(
      {
        ...rest,
        exchangeFile: {
          ...rest.exchangeFile,
          connection: { channel: "filedrop", path: "/srv/exchange" },
        },
      },
      undefined,
      NOW,
    );

    expect(row.configurationOnly).toBe(true);
    expect(row.sideLabel).toBe("Shared-folder exchange");
    expect(row.status).toBe(
      "Configuration only - this app cannot run it, run it with Alcove",
    );
  });
});

describe("savedExchangeRow: a rotation in flight across a crash", () => {
  test("a no-show after an interrupted key exchange names the probable desync and the re-invite", () => {
    const row = savedExchangeRow(
      record({
        lastRun: { at: "2026-07-10T09:00:00.000Z", outcome: "missed" },
        rotationInFlightSince: "2026-07-09T09:00:00.000Z",
      }),
      undefined,
      NOW,
    );
    expect(row.status).toMatch(/^Probably out of sync with your partner /);
    expect(row.status).toMatch(/re-invite/i);
    expect(row.status).not.toMatch(/attack|tamper|impersonat/i);
  });
});

describe("savedExchangeRow: a partner terms change the last run did not take on", () => {
  const terms = record({
    lastRun: {
      at: "2026-07-10T09:00:00.000Z",
      outcome: "failed",
      failureKind: "terms-change",
    },
  });
  const stored: ManagedLocalState = {
    termsProposal: {
      proposedAt: "2026-07-10T09:00:00.000Z",
      partnerTerms: getDefaultLinkageTerms("Agency A"),
      delta: { received: { added: ["county"], removed: [] }, otherTerms: [] },
    },
  };

  test("with a proposal stored, points at reviewing it, not at a control the page may not offer", () => {
    expect(savedExchangeRow(terms, stored, NOW).status).toMatch(
      /review theirs on the exchange's page/,
    );
  });

  test("with none stored, says to run again and names neither a decline nor an apply", () => {
    const { status } = savedExchangeRow(terms, undefined, NOW);
    expect(status).toMatch(/differ \(.*\); run again to review theirs/);
    expect(status).not.toMatch(/apply|declined/i);
  });
});

describe("the pending relay key registration", () => {
  const REGISTRAR = {
    url: "https://relay.example.org:8443",
    exchangeId: "riverbend-q3",
  };
  const PENDING_SINCE = "2026-07-13T08:00:00.000Z";

  test("an enrolled record with a pending registration names since when and the remedy", () => {
    const line = relayRegistrationPendingLine(
      record({
        relayRegistrar: REGISTRAR,
        relayRegistrationPendingSince: PENDING_SINCE,
      }),
    );
    expect(line).toMatch(/^Relay key registration pending since /);
    expect(line).toContain("the next run retries it");
    expect(line).toContain(
      "enroll again under Relay registration with the relay-owner token",
    );
  });

  test("the list row shows it", () => {
    const pending = record({
      relayRegistrar: REGISTRAR,
      relayRegistrationPendingSince: PENDING_SINCE,
    });
    expect(
      savedExchangeRow(pending, undefined, NOW).relayRegistrationLine,
    ).toBe(relayRegistrationPendingLine(pending));
  });

  test("a re-invite's unconfirmed registration names owner-token re-enrollment and no retry", () => {
    const line = relayRegistrationPendingLine(
      record({
        relayRegistrar: REGISTRAR,
        relayRegistrationPendingSince: PENDING_SINCE,
        relayRegistrationPendingReason: "reinvite",
      }),
    );
    expect(line).toMatch(/^Relay key not confirmed since /);
    expect(line).toContain(
      "Enroll again under Relay registration with the relay-owner token, " +
        "ticking Replace the key the relay holds for this exchange",
    );
    expect(line).not.toContain("retries");
  });

  test("a record naming no registrar with a pending registration names enrollment, and the list row shows it", () => {
    const imported = record({ relayRegistrationPendingSince: PENDING_SINCE });
    const line = relayRegistrationPendingLine(imported);
    expect(line).toMatch(/^Relay key not confirmed since /);
    expect(line).toContain("Enroll the exchange under Relay registration.");
    expect(line).not.toContain("retries");
    expect(
      savedExchangeRow(imported, undefined, NOW).relayRegistrationLine,
    ).toBe(line);
  });

  test("a confirmed registration shows nothing", () => {
    expect(
      relayRegistrationPendingLine(record({ relayRegistrar: REGISTRAR })),
    ).toBeUndefined();
    expect(savedExchangeRow(record(), undefined, NOW)).not.toHaveProperty(
      "relayRegistrationLine",
    );
  });

  test("an exchange whose invitation named a relay shows its pending registration all the same", () => {
    expect(
      relayRegistrationPendingLine(
        record({
          relayRegistrar: REGISTRAR,
          relayRegistrationPendingSince: PENDING_SINCE,
          exchangeFile: composeManagedExchangeFile({
            connection: {
              channel: "webrtc",
              host: "signaling.example.org",
              relay: { turn: ["turns:partner.example.org:443"] },
            },
            linkageTerms: getDefaultLinkageTerms("County Health Dept"),
          }),
        }),
      ),
    ).toMatch(/^Relay key registration pending since /);
  });
});
