import { describe, expect, test, vi } from "vitest";

import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/core/config/exchangeFile";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  configurationOnlyLead,
  configurationOnlyStatus,
  fileReferenceExportNote,
  fileReferenceNotice,
  heldSettings,
  heldSettingsNotice,
  sftpCredentialNote,
} from "@recurring/managedConfigurationModel";
import { buildManagedExchangeRecord } from "@psi/managed/managedRecordBuild";
import { showsReceiptSetting } from "@recurring/managedReceiptSettingModel";

import type { ExchangeLocator } from "@alcove/core/config/exchangeFile";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

const consoleBuild = vi.hoisted(() => ({ value: false }));

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => consoleBuild.value },
  ),
);

// What a configuration-only exchange's surface tells the operator, derived from
// the stored record alone: why this browser does not run it, naming the channel
// where that is the reason, and the settings kept without an editor in the
// file's own snake_case.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

const locators: Record<ExchangeLocator["channel"], ExchangeLocator> = {
  webrtc: { channel: "webrtc", host: "signaling.example.org" },
  sftp: { channel: "sftp", host: "sftp.example.org", path: "/exchange" },
  filedrop: { channel: "filedrop", path: "/srv/exchange" },
};

/** A configuration-only record on `channel`, holding `document` fields beside
 * the connection and the terms. */
function configuration(
  channel: ExchangeLocator["channel"],
  document: Partial<ExchangeSpec> = {},
): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "",
    exchangeFile: {
      ...assembleExchangeSpec({
        connection: connectionFromLocator(locators[channel]),
        linkageTerms,
      }),
      ...document,
    },
    ...(channel === "webrtc" ? { side: "acceptor" as const } : {}),
  });
}

/** A record this app runs: the webrtc configuration with its shared secret. */
function runnable(document: Partial<ExchangeSpec> = {}): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "",
    exchangeFile: {
      ...assembleExchangeSpec({
        connection: connectionFromLocator(locators.webrtc),
        linkageTerms,
      }),
      ...document,
    },
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
  });
}

/** A record this app runs over SFTP: the secret beside a side and the relay. */
function runnableSftp(document: Partial<ExchangeSpec> = {}) {
  return buildManagedExchangeRecord({
    label: "",
    exchangeFile: {
      ...assembleExchangeSpec({
        connection: connectionFromLocator(locators.sftp),
        linkageTerms,
      }),
      ...document,
    },
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl: "wss://relay.example.org/sftp-relay",
  });
}

describe("why nothing here runs the exchange", () => {
  test("a filedrop configuration names its channel and the app's limit", () => {
    const record = configuration("filedrop");

    expect(configurationOnlyLead(record)).toBe(
      "This configuration uses a shared folder (channel: filedrop), which " +
        "this app cannot run. Edit its settings here and run the downloaded " +
        "alcove.yaml with Alcove on the command line.",
    );
    expect(configurationOnlyStatus(record)).toBe(
      "Configuration only - this app cannot run it, run it with Alcove",
    );
  });

  test("an sftp configuration the pair import accepts names the key file as the way to run it here", () => {
    const record = configuration("sftp");

    expect(configurationOnlyLead(record)).toBe(
      "This configuration uses SFTP (channel: sftp) and was imported " +
        "without its .alcove.key, so it does not run in this browser. To " +
        "run it here, import the alcove.yaml together with its .alcove.key. " +
        "To run it on the command line, edit its settings here and run the " +
        "downloaded alcove.yaml with Alcove.",
    );
    expect(configurationOnlyStatus(record)).toBe(
      "Configuration only - import it with its .alcove.key to run it here",
    );
  });

  test.each([
    [
      "separate folders",
      { path: undefined, inboundPath: "/in", outboundPath: "/out" },
    ],
    ["kept exchange files", {}],
  ])(
    "an sftp configuration with %s offers its key file as the way to run it here",
    (_name, server) => {
      expect(
        configurationOnlyStatus(
          sftpConfiguration(server, {
            options: {
              retainFiles: true,
              locklessRendezvous: true,
              timestampInFilename: true,
            },
          }),
        ),
      ).toBe(
        "Configuration only - import it with its .alcove.key to run it here",
      );
    },
  );

  test.each([
    [
      "a server that is not a plain address",
      { host: "sftp://sftp.example.org" },
      {},
      "names an SFTP server that is not a plain address",
    ],
  ] as const)(
    "an sftp configuration with %s, which the pair import refuses, offers no run here",
    (_name, server, connection, reason) => {
      const record = sftpConfiguration(server, connection);

      expect(configurationOnlyLead(record)).toBe(
        "This configuration uses SFTP (channel: sftp), and this app cannot " +
          `run it because it ${reason}. Edit its settings here and run the ` +
          "downloaded alcove.yaml with Alcove on the command line.",
      );
      expect(configurationOnlyStatus(record)).toBe(
        "Configuration only - this app cannot run it, run it with Alcove",
      );
    },
  );

  test("a webrtc configuration names the key file, not the channel", () => {
    const lead = configurationOnlyLead(configuration("webrtc"));

    expect(lead).toContain(".alcove.key");
    expect(lead).not.toContain("channel:");
  });
});

describe("a signing block this app cannot run", () => {
  const signing = {
    mode: "certificate",
    identityFile: "@/run/signing/alcove-signing-identity.json",
    partnerFingerprint: "0123456789012345678901234567890123456789abA",
  } as const;

  test("on webrtc, the lead names the block and why, not the key file", () => {
    const lead = configurationOnlyLead(configuration("webrtc", { signing }));

    expect(lead).toContain(
      "states signing, which this app cannot run: this app signs receipts " +
        "only for an exchange whose alcove.yaml is imported together with " +
        "its .alcove.key, where you choose the identity it signs with.",
    );
    expect(lead).toContain("run the exchange with Alcove");
    expect(lead).not.toContain("was imported without its .alcove.key");
    for (const value of Object.values(signing))
      if (value !== "certificate") expect(lead).not.toContain(value);
  });

  test("session-derived signing names Alcove's limit, not the key file", () => {
    const lead = configurationOnlyLead(
      configuration("webrtc", { signing: { mode: "session-derived" } }),
    );

    expect(lead).toContain("Alcove does not sign session-derived receipts");
    expect(lead).not.toContain(".alcove.key");
  });

  test("on filedrop, the lead names the channel and the block, and offers no import with the key file", () => {
    const lead = configurationOnlyLead(configuration("filedrop", { signing }));

    expect(lead).toContain("(channel: filedrop)");
    expect(lead).toContain(
      "states signing, which this app cannot run: this app does not sign " +
        "receipts for an exchange it does not run.",
    );
    expect(lead).not.toContain(".alcove.key");
  });

  test("on sftp, the lead names the channel and the block, and offers the import with the key file", () => {
    const lead = configurationOnlyLead(configuration("sftp", { signing }));

    expect(lead).toContain("(channel: sftp)");
    expect(lead).toContain(
      "states signing, which this app cannot run: this app signs receipts " +
        "only for an exchange whose alcove.yaml is imported together with " +
        "its .alcove.key",
    );
  });

  test("the list row withholds the run for the same reason", () => {
    expect(configurationOnlyStatus(configuration("webrtc", { signing }))).toBe(
      "Configuration only - this app cannot run its signing settings, run " +
        "it with Alcove",
    );
  });

  test("on sftp, the list row names the block alone where the pair import accepts the connection", () => {
    expect(configurationOnlyStatus(configuration("sftp", { signing }))).toBe(
      "Configuration only - this app cannot run its signing settings, run " +
        "it with Alcove",
    );
  });

  test("on sftp the pair import refuses, the lead and the list row name the connection beside the block", () => {
    const base = sftpConfiguration({ host: "sftp://sftp.example.org" });
    const record = { ...base, exchangeFile: { ...base.exchangeFile, signing } };

    expect(configurationOnlyStatus(record)).toBe(
      "Configuration only - this app cannot run its sftp connection or its " +
        "signing settings, run it with Alcove",
    );
    expect(configurationOnlyLead(record)).toContain(
      "states signing, which this app cannot run: this app does not sign " +
        "receipts for an exchange it does not run.",
    );
  });

  test("on filedrop, the list row names the block beside the channel", () => {
    expect(
      configurationOnlyStatus(configuration("filedrop", { signing })),
    ).toBe(
      "Configuration only - this app cannot run its filedrop channel or its signing settings, run it with Alcove",
    );
  });

  test("is named by the lead rather than among the held settings", () => {
    expect(heldSettings(configuration("webrtc", { signing }))).toEqual([]);
  });
});

describe("a signing block whose mode is none", () => {
  const signing = { mode: "none" } as const;

  test("is no reason the run is withheld", () => {
    const sftp = configuration("sftp", { signing });

    expect(configurationOnlyStatus(sftp)).toBe(
      "Configuration only - import it with its .alcove.key to run it here",
    );
    expect(configurationOnlyLead(sftp)).not.toContain("states signing");
    expect(configurationOnlyStatus(configuration("webrtc", { signing }))).toBe(
      "Configuration only - edit it here, run it with Alcove",
    );
  });

  const withPin = { ...signing, partnerFingerprint: `${"P".repeat(42)}A` };

  test("is left out of the held settings where the receipt setting shows it, pin or not", () => {
    for (const off of [signing, withPin]) {
      const record = runnable({ signing: off });

      expect(showsReceiptSetting(record)).toBe(true);
      expect(heldSettings(record)).toEqual([]);
      expect(heldSettingsNotice(record)).toBeUndefined();
    }
  });

  test("is left out of the held settings after a recorded move, as before it", () => {
    const moved = {
      ...withPin,
      partnerPredecessor: {
        fingerprint: `${"Q".repeat(42)}A`,
        replacedOn: "2026-12-01",
      },
    };
    const record = runnable({ signing: moved });

    expect(showsReceiptSetting(record)).toBe(true);
    expect(heldSettings(record)).toEqual([]);
    expect(heldSettingsNotice(record)).toBeUndefined();
  });

  test("is named among the held settings of a record this app runs over SFTP, pin or not", () => {
    for (const off of [signing, withPin]) {
      const record = runnableSftp({ signing: off });

      expect(showsReceiptSetting(record)).toBe(false);
      expect(heldSettings(record)).toEqual(["signing"]);
      expect(heldSettingsNotice(record)).toContain("signing");
    }
  });

  test("is named among the held settings of a record this app runs on the console build", () => {
    consoleBuild.value = true;
    try {
      for (const off of [signing, withPin]) {
        const record = runnable({ signing: off });

        expect(showsReceiptSetting(record)).toBe(false);
        expect(heldSettings(record)).toEqual(["signing"]);
        expect(heldSettingsNotice(record)).toContain("signing");
      }
    } finally {
      consoleBuild.value = false;
    }
  });

  test("is named among the held settings of a configuration-only record, pin or not", () => {
    for (const off of [signing, withPin]) {
      const record = configuration("webrtc", { signing: off });

      expect(heldSettings(record)).toEqual(["signing"]);
      expect(heldSettingsNotice(record)).toContain("signing");
    }
  });

  test("is named among the held settings where it states more than the partner pin", () => {
    const record = configuration("sftp", {
      signing: { ...signing, identityFile: "~/alcove/identity.json" },
    });

    expect(heldSettings(record)).toEqual(["signing"]);
    expect(heldSettingsNotice(record)).not.toContain("identity.json");
  });
});

describe("the settings held without an editor", () => {
  test("are named in the file's snake_case, never their values", () => {
    const record = configuration("sftp", {
      metadata: [
        {
          name: "program_code",
          type: "other",
          role: "payload",
          isPayload: true,
        },
      ],
      expectedPartnerDeduplicate: true,
    });

    expect(heldSettings(record)).toEqual([
      "expected_partner_deduplicate",
      "metadata",
    ]);
    const notice = heldSettingsNotice(record);
    expect(notice).toContain("expected_partner_deduplicate, metadata");
    expect(notice).not.toContain("program_code");
  });

  test("leave out the three settings the settings editor edits", () => {
    const record = configuration("sftp", {
      includeOwnColumns: "all",
      csvDelimiter: ";",
      retentionDisposition: "Filed with the program office for seven years.",
    });

    expect(heldSettings(record)).toEqual([]);
    expect(heldSettingsNotice(record)).toBeUndefined();
  });

  test("name the connection's options block, which the rows do not show", () => {
    const record = buildManagedExchangeRecord({
      label: "",
      exchangeFile: assembleExchangeSpec({
        connection: connectionFromLocator({
          channel: "filedrop",
          path: "/srv/exchange",
          options: { pollIntervalMs: 5000 },
        }),
        linkageTerms,
      }),
    });

    expect(heldSettings(record)).toEqual(["connection.options"]);
  });

  test("leave nothing to say for a document holding only what is shown", () => {
    expect(heldSettingsNotice(configuration("filedrop"))).toBeUndefined();
  });
});

/** A configuration-only sftp record whose connection states `server` lines
 * and connection lines beyond its locator. */
function sftpConfiguration(
  server: Partial<SFTPConnectionConfig["server"]>,
  connection: Partial<SFTPConnectionConfig> = {},
): ManagedExchangeRecord {
  const base = connectionFromLocator(locators.sftp);
  if (base.channel !== "sftp") throw new Error("not an sftp locator");
  return buildManagedExchangeRecord({
    label: "",
    exchangeFile: assembleExchangeSpec({
      connection: {
        ...base,
        ...connection,
        server: { ...base.server, ...server },
      },
      linkageTerms,
    }),
  });
}

const PIN = `SHA256:${"A".repeat(43)}`;

describe("the SFTP connection settings held without an editor", () => {
  test("are named under connection, never their values", () => {
    const record = sftpConfiguration(
      { privateKey: "@/keys/exchange_key", hostKeyFingerprint: PIN },
      { providerOptions: { readyTimeout: 20000 } },
    );

    expect(heldSettings(record)).toEqual([
      "connection.provider_options",
      "connection.server.host_key_fingerprint",
      "connection.server.private_key",
    ]);
    expect(heldSettingsNotice(record)).not.toContain("@/keys/exchange_key");
  });
});

describe("the settings naming a file by @path", () => {
  test("are warned about by name, and the path is not echoed", () => {
    const record = sftpConfiguration({
      password: "@/secrets/sftp-password",
      hostKeyFingerprint: PIN,
      provision: {
        host: "wake.example.org",
        auth: { bearer: "@/secrets/wake.bearer" },
      },
    });
    const notice = fileReferenceNotice(record);
    const exportNote = fileReferenceExportNote(record);

    for (const text of [notice, exportNote]) {
      expect(text).toContain(
        "connection.server.password, connection.server.provision.auth.bearer",
      );
      expect(text).not.toContain("@/secrets");
    }
    expect(notice).toContain("which this browser does not open");
    expect(notice).toContain("on the machine that runs the exchange");
  });

  test("a host-key pin read from a file is named too", () => {
    expect(
      fileReferenceNotice(
        sftpConfiguration({
          privateKey: "@/keys/exchange_key",
          hostKeyFingerprint: "@/pins/server",
        }),
      ),
    ).toContain(
      "connection.server.host_key_fingerprint, connection.server.private_key",
    );
  });

  test("leave nothing to say where no setting names a file", () => {
    for (const record of [
      configuration("sftp"),
      configuration("filedrop"),
      configuration("webrtc"),
      sftpConfiguration({ hostKeyFingerprint: PIN }),
    ]) {
      expect(fileReferenceNotice(record)).toBeUndefined();
      expect(fileReferenceExportNote(record)).toBeUndefined();
    }
  });
});

describe("the SFTP credential note", () => {
  test("names the lines an SFTP configuration needs before it runs", () => {
    const note = sftpCredentialNote(configuration("sftp"));

    expect(note).toContain("private_key");
    expect(note).toContain("host_key_fingerprint");
  });

  test("names only the host key where the credential is already there", () => {
    const note = sftpCredentialNote(
      sftpConfiguration({ privateKey: "@/keys/exchange_key" }),
    );

    expect(note).toContain("host_key_fingerprint");
    expect(note).not.toContain("private_key");
  });

  test("names only the credential where the host key is already there", () => {
    const note = sftpCredentialNote(
      sftpConfiguration({ hostKeyFingerprint: PIN }),
    );

    expect(note).toContain("private_key or password");
    expect(note).not.toContain("host_key_fingerprint");
  });

  test("says nothing where both are there", () => {
    expect(
      sftpCredentialNote(
        sftpConfiguration({
          password: "@/secrets/sftp-password",
          hostKeyFingerprint: PIN,
        }),
      ),
    ).toBeUndefined();
  });

  test.each(["webrtc", "filedrop"] as const)(
    "a %s configuration has none",
    (channel) => {
      expect(sftpCredentialNote(configuration(channel))).toBeUndefined();
    },
  );
});
