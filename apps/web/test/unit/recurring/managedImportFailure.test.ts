import { describe, expect, test } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { readManagedCommandLineConfiguration } from "@psi/managed/managedCommandLineImport";

import {
  ALREADY_HELD_IMPORT_TITLE,
  CHOSEN_COPY_IMPORT_TITLE,
  IMPORT_FAILURE_TITLE,
  LIVE_COPY_IMPORT_CONFIRM,
  UNREADABLE_IMPORT_REASON,
  UNRECOGNIZED_IMPORT_REASON,
  alreadyHeldBackupImportReason,
  alreadyHeldImportReason,
  chosenCopyImportReason,
  importFailureAlert,
  importFailureReason,
  liveCopyImportReason,
  liveCopyKeepLabel,
  liveCopyReplaceLabel,
  pairImportFailureAlert,
  storedCopyImportReason,
  storedCopyTakeLabel,
} from "@recurring/managedImportFailure";
import {
  ManagedImportAlreadyHeldError,
  ManagedImportChosenCopyError,
} from "@psi/managed/managedExchangeImport";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  encodeManagedExchangeArtifact,
  importManagedExchangeArtifact,
  serializeManagedExchangeArtifact,
} from "@psi/managed/managedExchangeArtifact";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { SFTP_RECORD_FIELDS } from "../../utils/sftpNoShow";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { ManagedStoredCopy } from "@psi/managed/managedPairRecognition";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { WebRTCConnectionConfig } from "@alcove/connection-settings/connection";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

/** A record built from `fields` and narrowed to the runnable shape: every fixture
 * here is built with a shared secret, and the export paths take the record type
 * that holds one. */
function runnableRecord(
  fields: NewManagedExchange,
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(buildManagedExchangeRecord(fields));
}

// What the import affordance says about a file it will not take. The copy is
// driven from real rejections rather than a hand-made error, so a route that
// stops being a schema failure fails this test rather than quietly showing the
// operator the wrong remedy.

const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 3000,
  path: "/api/",
};

/** A valid artifact as the loose document a newer build's extra markers are
 * added to. */
function artifactDocument(): Record<string, unknown> {
  const record = runnableRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: webrtcLocator,
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  return encodeManagedExchangeArtifact(record) as unknown as Record<
    string,
    unknown
  >;
}

function serialize(document: Record<string, unknown>): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** A hand-written command-line configuration, as the file on disk holds it: the
 * document this app composes plus the `role` the CLI reads. Loosely typed, since
 * what it is here for is being edited off the schema. */
function configurationDocument(): Record<string, unknown> & {
  connection: WebRTCConnectionConfig;
} {
  const composed = composeManagedExchangeFile({
    connection: webrtcLocator,
    linkageTerms: getDefaultLinkageTerms("County Health Dept"),
  });
  const connection = composed.connection as WebRTCConnectionConfig;
  return { ...composed, connection: { ...connection, role: "acceptor" } };
}

/** The reason the affordance shows for a command-line configuration it refuses. */
function reasonForImportingConfiguration(
  document: Record<string, unknown>,
): string {
  try {
    readManagedCommandLineConfiguration(stringifyYaml(snakeizeKeys(document)));
  } catch (error) {
    return importFailureReason(error);
  }
  throw new Error("the import was expected to refuse this configuration");
}

/** The reason the affordance shows for bytes the import refuses. */
function reasonForImporting(source: string): string {
  try {
    importManagedExchangeArtifact(source);
  } catch (error) {
    return importFailureReason(error);
  }
  throw new Error("the import was expected to refuse these bytes");
}

describe("a backup file the artifact schema rejects", () => {
  test("names a newer version as a cause, with both ways past it", () => {
    const document = artifactDocument();
    document.local = {
      ...(document.local as Record<string, unknown>),
      heldSigningIdentity: true,
    };

    const reason = reasonForImporting(serialize(document));

    expect(reason).toBe(UNRECOGNIZED_IMPORT_REASON);
    expect(reason).toBe(
      "This backup file is not recognized, possibly from a newer version of " +
        "this app. Reload this page, export it again, or check it is the file " +
        "you exported.",
    );
  });

  test("says the same for an artifact version this build does not know", () => {
    const document = artifactDocument();
    document.artifactVersion = "alcove-managed-exchange-artifact/v3";

    expect(reasonForImporting(serialize(document))).toBe(
      UNRECOGNIZED_IMPORT_REASON,
    );
  });

  test("says the same for an artifact version later than this build writes", () => {
    const document = artifactDocument();
    document.artifactVersion = "alcove-managed-exchange-backup/v9";

    expect(reasonForImporting(serialize(document))).toBe(
      UNRECOGNIZED_IMPORT_REASON,
    );
  });

  test("says the same for an embedded document this build does not know", () => {
    const document = artifactDocument();
    document.exchangeDocument = `${document.exchangeDocument as string}later_agreed_option: true\n`;

    expect(reasonForImporting(serialize(document))).toBe(
      UNRECOGNIZED_IMPORT_REASON,
    );
  });
});

describe("a backup file holding a relay url this app does not accept", () => {
  /** The reason for the backup of a record with `fields`, whose `local` block and
   * embedded connection hold `local` and `connection` beside what it does. */
  function reasonFor({
    fields = {},
    local = {},
    connection = {},
  }: {
    fields?: Partial<ManagedExchangeRecord>;
    local?: Record<string, unknown>;
    connection?: Record<string, unknown>;
  }): string {
    const document = encodeManagedExchangeArtifact(
      runnableManagedExchangeOrRefuse(managedRecordFixture(fields)),
    ) as unknown as Record<string, unknown>;
    const file = parseYaml(document.exchangeDocument as string) as Record<
      string,
      unknown
    >;
    return reasonForImporting(
      serialize({
        ...document,
        local: { ...(document.local as Record<string, unknown>), ...local },
        exchangeDocument: stringifyYaml({
          ...file,
          connection: {
            ...(file.connection as Record<string, unknown>),
            ...connection,
          },
        }),
      }),
    );
  }

  const URL_WITH_USER = "wss://user:not-shown@relay.example.org/";
  const LONG = `turn:${"n".repeat(1100)}`;

  test.each([
    [
      "local.ownRelay.websocket",
      {
        local: { ownRelay: { turn: [], stun: [], websocket: URL_WITH_USER } },
      },
    ],
    [
      "local.ownRelay.turn",
      { local: { ownRelay: { turn: [LONG], stun: [] } } },
    ],
    [
      "local.ownRelay.stun",
      {
        local: {
          ownRelay: {
            turn: [],
            stun: Array.from({ length: 40 }, () => "stun:relay.example.org"),
          },
        },
      },
    ],
    [
      "connection.websocket_relay",
      { connection: { websocket_relay: URL_WITH_USER } },
    ],
    [
      "connection.invitation_relay.websocket",
      {
        connection: {
          invitation_relay: {
            stun: ["stun:relay.example.org"],
            websocket: URL_WITH_USER,
          },
        },
      },
    ],
    [
      "connection.invitation_relay.turn",
      { connection: { invitation_relay: { turn: [LONG] } } },
    ],
    [
      "local.sftpRelayUrl",
      {
        fields: SFTP_RECORD_FIELDS,
        local: { sftpRelayUrl: URL_WITH_USER },
      },
    ],
  ])("names %s and the way on, and not its value", (setting, holding) => {
    const reason = reasonFor(holding);
    expect(reason).toBe(
      `This backup file's ${setting} setting holds a relay url this app does ` +
        "not accept, or too many of them. Correct it in the backup file and " +
        "import it again, or set up the exchange again with your partner.",
    );
    expect(reason).not.toContain("not-shown");
  });

  test.each([
    ["local.ownRelay.turn", "turn:relay.example.org?transport=udp;credential="],
    ["local.ownRelay.turn", "turn:relay.example.org#credential="],
    ["local.ownRelay.turn", "password="],
  ])("names %s where it may hold a credential: %s", (setting, prefix) => {
    const reason = reasonFor({
      local: { ownRelay: { turn: [`${prefix}not-shown`], stun: [] } },
    });
    expect(reason).toContain(setting);
    expect(reason).toContain("where a credential may be");
    expect(reason).toContain("import it again");
    expect(reason).not.toContain("not-shown");
  });

  test("keeps the version wording beside anything else refused", () => {
    expect(
      reasonFor({
        local: {
          ownRelay: { turn: [], stun: [], websocket: URL_WITH_USER },
          later: true,
        },
      }),
    ).toBe(UNRECOGNIZED_IMPORT_REASON);
  });
});

describe("a command-line configuration off the exchange-file schema", () => {
  test("names the fields to fix, in the spelling the file writes them", () => {
    const document = configurationDocument();

    const reason = reasonForImportingConfiguration({
      ...document,
      csvDelimiter: ";;",
      connection: {
        ...document.connection,
        server: { ...document.connection.server, port: 70_000 },
      },
    });

    expect(reason).toContain("csv_delimiter");
    expect(reason).toContain("connection.server.port");
    expect(reason).toContain("import it again");
    expect(reason).not.toBe(UNRECOGNIZED_IMPORT_REASON);
    expect(reason).not.toContain("newer version");
  });

  test("a backup envelope missing a field keeps the version wording", () => {
    // The two schema failures part here: the operator wrote the configuration
    // above by hand and can fix the line it names, while a backup file this app
    // wrote is only explained by the build that wrote it.
    const document = artifactDocument();
    delete document.local;

    expect(reasonForImporting(serialize(document))).toBe(
      UNRECOGNIZED_IMPORT_REASON,
    );
  });
});

describe("a backup file at an earlier artifact version no migration leads from", () => {
  test("names both versions and the cause, and gives an older file's way on", () => {
    // Told the newer-build story, the operator would reload a page that is
    // already current.
    const document = artifactDocument();
    document.artifactVersion = "alcove-managed-exchange-backup/v2";

    const reason = reasonForImporting(serialize(document));

    expect(reason).toBe(
      "The backup file is format version alcove-managed-exchange-backup/v2, " +
        "and this version of Alcove could not move it to version " +
        "alcove-managed-exchange-backup/v8: it has no migration from " +
        "version alcove-managed-exchange-backup/v2. The file was not " +
        "changed. Export the backup again from the device that holds the " +
        "exchange, or set up a new exchange with your partner.",
    );
    expect(reason).not.toContain("newer version");
    expect(reason).not.toContain("reload");
  });
});

describe("a backup file that does not parse", () => {
  test("is the file's own problem, and says nothing about a version", () => {
    const reason = reasonForImporting("not a backup file at all");

    expect(reason).toBe(UNREADABLE_IMPORT_REASON);
    expect(reason).not.toContain("version");
  });

  test("an embedded document that is not YAML falls the same way", () => {
    const document = artifactDocument();
    document.exchangeDocument = "connection: [\n";

    expect(reasonForImporting(serialize(document))).toBe(
      UNREADABLE_IMPORT_REASON,
    );
  });
});

describe("a failure that is not the file's", () => {
  test("keeps the operator on the file rather than blaming a version", () => {
    expect(importFailureReason(new Error("the store would not open"))).toBe(
      UNREADABLE_IMPORT_REASON,
    );
  });
});

describe("the alert an import refusal is shown as", () => {
  test.each([
    ["backup", importFailureAlert],
    ["pair", pairImportFailureAlert],
  ] as const)(
    "a %s refused over the chosen copy is information",
    (_, alertFor) => {
      expect(
        alertFor(new ManagedImportChosenCopyError("run-in-flight")),
      ).toMatchObject({ color: "info", title: CHOSEN_COPY_IMPORT_TITLE });
    },
  );

  test("a backup refused over an exchange held here is information", () => {
    expect(
      importFailureAlert(
        new ManagedImportAlreadyHeldError("Riverbend quarterly"),
      ),
    ).toMatchObject({ color: "info", title: ALREADY_HELD_IMPORT_TITLE });
  });

  test("a pair refused over an exchange held here stays a warning", () => {
    expect(
      pairImportFailureAlert(
        new ManagedImportAlreadyHeldError("Riverbend quarterly"),
      ),
    ).toMatchObject({ color: "warn", title: ALREADY_HELD_IMPORT_TITLE });
  });

  test.each([
    ["backup", importFailureAlert],
    ["pair", pairImportFailureAlert],
  ] as const)("a %s that cannot be read is an error", (_, alertFor) => {
    expect(alertFor(new Error("the store would not open"))).toMatchObject({
      color: "error",
      title: IMPORT_FAILURE_TITLE,
    });
  });
});

/** The serialized artifact the export actually writes still imports, so the
 * rejections above are the fixtures' doing and not the fixture builder's. */
describe("the artifact this build writes", () => {
  test("imports without reaching a refusal at all", () => {
    expect(() =>
      importManagedExchangeArtifact(
        serializeManagedExchangeArtifact(
          artifactDocument() as unknown as Parameters<
            typeof serializeManagedExchangeArtifact
          >[0],
        ),
      ),
    ).not.toThrow();
  });
});

/** Listed exchanges that run here, one per label, as a backup import names
 * them. */
function runningCopies(...labels: Array<string>): Array<ManagedStoredCopy> {
  return labels.map((label, index) => ({
    id: `listed-${index}`,
    label,
    state: "runs-here",
  }));
}

/** Every reason a backup import can be refused or stopped with, where a
 * listed exchange is involved. */
const LISTED_EXCHANGE_REASONS: Array<[string, string]> = [
  ["already held", alreadyHeldBackupImportReason("Riverbend quarterly")],
  [
    "a possible live copy",
    liveCopyImportReason(runningCopies("Riverbend quarterly")),
  ],
  [
    "a possible configuration-only copy",
    liveCopyImportReason([
      { id: "a", label: "Riverbend quarterly", state: "configuration-only" },
    ]),
  ],
];

describe("what a backup import says about an exchange already listed", () => {
  test("each names the listed exchange, and an unnamed one neutrally", () => {
    for (const [, reason] of LISTED_EXCHANGE_REASONS)
      expect(reason).toContain('"Riverbend quarterly"');
    expect(alreadyHeldBackupImportReason("")).toMatch(/^That exchange /);
    expect(liveCopyImportReason(runningCopies(""))).toMatch(
      /^Nothing was imported: an exchange in the list /,
    );
  });

  test("the possible live copy states nothing was imported and the three ways on", () => {
    const reason = liveCopyImportReason(runningCopies("Riverbend quarterly"));
    expect(reason).toMatch(/^Nothing was imported: /);
    expect(reason).toMatch(
      /If it ran elsewhere since it last ran here, replace the saved copy/,
    );
    expect(reason).toMatch(/keeping its run history and accounting/);
    expect(reason).toMatch(/otherwise keep the saved copy/);
    expect(reason).toMatch(/add it as a new one/);
    expect(reason).not.toMatch(/open it from the list/i);
  });

  test("several possible live copies are named in one reason", () => {
    const reason = liveCopyImportReason(
      runningCopies("Riverbend quarterly", "", "Weekly"),
    );
    expect(reason).toMatch(/^Nothing was imported: 3 saved exchanges /);
    expect(reason).toContain(
      '"Riverbend quarterly", "Weekly", and 1 with no name',
    );
    expect(reason).toMatch(/replace that copy/);
    expect(reason).toMatch(/otherwise keep them/);
    expect(liveCopyImportReason(runningCopies("", ""))).toMatch(
      /^Nothing was imported: 2 saved exchanges have /,
    );
  });

  test("a configuration-only copy, which never ran here, is not said to have run here", () => {
    const reason = liveCopyImportReason([
      { id: "a", label: "Riverbend", state: "configuration-only" },
    ]);
    expect(reason).toBe(
      'Nothing was imported: "Riverbend" has this backup\'s terms and side ' +
        "but no key file. If the backup is of that exchange, replace the " +
        "saved copy with it. If it is a separate exchange, add it as a new " +
        "one.",
    );

    const configurationOnly = liveCopyImportReason([
      { id: "a", label: "Riverbend", state: "configuration-only" },
      { id: "b", label: "", state: "configuration-only" },
    ]);
    expect(configurationOnly).toMatch(
      /^Nothing was imported: 2 saved exchanges \("Riverbend", and 1 with no name\)/,
    );
    expect(configurationOnly).toMatch(/none has its secret/);
    expect(configurationOnly).toMatch(/replace that copy\./);

    const mixed = liveCopyImportReason([
      { id: "a", label: "Riverbend", state: "configuration-only" },
      { id: "b", label: "Weekly", state: "runs-here" },
    ]);
    expect(mixed).toMatch(/Replace one that runs here only if it ran/);
    for (const text of [reason, configurationOnly])
      expect(text).not.toMatch(/last ran here|different secret/);
  });

  test("one replace button for one copy, one per copy for several, then keep and add", () => {
    expect(liveCopyReplaceLabel(["Riverbend quarterly"], 0)).toBe(
      "Replace saved copy",
    );
    expect(liveCopyReplaceLabel(["Riverbend quarterly", ""], 0)).toBe(
      'Replace "Riverbend quarterly"',
    );
    expect(liveCopyReplaceLabel(["Riverbend quarterly", ""], 1)).toBe(
      "Replace listed exchange 2",
    );
    expect(liveCopyKeepLabel(1)).toBe("Keep saved copy");
    expect(liveCopyKeepLabel(2)).toBe("Keep saved copies");
    expect(LIVE_COPY_IMPORT_CONFIRM).toBe("Add as a new exchange");
    expect(LIVE_COPY_IMPORT_CONFIRM).not.toMatch(/separate/i);
  });

  test("a held exchange whose saved state cannot be read is named, with removal as the way on", () => {
    expect(alreadyHeldBackupImportReason("Riverbend quarterly", true)).toBe(
      '"Riverbend quarterly" is in this browser with this backup\'s secret ' +
        "but cannot be opened: part of its saved state is unreadable. Remove " +
        "it from the list, then import this backup again.",
    );
    expect(alreadyHeldImportReason("", true)).toBe(
      "That exchange is in this browser with the secret this key file " +
        "holds but cannot be opened: part of its saved state is unreadable. " +
        "Remove it from the list, then import these files again.",
    );
    expect(alreadyHeldBackupImportReason("Riverbend quarterly")).toMatch(
      /Open it from the list/,
    );
  });

  test("no reason advises clearing the list to import", () => {
    for (const [name, reason] of [
      ...LISTED_EXCHANGE_REASONS,
      ["unreadable", UNREADABLE_IMPORT_REASON],
      ["unrecognized", UNRECOGNIZED_IMPORT_REASON],
    ]) {
      expect(reason, name).not.toMatch(/\bevery\b|\ball\b/i);
      expect(reason, name).not.toMatch(/no recurring exchanges/i);
    }
  });
});

describe("an import question where the rotation histories order the copies", () => {
  test("one saved copy: the backup states the order found and the matching way on", () => {
    const newer = liveCopyImportReason([
      {
        id: "a",
        label: "Riverbend",
        state: "runs-here",
        order: "import-newer",
      },
    ]);
    expect(newer).toBe(
      'Nothing was imported: "Riverbend" has this backup\'s terms and side, ' +
        "with a different secret. This backup is newer: replace the saved " +
        "copy with it, keeping its run history and accounting. If it is a " +
        "separate exchange, add it as a new one.",
    );
    const older = liveCopyImportReason([
      {
        id: "a",
        label: "Riverbend",
        state: "runs-here",
        order: "import-older",
      },
    ]);
    expect(older).toMatch(/This backup is older, so keep the saved copy\./);
    for (const text of [newer, older]) {
      expect(text).not.toMatch(/If it ran elsewhere/);
      expect(text).toMatch(/add it as a new one\.$/);
    }
  });

  test("one saved copy: the files state the order found and the matching way on", () => {
    const newer = storedCopyImportReason([
      { id: "a", label: "", state: "runs-here", order: "import-newer" },
    ]);
    const older = storedCopyImportReason([
      { id: "a", label: "", state: "runs-here", order: "import-older" },
    ]);
    expect(newer).toMatch(
      /These files are newer: replace the saved copy with them/,
    );
    expect(older).toMatch(
      /These files are older, so cancel to keep the saved copy\./,
    );
    for (const text of [newer, older]) {
      expect(text).not.toMatch(/If it ran from these files/);
      expect(text).toMatch(/add them as a new one\.$/);
    }
  });

  test("several saved copies: each order found is named, and a copy with none says nothing", () => {
    const copies = [
      {
        id: "a",
        label: "Riverbend",
        state: "runs-here",
        order: "import-newer",
      },
      { id: "b", label: "", state: "runs-here", order: "import-older" },
      { id: "c", label: "Weekly", state: "runs-here" },
    ] as const;
    const backup = liveCopyImportReason(copies);
    expect(backup).toContain('This backup is newer than "Riverbend".');
    expect(backup).toContain("This backup is older than listed exchange 2.");
    expect(backup).not.toMatch(/than "Weekly"/);
    expect(storedCopyImportReason(copies)).toContain(
      'These files are newer than "Riverbend".',
    );
  });
});

describe("an import question where replacing removes a saved SFTP sign-in", () => {
  const copy = { id: "a", label: "", state: "runs-here" } as const;

  test.each([
    ["backup", liveCopyImportReason],
    ["pair", storedCopyImportReason],
  ])("a %s says so only where one is removed", (_name, reason) => {
    expect(reason([copy])).not.toMatch(/sign-in|SFTP key/);
    for (const signInRemoved of ["password", "key-file"] as const) {
      const text = reason([{ ...copy, signInRemoved }]);
      expect(text).toContain(
        " Replacing it changes its server, user name or relay, so the SFTP sign-in saved for it in this browser will be removed. ",
      );
      expect(text).not.toMatch(/recovered/);
    }
    expect(reason([{ ...copy, signInRemoved: "browser-key" }])).toContain(
      " Replacing it changes its server, user name or relay, so the SFTP key an earlier version of Alcove made for it in this browser will be removed and cannot be recovered. ",
    );
  });

  test("names the one of several that loses it", () => {
    const copies = [
      copy,
      { ...copy, id: "b", label: "Riverbend", signInRemoved: "password" },
      { ...copy, id: "c", signInRemoved: "browser-key" },
    ] as const;
    for (const reason of [liveCopyImportReason, storedCopyImportReason]) {
      const text = reason(copies);
      expect(text).toContain('Replacing "Riverbend" changes');
      expect(text).toContain("Replacing listed exchange 3 changes");
      expect(text).not.toContain("Replacing listed exchange 1 changes");
    }
  });

  test("says that a sign-in is kept for a server key the import changes", () => {
    const signInKeptForNewServerKey = "changed";
    for (const reason of [liveCopyImportReason, storedCopyImportReason]) {
      expect(reason([{ ...copy, signInKeptForNewServerKey }])).toContain(
        " Replacing it changes the server fingerprint its runs accept and keeps the SFTP sign-in saved for it. Replace the exchange only if the SFTP server's administrator confirms that the server's fingerprint has changed. ",
      );
      const several = reason([
        copy,
        { ...copy, id: "b", label: "Riverbend", signInKeptForNewServerKey },
      ]);
      expect(several).toContain(
        'Replacing "Riverbend" changes the server fingerprint its runs accept',
      );
      expect(several).not.toContain("Replacing listed exchange 1 changes");
    }
  });

  test.each([
    ["backup", liveCopyImportReason, "the file"],
    ["pair", storedCopyImportReason, "these files"],
  ])(
    "a %s says that a sign-in is kept for the first server key of a copy that trusts none",
    (_name, reason, source) => {
      const signInKeptForNewServerKey = "first";
      const said = (named: string) =>
        ` Replacing ${named} takes the server fingerprint in ${source} and keeps the SFTP sign-in saved for it. The saved copy trusts no fingerprint yet. To check the fingerprint yourself first, ${source === "the file" ? "keep the saved copy" : "cancel"}, choose Check the server's fingerprint on its page, then import ${source} again. `;
      const one = reason([{ ...copy, signInKeptForNewServerKey }]);
      expect(one).toContain(said("it"));
      const several = reason([
        copy,
        { ...copy, id: "b", label: "Riverbend", signInKeptForNewServerKey },
      ]);
      expect(several).toContain(said('"Riverbend"'));
      expect(several).not.toContain("Replacing listed exchange 1 takes");
      for (const text of [one, several])
        expect(text).not.toMatch(/its runs accept|has changed/);
    },
  );
});

describe("what a pair import says about a stored exchange it may belong to", () => {
  test("names the one exchange, what it is, and each way on", () => {
    const reason = storedCopyImportReason([
      { id: "a", label: "Riverbend", state: "configuration-only" },
    ]);
    expect(reason).toContain('"Riverbend"');
    expect(reason).toMatch(/but no key file/);
    expect(reason).toMatch(/Nothing was imported/);
    expect(reason).toMatch(/complete it with these files/);
    expect(reason).toMatch(/add them as a new one/);
    expect(reason).not.toMatch(/stop its scheduled run/);
  });

  test("names several exchanges together", () => {
    const copies = [
      { id: "a", label: "Riverbend", state: "configuration-only" },
      { id: "b", label: "", state: "configuration-only" },
    ] as const;
    expect(storedCopyImportReason(copies)).toMatch(
      /2 saved exchanges \("Riverbend", and 1 with no name\)/,
    );
    expect(storedCopyTakeLabel(copies, 0)).toBe('Complete "Riverbend"');
    expect(storedCopyTakeLabel(copies, 1)).toBe("Complete listed exchange 2");
  });

  test("each button says what it does to the exchange", () => {
    expect(
      storedCopyTakeLabel(
        [{ id: "a", label: "", state: "configuration-only" }],
        0,
      ),
    ).toBe("Complete it");
    expect(
      storedCopyTakeLabel(
        [{ id: "a", label: "Riverbend", state: "configuration-only" }],
        0,
      ),
    ).toBe('Complete "Riverbend"');
  });

  test("one that runs here is offered for replacing, with cancel to keep it", () => {
    const copies = [{ id: "a", label: "", state: "runs-here" }] as const;
    const reason = storedCopyImportReason(copies);
    expect(reason).toMatch(
      /^Nothing was imported: an exchange in the list runs here/,
    );
    expect(reason).toMatch(/replace the saved copy with them/);
    expect(reason).toMatch(/keeping its run history and accounting/);
    expect(reason).toMatch(/otherwise cancel/);
    expect(reason).not.toMatch(/, keep the saved copy/);
    expect(reason).toMatch(/add them as a new one/);
    expect(storedCopyTakeLabel(copies, 0)).toBe("Replace saved copy");

    const mixed = [
      { id: "a", label: "Riverbend", state: "runs-here" },
      { id: "b", label: "", state: "configuration-only" },
      { id: "c", label: "", state: "runs-here" },
    ] as const;
    expect(storedCopyImportReason(mixed)).toMatch(/Replace one that runs here/);
    expect(storedCopyTakeLabel(mixed, 0)).toBe('Replace "Riverbend"');
    expect(storedCopyTakeLabel(mixed, 1)).toBe("Complete listed exchange 2");
    expect(storedCopyTakeLabel(mixed, 2)).toBe("Replace listed exchange 3");
  });

  test("a chosen exchange that could not take the import says what to do", () => {
    expect(chosenCopyImportReason("changed", "files")).toMatch(
      /deleted or changed after you were asked.*Choose the files again/,
    );
    expect(chosenCopyImportReason("changed", "backup")).toMatch(
      /Choose the backup file again/,
    );
    expect(chosenCopyImportReason("run-in-flight", "backup")).toMatch(
      /running right now.*When the run finishes, import the backup again/,
    );
    expect(chosenCopyImportReason("run-in-flight", "files")).toMatch(
      /import the files again/,
    );
    expect(chosenCopyImportReason("changed", "files")).not.toMatch(
      /taken back/,
    );
  });
});
