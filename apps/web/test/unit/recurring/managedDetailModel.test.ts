import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import { describe, expect, test } from "vitest";
import { UNNAMED_PARTY_LABEL } from "@alcove/consent/partyIdentityDisplay";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";

import {
  DEFAULT_RELAY_REFUSAL_CAUSES,
  defaultRelayRefusalReason,
} from "@psi/transport/defaultRelayRefusal";
import {
  DELIVERY_NOT_RECORDED,
  SIDE_LABELS,
  SUCCEEDED_DISCLOSURE,
  completedRunRecorded,
  connectionRows,
  defaultRelayRefusalLine,
  heldAppUpdateLine,
  lastRunMayHaveSentPayload,
  linkageTermsRows,
  partnerFingerprintRows,
  partnerNameRow,
  relayRegistrationOffered,
  runHistoryEntries,
  scheduleView,
} from "@recurring/managedDetailModel";
import {
  SECRET_EXPIRES_BEFORE_NEXT_RUN_TITLE,
  SECRET_EXPIRES_BETWEEN_RUNS_TITLE,
} from "@recurring/scheduleEntryModel";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { RAN_ELSEWHERE_IMPORT_REMEDY } from "@psi/managed/managedFailureCopy";
import { dateTimeLabel } from "@psi/formatting";
import { managedExchangeLapsed } from "@psi/managed/managedExpiry";
import { parseManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import { rerunFailureLastRun } from "@psi/managed/managedRun";

import { SFTP_RECORD_FIELDS } from "../../utils/sftpNoShow";
import { changedHostKeyError } from "../../utils/changedHostKey";
import { quotedKeyNames } from "../../utils/quotedKeyNames";
import { repeatedMisses } from "../../utils/repeatedMisses";

import type {
  ManagedExchangeLastRun,
  ManagedExchangeSchedule,
  ManagedExchangeSide,
  ManagedHeldAppUpdate,
} from "@psi/managed/managedExchangeRecord";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { StandardizationTransformation } from "@alcove/linkage-terms/standardizationSchema";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

// The pure derivation behind the managed exchange detail view, tested in Node: the
// read-only configuration rows (both sides), the run-history entries for the kept
// recent runs, and their accurate disclosure/framing. The copy is the model's; the
// components render it.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

function exchangeFile() {
  return composeManagedExchangeFile({
    connection: webrtcLocator,
    linkageTerms,
  });
}

function record(
  side: ManagedExchangeSide,
  overrides: Partial<NewManagedExchange> = {},
) {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: exchangeFile(),
    side,
    sharedSecret: "A".repeat(43),
    ...overrides,
  });
}

describe("connectionRows", () => {
  test("names the channel and the credential-free rendezvous endpoint", () => {
    const rows = connectionRows(exchangeFile());
    const channel = rows.find((row) => row.label === "Channel");
    const server = rows.find((row) => row.label === "Coordination server");
    expect(channel?.value).toBe("Live (browser)");
    expect(server?.value).toBe("signaling.example.org:3000/api/");
    // No credential field is representable in the stored document, so none shows.
    const rendered = rows.map((row) => row.value).join(" ");
    expect(rendered).not.toContain("username");
    expect(rendered).not.toContain("key");
  });

  test("names an SFTP server, its username, and its folder", () => {
    const connection = connectionFromLocator({
      channel: "sftp",
      host: "sftp.example.org",
      port: 2222,
      path: "/exchange",
    });
    const rows = connectionRows(
      assembleExchangeSpec({ connection, linkageTerms }),
    );

    expect(rows.map((row) => [row.label, row.value])).toEqual([
      ["Channel", "SFTP server"],
      ["Server", "sftp.example.org:2222"],
      ["Username", "REPLACE_WITH_SSH_USERNAME"],
      ["Folder", "/exchange"],
    ]);
  });

  test("names a shared folder's split pair by who writes to each", () => {
    const connection = connectionFromLocator({
      channel: "filedrop",
      inboundPath: "/srv/inbound",
      outboundPath: "/srv/outbound",
      options: {
        retainFiles: true,
        timestampInFilename: true,
        locklessRendezvous: true,
      },
    });
    const rows = connectionRows(
      assembleExchangeSpec({ connection, linkageTerms }),
    );

    expect(rows.map((row) => [row.label, row.value])).toEqual([
      ["Channel", "Shared folder"],
      ["Folder your partner writes to", "/srv/inbound"],
      ["Folder you write to", "/srv/outbound"],
      ["Exchange files", "Kept after each run"],
    ]);
  });
});

describe("partnerFingerprintRows", () => {
  const PIN = `${"P".repeat(42)}A`;

  test("shows the pin", () => {
    const rows = partnerFingerprintRows({
      ...exchangeFile(),
      signing: { mode: "certificate", partnerFingerprint: PIN },
    });

    expect(rows.map((row) => [row.label, row.value])).toEqual([
      ["Your partner's fingerprint", PIN],
    ]);
  });

  test("shows nothing for an exchange that holds no partner fingerprint", () => {
    expect(partnerFingerprintRows(exchangeFile())).toEqual([]);
  });
});

// Every value on this view is authored by somebody else -- the partner, through
// the accepted document, or this operator -- and it is the surface a compliance
// user reads to confirm the agreed terms. The class that matters is the one JSX
// escaping does not touch: a bidi override, a zero-width joiner, or a homoglyph
// renders as the term the reader expects while being another string. Escaping is
// pinned here, in the model, rather than in the component.
// Written as escapes rather than literals: a raw bidi override in a source file
// is itself the hazard these deliveries measure.
const RLO = "\u202e";
const ZWJ = "\u200d";

describe("the configuration rows escape what somebody else authored", () => {
  test("a hostile identity, key name, and legal reference are escaped", () => {
    // The zero-width joiner throughout rather than the override: every value
    // these rows render is schema-shaped -- the identity is a free-text field a
    // record holds, the key name and the reference are names -- and each shape
    // refuses the override outright. The joiner is outside every refused class
    // and still needs escaping here. The override half of the class is pinned
    // by the connection test below, whose host no schema shapes.
    const hostileTerms = {
      ...linkageTerms,
      identity: `County${ZWJ} Health`,
      linkageKeys: [
        {
          name: `SSN${ZWJ} + DOB`,
          elements: linkageTerms.linkageKeys[0].elements,
        },
      ],
      legalAgreement: {
        reference: `MOU${ZWJ}-001`,
        purpose: "Care coordination",
        expirationDate: "2027-01-01",
      },
    };
    const rows = linkageTermsRows(
      composeManagedExchangeFile({
        connection: webrtcLocator,
        linkageTerms: hostileTerms,
      }),
    );
    const rendered = rows
      .flatMap((row) => [row.value ?? "", ...(row.values ?? [])])
      .join(" ");
    expect(rendered).not.toContain(ZWJ);
    expect(rendered).toContain("\\u200d");
  });

  test("a hostile rendezvous host and path are escaped, each on its own budget", () => {
    const rows = connectionRows(
      composeManagedExchangeFile({
        connection: {
          ...webrtcLocator,
          host: `signaling${RLO}.example.org`,
          path: `/api${ZWJ}/`,
        },
        linkageTerms,
      }),
    );
    const server = rows.find((row) => row.label === "Coordination server");
    expect(server?.value).not.toContain(RLO);
    expect(server?.value).not.toContain(ZWJ);
    // Both halves survive: the path is not what a padded host spends, because
    // each crosses the boundary on a budget of its own before they compose.
    expect(server?.value).toContain("\\u202e");
    expect(server?.value).toContain("\\u200d");
  });
});

describe("linkageTermsRows renders configuration for both sides", () => {
  test("an exchange naming nobody displays as unnamed, not as a blank row", () => {
    // The stored document's `linkage_terms.identity` is optional. The detail
    // screen states every row it renders, so the one naming this party states its
    // absence rather than rendering an empty value.
    const stored = record("inviter");
    const { identity: _unnamed, ...withoutIdentity } =
      stored.exchangeFile.linkageTerms;
    const rows = linkageTermsRows({
      ...stored.exchangeFile,
      linkageTerms: withoutIdentity,
    });
    const identityRow = rows.find((row) => row.label === "Your identity");
    expect(identityRow?.value).toBeUndefined();
    expect(identityRow?.muted).toBe(UNNAMED_PARTY_LABEL);
  });

  test("the inviter's terms render from its own perspective", () => {
    const rows = linkageTermsRows(record("inviter").exchangeFile);
    expect(rows.find((row) => row.label === "Your identity")?.value).toBe(
      "County Health Dept",
    );
    for (const row of rows)
      expect(
        row.value !== undefined ||
          row.values !== undefined ||
          row.muted !== undefined,
      ).toBe(true);
  });

  test("the acceptor's terms render from its own mirrored perspective", () => {
    const inviter = linkageTermsRows(record("inviter").exchangeFile);
    const acceptor = linkageTermsRows(record("acceptor").exchangeFile);
    // Both sides render the same row set (the document shape is symmetric); the
    // config view is derivable for either side.
    expect(acceptor.map((row) => row.label)).toEqual(
      inviter.map((row) => row.label),
    );
  });
});

describe("linkageTermsRows states what a saved exchange runs with", () => {
  const rowsOf = (file: Partial<ReturnType<typeof exchangeFile>>) => {
    const rows = linkageTermsRows({ ...exchangeFile(), ...file });
    return (label: string) => rows.find((row) => row.label === label);
  };

  const [builtInKey] = linkageTerms.linkageKeys;
  const elements = [{ field: "ssn" }, { field: "last_name" }];
  test.each([
    ["a built-in key by its name alone", builtInKey, builtInKey.name],
    [
      "a custom key with its fields",
      { name: "New key", elements },
      '"New key" (SSN - last name)',
    ],
    [
      "a key that borrows a built-in name with its fields",
      { name: builtInKey.name, elements },
      `"${builtInKey.name}" (SSN - last name)`,
    ],
  ])("matches on %s", (_case, key, shown) => {
    const row = rowsOf({
      linkageTerms: { ...linkageTerms, linkageKeys: [key] },
    })("Matched on");
    expect(row?.values).toEqual([shown]);
  });

  test.each(quotedKeyNames(256))(
    "quotes a key name %s",
    (_case, name, shown) => {
      const row = rowsOf({
        linkageTerms: {
          ...linkageTerms,
          linkageKeys: [{ name, elements: [{ field: "last_name" }] }],
        },
      })("Matched on");
      expect(row?.values).toEqual([`"${shown}" (last name)`]);
    },
  );

  test("the cleaning of each field, in words and escaped", () => {
    const row = rowsOf({
      standardization: [
        {
          output: "first_name",
          input: `given${RLO}`,
          steps: [{ function: "to_upper_case" }],
        },
        { output: "ssn", input: "ssn", steps: [] },
      ],
    })("Cleaning");
    expect(row?.values).toEqual([
      "First name, from column given\\u202e: 1 step, not the built-in ones; " +
        "does not drop values beside certain last names",
      "Social Security number, from column ssn: no cleaning",
    ]);
  });

  const cleaningOf = (
    output: string,
    change: Partial<StandardizationTransformation> = {},
    dateInputFormat?: string,
  ) => {
    const columns = (["ssn", "first_name", "date_of_birth"] as const).map(
      (type) => ({
        name: type,
        type,
        role: "linkage" as const,
        isPayload: false,
      }),
    );
    const builtIn = getDefaultStandardization(columns, linkageTerms, {
      dateInputFormat,
    }).find((entry) => entry.output === output);
    if (builtIn === undefined) throw new Error(`no cleaning for ${output}`);
    const [value] =
      rowsOf({ standardization: [{ ...builtIn, ...change }] })("Cleaning")
        ?.values ?? [];
    return value.slice(value.indexOf(": ") + 2);
  };
  test("cleaning that is built in for every field is said once, each field with its column", () => {
    const columns = (["ssn", "first_name"] as const).map((type) => ({
      name: `${type}${RLO}`,
      type,
      role: "linkage" as const,
      isPayload: false,
    }));
    const builtIn = getDefaultStandardization(columns, linkageTerms).filter(
      ({ output }) => output === "ssn" || output === "first_name",
    );
    expect(builtIn).toHaveLength(2);
    const row = rowsOf({ standardization: builtIn })("Cleaning");
    expect(row?.valuesLead).toBe(
      "Alcove's built-in cleaning for each of these fields:",
    );
    expect([...(row?.values ?? [])].sort()).toEqual([
      "First name, from column first_name\\u202e",
      "Social Security number, from column ssn\\u202e",
    ]);

    const [first, second] = builtIn;
    const mixed = rowsOf({
      standardization: [first, { ...second, steps: [] }],
    })("Cleaning");
    expect(mixed?.valuesLead).toBeUndefined();
    expect(mixed?.values?.[0]).toMatch(/: Alcove's built-in cleaning$/);
    expect(mixed?.values?.[1]).not.toContain("built-in");
  });

  test("the matching keys are closed under their count", () => {
    const keys = linkageTerms.linkageKeys;
    const row = rowsOf({})("Matched on");
    expect(row?.values).toHaveLength(keys.length);
    expect(row?.valuesToggle).toBe(`${keys.length} matching keys`);
    expect(
      rowsOf({ linkageTerms: { ...linkageTerms, linkageKeys: [builtInKey] } })(
        "Matched on",
      )?.valuesToggle,
    ).toBe("1 matching key");
  });

  const dobField = linkageTerms.linkageFields.find(
    ({ type }) => type === "date_of_birth",
  )?.name;

  test("cleaning Alcove filled in is called that, whatever the date layout", () => {
    expect(cleaningOf("ssn")).toBe("Alcove's built-in cleaning");
    expect(cleaningOf("first_name")).toBe("Alcove's built-in cleaning");
    expect(cleaningOf("ssn4")).toBe("Alcove's built-in cleaning");
    expect(cleaningOf(dobField ?? "", {}, "YYYY-MM-DD")).toBe(
      "Alcove's built-in cleaning",
    );
  });

  test("a shared-value limit or last-name rule of one's own is stated", () => {
    expect(cleaningOf("ssn", { maxPeoplePerValue: 3 })).toBe(
      "the built-in steps; drops a value shared by more than 3 people",
    );
    expect(cleaningOf("ssn", { maxPeoplePerValue: undefined })).toBe(
      "the built-in steps; keeps a value however many people share it",
    );
    expect(cleaningOf("first_name", { nullIfLastName: undefined })).toBe(
      "the built-in steps; does not drop values beside certain last names",
    );
    expect(
      cleaningOf("first_name", {
        nullIfLastName: { values: ["PAT"], lastNames: ["ROE"] },
      }),
    ).toBe(
      "the built-in steps; drops certain values beside certain last names",
    );
  });

  test("a field with no steps is uncleaned only where nothing drops a value", () => {
    expect(cleaningOf("ssn", { steps: [] })).toBe(
      "drops a value shared by more than 1 person",
    );
    expect(cleaningOf("first_name", { steps: [] })).toBe(
      "drops certain values beside certain last names",
    );
    expect(
      cleaningOf("first_name", {
        steps: [],
        nullIfLastName: { values: [], lastNames: ["DOE"] },
      }),
    ).toBe("no cleaning");
  });

  test("a value the canonical encoding refuses is not the built-in one", () => {
    expect(
      cleaningOf("first_name", {
        nullIfLastName: { values: ["\ud800"], lastNames: ["DOE"] },
      }),
    ).toBe(
      "the built-in steps; drops certain values beside certain last names",
    );
  });

  test("a field the terms do not declare is named as written, escaped", () => {
    expect(
      rowsOf({
        standardization: [{ output: `x${ZWJ}`, input: "c", steps: [] }],
      })("Cleaning")?.values,
    ).toEqual(["x\\u200d, from column c: no cleaning"]);
  });

  test("a document with no cleaning says where it comes from", () => {
    expect(rowsOf({ standardization: undefined })("Cleaning")?.muted).toBe(
      "Filled in from your file at each run",
    );
  });

  test("the columns received, and that none arrive where the terms give no result", () => {
    const receiving = {
      ...linkageTerms,
      payload: { send: [], receive: [{ name: `score${ZWJ}` }] },
    };
    const values = rowsOf({ linkageTerms: receiving })(
      "Columns you receive",
    )?.values;
    expect(values).toEqual(["score\\u200d"]);
    expect(
      rowsOf({
        linkageTerms: {
          ...receiving,
          output: { expectsOutput: false, shareWithPartner: true },
        },
      })("Columns you receive")?.muted,
    ).toBe("None");
    expect(
      rowsOf({ linkageTerms: { ...receiving, payload: undefined } })(
        "Columns you receive",
      )?.muted,
    ).toBe("Whatever your partner sends in the next run");
  });

  test("each side's duplicate matches, the partner's only where it is held", () => {
    const none = rowsOf({});
    expect(none("Duplicate matches")?.value).toBe(
      "No more than one of your records matches one partner record",
    );
    expect(none("Your partner's duplicate matches")).toBeUndefined();
    const both = rowsOf({
      linkageTerms: { ...linkageTerms, deduplicate: true },
      expectedPartnerDeduplicate: true,
    });
    expect(both("Duplicate matches")?.value).toBe(
      "Several of your records can match one partner record",
    );
    expect(both("Your partner's duplicate matches")?.value).toBe(
      "Several of your partner's records can match one of yours",
    );
  });
});

describe("partnerNameRow", () => {
  const accounting = (...names: Array<string | undefined>) =>
    ({
      kind: "accounting",
      accounting: {
        version: "1",
        entries: names.map((partnerIdentity) => ({ partnerIdentity })),
      },
    }) as unknown as Parameters<typeof partnerNameRow>[0];

  test("shows the newest run's name, escaped and marked as not verified", () => {
    const row = partnerNameRow(accounting("Old name", `Riverbend${RLO}`));
    expect(row.value).toBe("Riverbend\\u202e");
    expect(row.note).toContain("Alcove has not verified it.");
  });

  test("says what is missing where there is no name", () => {
    expect(partnerNameRow(accounting(undefined)).muted).toBe(
      UNNAMED_PARTY_LABEL,
    );
    expect(partnerNameRow(accounting("Riverbend", " ")).muted).toBe(
      UNNAMED_PARTY_LABEL,
    );
    expect(partnerNameRow({ kind: "none" }).muted).toBe(
      "Shown after the next run in this browser",
    );
    expect(partnerNameRow(undefined).muted).toBe("Reading the last run");
  });
});

describe("SIDE_LABELS", () => {
  test("names both sides plainly", () => {
    expect(SIDE_LABELS.inviter).toContain("inviter");
    expect(SIDE_LABELS.acceptor).toContain("acceptor");
  });
});

describe("runHistoryEntries renders each kept run", () => {
  test("a never-run exchange has no entries", () => {
    expect(runHistoryEntries(record("inviter"))).toEqual([]);
  });

  test("a succeeded run leaves its disclosure to the line above the list, and states no count it has not", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "succeeded",
    };
    const entries = runHistoryEntries(record("inviter", { lastRun }));
    expect(entries).toHaveLength(1);
    expect(entries[0].outcome).toBe("Succeeded");
    expect(entries[0]).not.toHaveProperty("disclosure");
    expect(entries[0]).not.toHaveProperty("matched");
    expect(SUCCEEDED_DISCLOSURE).toContain("agreed terms");
  });

  test.each([
    [{ count: 0 }, "0 matched records"],
    [{ count: 1 }, "1 matched record"],
    [{ count: 1240 }, "1,240 matched records"],
    [
      { count: 41, reportedByPartner: true as const },
      "41 matched records, reported by your partner",
    ],
  ])("a succeeded run shows how many records matched: %o", (stored, shown) => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "succeeded",
      matchedRecords: stored,
    };
    const [entry] = runHistoryEntries(record("inviter", { lastRun }));
    expect(entry.matched).toBe(shown);
  });

  test("a completed run whose data could not be used keeps its disclosure on its own row", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "failed",
      failureKind: "partner-data-unusable",
    };
    expect(
      runHistoryEntries(record("inviter", { lastRun }))[0].disclosure,
    ).toBe(SUCCEEDED_DISCLOSURE);
  });

  test("a run stopped while it asked about changed terms says no key or column was sent", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "failed",
      failureKind: "cancelled",
      stoppedAtTerms: true,
    };
    const stored = record("inviter", { lastRun });
    expect(runHistoryEntries(stored)[0].disclosure).toBe(
      "No linkage key or payload was sent. Your partner may have your terms and record count.",
    );
    expect(lastRunMayHaveSentPayload(stored)).toBe(false);
  });

  test("a run whose input file read as one column names the separator and the setting", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "failed",
      failureKind: "terms-shortfall",
    };
    const label = (run: ManagedExchangeLastRun) =>
      runHistoryEntries(record("inviter", { lastRun: run }))[0].failure;
    expect(label({ ...lastRun, singleColumnInput: true })).toBe(
      "your input file was read as a single column; the file may use " +
        "another separator, which you can choose under the exchange's Local " +
        "settings",
    );
    expect(label(lastRun)).toBe(
      "your input file does not cover every agreed key",
    );
  });

  test("a partner that handles the files differently is named, and nothing was sent", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "failed",
      failureKind: "file-handling-mismatch",
      fileHandling: { setting: "retain-files", thisSideOn: false },
    };
    const [entry] = runHistoryEntries(record("inviter", { lastRun }));
    expect(entry.failure).toBe(
      "your partner handles the exchange files differently",
    );
    expect(entry.disclosure).toContain("Nothing was disclosed");
  });

  test.each([
    [
      "acceptor",
      "This run recovered from the one before, cut off before your partner saved",
    ],
    ["inviter", "This run recovered from a run before it that stopped partway"],
  ] as const)(
    "a succeeded run that healed a cut rotation states the %s's heal note",
    (side, note) => {
      const healed: ManagedExchangeLastRun = {
        at: "2026-07-01T09:00:00.000Z",
        outcome: "succeeded",
        healedCutRotation: true,
      };
      const [entry] = runHistoryEntries(record(side, { lastRun: healed }));
      expect(entry.outcome).toBe("Succeeded");
      expect(entry.healNote).toContain(note);
      const [plain] = runHistoryEntries(
        record(side, {
          lastRun: { at: "2026-07-01T09:00:00.000Z", outcome: "succeeded" },
        }),
      );
      expect(plain.healNote).toBeUndefined();
    },
  );

  test.each(["inviter", "acceptor"] as const)(
    "a healed run of an %s's exchange that runs over SFTP names neither party as the one ahead",
    (side) => {
      const healed: ManagedExchangeLastRun = {
        at: "2026-07-01T09:00:00.000Z",
        outcome: "succeeded",
        healedCutRotation: true,
      };
      const sftpRecord = record(side, {
        exchangeFile: composeManagedExchangeFile({
          connection: {
            channel: "sftp",
            server: {
              host: "sftp.example.org",
              path: "/exchange",
              username: "exchange",
            },
          },
          linkageTerms,
        }),
        sftpRelayUrl: "wss://relay.example.org/sftp-relay",
        lastRun: healed,
      });
      const [entry] = runHistoryEntries(sftpRecord);
      expect(entry.healNote).toBe(
        "This run recovered from an earlier run that stopped partway. If no " +
          "run of yours or your partner's did, this exchange may also run " +
          "from another copy: re-invite your partner, or ask them to " +
          "re-invite you, so that only one copy runs.",
      );
      expect(entry.healNote).not.toMatch(/one-off|cut off before/);
    },
  );

  test("a skipped window states that no run was started at all", () => {
    // The no-disclosure line the failures take speaks of a run that stopped; this
    // window had none to stop.
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "skipped",
    };
    const entries = runHistoryEntries(record("acceptor", { lastRun }));
    expect(entries[0].outcome).toBe("Skipped");
    expect(entries[0].disclosure).toContain("no run was started");
    expect(entries[0].disclosure).not.toContain("the run stopped");
  });

  // The disclosure line follows where a failure fires in the run lifecycle and
  // claims no more than the record proves.
  test.each([
    { outcome: "missed" as const, label: "Partner did not arrive" },
    { outcome: "desynced" as const, label: "Out of sync" },
    {
      outcome: "failed" as const,
      failureKind: "input" as const,
      label: "Failed",
    },
    {
      outcome: "failed" as const,
      failureKind: "terms-shortfall" as const,
      label: "Failed",
    },
    {
      outcome: "failed" as const,
      failureKind: "matching-column-blank" as const,
      label: "Failed",
    },
    {
      outcome: "failed" as const,
      failureKind: "auth" as const,
      label: "Failed",
    },
  ])(
    "a run that stopped before the data exchange ($outcome/$failureKind) asserts nothing was disclosed",
    ({ outcome, failureKind, label }) => {
      const lastRun: ManagedExchangeLastRun = {
        at: "2026-07-01T09:00:00.000Z",
        outcome,
        ...(failureKind !== undefined ? { failureKind } : {}),
      };
      const entries = runHistoryEntries(record("acceptor", { lastRun }));
      expect(entries[0].outcome).toBe(label);
      expect(entries[0].disclosure).toContain(
        "Nothing was disclosed - the run stopped before any data was exchanged.",
      );
    },
  );

  test.each([
    { failureKind: "terms-change" as const },
    { failureKind: "partner-refused-terms" as const },
    { failureKind: "refused-partner-certificate" as const },
    { failureKind: "partner-stopped-signing" as const },
    { failureKind: "storage" as const },
    { failureKind: "partner-set-too-large" as const },
  ])(
    "a run that stopped at the terms exchange ($failureKind) says the partner may have the terms and record count",
    ({ failureKind }) => {
      const lastRun: ManagedExchangeLastRun = {
        at: "2026-07-01T09:00:00.000Z",
        outcome: "failed",
        failureKind,
      };
      expect(
        runHistoryEntries(record("acceptor", { lastRun }))[0].disclosure,
      ).toBe(
        "No linkage key or payload was sent. Your partner may have your terms and record count.",
      );
      expect(lastRunMayHaveSentPayload(record("acceptor", { lastRun }))).toBe(
        false,
      );
    },
  );

  // A failure that can postdate the handshake -- a data-exchange drop (transport), a
  // teardown that can land mid-exchange (cancelled), or an unrecorded kind -- cannot
  // prove nothing was disclosed, so the line asserts neither way and points at the
  // accounting of disclosures, which holds this run's entry exactly when its
  // payload was sent.
  test.each([
    { failureKind: "transport" as const },
    { failureKind: "cancelled" as const },
    { failureKind: undefined },
  ])(
    "a run that failed after the handshake ($failureKind) does not assert either way",
    ({ failureKind }) => {
      const lastRun: ManagedExchangeLastRun = {
        at: "2026-07-01T09:00:00.000Z",
        outcome: "failed",
        ...(failureKind !== undefined ? { failureKind } : {}),
      };
      const entries = runHistoryEntries(record("acceptor", { lastRun }));
      expect(entries[0].disclosure).not.toContain("Nothing was disclosed");
      expect(entries[0].disclosure).toContain("did not complete");
      expect(entries[0].disclosure).toContain("accounting of disclosures");
    },
  );
});

// What the accounting view reads to keep an empty accounting accurate: an accounting
// holding nothing is not evidence that nothing has completed, since the reset
// destroys the entries and leaves the record standing.
describe("completedRunRecorded reads the record's own bookkeeping", () => {
  test("a never-run exchange records no completed run", () => {
    expect(completedRunRecorded(record("inviter"))).toBe(false);
  });

  test("a succeeded run is a completed one", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "succeeded",
    };
    expect(completedRunRecorded(record("inviter", { lastRun }))).toBe(true);
  });

  test("a run whose partner's data could not be used is a completed one that sent", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "failed",
      failureKind: "partner-data-unusable",
    };
    const stored = record("inviter", { lastRun });
    expect(completedRunRecorded(stored)).toBe(true);
    expect(lastRunMayHaveSentPayload(stored)).toBe(true);
    const [entry] = runHistoryEntries(stored);
    expect(entry.failure).toBe(
      "the exchange completed, but your partner's data could not be used",
    );
    expect(entry.disclosure).toMatch(/records exactly what this run sent\.$/);
  });

  // One-way: the record keeps only the most recent run, so a completed run
  // followed by a non-completing one is treated as false. The copy this
  // drives is written to that -- the completed-run reading appears only
  // where the record proves it, and the plain empty state stands everywhere
  // else.
  test.each([
    { outcome: "failed" as const, failureKind: "transport" as const },
    { outcome: "missed" as const, failureKind: undefined },
    { outcome: "desynced" as const, failureKind: undefined },
  ])(
    "a $outcome most-recent run records no completed run",
    ({ outcome, failureKind }) => {
      const lastRun: ManagedExchangeLastRun = {
        at: "2026-07-01T09:00:00.000Z",
        outcome,
        ...(failureKind !== undefined ? { failureKind } : {}),
      };
      expect(completedRunRecorded(record("acceptor", { lastRun }))).toBe(false);
    },
  );
});

// The second thing the accounting view reads, for the runs completedRunRecorded
// answers false on: whether the retained run leaves a send open. It is the run
// history's own condition, so the two surfaces cannot state different limits for
// the same run.
describe("lastRunMayHaveSentPayload matches the run history's own line", () => {
  const lastRunOf = (
    outcome: ManagedExchangeLastRun["outcome"],
    failureKind?: ManagedExchangeLastRun["failureKind"],
  ): ManagedExchangeLastRun => ({
    at: "2026-07-01T09:00:00.000Z",
    outcome,
    ...(failureKind !== undefined ? { failureKind } : {}),
  });

  test("a never-run exchange leaves no send open", () => {
    expect(lastRunMayHaveSentPayload(record("inviter"))).toBe(false);
  });

  test("a succeeded run certainly sent", () => {
    const lastRun = lastRunOf("succeeded");
    expect(lastRunMayHaveSentPayload(record("inviter", { lastRun }))).toBe(
      true,
    );
  });

  test.each([
    { outcome: "failed" as const, failureKind: "transport" as const },
    { outcome: "failed" as const, failureKind: "cancelled" as const },
    { outcome: "failed" as const, failureKind: "too-large" as const },
    {
      outcome: "failed" as const,
      failureKind: "partner-stop-at-matching-start" as const,
    },
    {
      outcome: "failed" as const,
      failureKind: "partner-stopped-responding" as const,
    },
    { outcome: "failed" as const, failureKind: "shard-stalled" as const },
    {
      outcome: "failed" as const,
      failureKind: "message-write-unconfirmed" as const,
    },
    { outcome: "failed" as const, failureKind: undefined },
  ])(
    "a $outcome run ($failureKind) that could postdate the send leaves it open",
    ({ outcome, failureKind }) => {
      const lastRun = lastRunOf(outcome, failureKind);
      // The same run the history states the uncertain line for, so the accounting's
      // empty state cannot deny what the line above it leaves open.
      expect(
        runHistoryEntries(record("acceptor", { lastRun }))[0].disclosure,
      ).toContain(DELIVERY_NOT_RECORDED);
      expect(lastRunMayHaveSentPayload(record("acceptor", { lastRun }))).toBe(
        true,
      );
    },
  );

  test.each([
    { outcome: "missed" as const, failureKind: undefined },
    { outcome: "desynced" as const, failureKind: undefined },
    { outcome: "skipped" as const, failureKind: undefined },
    { outcome: "failed" as const, failureKind: "auth" as const },
    { outcome: "failed" as const, failureKind: "input" as const },
    { outcome: "failed" as const, failureKind: "terms-shortfall" as const },
    {
      outcome: "failed" as const,
      failureKind: "matching-column-blank" as const,
    },
    { outcome: "failed" as const, failureKind: "custody-unreadable" as const },
    {
      outcome: "failed" as const,
      failureKind: "partner-channel-not-reliable" as const,
    },
    { outcome: "failed" as const, failureKind: "shared-name" as const },
    { outcome: "failed" as const, failureKind: "other-run-files" as const },
    {
      outcome: "failed" as const,
      failureKind: "no-direct-connection" as const,
    },
  ])(
    "a $outcome run ($failureKind) that predates the terms exchange rules a send out",
    ({ outcome, failureKind }) => {
      const lastRun = lastRunOf(outcome, failureKind);
      expect(
        runHistoryEntries(record("acceptor", { lastRun }))[0].disclosure,
      ).toContain("Nothing was disclosed");
      expect(lastRunMayHaveSentPayload(record("acceptor", { lastRun }))).toBe(
        false,
      );
    },
  );
});

// The detail view's read-only run-schedule section: the cadence, where the
// recurrence stands at the instant read, and the states this runtime owes the
// operator accurately around it -- including whether an unattended run happens here
// at all, which is a different fact in an installed app and in an ordinary tab.
describe("scheduleView", () => {
  const NOW = Date.parse("2026-07-14T12:00:00.000Z");

  /** A daily cadence whose window opened an hour before NOW and closes two hours
   * after it, so NOW sits inside a window. */
  const daily: ManagedExchangeSchedule = {
    anchor: "2026-07-14T11:00:00.000Z",
    intervalDays: 1,
    windowSeconds: 10_800,
    nextWindow: "2026-07-14T11:00:00.000Z",
    consecutiveMisses: 0,
  };

  test("a record with no agreed schedule has no section at all", () => {
    // An attended-only exchange, which is what an operator who entered no cadence
    // has; the entry form beside this section is where one is set, so an empty
    // state here would duplicate it.
    expect(scheduleView(record("inviter"), true, false, NOW)).toBeUndefined();
  });

  test("the section names the cadence and where the recurrence stands", () => {
    const view = scheduleView(
      record("inviter", { schedule: daily }),
      true,
      false,
      NOW,
    );
    expect(view?.cadence).toBe(
      "A run window opens every day and stays open 3 hours.",
    );
    expect(view?.dueLine).toMatch(/^Run window open now, until /);
  });

  test("an ordinary tab's note promises no run while this browser is closed", () => {
    const view = scheduleView(
      record("inviter", { schedule: daily }),
      true,
      false,
      NOW,
    );
    expect(view?.attendanceNote).toMatch(
      /does not run this exchange on its own/i,
    );
  });

  test("an installed runtime's note says this app meets the windows itself", () => {
    // The runner starts only in an installed runtime, so the accurate copy differs
    // by which one the operator is looking at rather than hedging across both.
    const view = scheduleView(
      record("inviter", { schedule: daily }),
      true,
      true,
      NOW,
    );
    expect(view?.attendanceNote).toMatch(/installed/i);
    expect(view?.attendanceNote).toMatch(/nobody present/i);
  });

  test("holding a usable working folder raises no re-selection note", () => {
    expect(
      scheduleView(record("inviter", { schedule: daily }), true, false, NOW)
        ?.inputReselectionNote,
    ).toBeUndefined();
  });

  test("holding no working folder states that nothing can run with nobody present", () => {
    const view = scheduleView(
      record("inviter", { schedule: daily }),
      false,
      false,
      NOW,
    );
    expect(view?.inputReselectionNote).toMatch(/nobody present/i);
    // It points at both ways forward: choosing the folder, and running the
    // exchange with the operator there.
    expect(view?.inputReselectionNote).toMatch(/choose the folder/i);
    expect(view?.inputReselectionNote).toMatch(/run this exchange yourself/i);
  });

  test("an installed runtime holding no working folder still states the standing bar", () => {
    // The two readings compose rather than replacing each other: an installed app
    // meets the windows, and a record it cannot read the input for is one it
    // cannot meet them for.
    const view = scheduleView(
      record("inviter", { schedule: daily }),
      false,
      true,
      NOW,
    );
    expect(view?.attendanceNote).toMatch(/installed/i);
    expect(view?.inputReselectionNote).toMatch(/nobody present/i);
  });

  test("a lapsed stored secret keeps the schedule section standing", () => {
    // The lapse and the schedule compose: a re-invite recovers the secret and the
    // partnership goes on meeting at the cadence it agreed on, so the section states
    // where that cadence stands rather than disappearing with the secret.
    const lapsed = record("inviter", {
      schedule: daily,
      expires: "2026-07-01T00:00:00.000Z",
    });
    expect(managedExchangeLapsed(lapsed, NOW)).toBe(true);
    const view = scheduleView(lapsed, true, false, NOW);
    expect(view?.dueLine).toMatch(/^Run window open now, until /);
    expect(view?.cadence).toMatch(/^A run window opens every day/);
  });

  test("one miss raises no prompt; the second raises the coordination prompt", () => {
    const once = scheduleView(
      record("inviter", { schedule: { ...daily, consecutiveMisses: 1 } }),
      true,
      false,
      NOW,
    );
    expect(once?.coordination).toBeUndefined();

    const twice = scheduleView(
      {
        ...record("inviter"),
        ...repeatedMisses(daily, ["no-partner", "no-partner"]),
      },
      true,
      false,
      NOW,
    );
    expect(twice?.coordination?.misses).toBe(2);
    // Both checks, and no pause taken on the operator's behalf.
    expect(twice?.coordination?.prompt).toMatch(/partner/i);
    expect(twice?.coordination?.prompt).toMatch(/this device's clock/i);
    expect(twice?.coordination?.prompt).toMatch(/the schedule stands/i);
    // A run elsewhere leaves this copy's secret behind, which looks the same
    // over WebRTC.
    expect(twice?.coordination?.prompt).toContain(RAN_ELSEWHERE_IMPORT_REMEDY);
    const overSftp = scheduleView(
      {
        ...record("inviter", SFTP_RECORD_FIELDS),
        ...repeatedMisses(daily, ["no-partner", "no-partner"]),
      },
      true,
      false,
      NOW,
    );
    expect(overSftp?.coordination?.prompt).not.toContain(
      RAN_ELSEWHERE_IMPORT_REMEDY,
    );

    const asleep = scheduleView(
      {
        ...record("inviter"),
        ...repeatedMisses(daily, ["not-running", "not-running"]),
      },
      true,
      false,
      NOW,
    );
    expect(asleep?.coordination?.prompt).toMatch(
      /^2 scheduled runs were missed\. This app was not running for any of them\./,
    );
    expect(asleep?.coordination?.prompt).not.toMatch(/different windows/);
  });

  const succeededAt: ManagedExchangeLastRun = {
    at: "2026-07-13T11:30:00.000Z",
    outcome: "succeeded",
  };
  const lastRunMs = Date.parse(succeededAt.at);

  test("an input unchanged since the last successful run raises the note", () => {
    const view = scheduleView(
      record("inviter", { schedule: daily, lastRun: succeededAt }),
      true,
      false,
      NOW,
      lastRunMs - 3_600_000,
    );
    expect(view?.unchangedInputNote).toMatch(/link the same data again/);
  });

  test("an input refreshed since that run raises no note", () => {
    const view = scheduleView(
      record("inviter", { schedule: daily, lastRun: succeededAt }),
      true,
      false,
      NOW,
      lastRunMs + 3_600_000,
    );
    expect(view?.unchangedInputNote).toBeUndefined();
  });

  test("an input this browser could not read raises no note", () => {
    // A missing, unreadable, or ungranted file reaches the section with no
    // instant at all, and its own failure state is the run's to report.
    const view = scheduleView(
      record("inviter", { schedule: daily, lastRun: succeededAt }),
      true,
      false,
      NOW,
    );
    expect(view?.unchangedInputNote).toBeUndefined();
    expect(view?.dueLine).toMatch(/^Run window open now, until /);
  });

  test("a stale input raises the note without withdrawing anything beside it", () => {
    // Warn and guide, not a bar: the cadence, where the recurrence stands, and
    // what this runtime does with a schedule all stand unchanged beside it.
    const view = scheduleView(
      record("inviter", { schedule: daily, lastRun: succeededAt }),
      true,
      true,
      NOW,
      lastRunMs - 3_600_000,
    );
    expect(view?.unchangedInputNote).toBeDefined();
    expect(view?.cadence).toMatch(/^A run window opens every day/);
    expect(view?.dueLine).toMatch(/^Run window open now, until /);
    expect(view?.attendanceNote).toMatch(/installed/i);
  });

  describe("a secret that expires before a run renews it", () => {
    const upcoming: ManagedExchangeSchedule = {
      ...daily,
      anchor: "2026-07-16T11:00:00.000Z",
      nextWindow: "2026-07-16T11:00:00.000Z",
      intervalDays: 7,
    };
    const expires = "2026-07-15T12:00:00.000Z";
    const warning = (
      fields: Parameters<typeof scheduleView>[0],
    ): { title: string; message: string } | undefined =>
      scheduleView(fields, true, false, NOW)?.secretExpiryWarning;
    const stored = record("inviter", { schedule: upcoming });

    test("the cadence past the limit wins over the next window past the expiry", () => {
      expect(warning({ ...stored, expires, tokenMaxAgeDays: 7 })).toMatchObject(
        {
          title: SECRET_EXPIRES_BETWEEN_RUNS_TITLE,
          message: expect.stringContaining("must run within 7 days"),
        },
      );
    });

    test("a cadence inside the limit leaves the next window's", () => {
      expect(warning({ ...stored, expires, tokenMaxAgeDays: 8 })).toMatchObject(
        {
          title: SECRET_EXPIRES_BEFORE_NEXT_RUN_TITLE,
          message: expect.stringContaining("the next run window opens"),
        },
      );
    });

    test("no window ahead, or an expiry after it, warns of nothing", () => {
      expect(
        warning({ ...stored, schedule: daily, expires, tokenMaxAgeDays: 8 }),
      ).toBeUndefined();
      expect(
        warning({ ...stored, expires: "2026-07-17T12:00:00.000Z" }),
      ).toBeUndefined();
      expect(warning(stored)).toBeUndefined();
    });
  });
});

describe("runHistoryEntries lists the runs the record keeps", () => {
  test("lists each kept run newest first, naming the failure kind it recorded", () => {
    const recentRuns: Array<ManagedExchangeLastRun> = [
      { at: "2026-07-03T09:00:00.000Z", outcome: "missed" },
      {
        at: "2026-07-02T09:00:00.000Z",
        outcome: "failed",
        failureKind: "input",
      },
      { at: "2026-07-01T09:00:00.000Z", outcome: "succeeded" },
    ];
    const entries = runHistoryEntries(
      parseManagedExchangeRecord({
        ...record("inviter"),
        lastRun: recentRuns[0],
        recentRuns,
      }),
    );
    expect(entries.map((entry) => entry.at)).toEqual(
      recentRuns.map((run) => run.at),
    );
    expect(entries.map((entry) => entry.outcome)).toEqual([
      "Partner did not arrive",
      "Failed",
      "Succeeded",
    ]);
    expect(entries.map((entry) => entry.failure)).toEqual([
      undefined,
      "your input file could not be used; check that it is a CSV file and, if this exchange has a folder, that this app can open it",
      undefined,
    ]);
  });

  test("a window that passed while the app was closed says so, and that no run was started", () => {
    const recentRuns: Array<ManagedExchangeLastRun> = [
      {
        at: "2026-07-03T09:00:00.000Z",
        outcome: "missed",
        appNotRunning: true,
      },
      { at: "2026-07-02T09:00:00.000Z", outcome: "missed" },
    ];
    const [closed, missed] = runHistoryEntries(
      parseManagedExchangeRecord({
        ...record("inviter"),
        lastRun: recentRuns[0],
        recentRuns,
      }),
    );
    expect(closed.outcome).toBe("This app was not running during this window");
    expect(closed.disclosure).toContain("no run was started");
    expect(missed.outcome).toBe("Partner did not arrive");
    expect(missed.disclosure).not.toContain("no run was started");
  });

  test("names the size limit on the input failure that was over it, a missing file, and neither with no marker", () => {
    const recentRuns: Array<ManagedExchangeLastRun> = [
      {
        at: "2026-07-02T09:00:00.000Z",
        outcome: "failed",
        failureKind: "input",
        oversizedInput: true,
      },
      {
        at: "2026-07-01T10:00:00.000Z",
        outcome: "failed",
        failureKind: "input",
        missingInput: true,
      },
      {
        at: "2026-07-01T09:00:00.000Z",
        outcome: "failed",
        failureKind: "input",
      },
    ];
    const entries = runHistoryEntries(
      parseManagedExchangeRecord({
        ...record("inviter"),
        lastRun: recentRuns[0],
        recentRuns,
      }),
    );
    expect(entries.map((entry) => entry.failure)).toEqual([
      "your input file is larger than the 200 MB maximum",
      "there was no input.csv in this exchange's folder",
      "your input file could not be used; check that it is a CSV file and, if this exchange has a folder, that this app can open it",
    ]);
  });

  test("states a failed SFTP sign-in and an unusable key, each with its step", () => {
    const recentRuns: Array<ManagedExchangeLastRun> = [
      {
        at: "2026-07-02T09:00:00.000Z",
        outcome: "failed",
        failureKind: "sftp-sign-in",
      },
      {
        at: "2026-07-01T09:00:00.000Z",
        outcome: "failed",
        failureKind: "sftp-sign-in-key-unusable",
      },
      {
        at: "2026-06-30T09:00:00.000Z",
        outcome: "failed",
        failureKind: "sftp-sign-in-missing",
      },
    ];
    const entries = runHistoryEntries(
      parseManagedExchangeRecord({
        ...record("inviter"),
        lastRun: recentRuns[0],
        recentRuns,
      }),
    );
    expect(entries.map((entry) => entry.failure)).toEqual([
      "the sign-in to the SFTP server did not succeed; check the key or " +
        "password, and if it is wrong or this keeps happening, replace it " +
        "under SFTP sign-in or ask the server's administrator",
      "this browser could not sign with the exchange's SFTP sign-in key; " +
        "replace it under SFTP sign-in",
      "the run had no key or password it could use for the SFTP server; " +
        "give one under SFTP sign-in",
    ]);
    for (const entry of entries)
      expect(entry.disclosure).toMatch(/^Nothing was disclosed/);
  });

  test("states a changed SFTP server key, and rules a send out only at the run's first connection", () => {
    for (const acceptedBefore of [false, true]) {
      const lastRun = rerunFailureLastRun(
        changedHostKeyError(acceptedBefore),
        Date.parse("2026-07-02T09:00:00.000Z"),
        false,
        false,
      );
      const stored = parseManagedExchangeRecord({
        ...record("inviter"),
        lastRun,
      });
      const [entry] = runHistoryEntries(stored);
      expect(entry.failure).toBe(
        "the SFTP server presented a fingerprint other than the one saved " +
          "with this exchange",
      );
      if (acceptedBefore)
        expect(entry.disclosure).toContain(DELIVERY_NOT_RECORDED);
      else expect(entry.disclosure).toMatch(/^Nothing was disclosed/);
      expect(lastRunMayHaveSentPayload(stored)).toBe(acceptedBefore);
    }
  });

  test("states a refused SFTP connection and the step, and not on a transport failure", () => {
    const recentRuns: Array<ManagedExchangeLastRun> = [
      {
        at: "2026-07-02T09:00:00.000Z",
        outcome: "failed",
        failureKind: "sftp-connections-refused",
      },
      {
        at: "2026-07-01T09:00:00.000Z",
        outcome: "failed",
        failureKind: "transport",
      },
    ];
    const [refused, transport] = runHistoryEntries(
      parseManagedExchangeRecord({
        ...record("inviter"),
        lastRun: recentRuns[0],
        recentRuns,
      }),
    );
    expect(refused.failure).toBe(
      "the SFTP server was refusing connections from the SFTP relay's address " +
        "for a short time",
    );
    expect(refused.failureDetail).toBeUndefined();
    expect(refused.disclosure).toContain("Nothing was disclosed");
    expect(transport.failure).toBe("the connection failed");
  });

  test("states networks that let no direct connection open, and what each run's relay needs", () => {
    const recentRuns: Array<ManagedExchangeLastRun> = [
      {
        at: "2026-07-03T09:00:00.000Z",
        outcome: "failed",
        failureKind: "no-direct-connection",
        noDirectConnectionRelay: "turn",
      },
      {
        at: "2026-07-02T09:00:00.000Z",
        outcome: "failed",
        failureKind: "no-direct-connection",
        noDirectConnectionRelay: "none",
        defaultRelayOff: true,
      },
      {
        at: "2026-07-01T09:00:00.000Z",
        outcome: "failed",
        failureKind: "transport",
        defaultRelayOff: true,
      },
    ];
    const entries = runHistoryEntries(
      parseManagedExchangeRecord({
        ...record("inviter"),
        lastRun: recentRuns[0],
        recentRuns,
      }),
    );
    expect(entries.map(({ failure }) => failure)).toEqual([
      "your networks did not allow a direct connection; check your relay's " +
        "address under Connection settings or set another",
      "your networks did not allow a direct connection; turn on " +
        `"${DEFAULT_RELAY_SWITCH_LABEL}" under Connection settings`,
      `the connection failed; turn on "${DEFAULT_RELAY_SWITCH_LABEL}" under ` +
        "Connection settings",
    ]);
  });

  test("gives a TURN key failure stored without its reason one line for all of them", () => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "failed",
      failureKind: "turn-provider-credential",
    };
    const [entry] = runHistoryEntries(record("inviter", { lastRun }));
    expect(entry.failure).toBe(
      "the TURN key's API token was not saved in this browser or was refused",
    );
    expect(entry.failureDetail).toBeUndefined();
  });

  test.each([
    { failureKind: "auth", failure: /authenticate your partner/ },
    { failureKind: "transport", failure: /connection failed/ },
    { failureKind: "storage", failure: /new secret could not be saved/ },
    { failureKind: "custody-unreadable", failure: /stored copy/ },
    { failureKind: "terms-shortfall", failure: /every agreed key/ },
    { failureKind: "too-large", failure: /too large to send/ },
    { failureKind: "partner-set-too-large", failure: /partner's set/ },
    { failureKind: "partner-refused-set", failure: /refused to send/ },
    { failureKind: "terms-change", failure: /terms and yours differ/ },
    { failureKind: "cancelled", failure: /you stopped the run/ },
  ] as const)("names a $failureKind failure", ({ failureKind, failure }) => {
    const lastRun: ManagedExchangeLastRun = {
      at: "2026-07-01T09:00:00.000Z",
      outcome: "failed",
      failureKind,
    };
    expect(
      runHistoryEntries(record("inviter", { lastRun }))[0].failure,
    ).toMatch(failure);
  });
});

describe("scheduleView's copy for the partner", () => {
  const NOW = Date.parse("2026-07-14T12:00:00.000Z");
  const weekly: ManagedExchangeSchedule = {
    anchor: "2026-07-07T14:30:00.000Z",
    intervalDays: 7,
    windowSeconds: 10_800,
    nextWindow: "2026-07-14T14:30:00.000Z",
    consecutiveMisses: 0,
  };

  test("states the next window in UTC, the repeat and the length, and what to have running", () => {
    const view = scheduleView(
      record("inviter", { schedule: weekly }),
      true,
      false,
      NOW,
    );
    expect(view?.partnerText).toBe(
      [
        "Schedule for our recurring Alcove exchange",
        "",
        "Next run window opens: 2026-07-14 14:30 UTC",
        "Repeats: every 7 days",
        "Each window stays open: 3 hours",
        "",
        "Enter that window as your first, on your own clock, with the same repeat and length. During each window, have your side running: the installed Alcove app with this exchange and its folder chosen, or a scheduled alcove exchange run that starts in the window.",
      ].join("\n"),
    );
  });

  test("names the window after the one open now, with seconds where the anchor has them", () => {
    const view = scheduleView(
      record("inviter", {
        schedule: {
          ...weekly,
          anchor: "2026-07-14T11:00:05.000Z",
          intervalDays: 1,
        },
      }),
      true,
      false,
      NOW,
    );
    expect(view?.partnerText).toContain(
      "Next run window opens: 2026-07-15 11:00:05 UTC",
    );
    expect(view?.partnerText).toContain("Repeats: every day");
  });

  test("holds no secret, label, or connection detail", () => {
    const stored = record("inviter", { schedule: weekly });
    const text = scheduleView(stored, true, false, NOW)?.partnerText ?? "";
    expect(text).not.toContain(stored.sharedSecret ?? "unreachable");
    expect(text).not.toContain(stored.label);
    expect(text).not.toContain(webrtcLocator.host);
  });
});

describe("relayRegistrationOffered", () => {
  const stored = record("inviter");

  test("is withheld where the exchange has no relay of its own and nothing enrolled", () => {
    expect(relayRegistrationOffered(stored)).toBe(false);
  });

  test("is withheld where the exchange's own relay names only STUN", () => {
    expect(
      relayRegistrationOffered({
        ...stored,
        ownRelay: { turn: [], stun: ["stun:stun.example.org:3478"] },
      }),
    ).toBe(false);
  });

  test("is offered where the exchange's own relay names a TURN url", () => {
    expect(
      relayRegistrationOffered({
        ...stored,
        ownRelay: { turn: ["turn:relay.example.org:3478"], stun: [] },
      }),
    ).toBe(true);
  });

  test("stays offered for an enrolled or pending exchange with no relay set", () => {
    expect(
      relayRegistrationOffered({
        relayRegistrar: {
          url: "https://relay.example.org:8443",
          exchangeId: "riverbend-q3",
        },
      }),
    ).toBe(true);
    expect(
      relayRegistrationOffered({
        relayRegistrationPendingSince: "2026-07-01T09:00:00.000Z",
      }),
    ).toBe(true);
  });
});

describe("heldAppUpdateLine", () => {
  const HELD_AT = "2026-07-14T09:00:00.000Z";

  test("is absent where the last scheduled run started on the current code", () => {
    expect(heldAppUpdateLine({ heldAppUpdate: { kind: "none" } })).toBe(
      undefined,
    );
  });

  test.each<[ManagedHeldAppUpdate["holders"], string]>([
    [["run"], "an exchange was running"],
    [["file"], "a page had an invitation or a file open"],
    [
      ["results"],
      "a run's outcome was on screen or its files were not downloaded",
    ],
    [["edits"], "a change was not saved"],
    [
      ["run", "results", "edits"],
      "an exchange was running, a run's outcome was on screen or its files were not downloaded, and a change was not saved",
    ],
  ])("states what held the update for %j", (holders, reasons) => {
    expect(
      heldAppUpdateLine({
        heldAppUpdate: { kind: "held", at: HELD_AT, holders },
      }),
    ).toBe(
      `The scheduled run on ${dateTimeLabel(new Date(HELD_AT))} used an ` +
        `earlier version of Alcove because ${reasons}. Alcove updates before ` +
        "a later run once nothing holds it back.",
    );
  });
});

describe("defaultRelayRefusalLine", () => {
  const REFUSED_AT = "2026-07-14T09:00:00.000Z";

  test("is absent where the last scheduled run enrolled or did not try", () => {
    expect(
      defaultRelayRefusalLine({ defaultRelayRefusal: { kind: "none" } }),
    ).toBe(undefined);
  });

  test("states the cause and when the relay server said to try again", () => {
    expect(
      defaultRelayRefusalLine({
        defaultRelayRefusal: {
          kind: "refused",
          at: REFUSED_AT,
          cause: "address-cap",
          retryAfterSeconds: 1800,
        },
      }),
    ).toBe(
      `The scheduled run on ${dateTimeLabel(new Date(REFUSED_AT))} ` +
        "went ahead without the site's relay server. Too many exchanges from " +
        "your network are already set up on it. It said to try again after " +
        `${dateTimeLabel(new Date("2026-07-14T09:30:00.000Z"))}. Later runs ` +
        "try it again.",
    );
  });

  test.each(DEFAULT_RELAY_REFUSAL_CAUSES)(
    "states the %s cause in the app's own sentence, with no wait where none was given",
    (cause) => {
      expect(
        defaultRelayRefusalLine({
          defaultRelayRefusal: { kind: "refused", at: REFUSED_AT, cause },
        }),
      ).toBe(
        `The scheduled run on ${dateTimeLabel(new Date(REFUSED_AT))} ` +
          "went ahead without the site's relay server. " +
          `${defaultRelayRefusalReason({ cause })} Later runs try it again.`,
      );
    },
  );
});
