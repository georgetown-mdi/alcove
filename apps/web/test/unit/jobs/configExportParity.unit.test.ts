import { describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import {
  ExchangeSpecSchema,
  parseExchangeSpec,
  parseSensitiveYaml,
  snakeizeKey,
  snakeizeKeys,
} from "@alcove/core";

import {
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
  HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  buildJobHandoff,
} from "@jobs/handoff";

import {
  COMPOSED_BLOCKS,
  carriedThroughFields,
  disclosedDocument,
  mountedConfigurationDocument,
} from "@jobs/configLoad";
import {
  CONFIG_EXCHANGE_FILES,
  exchangeFilesOptions,
  exchangeFilesProblems,
} from "@console/exchangeFilesModel";
import {
  jobCreateIntentSchema,
  withOpenedPartnerPin,
} from "@jobContract/intentSchemas";
import { authoringStateFromDocument } from "@console/loadedConfig";
import { composeConfigDocument } from "@jobs/intentConfig";

import {
  TEST_HOST_KEY_FINGERPRINT,
  composedServer,
  validIntent,
  validLinkageTerms,
  validSftpIntent,
} from "../../utils/jobFixtures";

import type {
  ComposedJobSigningChoice,
  JobFiledropExchangeIntent,
} from "@jobContract/intentSchemas";
import type { ExchangeSpec } from "@alcove/core";
import type { JobHandoff } from "@jobContract/jobHandoff";
import type { JobSftpServerEntry } from "@jobContract/sftpConnection";

/**
 * What a console run's hand-off makes of the configuration it was opened from:
 * which of that document's settings the export keeps, which the composition
 * writes over, and which top-level blocks may be kept at all.
 *
 * Everything here runs in process. The parity claim against the REAL CLI's own
 * bytes -- a configuration `alcove invite` or `alcove accept` wrote, opened,
 * run and handed back -- needs the built program and lives in the interop
 * project (test/interop/consoleExportParity.test.ts).
 */

/** A schema-valid shared secret, for the assertion that no such value reaches
 * an export however it got into the document. */
const RUN_SHARED_SECRET = "b".repeat(42) + "A";

/** The rendezvous folder the mounted document names, which belongs to the
 * machine that wrote it and reaches no template. */
const MOUNTED_RENDEZVOUS_PATH = "/srv/partner-drop";

/** A signing partner fingerprint of the canonical base64url shape. */
const PARTNER_FINGERPRINT = "C".repeat(42) + "A";

/** Retain mode with the two settings it requires, which a split folder pair
 * requires in turn. */
const RETAIN_OPTIONS = {
  retainFiles: true,
  timestampInFilename: true,
  locklessRendezvous: true,
};

/** A signing block naming the identity path of the machine the document was
 * written on. */
const MOUNTED_SIGNING = {
  mode: "certificate" as const,
  partnerFingerprint: PARTNER_FINGERPRINT,
  identityFile: "/home/operator/.alcove/identity.json",
};

describe("the settings a loaded configuration keeps in the export", () => {
  /** A mounted document stating a setting the console composes no key for, and
   * a rendezvous folder of the machine it was written on. */
  function mountedDocument(
    authentication: Record<string, unknown>,
    rest: Record<string, unknown> = {},
  ) {
    return parseExchangeSpec({
      connection: { channel: "filedrop", path: MOUNTED_RENDEZVOUS_PATH },
      linkageTerms: validLinkageTerms(),
      authentication,
      ...rest,
    });
  }

  /** The same document as the console's load reads it out of the file. */
  function openedThroughTheConsole(
    authentication: Record<string, unknown>,
    rest: Record<string, unknown>,
  ): ExchangeSpec {
    return mountedConfigurationDocument(
      stringifyYaml(snakeizeKeys(mountedDocument(authentication, rest))),
    );
  }

  /** The export of a file-drop run composed over that document, which the
   * operator converted to the console's own paths where `converted` says so. */
  function exportOver(
    document: ExchangeSpec | undefined,
    intentOverrides: Partial<JobFiledropExchangeIntent> = {},
    converted = false,
  ): string {
    const handoff = handoffOver(document, intentOverrides, converted);
    if (handoff.template.kind !== "config")
      throw new Error("an exchange hand-off composed no template");
    return handoff.template.yaml;
  }

  /** The whole hand-off {@link exportOver} reads the template of. */
  function handoffOver(
    document: ExchangeSpec | undefined,
    intentOverrides: Partial<JobFiledropExchangeIntent> = {},
    converted = false,
  ): JobHandoff {
    return buildJobHandoff(
      validIntent({ linkageTerms: validLinkageTerms(), ...intentOverrides }),
      undefined,
      {
        credentialPasted: false,
        filedropSplit: false,
        ...(document !== undefined
          ? { mountedDocument: document, mountedDocumentConverted: converted }
          : {}),
      },
    );
  }

  /** One setting of an exported template, read by the name the load states it
   * under: the file's own snake_case path. */
  function exportedValue(exported: string, field: string): unknown {
    const document = snakeizeKeys(
      parseExchangeSpec(parseSensitiveYaml(exported, "export parity")),
    ) as Record<string, unknown>;
    return field
      .split(".")
      .reduce<unknown>(
        (value, key) =>
          typeof value === "object" && value !== null
            ? (value as Record<string, unknown>)[key]
            : undefined,
        document,
      );
  }

  test("a run's export states the max-age policy the run composed", () => {
    const document = mountedDocument({ tokenMaxAgeDays: 30 });
    const exported = exportOver(document, {
      tokenMaxAgeDays: 7,
    });
    expect(carriedThroughFields(document)).toEqual([]);
    expect(
      exportedValue(exported, "authentication.token_max_age_days"),
    ).toEqual(7);
  });

  test("a max-age policy turned off for the run is off in its export", () => {
    const exported = exportOver(mountedDocument({ tokenMaxAgeDays: 30 }));
    expect(exported).not.toContain("authentication");
  });

  test("an unconverted export states the rendezvous folder as read", () => {
    const document = mountedDocument({ tokenMaxAgeDays: 30 });
    expect(exportedValue(exportOver(document), "connection.path")).toBe(
      MOUNTED_RENDEZVOUS_PATH,
    );
    expect(carriedThroughFields(document)).not.toContain("connection.path");
  });

  test("an unconverted export states a split folder pair as read", () => {
    const document = parseExchangeSpec({
      connection: {
        channel: "filedrop",
        inboundPath: "/srv/partner-in",
        outboundPath: "/srv/partner-out",
        options: RETAIN_OPTIONS,
      },
      linkageTerms: validLinkageTerms(),
    });
    const exported = exportOver(document, { options: RETAIN_OPTIONS });
    expect(exportedValue(exported, "connection.inbound_path")).toBe(
      "/srv/partner-in",
    );
    expect(exportedValue(exported, "connection.outbound_path")).toBe(
      "/srv/partner-out",
    );
    expect(exportedValue(exported, "connection.path")).toBeUndefined();
  });

  test("a converted export states the placeholder for the rendezvous folder", () => {
    const document = mountedDocument({ tokenMaxAgeDays: 30 });
    expect(
      exportedValue(exportOver(document, {}, true), "connection.path"),
    ).toBe(HANDOFF_SHARED_DIRECTORY_PLACEHOLDER);
  });

  test("an unsigned run over an unconverted certificate file hands off its signing block unchanged", () => {
    const document = mountedDocument(
      { tokenMaxAgeDays: 30 },
      { signing: MOUNTED_SIGNING },
    );
    const exported = exportOver(document, { signing: { mode: "none" } });
    expect(exportedValue(exported, "signing")).toEqual({
      mode: "certificate",
      partner_fingerprint: PARTNER_FINGERPRINT,
      identity_file: MOUNTED_SIGNING.identityFile,
    });
    expect(carriedThroughFields(document)).toEqual([]);
  });

  test("a certificate block handed off as read with the party name removed names linkage_terms.identity", () => {
    const document = mountedDocument(
      { tokenMaxAgeDays: 30 },
      { signing: MOUNTED_SIGNING },
    );
    const { identity: _removed, ...termsWithoutIdentity } = validLinkageTerms();
    const handoff = handoffOver(document, {
      linkageTerms: termsWithoutIdentity,
      signing: { mode: "none" },
    });
    expect(handoff.signingSettingsToSet).toEqual(["linkage_terms.identity"]);
    if (handoff.template.kind !== "config")
      throw new Error("an exchange hand-off composed no template");
    expect(exportedValue(handoff.template.yaml, "signing.mode")).toBe(
      "certificate",
    );
    expect(
      exportedValue(handoff.template.yaml, "linkage_terms.identity"),
    ).toBeUndefined();
  });

  test("a certificate block handed off as read with no identity file names signing.identity_file", () => {
    const { identityFile: _unset, ...signingWithoutIdentityFile } =
      MOUNTED_SIGNING;
    const document = mountedDocument(
      { tokenMaxAgeDays: 30 },
      { signing: signingWithoutIdentityFile },
    );
    const { identity: _removed, ...termsWithoutIdentity } = validLinkageTerms();
    expect(
      handoffOver(document, { signing: { mode: "none" } }).signingSettingsToSet,
    ).toEqual(["signing.identity_file"]);
    expect(
      handoffOver(document, {
        linkageTerms: termsWithoutIdentity,
        signing: { mode: "none" },
      }).signingSettingsToSet,
    ).toEqual(["linkage_terms.identity", "signing.identity_file"]);
  });

  test("a pairable certificate block names no setting and hands off unchanged", () => {
    const document = mountedDocument(
      { tokenMaxAgeDays: 30 },
      { signing: MOUNTED_SIGNING },
    );
    const handoff = handoffOver(document, { signing: { mode: "none" } });
    expect(handoff.signingSettingsToSet).toBeUndefined();
    if (handoff.template.kind !== "config")
      throw new Error("an exchange hand-off composed no template");
    expect(exportedValue(handoff.template.yaml, "signing")).toEqual({
      mode: "certificate",
      partner_fingerprint: PARTNER_FINGERPRINT,
      identity_file: MOUNTED_SIGNING.identityFile,
    });
    expect(
      handoffOver(mountedDocument({ tokenMaxAgeDays: 30 }), {
        signing: { mode: "certificate" },
      }).signingSettingsToSet,
    ).toBeUndefined();
  });

  test("a signed run over an unconverted file with no signing block names the placeholder identity", () => {
    const document = mountedDocument({ tokenMaxAgeDays: 30 });
    const exported = exportOver(document, {
      signing: { mode: "certificate" },
    });
    expect(exportedValue(exported, "signing")).toEqual({
      mode: "certificate",
      identity_file: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
    });
  });

  test("an unconverted export keeps a signing block under a mode left unchanged", () => {
    const signing = {
      mode: "none" as const,
      identityFile: MOUNTED_SIGNING.identityFile,
    };
    const document = mountedDocument({ tokenMaxAgeDays: 30 }, { signing });
    const exported = exportOver(document, { signing: { mode: "none" } });
    expect(exportedValue(exported, "signing.mode")).toBe("none");
    expect(exportedValue(exported, "signing.identity_file")).toBe(
      MOUNTED_SIGNING.identityFile,
    );
  });

  test("a converted export states the console's signing identity and no receipt file", () => {
    const document = mountedDocument(
      { tokenMaxAgeDays: 30 },
      { signing: MOUNTED_SIGNING },
    );
    const pinned: ComposedJobSigningChoice = {
      mode: "certificate",
      partnerFingerprint: PARTNER_FINGERPRINT,
    };
    const exported = exportOver(document, { signing: pinned }, true);
    expect(exportedValue(exported, "signing.identity_file")).toBe(
      HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
    );
    expect(exportedValue(exported, "signing.receipt_output")).toBeUndefined();
  });

  test("signing turned off in the console drops a converted signing block", () => {
    const document = mountedDocument(
      { tokenMaxAgeDays: 30 },
      { signing: MOUNTED_SIGNING },
    );
    // No `signing` override: the run's own intent composes no signing block.
    const exported = exportOver(document, {}, true);
    expect(exportedValue(exported, "signing")).toBeUndefined();
    expect(exported).not.toContain("signing:");
  });

  test("a converted export keeps the partner pin the opened file states", () => {
    // The browser states no pin, so the run the server composes takes the
    // opened file's own.
    const document = mountedDocument(
      { tokenMaxAgeDays: 30 },
      { signing: MOUNTED_SIGNING },
    );
    const { signing } = withOpenedPartnerPin(
      validIntent({
        linkageTerms: validLinkageTerms(),
        mountedConfigurationOpened: true,
        signing: { mode: "certificate" },
      }),
      document.signing,
    );
    const exported = exportOver(document, { signing }, true);
    expect(exportedValue(exported, "signing.partner_fingerprint")).toBe(
      PARTNER_FINGERPRINT,
    );
  });

  test.each([
    ["as read", false],
    ["converted", true],
  ])(
    "the hand-off and the run's composed copy keep the opened file's pin mark at its value, %s, and add none to a file without one",
    (_label, converted) => {
      for (const mark of [true, false, undefined]) {
        const document = mountedDocument(
          { tokenMaxAgeDays: 30 },
          {
            signing: {
              ...MOUNTED_SIGNING,
              ...(mark !== undefined && { partnerFingerprintConfirmed: mark }),
            },
          },
        );
        const { signing } = withOpenedPartnerPin(
          validIntent({
            linkageTerms: validLinkageTerms(),
            mountedConfigurationOpened: true,
            signing: { mode: "certificate" },
          }),
          document.signing,
        );
        const exported = exportOver(document, { signing }, converted);
        expect(
          exportedValue(exported, "signing.partner_fingerprint_confirmed"),
        ).toBe(mark);
        const runCopy = parseExchangeSpec(
          parseSensitiveYaml(
            composeConfigDocument(
              validIntent({ linkageTerms: validLinkageTerms(), signing }),
              "/srv/rendezvous",
              undefined,
              "/run/signing/identity.json",
            ),
            "run copy",
          ),
        );
        expect(runCopy.signing?.partnerFingerprintConfirmed).toBe(mark);
      }
    },
  );

  test("a converted composition wins over the document it was opened from", () => {
    const exported = exportOver(
      mountedDocument({ tokenMaxAgeDays: 30 }),
      {},
      true,
    );
    expect(exported).not.toContain(MOUNTED_RENDEZVOUS_PATH);
    expect(exported).toContain(HANDOFF_SHARED_DIRECTORY_PLACEHOLDER);
  });

  test("the hand-off states which folder and signing paths it holds as read", () => {
    const document = mountedDocument(
      { tokenMaxAgeDays: 30 },
      { signing: MOUNTED_SIGNING },
    );
    expect(
      handoffOver(document, { signing: { mode: "none" } }).pathsAsRead,
    ).toEqual({ credential: false, sharedDirectory: true, signing: true });
    expect(
      handoffOver(document, { signing: { mode: "none" } }, true).pathsAsRead,
    ).toEqual({ credential: false, sharedDirectory: false, signing: false });
    expect(handoffOver(undefined).pathsAsRead).toEqual({
      credential: false,
      sharedDirectory: false,
      signing: false,
    });
  });

  test("a split folder pair as read is a shared directory as read", () => {
    const document = parseExchangeSpec({
      connection: {
        channel: "filedrop",
        inboundPath: "/srv/partner-in",
        outboundPath: "/srv/partner-out",
        options: RETAIN_OPTIONS,
      },
      linkageTerms: validLinkageTerms(),
    });
    expect(
      handoffOver(document, { options: RETAIN_OPTIONS }).pathsAsRead
        .sharedDirectory,
    ).toBe(true);
  });

  test("a signed run given the placeholder identity holds no signing path as read", () => {
    const handoff = handoffOver(mountedDocument({ tokenMaxAgeDays: 30 }), {
      signing: { mode: "certificate" },
    });
    expect(handoff.pathsAsRead.signing).toBe(false);
    expect(handoff.pathsAsRead.sharedDirectory).toBe(true);
  });

  test("a folder the file names as the placeholder is not a folder as read", () => {
    const document = parseExchangeSpec({
      connection: {
        channel: "filedrop",
        path: HANDOFF_SHARED_DIRECTORY_PLACEHOLDER,
      },
      linkageTerms: validLinkageTerms(),
    });
    expect(handoffOver(document).pathsAsRead.sharedDirectory).toBe(false);
  });

  test("an unconverted export of a document with every setting edited is that document with exactly those edits", () => {
    const metadata = (description: string) =>
      [
        { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
        {
          name: "program",
          type: "other",
          role: "payload",
          isPayload: true,
          description,
        },
      ] as const;
    const standardization = (input: string) => [
      { output: "ssn", input, steps: [{ function: "trim" }] },
    ];
    const document = openedThroughTheConsole(
      { tokenMaxAgeDays: 30 },
      {
        connection: {
          channel: "filedrop",
          path: MOUNTED_RENDEZVOUS_PATH,
          options: {
            ...RETAIN_OPTIONS,
            pollIntervalMs: 2_000,
            peerId: "county",
          },
        },
        metadata: metadata("Program enrolled in"),
        standardization: standardization("SSN"),
        expectedPartnerDeduplicate: true,
        includeOwnColumns: "disclosed",
        csvDelimiter: "|",
        retentionDisposition: "Filed for seven years.",
        signing: MOUNTED_SIGNING,
      },
    );
    const terms = document.linkageTerms;
    const edits = {
      linkageTerms: {
        ...terms,
        identity: "County Health West",
        linkageStrategy: "single-pass" as const,
        output: { expectsOutput: true, shareWithPartner: false },
        deduplicate: true,
        linkageKeys: terms.linkageKeys.slice(1),
        payload: {
          send: [{ name: "program" }],
          receive: [{ name: "outcome" }],
        },
        legalAgreement: {
          reference: "MOU-2026-0043",
          purpose: "Program audit",
          expirationDate: "2028-06-30",
        },
      },
      metadata: metadata("Program at intake"),
      standardization: standardization("SOCIAL"),
      includeOwnColumns: "all" as const,
      csvDelimiter: "\t",
      retentionDisposition: "Destroyed after 90 days.",
    };
    const options = {
      ...RETAIN_OPTIONS,
      pollIntervalMs: 5_000,
      peerId: "county-west",
      peerTimeoutMs: 900_000,
      serverConnectTimeoutMs: 45_000,
      unexpectedFiles: "ignore" as const,
    };

    const exported = exportOver(document, {
      ...edits,
      metadata: [...edits.metadata],
      ...authoringStateFromDocument(disclosedDocument(document)).records,
      options,
      signing: { mode: "certificate" },
      tokenMaxAgeDays: 90,
    });

    expect(
      parseExchangeSpec(parseSensitiveYaml(exported, "export parity")),
    ).toEqual({
      formatVersion: 1,
      ...document,
      ...edits,
      connection: { ...document.connection, options },
      signing: MOUNTED_SIGNING,
      authentication: { tokenMaxAgeDays: 90 },
    });
  });

  test("write_without_renaming survives the load, the run and the hand-off", () => {
    const document = openedThroughTheConsole(
      {},
      {
        connection: {
          channel: "filedrop",
          path: MOUNTED_RENDEZVOUS_PATH,
          options: { writeWithoutRenaming: true },
        },
      },
    );
    expect(carriedThroughFields(document)).toEqual([]);
    const { exchangeFiles } = authoringStateFromDocument(
      disclosedDocument(document),
    );
    const options = exchangeFilesOptions(exchangeFiles, CONFIG_EXCHANGE_FILES);
    expect(options).toEqual({ writeWithoutRenaming: true });

    const run = parseExchangeSpec(
      parseSensitiveYaml(
        composeConfigDocument(
          validIntent({ linkageTerms: validLinkageTerms(), options }),
          "/data/rendezvous",
        ),
        "run composition",
      ),
    );
    expect(run.connection).toMatchObject({
      options: { writeWithoutRenaming: true },
    });
    expect(
      exportedValue(
        exportOver(document, { options }),
        "connection.options.write_without_renaming",
      ),
    ).toBe(true);
  });

  test("a peer_id holding fields survives the load, the run and the hand-off as written", () => {
    const fileOptions = {
      timestampInFilename: true,
      peerId: "clinic-a_%Y%m%d-%H%M%S-%K",
    };
    const document = openedThroughTheConsole(
      {},
      {
        connection: {
          channel: "filedrop",
          path: MOUNTED_RENDEZVOUS_PATH,
          options: fileOptions,
        },
      },
    );
    expect(carriedThroughFields(document)).toEqual([]);
    const { exchangeFiles } = authoringStateFromDocument(
      disclosedDocument(document),
    );
    expect(exchangeFilesProblems(exchangeFiles, CONFIG_EXCHANGE_FILES)).toEqual(
      [],
    );
    const options = exchangeFilesOptions(exchangeFiles, CONFIG_EXCHANGE_FILES);
    expect(options).toEqual(fileOptions);
    expect(
      jobCreateIntentSchema.safeParse(
        validIntent({ linkageTerms: validLinkageTerms(), options }),
      ).success,
    ).toBe(true);

    const run = parseExchangeSpec(
      parseSensitiveYaml(
        composeConfigDocument(
          validIntent({ linkageTerms: validLinkageTerms(), options }),
          "/data/rendezvous",
        ),
        "run composition",
      ),
    );
    expect(run.connection).toMatchObject({ options: fileOptions });
    expect(
      exportedValue(
        exportOver(document, { options }),
        "connection.options.peer_id",
      ),
    ).toBe("clinic-a_%Y%m%d-%H%M%S-%K");
  });

  test("a shared secret in the document reaches no export", () => {
    // The load refuses a document stating one, so this states it past that
    // refusal, beside a run that composes an authentication block of its own.
    const exported = exportOver(
      mountedDocument({
        sharedSecret: RUN_SHARED_SECRET,
        expires: "2026-12-31T00:00:00.000Z",
        tokenMaxAgeDays: 30,
      }),
      { tokenMaxAgeDays: 7 },
    );
    expect(exported).not.toContain(RUN_SHARED_SECRET);
    expect(exported).not.toContain("shared_secret");
    expect(exported).not.toContain("expires");
    expect(exported).toContain("token_max_age_days: 7");
  });

  test("a console that opened no configuration exports its composition", () => {
    expect(exportOver(undefined)).not.toContain("authentication");
  });
});

describe("the sftp credential paths a loaded configuration keeps in the export", () => {
  /** The credential files the console run was pointed at, which are container
   * paths and reach no template. */
  const RUN_PASSWORD_PATH = "@/run/secrets/password";
  const RUN_KEY_PATH = "@/run/secrets/id_ed25519";
  const RUN_PASSPHRASE_PATH = "@/run/secrets/passphrase";

  /** A mounted sftp document whose server states `credential`. */
  function sftpDocument(credential: Record<string, string>): ExchangeSpec {
    return parseExchangeSpec({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          ...credential,
        },
      },
      linkageTerms: validLinkageTerms(),
    });
  }

  /** The exported `connection.server` of a run over `document` with the run's
   * own credential `runCredential`. */
  function exportedServer(
    document: ExchangeSpec,
    runCredential: Partial<JobSftpServerEntry>,
    converted: boolean,
  ): Record<string, unknown> {
    const handoff = buildJobHandoff(
      validSftpIntent({ linkageTerms: validLinkageTerms() }),
      {
        host: "sftp.example.org",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        ...runCredential,
      },
      {
        credentialPasted: false,
        filedropSplit: false,
        mountedDocument: document,
        mountedDocumentConverted: converted,
      },
    );
    if (handoff.template.kind !== "config")
      throw new Error("an exchange hand-off composed no template");
    return composedServer(handoff.template.yaml);
  }

  /** The full rendered hand-off YAML of a run over `document` with the run's own
   * credential `runCredential`, for the assertion that an inline mounted-document
   * value never reaches the template TEXT (composedServer only checks the parsed
   * field, and a leak anywhere in the file is what a no-leak assertion holds). */
  function exportedYaml(
    document: ExchangeSpec,
    runCredential: Partial<JobSftpServerEntry>,
    converted: boolean,
  ): string {
    const handoff = buildJobHandoff(
      validSftpIntent({ linkageTerms: validLinkageTerms() }),
      {
        host: "sftp.example.org",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        ...runCredential,
      },
      {
        credentialPasted: false,
        filedropSplit: false,
        mountedDocument: document,
        mountedDocumentConverted: converted,
      },
    );
    if (handoff.template.kind !== "config")
      throw new Error("an exchange hand-off composed no template");
    return handoff.template.yaml;
  }

  test("an unconverted export states the password path as read", () => {
    const server = exportedServer(
      sftpDocument({ password: "@/home/operator/.alcove/password" }),
      { password: RUN_PASSWORD_PATH },
      false,
    );
    expect(server.password).toBe("@/home/operator/.alcove/password");
  });

  test("an unconverted export states the private key and passphrase paths as read", () => {
    const server = exportedServer(
      sftpDocument({
        privateKey: "@/home/operator/.ssh/id_ed25519",
        privateKeyPassphrase: "@/home/operator/.ssh/passphrase",
      }),
      { privateKey: RUN_KEY_PATH, privateKeyPassphrase: RUN_PASSPHRASE_PATH },
      false,
    );
    expect(server.private_key).toBe("@/home/operator/.ssh/id_ed25519");
    expect(server.private_key_passphrase).toBe(
      "@/home/operator/.ssh/passphrase",
    );
  });

  test("a converted export states the placeholders for all three credential paths", () => {
    const password = exportedServer(
      sftpDocument({ password: "@/home/operator/.alcove/password" }),
      { password: RUN_PASSWORD_PATH },
      true,
    );
    expect(password.password).toBe(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
    const key = exportedServer(
      sftpDocument({
        privateKey: "@/home/operator/.ssh/id_ed25519",
        privateKeyPassphrase: "@/home/operator/.ssh/passphrase",
      }),
      { privateKey: RUN_KEY_PATH, privateKeyPassphrase: RUN_PASSPHRASE_PATH },
      true,
    );
    expect(key.private_key).toBe(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
    expect(key.private_key_passphrase).toBe(
      HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
    );
  });

  test("an inline credential in the document reaches no export", () => {
    const inlinePassword = "an-inline-password-value";
    const server = exportedServer(
      sftpDocument({ password: inlinePassword }),
      { password: RUN_PASSWORD_PATH },
      false,
    );
    expect(server.password).toBe(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
  });

  test("an inline private key and passphrase in the document reach no export", () => {
    const inlinePrivateKey = "an-inline-private-key-value";
    const inlinePassphrase = "an-inline-passphrase-value";
    const yaml = exportedYaml(
      sftpDocument({
        privateKey: inlinePrivateKey,
        privateKeyPassphrase: inlinePassphrase,
      }),
      { privateKey: RUN_KEY_PATH, privateKeyPassphrase: RUN_PASSPHRASE_PATH },
      false,
    );
    expect(yaml).not.toContain(inlinePrivateKey);
    expect(yaml).not.toContain(inlinePassphrase);
    const server = composedServer(yaml);
    expect(server.private_key).toBe(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
    expect(server.private_key_passphrase).toBe(
      HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
    );
  });

  test("a converted export states placeholders over inline document credentials", () => {
    const inlinePassword = "an-inline-password-value";
    const passwordYaml = exportedYaml(
      sftpDocument({ password: inlinePassword }),
      { password: RUN_PASSWORD_PATH },
      true,
    );
    expect(passwordYaml).not.toContain(inlinePassword);
    expect(composedServer(passwordYaml).password).toBe(
      HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
    );

    const inlinePrivateKey = "an-inline-private-key-value";
    const inlinePassphrase = "an-inline-passphrase-value";
    const keyYaml = exportedYaml(
      sftpDocument({
        privateKey: inlinePrivateKey,
        privateKeyPassphrase: inlinePassphrase,
      }),
      { privateKey: RUN_KEY_PATH, privateKeyPassphrase: RUN_PASSPHRASE_PATH },
      true,
    );
    expect(keyYaml).not.toContain(inlinePrivateKey);
    expect(keyYaml).not.toContain(inlinePassphrase);
    const key = composedServer(keyYaml);
    expect(key.private_key).toBe(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
    expect(key.private_key_passphrase).toBe(
      HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
    );
  });

  test("an unconverted export carries an @path key but not an inline passphrase", () => {
    const inlinePassphrase = "an-inline-passphrase-value";
    const yaml = exportedYaml(
      sftpDocument({
        privateKey: "@/home/operator/.ssh/id_ed25519",
        privateKeyPassphrase: inlinePassphrase,
      }),
      { privateKey: RUN_KEY_PATH, privateKeyPassphrase: RUN_PASSPHRASE_PATH },
      false,
    );
    expect(yaml).not.toContain(inlinePassphrase);
    const server = composedServer(yaml);
    expect(server.private_key).toBe("@/home/operator/.ssh/id_ed25519");
    expect(server.private_key_passphrase).toBe(
      HANDOFF_PASSPHRASE_PATH_PLACEHOLDER,
    );
  });

  /** Which paths the hand-off of a run over `document` holds as read. */
  function pathsAsReadOver(
    document: ExchangeSpec,
    runCredential: Partial<JobSftpServerEntry>,
    converted: boolean,
  ): JobHandoff["pathsAsRead"] {
    return buildJobHandoff(
      validSftpIntent({ linkageTerms: validLinkageTerms() }),
      {
        host: "sftp.example.org",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        ...runCredential,
      },
      {
        credentialPasted: false,
        filedropSplit: false,
        mountedDocument: document,
        mountedDocumentConverted: converted,
      },
    ).pathsAsRead;
  }

  test("the hand-off states the credential paths as read unconverted and not once converted", () => {
    const document = sftpDocument({
      privateKey: "@/home/operator/.ssh/id_ed25519",
      privateKeyPassphrase: "@/home/operator/.ssh/passphrase",
    });
    const run = {
      privateKey: RUN_KEY_PATH,
      privateKeyPassphrase: RUN_PASSPHRASE_PATH,
    };
    expect(pathsAsReadOver(document, run, false)).toEqual({
      credential: true,
      sharedDirectory: false,
      signing: false,
    });
    expect(pathsAsReadOver(document, run, true).credential).toBe(false);
  });

  test("a credential path left a placeholder is not a credential as read", () => {
    expect(
      pathsAsReadOver(
        sftpDocument({
          privateKey: "@/home/operator/.ssh/id_ed25519",
          privateKeyPassphrase: "an-inline-passphrase-value",
        }),
        { privateKey: RUN_KEY_PATH, privateKeyPassphrase: RUN_PASSPHRASE_PATH },
        false,
      ).credential,
    ).toBe(false);
    expect(
      pathsAsReadOver(
        sftpDocument({ password: "@/home/operator/.alcove/password" }),
        { privateKey: RUN_KEY_PATH },
        false,
      ).credential,
    ).toBe(false);
  });

  test("a sign-in method the run changed keeps the run's placeholder", () => {
    const server = exportedServer(
      sftpDocument({ password: "@/home/operator/.alcove/password" }),
      { privateKey: RUN_KEY_PATH },
      false,
    );
    expect(server.password).toBeUndefined();
    expect(server.private_key).toBe(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
  });
});

describe("the blocks the export holds from the mounted document are pinned", () => {
  // key_store is held as read: its schema admits no credential value, only an
  // @path reference to the token file the platform mounts.
  test("authentication, the informational about block and key_store are the only blocks held outside the composed ones", () => {
    const held = Object.keys(ExchangeSpecSchema.shape)
      .map((key) => snakeizeKey(key))
      .filter((key) => !COMPOSED_BLOCKS.has(key))
      .sort();
    expect(
      held,
      "the hand-off holds every top-level block of the mounted document that " +
        "sits outside COMPOSED_BLOCKS, so a new block in core's " +
        "ExchangeSpecSchema must be either composed by this console or added " +
        "to the load's credential-name refusals (credentialFieldsNotAdopted) " +
        "before it may be held.",
    ).toEqual(["about", "authentication", "key_store"]);
  });
});
