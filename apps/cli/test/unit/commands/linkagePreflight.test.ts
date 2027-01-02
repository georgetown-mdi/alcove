import { describe, expect, test } from "vitest";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import {
  LinkageTermsUnsatisfiableError,
  UsageError,
} from "@alcove/errors/errors";
import { MAX_ERROR_CAUSE_DEPTH } from "@alcove/errors/failureAnnotation";
import { prepareForExchange } from "@alcove/exchange/exchange";
import {
  sanitizeErrorForDisplay,
  CAUSE_DEPTH_ELISION_MARKER,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import {
  checkLinkageSatisfiability,
  columnSettingsLeft,
  RUN_BLOCK_CONSEQUENCE,
  type LinkagePreflightMessaging,
} from "../../../src/commands/linkagePreflight";
import { columnSettingsFor } from "../../../src/dataSpec";

const messaging = {
  source: "invitation",
  blockConsequence: RUN_BLOCK_CONSEQUENCE,
  blockRemedy: "request a fresh invitation.",
  termsStanding: "agreed",
} satisfies LinkagePreflightMessaging;

// The mint seat: the operator's own terms, which no partner holds yet. Its
// consequence and remedy are `invite`'s own (mintPreflightMessaging), reproduced
// here in the shape that seat passes so the wording this file pins is the wording
// that seat renders.
const mintMessaging = {
  source: "configuration",
  blockConsequence:
    "Generating an invitation would hand your partner terms that this " +
    "configuration's own exchange refuses to run.",
  blockRemedy: "then generate the invitation again.",
  termsStanding: "draft",
} satisfies LinkagePreflightMessaging;

// A single date_of_birth field bound to a present "dob" column, so the key is
// always shape-satisfiable; the element transform decides whether it is dead.
function dobTerms(
  transform?: { function: string; params?: Record<string, unknown> }[],
): LinkageTerms {
  return {
    version: "1.0.0",
    identity: "Party",
    date: "2025-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    output: { expectsOutput: true, shareWithPartner: false },
    deduplicate: false,
    linkageFields: [{ name: "dob", type: "date_of_birth" }],
    linkageKeys: [
      {
        name: "DOB",
        elements: [{ field: "dob", ...(transform && { transform }) }],
      },
    ],
  };
}

const deadDobElement = {
  field: "dob",
  transform: [{ function: "parse_date", params: { inputFormat: "MM/DD" } }],
};

function refusalRenderedForDisplay(
  columns: string[],
  terms: LinkageTerms,
  seat: LinkagePreflightMessaging = messaging,
): string {
  let thrown: unknown;
  try {
    checkLinkageSatisfiability(columns, terms, seat);
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(LinkageTermsUnsatisfiableError);
  // A UsageError subclass, so the CLI's error->exit boundary reports exit 64.
  expect(thrown).toBeInstanceOf(UsageError);
  // The refusal composes its tokens RAW, so the escape it relies on is the one
  // the CLI's error boundary applies (`sanitizeErrorForDisplay` in `runOrExit`
  // and `exitWithError`). Reading `.message` would measure a different string
  // than the operator sees; render it the way the boundary does.
  return sanitizeErrorForDisplay(thrown);
}

// The remedy line closing the refusal's own message, under "To fix:".
const remedyOf = (links: string[]): string | undefined =>
  links[0]!.split("\n").at(-1);

// The rendered refusal split into the cause links the operator reads, in order.
function refusalLinks(
  columns: string[],
  terms: LinkageTerms,
  seat: LinkagePreflightMessaging = messaging,
): string[] {
  return refusalRenderedForDisplay(columns, terms, seat).split("\ncaused by: ");
}

test("an input satisfying every declared key passes", () => {
  expect(() =>
    checkLinkageSatisfiability(
      ["dob"],
      dobTerms([
        { function: "parse_date", params: { inputFormat: "MM/DD/YYYY" } },
      ]),
      messaging,
    ),
  ).not.toThrow();
});

test("refuses by name when the only linkage key's parse_date drops every record", () => {
  // The column is present, so the column verdict passes -- yet the one key it
  // satisfies is dead, so the run could emit no key string and would write a
  // guaranteed-empty result at exit 0. It is refused instead, naming the key on a
  // link of its own behind the message that states the terms-side remedy.
  const links = refusalLinks(
    ["dob"],
    dobTerms([{ function: "parse_date", params: { inputFormat: "MM/DD" } }]),
  );
  expect(links[0]).toContain(
    "cannot satisfy every linkage key the invitation declares",
  );
  expect(links[0]).toContain(
    "the cleaning declared for the one agreed linkage key drops every record",
  );
  expect(remedyOf(links)).toBe(
    `To fix: correct the cleaning steps those keys declare, ${messaging.blockRemedy}`,
  );
  expect(links).toContain("linkage key that drops every record: DOB");
});

test("a dead key beside a live one is refused, not warned", () => {
  // DOB is dead; SSN is satisfiable and live. The exchange would still match on
  // SSN, and would run one key short of what both parties agreed to, so it is
  // refused rather than warned about.
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "dob", type: "date_of_birth" },
      { name: "ssn", type: "ssn" },
    ],
    linkageKeys: [
      { name: "DOB", elements: [deadDobElement] },
      { name: "SSN", elements: [{ field: "ssn" }] },
    ],
  };
  const links = refusalLinks(["dob", "ssn"], terms);
  expect(links[0]).toContain(
    "the cleaning declared for 1 of the 2 agreed linkage keys drops every " +
      "record",
  );
  expect(remedyOf(links)).toBe(
    `To fix: correct the cleaning steps those keys declare, ${messaging.blockRemedy}`,
  );
  expect(links).toContain("linkage key that drops every record: DOB");
});

test("an input satisfying only some of the declared keys is refused", () => {
  // SSN is satisfiable; EMAIL needs a column the CSV lacks. The partial-coverage
  // case: refused, naming the field the CSV cannot produce ahead of what it costs.
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "ssn", type: "ssn" },
      { name: "email", type: "email_address" },
    ],
    linkageKeys: [
      { name: "SSN", elements: [{ field: "ssn" }] },
      { name: "EMAIL", elements: [{ field: "email" }] },
    ],
  };
  const links = refusalLinks(["ssn", "notes"], terms);
  expect(links).toEqual([
    "this CSV has no column of type email_address for linkage field email, " +
      "so 1 of the 2 agreed linkage keys cannot be produced from this " +
      "input's columns.\nTo fix: provide a CSV that covers the required " +
      `field types, ${messaging.blockRemedy}`,
  ]);
});

test("a column the configuration's metadata names and the CSV lacks is named, with the remedy under To fix", () => {
  let thrown: unknown;
  try {
    checkLinkageSatisfiability(["ssn"], dobTerms(), messaging, undefined, [
      { name: "DOB", type: "date_of_birth", role: "linkage", isPayload: false },
      { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
    ]);
  } catch (err) {
    thrown = err;
  }
  const links = sanitizeErrorForDisplay(thrown).split("\ncaused by: ");
  expect(links[0]).toContain(
    "this CSV has no column DOB, which linkage field dob (date_of_birth) " +
      "reads, so ",
  );
  expect(links[0]!.split("\n")).toHaveLength(2);
  expect(remedyOf(links)).toBe(
    "To fix: rename the column in your file back to DOB, or change DOB to " +
      "the new name wherever the exchange's configuration lists it, under metadata.",
  );
  expect(links.join("\n")).not.toContain("\\x0a");
});

describe("a column the configuration names that the CSV lacks", () => {
  const dob: ColumnMetadata = {
    name: "dob",
    type: "date_of_birth",
    role: "linkage",
    isPayload: false,
  };
  const ssn: ColumnMetadata = {
    name: "ssn",
    type: "ssn",
    role: "linkage",
    isPayload: false,
  };
  const cleaned = (...columns: string[]): Standardization =>
    columns.map((name) => ({ output: name, input: name }));
  const both: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "dob", type: "date_of_birth" },
      { name: "ssn", type: "ssn" },
    ],
    linkageKeys: [
      { name: "BOTH", elements: [{ field: "dob" }, { field: "ssn" }] },
    ],
  };
  const remedy = (
    columns: string[],
    terms: LinkageTerms,
    standardization: Standardization | undefined,
    metadata: Metadata | undefined,
    seat: LinkagePreflightMessaging = messaging,
  ) => {
    try {
      checkLinkageSatisfiability(
        columns,
        terms,
        { ...seat, configPath: "/x/ours.yaml" },
        standardization,
        metadata,
      );
    } catch (err) {
      return remedyOf(sanitizeErrorForDisplay(err).split("\ncaused by: "));
    }
    throw new Error("expected a refusal");
  };

  test.each([
    {
      listed: "in both blocks",
      columns: ["birth_date", "ssn"],
      standardization: cleaned("dob"),
      metadata: [dob, ssn],
      blocks: "metadata and standardization",
    },
    {
      listed: "in the cleaning alone",
      columns: ["birth_date"],
      standardization: cleaned("dob"),
      metadata: undefined,
      blocks: "standardization",
    },
    {
      listed: "in the columns alone",
      columns: ["notes"],
      standardization: undefined,
      metadata: [dob],
      blocks: "metadata",
    },
  ])(
    "is fixed by either name: listed $listed",
    ({ columns, standardization, metadata, blocks }) => {
      expect(remedy(columns, dobTerms(), standardization, metadata)).toBe(
        "To fix: rename the column in your file back to dob, or change dob " +
          `to the new name wherever /x/ours.yaml lists it, under ${blocks}.`,
      );
    },
  );

  test("is named with each other such column, once each", () => {
    const terms: LinkageTerms = {
      ...both,
      linkageFields: [...both.linkageFields, { name: "last4", type: "ssn4" }],
      linkageKeys: [
        ...both.linkageKeys,
        { name: "LAST4", elements: [{ field: "last4" }] },
      ],
    };
    expect(
      remedy(["social_security_number", "ssn_last_4"], terms, undefined, [
        dob,
        ssn,
      ]),
    ).toBe(
      "To fix: rename the columns in your file back to their old names (dob, " +
        "ssn), or change each old name to the new one wherever /x/ours.yaml " +
        "lists it, under metadata.",
    );
  });

  test("is a sentence of its own before another remedy and an invitation's last step", () => {
    const renamed =
      "To fix: rename the column in your file back to dob, or change dob to " +
      "the new name wherever /x/ours.yaml lists it, under metadata.";
    expect(remedy(["notes"], both, undefined, [dob])).toBe(
      `${renamed} Provide a CSV that covers the other required field types, ` +
        messaging.blockRemedy,
    );
    expect(remedy(["notes"], dobTerms(), undefined, [dob], mintMessaging)).toBe(
      `${renamed} Then generate the invitation again.`,
    );
  });
});

describe("a field whose column the configuration lists for another use", () => {
  const email = (role: ColumnMetadata["role"]): ColumnMetadata => ({
    name: "email",
    type: "email_address",
    role,
    isPayload: false,
  });
  const ssn: ColumnMetadata = {
    name: "ssn",
    type: "ssn",
    role: "linkage",
    isPayload: false,
  };
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "ssn", type: "ssn" },
      { name: "mail", type: "email_address" },
    ],
    linkageKeys: [
      { name: "SSN", elements: [{ field: "ssn" }] },
      { name: "EMAIL", elements: [{ field: "mail" }] },
    ],
  };
  const refusal = (
    columns: string[],
    metadata: Metadata,
    standardization?: Standardization,
  ): string[] => {
    try {
      checkLinkageSatisfiability(
        columns,
        terms,
        messaging,
        standardization,
        metadata,
      );
    } catch (err) {
      return sanitizeErrorForDisplay(err).split("\ncaused by: ");
    }
    throw new Error("expected a refusal");
  };

  test("is named with that use, and the remedy is the metadata block", () => {
    expect(refusal(["ssn", "email"], [ssn, email("ignored")])).toEqual([
      "linkage field mail (email_address) has no column: the " +
        "configuration's metadata lists email with the type email_address " +
        "and the role ignored, so 1 of the 2 agreed linkage keys cannot be " +
        "produced from this input's columns.\nTo fix: in the metadata block " +
        "of the exchange's configuration, give email the type email_address " +
        "and the role linkage, " +
        messaging.blockRemedy,
    ]);
  });

  test.each([
    { fields: ["ssn4"] as const },
    { fields: ["ssn", "ssn4"] as const },
  ])(
    "following the remedy for the ssn column $fields reads lets the run prepare",
    ({ fields }) => {
      const ssnTerms: LinkageTerms = {
        ...dobTerms(),
        linkageFields: fields.map((name) => ({ name, type: name })),
        linkageKeys: fields.map((name) => ({
          name,
          elements: [{ field: name }],
        })),
      };
      const listed: Metadata = [{ ...ssn, role: "ignored" }];
      const rows = { rawRows: [{ ssn: "223-45-6789" }], columns: ["ssn"] };
      const prepare = (metadata: Metadata) => {
        const spec = { linkageTerms: ssnTerms, metadata };
        return prepareForExchange(
          spec,
          "Party",
          rows.rawRows,
          rows.columns,
          undefined,
          undefined,
          undefined,
          columnSettingsFor(spec, rows),
        );
      };
      let refused: unknown;
      try {
        checkLinkageSatisfiability(
          rows.columns,
          ssnTerms,
          messaging,
          undefined,
          listed,
        );
      } catch (err) {
        refused = err;
      }
      const remedy = remedyOf(
        sanitizeErrorForDisplay(refused).split("\ncaused by: "),
      );
      const steps = [
        ...(remedy ?? "").matchAll(
          /give (\S+) the type (\w+) and the role (\w+)/g,
        ),
      ];
      expect(steps.map(([step]) => step)).toEqual([
        "give ssn the type ssn and the role linkage",
      ]);
      const followed = listed.map((column): ColumnMetadata => {
        const [, , type, role] =
          steps.find(([, name]) => name === column.name) ?? [];
        return {
          ...column,
          type: type as ColumnMetadata["type"],
          role: role as ColumnMetadata["role"],
        };
      });

      expect(() => prepare(listed)).toThrow();
      expect([...prepare(followed).dataset.fieldNames].sort()).toEqual([
        ...fields,
      ]);
    },
  );

  test("the remedy adds the cleaning entry a stated standardization lacks, and none it has", () => {
    const columns = [ssn, email("payload")];
    const entry =
      "and add an entry for the field, with its steps, to the standardization block";
    const cleaning: Standardization = [{ output: "ssn", input: "ssn" }];
    expect(remedyOf(refusal(["ssn", "email"], columns, cleaning))).toContain(
      entry,
    );
    expect(
      remedyOf(
        refusal(["ssn", "email"], columns, [
          ...cleaning,
          { output: "mail", input: "email" },
        ]),
      ),
    ).not.toContain(entry);
  });

  test("the remedy names every column whose name gives the type, where each is listed for another use", () => {
    const columns = ["ssn", "email", "e_mail"];
    const other = { ...email("payload"), name: "e_mail" };
    expect(
      remedyOf(refusal(columns, [ssn, email("payload"), other])),
    ).toContain(
      "give email or e_mail the type email_address and the role linkage",
    );
  });

  test("another field the CSV has no column for keeps its own remedy", () => {
    const links = refusal(["email"], [email("ignored")]);
    expect(links[0]).toContain("this CSV has no column of type ssn");
    expect(links[1]).toContain("metadata lists email with the type");
    expect(remedyOf(links)).toContain(
      "the role linkage and provide a CSV that covers the other required " +
        "field types, ",
    );
  });
});

describe("a key over a type whose column is declared in metadata", () => {
  const commonIdTerms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "dob", type: "date_of_birth" },
      { name: "member_number", type: "common_id" },
    ],
    linkageKeys: [
      {
        name: "member + DOB",
        elements: [{ field: "member_number" }, { field: "dob" }],
      },
    ],
  };
  const declareTypeStep =
    "in a metadata block of the exchange's configuration, give the column " +
    "the type common_id and the role linkage. That block then lists every " +
    "column the exchange uses. See " +
    "https://alcoveproject.org/docs/CLI#declaring-a-columns-type.";
  const remedyFor = (
    seat: LinkagePreflightMessaging,
    columns: string[],
    metadata?: Parameters<typeof checkLinkageSatisfiability>[4],
    standardization?: Standardization,
  ): string | undefined => {
    let thrown: unknown;
    try {
      checkLinkageSatisfiability(
        columns,
        commonIdTerms,
        seat,
        standardization,
        metadata,
      );
    } catch (err) {
      thrown = err;
    }
    return remedyOf(sanitizeErrorForDisplay(thrown).split("\ncaused by: "));
  };

  test("the remedy adds the cleaning entry a stated standardization lacks, and none it has", () => {
    const columns = ["dob", "CIN"];
    const metadata: Metadata = inferMetadata(columns, []).map((column) =>
      column.type === "common_id" ? { ...column, role: "identifier" } : column,
    );
    const entry =
      " In its standardization block, add an entry for the field, with its " +
      "steps. ";
    const cleaning: Standardization = [{ output: "dob", input: "dob" }];
    expect(remedyFor(messaging, columns, metadata, cleaning)).toContain(
      declareTypeStep + entry,
    );
    for (const stated of [
      undefined,
      [...cleaning, { output: "member_number", input: "CIN" }],
    ])
      expect(remedyFor(messaging, columns, metadata, stated)).not.toContain(
        entry,
      );
  });

  test.each([
    ["the type alone is missing", ["dob", "member_number"], ["common_id"]],
    ["a column's name gives the type", ["dob", "CIN"], []],
    ["another field is missing too", ["member_number"], []],
    [
      "the only other column has another type",
      ["dob", "last_name"],
      ["common_id"],
    ],
    ["every column is one the key already reads", ["dob"], []],
    [
      "a second column has the type the key reads",
      ["dob", "birth_date"],
      ["common_id"],
    ],
    [
      "the only other column's name is too long for a configuration",
      ["dob", "x".repeat(MAX_NAME_LENGTH + 1)],
      [],
    ],
  ])("the types left to declare where %s", (_label, columns, types) => {
    expect(columnSettingsLeft(columns, commonIdTerms)).toEqual({
      types,
      fields: [],
    });
  });

  test("no type is left to declare beside a key that drops every record", () => {
    const [key] = commonIdTerms.linkageKeys;
    expect(
      columnSettingsLeft(["dob", "member_number"], {
        ...commonIdTerms,
        linkageKeys: [
          key,
          {
            name: "dead",
            elements: [
              {
                field: "dob",
                transform: [
                  { function: "parse_date", params: { inputFormat: "YYYY" } },
                ],
              },
            ],
          },
        ],
      }).types,
    ).toEqual([]);
  });

  test("no type is left to declare for a key whose other field drops every record", () => {
    const withDobFormat = (inputFormat: string): LinkageTerms => ({
      ...commonIdTerms,
      linkageKeys: [
        {
          name: "member + DOB",
          elements: [
            { field: "member_number" },
            {
              field: "dob",
              transform: [{ function: "parse_date", params: { inputFormat } }],
            },
          ],
        },
      ],
    });
    const columns = ["dob", "member_number"];
    expect(columnSettingsLeft(columns, withDobFormat("YYYY")).types).toEqual(
      [],
    );
    expect(
      columnSettingsLeft(columns, withDobFormat("YYYY-MM-DD")).types,
    ).toEqual(["common_id"]);
  });

  test("a one-column file is an ID list, unless its header holds a separator", () => {
    const idOnly: LinkageTerms = {
      ...commonIdTerms,
      linkageFields: [{ name: "member_number", type: "common_id" }],
      linkageKeys: [{ name: "member", elements: [{ field: "member_number" }] }],
    };
    expect(columnSettingsLeft(["member_no"], idOnly).types).toEqual([
      "common_id",
    ]);
    for (const header of [
      "member_no,dob",
      "member_no;dob",
      "member_no|dob",
      "member_no\tdob",
    ])
      expect(columnSettingsLeft([header], idOnly).types).toEqual([]);
  });

  test("the remedy is the declaration step, then the seat's own closing", () => {
    expect(remedyFor(messaging, ["dob"])).toBe(
      `To fix: ${declareTypeStep} Request a fresh invitation.`,
    );
    expect(remedyFor(mintMessaging, ["dob"])).toBe(
      `To fix: ${declareTypeStep} Then generate the invitation again.`,
    );
  });

  describe("where the type does not say which column a field reads", () => {
    const twoIds: LinkageTerms = {
      ...commonIdTerms,
      linkageFields: [
        { name: "dob", type: "date_of_birth" },
        { name: "member number", type: "common_id" },
        { name: "case number", type: "common_id" },
      ],
      linkageKeys: [
        {
          name: "both",
          elements: [
            { field: "member number" },
            { field: "case number" },
            { field: "dob" },
          ],
        },
      ],
    };
    const both = {
      types: ["common_id"],
      fields: ["member number", "case number"],
    };
    const none = { types: [], fields: [] };

    test.each([
      ["neither column has the type", ["dob", "a", "b"], both],
      ["one column has the type", ["dob", "CIN", "b"], both],
      ["each column has the type", ["dob", "CIN", "Medicaid ID"], both],
      ["the file has one column too few", ["dob", "CIN"], none],
      ["another field is missing too", ["CIN", "Medicaid ID", "b"], none],
      ["the header holds a separator", ["dob,CIN,b"], none],
    ])("two fields are left to bind where %s", (_label, columns, left) => {
      expect(columnSettingsLeft(columns, twoIds)).toEqual(left);
    });

    const [bothKey] = twoIds.linkageKeys;
    const oneIdRead: LinkageTerms = {
      ...twoIds,
      linkageKeys: [
        {
          ...bothKey,
          elements: [{ field: "case number" }, { field: "dob" }],
        },
      ],
    };

    test.each([
      ["no column has the type", ["dob", "a"]],
      ["one column has the type", ["dob", "CIN"]],
    ])(
      "of two fields, only the one a key reads is left to bind where %s",
      (_label, columns) => {
        expect(columnSettingsLeft(columns, oneIdRead)).toEqual({
          types: ["common_id"],
          fields: ["case number"],
        });
      },
    );

    test("a configuration that binds only the field a key reads passes", () => {
      const settled = [
        { output: "dob", input: "dob" },
        { output: "case number", input: "a" },
      ];
      const metadata = [
        {
          name: "dob",
          type: "date_of_birth",
          role: "linkage",
          isPayload: false,
        },
        { name: "a", type: "common_id", role: "linkage", isPayload: false },
      ] satisfies Parameters<typeof checkLinkageSatisfiability>[4];
      expect(() =>
        checkLinkageSatisfiability(
          ["dob", "a"],
          oneIdRead,
          messaging,
          settled,
          metadata,
        ),
      ).not.toThrow();
      // The type alone does not bind it.
      expect(() =>
        checkLinkageSatisfiability(
          ["dob", "a"],
          oneIdRead,
          messaging,
          undefined,
          metadata,
        ),
      ).toThrow(LinkageTermsUnsatisfiableError);
    });

    test("one field is left to bind to one of several columns of the type", () => {
      expect(
        columnSettingsLeft(["dob", "CIN", "Medicaid ID"], commonIdTerms),
      ).toEqual({ types: ["common_id"], fields: ["member_number"] });
    });

    test("none is left to bind beside a key that drops every record", () => {
      expect(
        columnSettingsLeft(["dob", "a", "b"], {
          ...twoIds,
          linkageKeys: [
            ...twoIds.linkageKeys,
            { name: "dead", elements: [deadDobElement] },
          ],
        }),
      ).toEqual(none);
    });

    test("a configuration that does not say is told to state each field's column", () => {
      const links = refusalLinks(["dob", "CIN", "Medicaid ID"], twoIds);
      expect(links[0]).toContain(
        "nothing states which column of this CSV linkage field member number " +
          "(common_id) reads, so ",
      );
      expect(links[1]).toBe(
        "nothing states which column of this CSV linkage field case number " +
          "(common_id) reads",
      );
      expect(remedyOf(links)).toBe(
        `To fix: ${declareTypeStep} In its standardization block, give each ` +
          "common_id field named here an entry whose output is the field's " +
          "name and whose input is its column. That block then lists every " +
          "field the linkage keys read, each with its steps. Request a fresh " +
          "invitation.",
      );
    });

    test("a configuration that states each field's column passes", () => {
      expect(() =>
        checkLinkageSatisfiability(
          ["dob", "CIN", "Medicaid ID"],
          twoIds,
          messaging,
          [
            { output: "dob", input: "dob" },
            { output: "member number", input: "Medicaid ID" },
            { output: "case number", input: "CIN" },
          ],
        ),
      ).not.toThrow();
    });
  });

  describe("with no configuration to declare it in", () => {
    const firstAccept = {
      ...messaging,
      noConfigurationRemedy: "then accept again.",
    } satisfies LinkagePreflightMessaging;

    test.each([
      [
        "another field is missing too",
        ["notes"],
        "To fix: provide a CSV that covers the required field types other " +
          "than common_id, then accept again.",
      ],
      [
        "no column is left to type",
        ["dob"],
        "To fix: provide a CSV that covers the required field types, then " +
          "accept again.",
      ],
    ])("the remedy is the CSV's where %s", (_label, columns, remedy) => {
      expect(remedyFor(firstAccept, columns)).toBe(remedy);
    });

    test("the remedy is the terms' beside a key that drops every record", () => {
      const links = refusalLinks(
        ["dob", "member_number"],
        {
          ...commonIdTerms,
          linkageKeys: [
            ...commonIdTerms.linkageKeys,
            { name: "dead", elements: [deadDobElement] },
          ],
        },
        firstAccept,
      );
      expect(remedyOf(links)).toBe(
        `To fix: correct the cleaning steps those keys declare, ${messaging.blockRemedy}`,
      );
    });

    test("a shortfall of inferable types only leaves the remedy as it was", () => {
      expect(remedyOf(refusalLinks(["ssn"], dobTerms(), firstAccept))).toBe(
        `To fix: provide a CSV that covers the required field types, ${messaging.blockRemedy}`,
      );
    });
  });

  test("a missing column of a type a name infers keeps the CSV advice after the step", () => {
    expect(remedyFor(messaging, ["notes"])).toBe(
      `To fix: ${declareTypeStep} Provide a CSV that covers the ` +
        `other required field types, ${messaging.blockRemedy}`,
    );
  });

  test("a field bound to a column the CSV lacks, beside one needing a declared type, keeps its own remedy", () => {
    expect(
      remedyFor(
        messaging,
        ["member_number"],
        [
          {
            name: "DOB",
            type: "date_of_birth",
            role: "linkage",
            isPayload: false,
          },
        ],
      ),
    ).toBe(
      `To fix: ${declareTypeStep} Rename the column in your file back to DOB, or ` +
        "change DOB to the new name wherever the exchange's configuration " +
        "lists it, under metadata. Request a fresh invitation.",
    );
  });

  test.each([["CIN"], ["Medicaid ID"]])(
    "a CSV with a %s column the configuration does not match on is told the type and role",
    (name) => {
      expect(
        remedyFor(
          messaging,
          ["DOB", name],
          [
            {
              name: "DOB",
              type: "date_of_birth",
              role: "linkage",
              isPayload: false,
            },
            { name, type: "common_id", role: "ignored", isPayload: false },
          ],
        ),
      ).toBe(`To fix: ${declareTypeStep} Request a fresh invitation.`);
    },
  );

  test("a shortfall of inferable types only leaves the remedy as it was", () => {
    expect(
      remedyFor(
        messaging,
        ["member_number"],
        [
          {
            name: "member_number",
            type: "common_id",
            role: "linkage",
            isPayload: false,
          },
        ],
      ),
    ).toBe(
      `To fix: provide a CSV that covers the required field types, ${messaging.blockRemedy}`,
    );
  });
});

test("a private-key marker in a named column or field costs that name, not the text after it", () => {
  const marker = "-----BEGIN RSA PRIVATE KEY-----MIIEow";
  let thrown: unknown;
  try {
    checkLinkageSatisfiability(
      ["ssn"],
      {
        ...dobTerms(),
        linkageFields: [{ name: `dob${marker}`, type: "date_of_birth" }],
        linkageKeys: [{ name: "DOB", elements: [{ field: `dob${marker}` }] }],
      },
      messaging,
      undefined,
      [
        {
          name: `DOB${marker}`,
          type: "date_of_birth",
          role: "linkage",
          isPayload: false,
        },
      ],
    );
  } catch (err) {
    thrown = err;
  }
  const links = sanitizeErrorForDisplay(thrown).split("\ncaused by: ");
  expect(links[0]).toContain(
    "this CSV has no column DOB[redacted private key], which linkage field " +
      "dob[redacted private key] (date_of_birth) reads, so ",
  );
  expect(remedyOf(links)).toBe(
    "To fix: rename the column in your file back to DOB[redacted private key], or " +
      "change DOB[redacted private key] to the new name wherever the " +
      "exchange's configuration lists it, under metadata.",
  );
});

test("a dead key beside a column-unsatisfiable one is refused, naming both causes", () => {
  // DOB is shape-satisfiable (column present) but dead; SSN is shape-unsatisfiable
  // (no ssn column). Every key is out, each for its own reason, so the refusal
  // states both and its remedy names both steps.
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "dob", type: "date_of_birth" },
      { name: "ssn", type: "ssn" },
    ],
    linkageKeys: [
      { name: "DOB", elements: [deadDobElement] },
      { name: "SSN", elements: [{ field: "ssn" }] },
    ],
  };
  const links = refusalLinks(["dob"], terms);
  expect(links[0]).toContain(
    "1 of the 2 agreed linkage keys cannot be produced from this input's " +
      "columns",
  );
  expect(links[0]).toContain(
    "the cleaning declared for 1 of the 2 agreed linkage keys drops every " +
      "record",
  );
  expect(remedyOf(links)).toBe(
    "To fix: provide a CSV that covers the required field types and correct the " +
      `cleaning steps those keys declare, ${messaging.blockRemedy}`,
  );
  expect(links).toContain("linkage key that drops every record: DOB");
  expect(links[0]).toContain(
    "this CSV has no column of type ssn for linkage field ssn, so ",
  );
});

// --- the standing each seat states -------------------------------------------

// The two seats share one grading and one fragment, and differ in whether a
// partner is already held to these terms. Pinned per seat, and against each
// other's wording, so a later edit to one cannot re-cross the other: the accept
// seat may not stop calling the keys agreed, and the mint seat may not start.
test("the accept seat counts the keys as agreed, because both parties are", () => {
  const links = refusalLinks(
    ["dob"],
    dobTerms([{ function: "parse_date", params: { inputFormat: "MM/DD" } }]),
  );
  expect(links[0]).toContain(
    "the cleaning declared for the one agreed linkage key drops every record",
  );
});

test("the mint seat states the same shortfall without claiming an agreement", () => {
  const links = refusalLinks(
    ["dob"],
    dobTerms([{ function: "parse_date", params: { inputFormat: "MM/DD" } }]),
    mintMessaging,
  );
  expect(links[0]).toContain(
    "the cleaning declared for the one linkage key drops every record",
  );
  // Nobody has agreed to these terms and nobody has seen them, so neither the
  // fragment nor the remedy may address a partnership that does not exist yet.
  expect(links[0]).not.toContain("agreed linkage key");
  expect(links.join("\n")).not.toContain("ask your partner");
  expect(remedyOf(links)).toBe(
    `To fix: correct the cleaning steps those keys declare, ${mintMessaging.blockRemedy}`,
  );
});

test("the mint seat's keyless refusal asks the operator to declare, not to agree", () => {
  const links = refusalLinks(
    ["dob"],
    { ...dobTerms(), linkageKeys: [] },
    mintMessaging,
  );
  expect(links[0]).toContain(
    "the configuration's linkage terms declare no linkage key",
  );
  expect(remedyOf(links)).toBe(
    "To fix: declare at least one linkage key in these terms, " +
      mintMessaging.blockRemedy,
  );
});

test.each([";", "|"])(
  "a header of one column holding %s is refused for its separator alone",
  (separator) => {
    expect(
      refusalLinks([["given", "family", "dob"].join(separator)], dobTerms()),
    ).toEqual([
      "this CSV read as a single column because its fields are separated by " +
        `"${separator}". Set the CSV delimiter to "${separator}", with ` +
        "--csv-delimiter or csv_delimiter in the configuration, and run again.",
    ]);
  },
);

test("several configured columns missing from a header of one column are laid to the separator, not to a rename", () => {
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "dob", type: "date_of_birth" },
      { name: "ssn", type: "ssn" },
    ],
    linkageKeys: [
      { name: "BOTH", elements: [{ field: "dob" }, { field: "ssn" }] },
    ],
  };
  const metadata: Metadata = [
    { name: "dob", type: "date_of_birth", role: "linkage", isPayload: false },
    { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
  ];
  const refusal = (columns: string[]): string[] => {
    try {
      checkLinkageSatisfiability(
        columns,
        terms,
        messaging,
        undefined,
        metadata,
      );
    } catch (err) {
      return sanitizeErrorForDisplay(err).split("\ncaused by: ");
    }
    throw new Error("expected a refusal");
  };
  const oneColumn = refusal(["dob ssn"]);
  expect(oneColumn[0]).toContain(
    "This input read as a single column with the delimiter in effect, so its " +
      "fields may be separated by a different character.\n",
  );
  expect(remedyOf(oneColumn)).toBe(
    "To fix: set the CSV delimiter to your file's separator, or to `detect` " +
      "to take it from the file, with --csv-delimiter or csv_delimiter in " +
      "the configuration, and run again.",
  );
  expect(remedyOf(refusal(["birth", "social"]))).toContain(
    "rename the columns in your file back",
  );
});

test("a keyless refusal over a one-column CSV states the delimiter remedy", () => {
  const links = refusalLinks(["given"], {
    ...dobTerms(),
    linkageKeys: [],
  });
  expect(links[0]).toContain("declare no linkage key");
  expect(links[0]).toContain("single column");
  expect(links[0]).toContain("CSV delimiter");
  expect(links[0]).toContain("detect");
  // The clause closes the message, so the link it is joined to must not include
  // the space the clause leaves for a following sentence.
  expect(links[0]).not.toMatch(/ $/);
});

test("a keyless refusal over a multi-column CSV states no delimiter remedy", () => {
  const links = refusalLinks(["given", "family", "dob"], {
    ...dobTerms(),
    linkageKeys: [],
  });
  expect(links[0]).toContain("declare no linkage key");
  expect(links[0]).not.toContain("single column");
  expect(links[0]).not.toContain("detect");
});

test("terms declaring no linkage key at all are refused", () => {
  // A key-count threshold passes this vacuously; the terms derivation reaches it
  // by narrowing the built-in rule set all the way down.
  const links = refusalLinks(["dob"], { ...dobTerms(), linkageKeys: [] });
  expect(links[0]).toContain(
    "the invitation's linkage terms declare no linkage key",
  );
  expect(remedyOf(links)).toBe(
    `To fix: agree on linkage terms declaring at least one linkage key, ${messaging.blockRemedy}`,
  );
});

// linkageKeys is bounded only at MAX_LINKAGE_ENTRIES, so the dead-key
// enumeration can ask for more cause links than the renderer walks, exactly as
// the field enumeration can. The remedy must still arrive whole, and the keys
// past the depth bound must be counted rather than dropped into a list that
// displays as complete.
test("the dead-key refusal reports the keys it could not name, with the total", () => {
  const total = 20;
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageKeys: Array.from({ length: total }, (_, index) => ({
      name: `KEY_${index}`,
      elements: [deadDobElement],
    })),
  };
  const links = refusalLinks(["dob"], terms);

  expect(links.length).toBe(MAX_ERROR_CAUSE_DEPTH);
  expect(links[0]).toContain(
    `the cleaning declared for all ${total} agreed linkage keys drops every ` +
      "record",
  );
  expect(remedyOf(links)).toBe(
    `To fix: correct the cleaning steps those keys declare, ${messaging.blockRemedy}`,
  );

  const named = links.slice(1, -1);
  expect(named.length).toBeGreaterThan(0);
  named.forEach((link, index) =>
    expect(link).toBe(`linkage key that drops every record: KEY_${index}`),
  );
  expect(links[links.length - 1]).toBe(
    `and ${total - named.length} more details of the terms this CSV cannot ` +
      `satisfy (${total} in total)`,
  );

  const rendered = links.join("\n");
  for (let index = named.length; index < total; index++)
    expect(rendered).not.toContain(`record: KEY_${index}`);
  // The composition fits the depth bound, so the renderer's generic marker --
  // which cannot report a count -- never has to stand in for it.
  expect(rendered).not.toContain(CAUSE_DEPTH_ELISION_MARKER);
});

// --- escaping ----------------------------------------------------------------

// A partner-authored name holding the two bytes the escape exists for: a literal
// backslash, which every sanitizing pass doubles (so a second pass is visible in
// the output), and an ESC, which opens an ANSI sequence on a terminal. Key names
// come from the invitation on the accept path and field names from its terms, so
// both are partner-controlled.
const ESC = "\u001b";
const HOSTILE_KEY_NAME = `DOB\\evil${ESC}[31m`;
const HOSTILE_KEY_ESCAPED_ONCE = String.raw`DOB\\evil\x1b[31m`;
const HOSTILE_KEY_ESCAPED_TWICE = String.raw`DOB\\\\evil\\x1b[31m`;
const HOSTILE_FIELD_NAME = `ssn\\evil${ESC}[31m`;
// The refusal's own message replaces a control byte in its lines with its code.
const HOSTILE_FIELD_ESCAPED_ONCE = String.raw`ssn\\evil<1b>[31m`;
const HOSTILE_FIELD_ESCAPED_TWICE = String.raw`ssn\\\\evil\\x1b[31m`;

// The only key is dead and hostile-named: the dead-key refusal, naming it.
function hostileDeadKeyTerms(): LinkageTerms {
  return {
    ...dobTerms(),
    linkageKeys: [{ name: HOSTILE_KEY_NAME, elements: [deadDobElement] }],
  };
}

// The only key needs a hostile-named field no column satisfies: the column
// refusal, whose detail names the field.
function hostileUnsatisfiedFieldTerms(): LinkageTerms {
  return {
    ...dobTerms(),
    linkageFields: [{ name: HOSTILE_FIELD_NAME, type: "ssn" }],
    linkageKeys: [{ name: "SSN", elements: [{ field: HOSTILE_FIELD_NAME }] }],
  };
}

test("a refusal escapes a hostile key or field name exactly once end to end", () => {
  const deadKeyRefusal = refusalRenderedForDisplay(
    ["dob"],
    hostileDeadKeyTerms(),
  );
  expect(deadKeyRefusal).toContain(HOSTILE_KEY_ESCAPED_ONCE);
  expect(deadKeyRefusal).not.toContain(HOSTILE_KEY_ESCAPED_TWICE);
  expect(deadKeyRefusal).not.toContain(ESC);

  const columnRefusal = refusalRenderedForDisplay(
    ["dob"],
    hostileUnsatisfiedFieldTerms(),
  );
  expect(columnRefusal).toContain(HOSTILE_FIELD_ESCAPED_ONCE);
  expect(columnRefusal).not.toContain(HOSTILE_FIELD_ESCAPED_TWICE);
  expect(columnRefusal).not.toContain(ESC);
});

test("a key blocked for a missing column is not also reported as dead", () => {
  // The column is absent, so the key is unsatisfiable; a dead element transform
  // does not additionally list it as dead, since the dead grade is scoped to
  // shape-satisfiable keys.
  const links = refusalLinks(
    ["other_column"],
    dobTerms([{ function: "parse_date", params: { inputFormat: "MM/DD" } }]),
  );
  expect(remedyOf(links)).toBe(
    `To fix: provide a CSV that covers the required field types, ${messaging.blockRemedy}`,
  );
  expect(links.join("\n")).not.toContain("drops every record");
});

// The refusal names field names that are TERMS content -- the partner's, on the
// accept path -- so each sits on a labelled link of its own and can spend no
// budget but that link's. Driven at the widest name the terms schema admits, and
// at a name past every budget, because what the operator has to act on is the
// remedy behind them.
test.each([
  ["the widest name the terms schema admits", MAX_NAME_LENGTH],
  ["a name past every budget", COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH * 4],
])("the refusal's remedy reaches the operator whole under %s", (_l, width) => {
  const wide = "w".repeat(width);
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [{ name: wide, type: "ssn" }],
    linkageKeys: [{ name: "SSN", elements: [{ field: wide }] }],
  };
  const links = refusalLinks(["other_column"], terms);
  // The remedy whole, not a prefix of it: a wide name sharing its link is what
  // would deliver one.
  expect(remedyOf(links)).toBe(
    `To fix: provide a CSV that covers the required field types, ${messaging.blockRemedy}`,
  );
  // The message clips the name, and a link of its own holds more of it.
  for (const link of links.slice(0, 2)) {
    expect(link).toMatch(/^this CSV has no column of type ssn for linkage /);
    expect(link).toContain("w".repeat(64));
  }
  expect(links[1]!.length).toBeGreaterThan(links[0]!.indexOf(", so "));
});

// Terms whose every declared field is unsatisfiable against a CSV holding none
// of them, one key per field, so every key is out and the pre-flight refuses
// with `fieldCount` names to enumerate.
function unsatisfiableTerms(fieldCount: number): LinkageTerms {
  const fields = Array.from({ length: fieldCount }, (_, index) => ({
    name: `field${index}`,
    type: "ssn" as const,
  }));
  return {
    ...dobTerms(),
    linkageFields: fields,
    linkageKeys: fields.map((field) => ({
      name: `KEY_${field.name}`,
      elements: [{ field: field.name }],
    })),
  };
}

// linkageFields is bounded only at MAX_LINKAGE_ENTRIES, so the enumeration can
// ask for more cause links than the renderer walks. What the operator must not
// get is a list that displays as complete while the rest was dropped past the depth
// bound, so the last link the renderer reaches reports the overflow and the
// total instead of naming one more field.
test("the refusal reports the details it could not name, with the total", () => {
  const total = 20;
  // The message names the first field, and each of the rest costs a link.
  const details = total - 1;
  const links = refusalLinks(["other_column"], unsatisfiableTerms(total));

  expect(links.length).toBe(MAX_ERROR_CAUSE_DEPTH);
  expect(links[0]).toContain(
    "this CSV has no column of type ssn for linkage field field0, so all 20 " +
      "agreed linkage keys cannot be produced",
  );
  expect(remedyOf(links)).toBe(
    `To fix: provide a CSV that covers the required field types, ${messaging.blockRemedy}`,
  );

  const named = links.slice(1, -1);
  expect(named.length).toBeGreaterThan(0);
  named.forEach((link, index) =>
    expect(link).toBe(
      `this CSV has no column of type ssn for linkage field field${index + 1}`,
    ),
  );
  expect(links[links.length - 1]).toBe(
    `and ${details - named.length} more details of the terms this CSV cannot ` +
      `satisfy (${details} in total)`,
  );

  // The entries past the enumeration are accounted for by that count, not by a
  // name the operator would search the output for.
  const rendered = links.join("\n");
  for (let index = named.length + 1; index < total; index++)
    expect(rendered).not.toContain(`field field${index}`);
  expect(rendered).not.toContain("linkage key the CSV cannot produce");
  // The composition fits the depth bound, so the renderer's generic marker --
  // which cannot report a count -- never has to stand in for it.
  expect(rendered).not.toContain(CAUSE_DEPTH_ELISION_MARKER);
});

test("the refusal names every detail when they all fit the link budget", () => {
  // The widest enumeration that needs no overflow link: the message names the
  // first field, and each link after it names one more.
  const fields = MAX_ERROR_CAUSE_DEPTH;
  const links = refusalLinks(["other_column"], unsatisfiableTerms(fields));

  expect(links[0]).toContain("linkage field field0, so ");
  expect(links.slice(1)).toEqual(
    Array.from(
      { length: fields - 1 },
      (_, index) =>
        `this CSV has no column of type ssn for linkage field field${index + 1}`,
    ),
  );
  const rendered = links.join("\n");
  expect(rendered).not.toContain("more details of the terms");
  expect(rendered).not.toContain(CAUSE_DEPTH_ELISION_MARKER);
});

test("a declared field no linkage key references is not named", () => {
  // `unsatisfiedFields` grades every DECLARED field, so a terms document may
  // report one no key draws on. Nothing blocks on that field -- the run boundary
  // grades keys -- so naming it would hand the operator a gap they need not close
  // ahead of the one they must.
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "ssn", type: "ssn" },
      { name: "unreferenced", type: "email_address" },
    ],
    linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  };
  const links = refusalLinks(["dob"], terms);
  expect(links[0]).toContain(
    "this CSV has no column of type ssn for linkage field ssn, so ",
  );
  expect(links.join("\n")).not.toContain("unreferenced");
});

test("a CSV with no column for a key condition's field passes, every record lacking it", () => {
  const terms: LinkageTerms = {
    ...dobTerms(),
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "last_name", type: "last_name" },
      { name: "ssn4", type: "ssn4" },
      { name: "date_of_birth", type: "date_of_birth" },
    ],
    linkageKeys: [
      {
        name: "FN + LN + SSN4",
        elements: [
          { field: "first_name" },
          { field: "last_name" },
          { field: "ssn4" },
        ],
        condition: { missingField: "date_of_birth" },
      },
    ],
  };
  expect(() =>
    checkLinkageSatisfiability(
      ["first_name", "last_name", "ssn4"],
      terms,
      messaging,
    ),
  ).not.toThrow();
});

test("a dead key's refusal names the key and no field at all", () => {
  // A dead key is shape-satisfiable, so every field it references resolves and
  // the enumeration is the key alone: the remedy is the terms, and there is no
  // column gap to report.
  const links = refusalLinks(
    ["dob"],
    dobTerms([{ function: "parse_date", params: { inputFormat: "MM/DD" } }]),
  );
  expect(links.slice(1)).toEqual(["linkage key that drops every record: DOB"]);
});
