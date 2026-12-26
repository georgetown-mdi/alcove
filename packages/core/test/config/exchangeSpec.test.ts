import { ZodError } from "zod";
import { expect, test } from "vitest";

import {
  EXCHANGE_FILE_VERSION_POLICY,
  NEWER_EXCHANGE_FILE_HINT,
  exchangeFileRefusedAsNewer,
  possiblyNewerSettingIssues,
  parseExchangeSpec,
  parseExchangeSpecAwaitingAddress,
  safeParseExchangeSpec,
} from "../../src/config/exchangeSpec.ts";
import { UNALLOCATED_SERVER_HOST_MESSAGE } from "@alcove/connection-settings/connection";
import {
  METADATA_NAME_SHAPE_MESSAGE,
  safeParseMetadataTheReaderWrote,
} from "@alcove/linkage-terms/metadata";
import { safeParseStandardizationTheReaderWrote } from "@alcove/linkage-terms/standardizationSchema";
import {
  MAX_PAYLOAD_ENTRIES,
  MAX_TEXT_LENGTH,
  MAX_TRANSFORM_PARAM_LENGTH,
  NAME_SHAPE_MESSAGE,
  payloadColumnWrittenIndexes,
  safeParseLinkageTermsTheReaderWrote,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  SPACE_AFTER_COLON_STEP,
  unreadKeyIssues,
} from "@alcove/document-schema/unreadKeys";
import {
  camelizeKeys,
  MAX_NESTING_DEPTH,
  MAX_NODE_COUNT,
} from "@alcove/document-schema/camelizeKeys";
import { minimalSsnTerms } from "../utils/support.ts";

// Minimal valid components used as a base.
const minimalConnection = {
  channel: "webrtc",
  server: { host: "api.peerjs.com" },
};

const minimalSpec = {
  linkageTerms: minimalSsnTerms,
  connection: minimalConnection,
};

// --- Happy path --------------------------------------------------------------

test("parses a minimal valid ExchangeSpec", () => {
  const result = parseExchangeSpec(minimalSpec);
  expect(result.linkageTerms.algorithm).toBe("psi");
  expect(result.connection.channel).toBe("webrtc");
  expect(result.metadata).toBeUndefined();
  expect(result.standardization).toBeUndefined();
});

test("a file whose create-mode server has no host is refused at connection.server.host", () => {
  let raised: unknown;
  try {
    parseExchangeSpec({
      linkageTerms: minimalSsnTerms,
      connection: {
        channel: "sftp",
        server: {
          username: "alice",
          provision: { mode: "create", host: "api.example.org" },
        },
      },
    });
  } catch (err) {
    raised = err;
  }
  expect(raised).toBeInstanceOf(ZodError);
  expect((raised as ZodError).issues).toEqual([
    expect.objectContaining({
      path: ["connection", "server", "host"],
      message: UNALLOCATED_SERVER_HOST_MESSAGE,
    }),
  ]);
});

test.each([
  ["sftp", { username: "alice" }],
  ["webrtc", {}],
])(
  "the awaiting-address reading takes a create-mode %s server with no host, and one with a host as the strict reading does",
  (channel, fields) => {
    const server = {
      ...fields,
      provision: { mode: "create", host: "api.example.org" },
    };
    const file = (host: object) => ({
      linkageTerms: minimalSsnTerms,
      connection: { channel, server: { ...server, ...host } },
    });
    expect(parseExchangeSpecAwaitingAddress(file({})).connection).toEqual({
      channel,
      server,
    });
    const filled = file({ host: "made.example.org" });
    expect(parseExchangeSpecAwaitingAddress(filled)).toEqual(
      parseExchangeSpec(filled),
    );
  },
);

test.each([
  ["no provision block", {}, {}],
  ["a start-mode provision", { provision: { host: "api.example.org" } }, {}],
  [
    "a key the file format does not define",
    { host: "sftp.example.org" },
    { unknown_setting: 1 },
  ],
])(
  "the awaiting-address reading refuses an sftp file with %s as the strict reading does",
  (_name, fields, topLevel) => {
    const file = {
      linkageTerms: minimalSsnTerms,
      connection: { channel: "sftp", server: { username: "a", ...fields } },
      ...topLevel,
    };
    const strict = safeParseExchangeSpec(file);
    expect(strict.success).toBe(false);
    let raised: unknown;
    try {
      parseExchangeSpecAwaitingAddress(file);
    } catch (err) {
      raised = err;
    }
    expect(raised).toBeInstanceOf(ZodError);
    expect((raised as ZodError).issues).toEqual(strict.error?.issues);
  },
);

test("metadata and standardization are optional", () => {
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    metadata: [],
    standardization: [{ output: "last_name", input: "LAST_NAME", steps: [] }],
  });
  expect(result.success).toBe(true);
});

test("key_store is optional and parses to keyStore", () => {
  expect(parseExchangeSpec(minimalSpec).keyStore).toBeUndefined();
  expect(
    parseExchangeSpec({
      ...minimalSpec,
      key_store: {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-b",
        auth: { method: "kubernetes", role: "alcove-agency-b" },
      },
    }).keyStore,
  ).toEqual({
    backend: "vault",
    address: "https://vault.example.org:8200",
    path: "alcove/agency-b",
    auth: { method: "kubernetes", role: "alcove-agency-b" },
  });
});

test("expectedPartnerDeduplicate: the terms-side commitment round-trips both booleans", () => {
  // The acceptance's terms-side binding: a top-level, per-party field (camelCase
  // parsed, snake_case on disk). `false` is a real declaration -- the one a
  // hostile inviter would widen away from by presenting `true` -- so it must
  // survive the parse as `false` and not collapse into the absent state.
  expect(
    parseExchangeSpec({ ...minimalSpec, expected_partner_deduplicate: true })
      .expectedPartnerDeduplicate,
  ).toBe(true);
  expect(
    parseExchangeSpec({ ...minimalSpec, expected_partner_deduplicate: false })
      .expectedPartnerDeduplicate,
  ).toBe(false);
  // Absent means no invitation binding: the two-config case, unchanged.
  expect(
    parseExchangeSpec(minimalSpec).expectedPartnerDeduplicate,
  ).toBeUndefined();
});

test("expectedPartnerDeduplicate: a non-boolean is rejected", () => {
  // The field decides whether a partner's presented cardinality is refused, so a
  // string a hand-edit or a newer minter wrote must fail the parse rather than
  // reach the comparison as a truthy non-boolean.
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    expected_partner_deduplicate: "false",
  });
  expect(result.success).toBe(false);
});

test("parses an ExchangeSpec with an SFTP connection", () => {
  const result = parseExchangeSpec({
    linkageTerms: minimalSsnTerms,
    connection: {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "alcove" },
    },
  });
  expect(result.connection.channel).toBe("sftp");
});

// --- retentionDisposition (self-facing audit pointer) ------------------------

test("retentionDisposition: a note up to MAX_TEXT_LENGTH round-trips", () => {
  const note = "x".repeat(MAX_TEXT_LENGTH);
  const result = parseExchangeSpec({
    ...minimalSpec,
    retention_disposition: note,
  });
  expect(result.retentionDisposition).toBe(note);
});

test("retentionDisposition: a note over MAX_TEXT_LENGTH is rejected", () => {
  // The record schema caps this field at MAX_TEXT_LENGTH; the producer schema
  // matches so an over-long note is rejected here at config time rather than
  // passing config validation only to fail the record build and drop the audit
  // record.
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    retention_disposition: "x".repeat(MAX_TEXT_LENGTH + 1),
  });
  expect(result.success).toBe(false);
});

test("retentionDisposition: an empty note is rejected (absence is the omitted key)", () => {
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    retention_disposition: "",
  });
  expect(result.success).toBe(false);
});

// --- Required fields ---------------------------------------------------------

test("missing connection is rejected", () => {
  const result = safeParseExchangeSpec({ linkageTerms: minimalSsnTerms });
  expect(result.success).toBe(false);
});

test("missing linkageTerms is rejected", () => {
  const result = safeParseExchangeSpec({ connection: minimalConnection });
  expect(result.success).toBe(false);
});

// --- Embedded linkage-terms bounds -------------------------------------------

test("a transform param over the content bound is rejected through this spec path", () => {
  // The bound on a string-valued transform param lives on LinkageTermsSchema, so
  // the spec path inherits it -- the third of the three paths that parse partner
  // terms, alongside parseLinkageTerms and the invitation-token decode.
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    linkageTerms: {
      ...minimalSsnTerms,
      linkageKeys: [
        {
          name: "SSN",
          elements: [
            {
              field: "ssn",
              transform: [
                {
                  function: "coalesce",
                  params: {
                    default: "x".repeat(MAX_TRANSFORM_PARAM_LENGTH + 1),
                  },
                },
              ],
            },
          ],
        },
      ],
    },
  });
  expect(result.success).toBe(false);
  if (result.success) return;
  expect(
    result.error.issues.some((i) =>
      /transform param must not exceed/.test(i.message),
    ),
  ).toBe(true);
});

test("a name-class control character is rejected through this spec path", () => {
  // The name shape lives on LinkageTermsSchema, so the operator's own config
  // load inherits it: the terms a party keeps on disk are held to the rule a
  // partner's are, and the refusal names the field rather than the value.
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    linkageTerms: {
      ...minimalSsnTerms,
      payload: { send: [{ name: "risk\u0007score" }] },
    },
  });
  expect(result.success).toBe(false);
  if (result.success) return;
  expect(result.error.issues.map((issue) => issue.path.join("."))).toContain(
    "linkageTerms.payload.send.0.name",
  );
  expect(JSON.stringify(result.error.issues)).toContain(NAME_SHAPE_MESSAGE);
});

test("a control character in a metadata name is rejected through this spec path", () => {
  // The metadata block is the operator's own, but a disclosed column's name
  // reaches the partner in the invitation's payload column list, so the block
  // holds the name shape too. The refusal names the field by path in the
  // spelling a config file writes.
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    metadata: [
      {
        name: "client\u0007id",
        type: "identifier",
        role: "identifier",
        is_payload: true,
      },
    ],
  });
  expect(result.success).toBe(false);
  if (result.success) return;
  expect(result.error.issues.map((issue) => issue.path.join("."))).toContain(
    "metadata.0.name",
  );
  expect(JSON.stringify(result.error.issues)).toContain(
    METADATA_NAME_SHAPE_MESSAGE,
  );
});

test.each([
  "disclosed_payload_columns",
  "expected_payload_columns",
  "outbound_payload_consent",
  "disclosedPayloadColumns",
  "expectedPayloadColumns",
  "outboundPayloadConsent",
])("a configuration holding %s is refused as an unrecognized key", (key) => {
  const expected = [
    {
      code: "unrecognized_keys",
      path: [],
      message: `Unrecognized key: "${key}"` + NEWER_EXCHANGE_FILE_HINT,
    },
  ];
  let thrown: unknown;
  try {
    parseExchangeSpec({ ...minimalSpec, [key]: ["program"] });
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(ZodError);
  expect((thrown as ZodError).issues).toMatchObject(expected);
  const result = safeParseExchangeSpec({ ...minimalSpec, [key]: [] });
  expect(result.success).toBe(false);
  if (result.success) return;
  expect(result.error.issues).toMatchObject(expected);
});

// --- Payload column-list count ----------------------------------------------

test("a payload column list over the maximum count is refused by its authored count, not normalized under it", () => {
  // The count gate stands ahead of the collapse on the list: a list padded
  // with one name repeated is refused for the count it was authored with rather
  // than admitted for the single entry it would collapse to.
  const padded = Array.from({ length: MAX_PAYLOAD_ENTRIES + 1 }, () => ({
    name: "dose",
  }));
  const result = safeParseExchangeSpec(sendingColumns(padded));
  expect(result.success).toBe(false);
  if (result.success) return;
  expect(JSON.stringify(result.error.issues)).toContain("must not exceed");
});

// --- parse vs safeParse ------------------------------------------------------

test("parseExchangeSpec throws ZodError on invalid input", () => {
  expect(() => parseExchangeSpec({})).toThrow(ZodError);
});

test("safeParseExchangeSpec returns success: false on invalid input", () => {
  const result = safeParseExchangeSpec({});
  expect(result.success).toBe(false);
});

// --- camelizeKeys integration ------------------------------------------------

test("parses snake_case top-level keys from disk", () => {
  // camelizeKeys is applied once at the ExchangeSpec level and propagates
  // to nested linkage_terms and connection fields.
  const result = parseExchangeSpec({
    linkage_terms: {
      version: "1.0.0",
      identity: "Test Party",
      date: "2025-01-01",
      algorithm: "psi",
      output: { expects_output: false, share_with_partner: false },
      deduplicate: false,
      linkage_fields: [{ name: "ssn", type: "ssn" }],
      linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
    },
    connection: {
      channel: "webrtc",
      server: { host: "api.peerjs.com" },
      role: "inviter",
    },
  });
  expect(result.linkageTerms.output.expectsOutput).toBe(false);
  expect(result.linkageTerms.linkageFields[0].type).toBe("ssn");
  if (result.connection.channel !== "webrtc") return;
  expect(result.connection.role).toBe("inviter");
});

test("parses a top-level authentication block as a sibling of connection", () => {
  // authentication is a top-level ExchangeSpec block (channel-agnostic), not a
  // connection field. Its shared_secret is snake_case on disk and camelized.
  const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const result = parseExchangeSpec({
    linkage_terms: {
      version: "1.0.0",
      identity: "Test Party",
      date: "2025-01-01",
      algorithm: "psi",
      output: { expects_output: false, share_with_partner: false },
      deduplicate: false,
      linkage_fields: [{ name: "ssn", type: "ssn" }],
      linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
    },
    connection: { channel: "filedrop", path: "/mnt/share/drop" },
    authentication: {
      shared_secret: SECRET,
      expires: "2027-01-01T00:00:00Z",
    },
  });
  expect(result.authentication?.sharedSecret).toBe(SECRET);
  expect(result.authentication?.expires).toBe("2027-01-01T00:00:00Z");
});

test("rejects a malformed shared_secret in the top-level authentication block", () => {
  const result = safeParseExchangeSpec({
    linkage_terms: {
      version: "1.0.0",
      identity: "Test Party",
      date: "2025-01-01",
      algorithm: "psi",
      output: { expects_output: false, share_with_partner: false },
      deduplicate: false,
      linkage_fields: [{ name: "ssn", type: "ssn" }],
      linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
    },
    connection: { channel: "filedrop", path: "/mnt/share/drop" },
    authentication: { shared_secret: "too-short" },
  });
  expect(result.success).toBe(false);
});

// --- authentication.token_max_age_days (operator policy) ---------------------

test("accepts a positive integer token_max_age_days and camelizes it", () => {
  const result = parseExchangeSpec({
    ...minimalSpec,
    authentication: { token_max_age_days: 30 },
  });
  expect(result.authentication?.tokenMaxAgeDays).toBe(30);
});

test("leaves token_max_age_days undefined when omitted", () => {
  const result = parseExchangeSpec({ ...minimalSpec, authentication: {} });
  expect(result.authentication?.tokenMaxAgeDays).toBeUndefined();
});

test("rejects a non-positive token_max_age_days", () => {
  for (const value of [0, -1]) {
    const result = safeParseExchangeSpec({
      ...minimalSpec,
      authentication: { token_max_age_days: value },
    });
    expect(result.success).toBe(false);
  }
});

test("rejects a non-integer token_max_age_days", () => {
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    authentication: { token_max_age_days: 1.5 },
  });
  expect(result.success).toBe(false);
});

test("accepts token_max_age_days at the 36500-day maximum", () => {
  const result = parseExchangeSpec({
    ...minimalSpec,
    authentication: { token_max_age_days: 36500 },
  });
  expect(result.authentication?.tokenMaxAgeDays).toBe(36500);
});

test("rejects a token_max_age_days above the maximum", () => {
  // An upper bound keeps the rotation-time `now + N days` stamp inside the
  // representable Date range; a value large enough to overflow it must not reach
  // the rotation write path. Just past the ceiling and an overflow-scale value
  // are both rejected at parse.
  expect(
    safeParseExchangeSpec({
      ...minimalSpec,
      authentication: { token_max_age_days: 36501 },
    }).success,
  ).toBe(false);
  expect(
    safeParseExchangeSpec({
      ...minimalSpec,
      authentication: { token_max_age_days: 100_000_000 },
    }).success,
  ).toBe(false);
});

// --- Unrecognized top-level keys (strict) ------------------------------------

test("rejects a misspelled top-level enforcement key rather than dropping it", () => {
  // The three machine-managed enforcement records are optional and their absence
  // is a valid state, so a stripped typo would silently disable the control it
  // names: an unconsented outbound payload, an unenforced receive commitment,
  // or an unchecked disclosure commitment, all with no signal to the operator.
  for (const misspelled of [
    "outbound_payload_consnet",
    "disclosed_payload_column",
    "expected_payload_colums",
  ]) {
    const result = safeParseExchangeSpec({ ...minimalSpec, [misspelled]: [] });
    expect(result.success).toBe(false);
  }
});

test("rejects an unrecognized top-level key from disk in either casing", () => {
  // camelizeKeys runs before the schema, so a snake_case typo on disk and its
  // camelCase form are the same rejection; neither reaches the spec as a
  // silently dropped key.
  for (const key of ["retention_dispositon", "retentionDispositon"])
    expect(
      safeParseExchangeSpec({ ...minimalSpec, [key]: "shredded at 90 days" })
        .success,
    ).toBe(false);
});

test("rejects an unrecognized key in the authentication block (strict)", () => {
  // The authentication block is strictObject: a misspelled policy key is rejected
  // at parse time rather than silently dropped, so a typo cannot disable the
  // max-age control with no signal to the operator.
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    authentication: { token_max_age_dayss: 30 },
  });
  expect(result.success).toBe(false);
});

// --- include_own_columns -----------------------------------------------------

test("includeOwnColumns: both selections parse from the disk spelling, and the key stays optional", () => {
  // A local top-level key, snake_case on disk and camelCase after the parse,
  // like every other per-party field here.
  for (const value of ["disclosed", "all"]) {
    const parsed = parseExchangeSpec({
      ...minimalSpec,
      include_own_columns: value,
    });
    expect(parsed.includeOwnColumns).toBe(value);
  }
  expect(parseExchangeSpec(minimalSpec).includeOwnColumns).toBeUndefined();
});

test("includeOwnColumns: a value outside the two selections is refused", () => {
  // No explicit column list is accepted: the key selects a set, so a column
  // name -- or any other string -- is not a value it takes.
  for (const value of ["", "payload", "pid", true, ["pid"]])
    expect(
      safeParseExchangeSpec({ ...minimalSpec, include_own_columns: value })
        .success,
    ).toBe(false);
});

test("includeOwnColumns: a count-only exchange refuses the key at parse", () => {
  // A psi-c run reports a size and writes no result file, so there is no table
  // for the columns to reach. Refused where the config is read, before any
  // credential, terms, or data moves.
  const countOnly = {
    ...minimalSpec,
    linkageTerms: { ...minimalSsnTerms, algorithm: "psi-c" },
  };
  // The count-only terms themselves are valid, so a failure below is the key's.
  expect(safeParseExchangeSpec(countOnly).success).toBe(true);
  const result = safeParseExchangeSpec({
    ...countOnly,
    include_own_columns: "all",
  });
  expect(result.success).toBe(false);
  const issue = result.error?.issues[0];
  expect(issue?.message).toContain("include_own_columns");
  expect(issue?.message).toContain("count-only");
  expect(issue?.path).toEqual(["includeOwnColumns"]);
});

// --- include_matching_key ----------------------------------------------------

test("includeMatchingKey: a boolean parses from the disk spelling, and the key stays optional", () => {
  for (const value of [true, false]) {
    const parsed = parseExchangeSpec({
      ...minimalSpec,
      include_matching_key: value,
    });
    expect(parsed.includeMatchingKey).toBe(value);
  }
  expect(parseExchangeSpec(minimalSpec).includeMatchingKey).toBeUndefined();
  for (const value of ["true", "yes", 1, null])
    expect(
      safeParseExchangeSpec({ ...minimalSpec, include_matching_key: value })
        .success,
    ).toBe(false);
});

test.each([
  {
    reason: "count-only",
    terms: { algorithm: "psi-c" },
    phrase: "count-only",
  },
  {
    reason: "single-pass",
    terms: { linkageStrategy: "single-pass" },
    phrase: "single-pass",
  },
  {
    reason: "no output",
    terms: { output: { expectsOutput: false, shareWithPartner: true } },
    phrase: "you receive no result",
  },
])(
  "includeMatchingKey: terms giving this party no matched key ($reason) refuse true at parse, and accept false",
  ({ terms, phrase }) => {
    const spec = {
      ...minimalSpec,
      linkageTerms: { ...minimalSsnTerms, ...terms },
    };
    // The terms themselves are valid, so a failure below is the key's.
    expect(safeParseExchangeSpec(spec).success).toBe(true);
    expect(
      safeParseExchangeSpec({ ...spec, include_matching_key: false }).success,
    ).toBe(true);
    const result = safeParseExchangeSpec({
      ...spec,
      include_matching_key: true,
    });
    expect(result.success).toBe(false);
    const issue = result.error?.issues[0];
    expect(issue?.message).toContain("include_matching_key");
    expect(issue?.message).toContain(phrase);
    expect(issue?.path).toEqual(["includeMatchingKey"]);
  },
);

// --- Keys the parse does not read --------------------------------------------

// Every consumer of this schema writes its parse result back out, so a key the
// parse drops is a setting the operator wrote and the next file does not hold.
// The top level is strict and refuses one itself; these pin the blocks below it,
// which strip (docs/spec/EXCHANGE_FILE.md, "What a consumer does with a setting
// it cannot honor").

test("a key no block reads is refused, naming it as the file spells it", () => {
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    linkageTerms: { ...minimalSsnTerms, mystery_setting: "held" },
  });
  expect(result.success).toBe(false);
  const issue = result.error?.issues[0];
  expect(issue?.code).toBe("unrecognized_keys");
  expect(issue?.path).toEqual(["linkageTerms"]);
  expect(issue?.message).toContain("mystery_setting");
  expect(issue?.message).not.toContain("mysterySetting");
});

const RULE_SET_CITATION = {
  field_set: { name: "baseline-pii", version: "1.3.0" },
  key_set: { name: "precision-ranked-rules", version: "2.5.0" },
};

test.each([
  ["linkage_terms", "linkage_rule_set"],
  ["linkageTerms", "linkageRuleSet"],
])(
  "a rule-set citation at %s.%s is refused as an unrecognized key of the block",
  (block, key) => {
    const document = {
      connection: minimalConnection,
      [block]: { ...minimalSsnTerms, [key]: RULE_SET_CITATION },
    };
    const expected = [
      {
        code: "unrecognized_keys",
        path: ["linkageTerms"],
        message: `Unrecognized key: "${key}"` + NEWER_EXCHANGE_FILE_HINT,
      },
    ];
    let thrown: unknown;
    try {
      parseExchangeSpec(document);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ZodError);
    expect((thrown as ZodError).issues).toMatchObject(expected);
    const result = safeParseExchangeSpec(document);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues).toMatchObject(expected);
  },
);

test("a filedrop connection stating server.provision is refused: the channel has no server", () => {
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    connection: {
      channel: "filedrop",
      path: "/mnt/share/drop",
      server: { provision: { host: "api.example.org" } },
    },
  });
  expect(result.success).toBe(false);
  const issue = result.error?.issues[0];
  expect(issue?.code).toBe("unrecognized_keys");
  expect(issue?.path).toEqual(["connection"]);
  expect(issue?.message).toBe(
    'Unrecognized key: "server"' + NEWER_EXCHANGE_FILE_HINT,
  );
});

test("connection.options reads write_without_renaming on sftp and filedrop", () => {
  const connections = [
    {
      channel: "filedrop",
      path: "/mnt/share/drop",
      options: { write_without_renaming: true },
    },
    {
      channel: "sftp",
      server: { host: "sftp.example.org", username: "alcove" },
      options: { write_without_renaming: true },
    },
  ];
  for (const connection of connections) {
    const spec = parseExchangeSpec({ ...minimalSpec, connection });
    const options = spec.connection.options as
      { writeWithoutRenaming?: boolean } | undefined;
    expect(options?.writeWithoutRenaming, connection.channel).toBe(true);
  }
});

test.each([
  ["filedrop", { path: "/mnt/share" }],
  ["sftp", { server: { host: "sftp.example.org" } }],
])(
  "a %s file holding the removed unexpected_files loads without it, whatever its value",
  (channel, fields) => {
    const withOptions = (options: Record<string, unknown>) =>
      safeParseExchangeSpec({
        linkage_terms: minimalSsnTerms,
        connection: { channel, ...fields, options },
      });
    for (const value of ["error", "warn", "ignore", "other"])
      expect(
        withOptions({ poll_interval_ms: 3000, unexpected_files: value }).data
          ?.connection.options,
      ).toEqual({ pollIntervalMs: 3000 });
    // The exception is this one key: a misspelled neighbor is still refused.
    expect(
      withOptions({
        unexpected_files: "warn",
        unexpected_file: "warn",
      }).error?.issues.map((issue) => issue.message),
    ).toEqual([
      `Unrecognized key: "unexpected_file"${NEWER_EXCHANGE_FILE_HINT}`,
    ]);
  },
);

test("a webrtc file holding unexpected_files is refused as an unread key", () => {
  const result = safeParseExchangeSpec({
    linkage_terms: minimalSsnTerms,
    connection: {
      channel: "webrtc",
      server: { host: "peer.example.org" },
      options: { unexpected_files: "warn" },
    },
  });
  expect(result.error?.issues.map((issue) => issue.message)).toEqual([
    `Unrecognized key: "unexpected_files"${NEWER_EXCHANGE_FILE_HINT}`,
  ]);
});

test("connection.options refuses publish_without_rename as an unread key", () => {
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    connection: {
      channel: "filedrop",
      path: "/mnt/share/drop",
      options: { publish_without_rename: true },
    },
  });
  expect(result.success).toBe(false);
  const issue = result.error?.issues[0];
  expect(issue?.code).toBe("unrecognized_keys");
  expect(issue?.message).toBe(
    'Unrecognized key: "publish_without_rename"' + NEWER_EXCHANGE_FILE_HINT,
  );
});

test("an unread key is named in the spelling the file writes, not snake_case", () => {
  // Both spellings reach the schema, so an operator's own key arrives here as
  // the case conversion left it. Converting that name back to snake_case names
  // a line the file does not hold -- "zz_probe_key" for a camelCase key, and
  // for a key outside either convention a name no writer would recognize.
  for (const key of ["zzProbeKey", "Mystery-Key"]) {
    const result = safeParseExchangeSpec({
      ...minimalSpec,
      linkageTerms: { ...minimalSsnTerms, [key]: "held" },
    });
    expect(result.success, key).toBe(false);
    expect(result.error?.issues[0]?.message, key).toBe(
      `Unrecognized key: "${key}"` + NEWER_EXCHANGE_FILE_HINT,
    );
  }
});

test("one unread key that begins another is named without swallowing it", () => {
  // Two keys named in one refusal, where the camelized form of the first is the
  // start of the second's: naming them in the order written would rewrite the
  // shorter one inside the longer.
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    linkageTerms: {
      ...minimalSsnTerms,
      zz_probe: "held",
      zz_probe_key: "held",
    },
  });
  expect(result.success).toBe(false);
  expect(result.error?.issues[0]?.message).toBe(
    'Unrecognized keys: "zz_probe", "zz_probe_key"' + NEWER_EXCHANGE_FILE_HINT,
  );
});

test("a strict block names its unrecognized key as the file spells it too", () => {
  // The top level and `authentication` raise their own refusal, worded by Zod
  // over the camelized shape. Naming the same key two ways depending on which
  // block holds it leaves the operator searching for a line that is there.
  const cases: ReadonlyArray<[Record<string, unknown>, Array<string>]> = [
    [{ ...minimalSpec, zz_probe_key: "held" }, []],
    [
      { ...minimalSpec, authentication: { zz_probe_key: "held" } },
      ["authentication"],
    ],
  ];
  for (const [spec, path] of cases) {
    const result = safeParseExchangeSpec(spec);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(path);
    expect(result.error?.issues[0]?.message).toBe(
      'Unrecognized key: "zz_probe_key"' + NEWER_EXCHANGE_FILE_HINT,
    );
    expect(() => parseExchangeSpec(spec)).toThrow("zz_probe_key");
  }
});

test("a key with no space after its colon is named up to the colon", () => {
  const refused = (keys: Record<string, unknown>) =>
    safeParseExchangeSpec({ ...minimalSpec, ...keys }).error!;
  const typed = refused({ "password:held_Value: x": null });
  expect(typed.issues).toEqual([
    {
      code: "unrecognized_keys",
      keys: ["password:"],
      path: [],
      message:
        'Unrecognized key: "password:". Put a space after the colon, between ' +
        "the setting's name and its value",
    },
  ]);
  expect(typed.message).not.toMatch(/held/);
  expect(possiblyNewerSettingIssues(typed.issues)).toEqual([]);

  const both = refused({ "password:held_Value": null, zz_probe_key: 1 });
  expect(both.issues[0].message).toBe(
    'Unrecognized keys: "password:", "zz_probe_key". ' +
      SPACE_AFTER_COLON_STEP +
      NEWER_EXCHANGE_FILE_HINT,
  );
  expect(possiblyNewerSettingIssues(both.issues)).toEqual([
    expect.objectContaining({ keys: ["zz_probe_key"] }),
  ]);

  const folded = refused({ "password:held_a": 1, "password:heldA": 1 });
  expect(folded.message).not.toMatch(/held/);

  const under = refused({ "password:held_Value": { a_b: 1, aB: 2 } });
  expect(under.issues).toEqual([
    expect.objectContaining({ path: ["password:"], keys: ["a_b", "aB"] }),
  ]);
  expect(under.message).not.toMatch(/held/);
});

test("only a version above this build's is refused as a newer file", () => {
  const newer = safeParseExchangeSpec({
    ...minimalSpec,
    format_version: EXCHANGE_FILE_VERSION_POLICY.current + 1,
  });
  expect(newer.success).toBe(false);
  expect(exchangeFileRefusedAsNewer(newer.error!)).toBe(true);
  const printed = JSON.parse(newer.error!.message) as Array<object>;
  expect(printed.map((issue) => Object.keys(issue).sort())).toEqual([
    ["code", "message", "path"],
  ]);

  for (const refused of [
    { ...minimalSpec, format_version: 0 },
    { ...minimalSpec, format_version: "newest" },
    { ...minimalSpec, zz_probe_key: "held" },
  ]) {
    const result = safeParseExchangeSpec(refused);
    expect(result.success).toBe(false);
    expect(exchangeFileRefusedAsNewer(result.error!)).toBe(false);
  }
});

function possiblyNewerKeysOf(spec: unknown): Array<string> {
  const { error } = safeParseExchangeSpec(spec);
  return possiblyNewerSettingIssues(error?.issues ?? []).flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => [...issue.path, key].join("."))
      : [],
  );
}

test("a key no build reads is possibly newer; one written twice is not", () => {
  expect(possiblyNewerKeysOf({ ...minimalSpec, zz_probe_key: "held" })).toEqual(
    ["zz_probe_key"],
  );
  expect(
    possiblyNewerKeysOf({
      ...minimalSpec,
      csv_delimiter: ",",
      csvDelimiter: ";",
    }),
  ).toEqual([]);
  expect(possiblyNewerKeysOf({ ...minimalSpec, csv_delimiter: ";;" })).toEqual(
    [],
  );
});

const webrtcSpec = (connection: Record<string, unknown>) => ({
  ...minimalSpec,
  connection: {
    channel: "webrtc",
    server: { host: "signal.example.org" },
    ...connection,
  },
});

const providerTurnEntry = {
  provider: "cloudflare",
  key_id: "key-1",
  api_token: "token",
};

const mintedTurnEntry = { url: "turn:relay.example.org:3478" };

const registrar = {
  url: "https://registrar.example.org",
  exchange_id: "agency-a",
};

test.each<[string, Record<string, unknown>]>([
  ["connection", webrtcSpec({ zz_probe_key: 1 })],
  [
    "connection",
    {
      ...minimalSpec,
      connection: {
        channel: "sftp",
        server: { host: "sftp.example.org" },
        zz_probe_key: 1,
      },
    },
  ],
  [
    "connection",
    {
      ...minimalSpec,
      connection: {
        channel: "filedrop",
        path: "/mnt/share",
        zz_probe_key: 1,
      },
    },
  ],
  [
    "connection.turn.0",
    webrtcSpec({ turn: [{ ...providerTurnEntry, zz_probe_key: 1 }] }),
  ],
  [
    "connection.invitationRelay",
    webrtcSpec({
      invitation_relay: {
        stun: ["stun:relay.example.org:3478"],
        zz_probe_key: 1,
      },
    }),
  ],
  [
    "connection.relayRegistrar",
    webrtcSpec({
      turn: [mintedTurnEntry],
      relay_registrar: { ...registrar, zz_probe_key: 1 },
    }),
  ],
])("an unknown key in %s is possibly newer", (path, spec) => {
  expect(possiblyNewerKeysOf(spec)).toEqual([`${path}.zz_probe_key`]);
});

test("a misplaced sftp relay is not possibly newer", () => {
  for (const key of ["sftp_relay", "sftpRelay"]) {
    expect(possiblyNewerKeysOf(webrtcSpec({ [key]: "x" }))).toEqual([]);
    expect(
      possiblyNewerKeysOf(webrtcSpec({ [key]: "x", zz_probe_key: 1 })),
    ).toEqual(["connection.zz_probe_key"]);
  }
});

test.each([
  "url",
  "username",
  "credential",
  "credential_type",
  "credentialType",
])("%s on a provider turn entry is not possibly newer", (key) => {
  const turn = (entry: Record<string, unknown>) =>
    webrtcSpec({ turn: [{ ...providerTurnEntry, ...entry }] });
  expect(safeParseExchangeSpec(turn({ [key]: "x" })).success).toBe(false);
  expect(possiblyNewerKeysOf(turn({ [key]: "x" }))).toEqual([]);
  expect(possiblyNewerKeysOf(turn({ [key]: "x", zz_probe_key: 1 }))).toEqual([
    "connection.turn.0.zz_probe_key",
  ]);
});

test.each<[string, Record<string, unknown>]>([
  [
    "the webrtc connection",
    webrtcSpec({ allowed_relays: [], allowedRelays: [] }),
  ],
  [
    "the relay registrar",
    webrtcSpec({
      turn: [mintedTurnEntry],
      relay_registrar: { ...registrar, exchangeId: "agency-a" },
    }),
  ],
  [
    "the sftp connection",
    {
      ...minimalSpec,
      connection: {
        channel: "sftp",
        server: { host: "sftp.example.org" },
        provider_options: {},
        providerOptions: {},
      },
    },
  ],
])(
  "a setting written in both spellings in %s is not possibly newer",
  (_block, spec) => {
    expect(safeParseExchangeSpec(spec).success).toBe(false);
    expect(possiblyNewerKeysOf(spec)).toEqual([]);
  },
);

test("a block read on its own refuses a key no part of it reads", () => {
  // The CLI reads `linkage_terms`, `standardization`, and `metadata` block by
  // block as well as through the whole file, and mints an invitation from what
  // that read returns. A block entry point that stripped what the whole-file
  // read refuses would mint from a document narrowed in silence.
  const blocks: ReadonlyArray<
    [(raw: unknown) => { success: boolean }, unknown]
  > = [
    [
      safeParseLinkageTermsTheReaderWrote,
      { ...minimalSsnTerms, zz_probe_key: "held" },
    ],
    [
      safeParseStandardizationTheReaderWrote,
      [{ output: "last_name", input: "LAST_NAME", steps: [], zz_probe_key: 1 }],
    ],
    [
      safeParseMetadataTheReaderWrote,
      [
        {
          name: "program",
          type: "other",
          role: "payload",
          is_payload: true,
          zz_probe_key: 1,
        },
      ],
    ],
  ];
  for (const [safeParse, block] of blocks)
    expect(safeParse(block).success).toBe(false);
});

test("no load yields a document with a setting dropped, at any depth", () => {
  // The one chokepoint every reader of an exchange file loads through: the CLI's
  // config load, the web application's command-line import, and whatever the
  // console grows. A document holding a setting no schema block reads has no
  // load result at all, so none of them can run on one.
  const nested: ReadonlyArray<[string, Record<string, unknown>]> = [
    ["connection", { ...minimalConnection, mystery_setting: 1 }],
    [
      "connection.server",
      { ...minimalConnection, server: { host: "api.peerjs.com", extra: 1 } },
    ],
    [
      "linkage_terms.output",
      {
        ...minimalSsnTerms,
        output: { expectsOutput: true, shareWithPartner: false, extra: 1 },
      },
    ],
  ];
  for (const [where, block] of nested) {
    const spec = where.startsWith("connection")
      ? { ...minimalSpec, connection: block }
      : { ...minimalSpec, linkageTerms: block };
    const result = safeParseExchangeSpec(spec);
    expect(result.success, where).toBe(false);
    expect(result.data, where).toBeUndefined();
    expect(() => parseExchangeSpec(spec), where).toThrow(ZodError);
  }
});

test("a key no block reads is refused inside an array element", () => {
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    metadata: [
      {
        name: "program",
        type: "other",
        role: "payload",
        is_payload: true,
        mystery_setting: "held",
      },
    ],
  });
  expect(result.success).toBe(false);
  expect(result.error?.issues[0]?.path).toEqual(["metadata", 0]);
  expect(result.error?.issues[0]?.message).toContain("mystery_setting");
});

test("every key of a document that parses survives into the parse result", () => {
  // The rule the refusals above serve: what the parse returns is what the next
  // writer writes, so a document this schema accepts has lost nothing. Walked
  // over a spec holding every block rather than asserted field by field.
  const whole = {
    ...minimalSpec,
    metadata: [
      { name: "program", type: "other", role: "payload", is_payload: true },
    ],
    standardization: [{ output: "last_name", input: "LAST_NAME", steps: [] }],
    retention_disposition: "Filed with the program office for seven years.",
    expected_partner_deduplicate: true,
    include_own_columns: "all",
    include_matching_key: true,
    csv_delimiter: "|",
  };
  const parsed = parseExchangeSpec(whole) as Record<string, unknown>;
  const camelized = camelizeKeys(whole) as Record<string, unknown>;
  expect(unreadKeyIssues(camelized, parsed)).toEqual([]);
  for (const key of Object.keys(camelized)) expect(parsed).toHaveProperty(key);
});

const sendingColumns = (send: ReadonlyArray<Record<string, unknown>>) => ({
  ...minimalSpec,
  linkageTerms: { ...minimalSsnTerms, payload: { send } },
});

test("a repeated payload column that states nothing beyond the entry kept is collapsed", () => {
  // The one normalization that shortens an array: two entries naming one column
  // collapse to the first. The repeat states nothing the survivor does not, so
  // the document a save writes back holds every setting this one states and the
  // collapse stays a normalization rather than becoming a refusal.
  const parsed = parseExchangeSpec(
    sendingColumns([
      { name: "program", description: "the program enrolled in" },
      { name: "program" },
    ]),
  );
  expect(parsed.linkageTerms.payload?.send).toHaveLength(1);
  expect(parsed.linkageTerms.payload?.send?.[0]?.description).toBe(
    "the program enrolled in",
  );
  expect(
    parseExchangeSpec(
      sendingColumns([
        { name: "program", description: "the program enrolled in" },
        { name: "program", description: "the program enrolled in" },
      ]),
    ).linkageTerms.payload?.send,
  ).toHaveLength(1);
});

test("each payload column read names the entry it was read from", () => {
  const send = [
    { name: "program" },
    { name: "program" },
    { name: "cohort", description: "the year entered" },
  ];
  const parsed = parseExchangeSpec(sendingColumns(send));
  expect(parsed.linkageTerms.payload?.send?.map(({ name }) => name)).toEqual([
    "program",
    "cohort",
  ]);
  expect(payloadColumnWrittenIndexes(send)).toEqual([0, 2]);
});

test("a repeated payload column that states more is refused as a duplicate", () => {
  // The collapse keeps the FIRST entry, so what a later one states beyond it is
  // dropped -- a setting the operator wrote and a save would not write back. The
  // refusal names the entry that is already there, rather than reporting the
  // dropped entry's own keys as keys no block reads: `description` is a payload
  // column key, and telling the operator to remove it names the wrong line.
  for (const send of [
    [{ name: "program" }, { name: "program", description: "held" }],
    [
      { name: "program", description: "first" },
      { name: "program", description: "held" },
    ],
  ]) {
    const result = safeParseExchangeSpec(sendingColumns(send));
    expect(result.success).toBe(false);
    const issue = result.error?.issues[0];
    expect(issue?.path).toEqual(["linkageTerms", "payload", "send", 1]);
    expect(issue?.message).toContain('names the column "program"');
    expect(issue?.message).toContain("entry 0");
    expect(issue?.message).not.toContain("Unrecognized");
    expect(issue?.message).not.toContain("held");
  }
});

test("both spellings of one key are refused, naming each as the file writes it", () => {
  // The camelize pre-pass reads both as one name and keeps one of the two, which
  // the document-against-result comparison cannot see is missing. On a
  // fail-closed record the surviving value would narrow an enforcement the
  // operator wrote (docs/spec/EXCHANGE_FILE.md, "The record that must
  // survive").
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    expected_partner_deduplicate: true,
    expectedPartnerDeduplicate: false,
  });
  expect(result.success).toBe(false);
  const issue = result.error?.issues[0];
  expect(issue?.path).toEqual([]);
  expect(issue?.message).toContain('"expected_partner_deduplicate"');
  expect(issue?.message).toContain('"expectedPartnerDeduplicate"');
  expect(issue?.message).not.toContain("true");
});

test("both spellings of one key are refused inside a block too", () => {
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    linkageTerms: {
      ...minimalSsnTerms,
      output: {
        expects_output: true,
        expectsOutput: false,
        shareWithPartner: false,
      },
    },
  });
  expect(result.success).toBe(false);
  const issue = result.error?.issues[0];
  expect(issue?.path).toEqual(["linkageTerms", "output"]);
  expect(issue?.message).toContain('"expects_output"');
  expect(issue?.message).toContain('"expectsOutput"');
});

test("provider_options on a channel whose schema has no such field is refused", () => {
  // The opaque subtree is never entered, but the key naming it is read like any
  // other: a filedrop connection declares no provider_options, so a document
  // writing one states a setting the file a save writes back would not hold.
  const result = safeParseExchangeSpec({
    ...minimalSpec,
    connection: {
      channel: "filedrop",
      path: "/mnt/share",
      provider_options: { readyTimeout: 1000 },
    },
  });
  expect(result.success).toBe(false);
  expect(result.error?.issues[0]?.message).toContain("provider_options");
});

// parseExchangeSpec throws the error safeParseExchangeSpec returns, so a caller
// of either meets a camelize bound as a ZodError rather than a bare throw.
test.each([
  [
    "nesting depth",
    () => {
      let deep: unknown = 1;
      for (let i = 0; i <= MAX_NESTING_DEPTH; i++) deep = { a: deep };
      return { connection: minimalConnection, extra: deep };
    },
  ],
  [
    "node count",
    () => ({
      connection: minimalConnection,
      extra: Array.from({ length: MAX_NODE_COUNT + 1 }, () => 0),
    }),
  ],
])(
  "parseExchangeSpec throws the %s bound as safeParseExchangeSpec's ZodError",
  (_bound, input) => {
    const raw = input();
    const safe = safeParseExchangeSpec(raw);
    expect(safe.success).toBe(false);
    let thrown: unknown;
    try {
      parseExchangeSpec(raw);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ZodError);
    expect((thrown as ZodError).issues).toEqual(safe.error?.issues);
    expect(safe.error?.issues).toEqual([
      expect.objectContaining({ code: "custom", path: [] }),
    ]);
  },
);
