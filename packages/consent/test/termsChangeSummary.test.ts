import { describe, expect, test } from "vitest";

import { LinkageTermsSchema } from "@alcove/linkage-terms/linkageTermsSchema";
import { STANDARDIZATION_FUNCTION_NAMES } from "@alcove/standardization/standardization";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import {
  STEP_WORDS,
  columnSending,
  termsChangeSummary,
  termsChangeSummaryWithin,
} from "../src/termsChangeSummary.ts";
import { fieldLabelsByName } from "../src/invitationSummary.ts";

import type {
  LinkageField,
  LinkageKey,
  LinkageKeyElement,
  LinkageTerms,
  PayloadColumn,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type {
  TermsChangeSummary,
  TermsToCompare,
} from "../src/termsChangeSummary.ts";

const BASE: LinkageTerms = {
  ...getDefaultLinkageTerms(
    "Agency B",
    inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
  ),
  payload: { receive: [{ name: "notes" }] },
};

const summaryOf = (
  before: LinkageTerms,
  after: LinkageTerms,
  metadata?: Metadata,
  partnerDeduplicate: [boolean?, boolean?] = [],
  rest: Pick<TermsToCompare, "partnerChoice" | "told"> = {},
) => {
  return termsChangeSummary({
    before,
    after,
    partnerDeduplicate: {
      before: partnerDeduplicate[0],
      after: partnerDeduplicate[1],
    },
    sending: columnSending(
      sentUnder(before, metadata),
      sentUnder(after, metadata),
    ),
    ...rest,
  });
};

const lines = ({ differs: _differs, ...parts }: TermsChangeSummary) =>
  Object.values(parts).flat();

const CANNOT_SHOW = /cannot be shown here/;

describe("what a terms change says", () => {
  test("a field and a key added are each named, and nothing else is", () => {
    const summary = summaryOf(BASE, {
      ...BASE,
      linkageFields: [
        ...BASE.linkageFields,
        { name: "phone", type: "phone_number" },
      ],
      linkageKeys: [
        ...BASE.linkageKeys,
        { name: "phone alone", elements: [{ field: "phone" }] },
      ],
    });
    expect(lines(summary)).toEqual([
      "Matching now uses Phone number.",
      'Linkage key "phone alone": phone.',
    ]);
  });

  test("a changed key shows what it matched on and what it matches on", () => {
    const key = (transform: Array<TransformStep>): LinkageKey => ({
      name: "names",
      elements: [{ field: "first_name", transform }, { field: "last_name" }],
    });
    const withKey = (changed: LinkageKey) => ({
      ...BASE,
      linkageKeys: [...BASE.linkageKeys, changed],
    });
    const { changed } = summaryOf(
      withKey(key([])),
      withKey({
        ...key([{ function: "substring", params: { start: 1, length: 3 } }]),
        condition: { missingField: "date_of_birth" },
      }),
    );
    expect(changed).toEqual([
      'The linkage key "names" changes. Before: first name + last name. ' +
        "After: first name (only characters 1 to 3) + last name, only where " +
        "one of the two records has no date of birth.",
    ]);
  });

  test("a key under a new name is a rename only where one key of each side matches", () => {
    const [first, ...rest] = BASE.linkageKeys;
    const renamed = { ...first, name: "renamed" };
    expect(
      summaryOf(BASE, { ...BASE, linkageKeys: [renamed, ...rest] }),
    ).toMatchObject({
      added: [],
      removed: [],
      changed: [
        expect.stringMatching(
          /^The linkage key .* is now called "renamed"\. It matches on the same things\.$/,
        ),
      ],
    });
    const twice = summaryOf(BASE, {
      ...BASE,
      linkageKeys: [...rest, renamed, { ...first, name: "again" }],
    });
    expect(twice.removed).toHaveLength(1);
    expect(twice.added).toHaveLength(2);
  });

  test("a field of another type under the same name is one removed and one added", () => {
    const summary = summaryOf(BASE, {
      ...BASE,
      linkageFields: BASE.linkageFields.map((field) =>
        field.name === "ssn" ? { name: "ssn", type: "common_id" } : field,
      ),
    });
    expect(summary.removed).toEqual([
      expect.stringMatching(
        /^Matching no longer uses Social Security number\./,
      ),
    ]);
    expect(summary.added).toEqual([
      expect.stringMatching(/^Matching now uses Common ID "ssn"\./),
    ]);
    expect(summary.changed.join(" ")).toMatch(/SSN.*common ID "ssn"/);
  });

  test.each<[string, Array<string>, Array<string>, boolean]>([
    ["of a new type in its old place", ["ssn"], ["ssn:ssn4"], false],
    ["of a new type in another place", ["ssn"], ["", "ssn:ssn4"], true],
    ["moved", ["ssn"], ["", "ssn"], true],
    ["added at the end", [], ["", "", "phone:phone_number"], false],
    ["added before another", [], ["phone:phone_number"], true],
    ["removed", ["ssn"], [], false],
  ])(
    "a field %s: the order is said to differ only where it does",
    (_how, first, now, said) => {
      const others: Array<LinkageField> = [
        { name: "first_name", type: "first_name" },
        { name: "last_name", type: "last_name" },
      ];
      const terms = (places: Array<string>): LinkageTerms => {
        const rest = [...others];
        const placed = places.flatMap((place): Array<LinkageField> => {
          if (place === "") return rest.splice(0, 1);
          const [name, type = name] = place.split(":");
          return [{ name, type: type as LinkageField["type"] }];
        });
        return {
          ...BASE,
          linkageFields: [...placed, ...rest],
          linkageKeys: [
            {
              name: "names",
              elements: others.map(({ name }) => ({ field: name })),
            },
          ],
        };
      };
      const summary = summaryOf(terms(first), terms(now));
      expect(summary.differs).toBe(true);
      expect(summary.other).toEqual(
        said
          ? ["What the linkage keys use is listed in a different order."]
          : [],
      );
    },
  );

  test("an SSN retyped as its last four digits is said by what it changes alone", () => {
    const { other, ...rest } = summaryOf(BASE, {
      ...BASE,
      linkageFields: BASE.linkageFields.map((field) =>
        field.name === "ssn" ? { name: "ssn", type: "ssn4" } : field,
      ),
    });
    expect(other).toEqual([]);
    expect(rest.removed).toEqual([
      expect.stringMatching(
        /^Matching no longer uses Social Security number\./,
      ),
    ]);
    expect(rest.added).toHaveLength(1);
    expect(rest.changed.length).toBeGreaterThan(0);
  });

  const numbered = (prefix: string) =>
    Array.from({ length: 12 }, (_, index) => `${prefix}${index}`);
  const firstTen = (prefix: string) =>
    `excluded values ${numbered(prefix)
      .slice(0, 10)
      .map((value) => `"${value}"`)
      .join(", ")}, and 2 more`;
  describe.each([
    ["renamed", { name: "social", type: "ssn" }],
    ["of another type", { name: "ssn", type: "common_id" }],
  ] as const)("a field %s", (_how, replacement) => {
    test.each([
      [
        "one excluded value",
        ["111111111"],
        ["222222222"],
        'excluded value "111111111"',
        'excluded value "222222222"',
      ],
      [
        "more excluded values than are shown",
        numbered("old"),
        numbered("new"),
        firstTen("old"),
        firstTen("new"),
      ],
    ])("states %s of each side", (_size, was, is, removed, added) => {
      const excluding = (
        field: LinkageField,
        exclude: Array<string>,
      ): LinkageTerms => ({
        ...BASE,
        linkageFields: BASE.linkageFields.map((one) =>
          one.name === "ssn" ? { ...field, constraints: { exclude } } : one,
        ),
        linkageKeys: BASE.linkageKeys.map((key) => ({
          ...key,
          elements: key.elements.map((element) =>
            element.field === "ssn"
              ? { ...element, field: field.name }
              : element,
          ),
        })),
      });
      const summary = summaryOf(
        excluding({ name: "ssn", type: "ssn" }, was),
        excluding(replacement, is),
      );
      expect(summary.removed).toContainEqual(
        expect.stringMatching(
          new RegExp(`^Matching no longer uses .* Rules: ${removed}\\.$`),
        ),
      );
      expect(summary.added).toContainEqual(
        expect.stringMatching(
          new RegExp(`^Matching now uses .* Rules: ${added}\\.$`),
        ),
      );
    });
  });

  test("says what the partner starts and stops receiving, and what their terms ask for", () => {
    const metadata: Metadata = [
      { name: "visits", type: "other", role: "payload", isPayload: true },
    ];
    const none = { expectsOutput: true, shareWithPartner: false };
    const quiet = { ...BASE, output: none };
    expect(summaryOf(BASE, quiet, metadata)).toMatchObject({
      sent: [
        "With these terms, your partner will not receive these columns " +
          'from you: "visits".',
      ],
      results: ["Before: You and your partner. After: Only you."],
    });
    expect(summaryOf(quiet, BASE, metadata).sent).toEqual([
      "With these terms, your partner also receives these columns from you: " +
        '"visits".',
    ]);
    const asking = (...names: Array<string>): LinkageTerms => ({
      ...BASE,
      payload: { ...BASE.payload, send: names.map((name) => ({ name })) },
    });
    expect(
      summaryOf(asking("visits"), asking("visits", "county"), metadata).sent,
    ).toEqual([
      'The new terms ask you for these columns: "county". You do not send ' +
        "them, and these terms do not change that.",
    ]);
    expect(
      summaryOf(asking("visits", "county"), asking(), metadata).sent,
    ).toEqual([
      'The new terms do not ask you for these columns: "visits". You send ' +
        "them, and these terms do not change that.",
      'The new terms do not ask you for these columns: "county". You do not ' +
        "send them.",
    ]);
  });

  test("a column the partner starts to receive is named once, whatever the terms listed before", () => {
    const metadata: Metadata = [
      { name: "visits", type: "other", role: "payload", isPayload: true },
    ];
    const terms = (
      shareWithPartner: boolean,
      send?: Array<PayloadColumn>,
    ): LinkageTerms => ({
      ...BASE,
      output: { expectsOutput: true, shareWithPartner },
      payload: { ...BASE.payload, ...(send !== undefined && { send }) },
    });
    for (const listed of [undefined, []])
      expect(
        summaryOf(
          terms(false, listed),
          terms(true, [{ name: "visits" }]),
          metadata,
        ).sent,
      ).toEqual([
        "With these terms, your partner also receives these columns from " +
          'you: "visits".',
      ]);
  });

  describe("one column is said once, by what is sent and asked for", () => {
    const also = "With these terms, your partner also receives these columns";
    const noLonger =
      "With these terms, your partner will not receive these columns";
    const starts = `${also} from you: "visits".`;
    const stops = `${noLonger} from you: "visits".`;
    const startsUnasked = `${also} from you, which the new terms do not ask for: "visits".`;
    const stopsAsked = `${noLonger} from you, which the new terms ask for: "visits".`;
    const asks = 'The new terms ask you for these columns: "visits".';
    const doesNotAsk =
      'The new terms do not ask you for these columns: "visits".';
    const saysNothing =
      "The new terms do not say which columns your partner expects from you.";
    const asksForNone = "The new terms ask you for no columns.";
    const unchanged = "and these terms do not change that.";

    type Asked = "no list" | "not listed" | "listed";
    type Sending = "starts" | "stops" | "sent" | "not sent";
    const said: Record<
      `${Asked}, then ${Asked}`,
      Record<Sending, Array<string>>
    > = {
      "no list, then no list": {
        starts: [starts],
        stops: [stops],
        sent: [],
        "not sent": [],
      },
      "no list, then not listed": {
        starts: [startsUnasked],
        stops: [asksForNone, stops],
        sent: [`${doesNotAsk} You send them, ${unchanged}`],
        "not sent": [asksForNone],
      },
      "no list, then listed": {
        starts: [starts],
        stops: [stopsAsked],
        sent: [`${asks} You already send them.`],
        "not sent": [`${asks} You do not send them, ${unchanged}`],
      },
      "not listed, then no list": {
        starts: [saysNothing, starts],
        stops: [saysNothing, stops],
        sent: [saysNothing],
        "not sent": [saysNothing],
      },
      "not listed, then not listed": {
        starts: [startsUnasked],
        stops: [stops],
        sent: [`${doesNotAsk} You send them, ${unchanged}`],
        "not sent": [],
      },
      "not listed, then listed": {
        starts: [starts],
        stops: [stopsAsked],
        sent: [`${asks} You already send them.`],
        "not sent": [`${asks} You do not send them, ${unchanged}`],
      },
      "listed, then no list": {
        starts: [saysNothing, starts],
        stops: [saysNothing, stops],
        sent: [
          saysNothing,
          'You send these columns, and these terms do not change that: "visits".',
        ],
        "not sent": [
          saysNothing,
          'You do not send these columns, and these terms do not change that: "visits".',
        ],
      },
      "listed, then not listed": {
        starts: [startsUnasked],
        stops: [stops],
        sent: [`${doesNotAsk} You send them, ${unchanged}`],
        "not sent": [`${doesNotAsk} You do not send them.`],
      },
      "listed, then listed": {
        starts: [starts],
        stops: [stopsAsked],
        sent: [],
        "not sent": [`${asks} You do not send them, ${unchanged}`],
      },
    };

    const terms = (asked: string, shareWithPartner: boolean): LinkageTerms => ({
      ...BASE,
      output: { expectsOutput: true, shareWithPartner },
      payload: {
        ...BASE.payload,
        ...(asked !== "no list" && {
          send: asked === "listed" ? [{ name: "visits" }] : [],
        }),
      },
    });
    test.each(
      Object.entries(said).flatMap(([lists, bySending]) =>
        Object.entries(bySending).map(
          ([sending, sentences]) => [lists, sending, sentences] as const,
        ),
      ),
    )("%s; %s", (lists, sending, sentences) => {
      const [before, after] = lists.split(", then ");
      const column: Metadata[number] =
        sending === "not sent"
          ? { name: "visits", type: "other", role: "ignored", isPayload: false }
          : { name: "visits", type: "other", role: "payload", isPayload: true };
      expect(
        summaryOf(
          terms(before, sending !== "starts"),
          terms(after, sending !== "stops"),
          [column],
        ).sent,
      ).toEqual(sentences);
    });
  });

  test("columns in the same state share a sentence", () => {
    const listing = (...names: Array<string>): LinkageTerms => ({
      ...BASE,
      payload: { ...BASE.payload, send: names.map((name) => ({ name })) },
    });
    expect(
      summaryOf(listing("visits"), listing("county", "visits", "notes")).sent,
    ).toEqual([
      'The new terms ask you for these columns: "county", "visits", ' +
        '"notes". You do not send them, and these terms do not change that.',
      "The columns are listed in a different order.",
    ]);
  });

  test("what is sent is set against what is asked for in terms that stay the same, which is no difference", () => {
    const terms: LinkageTerms = {
      ...BASE,
      payload: { ...BASE.payload, send: [{ name: "county" }] },
    };
    expect(
      summaryOf(terms, terms, [
        { name: "visits", type: "other", role: "payload", isPayload: true },
      ]),
    ).toEqual({
      ...summaryOf(BASE, BASE),
      sent: [
        'The new terms ask you for these columns: "county". You do not send ' +
          "them, and these terms do not change that.",
        'The new terms do not ask you for these columns: "visits". You send ' +
          "them, and these terms do not change that.",
      ],
      differs: false,
    });
  });

  test("a column that comes or goes is shown with its description", () => {
    const receiving = (...receive: Array<PayloadColumn>): LinkageTerms => ({
      ...BASE,
      payload: { receive },
    });
    const described = { name: "visits", description: 'per "year"' };
    expect(summaryOf(receiving(), receiving(described)).received).toEqual([
      "With these terms, you also receive these columns from your partner: " +
        '"visits" (described as "per \\"year\\"").',
    ]);
    expect(summaryOf(receiving(described), receiving()).received).toEqual([
      "With these terms, you will not receive these columns from your " +
        'partner: "visits" (described as "per \\"year\\"").',
    ]);
  });

  test("a key written differently with the same effect is said to be", () => {
    const withKey = (key: LinkageKey) => ({
      ...BASE,
      linkageKeys: [...BASE.linkageKeys, key],
    });
    const step: TransformStep = { function: "zip3" };
    const plain = { field: "ssn", transform: [step] };
    for (const [before, after] of [
      [{ field: "ssn" }, { field: "ssn", name: "ssn" }],
      [{ field: "ssn" }, { field: "ssn", transform: [] }],
      [plain, { field: "ssn", transform: [{ ...step, params: {} }] }],
      [
        { field: "ssn", transform: [{ function: "phonetic" }] },
        {
          field: "ssn",
          transform: [
            { function: "phonetic", params: { algorithm: "soundex" } },
          ],
        },
      ],
      [
        {
          field: "ssn",
          transform: [{ function: "split_on", params: { delimiter: "-" } }],
        },
        {
          field: "ssn",
          transform: [
            {
              function: "split_on",
              params: { delimiter: "-", includeOriginal: false },
            },
          ],
        },
      ],
    ]) {
      expect(
        summaryOf(
          withKey({ name: "k", elements: [before] }),
          withKey({ name: "k", elements: [after] }),
        ).changed,
      ).toEqual([
        'The linkage key "k" is written differently, with the same effect.',
      ]);
      expect(
        summaryOf(
          withKey({ name: "k", elements: [before] }),
          withKey({ name: "m", elements: [after] }),
        ).changed,
      ).toEqual([
        'The linkage key "k" is now called "m". It matches on the same things.',
        'The linkage key "m" is written differently, with the same effect.',
      ]);
    }
  });

  test("how the keys run is said to change only where a run would use the strategy", () => {
    const terms = (
      algorithm: LinkageTerms["algorithm"],
      linkageStrategy: LinkageTerms["linkageStrategy"],
    ): LinkageTerms => ({
      ...BASE,
      algorithm,
      linkageStrategy,
      payload: undefined,
    });
    expect(
      summaryOf(terms("psi", "cascade"), terms("psi", "single-pass")).other,
    ).toEqual([
      "How keys are tried changes. Before: Keys run in " +
        "order; a record matched by an earlier key is settled and never " +
        "re-exposed to later, broader keys. After: All keys run over all " +
        "records at once.",
    ]);
    expect(
      summaryOf(terms("psi-c", "cascade"), terms("psi-c", "single-pass")).other,
    ).toEqual([
      "How keys are tried is written differently, with no " +
        "effect while only the count is revealed.",
    ]);
    expect(
      summaryOf(terms("psi", "single-pass"), terms("psi-c", "cascade")).other,
    ).toContain(
      "How keys are tried changes. Before: All keys run over all " +
        "records at once. After: Keys run in order, each over all records.",
    );
    expect(
      summaryOf(terms("psi-c", "single-pass"), terms("psi", "cascade")).other,
    ).toContain(
      "How keys are tried changes. Before: Keys run in order, each " +
        "over all records. After: Keys run in order; a record matched by an " +
        "earlier key is settled and never re-exposed to later, broader keys.",
    );
  });

  test("what each party chose is said of a partner's terms, where a run would use the strategy", () => {
    const other = (
      before: LinkageTerms["algorithm"],
      after: LinkageTerms["algorithm"],
      partnerChoice: TermsToCompare["partnerChoice"],
    ) =>
      summaryOf(
        {
          ...BASE,
          algorithm: before,
          linkageStrategy: "single-pass",
          payload: undefined,
        },
        {
          ...BASE,
          algorithm: after,
          linkageStrategy: "cascade",
          payload: undefined,
        },
        undefined,
        undefined,
        { partnerChoice },
      ).other.at(-1);
    const values =
      " Before: All keys run over all records at once. After: Keys run in " +
      "order; a record matched by an earlier key is settled and never " +
      "re-exposed to later, broader keys.";
    expect(other("psi", "psi", "names")).toBe(
      "You chose all keys at once, and your partner chose one key at a time." +
        values,
    );
    expect(other("psi", "psi", "names-and-values")).toBe(
      "You chose all keys at once (single-pass), and your partner chose one " +
        `key at a time (cascade).${values}`,
    );
    for (const [before, after] of [
      ["psi", "psi-c"],
      ["psi-c", "psi"],
      ["psi-c", "psi-c"],
    ] as const)
      expect(other(before, after, "names")).not.toContain("chose");
  });

  test("what a party asked nothing is told stands in place of what taking the terms on would change", () => {
    const before: LinkageTerms = {
      ...BASE,
      payload: {
        send: [{ name: "program" }],
        receive: [{ name: "notes" }],
      },
    };
    const after: LinkageTerms = {
      ...before,
      linkageStrategy: "single-pass",
      date: "2031-01-01",
      output: { expectsOutput: true, shareWithPartner: false },
      payload: { receive: [{ name: "county" }] },
    };
    const sends: Metadata = [
      { name: "program", type: "other", role: "payload", isPayload: true },
    ];
    const told = {
      sent: [],
      received: ["Received \u202e."],
      results: ["Results."],
      other: ["Other."],
    };
    const { differs, ...summary } = summaryOf(before, after, sends, [], {
      told,
    });
    expect(differs).toBe(true);
    expect(summary).toMatchObject({
      received: ["Received \\u202e."],
      results: ["Results."],
    });
    expect(summary.other[0]).toBe("Other.");
    expect(summary.other[1]).toMatch(/^The date of the terms changes\./);
    expect(summary.other).toHaveLength(2);
    expect(summary.sent).toEqual([
      "The new terms do not say which columns your partner expects from you.",
      'With these terms, your partner will not receive these columns from you: "program".',
    ]);

    // A column sent before as after is left out only there.
    const unstated = { ...BASE, payload: undefined };
    const asking = { ...BASE, payload: { send: [{ name: "program" }] } };
    expect(summaryOf(unstated, asking, sends).sent).toEqual([
      'The new terms ask you for these columns: "program". You already send them.',
    ]);
    expect(
      summaryOf(unstated, asking, sends, [], {
        told: { sent: [], received: [], results: [], other: [] },
      }).sent,
    ).toEqual([]);
  });

  test("a partner's duplicate setting the exchange has not stored is said, which is no difference", () => {
    const summary = summaryOf(BASE, BASE, undefined, [undefined, true]);
    expect(summary.differs).toBe(false);
    expect(summary.other).toEqual([
      "Your partner's duplicate setting is new here: several of your " +
        "partner's records can match one of yours.",
    ]);
    expect(summaryOf(BASE, BASE, undefined, [false, true])).toMatchObject({
      differs: true,
      other: [expect.any(String)],
    });
  });

  test("a difference past what is shown is named, not left out", () => {
    const withKey = (name: string, pattern: string) => ({
      ...BASE,
      linkageKeys: [
        {
          name,
          elements: [
            {
              field: "last_name",
              transform: [{ function: "filter_regex", params: { pattern } }],
            },
          ],
        },
      ],
    });
    const long = "a".repeat(400);
    expect(
      summaryOf(withKey("k", `${long}b`), withKey("k", `${long}c`)).changed,
    ).toEqual([
      'The linkage key "k" changes in a way that cannot be shown here. Ask ' +
        "your partner what changed.",
    ]);
    expect(summaryOf(withKey("k", "x"), withKey("k", long)).changed[0]).toMatch(
      /Part of this is not shown here\. Ask your partner/,
    );
  });

  test("partner text is escaped and cannot end its own quotes", () => {
    const hostile = '": nothing. \u200b\u0430';
    const summary = summaryOf(BASE, {
      ...BASE,
      linkageKeys: [
        ...BASE.linkageKeys,
        { name: hostile, elements: [{ field: "ssn" }] },
      ],
      payload: {
        receive: [{ name: "notes" }, { name: hostile, description: hostile }],
      },
    });
    for (const line of lines(summary)) expect(line).toMatch(/^[\x20-\x7e]*$/);
    expect(summary.added[0]).toMatch(/^Linkage key "\\": nothing/);
    expect(summary.received[0]).toMatch(
      /: "\\": nothing.*" \(described as "\\": nothing.*"\)\.$/,
    );
  });

  describe("a redacted field name is said to be left out", () => {
    const withMember = (constraints?: LinkageField["constraints"]) => ({
      ...BASE,
      linkageFields: [
        ...BASE.linkageFields,
        {
          name: "-----BEGIN PRIVATE KEY----- abc",
          type: "common_id" as const,
          ...(constraints !== undefined && { constraints }),
        },
      ],
    });
    const field = 'Common ID "[redacted private key]"';
    const cut =
      " Part of this is not shown here. Ask your partner for the rest.";

    test("where its rules are written differently", () => {
      expect(summaryOf(withMember(), withMember({})).changed).toEqual([
        `The rules for ${field} are written differently, with the same effect.${cut}`,
      ]);
    });

    test("where its excluded values are listed differently", () => {
      expect(
        summaryOf(
          withMember({ exclude: ["a", "b"] }),
          withMember({ exclude: ["b", "a"] }),
        ).changed,
      ).toEqual([
        `The excluded values for ${field} are listed differently, but they are the same values.${cut}`,
      ]);
    });
  });

  test("lists written differently are said so beside a change of who receives", () => {
    const { payload: _payload, ...unlisted } = BASE;
    const before: LinkageTerms = {
      ...unlisted,
      output: { expectsOutput: false, shareWithPartner: true },
    };
    const after: LinkageTerms = {
      ...unlisted,
      output: { expectsOutput: true, shareWithPartner: true },
      payload: {},
    };
    const summary = summaryOf(before, after);
    expect(summary.received).toEqual([
      "With these terms, you can receive columns from your partner.",
    ]);
    expect(summary.other).toEqual([
      "The lists of columns are written differently, with the same columns.",
    ]);
  });

  test("the one sound-alike code there is is not named, and any other is", () => {
    const { linkageKeys } = BASE;
    const addedWith = (params: Record<string, unknown> | undefined) =>
      summaryOf(BASE, {
        ...BASE,
        linkageKeys: [
          ...linkageKeys,
          {
            name: "by sound",
            elements: [
              {
                field: "last_name",
                transform: [{ function: "phonetic", params }],
              },
            ],
          },
        ],
      }).added.join(" ");
    for (const params of [undefined, { algorithm: "soundex" }]) {
      expect(addedWith(params)).toContain("sound-alike code");
      expect(addedWith(params)).not.toContain("algorithm");
    }
    expect(addedWith({ algorithm: "other" })).toContain("algorithm: other");
  });

  test("every function of a key's rules has words, each its own", () => {
    expect(Object.keys(STEP_WORDS).sort()).toEqual(
      [...STANDARDIZATION_FUNCTION_NAMES].sort(),
    );
    const words = Object.values(STEP_WORDS);
    expect(new Set(words).size).toBe(words.length);
  });
});

describe("a summary with room for less", () => {
  const REST = "Part of this is not shown here. Ask your partner for the rest.";
  const columns = (count: number, description?: string): Array<PayloadColumn> =>
    Array.from({ length: count }, (_, at) => ({
      name: `column_${at}`,
      ...(description !== undefined && { description }),
    }));
  const within = (
    before: LinkageTerms["payload"],
    after: LinkageTerms["payload"],
    most: number,
  ) =>
    termsChangeSummaryWithin(
      {
        before: { ...BASE, payload: before },
        after: { ...BASE, payload: after },
        partnerDeduplicate: { before: false, after: false },
        sending: columnSending([], []),
      },
      (part) => part.join("").length <= most,
    );
  const names = (count: number) =>
    columns(count)
      .map(({ name }) => `"${name}"`)
      .join(", ");

  test("is whole where it fits", () => {
    const { whole, short } = within(
      { receive: [] },
      { receive: columns(3, "x") },
      1000,
    );
    expect(short).toEqual(whole);
    expect(whole.received[0]).toContain('"column_2" (described as "x").');
  });

  test("leaves the descriptions out first, and says so", () => {
    const { whole, short } = within(
      { send: [], receive: [] },
      { send: columns(20, "x".repeat(300)), receive: columns(20, "y") },
      600,
    );
    expect(short.sent).toEqual([
      `The new terms ask you for these columns: ${names(20)}. You do not ` +
        `send them, and these terms do not change that. ${REST}`,
    ]);
    expect(short.received).toEqual([
      "With these terms, you also receive these columns from your partner: " +
        `${names(20)}. ${REST}`,
    ]);
    expect(whole.sent[0]).toContain("x".repeat(300));
  });

  test("then lists as many names as fit, and says how many more there are", () => {
    for (let most = 300; most < 700; most += 7) {
      const { short } = within(
        { receive: [] },
        { receive: columns(200, "x") },
        most,
      );
      const [line] = short.received;
      const listed = line.match(/"column_\d+"/g)!.length;
      const naming = (count: number) =>
        "With these terms, you also receive these columns from your partner: " +
        `${names(count)}, and ${200 - count} more. ${REST}`;
      expect(short.received).toEqual([naming(listed)]);
      expect(line.length).toBeLessThanOrEqual(most);
      expect(naming(listed + 1).length).toBeGreaterThan(most);
    }
  });

  test("names the columns whose descriptions change", () => {
    const receive = columns(3, "old ".repeat(100));
    const { short } = within(
      { receive },
      { receive: [receive[0], ...columns(3, "new ".repeat(100)).slice(1)] },
      600,
    );
    expect(short.received).toEqual([
      'The descriptions of these columns change: "column_1", "column_2". ' +
        REST,
    ]);
  });
});

/** A repeatable stream of numbers from 0 up to, not including, 1. */
const numbersFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};

const TYPES = [
  ["first_name", ["first_name", "given"]],
  ["last_name", ["last_name", "surname", "given"]],
  ["date_of_birth", ["dob", "birth"]],
  ["ssn", ["ssn"]],
  ["common_id", ["common_id", "member"]],
  ["phone_number", ["phone", "ssn"]],
] as const;

/** Two sets of terms the schema takes, the second the first with each part
 * made again at random or left as it was, and the columns of an exchange that
 * may state some. */
function pairFrom(
  seed: number,
): [LinkageTerms, LinkageTerms, Metadata | undefined] | undefined {
  const next = numbersFrom(seed);
  const chance = (odds: number) => next() < odds;
  const pick = <T>(from: ReadonlyArray<T>): T =>
    from[Math.floor(next() * from.length)];
  const some = <T>(from: ReadonlyArray<T>, odds: number) =>
    from
      .filter(() => chance(odds))
      .map((item) => ({ item, at: chance(0.2) ? next() : 0 }))
      .sort((a, b) => a.at - b.at)
      .map(({ item }) => item);
  const optional = <T>(value: () => T): T | undefined =>
    chance(0.5) ? value() : undefined;

  const field = (): LinkageField => {
    const [type, names] = pick(TYPES);
    const named = type === "first_name" || type === "last_name";
    const constraints = {
      ...(named && chance(0.4) && { allowedCharacters: pick(["A-Z", "a-z"]) }),
      ...(named && chance(0.4) && { affixesAllowed: chance(0.5) }),
      ...((type === "ssn" || type === "date_of_birth") &&
        chance(0.4) && { validOnly: chance(0.5) }),
      ...(chance(0.4) && { exclude: some(["x", "y", "z"], 0.6) }),
    };
    return {
      name: pick(names),
      type,
      ...(chance(0.6) && { constraints }),
    };
  };
  const fields = () => {
    const made = Array.from({ length: 5 }, field);
    return made.filter(
      ({ name }, at) => made.findIndex((one) => one.name === name) === at,
    );
  };
  const step = (): TransformStep =>
    pick<TransformStep>([
      { function: "zip3" },
      { function: "zip3", params: {} },
      { function: "to_upper_case" },
      { function: "substring", params: { start: pick([1, 2]), length: 3 } },
      { function: "substring", params: { start: -3, length: 2 } },
      { function: "phonetic", params: { algorithm: "soundex" } },
      { function: "filter_regex", params: { pattern: pick(["^.{2,}$", "a"]) } },
      { function: "null_if", params: { values: some(["0", "9"], 0.7) } },
    ]);
  const element = (declared: Array<LinkageField>): LinkageKeyElement => {
    const { name, type } = pick(declared);
    return {
      field: name,
      ...(chance(0.3) && { name: pick([name, `${name} again`]) }),
      ...(chance(0.5) && {
        transform: some([0, 1], 0.6).map(step),
      }),
      ...(type === "date_of_birth" &&
        chance(0.5) && {
          generateFuzzyComparisons: pick(["adjacent_days", "adjacent_years"]),
        }),
    };
  };
  const key = (name: string, declared: Array<LinkageField>): LinkageKey => {
    const elements = [
      element(declared),
      ...some([0, 1], 0.5).map(() => element(declared)),
    ];
    const ids = elements.map((one) => one.name ?? one.field);
    const birth = declared.find(({ type }) => type === "date_of_birth");
    const swaps = elements.length > 1 && chance(0.5);
    // The two elements of a swap have one transform and one fuzzy rule.
    const rules = ({
      transform,
      generateFuzzyComparisons,
    }: LinkageKeyElement) => ({
      ...(transform !== undefined && { transform }),
      ...(generateFuzzyComparisons !== undefined && {
        generateFuzzyComparisons,
      }),
    });
    const alike = ({ field: read, name: alias }: LinkageKeyElement) => ({
      field: read,
      ...(alias !== undefined && { name: alias }),
      ...rules(elements[0]),
    });
    return {
      name,
      elements: swaps
        ? [elements[0], alike(elements[1]), ...elements.slice(2)]
        : elements,
      ...(swaps && { swap: [ids[0], ids[1]] as [string, string] }),
      ...(birth !== undefined &&
        !elements.some((one) => one.field === birth.name) &&
        chance(0.5) && { condition: { missingField: birth.name } }),
    };
  };
  const columns = (): Array<PayloadColumn> =>
    some(["notes", "county", "visits"], 0.6).map((name) => ({
      name,
      ...(chance(0.4) && { description: pick(["one", "two"]) }),
    }));
  /** `key` with parts that change nothing it does written in or left out. */
  const rewritten = (written: LinkageKey): LinkageKey => {
    const names = written.elements.map((one) => one.field);
    const oneName = new Set(names).size === names.length;
    return {
      ...written,
      elements: written.elements.map(({ transform, ...one }) => ({
        ...one,
        ...(one.name === undefined &&
          oneName &&
          chance(0.5) && { name: one.field }),
        ...(transform === undefined
          ? chance(0.5) && { transform: [] }
          : transform.length === 0
            ? {}
            : {
                transform: transform.map((one_) =>
                  one_.params === undefined && chance(0.5)
                    ? { ...one_, params: {} }
                    : one_,
                ),
              }),
      })),
    };
  };
  const pairOf = <T>(value: () => T): [T, T] => {
    const before = value();
    return [before, chance(0.5) ? before : value()];
  };
  const version = pairOf(() => optional(() => pick(["1.0.0", "1.0.1"])));
  const identity = pairOf(() => optional(() => pick(["Agency B", "Agency C"])));
  const date = pairOf(() => pick(["2026-01-01", "2026-02-01"]));
  const algorithm = pairOf(() =>
    chance(0.9) ? ("psi" as const) : ("psi-c" as const),
  );
  const strategy = pairOf(() => pick(["cascade", "single-pass"] as const));
  const output = pairOf(() =>
    pick([
      { expectsOutput: true, shareWithPartner: true },
      { expectsOutput: true, shareWithPartner: false },
      { expectsOutput: false, shareWithPartner: true },
    ]),
  );
  const deduplicate = pairOf(() => chance(0.3));
  const declared = pairOf(fields);
  // The same names again: one of a new type in its old place, or all reversed.
  const other = { given: "last_name", ssn: "phone_number" } as const;
  if (seed % 5 === 1)
    declared[1] = declared[0].map((field_) =>
      (field_.name === "given" || field_.name === "ssn") &&
      field_.type !== other[field_.name]
        ? { name: field_.name, type: other[field_.name] }
        : field_,
    );
  if (seed % 5 === 2) declared[1] = [...declared[0]].reverse();
  const keysBefore = some(["a", "b", "c", "d"], 0.7).map((name) =>
    key(name, declared[0]),
  );
  const keysAfter = chance(0.3)
    ? keysBefore
    : some(["a", "b", "c", "d", "e"], 0.7).map((name) => {
        const kept = keysBefore.find((one) => one.name === name && chance(0.6));
        if (kept !== undefined) return chance(0.3) ? rewritten(kept) : kept;
        return keysBefore.length > 0 && chance(0.2)
          ? { ...pick(keysBefore), name }
          : key(name, declared[1]);
      });
  const metadata = optional((): Metadata =>
    some(["notes", "county", "visits", "other"], 0.7).map((name) =>
      chance(0.7)
        ? { name, type: "other", role: "payload", isPayload: true }
        : { name, type: "other", role: "ignored", isPayload: false },
    ),
  );
  const payload = pairOf(() =>
    optional(() => ({
      ...(chance(0.7) && { send: columns() }),
      ...(chance(0.7) && { receive: columns() }),
    })),
  );
  const agreement = pairOf(() =>
    optional(() => ({
      reference: pick(["MOU-1", "MOU-2"]),
      ...(chance(0.5) && { purpose: pick(["audit", "care"]) }),
      ...(chance(0.5) && {
        expirationDate: pick(["2027-01-01", "2028-01-01"]),
      }),
    })),
  );
  const terms = (at: 0 | 1) =>
    LinkageTermsSchema.safeParse({
      version: version[at],
      identity: identity[at],
      date: date[at],
      algorithm: algorithm[at],
      linkageStrategy: strategy[at],
      output: output[at],
      deduplicate: deduplicate[at],
      linkageFields: declared[at],
      linkageKeys: at === 0 ? keysBefore : keysAfter,
      payload: payload[at],
      legalAgreement: agreement[at],
    });
  const [before, after] = [terms(0), terms(1)];
  return before.success && after.success
    ? [before.data, after.data, metadata]
    : undefined;
}

/** A value with its members in one order, to compare as text. */
const text = (value: unknown): string =>
  JSON.stringify([value], (_member, inner: unknown) =>
    typeof inner === "object" && inner !== null && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort())
      : inner,
  );

/** The type of `field` in the words the app has for it. */
const wordsFor = ({ name, type }: LinkageField): string => {
  const label = fieldLabelsByName([{ name, type }]).get(name)!;
  return label.full;
};

/** `key` as text, without what changes nothing it does. Written apart from the
 * model, over the text. */
const effectOf = ({ name: _name, ...key }: LinkageKey): string =>
  text({
    ...key,
    elements: key.elements.map(({ name, transform = [], ...one }) => ({
      ...one,
      name: name ?? one.field,
      transform: transform.map((step) => ({ params: {}, ...step })),
    })),
  });

/** The columns a run under `terms` sends of the ones `metadata` states. */
const sentUnder = (
  { algorithm, output }: LinkageTerms,
  metadata: Metadata | undefined,
): Array<string> =>
  algorithm === "psi" && output.shareWithPartner
    ? (metadata ?? [])
        .filter(({ isPayload }) => isPayload)
        .map(({ name }) => name)
    : [];

/** What is wrong in what `sent` says of the columns sent before and after. */
function sendingFaults(
  sent: ReadonlyArray<string>,
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): Array<string> {
  const faults: Array<string> = [];
  const claims: Array<[RegExp, boolean, boolean]> = [
    [/ also receives these columns /, false, true],
    [/ will not receive these columns /, true, false],
    [/ You already send them\.$/, true, true],
    [/ You send them, and these terms do not change that\.$/, true, true],
    [
      / You do not send them, and these terms do not change that\.$/,
      false,
      false,
    ],
    [/ You do not send them\.$/, false, false],
    [
      /^You send these columns, and these terms do not change that: /,
      true,
      true,
    ],
    [
      /^You do not send these columns, and these terms do not change that: /,
      false,
      false,
    ],
  ];
  const named: Array<string> = [];
  for (const line of sent) {
    if (/^The (description of the column|columns are listed)/.test(line))
      continue;
    const names = [
      ...line.replace(/ \(described as "[^"]*"\)/g, "").matchAll(/"([^"]*)"/g),
    ].map((match) => match[1]);
    named.push(...names);
    const claim = claims.filter(([words]) => words.test(line));
    if (claim.length !== (names.length > 0 ? 1 : 0)) faults.push(line);
    for (const [, was, is] of claim)
      if (
        names.some(
          (name) =>
            before.includes(name) !== was || after.includes(name) !== is,
        )
      )
        faults.push(line);
  }
  if (new Set(named).size !== named.length) faults.push("a column twice");
  for (const name of new Set([...before, ...after]))
    if (before.includes(name) !== after.includes(name) && !named.includes(name))
      faults.push(`nothing on ${name}`);
  return faults;
}

const STANDING =
  /^The new terms (ask|do not ask) you for these columns: .* You (do not send|send) them, and these terms do not change that\.$/;

/** The columns `after` asks for that are not sent, and the ones sent that it
 * does not ask for, that `said` does not say so of. */
function mismatchesUnsaid(
  said: ReadonlyArray<string>,
  after: LinkageTerms,
  sent: ReadonlyArray<string>,
): { mismatches: number; unsaid: Array<string> } {
  const list = after.payload?.send?.map(({ name }) => name);
  if (list === undefined) return { mismatches: 0, unsaid: [] };
  const found = [
    ...list
      .filter((name) => !sent.includes(name))
      .map((name) => [name, /new terms ask .* not send|which .* ask for: /]),
    ...sent
      .filter((name) => !list.includes(name))
      .map((name) => [name, /do not ask /]),
  ] as Array<[string, RegExp]>;
  return {
    mismatches: found.length,
    unsaid: found
      .filter(
        ([name, words]) =>
          !said.some((line) => line.includes(`"${name}"`) && words.test(line)),
      )
      .map(([name]) => name),
  };
}

const FIELD_ORDER = /^What the linkage keys use is listed in a different/;

/** Every part of `before` and `after` that differs, each with what the summary
 * must hold for it. Written over the terms alone, apart from the model. */
function expectedOf(
  before: LinkageTerms,
  after: LinkageTerms,
): Array<[string, keyof TermsChangeSummary | "any", RegExp]> {
  const escaped = (value: string) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found: Array<[string, keyof TermsChangeSummary | "any", RegExp]> = [];
  const excluded = ({ constraints }: LinkageField) => {
    const { exclude = [] } = constraints ?? {};
    const named = exclude.map((value) => `"${value}"`).join(", ");
    return exclude.length === 0
      ? ""
      : `.* excluded value${exclude.length === 1 ? "" : "s"} ${escaped(named)}\\.`;
  };
  const pairs = (from: LinkageTerms, to: LinkageTerms) =>
    from.linkageFields.map((field) => ({
      field,
      now: to.linkageFields.find(
        ({ name, type }) => name === field.name && type === field.type,
      ),
    }));
  for (const { field, now } of pairs(after, before))
    if (now === undefined)
      found.push([
        `field ${field.name}`,
        "added",
        new RegExp(
          `^(Matching now (uses|checks for records without)|The terms now list) ${escaped(wordsFor(field))}(?!\\w)${excluded(field)}`,
        ),
      ]);
  const leads: Record<string, string> = {
    allowedCharacters: "The allowed characters for",
    affixesAllowed: "The rule on titles and suffixes in",
    validOnly: "The rule on valid values of",
    exclude: "The excluded values for",
  };
  for (const { field, now } of pairs(before, after)) {
    if (now === undefined) {
      found.push([
        `field ${field.name}`,
        "removed",
        new RegExp(
          `^(Matching no longer (uses|checks for records without)|The terms no longer list) ${escaped(wordsFor(field))}(?!\\w)${excluded(field)}`,
        ),
      ]);
      continue;
    }
    const [was, is] = [field.constraints ?? {}, now.constraints ?? {}].map(
      (rules) => rules as Record<string, unknown>,
    );
    for (const [member, lead] of Object.entries(leads))
      if (text(was[member]) !== text(is[member]))
        found.push([
          `${member} of ${field.name}`,
          "changed",
          new RegExp(`^${lead} ${escaped(wordsFor(field))}(?!\\w)`),
        ]);
    if (text(field.constraints) !== text(now.constraints))
      found.push([
        `constraints of ${field.name}`,
        "changed",
        new RegExp(escaped(wordsFor(field))),
      ]);
  }
  for (const key of after.linkageKeys)
    if (!before.linkageKeys.some(({ name }) => name === key.name))
      found.push([
        `key ${key.name}`,
        "any",
        new RegExp(`(^Linkage key|is now called) "${key.name}"`),
      ]);
  for (const key of before.linkageKeys) {
    const now = after.linkageKeys.find(({ name }) => name === key.name);
    if (now === undefined)
      found.push([
        `key ${key.name}`,
        "any",
        new RegExp(
          `^(Linkage key "${key.name}":|The linkage key "${key.name}" is now called)`,
        ),
      ]);
    else if (text(key) !== text(now))
      found.push([
        `key ${key.name}`,
        "changed",
        new RegExp(
          effectOf(key) === effectOf(now)
            ? `^The linkage key "${key.name}" (is written differently, with the same effect\\.$|changes\\.)`
            : `^The linkage key "${key.name}" changes\\. Before: .+\\. After: .+`,
        ),
      ]);
  }
  const names = (terms: LinkageTerms) =>
    terms.linkageKeys.map(({ name }) => name);
  if (
    text([...names(before)].sort()) === text([...names(after)].sort()) &&
    text(names(before)) !== text(names(after))
  )
    found.push(["key order", "changed", /^The order of the linkage keys/]);
  const fieldNames = (terms: LinkageTerms) =>
    terms.linkageFields.map(({ name }) => name);
  if (
    text([...fieldNames(before)].sort()) ===
      text([...fieldNames(after)].sort()) &&
    text(fieldNames(before)) !== text(fieldNames(after))
  )
    found.push(["field order", "other", FIELD_ORDER]);
  const members: Array<
    [keyof LinkageTerms, keyof TermsChangeSummary | "any", RegExp]
  > = [
    ["algorithm", "other", /^The matching method changes/],
    ["linkageStrategy", "other", /^How keys are tried/],
    ["date", "other", /^The date of the terms changes/],
    ["deduplicate", "other", /^Your duplicate setting changes/],
    ["identity", "other", /^Your name in the terms changes/],
    ["version", "other", /^The version number in the terms changes/],
    ["legalAgreement", "other", /^The legal agreement/],
    ["output", "results", /^Before: (You|Only).*After: (You|Only)/],
    ["linkageFields", "any", /./],
    ["payload", "any", /columns?\b/],
  ];
  for (const [member, part, line] of members)
    if (text(before[member]) !== text(after[member]))
      found.push([member, part, line]);
  for (const [direction, part] of [
    ["send", "sent"],
    ["receive", "received"],
  ] as const) {
    const was = before.payload?.[direction];
    const is = after.payload?.[direction];
    if (text(was) !== text(is)) found.push([direction, part, /columns?\b/]);
    for (const [from, to] of [
      [was, is],
      [is, was],
    ])
      for (const { name, description } of from ?? [])
        if (!(to ?? []).some((column) => column.name === name))
          found.push([
            `${direction} ${name}`,
            part,
            new RegExp(
              `: [^.]*"${name}"` +
                (description === undefined
                  ? "(?! \\()"
                  : ` \\(described as "${description}"\\)`),
            ),
          ]);
  }
  return found;
}

test("every difference between two sets of terms is said, and none is made up", () => {
  const missed: Array<string> = [];
  let compared = 0;
  let differing = 0;
  let turned = 0;
  let retypedAlone = 0;
  let reordered = 0;
  let mismatched = 0;
  for (let seed = 0; seed < 8000; seed++) {
    const pair = pairFrom(seed);
    if (pair === undefined) continue;
    compared += 1;
    const [before, after, metadata] = pair;
    const summary = summaryOf(before, after, metadata);
    const sent = [
      sentUnder(before, metadata),
      sentUnder(after, metadata),
    ] as const;
    if (text(sent[0]) !== text(sent[1])) turned += 1;
    for (const fault of sendingFaults(summary.sent, ...sent))
      missed.push(`${seed}: sent: ${fault}`);
    const all = lines(summary);
    const differs = text(before) !== text(after);
    if (differs) differing += 1;
    // What a run starts or stops sending follows from terms that differ.
    const said = all.some((line) => !STANDING.test(line));
    if (summary.differs !== differs || (said && !differs))
      missed.push(`${seed}: differs is ${String(summary.differs)}`);
    const { mismatches, unsaid } = mismatchesUnsaid(
      summary.sent,
      after,
      sent[1],
    );
    mismatched += mismatches;
    for (const name of unsaid) missed.push(`${seed}: mismatch of ${name}`);
    for (const [what, part, line] of expectedOf(before, after))
      if (
        !(part === "any" ? all : (summary[part] as Array<string>)).some(
          (said) => line.test(said),
        )
      )
        missed.push(`${seed}: ${what} is not in ${part}`);
    const orderSaid = all.some((said) => FIELD_ORDER.test(said));
    if (orderSaid) reordered += 1;
    const [namesBefore, namesAfter] = [before, after].map(({ linkageFields }) =>
      text(linkageFields.map(({ name }) => name)),
    );
    if (namesBefore === namesAfter) {
      if (orderSaid) missed.push(`${seed}: an order of fields that stays`);
      const types = ({ linkageFields }: LinkageTerms) =>
        text(linkageFields.map(({ type }) => type));
      if (types(before) !== types(after)) retypedAlone += 1;
    }
    const vague = all.find(
      (said) => CANNOT_SHOW.test(said) || said.includes("Part of this is"),
    );
    if (vague !== undefined) missed.push(`${seed}: ${vague}`);
  }
  expect(missed).toEqual([]);
  expect(compared).toBeGreaterThan(500);
  expect(differing).toBeGreaterThan(400);
  expect(turned).toBeGreaterThan(50);
  expect(retypedAlone).toBeGreaterThan(50);
  expect(reordered).toBeGreaterThan(50);
  expect(mismatched).toBeGreaterThan(50);
});
