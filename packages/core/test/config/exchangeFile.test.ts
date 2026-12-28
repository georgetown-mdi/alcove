import { ZodError } from "zod";
import type { z } from "zod";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

import {
  mintExchangeFile,
  mintExchangeSpec,
  connectionFromLocator,
} from "../../src/config/exchangeFile.ts";
import type {
  ExchangeFileInput,
  WebRTCExchangeLocator,
} from "../../src/config/exchangeFile.ts";
import { PLACEHOLDER_SSH_USERNAME } from "../../src/config/endpointProducer.ts";
import {
  EXCHANGE_FILE_VERSION_POLICY,
  atLowestExchangeFileVersion,
  parseExchangeSpec,
  safeParseExchangeSpec,
  ExchangeSpecSchema,
  type ExchangeSpec,
} from "../../src/config/exchangeSpec.ts";
import { serializeExchangeDocument } from "../../src/config/exchangeDocument.ts";
import type { FormatVersionPolicy } from "@alcove/document-schema/formatVersion";
import {
  camelizeKeys,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";

// A minimal, valid set of linkage terms shared across cases -- the mint layer
// puts these into the config verbatim; they are not the thing under test.
const baseTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "Inviter",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

// The retain trio a split-directory exchange requires; used to keep the split
// cases valid (the schema rejects a split pair without retain mode).
const retainOptions: FileSyncOptions = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};

// A minimal, valid column-metadata block for the passthrough cases.
const baseMetadata = [
  {
    name: "ssn",
    type: "ssn" as const,
    role: "linkage" as const,
    isPayload: false,
  },
];

// --- Round-trip: minted YAML re-parses equal to the assembled spec -----------

test("mintExchangeFile: an sftp config re-parses (camelize + schema) equal to the assembled spec", () => {
  const yaml = mintExchangeFile({
    connection: {
      channel: "sftp",
      host: "sftp.example.org",
      port: 2222,
      path: "/exchanges/drop",
    },
    linkageTerms: baseTerms,
  });

  // The minted YAML must load through the schema's own parse path unchanged.
  const reparsed = parseExchangeSpec(parseYaml(yaml));
  // What the mint layer asserted internally is exactly what the schema returns
  // for the assembled spec: build that expected spec the same way and compare.
  const expected = ExchangeSpecSchema.parse({
    formatVersion: 1,
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        username: PLACEHOLDER_SSH_USERNAME,
        port: 2222,
        path: "/exchanges/drop",
      },
    },
    linkageTerms: baseTerms,
  });
  expect(reparsed).toEqual(expected);
});

test("mintExchangeFile: the serialized YAML is snake_case and has the placeholder username", () => {
  const yaml = mintExchangeFile({
    connection: { channel: "sftp", host: "sftp.example.org" },
    linkageTerms: baseTerms,
  });
  const raw = parseYaml(yaml) as Record<string, unknown>;
  const connection = raw["connection"] as Record<string, unknown>;
  const server = connection["server"] as Record<string, unknown>;
  expect(raw).toHaveProperty("linkage_terms");
  expect(raw).not.toHaveProperty("linkageTerms");
  // The one identity field a locator cannot hold is seeded for the operator.
  expect(server["username"]).toBe(PLACEHOLDER_SSH_USERNAME);
  expect(server["host"]).toBe("sftp.example.org");
});

test.each([
  ["one fingerprint", `SHA256:${"A".repeat(43)}`],
  [
    "two fingerprints",
    [`SHA256:${"A".repeat(43)}`, `SHA256:${"B".repeat(42)}A`],
  ],
])(
  "mintExchangeFile: a known username and %s are written as given",
  (_label, hostKeyFingerprint) => {
    const yaml = mintExchangeFile({
      connection: {
        channel: "sftp",
        host: "sftp.example.org",
        port: 2222,
        username: "riverbend\\ana 7",
        hostKeyFingerprint,
      },
      linkageTerms: baseTerms,
    });
    expect(yaml).not.toContain(PLACEHOLDER_SSH_USERNAME);
    expect(parseExchangeSpec(parseYaml(yaml)).connection).toEqual({
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        port: 2222,
        username: "riverbend\\ana 7",
        hostKeyFingerprint,
      },
    });
  },
);

test.each([
  "password",
  "privateKey",
  "privateKeyPassphrase",
  "keyboardInteractive",
])("mintExchangeFile: %s past the type does not reach the file", (field) => {
  const yaml = mintExchangeFile({
    connection: {
      channel: "sftp",
      host: "sftp.example.org",
      username: "ana",
      [field]: "example-credential",
    },
    linkageTerms: baseTerms,
  });
  expect(yaml).not.toContain("example-credential");
});

test("connectionFromLocator: a username and a fingerprint are outside the locator", () => {
  const connection = {
    channel: "sftp",
    host: "sftp.example.org",
    username: "ana",
    hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
  } as const;
  expect(connectionFromLocator(connection)).toEqual({
    channel: "sftp",
    server: { host: "sftp.example.org", username: PLACEHOLDER_SSH_USERNAME },
  });
});

// --- Filedrop minting --------------------------------------------------------

test("mintExchangeFile: a filedrop config has the shared directory and no server block", () => {
  const yaml = mintExchangeFile({
    connection: { channel: "filedrop", path: "/mnt/share/drop" },
    linkageTerms: baseTerms,
  });
  const reparsed = parseExchangeSpec(parseYaml(yaml));
  expect(reparsed.connection).toEqual({
    channel: "filedrop",
    path: "/mnt/share/drop",
  });
});

// --- Split-directory pair minting --------------------------------------------

test("mintExchangeFile: an sftp split pair is held verbatim under server", () => {
  const yaml = mintExchangeFile({
    connection: {
      channel: "sftp",
      host: "sftp.example.org",
      inboundPath: "/exchanges/in",
      outboundPath: "/exchanges/out",
      options: retainOptions,
    },
    linkageTerms: baseTerms,
  });
  const reparsed = parseExchangeSpec(parseYaml(yaml));
  if (reparsed.connection.channel !== "sftp")
    throw new Error("expected sftp connection");
  expect(reparsed.connection.server.inboundPath).toBe("/exchanges/in");
  expect(reparsed.connection.server.outboundPath).toBe("/exchanges/out");
  expect(reparsed.connection.server.path).toBeUndefined();
  expect(reparsed.connection.server.username).toBe(PLACEHOLDER_SSH_USERNAME);
});

test("mintExchangeFile: a filedrop split pair is held at the top level", () => {
  const yaml = mintExchangeFile({
    connection: {
      channel: "filedrop",
      inboundPath: "/mnt/in",
      outboundPath: "/mnt/out",
      options: retainOptions,
    },
    linkageTerms: baseTerms,
  });
  const reparsed = parseExchangeSpec(parseYaml(yaml));
  if (reparsed.connection.channel !== "filedrop")
    throw new Error("expected filedrop connection");
  expect(reparsed.connection.inboundPath).toBe("/mnt/in");
  expect(reparsed.connection.outboundPath).toBe("/mnt/out");
  expect(reparsed.connection.path).toBeUndefined();
});

// --- Options and optional-block passthrough ----------------------------------

test("mintExchangeFile: FileSyncOptions, metadata, standardization, and the partner deduplicate pass through", () => {
  const input: ExchangeFileInput = {
    connection: {
      channel: "sftp",
      host: "sftp.example.org",
      path: "/drop",
      options: { pollIntervalMs: 3000, connectionPerPoll: true },
    },
    linkageTerms: baseTerms,
    metadata: baseMetadata,
    standardization: [
      { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
    ],
    expectedPartnerDeduplicate: false,
  };
  const yaml = mintExchangeFile(input);
  const reparsed = parseExchangeSpec(parseYaml(yaml));

  if (reparsed.connection.channel !== "sftp")
    throw new Error("expected sftp connection");
  expect(reparsed.connection.options?.pollIntervalMs).toBe(3000);
  expect(reparsed.connection.options?.connectionPerPoll).toBe(true);
  expect(reparsed.metadata).toEqual(baseMetadata);
  expect(reparsed.standardization).toBeDefined();
  // The terms-side commitment survives the snake_case wire form as `false`
  // rather than as an absent key: absent would bind nothing, which is the
  // state the acceptance is persisting to avoid.
  expect(parseYaml(yaml)).toHaveProperty("expected_partner_deduplicate", false);
  expect(reparsed.expectedPartnerDeduplicate).toBe(false);
});

test("mintExchangeFile: absent optional blocks are omitted keys, not explicit nulls", () => {
  const yaml = mintExchangeFile({
    connection: { channel: "filedrop", path: "/mnt/share/drop" },
    linkageTerms: baseTerms,
  });
  const raw = parseYaml(yaml) as Record<string, unknown>;
  // An omitted optional is an absent key -- not `metadata: null`, which would
  // re-parse differently than the assembled spec.
  expect(raw).not.toHaveProperty("metadata");
  expect(raw).not.toHaveProperty("standardization");
  expect(raw).not.toHaveProperty("expected_partner_deduplicate");
  // Never an authentication block: the secret rides only the invitation code.
  expect(raw).not.toHaveProperty("authentication");
});

// --- Negative: no credential field can appear in a minted file ---------------

test("mintExchangeFile: no credential field appears anywhere in a maximal minted YAML", () => {
  // Fill every optional the input type admits, so the maximal serialized form is
  // swept for credential/secret leakage. The input TYPE has no credential field,
  // so there is no way to smuggle one in -- a smuggling attempt would not
  // typecheck (compile-time documentation); this asserts the property over the
  // serialized string too, the board's explicit negative requirement.
  const yaml = mintExchangeFile({
    connection: {
      channel: "sftp",
      host: "sftp.example.org",
      port: 2222,
      inboundPath: "/exchanges/in",
      outboundPath: "/exchanges/out",
      options: retainOptions,
    },
    linkageTerms: baseTerms,
    metadata: baseMetadata,
    standardization: [
      { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
    ],
    expectedPartnerDeduplicate: false,
  });

  for (const forbidden of [
    "password",
    "private_key",
    "private_key_passphrase",
    "authentication",
    "bearer",
  ])
    expect(yaml).not.toContain(forbidden);
});

// --- Fail loudly on an invalid assembled spec --------------------------------

test("mintExchangeFile: an invalid locator fails loudly with a ZodError at mint", () => {
  // A split pair whose halves are equal is rejected by the connection schema.
  // The mint validates before serializing, so the failure shows here, not
  // later at the CLI's config load.
  expect(() =>
    mintExchangeFile({
      connection: {
        channel: "filedrop",
        inboundPath: "/mnt/same",
        outboundPath: "/mnt/same",
        options: retainOptions,
      },
      linkageTerms: baseTerms,
    }),
  ).toThrow(ZodError);
});

test("mintExchangeFile: a control character in a name fails loudly at mint", () => {
  // The exchange-file schema embeds LinkageTermsSchema, so the name shape reaches
  // the artifact a browser composes and the CLI later loads: a name the CLI's own
  // config load would refuse cannot be written into the file at all.
  expect(() =>
    mintExchangeFile({
      connection: { channel: "sftp", host: "h.example.org", path: "/drop" },
      linkageTerms: {
        ...baseTerms,
        payload: { send: [{ name: "risk\u0007score" }] },
      },
    }),
  ).toThrow(ZodError);
});

test("mintExchangeFile: an empty split_on delimiter fails loudly at mint, in a key and in the cleaning", () => {
  const splitOnNothing = [{ function: "split_on", params: { delimiter: "" } }];
  const refusal = /split_on delimiter must not match the empty string/;
  const connection = {
    channel: "sftp" as const,
    host: "h.example.org",
    path: "/drop",
  };
  expect(() =>
    mintExchangeFile({
      connection,
      linkageTerms: {
        ...baseTerms,
        linkageKeys: [
          {
            name: "SSN",
            elements: [{ field: "ssn", transform: splitOnNothing }],
          },
        ],
      },
    }),
  ).toThrow(refusal);
  expect(() =>
    mintExchangeFile({
      connection,
      linkageTerms: baseTerms,
      standardization: [{ output: "ssn", input: "SSN", steps: splitOnNothing }],
    }),
  ).toThrow(refusal);
});

test("mintExchangeFile: an empty sftp host fails loudly at mint", () => {
  expect(() =>
    mintExchangeFile({
      connection: { channel: "sftp", host: "" },
      linkageTerms: baseTerms,
    }),
  ).toThrow(ZodError);
});

// The assembled camelCase spec and its re-camelized snake_case serialization must
// be the same spec: this is the round-trip identity the mint layer guarantees.
test("mintExchangeFile: camelize(parse(mint(x))) equals the schema parse of the assembled spec", () => {
  const yaml = mintExchangeFile({
    connection: { channel: "sftp", host: "h.example.org", path: "/drop" },
    linkageTerms: baseTerms,
    metadata: baseMetadata,
  });
  const viaYaml = ExchangeSpecSchema.parse(camelizeKeys(parseYaml(yaml)));
  const expected = ExchangeSpecSchema.parse({
    formatVersion: 1,
    connection: {
      channel: "sftp",
      server: {
        host: "h.example.org",
        username: PLACEHOLDER_SSH_USERNAME,
        path: "/drop",
      },
    },
    linkageTerms: baseTerms,
    metadata: baseMetadata,
  });
  expect(viaYaml).toEqual(expected);
});

// --- WebRTC locator expansion (the managed-record composer's arm) ------------

// The credential fields the webrtc connection block CAN hold but the locator
// arm must never emit -- the nested server credentials the flat file-sync
// locators never had to exclude, plus the credential-bearing siblings.
const forbiddenWebrtcKeys = [
  "username",
  "key",
  "turn",
  "providerOptions",
  "provision",
];

test("connectionFromLocator: a webrtc locator expands to a valid webrtc connection block", () => {
  const connection = connectionFromLocator({
    channel: "webrtc",
    host: "peer.example.org",
    port: 9000,
    path: "/alcove",
  });
  // The expansion is exactly the credential-free server locator, nothing more.
  expect(connection).toEqual({
    channel: "webrtc",
    server: { host: "peer.example.org", port: 9000, path: "/alcove" },
  });
  // And it validates as the shared exchange-file schema's own connection would:
  // the parse result (not the raw input) is what a composer persists.
  const spec = ExchangeSpecSchema.parse({
    connection,
    linkageTerms: baseTerms,
  });
  expect(spec.connection).toEqual(connection);
});

test("connectionFromLocator: a minimal webrtc locator omits absent optional fields", () => {
  const connection = connectionFromLocator({
    channel: "webrtc",
    host: "peer.example.org",
  });
  // Absent port/path are omitted keys, not explicit undefined the persist step
  // would render, exactly as the file-sync arms and the mint layer treat them.
  expect(connection).toEqual({
    channel: "webrtc",
    server: { host: "peer.example.org" },
  });
  expect(
    connection.channel === "webrtc" && connection.server,
  ).not.toHaveProperty("port");
  expect(
    connection.channel === "webrtc" && connection.server,
  ).not.toHaveProperty("path");
});

test("connectionFromLocator: no credential field appears in a webrtc expansion, including the nested server", () => {
  const connection = connectionFromLocator({
    channel: "webrtc",
    host: "peer.example.org",
    port: 9000,
    path: "/alcove",
  });
  if (connection.channel !== "webrtc")
    throw new Error("expected webrtc connection");
  // The nested server object is where the PeerJS key and username would live;
  // assert neither is present, and no credential-bearing sibling either.
  for (const forbidden of forbiddenWebrtcKeys) {
    expect(connection.server).not.toHaveProperty(forbidden);
    expect(connection).not.toHaveProperty(forbidden);
  }
  expect(Object.keys(connection.server).sort()).toEqual(
    ["host", "path", "port"].sort(),
  );
});

test("connectionFromLocator: a webrtc locator with a nested server credential is rejected", () => {
  // A whole `server` object on the locator is outside the flat locator
  // allowlist, so a credential nested inside it is rejected, not stripped.
  for (const server of [{ username: "someone" }, { key: "peerjs-secret" }]) {
    const rogue = {
      channel: "webrtc",
      host: "peer.example.org",
      server,
    } as unknown as WebRTCExchangeLocator;
    expect(() => connectionFromLocator(rogue)).toThrow(ZodError);
  }
});

test("connectionFromLocator: every credential-bearing webrtc key is rejected in both casings", () => {
  // The strict locator schema runs on the raw input, before any camelize
  // transform, so snake_case aliases cannot slip past it either.
  const hostileEntries: Array<[string, unknown]> = [
    ["username", "someone"],
    ["key", "peerjs-secret"],
    ["turn", [{ urls: "turn:t.example.org" }]],
    ["providerOptions", { secure: true }],
    ["provider_options", { secure: true }],
    ["options", { debug: 3 }],
  ];
  for (const [hostileKey, value] of hostileEntries) {
    const rogue = {
      channel: "webrtc",
      host: "peer.example.org",
      [hostileKey]: value,
    } as unknown as WebRTCExchangeLocator;
    expect(() => connectionFromLocator(rogue)).toThrow(ZodError);
  }
});

// --- Mint surface stays file-sync-only ---------------------------------------

test("mintExchangeFile: a webrtc locator is not an admissible mint input (compile-time guard)", () => {
  // The mint path is file-sync-only: ExchangeFileInput.connection excludes
  // WebRTCExchangeLocator, so this @ts-expect-error is that guard as a check --
  // if webrtc ever became assignable, the suppression would go unused and
  // typecheck would fail here.
  const input = {
    // @ts-expect-error webrtc is outside the mint's locator input by design
    connection: { channel: "webrtc", host: "peer.example.org" },
    linkageTerms: baseTerms,
  } satisfies ExchangeFileInput;
  // Reference `input` so it is not an unused binding; the assertion under test is
  // the compile-time @ts-expect-error above, not a runtime property.
  expect(input.linkageTerms).toBe(baseTerms);
});

// --- Format version -----------------------------------------------------------

// A later version adding `include_matching_key`, whose absence an older reader
// takes as false, and `retention_disposition`, which has no such value.
const FIELDS_AT_VERSION_2: FormatVersionPolicy = {
  current: 2,
  features: [
    {
      path: ["includeMatchingKey"],
      name: "include_matching_key",
      version: 2,
      oldDefault: false,
    },
    {
      path: ["retentionDisposition"],
      name: "retention_disposition",
      version: 2,
    },
  ],
};

const sftpLocator = {
  channel: "sftp",
  host: "sftp.example.org",
  path: "/drop",
} as const;

function firstIssue(run: () => unknown): z.core.$ZodIssue {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(ZodError);
    return (err as ZodError).issues[0] as z.core.$ZodIssue;
  }
  throw new Error("expected a refusal");
}

test("a minted file states format_version first, and this build reads it", () => {
  const yaml = mintExchangeFile({
    connection: sftpLocator,
    linkageTerms: baseTerms,
  });
  expect(yaml.startsWith("format_version: 1\n")).toBe(true);
  expect(parseExchangeSpec(parseYaml(yaml)).formatVersion).toBe(1);
});

test("a hand-authored file without format_version is read as version 1", () => {
  const raw = parseYaml(
    mintExchangeFile({ connection: sftpLocator, linkageTerms: baseTerms }),
  ) as Record<string, unknown>;
  delete raw["format_version"];
  expect(parseExchangeSpec(raw).formatVersion).toBeUndefined();
});

test("a file using no newer field is minted at version 1 and read by this build", () => {
  const minted = mintExchangeSpec(
    {
      connection: sftpLocator,
      linkageTerms: baseTerms,
      includeMatchingKey: false,
    },
    FIELDS_AT_VERSION_2,
  );
  expect(minted.formatVersion).toBe(1);
  expect(minted).not.toHaveProperty("includeMatchingKey");
  expect(() => parseExchangeSpec(snakeizeKeys(minted))).not.toThrow();
});

test("a file using a newer field is minted at that version, refused by this build by version", () => {
  const { current } = EXCHANGE_FILE_VERSION_POLICY;
  const newerPolicy: FormatVersionPolicy = {
    current: current + 1,
    features: [
      {
        path: ["retentionDisposition"],
        name: "retention_disposition",
        version: current + 1,
      },
    ],
  };
  const minted = snakeizeKeys(
    mintExchangeSpec(
      {
        connection: sftpLocator,
        linkageTerms: baseTerms,
        retentionDisposition: "kept seven years",
      },
      newerPolicy,
    ),
  ) as Record<string, unknown>;
  expect(minted["format_version"]).toBe(current + 1);
  expect(() => parseExchangeSpec(minted, newerPolicy)).not.toThrow();
  expect(firstIssue(() => parseExchangeSpec(minted))).toMatchObject({
    code: "custom",
    path: ["format_version"],
    message:
      `The exchange file is format version ${current + 1}, made by a newer ` +
      `version of Alcove than this one, which reads up to version ${current}. ` +
      "Use the version of Alcove that made the file, or a newer one.",
  });
});

describe("format version 5: allowed_blank_columns", () => {
  const spec: ExchangeSpec = {
    connection: connectionFromLocator(sftpLocator),
    linkageTerms: baseTerms,
    allowedBlankColumns: ["phone", "Client, SSN"],
  };
  // The reader of a build from before the setting.
  const versionFour: FormatVersionPolicy = {
    current: 4,
    features: EXCHANGE_FILE_VERSION_POLICY.features.filter(
      ({ version }) => version <= 4,
    ),
  };

  test("a written file holding it states version 5, which an earlier build refuses by version", () => {
    const yaml = serializeExchangeDocument({ ...spec, formatVersion: 1 });
    expect(yaml.startsWith("format_version: 5\n")).toBe(true);
    expect(parseExchangeSpec(parseYaml(yaml)).allowedBlankColumns).toEqual(
      spec.allowedBlankColumns,
    );
    expect(
      firstIssue(() => parseExchangeSpec(parseYaml(yaml), versionFour)),
    ).toMatchObject({
      path: ["format_version"],
      message:
        "The exchange file is format version 5, made by a newer version of " +
        "Alcove than this one, which reads up to version 4. Use the version " +
        "of Alcove that made the file, or a newer one.",
    });
  });

  test.each([1, 4, undefined])(
    "a file holding it at version %s is read with it",
    (declared) => {
      const parsed = parseExchangeSpec(
        snakeizeKeys(
          declared === undefined ? spec : { formatVersion: declared, ...spec },
        ),
      );
      expect(parsed.formatVersion).toBe(declared);
      expect(parsed.allowedBlankColumns).toEqual(spec.allowedBlankColumns);
    },
  );

  test.each([["phone"], [["" as string]], [["a".repeat(257)]], [[3]]])(
    "%j is refused",
    (value) => {
      expect(
        firstIssue(() =>
          parseExchangeSpec({
            ...(snakeizeKeys(spec) as Record<string, unknown>),
            allowed_blank_columns: value,
          }),
        )?.path[0],
      ).toBe("allowedBlankColumns");
    },
  );
});

describe("format version 2: connection.sftp_relay and key_store", () => {
  const keyStore = {
    backend: "vault",
    address: "https://vault.example.org:8200",
    path: "alcove/agency-b",
    auth: { method: "kubernetes", role: "alcove" },
  } as const;
  const relayUrl = "wss://sftp-relay.example.org/sftp";
  const withRelay = {
    connection: { ...connectionFromLocator(sftpLocator), sftpRelay: relayUrl },
    linkageTerms: baseTerms,
  } as ExchangeSpec;
  const withKeyStore = {
    connection: connectionFromLocator(sftpLocator),
    linkageTerms: baseTerms,
    keyStore,
  } as ExchangeSpec;

  test.each([
    ["connection.sftp_relay", withRelay],
    ["key_store", withKeyStore],
  ])("a written file holding %s states version 2", (_name, spec) => {
    expect(atLowestExchangeFileVersion(spec).formatVersion).toBe(2);
    const yaml = serializeExchangeDocument({ ...spec, formatVersion: 1 });
    expect(yaml.startsWith("format_version: 2\n")).toBe(true);
    expect(parseExchangeSpec(parseYaml(yaml)).formatVersion).toBe(2);
  });

  test("a written file holding neither states version 1", () => {
    const spec = parseExchangeSpec(
      snakeizeKeys({
        formatVersion: 2,
        connection: connectionFromLocator(sftpLocator),
        linkageTerms: baseTerms,
      }),
    );
    expect(spec.formatVersion).toBe(2);
    expect(
      serializeExchangeDocument(spec).startsWith("format_version: 1\n"),
    ).toBe(true);
  });

  test.each([
    ["connection.sftp_relay", withRelay, 1],
    ["connection.sftp_relay", withRelay, undefined],
    ["key_store", withKeyStore, 1],
    ["key_store", withKeyStore, undefined],
  ])(
    "a file holding %s at version %s is read with it",
    (_name, spec, declared) => {
      const raw = snakeizeKeys(
        declared === undefined ? spec : { formatVersion: declared, ...spec },
      );
      const parsed = parseExchangeSpec(raw);
      expect(parsed.formatVersion).toBe(declared);
      expect(parsed.keyStore).toEqual(spec.keyStore);
      expect(parsed.connection).toEqual(spec.connection);
    },
  );
});

test("a declared format_version below what the fields need is refused naming the field and the version", () => {
  const raw = {
    format_version: 1,
    ...(snakeizeKeys(
      mintExchangeSpec({ connection: sftpLocator, linkageTerms: baseTerms }),
    ) as object),
    retention_disposition: "kept seven years",
  };
  const message =
    'The exchange file declares format version 1, but its field "retention_disposition" ' +
    "needs version 2. Set format_version to 2, or remove the field.";
  expect(
    firstIssue(() => parseExchangeSpec(raw, FIELDS_AT_VERSION_2)),
  ).toMatchObject({ path: ["retentionDisposition"], message });
  const result = safeParseExchangeSpec(raw, FIELDS_AT_VERSION_2);
  expect(result.error?.issues[0]?.message).toBe(message);
});

test("an unknown member of the about block is skipped and held", () => {
  const about = { minted_at: "2026-10-31T00:00:00Z", from_a_later_build: 1 };
  const yaml = mintExchangeFile({
    connection: sftpLocator,
    linkageTerms: baseTerms,
    about,
  });
  const parsed = parseExchangeSpec(parseYaml(yaml));
  expect(parsed.about).toEqual(about);
  expect(snakeizeKeys(parsed)).toMatchObject({ about });
});

test("an about block member named __proto__ is skipped, not refused as unread", () => {
  const yaml = mintExchangeFile({
    connection: sftpLocator,
    linkageTerms: baseTerms,
  });
  expect(() =>
    parseExchangeSpec(parseYaml(`${yaml}about:\n  __proto__:\n    a: 1\n`)),
  ).not.toThrow();
});

test("the about block's keys are held as the file spells them, at every depth", () => {
  const about = { myNote: "a", URL: "b", nested: { innerKey: 1 } };
  const raw = {
    ...(snakeizeKeys(
      mintExchangeSpec({ connection: sftpLocator, linkageTerms: baseTerms }),
    ) as object),
    about,
  };
  const parsed = parseExchangeSpec(raw);
  expect(parsed.about).toEqual(about);
  const written = parseYaml(serializeExchangeDocument(parsed)) as {
    about: unknown;
  };
  expect(written.about).toEqual(about);
  expect(parseExchangeSpec(written).about).toEqual(about);
});

test("a field the schema defaults counts toward the version only where the file states it", () => {
  const strategyAtVersion2: FormatVersionPolicy = {
    current: 2,
    features: [
      {
        path: ["linkageTerms", "linkageStrategy"],
        name: "linkage_strategy",
        version: 2,
      },
    ],
  };
  const stating = snakeizeKeys(
    mintExchangeSpec({ connection: sftpLocator, linkageTerms: baseTerms }),
  ) as { linkage_terms: Record<string, unknown> };
  const { linkage_strategy: _strategy, ...termsLeavingItOut } =
    stating.linkage_terms;
  const leaving = { ...stating, linkage_terms: termsLeavingItOut };

  expect(
    parseExchangeSpec(leaving, strategyAtVersion2).linkageTerms.linkageStrategy,
  ).toBe("cascade");
  expect(
    firstIssue(() => parseExchangeSpec(stating, strategyAtVersion2)),
  ).toMatchObject({
    path: ["linkageTerms", "linkageStrategy"],
    message:
      'The exchange file declares format version 1, but its field "linkage_strategy" ' +
      "needs version 2. Set format_version to 2, or remove the field.",
  });
  expect(safeParseExchangeSpec(leaving, strategyAtVersion2).success).toBe(true);
  expect(safeParseExchangeSpec(stating, strategyAtVersion2).success).toBe(
    false,
  );
});

test("only the top-level about block is held verbatim: a transform param named about folds", () => {
  const minted = snakeizeKeys(
    mintExchangeSpec({ connection: sftpLocator, linkageTerms: baseTerms }),
  ) as { linkage_terms: Record<string, unknown> };
  const raw = {
    ...minted,
    linkage_terms: {
      ...minted.linkage_terms,
      linkage_keys: [
        {
          name: "SSN",
          elements: [
            {
              field: "ssn",
              transform: [
                {
                  function: "parse_date",
                  params: {
                    input_format: "MM/DD/YYYY",
                    about: { inner_key: 1 },
                  },
                },
              ],
            },
          ],
        },
      ],
    },
    about: { inner_key: 1 },
  };
  const parsed = parseExchangeSpec(raw);
  expect(
    parsed.linkageTerms.linkageKeys[0]?.elements[0]?.transform?.[0]?.params,
  ).toEqual({ inputFormat: "MM/DD/YYYY", about: { innerKey: 1 } });
  expect(parsed.about).toEqual({ inner_key: 1 });
});

test("an about block holding two spellings of one name is read", () => {
  const about = { my_note: "a", myNote: "b" };
  const raw = {
    ...(snakeizeKeys(
      mintExchangeSpec({ connection: sftpLocator, linkageTerms: baseTerms }),
    ) as object),
    about,
  };
  expect(parseExchangeSpec(raw).about).toEqual(about);
});

test("an unknown semantic member is refused by name as possibly from a newer Alcove", () => {
  const raw = {
    ...(snakeizeKeys(
      mintExchangeSpec({ connection: sftpLocator, linkageTerms: baseTerms }),
    ) as object),
    zz_later_field: true,
  };
  expect(firstIssue(() => parseExchangeSpec(raw)).message).toBe(
    'Unrecognized key: "zz_later_field". If the spelling is intended, the ' +
      "file was made by a newer version of Alcove than this one; use that " +
      "version or a newer one",
  );
});

test("a document written back states first the version its fields need, whatever it declared", () => {
  const loaded = parseExchangeSpec(
    snakeizeKeys({
      connection: connectionFromLocator(sftpLocator),
      linkageTerms: baseTerms,
      includeMatchingKey: false,
    }),
  );
  expect(loaded.formatVersion).toBeUndefined();
  const written = atLowestExchangeFileVersion(loaded, FIELDS_AT_VERSION_2);
  expect(Object.keys(written)[0]).toBe("formatVersion");
  expect(written.formatVersion).toBe(1);
  expect(written).not.toHaveProperty("includeMatchingKey");
  expect(loaded.includeMatchingKey).toBe(false);

  expect(
    atLowestExchangeFileVersion(
      { ...loaded, formatVersion: 2 },
      FIELDS_AT_VERSION_2,
    ).formatVersion,
  ).toBe(1);
  expect(
    atLowestExchangeFileVersion(
      { ...loaded, retentionDisposition: "kept seven years" },
      FIELDS_AT_VERSION_2,
    ).formatVersion,
  ).toBe(2);
});

test("the document writer states the format version of a document that leaves it out", () => {
  const loaded = parseExchangeSpec(
    snakeizeKeys({
      connection: connectionFromLocator(sftpLocator),
      linkageTerms: baseTerms,
    }),
  );
  const yaml = serializeExchangeDocument(loaded);
  expect(yaml.startsWith("format_version: 1\n")).toBe(true);
  expect(parseExchangeSpec(parseYaml(yaml)).formatVersion).toBe(1);
});
