import { ZodError } from "zod";
import { describe, expect, test } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { mintExchangeSpec } from "../src/config/exchangeFile.ts";
import {
  EXCHANGE_FILE_VERSION_POLICY,
  parseExchangeSpec,
} from "../src/config/exchangeSpec.ts";
import type { FormatVersionPolicy } from "@alcove/document-schema/formatVersion";
import {
  decodeInvitation,
  encodeInvitation,
  INVITATION_VERSION_POLICY,
} from "../src/config/invitation.ts";
import type { InvitationToken } from "../src/config/invitation.ts";
import { parseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  ALIAS_TYPE_META_MAP,
  inferMetadata,
  inferMetadataForEveryColumn,
  SEMANTIC_TYPES_DECLARED_IN_METADATA,
} from "@alcove/linkage-terms/metadata";
import { SEMANTIC_TYPES } from "@alcove/linkage-terms/semanticType";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import {
  decodeTermsUpdate,
  encodeTermsUpdate,
  TERMS_UPDATE_VERSION_POLICY,
} from "../src/config/termsUpdate.ts";
import { summarizeInvitation } from "../src/consent/invitationSummary.ts";
import { linkageKeyOneFieldMark } from "../src/consent/oneFieldKey.ts";
import {
  authoredLinkageFields,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  defaultStepsForType,
  getDefaultStandardization,
} from "@alcove/standardization/builtInStandardization";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { decideLinkageTermsVerdict } from "@alcove/standardization/linkageSatisfiability";
import {
  resolveFieldColumns,
  runPipeline,
} from "@alcove/standardization/standardization";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

const SECRET = "A".repeat(43);

const NAME_AND_DOB_COLUMNS = ["first_name", "last_name", "dob"];

// A member number both parties hold, matched beside the last name. The field's
// name is the inviter's own; the acceptor's column is named differently.
const termsWithCommonId: LinkageTerms = {
  ...getDefaultLinkageTerms(
    "Agency A",
    inferMetadata(NAME_AND_DOB_COLUMNS, []),
  ),
  linkageFields: [
    { name: "last_name", type: "last_name" },
    { name: "member_number", type: "common_id" },
  ],
  linkageKeys: [
    {
      name: "member number + last name",
      elements: [{ field: "member_number" }, { field: "last_name" }],
    },
  ],
};

const termsWithoutCommonId: LinkageTerms = {
  ...termsWithCommonId,
  linkageFields: [{ name: "last_name", type: "last_name" }],
  linkageKeys: [{ name: "last name", elements: [{ field: "last_name" }] }],
};

// The reader of a build whose policy stops at the version before this type.
function readerBefore(
  policy: FormatVersionPolicy,
  current: number,
): FormatVersionPolicy {
  return {
    current,
    features: policy.features.filter((feature) => feature.version <= current),
  };
}

async function refusalMessage(run: () => Promise<unknown>): Promise<string> {
  const error = await run().then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeDefined();
  return error instanceof ZodError
    ? (error.issues[0]?.message ?? "")
    : (error as Error).message;
}

describe("the common_id default cleaning", () => {
  const steps = defaultStepsForType("common_id")!;
  const clean = (value: string) => runPipeline(value, steps);

  test("values differing in case, spaces or punctuation clean to one value", () => {
    expect(clean("ab-12 34")).toBe("AB1234");
    expect(clean("  AB1234 ")).toBe("AB1234");
    expect(clean("Ab.12/34")).toBe("AB1234");
  });

  test("upper-casing comes before the removal, so a letter outside A-Z can become letters inside it", () => {
    expect(clean("Straße1")).toBe("STRASSE1");
  });

  test("a blank or all-punctuation value is dropped", () => {
    for (const value of ["", "   ", "---", "#/."])
      expect(clean(value), JSON.stringify(value)).toBeNull();
  });

  test("leading zeros are kept", () => {
    expect(clean("0099-x")).toBe("0099X");
    expect(clean("0099-x")).not.toBe(clean("99x"));
  });

  test("the inviter and the acceptor clean their own columns the same way", () => {
    const inviterMetadata: Metadata = [
      { name: "member", type: "common_id", role: "linkage", isPayload: false },
    ];
    const acceptorMetadata: Metadata = [
      {
        name: "program_number",
        type: "common_id",
        role: "linkage",
        isPayload: false,
      },
    ];
    const inviter = getDefaultStandardization(
      inviterMetadata,
      termsWithCommonId,
    ).find((t) => t.output === "member_number");
    const acceptor = getDefaultStandardization(
      acceptorMetadata,
      deriveAcceptedLinkageTerms(termsWithCommonId, "Agency B"),
    ).find((t) => t.output === "member_number");
    expect(inviter?.input).toBe("member");
    expect(acceptor?.input).toBe("program_number");
    expect(acceptor?.steps).toEqual(inviter?.steps);
    expect(runPipeline("ab-12 34", inviter!.steps!)).toBe(
      runPipeline("AB1234", acceptor!.steps!),
    );
  });
});

describe("inferring common_id from a column name", () => {
  const MODES = ["declaredOnly", "direct"] as const;
  const inferred = (name: string, mode: (typeof MODES)[number]) =>
    inferMetadataForEveryColumn([name], [], { mode })[0];

  test.each([
    ["CIN"],
    ["cin"],
    [" Cin. "],
    ["(CIN)"],
    ["Medicaid ID"],
    ["medicaid_id"],
    ["MEDICAID-ID"],
    ["Medicaid.Id"],
    ["MedicaidID"],
    ["medicaidid"],
    ["common_id"],
    ["Common ID"],
    ["COMMON-ID"],
    ["CommonID"],
  ])("%j is matched on and not sent", (name) => {
    for (const mode of MODES)
      expect(inferred(name, mode)).toEqual({
        name,
        type: "common_id",
        role: "linkage",
        isPayload: false,
      });
  });

  // The name is matched whole, as every type's is: a word added before or
  // after it gives what that shape of name gives any other type.
  test.each([
    ["cinema"],
    ["Cindy"],
    ["mother_cin"],
    ["cin_2"],
    ["medicaid_id_2"],
    ["common_id_2"],
    ["medicaid"],
    ["C I N"],
  ])("%j is not recognized", (name) => {
    expect(inferred(name, "declaredOnly")?.type).toBe("other");
    expect(inferred(name, "direct")?.type).toBe("other");
  });

  test.each([
    ["mother_medicaid_id"],
    ["cin_number"],
    ["program_id"],
    ["client_number"],
  ])("%j infers the record identifier", (name) => {
    for (const mode of MODES)
      expect(inferred(name, mode)?.type).toBe("identifier");
  });

  test("of two such columns, neither is matched on until one is bound", () => {
    const metadata = inferMetadata(["CIN", "Medicaid ID", "last_name"], []);
    expect(metadata.map((column) => [column.name, column.type])).toEqual([
      ["CIN", "common_id"],
      ["Medicaid ID", "common_id"],
      ["last_name", "last_name"],
    ]);
    expect(
      getDefaultStandardization(metadata, termsWithCommonId).map(
        ({ output }) => output,
      ),
    ).toEqual(["last_name"]);
  });

  test("some column name infers every type but other", () => {
    const fromNames = new Set(
      Object.values(ALIAS_TYPE_META_MAP).map((entry) => entry.type),
    );
    expect(SEMANTIC_TYPES.filter((type) => !fromNames.has(type))).toEqual([
      "other",
    ]);
  });

  test("it is listed after the SSN types", () => {
    expect(SEMANTIC_TYPES.slice(0, 3)).toEqual(["ssn", "ssn4", "common_id"]);
  });

  test("its missing column is declared in metadata", () => {
    expect([...SEMANTIC_TYPES_DECLARED_IN_METADATA]).toEqual(["common_id"]);
  });
});

describe("binding common_id fields to columns", () => {
  const id = (name: string): Metadata[number] => ({
    name,
    type: "common_id",
    role: "linkage",
    isPayload: false,
  });
  const terms = (...names: Array<string>): LinkageTerms => ({
    ...termsWithCommonId,
    linkageFields: names.map((name) => ({ name, type: "common_id" })),
    linkageKeys: names.map((name) => ({ name, elements: [{ field: name }] })),
  });
  /** The column and undecided mark of each field. */
  const resolved = (
    fields: Array<string>,
    columns: Array<string>,
    standardization?: Standardization,
  ) =>
    [
      ...resolveFieldColumns(
        terms(...fields),
        standardization,
        columns.map(id),
      ),
    ].map(([name, { column, undecided }]) => [name, column, undecided]);

  test("the type binds one field to one column", () => {
    for (const standardization of [undefined, []])
      expect(resolved(["one"], ["A"], standardization)).toEqual([
        ["one", "A", undefined],
      ]);
  });

  test.each([
    ["one field, two columns", ["one"], ["A", "B"]],
    ["two fields, one column", ["one", "two"], ["A"]],
    ["two fields, two columns", ["one", "two"], ["A", "B"]],
  ])(
    "it binds none of %s, and each is undecided",
    (_label, fields, columns) => {
      for (const standardization of [undefined, []])
        expect(resolved(fields, columns, standardization)).toEqual(
          fields.map((name) => [name, undefined, true]),
        );
      const metadata = columns.map(id);
      expect(getDefaultStandardization(metadata, terms(...fields))).toEqual([]);
      const verdict = decideLinkageTermsVerdict(
        columns,
        terms(...fields),
        undefined,
        metadata,
      );
      expect(verdict.unsatisfiableKeys).toHaveLength(fields.length);
      expect(verdict.unsatisfiedFieldColumns).toEqual(
        fields.map((name) => ({
          field: { name, type: "common_id" },
          column: undefined,
          undecided: true,
        })),
      );
    },
  );

  test("a transformation binds the field it names, and leaves the other undecided while a column is unread", () => {
    const one = [{ output: "one", input: "B" }];
    expect(resolved(["one", "two"], ["A", "B"], one)).toEqual([
      ["one", "B", undefined],
      ["two", undefined, true],
    ]);
    expect(resolved(["one", "two"], ["B"], one)).toEqual([
      ["one", "B", undefined],
      ["two", undefined, undefined],
    ]);
  });

  test("two fields read one column where a transformation names it for each", () => {
    expect(
      resolved(
        ["one", "two"],
        ["A"],
        [
          { output: "one", input: "A" },
          { output: "two", input: "A" },
        ],
      ),
    ).toEqual([
      ["one", "A", undefined],
      ["two", "A", undefined],
    ]);
  });

  test("a key whose missing-field condition reads an undecided field is not run as if every record lacked it", () => {
    const conditional: LinkageTerms = {
      ...terms("one", "two"),
      linkageKeys: [
        {
          name: "one where no two",
          elements: [{ field: "one" }],
          condition: { missingField: "two" },
        },
      ],
    };
    const standing = (columns: Array<string>) =>
      decideLinkageTermsVerdict(
        columns,
        conditional,
        [{ output: "one", input: "A" }],
        columns.map(id),
      ).keys.map(({ fitness }) => fitness);
    expect(standing(["A", "B"])).toEqual(["unsatisfiable"]);
    expect(standing(["A"])).toEqual(["satisfiable"]);
  });
});

describe("keys over a common_id field", () => {
  const metadata: Metadata = [
    ...inferMetadata(NAME_AND_DOB_COLUMNS, []),
    { name: "member", type: "common_id", role: "linkage", isPayload: false },
  ];

  test("no built-in key uses it when a Common ID column is present", () => {
    const terms = getDefaultLinkageTerms("Agency A", metadata);
    expect(terms.linkageKeys.length).toBeGreaterThan(0);
    expect(terms.linkageFields.map((field) => field.type)).not.toContain(
      "common_id",
    );
  });

  test("the column declares a field an operator can key on", () => {
    expect(authoredLinkageFields(metadata)).toContainEqual({
      name: "common_id",
      type: "common_id",
    });
  });

  test("a key over it alone takes the one-field mark, which warns", () => {
    const fields = termsWithCommonId.linkageFields;
    expect(
      linkageKeyOneFieldMark(
        { elements: [{ field: "member_number" }] },
        fields,
      ),
    ).toBe("uses");
    expect(
      linkageKeyOneFieldMark(termsWithCommonId.linkageKeys[0]!, fields),
    ).toBeUndefined();
    expect(() =>
      parseLinkageTerms({
        ...termsWithCommonId,
        linkageKeys: [
          { name: "member number", elements: [{ field: "member_number" }] },
        ],
      }),
    ).not.toThrow();
  });
});

describe("reading common_id in a partner's terms", () => {
  test("the invitation decodes it", async () => {
    const decoded = await decodeInvitation(
      await encodeInvitation({
        version: "1",
        linkageTerms: termsWithCommonId,
        sharedSecret: SECRET,
      }),
    );
    expect(decoded.linkageTerms.linkageFields).toContainEqual({
      name: "member_number",
      type: "common_id",
    });
  });

  test("the terms exchange parses it", () => {
    const wire = JSON.parse(JSON.stringify(termsWithCommonId)) as unknown;
    expect(parseLinkageTerms(wire).linkageFields).toContainEqual({
      name: "member_number",
      type: "common_id",
    });
  });

  test("the accepting party derives its own terms over it", () => {
    const accepted = deriveAcceptedLinkageTerms(termsWithCommonId, "Agency B");
    expect(accepted.linkageFields).toEqual(termsWithCommonId.linkageFields);
    expect(accepted.linkageKeys).toEqual(termsWithCommonId.linkageKeys);
  });
});

describe("the consent summary shows each common ID field's name", () => {
  /** What the summary says of common ID fields of these names, all of which one
   * key reads. */
  function shownFor(...names: Array<string>) {
    const summary = summarizeInvitation({
      linkageTerms: {
        ...termsWithCommonId,
        linkageFields: names.map((name) => ({ name, type: "common_id" })),
        linkageKeys: [
          { name: "IDs", elements: names.map((field) => ({ field })) },
        ],
      },
    });
    return {
      fields: summary.linkageFields.map(({ label }) => label),
      matched: summary.matchedFields,
      header: summary.linkageKeys[0]?.headerFields,
      elements: summary.linkageKeys[0]?.elements.map(
        ({ fieldLabel }) => fieldLabel,
      ),
    };
  }

  test("beside its type, and no other field's", () => {
    const summary = summarizeInvitation({ linkageTerms: termsWithCommonId });
    expect(summary.linkageFields.map(({ label }) => label)).toEqual([
      "Last name",
      'Common ID "member_number"',
    ]);
    expect(summary.matchedFields).toEqual([
      'common ID "member_number"',
      "last name",
    ]);
    expect(summary.linkageKeys[0]?.headerFields).toEqual([
      'common ID "member_number"',
      "last name",
    ]);
  });

  test("two fields are two entries, each with its name", () => {
    expect(shownFor("member number", "plan code")).toEqual({
      fields: ['Common ID "member number"', 'Common ID "plan code"'],
      matched: ['common ID "member number"', 'common ID "plan code"'],
      header: ['common ID "member number"', 'common ID "plan code"'],
      elements: ['Common ID "member number"', 'Common ID "plan code"'],
    });
  });

  test.each(["common_id", "Common ID", "COMMON-ID", "commonid"])(
    "a name that is the label's own words is shown once: %s",
    (name) => {
      expect(shownFor(name)).toEqual({
        fields: ["Common ID"],
        matched: ["common ID"],
        header: ["common ID"],
        elements: ["Common ID"],
      });
    },
  );

  test("two names that both repeat the label are both shown", () => {
    expect(shownFor("common_id", "Common ID").matched).toEqual([
      'common ID "common_id"',
      'common ID "Common ID"',
    ]);
  });

  test("two long names that display alike stay two entries", () => {
    const long = "m".repeat(250);
    const shown = shownFor(`${long}1`, `${long}2`);
    for (const entries of [shown.fields, shown.matched, shown.header])
      expect(entries).toHaveLength(2);
  });

  test("a name is escaped, and cannot close its own quotes", () => {
    const [entry, ...others] = shownFor('x", last name\u001b[2J\u202e').matched;
    expect(others).toEqual([]);
    expect(entry).toBe(
      `common ID "${sanitizeForDisplay('x", last name\u001b[2J\u202e').replaceAll('"', '\\"')}"`,
    );
    expect(entry).toMatch(/^[\x20-\x7e]*$/);
    expect(entry).toContain('x\\", last name');
  });
});

describe("files holding common_id take a version an older reader refuses", () => {
  const filedrop = { channel: "filedrop", path: "/drop" } as const;
  const commonIdColumn: Metadata = [
    { name: "member", type: "common_id", role: "linkage", isPayload: false },
  ];
  const lastNameColumn: Metadata = [
    { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  ];

  test("an exchange file is written at 4 for the terms or the metadata, and at 1 without", () => {
    const olderReader = readerBefore(EXCHANGE_FILE_VERSION_POLICY, 3);
    const minted = (linkageTerms: LinkageTerms, metadata: Metadata) =>
      mintExchangeSpec({ connection: filedrop, linkageTerms, metadata });
    expect(minted(termsWithoutCommonId, lastNameColumn).formatVersion).toBe(1);
    expect(
      minted(termsWithoutCommonId, [...lastNameColumn, ...commonIdColumn])
        .formatVersion,
    ).toBe(4);
    const holding = minted(termsWithCommonId, [
      ...lastNameColumn,
      ...commonIdColumn,
    ]);
    expect(holding.formatVersion).toBe(4);
    const raw = snakeizeKeys(holding);
    expect(parseExchangeSpec(raw).formatVersion).toBe(4);
    let message = "";
    try {
      parseExchangeSpec(raw, olderReader);
    } catch (err) {
      expect(err).toBeInstanceOf(ZodError);
      message = (err as ZodError).issues[0]?.message ?? "";
    }
    expect(message).toBe(
      "The exchange file is format version 4, made by a newer version of " +
        "Alcove than this one, which reads up to version 3. Use the version " +
        "of Alcove that made the file, or a newer one.",
    );
  });

  test("an exchange file declaring an earlier version is still read", () => {
    const raw = snakeizeKeys({
      ...mintExchangeSpec({
        connection: filedrop,
        linkageTerms: termsWithCommonId,
        metadata: [...lastNameColumn, ...commonIdColumn],
      }),
      formatVersion: 1,
    });
    expect(parseExchangeSpec(raw).formatVersion).toBe(1);
  });

  test("an invitation is written at 4, and a reader of 3 says to update", async () => {
    const without: InvitationToken = {
      version: "1",
      linkageTerms: termsWithoutCommonId,
      sharedSecret: SECRET,
    };
    expect(
      (await decodeInvitation(await encodeInvitation(without))).version,
    ).toBe("1");
    const encoded = await encodeInvitation({
      ...without,
      linkageTerms: termsWithCommonId,
    });
    expect((await decodeInvitation(encoded)).version).toBe("4");
    expect(
      await refusalMessage(() =>
        decodeInvitation(encoded, readerBefore(INVITATION_VERSION_POLICY, 3)),
      ),
    ).toBe(
      "The invitation is format version 4, made by a newer version of " +
        "Alcove than this one, which reads up to version 3. Update Alcove, " +
        "then open the invitation again.",
    );
  });

  test("a terms update is written at 2, and a reader of 1 says to update", async () => {
    const secret = generateSharedSecret();
    const versionOf = async (encoded: string) => {
      const update = await decodeTermsUpdate(encoded, secret);
      expect(update.linkageTerms.linkageFields.length).toBeGreaterThan(0);
      const [body] = encoded.split(".");
      return (
        JSON.parse(Buffer.from(body!, "base64url").toString("utf8")) as {
          version: string;
        }
      ).version;
    };
    expect(
      await versionOf(
        await encodeTermsUpdate({ linkageTerms: termsWithoutCommonId }, secret),
      ),
    ).toBe("1");
    const encoded = await encodeTermsUpdate(
      { linkageTerms: termsWithCommonId },
      secret,
    );
    expect(await versionOf(encoded)).toBe("2");
    expect(
      await refusalMessage(() =>
        decodeTermsUpdate(
          encoded,
          secret,
          readerBefore(TERMS_UPDATE_VERSION_POLICY, 1),
        ),
      ),
    ).toMatch(
      /^This terms update is format version 2, made by a newer version of Alcove than this one, which reads up to version 1\. Update Alcove, then try the terms update again\.$/,
    );
  });
});
