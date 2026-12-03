import { describe, expect, test } from "vitest";

import { parse as parseYaml } from "yaml";

import {
  MAX_ENCODED_INVITATION_LENGTH,
  MAX_NAME_LENGTH,
  MAX_RECONNECT_ATTEMPTS,
  MAX_TIMEOUT_SECONDS,
  MAX_TIMER_MS,
  MAX_TOKEN_MAX_AGE_DAYS,
  MAX_TRANSFORM_PATTERN_LENGTH,
  disclosedColumnNames,
  editSensitiveYamlDocument,
  parseSftpUrl,
  runPipeline,
  safeParseExchangeSpec,
  safeParseMetadata,
  selectRunRelay,
} from "@alcove/core";

import {
  ZeroSetupFingerprintListError,
  ZeroSetupRemoteDirectoryError,
  zeroSetupFiledropArgv,
  zeroSetupOptionsArgv,
  zeroSetupSftpArgv,
} from "@jobs/intentArgv";

import {
  acceptanceConfigurationEdits,
  composeConfigDocument,
  composeKeyFileDocument,
  composeSftpConfigDocument,
  composeWebrtcConfigDocument,
} from "@jobs/intentConfig";
import { runArtifactNames } from "@jobContract/runArtifactNames";

import {
  MAX_CSV_DELIMITER_LENGTH,
  MAX_IDENTITY_LENGTH,
  MAX_INPUT_CSV_LENGTH,
  MAX_METADATA_COLUMNS,
  MAX_METADATA_DESCRIPTION_LENGTH,
  MAX_STANDARDIZATION_STEPS,
  MAX_STANDARDIZATION_TRANSFORMATIONS,
  jobCreateIntentSchema,
  jobExchangeIntentSchema,
  jobZeroSetupIntentSchema,
  stepPatternsWithinCap,
} from "@jobContract/intentSchemas";

import {
  SAMPLE_INPUT_FILE_REF,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_SFTP_REMOTE_NAME,
  acceptedConfigDocument,
  testSftpServerEntry,
  testSplitSftpServerEntry,
  validFiledropAcceptanceIntent,
  validInputFileIntent,
  validIntent,
  validLinkageTerms,
  validSftpAcceptanceIntent,
  validSftpIntent,
  validWebrtcAcceptanceIntent,
  validWebrtcIntent,
  validZeroSetupIntent,
  validZeroSetupSftpIntent,
} from "../../utils/jobFixtures";

import type {
  JobAcceptanceIntent,
  JobWebrtcExchangeIntent,
} from "@jobContract/intentSchemas";
import type {
  Metadata,
  RelayLocator,
  Standardization,
  StandardizationStep,
} from "@alcove/core";
import type { AcceptedConnection } from "@jobs/intentConfig";
import type { JobSftpServerEntry } from "@jobContract/sftpConnection";

// The intent schema is the ONLY channel from the client into a CLI invocation.
// These pin its injection-closure: unknown/injection-shaped values are rejected,
// only the credential-free filedrop channel is admitted, and the composed config
// never holds a client-chosen path, host, or credential.

// The operator's authored per-party data-prep edits. `secret` is roled `ignored`;
// left to metadata inference an unrecognized column defaults to disclosed payload,
// so including this metadata is what keeps it off the wire.
const editedMetadata: Metadata = [
  { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
  { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  {
    name: "date_of_birth",
    type: "date_of_birth",
    role: "linkage",
    isPayload: false,
  },
  { name: "secret", type: "other", role: "ignored", isPayload: true },
];

const editedStandardization: Standardization = [
  {
    output: "ssn",
    input: "ssn",
    steps: [{ function: "trim" }],
  },
];

describe("jobExchangeIntentSchema validates metadata and standardization", () => {
  test("accepts an intent holding valid metadata and standardization", () => {
    const intent = validIntent({
      metadata: editedMetadata,
      standardization: editedStandardization,
    });
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
  });

  test("rejects malformed metadata (a duplicate column name)", () => {
    const intent = validIntent({
      metadata: [...editedMetadata, editedMetadata[0]],
    });
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects malformed standardization (a missing output field)", () => {
    const intent = {
      ...validIntent(),
      standardization: [{ input: "ssn" }],
    };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects a control character or a bidi override in a terms name", () => {
    // The intent embeds core's LinkageTermsSchema, so the name shape reaches the
    // console's own boundary: a name the CLI would refuse at its config load is
    // refused before the child is spawned rather than after.
    for (const name of ["risk\u0007score", "risk\u202escore"]) {
      const intent = validIntent({
        linkageTerms: {
          ...validLinkageTerms(),
          payload: { send: [{ name }] },
        },
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    }
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({
          linkageTerms: {
            ...validLinkageTerms(),
            payload: { send: [{ name: "risk_score" }] },
          },
        }),
      ).success,
    ).toBe(true);
  });

  test("still rejects an unknown top-level key alongside the new fields", () => {
    const intent = {
      ...validIntent({ metadata: editedMetadata }),
      path: "/etc/passwd",
    };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("accepts expectedPartnerDeduplicate, both booleans", () => {
    for (const declared of [false, true])
      expect(
        jobExchangeIntentSchema.safeParse(
          validIntent({ expectedPartnerDeduplicate: declared }),
        ).success,
      ).toBe(true);
  });

  test("accepts mountedConfigurationOpened, both booleans", () => {
    const { sharedSecret: _omitted, ...withoutSecret } = validIntent();
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ mountedConfigurationOpened: false }),
      ).success,
    ).toBe(true);
    expect(
      jobExchangeIntentSchema.safeParse({
        ...withoutSecret,
        mountedConfigurationOpened: true,
      }).success,
    ).toBe(true);
  });

  test("an opened configuration's run states no secret, and every other one does", () => {
    // The opened configuration's run uses the key file beside it, so a secret
    // on its intent is one the run would ignore; an intent with neither has no
    // secret to run under.
    const { sharedSecret: _omitted, ...withoutSecret } = validIntent();
    for (const schema of [jobExchangeIntentSchema, jobCreateIntentSchema]) {
      expect(
        schema.safeParse(validIntent({ mountedConfigurationOpened: true }))
          .success,
      ).toBe(false);
      expect(schema.safeParse(withoutSecret).success).toBe(false);
      expect(
        schema.safeParse({
          ...withoutSecret,
          mountedConfigurationOpened: false,
        }).success,
      ).toBe(false);
    }
  });

  test("rejects a non-boolean mountedConfigurationOpened", () => {
    // Only a boolean decides whether the hand-off reads the mount, so a truthy
    // string is refused at this boundary rather than merging a document the
    // operator never opened.
    const intent = { ...validIntent(), mountedConfigurationOpened: "true" };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects a non-boolean mountedConfigurationConverted", () => {
    const intent = { ...validIntent(), mountedConfigurationConverted: "true" };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects a non-boolean expectedPartnerDeduplicate", () => {
    // A string reaching the composed config would be refused by core's schema at
    // config-parse time on the console, after the job was created; refusing it
    // at this boundary keeps it a create-time error instead.
    const intent = { ...validIntent(), expectedPartnerDeduplicate: "false" };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });
});

// The size caps live on the shared common fields, so both arms inherit them.
// Each case is exercised against the filedrop and the sftp builder. Overrides are
// loosely typed (some hold over-cap or malformed shapes the schema must reject),
// so they are spread over a valid base as `unknown`.
const intentArms: Array<{
  name: string;
  build: (overrides: Record<string, unknown>) => unknown;
}> = [
  {
    name: "filedrop",
    build: (overrides) => ({ ...validIntent(), ...overrides }),
  },
  {
    name: "sftp",
    build: (overrides) => ({ ...validSftpIntent(), ...overrides }),
  },
];

describe("jobExchangeIntentSchema enforces exactly-one-of inputCsv/inputFile", () => {
  test("accepts an inputFile reference and no inputCsv, both arms", () => {
    expect(
      jobExchangeIntentSchema.safeParse(validInputFileIntent()).success,
    ).toBe(true);
    expect(
      jobExchangeIntentSchema.safeParse({
        ...validInputFileIntent(),
        channel: "sftp",
      }).success,
    ).toBe(true);
  });

  test("rejects an intent holding BOTH inputCsv and inputFile", () => {
    const both = { ...validIntent(), inputFile: SAMPLE_INPUT_FILE_REF };
    expect(jobExchangeIntentSchema.safeParse(both).success).toBe(false);
  });

  test("rejects an intent holding NEITHER inputCsv nor inputFile", () => {
    const neither: Record<string, unknown> = { ...validInputFileIntent() };
    delete neither.inputFile;
    expect(jobExchangeIntentSchema.safeParse(neither).success).toBe(false);
  });

  test("rejects a smuggled extra field inside inputFile (sub-object is strict)", () => {
    // A client attempts to smuggle an absolute path alongside the opaque name.
    const intent = {
      ...validInputFileIntent(),
      inputFile: { ...SAMPLE_INPUT_FILE_REF, path: "/etc/passwd" },
    };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects a non-segment inputFile name (same shape rule as the listing)", () => {
    for (const name of ["../secret", "a/b", ".alcove.key", ""]) {
      const intent = validInputFileIntent({ ...SAMPLE_INPUT_FILE_REF, name });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    }
  });

  test("rejects an inputFile holding an unknown field (strict)", () => {
    const intent = validInputFileIntent();
    const smuggled = {
      ...intent,
      inputFile: { name: "input.csv", sizeBytes: 42 },
    };
    expect(jobExchangeIntentSchema.safeParse(smuggled).success).toBe(false);
  });
});

describe("jobExchangeIntentSchema bounds the intent's sizes", () => {
  for (const arm of intentArms) {
    test(`[${arm.name}] rejects an over-cap inputCsv`, () => {
      // One allocation just past the char cap; freed when the test ends. Every
      // other cap below is exercised with small values.
      const intent = arm.build({
        inputCsv: "a".repeat(MAX_INPUT_CSV_LENGTH + 1),
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    });

    test(`[${arm.name}] accepts an inputCsv at the cap`, () => {
      const intent = arm.build({ inputCsv: "a".repeat(MAX_INPUT_CSV_LENGTH) });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
    });

    test(`[${arm.name}] rejects too many metadata columns`, () => {
      const intent = arm.build({
        metadata: Array.from({ length: MAX_METADATA_COLUMNS + 1 }, (_, i) => ({
          name: `col_${i}`,
          type: "other",
          role: "payload",
          isPayload: true,
        })),
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    });

    test(`[${arm.name}] rejects an over-length metadata description`, () => {
      const intent = arm.build({
        metadata: [
          {
            name: "ssn",
            type: "ssn",
            role: "linkage",
            isPayload: false,
            description: "d".repeat(MAX_METADATA_DESCRIPTION_LENGTH + 1),
          },
        ],
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    });

    test(`[${arm.name}] rejects too many standardization transformations`, () => {
      const intent = arm.build({
        standardization: Array.from(
          { length: MAX_STANDARDIZATION_TRANSFORMATIONS + 1 },
          (_, i) => ({ output: `o${i}`, input: `i${i}` }),
        ),
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    });

    test(`[${arm.name}] rejects too many standardization steps`, () => {
      const intent = arm.build({
        standardization: [
          {
            output: "ssn",
            input: "ssn",
            steps: Array.from(
              { length: MAX_STANDARDIZATION_STEPS + 1 },
              () => ({ function: "trim" }),
            ),
          },
        ],
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    });

    test(`[${arm.name}] rejects an over-length standardization output`, () => {
      const intent = arm.build({
        standardization: [
          { output: "o".repeat(MAX_NAME_LENGTH + 1), input: "ssn" },
        ],
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    });

    test(`[${arm.name}] rejects an over-length standardization input`, () => {
      const intent = arm.build({
        standardization: [
          { output: "ssn", input: "i".repeat(MAX_NAME_LENGTH + 1) },
        ],
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
    });

    test(`[${arm.name}] accepts a realistically large well-formed intent`, () => {
      const intent = arm.build({
        metadata: [
          {
            name: "ssn",
            type: "ssn",
            role: "linkage",
            isPayload: false,
            description: "d".repeat(1024),
          },
        ],
        standardization: [
          {
            output: "ssn",
            input: "ssn",
            steps: Array.from({ length: 32 }, () => ({ function: "trim" })),
          },
        ],
      });
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
    });
  }
});

describe("the pattern cap reaches only the params core compiles", () => {
  const overCap = "a+".repeat(MAX_TRANSFORM_PATTERN_LENGTH);

  function oneStep(step: StandardizationStep): Standardization[number] {
    return { output: "first_name", input: "n", steps: [step] };
  }

  test("an over-cap compiled source is refused, function by function", () => {
    for (const step of [
      { function: "replace_regex", params: { pattern: overCap } },
      { function: "extract_regex", params: { pattern: overCap } },
      { function: "filter_regex", params: { pattern: overCap } },
      { function: "split_on", params: { delimiter: overCap } },
    ])
      expect(stepPatternsWithinCap(oneStep(step))).toBe(false);
  });

  test("an over-cap plain-string param is not capped", () => {
    for (const step of [
      { function: "null_if", params: { value: overCap } },
      { function: "coalesce", params: { default: overCap } },
      { function: "pad_left", params: { length: 3, char: overCap } },
      {
        function: "replace_regex",
        params: { pattern: "a", replacement: overCap },
      },
    ])
      expect(stepPatternsWithinCap(oneStep(step))).toBe(true);
  });

  test("core reads a plain-string param as a literal, never as a pattern", () => {
    const steps = [{ function: "null_if", params: { value: overCap } }];
    // As a pattern it would match a run of a's; as a literal only itself.
    const runOfAs = "a".repeat(overCap.length);
    expect(runPipeline(runOfAs, steps)).toBe(runOfAs);
    expect(runPipeline(overCap, steps)).toBeNull();
  });
});

describe("the side is read by no composition rule", () => {
  test("the composed config and key file are the same whichever side is stated", () => {
    const sides = [{}, { side: "inviter" }, { side: "acceptor" }] as const;
    const filedrop = sides.map((side) =>
      composeConfigDocument(validIntent(side), "/srv/jobs/abc/exchange"),
    );
    const sftp = sides.map((side) =>
      composeSftpConfigDocument(validSftpIntent(side), testSftpServerEntry()),
    );
    const keyFiles = sides.map((side) =>
      composeKeyFileDocument(validIntent(side)),
    );
    for (const documents of [filedrop, sftp, keyFiles])
      expect(new Set(documents).size).toBe(1);
  });
});

describe("composeConfigDocument forwards the operator's data-prep edits", () => {
  test("forwards edited metadata and standardization into the composed config", () => {
    const intent = validIntent({
      metadata: editedMetadata,
      standardization: editedStandardization,
    });
    const yaml = composeConfigDocument(intent, "/srv/jobs/abc/exchange");
    const doc = parseYaml(yaml) as {
      metadata?: unknown;
      standardization?: unknown;
    };

    // The metadata block reaches the CLI verbatim (snake_case on disk); parse it
    // back through core's own parser to compare on the camelCase side.
    const parsed = safeParseMetadata(doc.metadata);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual(editedMetadata);

    expect(doc.standardization).toEqual(editedStandardization);
  });

  test("the operator-ignored column is NOT disclosed in the composed metadata", () => {
    // Without forwarded metadata the CLI infers `secret` as an unrecognized column
    // and defaults it to disclosed payload. The forwarded metadata roles it
    // `ignored`, so disclosedColumnNames -- the single source of truth for what
    // leaves the machine -- excludes it.
    const intent = validIntent({ metadata: editedMetadata });
    const yaml = composeConfigDocument(intent, "/srv/jobs/abc/exchange");
    const doc = parseYaml(yaml) as { metadata?: unknown };
    const parsed = safeParseMetadata(doc.metadata);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(disclosedColumnNames(parsed.data)).not.toContain("secret");
  });

  test("omits metadata and standardization when the intent sets neither", () => {
    const yaml = composeConfigDocument(validIntent(), "/srv/jobs/abc/exchange");
    const doc = parseYaml(yaml) as Record<string, unknown>;
    expect(doc.metadata).toBeUndefined();
    expect(doc.standardization).toBeUndefined();
  });
});

describe("jobExchangeIntentSchema admits the party's own field delimiter", () => {
  // The console offers the delimiter control at its file steps, so the choice has
  // to reach the CLI through this boundary. Core owns the accepted set; what is
  // pinned here is that this surface reaches for it, that an intent omitting the
  // field still parses (an older client keeps running at the comma default), and
  // that a refused value is named by field rather than reaching the subprocess.
  test("accepts a named delimiter, on both arms", () => {
    for (const delimiter of ["\t", "|", ";", "detect"]) {
      expect(
        jobExchangeIntentSchema.safeParse(
          validIntent({ csvDelimiter: delimiter }),
        ).success,
      ).toBe(true);
      expect(
        jobExchangeIntentSchema.safeParse(
          validSftpIntent({ csvDelimiter: delimiter }),
        ).success,
      ).toBe(true);
    }
  });

  test("accepts the spellings a party may write where the character is awkward", () => {
    for (const written of ["tab", "TAB", "\\t", " detect "]) {
      expect(
        jobExchangeIntentSchema.safeParse(
          validIntent({ csvDelimiter: written }),
        ).success,
      ).toBe(true);
    }
  });

  test("accepts an intent omitting the field", () => {
    const parsed = jobExchangeIntentSchema.safeParse(validIntent());
    expect(parsed.success).toBe(true);
    expect(
      (parsed.success ? parsed.data : undefined)?.csvDelimiter,
    ).toBeUndefined();
  });

  test("rejects a value outside the accepted set, naming the field", () => {
    for (const refused of ["", '"', "||", "\n"]) {
      const parsed = jobExchangeIntentSchema.safeParse(
        validIntent({ csvDelimiter: refused }),
      );
      expect(parsed.success).toBe(false);
      const issue = parsed.success ? undefined : parsed.error.issues[0];
      expect(issue?.path).toEqual(["csvDelimiter"]);
      expect(issue?.message).toContain("csvDelimiter");
      // The refused value is described by shape, never echoed: core states the
      // rule, and this boundary adds only the field name.
      expect(issue?.message).not.toContain(`"${refused}"`);
    }
  });

  test("rejects a value past the field's bound, at the field's path", () => {
    // A padded spelling the resolution accepts, at the bound and one code unit
    // over it: what refuses the second is the bound, not the accepted set.
    const padding = MAX_CSV_DELIMITER_LENGTH - "detect".length;
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ csvDelimiter: " ".repeat(padding) + "detect" }),
      ).success,
    ).toBe(true);
    const parsed = jobExchangeIntentSchema.safeParse(
      validIntent({ csvDelimiter: " ".repeat(padding + 1) + "detect" }),
    );
    expect(parsed.success).toBe(false);
    const paths = parsed.success
      ? []
      : parsed.error.issues.map((issue) => issue.path);
    expect(paths).toContainEqual(["csvDelimiter"]);
  });

  test("rejects it on the create route's own union too", () => {
    expect(
      jobCreateIntentSchema.safeParse(validIntent({ csvDelimiter: "||" }))
        .success,
    ).toBe(false);
  });
});

describe("the composers state the party's own field delimiter", () => {
  test("forwards a named delimiter as csv_delimiter", () => {
    const doc = parseYaml(
      composeConfigDocument(
        validIntent({ csvDelimiter: "|" }),
        "/srv/jobs/abc/exchange",
      ),
    ) as Record<string, unknown>;
    expect(doc.csv_delimiter).toBe("|");
  });

  test("the sftp composer forwards it too", () => {
    const doc = parseYaml(
      composeSftpConfigDocument(
        validSftpIntent({ csvDelimiter: "detect" }),
        testSftpServerEntry(),
      ),
    ) as Record<string, unknown>;
    expect(doc.csv_delimiter).toBe("detect");
  });

  test("core resolves the written spelling on the way into the document", () => {
    const doc = parseYaml(
      composeConfigDocument(
        validIntent({ csvDelimiter: "tab" }),
        "/srv/jobs/abc/exchange",
      ),
    ) as Record<string, unknown>;
    expect(doc.csv_delimiter).toBe("\t");
  });

  test("omits the key when the intent names no delimiter", () => {
    const doc = parseYaml(
      composeConfigDocument(validIntent(), "/srv/jobs/abc/exchange"),
    ) as Record<string, unknown>;
    expect(doc.csv_delimiter).toBeUndefined();
  });
});

describe("the composers state the party's max-age policy", () => {
  // The run's CLI reads the policy off the composed document, as a
  // command-line run of the same file does, so it must reach the YAML on both
  // channels: the filedrop composer mints its spec, the sftp one assembles it.
  test("forwards tokenMaxAgeDays as authentication.token_max_age_days", () => {
    const doc = parseYaml(
      composeConfigDocument(
        validIntent({ tokenMaxAgeDays: 30 }),
        "/srv/jobs/abc/exchange",
      ),
    ) as Record<string, unknown>;
    expect(doc.authentication).toEqual({ token_max_age_days: 30 });
  });

  test("the sftp composer forwards it too", () => {
    const doc = parseYaml(
      composeSftpConfigDocument(
        validSftpIntent({ tokenMaxAgeDays: 7 }),
        testSftpServerEntry(),
      ),
    ) as Record<string, unknown>;
    expect(doc.authentication).toEqual({ token_max_age_days: 7 });
  });

  test("composes no authentication block when the intent states no policy", () => {
    const doc = parseYaml(
      composeConfigDocument(validIntent(), "/srv/jobs/abc/exchange"),
    ) as Record<string, unknown>;
    expect(doc.authentication).toBeUndefined();
  });

  test.each([0, -1, 1.5, MAX_TOKEN_MAX_AGE_DAYS + 1])(
    "the intent schema refuses %s days",
    (days) => {
      expect(
        jobExchangeIntentSchema.safeParse(
          validIntent({ tokenMaxAgeDays: days }),
        ).success,
      ).toBe(false);
    },
  );

  test("the intent schema admits the bound itself", () => {
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ tokenMaxAgeDays: MAX_TOKEN_MAX_AGE_DAYS }),
      ).success,
    ).toBe(true);
  });
});

describe("the composers forward the terms-side commitment", () => {
  // The console runs `alcove exchange` from this document at a separate
  // invocation, so an acceptance's declaration binds the run only if it reaches
  // the YAML. Both composers, because an sftp job assembles its spec directly
  // rather than through mintExchangeFile.
  test("forwards expectedPartnerDeduplicate as expected_partner_deduplicate", () => {
    for (const declared of [false, true]) {
      const intent = validIntent({ expectedPartnerDeduplicate: declared });
      const doc = parseYaml(
        composeConfigDocument(intent, "/srv/jobs/abc/exchange"),
      ) as Record<string, unknown>;
      expect(doc.expected_partner_deduplicate).toBe(declared);
    }
  });

  test("the sftp composer forwards it too", () => {
    for (const declared of [false, true]) {
      const intent = validSftpIntent({
        expectedPartnerDeduplicate: declared,
      });
      const doc = parseYaml(
        composeSftpConfigDocument(intent, testSftpServerEntry()),
      ) as Record<string, unknown>;
      expect(doc.expected_partner_deduplicate).toBe(declared);
    }
  });

  test("omits it when the intent holds no declaration (the two-config case)", () => {
    const doc = parseYaml(
      composeConfigDocument(validIntent(), "/srv/jobs/abc/exchange"),
    ) as Record<string, unknown>;
    expect(doc.expected_partner_deduplicate).toBeUndefined();
  });
});

describe("a webrtc run's allowed relays", () => {
  const SERVER = { host: "peers.test", path: "/psi/", secure: true };
  const composedConnection = (intent: JobWebrtcExchangeIntent) =>
    (
      parseYaml(
        composeWebrtcConfigDocument({ ...intent, side: "inviter" }, SERVER),
      ) as {
        connection: Record<string, unknown>;
      }
    ).connection;

  test.each([
    ["the exchange schema", jobExchangeIntentSchema],
    ["the create route's schema", jobCreateIntentSchema],
  ] as const)(
    "are admitted by %s and normalized by core's entry rule",
    (_, schema) => {
      const parsed = schema.safeParse(
        validWebrtcAcceptanceIntent({
          allowedRelays: [" Relay.Example.org. ", "other.example:443", "[::1]"],
        }),
      );
      expect(parsed.success).toBe(true);
      expect(parsed.data).toMatchObject({
        allowedRelays: ["relay.example.org", "other.example:443", "[::1]"],
      });
      expect(
        schema.safeParse(validWebrtcIntent({ allowedRelays: [] })).success,
      ).toBe(true);
    },
  );

  test.each([
    "turn:relay.example.org",
    "relay.example.org:0",
    "relay.example.org/path",
    "",
  ])("refuse the entry %j", (entry) => {
    for (const schema of [jobExchangeIntentSchema, jobCreateIntentSchema]) {
      const parsed = schema.safeParse(
        validWebrtcIntent({ allowedRelays: ["relay.example.org", entry] }),
      );
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.path).toEqual(["allowedRelays", 1]);
    }
  });

  test("are refused beside a run of the opened configuration, which states its own", () => {
    const { sharedSecret: _secret, ...rest } = validWebrtcIntent();
    const opened = { ...rest, mountedConfigurationOpened: true };
    for (const schema of [jobExchangeIntentSchema, jobCreateIntentSchema]) {
      expect(schema.safeParse(opened).success).toBe(true);
      const parsed = schema.safeParse({
        ...opened,
        allowedRelays: ["relay.example.org"],
      });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues).toEqual([
        expect.objectContaining({
          path: ["allowedRelays"],
          message: expect.stringContaining("connection.allowed_relays"),
        }),
      ]);
    }
  });

  test.each(["filedrop", "sftp"] as const)(
    "are refused on the %s arm",
    (channel) => {
      expect(
        jobExchangeIntentSchema.safeParse({
          ...validIntent(),
          channel,
          allowedRelays: ["relay.example.org"],
        }).success,
      ).toBe(false);
    },
  );

  test("are composed as connection.allowed_relays", () => {
    expect(
      composedConnection(
        validWebrtcIntent({
          allowedRelays: ["relay.example.org", "other.example:443"],
        }),
      ).allowed_relays,
    ).toEqual(["relay.example.org", "other.example:443"]);
    expect(
      composedConnection(validWebrtcIntent({ allowedRelays: [] }))
        .allowed_relays,
    ).toEqual([]);
  });

  test("compose no key where the intent states none", () => {
    expect(composedConnection(validWebrtcIntent())).not.toHaveProperty(
      "allowed_relays",
    );
  });

  describe("leave an accepted invitation's WebSocket relay out of the run the file states", () => {
    const TURN_URL = "turn:partner.example.net:3478";
    const WEBSOCKET_URL = "wss://ws.partner.example.net/relay";
    /** The relays a run of the file an acceptance leaves lists and leaves
     * out, read as the command line reads them. */
    const runRelays = (
      allowedRelays: Array<string> | undefined,
      invitationRelay: RelayLocator,
    ) => {
      const document = acceptedWith(
        validWebrtcAcceptanceIntent(
          allowedRelays !== undefined ? { allowedRelays } : {},
        ),
        { channel: "webrtc", signalingServer: SERVER },
        { relay: invitationRelay },
      );
      const parsed = safeParseExchangeSpec(parseYaml(document));
      expect(parsed.success).toBe(true);
      const connection = parsed.data?.connection;
      if (connection?.channel !== "webrtc")
        throw new Error("the written file is not a webrtc configuration");
      expect(connection.invitationRelay).toEqual(invitationRelay);
      expect(connection.allowedRelays).toEqual(allowedRelays);
      return selectRunRelay(connection);
    };

    test("an invitation naming only a WebSocket relay", () => {
      const relay = { websocket: WEBSOCKET_URL };
      expect(runRelays(["partner.example.net"], relay)).toEqual({
        websocket: [],
        websocketLeftOut: [{ source: "invitation", url: WEBSOCKET_URL }],
      });
      expect(runRelays([], relay).websocket).toEqual([]);
      expect(runRelays(["ws.partner.example.net"], relay)).toEqual({
        websocket: [{ source: "invitation", url: WEBSOCKET_URL }],
      });
      expect(runRelays(undefined, relay).websocket).toEqual([
        { source: "invitation", url: WEBSOCKET_URL },
      ]);
    });

    test("an invitation naming a TURN server and a WebSocket relay, the TURN server kept", () => {
      const selection = runRelays(["partner.example.net"], {
        turn: [TURN_URL],
        websocket: WEBSOCKET_URL,
      });
      expect(selection.turn).toEqual([{ source: "invitation", url: TURN_URL }]);
      expect(selection.turnLeftOut).toBeUndefined();
      expect(selection.websocket).toEqual([]);
      expect(selection.websocketLeftOut).toEqual([
        { source: "invitation", url: WEBSOCKET_URL },
      ]);
    });
  });
});

/** The `alcove.yaml` the stub's `accept` writes, as
 * {@link acceptedConfigDocument} describes it, with the edits an
 * acceptance of `intent` over `held` makes. */
function acceptedWith(
  intent: JobAcceptanceIntent,
  held: AcceptedConnection,
  written: Parameters<typeof acceptedConfigDocument>[0] = {},
  identityFile?: string,
): string {
  return editSensitiveYamlDocument(
    acceptedConfigDocument(written),
    "the accepted configuration",
    (doc) => {
      for (const { path, value } of acceptanceConfigurationEdits(
        intent,
        held,
        identityFile,
      ))
        doc.setIn([...path], value);
    },
  );
}

describe("the edits an acceptance makes to the alcove.yaml alcove accept wrote", () => {
  const SERVER: AcceptedConnection = {
    channel: "webrtc",
    signalingServer: { host: "peers.test", path: "/psi/", secure: true },
  };

  test("are none where the intent states no choice and the server takes TLS", () => {
    expect(
      acceptanceConfigurationEdits(validWebrtcAcceptanceIntent(), SERVER),
    ).toEqual([]);
  });

  test("set each stated choice at its snake_case key, and the file is a valid configuration", () => {
    const metadata: Metadata = [
      { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
      { name: "notes", type: "other", role: "payload", isPayload: true },
    ];
    const standardization: Standardization = [
      { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
    ];
    const intent = validWebrtcAcceptanceIntent({
      deduplicate: true,
      metadata,
      standardization,
      includeOwnColumns: "all",
      includeMatchingKey: true,
      tokenMaxAgeDays: 7,
      allowedRelays: ["relay.example.org"],
      options: { peerTimeoutMs: 120_000 },
    });
    const document = acceptedWith(intent, SERVER);
    const spec = safeParseExchangeSpec(parseYaml(document));
    expect(spec.success).toBe(true);
    const doc = parseYaml(document) as Record<string, unknown> & {
      linkage_terms: Record<string, unknown>;
      connection: Record<string, unknown>;
    };
    expect(doc.linkage_terms.deduplicate).toBe(true);
    expect(doc.linkage_terms.identity).toBe("Accepting Org");
    expect(doc.expected_partner_deduplicate).toBe(false);
    expect(doc.metadata).toEqual([
      { name: "ssn", type: "ssn", role: "linkage", is_payload: false },
      { name: "notes", type: "other", role: "payload", is_payload: true },
    ]);
    expect(spec.data?.standardization).toEqual(standardization);
    expect(doc.include_own_columns).toBe("all");
    expect(doc.include_matching_key).toBe(true);
    expect(doc.authentication).toEqual({ token_max_age_days: 7 });
    expect(doc.connection).toMatchObject({
      role: "acceptor",
      allowed_relays: ["relay.example.org"],
      options: { peer_timeout_ms: 120_000 },
    });
    expect(doc.connection.server).toEqual({
      host: "peers.test",
      path: "/psi/",
    });
  });

  test("states secure: false for a server that takes no TLS", () => {
    const doc = parseYaml(
      acceptedWith(
        validWebrtcAcceptanceIntent(),
        {
          channel: "webrtc",
          signalingServer: {
            host: "127.0.0.1",
            port: 9000,
            path: "/",
            secure: false,
          },
        },
        { server: { host: "127.0.0.1", port: 9000, path: "/" } },
      ),
    ) as { connection: { server: unknown } };
    expect(doc.connection.server).toEqual({
      host: "127.0.0.1",
      port: 9000,
      path: "/",
      secure: false,
    });
  });

  test("names the identity file for a certificate-signed acceptance", () => {
    const doc = parseYaml(
      acceptedWith(
        validWebrtcAcceptanceIntent({ signing: { mode: "certificate" } }),
        SERVER,
        {},
        "/data/identity.json",
      ),
    ) as { signing?: Record<string, unknown> };
    expect(doc.signing).toMatchObject({
      mode: "certificate",
      identity_file: "/data/identity.json",
    });
  });

  test("set the authored sftp connection in place of the block with the placeholder username", () => {
    const serverEntry: JobSftpServerEntry = {
      host: "sftp.partner.test",
      port: 2222,
      path: "/exchange",
      username: "linkage",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      privateKey: "@/run/secrets/partner-key",
    };
    const document = acceptedWith(
      validSftpAcceptanceIntent({ options: { pollIntervalMs: 5000 } }),
      { channel: "sftp", serverEntry },
      {
        connection: {
          channel: "sftp",
          server: {
            host: "sftp.partner.test",
            port: 2222,
            path: "/exchange",
            username: "REPLACE_WITH_SSH_USERNAME",
          },
        },
      },
    );
    const spec = safeParseExchangeSpec(parseYaml(document));
    expect(spec.success).toBe(true);
    const doc = parseYaml(document) as {
      connection: Record<string, unknown>;
    };
    expect(doc.connection).toEqual({
      channel: "sftp",
      server: {
        host: "sftp.partner.test",
        port: 2222,
        path: "/exchange",
        username: "linkage",
        host_key_fingerprint: TEST_HOST_KEY_FINGERPRINT,
        private_key: "@/run/secrets/partner-key",
      },
      options: { poll_interval_ms: 5000 },
    });
  });

  test.each([
    [
      "one shared folder",
      { channel: "filedrop", path: "exchange" },
      { channel: "filedrop", rendezvousPath: "/rendezvous" } as const,
      { channel: "filedrop", path: "/rendezvous" },
    ],
    [
      "a split pair",
      {
        channel: "filedrop",
        inboundPath: "to-acceptor",
        outboundPath: "to-inviter",
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
        },
      },
      {
        channel: "filedrop",
        rendezvousPath: "/inbound",
        outboundRendezvousPath: "/outbound",
      } as const,
      {
        channel: "filedrop",
        inbound_path: "/inbound",
        outbound_path: "/outbound",
        options: {
          retain_files: true,
          lockless_rendezvous: true,
          timestamp_in_filename: true,
        },
      },
    ],
  ])(
    "set the mounted folders in place of the folder names a filedrop invitation states, for %s",
    (_, connection, held, expected) => {
      const document = acceptedWith(validFiledropAcceptanceIntent(), held, {
        connection,
      });
      expect(safeParseExchangeSpec(parseYaml(document)).success).toBe(true);
      expect(
        (parseYaml(document) as { connection: unknown }).connection,
      ).toEqual(expected);
    },
  );
});

describe("sftp and filedrop acceptance intents", () => {
  test.each([
    ["sftp", validSftpAcceptanceIntent()],
    ["filedrop", validFiledropAcceptanceIntent()],
  ] as const)("admit an %s acceptance", (_, intent) => {
    for (const schema of [jobExchangeIntentSchema, jobCreateIntentSchema])
      expect(schema.safeParse(intent).success).toBe(true);
  });

  test.each([
    ["relays", { allowedRelays: ["relay.example.org"] }],
    ["a shared secret", { sharedSecret: "A".repeat(43) }],
    ["linkage terms", { linkageTerms: validLinkageTerms() }],
  ])("refuse an acceptance stating %s", (_, overrides) => {
    for (const intent of [
      validSftpAcceptanceIntent(),
      validFiledropAcceptanceIntent(),
    ])
      for (const schema of [jobExchangeIntentSchema, jobCreateIntentSchema])
        expect(schema.safeParse({ ...intent, ...overrides }).success).toBe(
          false,
        );
  });

  test("refuse an acceptor's run stating its terms in place of its invitation", () => {
    for (const intent of [
      validSftpIntent({ side: "acceptor" }),
      validIntent({ side: "acceptor" }),
    ])
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });
});

describe("a webrtc acceptance intent", () => {
  test.each([
    ["the exchange schema", jobExchangeIntentSchema],
    ["the create route's schema", jobCreateIntentSchema],
  ] as const)("is admitted by %s", (_, schema) => {
    expect(schema.safeParse(validWebrtcAcceptanceIntent()).success).toBe(true);
  });

  test.each([
    ["a shared secret", { sharedSecret: "A".repeat(43) }],
    ["linkage terms", { linkageTerms: validLinkageTerms() }],
    ["inline input", { inputCsv: "ssn\n1\n" }],
    ["no input file", { inputFile: undefined }],
    ["no label", { identity: undefined }],
    ["a blank label", { identity: "" }],
    ["an inviter's side", { side: "inviter" }],
    ["an encoded invitation with padding", { invitation: "QUJD==" }],
    [
      "an invitation past its bound",
      { invitation: "A".repeat(MAX_ENCODED_INVITATION_LENGTH + 1) },
    ],
    ["the partner's deduplicate", { expectedPartnerDeduplicate: true }],
  ])("is refused with %s", (_, overrides) => {
    for (const schema of [jobExchangeIntentSchema, jobCreateIntentSchema])
      expect(
        schema.safeParse({ ...validWebrtcAcceptanceIntent(), ...overrides })
          .success,
      ).toBe(false);
  });

  test("an acceptor's run stating neither its invitation nor an opened configuration is refused at the invitation", () => {
    for (const schema of [jobExchangeIntentSchema, jobCreateIntentSchema]) {
      const parsed = schema.safeParse(validWebrtcIntent({ side: "acceptor" }));
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path)).toContainEqual([
        "invitation",
      ]);
    }
  });
});

describe("jobExchangeIntentSchema rejects injection-shaped intents", () => {
  test("accepts a well-formed filedrop intent", () => {
    expect(jobExchangeIntentSchema.safeParse(validIntent()).success).toBe(true);
  });

  test("accepts an sftp intent with no connection field", () => {
    // The sftp arm holds no `remote`: a filedrop intent's shared fields with
    // the channel flipped to sftp is a well-formed sftp intent.
    const intent = { ...validIntent(), channel: "sftp" };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
  });

  test("rejects an unknown channel", () => {
    const intent = { ...validIntent(), channel: "webrtc" };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("admits only the two sides, and admits an intent stating none", () => {
    expect(
      jobExchangeIntentSchema.safeParse({ ...validIntent(), side: "inviter" })
        .success,
    ).toBe(true);
    expect(
      jobExchangeIntentSchema.safeParse(validFiledropAcceptanceIntent())
        .success,
    ).toBe(true);
    expect(
      jobExchangeIntentSchema.safeParse({ ...validIntent(), side: "auditor" })
        .success,
    ).toBe(false);
    expect(jobExchangeIntentSchema.safeParse(validIntent()).success).toBe(true);
  });

  test("rejects an unknown top-level key (no smuggled path/host)", () => {
    const intent = {
      ...validIntent(),
      // A client attempts to smuggle a connection path or credential reference.
      path: "/etc/passwd",
      server: { host: "evil.example", password: "@/root/.ssh/id_rsa" },
    };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects an unknown key inside options", () => {
    const intent = {
      ...validIntent(),
      // A path-valued file-sync option core holds but this boundary never
      // exposes: the server owns every directory.
      options: { outboundPath: "/srv/out", pollIntervalMs: 1000 },
    };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects a malformed shared secret", () => {
    const intent = { ...validIntent(), sharedSecret: "@/etc/shadow" };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects an empty input CSV", () => {
    const intent = { ...validIntent(), inputCsv: "" };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects linkage terms that fail core's schema", () => {
    // `identity` is optional in core's terms, but an empty label is not a name a
    // party can send -- the schema holds a present one to non-empty, and the
    // console's intent inherits that rather than restating it.
    const intent = {
      ...validIntent(),
      linkageTerms: { ...validLinkageTerms(), identity: "" },
    };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("accepts linkage terms holding no identity at all", () => {
    // The other side of the same rule: a party that supplied no name omits the
    // field, and the console composes a configuration that states none rather
    // than one naming a party nobody named.
    const { identity: _unnamed, ...withoutIdentity } = validLinkageTerms();
    const intent = { ...validIntent(), linkageTerms: withoutIdentity };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
  });
});

describe("composeConfigDocument is injection-closed", () => {
  test("forces the connection path to the server-chosen exchange directory", () => {
    const intent = validIntent();
    const yaml = composeConfigDocument(intent, "/srv/jobs/abc/exchange");
    const doc = parseYaml(yaml) as {
      connection: { channel: string; path: string };
      authentication?: unknown;
    };
    expect(doc.connection.channel).toBe("filedrop");
    expect(doc.connection.path).toBe("/srv/jobs/abc/exchange");
  });

  test("never assembles an authentication block (secret rides the key file)", () => {
    const yaml = composeConfigDocument(validIntent(), "/srv/jobs/abc/exchange");
    const doc = parseYaml(yaml) as Record<string, unknown>;
    expect(doc.authentication).toBeUndefined();
  });

  test("holds no host or credential field for a filedrop config", () => {
    const yaml = composeConfigDocument(validIntent(), "/srv/jobs/abc/exchange");
    expect(yaml).not.toContain("host");
    expect(yaml).not.toContain("password");
    expect(yaml).not.toContain("private_key");
  });

  test("passes only the numeric/boolean option subset through", () => {
    const intent = validIntent({
      options: { pollIntervalMs: 250, unexpectedFiles: "warn" },
    });
    const yaml = composeConfigDocument(intent, "/srv/jobs/abc/exchange");
    const doc = parseYaml(yaml) as {
      connection: { options?: Record<string, unknown> };
    };
    expect(doc.connection.options?.poll_interval_ms).toBe(250);
    expect(doc.connection.options?.unexpected_files).toBe("warn");
  });
});

describe("the sftp intent arm", () => {
  test("accepts a well-formed sftp intent", () => {
    expect(jobExchangeIntentSchema.safeParse(validSftpIntent()).success).toBe(
      true,
    );
  });

  test("rejects an unknown key on the sftp arm", () => {
    const intent = { ...validSftpIntent(), path: "/etc/passwd" };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects a smuggled server block on the sftp arm", () => {
    const intent = {
      ...validSftpIntent(),
      server: { host: "evil.example", password: "@/etc/shadow" },
    };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("the sftp arm rejects a sent remote field as an unknown key", () => {
    // The console provisions the one server, so a client that sends a `remote`
    // is rejected by the strict parse.
    const intent = { ...validSftpIntent(), remote: TEST_SFTP_REMOTE_NAME };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("the filedrop arm rejects a remote field", () => {
    const intent = { ...validIntent(), remote: TEST_SFTP_REMOTE_NAME };
    expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  // No channel floors the poll interval above core's own positive-integer rule:
  // the console warns about a sub-second interval (the CLI's anti-flood advisory,
  // raised at authoring time) and runs it, exactly as the command line does for
  // the operator who authored the connection.
  test("a sub-second pollIntervalMs is accepted on both channels", () => {
    expect(
      jobExchangeIntentSchema.safeParse(
        validSftpIntent({ options: { pollIntervalMs: 250 } }),
      ).success,
    ).toBe(true);
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ options: { pollIntervalMs: 250 } }),
      ).success,
    ).toBe(true);
  });

  test("a zero or negative pollIntervalMs is still refused on both channels", () => {
    for (const pollIntervalMs of [0, -1])
      for (const intent of [
        validSftpIntent({ options: { pollIntervalMs } }),
        validIntent({ options: { pollIntervalMs } }),
      ])
        expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("pollIntervalMs is admitted at core's timer ceiling and refused above it", () => {
    for (const make of [validSftpIntent, validIntent]) {
      expect(
        jobExchangeIntentSchema.safeParse(
          make({ options: { pollIntervalMs: MAX_TIMER_MS } }),
        ).success,
      ).toBe(true);
      expect(
        jobExchangeIntentSchema.safeParse(
          make({ options: { pollIntervalMs: MAX_TIMER_MS + 1 } }),
        ).success,
      ).toBe(false);
    }
  });

  test("connectionPerPoll is admitted on sftp and refused on filedrop", () => {
    expect(
      jobExchangeIntentSchema.safeParse(
        validSftpIntent({ options: { connectionPerPoll: true } }),
      ).success,
    ).toBe(true);
    // The mode dials a real SFTP session, which a filedrop client has none of, so
    // the strict parse refuses it rather than taking a value the run cannot honour.
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ options: { connectionPerPoll: true } }),
      ).success,
    ).toBe(false);
  });

  test("connectionPerPoll reaches the composed sftp config", () => {
    const yaml = composeSftpConfigDocument(
      validSftpIntent({ options: { connectionPerPoll: true } }),
      testSftpServerEntry(),
    );
    const doc = parseYaml(yaml) as {
      connection: { options?: Record<string, unknown> };
    };
    expect(doc.connection.options?.connection_per_poll).toBe(true);
  });

  test("writeWithoutRenaming is admitted on sftp and filedrop, and refused on webrtc", () => {
    for (const intent of [
      validSftpIntent({ options: { writeWithoutRenaming: true } }),
      validIntent({ options: { writeWithoutRenaming: true } }),
    ])
      expect(jobExchangeIntentSchema.safeParse(intent).success).toBe(true);
    expect(
      jobExchangeIntentSchema.safeParse(
        validWebrtcIntent({ options: { writeWithoutRenaming: true } }),
      ).success,
    ).toBe(false);
  });

  test("writeWithoutRenaming reaches the composed sftp and filedrop configs", () => {
    const composed = [
      composeSftpConfigDocument(
        validSftpIntent({ options: { writeWithoutRenaming: true } }),
        testSftpServerEntry(),
      ),
      composeConfigDocument(
        validIntent({ options: { writeWithoutRenaming: true } }),
        "/data/rendezvous",
      ),
    ];
    for (const yaml of composed) {
      const doc = parseYaml(yaml) as {
        connection: { options?: Record<string, unknown> };
      };
      expect(doc.connection.options?.write_without_renaming).toBe(true);
    }
  });
});

// Each tuning setting authored on the console must survive to the config the CLI
// loads, under the snake_case name core's schema reads.
describe("the connection-tuning settings reach the composed config", () => {
  test("every setting round-trips into a filedrop config", () => {
    const yaml = composeConfigDocument(
      validIntent({
        options: {
          pollIntervalMs: 250,
          peerTimeoutMs: 7_200_000,
          serverConnectTimeoutMs: 45_000,
          maxReconnectAttempts: 12,
        },
      }),
      "/srv/jobs/abc/exchange",
    );
    const doc = parseYaml(yaml) as {
      connection: { options?: Record<string, unknown> };
    };
    expect(doc.connection.options).toMatchObject({
      poll_interval_ms: 250,
      peer_timeout_ms: 7_200_000,
      server_connect_timeout_ms: 45_000,
      max_reconnect_attempts: 12,
    });
  });

  test("an intent with no options composes no options block at all", () => {
    const doc = parseYaml(
      composeConfigDocument(validIntent(), "/srv/jobs/abc/exchange"),
    ) as { connection: { options?: Record<string, unknown> } };
    expect(doc.connection.options).toBeUndefined();
  });
});

// The retry-budget ceiling is imported from core rather than a copied
// literal, so these bind to core's own MAX_RECONNECT_ATTEMPTS: a schema that
// drifted back to a stale literal would fail one of the two assertions below.
describe("maxReconnectAttempts is bounded by core's own MAX_RECONNECT_ATTEMPTS", () => {
  test("refuses a value past the ceiling on the exchange and zero-setup arms", () => {
    for (const result of [
      jobExchangeIntentSchema.safeParse(
        validIntent({
          options: { maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS + 1 },
        }),
      ),
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({
          options: { maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS + 1 },
        }),
      ),
    ])
      expect(result.success).toBe(false);
  });

  test("admits the ceiling itself on both arms", () => {
    for (const result of [
      jobExchangeIntentSchema.safeParse(
        validIntent({
          options: { maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS },
        }),
      ),
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({
          options: { maxReconnectAttempts: MAX_RECONNECT_ATTEMPTS },
        }),
      ),
    ])
      expect(result.success).toBe(true);
  });
});

// peer_id is the one free-text option: it becomes a filename prefix in a
// server-owned directory, so its shape is bounded here, while every rule ABOUT it
// (the timestamp dependency, the reserved value) stays core's and is enforced by
// running core's own schema over the block.
describe("the options peer_id and its cross-field rules", () => {
  const withPeerId = (peerId: string) =>
    validIntent({ options: { peerId, timestampInFilename: true } });

  test("accepts a plain label", () => {
    expect(
      jobExchangeIntentSchema.safeParse(withPeerId("clinic-a")).success,
    ).toBe(true);
    expect(
      jobExchangeIntentSchema.safeParse(withPeerId("Site 2_b")).success,
    ).toBe(true);
  });

  test.each([
    ["a path separator", "../etc/passwd"],
    ["a bare separator", "a/b"],
    ["a leading dash", "-save"],
    ["a trailing space", "site "],
    ["an empty label", ""],
    ["a newline", "site\nother"],
    ["a Windows-reserved character", 'site"x'],
    ["a NUL byte", `site${String.fromCharCode(0)}`],
    ["an over-long label", "a".repeat(65)],
  ])("rejects %s", (_label, peerId) => {
    expect(jobExchangeIntentSchema.safeParse(withPeerId(peerId)).success).toBe(
      false,
    );
  });

  test("rejects the reserved peer_id in core's own words", () => {
    const parsed = jobExchangeIntentSchema.safeParse(withPeerId("temp"));
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(
      parsed.error.issues.some((i) => i.message.includes("reserved")),
    ).toBe(true);
  });

  test("rejects a peer_id without timestamped filenames", () => {
    const intent = validIntent({ options: { peerId: "clinic-a" } });
    const parsed = jobExchangeIntentSchema.safeParse(intent);
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(
      parsed.error.issues.some((i) =>
        i.message.includes("peer_id requires timestamp_in_filename"),
      ),
    ).toBe(true);
  });

  test("rejects retain mode contradicted by an explicit toggle", () => {
    const parsed = jobExchangeIntentSchema.safeParse(
      validIntent({
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: false,
        },
      }),
    );
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(
      parsed.error.issues.some((i) =>
        i.message.includes("retain_files requires timestamp_in_filename"),
      ),
    ).toBe(true);
  });

  test("accepts the retain trio, and forwards it into the composed config", () => {
    const options = {
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
      peerId: "clinic-a",
    };
    expect(
      jobExchangeIntentSchema.safeParse(validIntent({ options })).success,
    ).toBe(true);
    const doc = parseYaml(
      composeConfigDocument(validIntent({ options }), "/srv/jobs/x/exchange"),
    ) as { connection: { options?: Record<string, unknown> } };
    expect(doc.connection.options?.retain_files).toBe(true);
    expect(doc.connection.options?.lockless_rendezvous).toBe(true);
    expect(doc.connection.options?.timestamp_in_filename).toBe(true);
    expect(doc.connection.options?.peer_id).toBe("clinic-a");
  });

  test("the same rules hold on the zero-setup arm", () => {
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({ options: { peerId: "clinic-a" } }),
      ).success,
    ).toBe(false);
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({
          options: { peerId: "clinic-a", timestampInFilename: true },
        }),
      ).success,
    ).toBe(true);
  });
});

describe("zeroSetupOptionsArgv", () => {
  test("emits nothing when no option was set", () => {
    expect(zeroSetupOptionsArgv(undefined)).toEqual([]);
    expect(zeroSetupOptionsArgv({})).toEqual([]);
  });

  test("emits the retain trio and the party name", () => {
    expect(
      zeroSetupOptionsArgv({
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
        peerId: "clinic-a",
      }),
    ).toEqual([
      "--retain-files",
      "--lockless-rendezvous",
      "--timestamp-in-filename",
      "--peer-id=clinic-a",
    ]);
  });

  test("emits nothing for an explicitly-off toggle", () => {
    expect(
      zeroSetupOptionsArgv({
        retainFiles: false,
        locklessRendezvous: false,
        timestampInFilename: false,
      }),
    ).toEqual([]);
  });

  test("holds the party name as a single =value token", () => {
    const argv = zeroSetupOptionsArgv({
      timestampInFilename: true,
      peerId: "clinic-a",
    });
    expect(argv).toContain("--peer-id=clinic-a");
    expect(argv).not.toContain("--peer-id");
  });

  test("emits no flag for unexpected_files, which has none", () => {
    expect(zeroSetupOptionsArgv({ unexpectedFiles: "warn" })).toEqual([]);
  });

  test("emits each tuning setting in the unit its own flag takes", () => {
    expect(
      zeroSetupOptionsArgv({
        pollIntervalMs: 250,
        peerTimeoutMs: 7_200_000,
        inactivityTimeoutMs: 5_400_000,
        serverConnectTimeoutMs: 45_000,
        maxReconnectAttempts: 12,
        connectionPerPoll: true,
      }),
    ).toEqual([
      "--polling-frequency=250ms",
      "--peer-timeout=7200s",
      "--inactivity-timeout=5400s",
      "--connection-timeout=45s",
      "--max-reconnect-attempts=12",
      "--connection-per-poll",
    ]);
  });

  test("emits a zero retry budget, which means connect once and do not retry", () => {
    expect(zeroSetupOptionsArgv({ maxReconnectAttempts: 0 })).toEqual([
      "--max-reconnect-attempts=0",
    ]);
  });

  test("emits no session-mode flag when the mode is off", () => {
    expect(zeroSetupOptionsArgv({ connectionPerPoll: false })).toEqual([]);
  });

  test("emits the write-without-renaming flag only when it is on", () => {
    expect(zeroSetupOptionsArgv({ writeWithoutRenaming: true })).toEqual([
      "--write-without-renaming",
    ]);
    expect(zeroSetupOptionsArgv({ writeWithoutRenaming: false })).toEqual([]);
  });
});

/** Retain mode with the two settings core requires alongside it -- the option
 * block a split-directory exchange runs under. */
function retainModeOptions() {
  return {
    retainFiles: true,
    timestampInFilename: true,
    locklessRendezvous: true,
  };
}

describe("composeSftpConfigDocument", () => {
  test("writes snake_case fields with @path credential refs verbatim at rest", () => {
    const entry = {
      ...testSftpServerEntry(),
      keyboardInteractive: true,
    };
    const yaml = composeSftpConfigDocument(validSftpIntent(), entry);
    const doc = parseYaml(yaml) as {
      connection: { channel: string; server: Record<string, unknown> };
    };
    expect(doc.connection.channel).toBe("sftp");
    expect(doc.connection.server.host).toBe("sftp.example.org");
    expect(doc.connection.server.port).toBe(2222);
    expect(doc.connection.server.password).toBe(
      "@/etc/alcove/prod-east-password",
    );
    expect(doc.connection.server.host_key_fingerprint).toBe(
      TEST_HOST_KEY_FINGERPRINT,
    );
    expect(doc.connection.server.keyboard_interactive).toBe(true);
    expect(yaml).not.toContain("hostKeyFingerprint");
    expect(yaml).not.toContain("keyboardInteractive");
  });

  test("holds no client connection field (server block is the entry alone)", () => {
    const yaml = composeSftpConfigDocument(
      validSftpIntent(),
      testSftpServerEntry(),
    );
    // The intent contributes no connection material: no `remote` key, and no
    // would-be remote name reaches the document.
    expect(yaml).not.toContain("remote");
    expect(yaml).not.toContain(TEST_SFTP_REMOTE_NAME);
  });

  test("client linkage terms and metadata land exactly as filedrop's do", () => {
    const intentFields = {
      metadata: editedMetadata,
      standardization: editedStandardization,
    };
    const sftpDoc = parseYaml(
      composeSftpConfigDocument(
        validSftpIntent(intentFields),
        testSftpServerEntry(),
      ),
    ) as Record<string, unknown>;
    const filedropDoc = parseYaml(
      composeConfigDocument(validIntent(intentFields), "/srv/jobs/x/exchange"),
    ) as Record<string, unknown>;
    expect(sftpDoc.linkage_terms).toEqual(filedropDoc.linkage_terms);
    expect(sftpDoc.metadata).toEqual(filedropDoc.metadata);
    expect(sftpDoc.standardization).toEqual(filedropDoc.standardization);
  });

  test("never assembles an authentication block", () => {
    const doc = parseYaml(
      composeSftpConfigDocument(validSftpIntent(), testSftpServerEntry()),
    ) as Record<string, unknown>;
    expect(doc.authentication).toBeUndefined();
  });

  test("forwards the sftp option subset under the connection", () => {
    const yaml = composeSftpConfigDocument(
      validSftpIntent({
        options: { pollIntervalMs: 5000, retainFiles: false },
      }),
      testSftpServerEntry(),
    );
    const doc = parseYaml(yaml) as {
      connection: { options?: Record<string, unknown> };
    };
    expect(doc.connection.options?.poll_interval_ms).toBe(5000);
    expect(doc.connection.options?.retain_files).toBe(false);
  });

  test("the document parses back through core's exchange-spec schema", () => {
    const yaml = composeSftpConfigDocument(
      validSftpIntent(),
      testSftpServerEntry(),
    );
    const parsed = safeParseExchangeSpec(parseYaml(yaml));
    expect(parsed.success).toBe(true);
  });

  test("a split-directory entry composes the pair, never a shared path", () => {
    const yaml = composeSftpConfigDocument(
      validSftpIntent({ options: retainModeOptions() }),
      testSplitSftpServerEntry(),
    );
    const doc = parseYaml(yaml) as {
      connection: { server: Record<string, unknown> };
    };
    expect(doc.connection.server.inbound_path).toBe("/exchange/in");
    expect(doc.connection.server.outbound_path).toBe("/exchange/out");
    expect(doc.connection.server.path).toBeUndefined();
    expect(yaml).not.toContain("inboundPath");
    expect(safeParseExchangeSpec(parseYaml(yaml)).success).toBe(true);
  });

  test("a split-directory entry without retain mode composes no document", () => {
    // The precondition the console states while the operator is still at the
    // controls is not merely advisory: the compose refuses the same combination,
    // so a split can never reach a run under delete mode.
    expect(() =>
      composeSftpConfigDocument(validSftpIntent(), testSplitSftpServerEntry()),
    ).toThrow(/retain_files/);
  });
});

describe("composeKeyFileDocument", () => {
  test("writes only the shared secret, no expiry", () => {
    const body = JSON.parse(composeKeyFileDocument(validIntent())) as {
      sharedSecret: string;
      expires?: string;
    };
    expect(body.sharedSecret).toBe(validIntent().sharedSecret);
    expect(body.expires).toBeUndefined();
  });

  test("serializes the sftp arm's secret identically", () => {
    expect(composeKeyFileDocument(validSftpIntent())).toBe(
      composeKeyFileDocument(validIntent()),
    );
  });
});

describe("run artifact record/keys/terms pairing", () => {
  // The web app cannot import apps/cli's keysPathFor or agreedTermsPathFor, so
  // this pins the same derivation (a trailing `.json` replaced by `.keys.json`
  // or `.terms.json`) the CLI applies to the record path: the names the server
  // serves must match the ones the CLI writes beside the record.
  test("keys and terms are the record name under the CLI's suffix rule", () => {
    const names = runArtifactNames("2026-07-08T14-32-00-000Z");
    const stem = names.record.slice(0, -".json".length);
    expect(names.record.endsWith(".json")).toBe(true);
    expect(names.keys).toBe(`${stem}.keys.json`);
    expect(names.terms).toBe(`${stem}.terms.json`);
  });
});

// The zero-setup intent is the ONLY channel from the client into a zero-setup CLI
// invocation. These pin its injection-closure: it holds no secret/terms/
// connection material, only a bounded input source and closed-vocabulary tuning.
describe("jobZeroSetupIntentSchema accepts the allowed fields", () => {
  test("accepts a well-formed filedrop zero-setup intent", () => {
    expect(
      jobZeroSetupIntentSchema.safeParse(validZeroSetupIntent()).success,
    ).toBe(true);
  });

  test("accepts a well-formed sftp zero-setup intent with no connection field", () => {
    expect(
      jobZeroSetupIntentSchema.safeParse(validZeroSetupSftpIntent()).success,
    ).toBe(true);
  });

  test("accepts the optional linkageStrategy enum and identity label", () => {
    for (const linkageStrategy of ["cascade", "single-pass"] as const)
      expect(
        jobZeroSetupIntentSchema.safeParse(
          validZeroSetupIntent({ linkageStrategy, identity: "county-health" }),
        ).success,
      ).toBe(true);
  });

  test("accepts this party's own deduplicate, either way round", () => {
    // The zero-setup mode's own side of the matching cardinality, forwarded to
    // the CLI's --deduplicate. Not the exchange mode's expectedPartnerDeduplicate,
    // which binds the partner's presented value and has no place here.
    for (const deduplicate of [true, false])
      expect(
        jobZeroSetupIntentSchema.safeParse(
          validZeroSetupIntent({ deduplicate }),
        ).success,
      ).toBe(true);
  });

  test("rejects a non-boolean deduplicate", () => {
    const intent = { ...validZeroSetupIntent(), deduplicate: "yes" };
    expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("accepts a mounted inputFile reference in place of inputCsv", () => {
    const intent = {
      mode: "zeroSetup",
      channel: "filedrop",
      inputFile: SAMPLE_INPUT_FILE_REF,
    };
    expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(true);
  });

  test("accepts a sub-second poll interval and the event-stream toggle", () => {
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupSftpIntent({
          options: { pollIntervalMs: 250 },
          eventStream: true,
        }),
      ).success,
    ).toBe(true);
  });
});

describe("the zero-setup arms admit the party's own field delimiter", () => {
  // The Direct exchange step offers the delimiter control its invitation
  // siblings offer, so the choice reaches the CLI through this boundary. Core
  // owns the accepted set; what is pinned here is that this arm reaches for the
  // same grade the exchange arm applies, that the value arrives resolved, that
  // an intent omitting it still parses (the run then reads commas), and that a
  // refused one is named by field rather than reaching the subprocess.
  test("accepts a named delimiter, on both arms", () => {
    for (const csvDelimiter of ["\t", "|", ";", "detect"])
      for (const intent of [
        validZeroSetupIntent({ csvDelimiter }),
        validZeroSetupSftpIntent({ csvDelimiter }),
      ])
        expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(true);
  });

  test("resolves the spellings a party may write, as the exchange arm does", () => {
    const parsed = jobZeroSetupIntentSchema.safeParse(
      validZeroSetupIntent({ csvDelimiter: "tab" }),
    );
    expect(parsed.success).toBe(true);
    expect((parsed.success ? parsed.data : undefined)?.csvDelimiter).toBe("\t");
  });

  test("accepts an intent omitting the field, which runs at the comma", () => {
    const parsed = jobZeroSetupIntentSchema.safeParse(validZeroSetupIntent());
    expect(parsed.success).toBe(true);
    expect(
      (parsed.success ? parsed.data : undefined)?.csvDelimiter,
    ).toBeUndefined();
  });

  test("rejects a value outside the accepted set, naming the field", () => {
    for (const refused of ["", '"', "||", "\n"]) {
      const parsed = jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({ csvDelimiter: refused }),
      );
      expect(parsed.success).toBe(false);
      const issue = parsed.success ? undefined : parsed.error.issues[0];
      expect(issue?.path).toEqual(["csvDelimiter"]);
      expect(issue?.message).toContain("csvDelimiter");
      // The refused value is described by shape, never echoed.
      expect(issue?.message).not.toContain(`"${refused}"`);
    }
  });

  test("rejects a value past the field's bound, at the field's path", () => {
    const padding = MAX_CSV_DELIMITER_LENGTH - "detect".length;
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({ csvDelimiter: " ".repeat(padding) + "detect" }),
      ).success,
    ).toBe(true);
    const parsed = jobZeroSetupIntentSchema.safeParse(
      validZeroSetupIntent({
        csvDelimiter: " ".repeat(padding + 1) + "detect",
      }),
    );
    expect(parsed.success).toBe(false);
    const paths = parsed.success
      ? []
      : parsed.error.issues.map((issue) => issue.path);
    expect(paths).toContainEqual(["csvDelimiter"]);
  });

  test("rejects it on the create route's own union too", () => {
    expect(
      jobCreateIntentSchema.safeParse(
        validZeroSetupIntent({ csvDelimiter: "||" }),
      ).success,
    ).toBe(false);
  });
});

// Every option a zero-setup arm admits has a flag on the argv this mode builds,
// so nothing an operator authors is accepted and then dropped. What has no flag
// -- or no faithful flag form -- is refused here instead.
describe("the zero-setup arms admit only what their argv can hold", () => {
  test("refuses unexpectedFiles, which has no CLI flag at all", () => {
    for (const intent of [
      validZeroSetupIntent({ options: { unexpectedFiles: "warn" } }),
      validZeroSetupSftpIntent({ options: { unexpectedFiles: "warn" } }),
    ])
      expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("admits inactivityTimeoutMs on both arms, held to the peer timeout's bounds", () => {
    for (const build of [validZeroSetupIntent, validZeroSetupSftpIntent]) {
      for (const field of ["peerTimeoutMs", "inactivityTimeoutMs"] as const) {
        const admits = (ms: number) =>
          jobZeroSetupIntentSchema.safeParse(
            build({ options: { [field]: ms } }),
          ).success;
        expect(admits(60_000)).toBe(true);
        expect(admits(MAX_TIMEOUT_SECONDS * 1000)).toBe(true);
        expect(admits((MAX_TIMEOUT_SECONDS + 1) * 1000)).toBe(false);
        expect(admits(1500)).toBe(false);
        expect(admits(0)).toBe(false);
      }
    }
  });

  test("refuses a timeout that is not a whole number of seconds", () => {
    for (const options of [
      { peerTimeoutMs: 1500 },
      { inactivityTimeoutMs: 1500 },
      { serverConnectTimeoutMs: 45_500 },
    ])
      expect(
        jobZeroSetupIntentSchema.safeParse(validZeroSetupIntent({ options }))
          .success,
      ).toBe(false);
  });

  test("refuses a timeout past the seven-day ceiling its flag is capped at", () => {
    // Accepting one would create a job -- occupying the console's single run
    // slot -- whose spawned CLI refuses the argv it was created to run.
    const overCeilingMs = (MAX_TIMEOUT_SECONDS + 1) * 1000;
    for (const options of [
      { peerTimeoutMs: overCeilingMs },
      { serverConnectTimeoutMs: overCeilingMs },
    ])
      expect(
        jobZeroSetupIntentSchema.safeParse(validZeroSetupIntent({ options }))
          .success,
      ).toBe(false);
    // The ceiling itself is admissible: the CLI's own cap is inclusive.
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({
          options: { peerTimeoutMs: MAX_TIMEOUT_SECONDS * 1000 },
        }),
      ).success,
    ).toBe(true);
    // The exchange mode composes a configuration document rather than a flag,
    // and that document's peer_timeout_ms holds the same ceiling.
    expect(
      jobExchangeIntentSchema.safeParse(
        validIntent({ options: { peerTimeoutMs: overCeilingMs } }),
      ).success,
    ).toBe(false);
  });

  test("accepts a whole-second timeout and every other tuning setting", () => {
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupSftpIntent({
          options: {
            pollIntervalMs: 250,
            peerTimeoutMs: 7_200_000,
            inactivityTimeoutMs: 5_400_000,
            serverConnectTimeoutMs: 45_000,
            maxReconnectAttempts: 12,
            connectionPerPoll: true,
          },
        }),
      ).success,
    ).toBe(true);
  });

  test("admits the ignore-files-older-than age as whole seconds or infinite", () => {
    for (const build of [validZeroSetupIntent, validZeroSetupSftpIntent]) {
      const admits = (window: number | "infinite") =>
        jobZeroSetupIntentSchema.safeParse(
          build({ options: { ignoreFilesOlderThanMs: window } }),
        ).success;
      expect(admits(10_800_000)).toBe(true);
      expect(admits("infinite")).toBe(true);
      expect(admits(MAX_TIMEOUT_SECONDS * 1000)).toBe(true);
      expect(admits((MAX_TIMEOUT_SECONDS + 1) * 1000)).toBe(false);
      expect(admits(1500)).toBe(false);
      expect(admits(0)).toBe(false);
    }
    const exchange = (window: number | "infinite") =>
      jobExchangeIntentSchema.safeParse(
        validIntent({ options: { ignoreFilesOlderThanMs: window } }),
      ).success;
    expect(exchange(1500)).toBe(true);
    expect(exchange("infinite")).toBe(true);
    expect(exchange(0)).toBe(false);
    expect(exchange((MAX_TIMEOUT_SECONDS + 1) * 1000)).toBe(false);
  });

  test("accepts writeWithoutRenaming on both arms", () => {
    for (const intent of [
      validZeroSetupSftpIntent({ options: { writeWithoutRenaming: true } }),
      validZeroSetupIntent({ options: { writeWithoutRenaming: true } }),
    ])
      expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(true);
  });

  test("refuses connectionPerPoll on the filedrop arm, as the exchange mode does", () => {
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({ options: { connectionPerPoll: true } }),
      ).success,
    ).toBe(false);
  });
});

describe("jobZeroSetupIntentSchema is injection-closed and strict", () => {
  test("rejects a body that omits mode (a zero-setup intent must name itself)", () => {
    const noMode: Record<string, unknown> = { ...validZeroSetupIntent() };
    delete noMode.mode;
    expect(jobZeroSetupIntentSchema.safeParse(noMode).success).toBe(false);
  });

  test("rejects a sharedSecret on either arm", () => {
    for (const base of [validZeroSetupIntent(), validZeroSetupSftpIntent()]) {
      const intent = { ...base, sharedSecret: "A".repeat(43) };
      expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
    }
  });

  test("rejects linkageTerms, metadata, standardization, the commitment, side", () => {
    for (const smuggled of [
      { linkageTerms: validLinkageTerms() },
      { metadata: editedMetadata },
      { standardization: editedStandardization },
      { expectedPartnerDeduplicate: false },
      { side: "acceptor" },
    ]) {
      const intent = { ...validZeroSetupIntent(), ...smuggled };
      expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
    }
  });

  test("rejects a smuggled connection field (server / remote / path)", () => {
    for (const smuggled of [
      { server: { host: "evil.example", password: "@/etc/shadow" } },
      { remote: TEST_SFTP_REMOTE_NAME },
      { path: "/etc/passwd" },
    ]) {
      const intent = { ...validZeroSetupSftpIntent(), ...smuggled };
      expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
    }
  });

  test("rejects an unknown linkageStrategy value (closed enum)", () => {
    const intent = { ...validZeroSetupIntent(), linkageStrategy: "turbo" };
    expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects an over-length identity label", () => {
    const intent = validZeroSetupIntent({
      identity: "i".repeat(MAX_IDENTITY_LENGTH + 1),
    });
    expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("rejects a flag-shaped (leading-dash) identity label", () => {
    // A `-`-leading identity such as "--save" could, absent this guard, be parsed
    // by the CLI as its own flag. The schema refuses it on both channel arms; the
    // driver's =value emission is the second layer.
    for (const identity of ["--save", "-x", "-"]) {
      for (const base of [validZeroSetupIntent(), validZeroSetupSftpIntent()]) {
        const intent = { ...base, identity };
        expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
        expect(jobCreateIntentSchema.safeParse(intent).success).toBe(false);
      }
    }
    // A benign label that merely contains a dash later is still accepted.
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupIntent({ identity: "county-health" }),
      ).success,
    ).toBe(true);
  });

  test("rejects an identity label holding a control character", () => {
    // The label rides the run into this party's own disclosure record, so a NUL or
    // an ESC in it is refused at the boundary rather than caught incidentally where
    // the child is spawned. Single-line, so the whitespace controls the retention
    // note admits are refused here too.
    for (const code of [0x00, 0x07, 0x09, 0x0a, 0x0d, 0x1b, 0x7f, 0x9b]) {
      const identity = `County${String.fromCharCode(code)}Health`;
      for (const base of [validZeroSetupIntent(), validZeroSetupSftpIntent()]) {
        const intent = { ...base, identity };
        expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
        expect(jobCreateIntentSchema.safeParse(intent).success).toBe(false);
      }
    }
  });

  test("accepts an identity label written in the operator's own script", () => {
    // The rule bounds control characters, not the operator's alphabet: a label
    // that cannot be spelled in ASCII is a legitimate party name, and the value
    // reaches the CLI as one argv token whatever letters it holds.
    for (const identity of [
      "Agencia Española de Protección de Datos",
      "北京市统计局",
      "Département de la Santé",
    ])
      expect(
        jobZeroSetupIntentSchema.safeParse(validZeroSetupIntent({ identity }))
          .success,
      ).toBe(true);
  });

  test("rejects an unknown channel", () => {
    const intent = { ...validZeroSetupIntent(), channel: "webrtc" };
    expect(jobZeroSetupIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("enforces exactly one input source (neither and both fail)", () => {
    const neither: Record<string, unknown> = { ...validZeroSetupIntent() };
    delete neither.inputCsv;
    expect(jobZeroSetupIntentSchema.safeParse(neither).success).toBe(false);
    const both = {
      ...validZeroSetupIntent(),
      inputFile: SAMPLE_INPUT_FILE_REF,
    };
    expect(jobZeroSetupIntentSchema.safeParse(both).success).toBe(false);
  });

  test("refuses a non-positive poll interval, as the exchange arm does", () => {
    expect(
      jobZeroSetupIntentSchema.safeParse(
        validZeroSetupSftpIntent({ options: { pollIntervalMs: 0 } }),
      ).success,
    ).toBe(false);
  });
});

describe("the zero-setup arms bound the poll interval at core's timer ceiling", () => {
  test("a poll interval at the ceiling is admitted and one past it is refused", () => {
    for (const make of [validZeroSetupIntent, validZeroSetupSftpIntent]) {
      expect(
        jobZeroSetupIntentSchema.safeParse(
          make({ options: { pollIntervalMs: MAX_TIMER_MS } }),
        ).success,
      ).toBe(true);
      expect(
        jobZeroSetupIntentSchema.safeParse(
          make({ options: { pollIntervalMs: MAX_TIMER_MS + 1 } }),
        ).success,
      ).toBe(false);
    }
  });
});

describe("jobCreateIntentSchema discriminates on mode", () => {
  test("a body with no mode defaults to the exchange arm (merged client)", () => {
    const parsed = jobCreateIntentSchema.safeParse(validIntent());
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.mode).toBe("exchange");
  });

  test("an explicit mode: exchange parses as exchange", () => {
    const parsed = jobCreateIntentSchema.safeParse({
      ...validIntent(),
      mode: "exchange",
    });
    expect(parsed.success).toBe(true);
  });

  test("a zeroSetup body routes to the zero-setup arm", () => {
    const parsed = jobCreateIntentSchema.safeParse(validZeroSetupIntent());
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.mode).toBe("zeroSetup");
  });

  test("a zeroSetup body holding a sharedSecret fails the strict parse", () => {
    const intent = { ...validZeroSetupIntent(), sharedSecret: "A".repeat(43) };
    expect(jobCreateIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("an exchange body missing its sharedSecret fails (not silently zeroSetup)", () => {
    const noSecret: Record<string, unknown> = { ...validIntent() };
    delete noSecret.sharedSecret;
    expect(jobCreateIntentSchema.safeParse(noSecret).success).toBe(false);
  });

  test("an unknown mode is rejected", () => {
    const intent = { ...validZeroSetupIntent(), mode: "bootstrap" };
    expect(jobCreateIntentSchema.safeParse(intent).success).toBe(false);
  });

  test("a connection key on either mode fails the strict parse", () => {
    for (const base of [validIntent(), validZeroSetupIntent()]) {
      const intent = { ...base, connection: { host: "evil.example" } };
      expect(jobCreateIntentSchema.safeParse(intent).success).toBe(false);
    }
  });
});

describe("zeroSetupSftpArgv maps the effective connection to argv", () => {
  test("builds the sftp URL from host, port, and path", () => {
    const argv = zeroSetupSftpArgv(testSftpServerEntry());
    expect(argv[0]).toBe("sftp://sftp.example.org:2222/exchange");
  });

  // The CLI's sftp:// branch is core's parseSftpUrl, so reading the URL back
  // through it is reading it the way the zero-setup child does.
  test.each([
    ["unset", undefined],
    ["relative", "exchange/in"],
    ["%-bearing", "50%25 off/in"],
  ])(
    "an %s remote directory reads back unchanged in the CLI",
    (_label, path) => {
      const argv = zeroSetupSftpArgv({
        host: "sftp.example.org",
        ...(path !== undefined ? { path } : {}),
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      });
      expect(parseSftpUrl(argv[0]).path).toBe(path);
    },
  );

  test.each([
    ["a . segment", { path: "/exchange/./in" }],
    ["a .. segment", { path: "exchange/../in" }],
    ["the root /", { path: "/" }],
    [
      "a split's root inbound half",
      { inboundPath: "/", outboundPath: "/exchange/out" },
    ],
  ])(
    "refuses a remote directory with %s with the classified refusal",
    (_label, directory) => {
      expect(() =>
        zeroSetupSftpArgv({
          host: "sftp.example.org",
          ...directory,
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        }),
      ).toThrow(ZeroSetupRemoteDirectoryError);
    },
  );

  test("a split's outbound half keeps a . segment", () => {
    const argv = zeroSetupSftpArgv({
      host: "sftp.example.org",
      inboundPath: "/exchange/in",
      outboundPath: "/exchange/./out",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    });
    expect(argv).toContain("--outbound-path=/exchange/./out");
  });

  test("a split entry puts the inbound half on the URL and flags the outbound", () => {
    const argv = zeroSetupSftpArgv(testSplitSftpServerEntry());
    expect(argv[0]).toBe("sftp://sftp.example.org:2222/exchange/in");
    expect(argv).toContain("--outbound-path=/exchange/out");
  });

  test("a single shared directory flags no outbound path", () => {
    expect(zeroSetupSftpArgv(testSftpServerEntry()).join(" ")).not.toContain(
      "--outbound-path",
    );
  });

  test("brackets a bare IPv6 host into a valid URL", () => {
    const argv = zeroSetupSftpArgv({
      host: "::1",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    });
    expect(argv[0]).toBe("sftp://[::1]");
  });

  test("adopts the WHATWG-canonical form of a non-canonical IPv6 literal", () => {
    // A legitimately-provisioned but non-canonical IPv6 (leading zeros) and an
    // uppercase-hex one both compose to the single canonical bracketed form. The
    // relaxed check adopts url.hostname rather than rejecting a host that does not
    // equal the input verbatim, matching what exchange mode accepts.
    for (const host of ["2001:0db8::0001", "2001:DB8::1", "2001:db8::1"]) {
      const argv = zeroSetupSftpArgv({
        host,
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      });
      expect(argv[0]).toBe("sftp://[2001:db8::1]");
    }
  });

  test("composes a normal host and an IPv4 unchanged", () => {
    expect(
      zeroSetupSftpArgv({
        host: "sftp.example.org",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      })[0],
    ).toBe("sftp://sftp.example.org");
    expect(
      zeroSetupSftpArgv({
        host: "192.0.2.1",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      })[0],
    ).toBe("sftp://192.0.2.1");
  });

  test("emits the username and the @path credential VERBATIM as =value tokens", () => {
    const argv = zeroSetupSftpArgv(testSftpServerEntry());
    expect(argv).toContain("--server-username=linkage");
    // The @path is emitted as a filename reference, never resolved to a secret.
    expect(argv).toContain("--server-password=@/etc/alcove/prod-east-password");
    // Single tokens throughout: no bare value flag whose value could be misparsed.
    expect(argv).not.toContain("--server-username");
    expect(argv).not.toContain("--server-password");
  });

  test("emits --server-private-key and its passphrase as @path =value refs", () => {
    const argv = zeroSetupSftpArgv({
      host: "sftp.example.org",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      privateKey: "@/etc/alcove/id_ed25519",
      privateKeyPassphrase: "@/etc/alcove/passphrase",
    });
    expect(argv).toContain("--server-private-key=@/etc/alcove/id_ed25519");
    expect(argv).toContain(
      "--server-private-key-passphrase=@/etc/alcove/passphrase",
    );
    expect(argv.some((token) => token.startsWith("--server-password"))).toBe(
      false,
    );
  });

  test("emits --server-keyboard-interactive only when enabled", () => {
    expect(zeroSetupSftpArgv(testSftpServerEntry())).not.toContain(
      "--server-keyboard-interactive",
    );
    const argv = zeroSetupSftpArgv({
      ...testSftpServerEntry(),
      keyboardInteractive: true,
    });
    expect(argv).toContain("--server-keyboard-interactive");
  });

  test("ALWAYS emits the mandatory literal host-key fingerprint", () => {
    const argv = zeroSetupSftpArgv(testSftpServerEntry());
    expect(argv).toContain(
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
    );
  });

  test("holds no secret byte and no config/key/save token on argv", () => {
    const argv = zeroSetupSftpArgv(testSftpServerEntry());
    const joined = argv.join(" ");
    expect(joined).not.toContain("--config-file");
    expect(joined).not.toContain("--key-file");
    expect(joined).not.toContain("--save");
    // The only credential-bearing tokens are @path references, never values: the
    // value portion (after the flag's `=`) always starts with `@`.
    for (const token of argv) {
      if (!token.includes("alcove")) continue;
      expect(token.slice(token.indexOf("=") + 1).startsWith("@")).toBe(true);
    }
  });

  test("throws when the host TOTAL-DROPS through the URL (no-op or empty)", () => {
    // The relaxed check adopts the canonical hostname rather than requiring an exact
    // round-trip, but still refuses a total drop: a setter no-op (a host it cannot
    // parse, which leaves the sentinel `host.invalid` in place) or an empty hostname,
    // either of which would otherwise point the exchange at the wrong server.
    for (const host of ["foo\\bar", "foo bar", ""]) {
      expect(() =>
        zeroSetupSftpArgv({
          host,
          password: "@/etc/alcove/pw",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        }),
      ).toThrow(/could not write the sftp host/);
    }
  });

  test("an array (multi) fingerprint fails compose with the classified refusal", () => {
    expect(() =>
      zeroSetupSftpArgv({
        host: "sftp.example.org",
        password: "@/etc/alcove/pw",
        hostKeyFingerprint: [
          TEST_HOST_KEY_FINGERPRINT,
          `SHA256:${"B".repeat(43)}`,
        ],
      }),
    ).toThrow(ZeroSetupFingerprintListError);
  });

  test("omits --server-username when the entry holds none", () => {
    const argv = zeroSetupSftpArgv({
      host: "sftp.example.org",
      password: "@/etc/alcove/pw",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
    });
    expect(argv.some((token) => token.startsWith("--server-username"))).toBe(
      false,
    );
  });
});

/** The `connection` block of a composed filedrop config, for the directory-shape
 * assertions. */
function composedFiledropConnection(yaml: string): Record<string, unknown> {
  const parsed = parseYaml(yaml) as { connection?: Record<string, unknown> };
  const connection = parsed.connection;
  if (connection === undefined)
    throw new Error("composed alcove.yaml has no connection");
  return connection;
}

describe("composeConfigDocument on a split-provisioned console", () => {
  test("forwards the inbound/outbound pair and never a shared path beside it", () => {
    const connection = composedFiledropConnection(
      composeConfigDocument(
        validIntent({
          options: {
            retainFiles: true,
            timestampInFilename: true,
            locklessRendezvous: true,
          },
        }),
        "/mnt/from-partner",
        "/mnt/to-partner",
      ),
    );
    expect(connection.channel).toBe("filedrop");
    expect(connection.inbound_path).toBe("/mnt/from-partner");
    expect(connection.outbound_path).toBe("/mnt/to-partner");
    expect(connection.path).toBeUndefined();
  });

  test("core refuses the pair without retain mode, so the console never composes one", () => {
    // The rule is core's, applied by mintExchangeFile's own schema on the composed
    // connection; the console states it in its own words at every gate ahead of
    // this so an operator never meets the throw.
    expect(() =>
      composeConfigDocument(validIntent(), "/mnt/in", "/mnt/out"),
    ).toThrow();
  });

  test("core refuses two legs that resolve to one directory", () => {
    expect(() =>
      composeConfigDocument(
        validIntent({
          options: {
            retainFiles: true,
            timestampInFilename: true,
            locklessRendezvous: true,
          },
        }),
        "/mnt/share",
        "/mnt/share/",
      ),
    ).toThrow();
  });
});

describe("zeroSetupFiledropArgv builds the file:// locator", () => {
  test("builds a file:// URL via pathToFileURL from the server-side directory", () => {
    const argv = zeroSetupFiledropArgv("/srv/jobs/abc/rendezvous");
    expect(argv).toEqual(["file:///srv/jobs/abc/rendezvous"]);
  });

  test("holds no host or credential (filedrop has neither)", () => {
    const argv = zeroSetupFiledropArgv("/srv/jobs/abc/rendezvous");
    expect(argv.join(" ")).not.toContain("--server-");
  });

  test("a split console forwards the outbound leg on --outbound-path", () => {
    // The positional is the inbound leg (the CLI maps it to inbound_path); the
    // flag takes the plain absolute directory, not a file:// URL, because the CLI
    // copies it straight into outbound_path where core requires an absolute path.
    expect(zeroSetupFiledropArgv("/mnt/in", "/mnt/out")).toEqual([
      "file:///mnt/in",
      "--outbound-path=/mnt/out",
    ]);
  });
});
