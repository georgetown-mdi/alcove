import { describe, expect, test } from "vitest";

import {
  SFTP_PRIVATE_KEY_PLACEHOLDER,
  composeManagedCronExport,
} from "@psi/managed/managedCronExport";
import {
  encodeManagedExchangeArtifact,
  importManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import {
  managedRunHold,
  managedScheduledRunHold,
} from "@psi/managed/managedRunHold";
import {
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { runHoldRowLine, runHoldTitle } from "@psi/managed/managedRunHoldLine";
import { CHECK_SERVER_KEY_LABEL } from "@psi/managed/managedFailureCopy";
import { applyManagedExchangeHostKeyPin } from "@psi/managed/managedRecordConnection";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { readManagedCommandLinePairImport } from "@psi/managed/managedCommandLineImport";
import { runHoldMessage } from "@recurring/managedRunHoldModel";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { HELD_RECORD_CASES, heldRecordFields } from "../../utils/heldRecords";
import { SFTP_RECORD_FIELDS } from "../../utils/sftpNoShow";
import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { HeldSftpField } from "@psi/managed/managedRunHold";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

// What holds a saved exchange's runs, what its page and its row say about it,
// that a backup of a held exchange restores held, and that the correction the
// page names lifts the hold.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");

/** The text of `stored`'s backup file. */
function backupText(stored: ManagedExchangeRecord): string {
  return serializeManagedExchangeArtifact(
    encodeManagedExchangeArtifact(runnableManagedExchangeOrRefuse(stored)),
  );
}

/** `stored` exported for the command line, its alcove.yaml corrected by
 * replacing `from` with `to`, and both files imported. */
function correctedInTheFile(
  stored: ManagedExchangeRecord,
  from: string,
  to: string,
): ManagedExchangeRecord {
  const files = composeManagedCronExport(
    runnableManagedExchangeOrRefuse(stored),
  );
  expect(files.config.text).toContain(from);
  const placeholder = files.config.text.includes(SFTP_PRIVATE_KEY_PLACEHOLDER);
  const hold = managedRunHold(stored);
  expect(hold !== undefined && runHoldMessage(hold, stored)).toEqual(
    placeholder
      ? expect.stringContaining(SFTP_PRIVATE_KEY_PLACEHOLDER)
      : expect.not.stringContaining(SFTP_PRIVATE_KEY_PLACEHOLDER),
  );
  return readManagedCommandLinePairImport(
    files.config.text
      .replace(from, to)
      .replace(SFTP_PRIVATE_KEY_PLACEHOLDER, '"@/keys/id_alcove"'),
    files.key.text,
    undefined,
    { relayUrl: "wss://relay.example.org/sftp", side: "inviter" },
  ).record;
}

describe.each(HELD_RECORD_CASES)("$kind", ({ fields, names, remedy }) => {
  test("opens and holds the runs, and the page names the setting and the fix", () => {
    const hold = managedRunHold(parseManagedExchangeRecord(record(fields)));

    if (hold === undefined) throw new Error("nothing held the runs");
    expect(runHoldTitle(hold)).toMatch(/^Runs are held until /);
    const message = runHoldMessage(hold, record(fields));
    expect(message).toContain(names.page);
    expect(message).toContain(remedy);
    expect(message).toContain(
      "This exchange does not run, on its schedule or from this page, until",
    );
    expect(message).not.toMatch(/\.\.|undefined/);
  });

  test("the row names the setting and where to fix it", () => {
    const line = savedExchangeRow(record(fields), undefined, NOW).runHoldLine;

    expect(line).toContain(`${names.row} cannot be used.`);
    expect(line).not.toMatch(/example\.org|:\/\/|99999|site\/one|substring/);
    expect(line).toMatch(
      /Correct (it|this) under Connection settings on the exchange's page\.$|Set up this exchange again\.$|Ask your partner for a new invitation, and accept it\.$|Open the exchange to see how to correct it\.$/,
    );
  });
});

describe("a backup of a held exchange", () => {
  test.each(HELD_RECORD_CASES)(
    "restores with the same hold over $kind",
    ({ fields }) => {
      const stored = parseManagedExchangeRecord(record(fields));

      const restored = importManagedExchangeArtifact(backupText(stored)).record;

      expect(managedRunHold(stored)).toBeDefined();
      expect(managedRunHold(restored)).toEqual(managedRunHold(stored));
      expect(restored.exchangeFile).toMatchObject(stored.exchangeFile);
      expect(restored.sharedSecret).toBe(stored.sharedSecret);
    },
  );
});

describe("what the notice says the command-line files leave out", () => {
  const held = heldRecordFields("a standardization step");

  test("names only what the exchange has", () => {
    const stored = record({
      ...held,
      label: "Riverbend quarterly",
      ownRelay: {
        turn: ["turns:relay.example.org:443"],
        stun: ["stun:stun.example.org:3478"],
      },
      defaultRelayOn: true,
    });
    const hold = managedRunHold(stored);

    expect(hold !== undefined && runHoldMessage(hold, stored)).toContain(
      "to note first and set again after the import: its label, its use of " +
        "this site's relay server. Or set up",
    );
  });

  test("says nothing where the exchange has none of it", () => {
    const stored = record({ ...held, label: "" });
    const hold = managedRunHold(stored);

    expect(hold !== undefined && runHoldMessage(hold, stored)).toContain(
      "alcove.yaml and alcove.key together. Or set up this exchange again",
    );
  });

  test("says an exchange over SFTP asks for its sign-in again", () => {
    const stored = record(heldRecordFields("the SFTP peer id"));
    const hold = managedRunHold(stored);

    expect(hold !== undefined && runHoldMessage(hold, stored)).toContain(
      "Then give your SFTP private key file or password again on its page.",
    );
  });

  const siteTurn = "turns:turn.site.example.org:443?transport=tcp";
  const siteWebsocket = "wss://relay.site.example.org/";
  const siteRegistrar = "https://registrar.site.example.org";
  const siteRelay = () => ({
    kind: "opt-in" as const,
    relay: {
      turnUrl: siteTurn,
      websocketUrl: siteWebsocket,
      registrarUrl: siteRegistrar,
    },
  });
  const atSite = {
    ...held,
    label: "",
    ownRelay: { turn: [siteTurn], stun: [], websocket: siteWebsocket },
  };

  test("names the exchange's own urls of this site's relay that the export leaves out", () => {
    const stored = record(atSite);
    const hold = managedRunHold(stored);
    const files = composeManagedCronExport(
      runnableManagedExchangeOrRefuse(stored),
      siteRelay,
    );

    expect(files.config.text).not.toContain(siteTurn);
    expect(files.config.text).not.toContain(siteWebsocket);
    expect(
      hold !== undefined && runHoldMessage(hold, stored, siteRelay),
    ).toContain(
      "to note first and set again after the import: its TURN server url for " +
        "this site's relay server, its WebSocket relay url for this site's " +
        "relay server. Or set up",
    );
  });

  test("names none of them where the export writes them", () => {
    const stored = record({
      ...atSite,
      relayRegistrar: { url: siteRegistrar, exchangeId: "riverbend-q3" },
    });
    const hold = managedRunHold(stored);

    expect(
      hold !== undefined && runHoldMessage(hold, stored, siteRelay),
    ).toContain("alcove.yaml and alcove.key together. Or set up");
  });

  test("agrees with what the import of the files starts without", () => {
    const ownRelay = {
      turn: ["turns:relay.example.org:443"],
      stun: ["stun:stun.example.org:3478"],
      websocket: "wss://relay.example.org/relay",
    };
    const stored = record({
      ...held,
      ownRelay,
      defaultRelayOn: true,
      schedule: {
        anchor: "2026-01-06T14:00:00.000Z",
        intervalDays: 7,
        windowSeconds: 10_800,
        nextWindow: "2026-01-13T14:00:00.000Z",
        consecutiveMisses: 0,
      },
    });

    const imported = correctedInTheFile(stored, "start: 0", "start: 1");

    expect(imported).toMatchObject({ label: "" });
    for (const field of ["schedule", "defaultRelayOn"] as const)
      expect(imported[field]).toBeUndefined();
    expect(imported.ownRelay).toEqual(ownRelay);
  });
});

describe("a step with several settings no run can use", () => {
  test("is named once in the row", () => {
    const { exchangeFile } = record();
    const stored = record({
      exchangeFile: {
        ...exchangeFile,
        standardization: [
          {
            output: "last_name",
            input: "last_name",
            steps: [
              {
                function: "parse_date",
                params: { inputFormat: "qq", outputFormat: "zz" },
              },
            ],
          },
        ],
      },
    });

    expect(savedExchangeRow(stored, undefined, NOW).runHoldLine).toBe(
      'Runs are held: standardization, step 1 for "last_name" cannot be used. Open the exchange to see how to correct it.',
    );
  });
});

describe("a private key block typed as a name", () => {
  test("is shown on neither the page nor the row", () => {
    const { exchangeFile } = record();
    const marker = (edge: string) => `-----${edge} OPENSSH PRIVATE KEY-----`;
    const stored = record({
      exchangeFile: {
        ...exchangeFile,
        standardization: [
          {
            output: `${marker("BEGIN")}\nb3BlbnNzaC1rZXk\n${marker("END")}`,
            input: "last_name",
          },
        ],
      },
    });
    const hold = managedRunHold(stored);
    if (hold === undefined) throw new Error("nothing held the runs");

    for (const shown of [runHoldMessage(hold, stored), runHoldRowLine(hold)]) {
      expect(shown).toContain("standardization, the output");
      expect(shown).not.toContain("b3BlbnNzaC1rZXk");
    }
  });
});

describe("a private key marker with no end, typed as a name", () => {
  test("leaves the page the explanation of the problem", () => {
    const { exchangeFile } = record();
    const stored = record({
      exchangeFile: {
        ...exchangeFile,
        standardization: [
          {
            output: "-----BEGIN OPENSSH PRIVATE KEY-----b3BlbnNzaC1rZXk",
            input: "last_name",
            steps: [{ function: "substring", params: { start: 0, length: 3 } }],
          },
        ],
      },
    });
    const hold = managedRunHold(stored);
    if (hold?.setting !== "configuration")
      throw new Error("no setting of the file held the runs");
    const step = hold.settings.find(({ path }) => path.includes("steps"));
    if (step === undefined) throw new Error("the step held no runs");

    const shown = runHoldMessage(hold, stored);

    expect(shown).toContain(`[redacted private key]: ${step.message}`);
    expect(shown).not.toContain("b3BlbnNzaC1rZXk");
  });
});

describe("a corrected setting", () => {
  test.each([
    [
      "a url in the exchange's own relay",
      "a url in its own relay",
      { ownRelay: { turn: ["turns:relay.example.org:443"], stun: [] } },
    ],
    [
      "a port in the exchange's own relay",
      "a port in its own relay",
      { ownRelay: { turn: [], stun: ["stun:stun.example.org:3478"] } },
    ],
    [
      "the coordination server",
      "the coordination server of the inviting party",
      { signalingServer: { host: "signaling.example.org", path: "/api/" } },
    ],
    [
      "the SFTP server",
      "the SFTP host",
      { sftpSettings: { host: "sftp.example.org" } },
    ],
    [
      "the SFTP username",
      "the SFTP username",
      { sftpSettings: { username: "riverbend" } },
    ],
    [
      "the SFTP folder",
      "the SFTP folder",
      { sftpSettings: { path: "/exchange" } },
    ],
  ])("%s, saved under Connection settings, lifts the hold", (_, kind, edit) => {
    const held = record(heldRecordFields(kind));
    expect(managedRunHold(held)).toBeDefined();

    const corrected = applyManagedExchangeLocalEdits(held, edit);

    expect(managedRunHold(corrected)).toBeUndefined();
    expect(
      savedExchangeRow(corrected, undefined, NOW).runHoldLine,
    ).toBeUndefined();
  });

  test.each([
    ["a standardization step", "start: 0", "start: 1"],
    ["the SFTP peer id", "site/one", "site-one"],
  ])(
    "%s, corrected in the exported alcove.yaml and imported, lifts the hold",
    (kind, from, to) => {
      const held = record(heldRecordFields(kind));
      expect(managedRunHold(held)).toBeDefined();

      const corrected = correctedInTheFile(held, from, to);

      expect(managedRunHold(corrected)).toBeUndefined();
      expect(corrected.sharedSecret).toBe(held.sharedSecret);
    },
  );
});

describe("several SFTP settings no run can use", () => {
  test.each<[ReadonlyArray<HeldSftpField>, string]>([
    [["path", "username"], "the SFTP folder and the SFTP username"],
    [
      ["host", "path", "username"],
      "the SFTP server address, the SFTP folder, and the SFTP username",
    ],
  ])("are named together: %j", (fields, names) => {
    const hold = { setting: "sftp-connection", fields: [...fields] } as const;
    expect(runHoldMessage(hold, record())).toBe(
      `Under Connection settings, ${names} cannot be used. This exchange does ` +
        "not run, on its schedule or from this page, until you correct this " +
        "there and save.",
    );
    expect(runHoldRowLine(hold)).toBe(
      `Runs are held: ${names} cannot be used. Correct this under Connection ` +
        "settings on the exchange's page.",
    );
  });
});

describe("an SFTP server with no confirmed key", () => {
  const schedule = {
    anchor: "2026-01-06T14:00:00.000Z",
    intervalDays: 7,
    windowSeconds: 10_800,
    nextWindow: "2026-01-13T14:00:00.000Z",
    consecutiveMisses: 0,
  };
  const moved = (fields: Partial<ManagedExchangeRecord> = {}) =>
    applyManagedExchangeLocalEdits(
      record({ ...SFTP_RECORD_FIELDS, ...fields }),
      { sftpSettings: { host: "sftp.example.net" } },
    );

  test("holds the scheduled runs alone, and says where to check it", () => {
    const stored = moved({ schedule });
    const hold = managedScheduledRunHold(stored);

    expect(managedRunHold(stored)).toBeUndefined();
    expect(hold).toEqual({ setting: "sftp-server-key" });
    if (hold === undefined) return;
    expect(runHoldTitle(hold)).toBe(
      "Scheduled runs are held until you trust the SFTP server's fingerprint",
    );
    expect(runHoldMessage(hold, stored)).toBe(
      `Under Connection settings on this page, choose ${CHECK_SERVER_KEY_LABEL}.`,
    );
    expect(savedExchangeRow(stored, undefined, NOW).runHoldLine).toBe(
      "Scheduled runs are held until you trust the SFTP server's fingerprint. Check it under Connection settings on the exchange's page.",
    );
  });

  test("holds nothing without a schedule, or once the key is confirmed", () => {
    expect(managedScheduledRunHold(moved())).toBeUndefined();
    const confirmed = applyManagedExchangeHostKeyPin(
      moved({ schedule }),
      `SHA256:${"C".repeat(42)}A`,
      { host: "sftp.example.net" },
    );
    expect(confirmed && managedScheduledRunHold(confirmed)).toBeUndefined();
    expect(confirmed).toBeDefined();
  });

  test("gives way to a setting no run can use", () => {
    expect(
      managedScheduledRunHold(
        record({ ...heldRecordFields("the SFTP username"), schedule }),
      ),
    ).toEqual({ setting: "sftp-connection", fields: ["username"] });
  });
});

describe("a setting that does not hold the runs", () => {
  test("a record with none is not held", () => {
    expect(managedRunHold(record())).toBeUndefined();
    expect(managedRunHold(record(SFTP_RECORD_FIELDS))).toBeUndefined();
  });

  test.each([
    ["webrtc", {}, { note: "@" }],
    ["sftp", SFTP_RECORD_FIELDS, { algorithms: { cipher: ["@"] } }],
    ["sftp", SFTP_RECORD_FIELDS, { keepaliveInterval: "often" }],
  ])(
    "a provider option over %s, which no run here uses",
    (channel, fields, providerOptions) => {
      const { exchangeFile } = record(fields);
      const { connection } = exchangeFile;
      expect(connection.channel).toBe(channel);
      if (connection.channel === "filedrop")
        throw new Error("no exchange here runs over a shared folder");
      expect(
        managedRunHold(
          record({
            ...fields,
            exchangeFile: {
              ...exchangeFile,
              connection: { ...connection, providerOptions },
            },
          }),
        ),
      ).toBeUndefined();
    },
  );

  test("a step of the linkage terms", () => {
    const { exchangeFile } = record();
    const step = { function: "no_such_function" };
    const [key, ...keys] = exchangeFile.linkageTerms.linkageKeys;
    const [element, ...elements] = key.elements;
    const stored = record({
      exchangeFile: {
        ...exchangeFile,
        linkageTerms: {
          ...exchangeFile.linkageTerms,
          linkageKeys: [
            {
              ...key,
              elements: [{ ...element, transform: [step] }, ...elements],
            },
            ...keys,
          ],
        },
      },
    });

    expect(managedRunHold(parseManagedExchangeRecord(stored))).toBeUndefined();
  });

  test("a port in the relay the partner's invitation named", () => {
    const { exchangeFile } = record();
    const stored = record({
      side: "acceptor",
      exchangeFile: {
        ...exchangeFile,
        connection: {
          ...exchangeFile.connection,
          invitationRelay: { turn: ["turn:relay.example.org:99999"] },
        },
      } as ExchangeSpec,
    });

    expect(managedRunHold(parseManagedExchangeRecord(stored))).toBeUndefined();
  });

  test("an sftp credential or provisioning call, which a run here does not read", () => {
    const { exchangeFile, sftpRelayUrl } = SFTP_RECORD_FIELDS;
    const { connection } = exchangeFile;
    if (connection.channel !== "sftp") throw new Error("the fixture is sftp");
    const stored = record({
      sftpRelayUrl,
      exchangeFile: {
        ...exchangeFile,
        connection: {
          ...connection,
          server: {
            ...connection.server,
            password: "@",
            provision: { host: "wake.example.org/x", auth: { bearer: "@" } },
          },
        },
      },
    });

    expect(managedRunHold(stored)).toBeUndefined();
  });

  test("a configuration-only record states no hold in its row", () => {
    const { sharedSecret: _secret, ...configuration } = record(
      heldRecordFields("a standardization step"),
    );

    expect(
      savedExchangeRow(configuration, undefined, NOW).runHoldLine,
    ).toBeUndefined();
  });
});
