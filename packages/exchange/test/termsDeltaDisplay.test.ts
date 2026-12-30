import { describe, expect, test } from "vitest";

import {
  compareTerms,
  partnerRefusedTermKinds,
  termsAdoptingPartnerTerms,
  termsDeltaIsEmpty,
} from "../src/linkageTermsNegotiation.ts";
import { termsDeltaSections } from "../src/termsDeltaDisplay.ts";

import type {
  LinkageTerms,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { TermsDelta } from "../src/linkageTermsNegotiation.ts";
import type { TermsDeltaSection } from "../src/termsDeltaDisplay.ts";

const NO_CHANGE: TermsDelta = {
  received: undefined,
  sent: undefined,
  partnerDeduplicate: undefined,
  otherTerms: [],
};

describe("termsDeltaSections", () => {
  test("a delta that differs in nothing has no section", () => {
    expect(termsDeltaSections(NO_CHANGE)).toEqual([]);
  });

  test("shows each part that differs, received columns first and other terms last", () => {
    const sections = termsDeltaSections({
      received: { added: ["county"], removed: ["notes"] },
      sent: { added: ["zip"], removed: [] },
      partnerDeduplicate: { expected: false, presented: true },
      otherTerms: ["algorithm mismatch: local psi, partner psi-c"],
    });
    expect(sections).toEqual([
      {
        kind: "columns",
        label: "columns your partner sends you that your terms do not list",
        columns: ["county"],
      },
      {
        kind: "columns",
        label: "columns your partner does not send you",
        columns: ["notes"],
      },
      {
        kind: "columns",
        label:
          "columns you send that your partner's terms do not list (your partner decides on these)",
        columns: ["zip"],
      },
      {
        kind: "partnerDeduplicate",
        label: "your partner's deduplicate",
        value: "true (you expect false)",
      },
      {
        kind: "otherTerms",
        label: "other terms that differ",
        differences: ["algorithm mismatch: local psi, partner psi-c"],
      },
    ]);
  });

  test("keeps the partner's names raw, for the display sink to escape", () => {
    const [section] = termsDeltaSections({
      ...NO_CHANGE,
      received: { added: ["a\u202eb"], removed: [] },
    });
    expect(section).toMatchObject({ columns: ["a\u202eb"] });
  });
});

const baseTerms: LinkageTerms = {
  version: "1.0.0",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  deduplicate: false,
  output: { expectsOutput: true, shareWithPartner: true },
  linkageFields: [{ name: "firstName", type: "first_name" }],
  linkageKeys: [{ name: "firstName", elements: [{ field: "firstName" }] }],
};

const columns = (...names: string[]) => names.map((name) => ({ name }));
const withPayload = (payload: Payload): LinkageTerms => ({
  ...baseTerms,
  payload,
});
const namesOf = (list: ReadonlyArray<{ name: string }> | undefined) =>
  (list ?? []).map(({ name }) => name);

const ASKED_FOR_NOT_SENT =
  "columns your partner asks for that you do not send (your partner decides on these)";
const SENT_UNLISTED =
  "columns you send that your partner's terms do not list (your partner decides on these)";
const SENT_TO_YOU_UNLISTED =
  "columns your partner sends you that your terms do not list";
const NOT_SENT_TO_YOU = "columns your partner does not send you";

const columnSection = (
  sections: TermsDeltaSection[],
  label: string,
): string[] | undefined => {
  const section = sections.find((s) => s.label === label);
  return section?.kind === "columns" ? section.columns : undefined;
};

describe("termsDeltaSections against adopting the partner's terms", () => {
  const sectionsFor = (local: LinkageTerms, partner: LinkageTerms) =>
    termsDeltaSections(compareTerms(local, partner).delta);

  const expectLabelsMatchAdoption = (
    local: LinkageTerms,
    partner: LinkageTerms,
  ) => {
    const sections = sectionsFor(local, partner);
    const adopted = termsAdoptingPartnerTerms(local, partner);
    expect(adopted).toBeDefined();
    const before = {
      send: namesOf(local.payload?.send),
      receive: namesOf(local.payload?.receive),
    };
    const after = {
      send: namesOf(adopted?.payload?.send),
      receive: namesOf(adopted?.payload?.receive),
    };
    const gained = (from: string[], to: string[]) =>
      to.filter((name) => !from.includes(name));
    const nonEmpty = (names: string[]) =>
      names.length > 0 ? names : undefined;
    expect(columnSection(sections, ASKED_FOR_NOT_SENT)).toEqual(
      nonEmpty(gained(before.send, after.send)),
    );
    expect(columnSection(sections, SENT_UNLISTED)).toEqual(
      nonEmpty(gained(after.send, before.send)),
    );
    expect(columnSection(sections, SENT_TO_YOU_UNLISTED)).toEqual(
      nonEmpty(gained(before.receive, after.receive)),
    );
    expect(columnSection(sections, NOT_SENT_TO_YOU)).toEqual(
      nonEmpty(gained(after.receive, before.receive)),
    );
  };

  test("a column only the partner's terms receive is one it asks for", () => {
    const local = withPayload({ send: columns("a") });
    const partner = withPayload({ receive: columns("a", "x") });
    expect(sectionsFor(local, partner)).toEqual([
      { kind: "columns", label: ASKED_FOR_NOT_SENT, columns: ["x"] },
    ]);
    expectLabelsMatchAdoption(local, partner);
  });

  test("a column the partner's terms do not receive is one this party sends beyond them", () => {
    const local = withPayload({ send: columns("a") });
    const partner = withPayload({ receive: [] });
    expect(sectionsFor(local, partner)).toEqual([
      { kind: "columns", label: SENT_UNLISTED, columns: ["a"] },
    ]);
    expectLabelsMatchAdoption(local, partner);
  });

  test("a partner stating a send list and no receive list shows no send section", () => {
    const local = withPayload({
      send: columns("a", "b"),
      receive: columns("x"),
    });
    const partner = withPayload({ send: columns("x") });
    expect(sectionsFor(local, partner)).toEqual([]);
    expectLabelsMatchAdoption(local, partner);
  });

  test("adopting a partner stating no receive list keeps this party's send list", () => {
    const local = withPayload({
      send: columns("a", "b"),
      receive: columns("x"),
    });
    const partner = withPayload({ send: columns("x") });
    expect(
      namesOf(termsAdoptingPartnerTerms(local, partner)?.payload?.send),
    ).toEqual(["a", "b"]);
  });

  test("adopting a partner that expects no output drops this party's send list", () => {
    const local = withPayload({
      send: columns("a", "b"),
      receive: columns("x"),
    });
    const partner: LinkageTerms = {
      ...withPayload({ send: columns("x") }),
      output: { expectsOutput: false, shareWithPartner: true },
    };
    const adopted = termsAdoptingPartnerTerms(local, partner);
    expect(adopted?.output.shareWithPartner).toBe(false);
    expect(namesOf(adopted?.payload?.send)).toEqual([]);
    expect(sectionsFor(local, partner)).toEqual([
      {
        kind: "otherTerms",
        label: "other terms that differ",
        differences: [
          "output mismatch: you will share output with your partner, but your partner does not expect output",
        ],
      },
    ]);
  });

  test("a partner stating no receive list against no send list shows no send section", () => {
    const local = withPayload({ receive: columns("x") });
    const partner = withPayload({ send: columns("x") });
    expect(sectionsFor(local, partner)).toEqual([]);
    expectLabelsMatchAdoption(local, partner);
  });

  test("a column only the partner's terms send is one this party's do not list", () => {
    const local = withPayload({ receive: columns("a") });
    const partner = withPayload({ send: columns("a", "x") });
    expect(sectionsFor(local, partner)).toEqual([
      { kind: "columns", label: SENT_TO_YOU_UNLISTED, columns: ["x"] },
    ]);
    expectLabelsMatchAdoption(local, partner);
  });

  test("a column the partner's terms do not send is one it does not send this party", () => {
    const local = withPayload({ receive: columns("a", "x") });
    const partner = withPayload({ send: columns("a") });
    expect(sectionsFor(local, partner)).toEqual([
      { kind: "columns", label: NOT_SENT_TO_YOU, columns: ["x"] },
    ]);
    expectLabelsMatchAdoption(local, partner);
  });

  test("both directions differing at once each read as adopting does", () => {
    const local = withPayload({
      send: columns("a", "b"),
      receive: columns("c", "d"),
    });
    const partner = withPayload({
      send: columns("c", "e"),
      receive: columns("a", "f"),
    });
    expect(sectionsFor(local, partner)).toEqual([
      { kind: "columns", label: SENT_TO_YOU_UNLISTED, columns: ["e"] },
      { kind: "columns", label: NOT_SENT_TO_YOU, columns: ["d"] },
      { kind: "columns", label: ASKED_FOR_NOT_SENT, columns: ["f"] },
      { kind: "columns", label: SENT_UNLISTED, columns: ["b"] },
    ]);
    expectLabelsMatchAdoption(local, partner);
  });
});

describe("termsDeltaSections for terms other than payload columns", () => {
  test("the partner's deduplicate shows the value its terms state beside the value held to", () => {
    const sections = termsDeltaSections(
      compareTerms(
        baseTerms,
        { ...baseTerms, deduplicate: true },
        {
          partnerDeduplicate: false,
        },
      ).delta,
    );
    expect(sections).toEqual([
      {
        kind: "partnerDeduplicate",
        label: "your partner's deduplicate",
        value: "true (you expect false)",
      },
    ]);
  });

  test("a partner's deduplicate that is on is stated where this party holds it to no value, and only there", () => {
    const partnerDeduplicates = { ...baseTerms, deduplicate: true };
    const { delta } = compareTerms(baseTerms, partnerDeduplicates);
    expect(termsDeltaIsEmpty(delta)).toBe(true);
    expect(termsDeltaSections(delta)).toEqual([
      {
        kind: "partnerDeduplicate",
        label: "your partner's duplicate matches",
        value: "several of your partner's records can match one of yours",
      },
    ]);
    for (const alike of [
      compareTerms({ ...baseTerms, deduplicate: true }, baseTerms),
      compareTerms(baseTerms, partnerDeduplicates, {
        partnerDeduplicate: true,
      }),
    ])
      expect(termsDeltaSections(alike.delta)).toEqual([]);
  });

  test("field, key-transform and output differences are reported without a direction", () => {
    const partner: LinkageTerms = {
      ...baseTerms,
      linkageFields: [
        {
          name: "firstName",
          type: "first_name",
          constraints: { allowedCharacters: "[A-Z]" },
        },
      ],
      linkageKeys: [
        {
          name: "firstName",
          elements: [
            {
              field: "firstName",
              transform: [
                { function: "phonetic", params: { algorithm: "soundex" } },
              ],
            },
          ],
        },
      ],
      output: { expectsOutput: true, shareWithPartner: false },
    };
    const [section] = termsDeltaSections(
      compareTerms(baseTerms, partner).delta,
    );
    expect(section).toMatchObject({ kind: "otherTerms" });
    const differences =
      section?.kind === "otherTerms" ? section.differences : [];
    expect(differences).toEqual([
      "output mismatch: you expect output, but your partner will not share it",
      expect.stringMatching(/^linkage fields do not match.*differently/),
      expect.stringMatching(/^linkage keys do not match.*differently/),
    ]);
  });
});

describe("partnerRefusedTermKinds", () => {
  const difference = { kind: "linkage-strategy", message: "m" } as const;
  const alike = {
    delta: NO_CHANGE,
    warnings: [],
    receivedMessage: undefined,
    sentMessage: undefined,
    partnerDeduplicateMessage: undefined,
    otherTermDifferences: [],
  };

  test("names every other term once, then the columns this party sends", () => {
    expect(
      partnerRefusedTermKinds({
        ...alike,
        sentMessage: "payload mismatch",
        otherTermDifferences: [difference, difference],
      }),
    ).toEqual(["linkage-strategy", "payload"]);
  });

  test("names the deduplicate where this party's comparison finds nothing the partner can have refused", () => {
    expect(partnerRefusedTermKinds(alike)).toEqual(["deduplicate"]);
    expect(
      partnerRefusedTermKinds({
        ...alike,
        receivedMessage: "payload mismatch",
      }),
    ).toEqual(["deduplicate"]);
  });
});
