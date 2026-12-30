import { Readable } from "node:stream";

import { describe, expect, test } from "vitest";

import {
  defaultStepsForType,
  getDefaultStandardization,
} from "@alcove/standardization/builtInStandardization";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { safeParseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { validateStandardizationAgainstTerms } from "@alcove/standardization/linkageSatisfiability";

import {
  addElement,
  addKey,
  buildAdvancedTerms,
  draftFromTerms,
  draftWithKeyEnabled,
  inviterExchangeDataSpec,
  removeAllKeys,
  removeElement,
  removeKey,
  seedAdvancedInvite,
  setDraftMetadata,
  updateElementAt,
  updateKeyAt,
  validateAdvancedInvite,
} from "../../../src/psi/authoring/advancedInvite.js";
import { generateInvitation } from "../../../src/psi/invitation.js";
import { setColumnTypeForMatching } from "../../../src/psi/metadataEditing.js";

import type { CSVRow } from "@alcove/csv/file";
import type { LinkageKeyElement } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { AdvancedInviteDraft } from "../../../src/psi/authoring/advancedInvite.js";
import type { InvitationLocation } from "../../../src/psi/invitation.js";

const ALL_COLUMNS = ["ssn", "ssn4", "first_name", "last_name", "dob"];
const ALL_COLUMNS_CSV =
  "ssn,ssn4,first_name,last_name,dob\n123456789,6789,Alice,Smith,1990-01-02\n";
const location: InvitationLocation = {
  origin: "https://example.org:8443",
  signaling: {
    host: "example.org",
    port: 8443,
    path: "/api/",
    secure: true,
  },
};
function csvStream(content: string = ALL_COLUMNS_CSV): Readable {
  return Readable.from(content);
}

describe("every authored setting reaches the built terms", () => {
  // Nothing an editor control can author is silently dropped or refused on the
  // way through.
  test("buildAdvancedTerms writes fuzzy, the algorithm and deduplicate through", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    const authored: AdvancedInviteDraft = {
      ...draft,
      algorithm: "psi-c",
      deduplicate: true,
      keys: draft.keys.map((entry, i) =>
        i === 0
          ? {
              ...entry,
              key: {
                ...entry.key,
                elements: entry.key.elements.map((el, j): LinkageKeyElement =>
                  j === 0
                    ? { ...el, generateFuzzyComparisons: "edit_distances" }
                    : el,
                ),
              },
            }
          : entry,
      ),
    };
    const terms = buildAdvancedTerms(authored);
    expect(terms.algorithm).toBe("psi-c");
    expect(terms.deduplicate).toBe(true);
    expect(terms.linkageKeys[0].elements[0].generateFuzzyComparisons).toBe(
      "edit_distances",
    );
  });

  test("an imported document keeps the fuzzy expansion and the deduplicate term", () => {
    const { draft, seed } = seedAdvancedInvite("Org", ALL_COLUMNS);
    const document = buildAdvancedTerms({
      ...draft,
      deduplicate: true,
      keys: draft.keys.map((entry, i) =>
        i === 0
          ? {
              ...entry,
              key: {
                ...entry.key,
                elements: entry.key.elements.map((el, j): LinkageKeyElement =>
                  j === 0
                    ? { ...el, generateFuzzyComparisons: "transpositions" }
                    : el,
                ),
              },
            }
          : entry,
      ),
    });
    // The import door turns away a document holding a constraint the editor
    // cannot represent, not one declaring either of these terms, so a rebuild of
    // the loaded draft re-emits both.
    const rebuilt = buildAdvancedTerms(draftFromTerms(document, seed));
    expect(rebuilt.deduplicate).toBe(true);
    expect(rebuilt.linkageKeys[0].elements[0].generateFuzzyComparisons).toBe(
      "transpositions",
    );
  });
});

describe("expert authoring round-trips", () => {
  test("a key authored element-by-element decodes back equal through generateInvitation", async () => {
    const { draft } = seedAdvancedInvite("County Health Dept", ALL_COLUMNS);
    // Author one key from scratch: two elements referencing declared fields, a
    // substring transform, and a swap matching them in either order. The swapped
    // pair holds ONE transform across both positions, which is what the terms
    // admit -- both parties sort the pair after each position's transforms, so
    // a pair whose transforms differ is refused.
    const initial = [
      { function: "substring", params: { start: 1, length: 1 } },
    ];
    let d: AdvancedInviteDraft = { ...draft, keys: [] };
    d = addKey(d, "first_name");
    d = addElement(d, 0, "last_name");
    d = updateElementAt(d, 0, 0, (el) => ({ ...el, transform: initial }));
    d = updateElementAt(d, 0, 1, (el) => ({ ...el, transform: initial }));
    d = updateKeyAt(d, 0, (key) => ({
      ...key,
      swap: ["first_name", "last_name"],
    }));

    const authored = buildAdvancedTerms(d);
    // It is valid and satisfiable so generateInvitation accepts it.
    expect(safeParseLinkageTerms(authored).success).toBe(true);

    const { encoded } = await generateInvitation({
      allowedRelays: undefined,
      inviterName: d.identity,
      file: csvStream(),
      location,
      linkageTerms: authored,
      metadata: d.metadata,
    });
    const token = await decodeInvitation(encoded);
    // The authored fields, the element transform, and the swap survive the encode
    // and decode byte-for-byte -- the cross-party contract is exactly what was
    // authored, with the send the mint states from metadata that discloses no
    // column.
    expect(authored.payload).toBeUndefined();
    expect(token.linkageTerms).toStrictEqual({
      ...authored,
      payload: { send: [] },
    });
  });

  test("removing a swapped element prunes the now-orphaned swap", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    let d: AdvancedInviteDraft = { ...draft, keys: [] };
    d = addKey(d, "first_name");
    d = addElement(d, 0, "last_name");
    d = updateKeyAt(d, 0, (key) => ({
      ...key,
      swap: ["first_name", "last_name"],
    }));
    expect(d.keys[0].key.swap).toEqual(["first_name", "last_name"]);
    // Removing last_name orphans its swap target, so the swap is pruned rather
    // than left dangling to block Generate.
    d = removeElement(d, 0, 1);
    expect(d.keys[0].key.swap).toBeUndefined();
  });

  test("re-pointing a swapped element's field prunes the now-orphaned swap", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    let d: AdvancedInviteDraft = { ...draft, keys: [] };
    d = addKey(d, "first_name");
    d = addElement(d, 0, "last_name");
    d = updateKeyAt(d, 0, (key) => ({
      ...key,
      swap: ["first_name", "last_name"],
    }));
    // Changing element 0's field from first_name to ssn changes its identifier,
    // orphaning the "first_name" swap target.
    d = updateElementAt(d, 0, 0, (el) => ({ ...el, field: "ssn" }));
    expect(d.keys[0].key.swap).toBeUndefined();
  });

  test("removeAllKeys empties the key list and leaves the rest of the draft", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    expect(draft.keys.length).toBeGreaterThan(1);
    const emptied = removeAllKeys(draft);
    expect(emptied.keys).toEqual([]);
    expect({ ...emptied, keys: draft.keys }).toStrictEqual(draft);
  });

  test("removeKey and the element helpers keep the terms schema-valid", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    // Field references are the declared field names (type-derived, e.g.
    // "date_of_birth"), not the column names ("dob") -- the field-pickers offer
    // exactly these, so an authored element is referentially valid.
    let d = addKey(draft, "ssn");
    d = addElement(d, d.keys.length - 1, "date_of_birth");
    d = removeKey(d, 0);
    expect(safeParseLinkageTerms(buildAdvancedTerms(d)).success).toBe(true);
  });
});

describe("an expert-authored key over a recognized type cleans as its partner does", () => {
  // The expert editor offers a field for every matchable column, including
  // types the guided keys leave off (phone_number, email_address, zip_code)
  // and types no built-in key uses (state, county); the authored-field
  // derivation declares each under the type's own name whether or not the
  // draft cleans it. Without a cleaning pipeline for the column, this party
  // would hash the raw cell while the accepting party hashes the cleaned one,
  // and the key would match nothing.
  const COLUMNS = [
    "first_name",
    "last_name",
    "dob",
    "zip",
    "phone",
    "email",
    "state",
    "county",
  ];
  const ROWS: Array<CSVRow> = [
    {
      first_name: "Ada",
      last_name: "Lovelace",
      dob: "12/10/1985",
      zip: "20001-1234",
      phone: "(202) 555-0143",
      email: "  Ada@Example.ORG  ",
      state: "Maryland",
      county: "Miami-Dade County",
    },
  ];

  /** A compound key over last name and `field`, authored through the expert
   * editor's own operations on a draft holding no keys -- the "Add a key" button
   * followed by "Add an element", with the field picked from the declared list. */
  function expertKeyed(field: string): AdvancedInviteDraft {
    const { draft } = seedAdvancedInvite("Inviter", COLUMNS, ROWS);
    return addElement(addKey({ ...draft, keys: [] }, "last_name"), 0, field);
  }

  /** What each party's own preparation produces for `field` from the same row: the
   * inviter through the standardization it authored, the acceptor through the one
   * it derives from the terms alone (it holds none of its own). */
  function cleanedByBothParties(
    draft: AdvancedInviteDraft,
    field: string,
  ): [unknown, unknown] {
    const terms = buildAdvancedTerms(draft);
    const inviter = prepareForExchange(
      inviterExchangeDataSpec(terms, {
        metadata: draft.metadata,
        standardization: draft.standardization,
      }),
      "Inviter",
      ROWS,
      COLUMNS,
    );
    const acceptor = prepareForExchange(
      { linkageTerms: deriveAcceptedLinkageTerms(terms, "Acceptor") },
      "Acceptor",
      ROWS,
      COLUMNS,
    );
    return [
      inviter.dataset.getField(field)?.get(0),
      acceptor.dataset.getField(field)?.get(0),
    ];
  }

  test.each([
    ["zip_code", "20001-1234", "20001"],
    ["phone_number", "(202) 555-0143", "2025550143"],
    ["email_address", "  Ada@Example.ORG  ", "ada@example.org"],
    ["state", "Maryland", "MD"],
    ["county", "Miami-Dade County", "MIAMI DADE"],
  ])("%s matches cleaned on both sides, not raw", (field, raw, cleaned) => {
    const draft = expertKeyed(field);
    const [inviterValue, acceptorValue] = cleanedByBothParties(draft, field);
    expect(inviterValue).toEqual([cleaned]);
    expect(acceptorValue).toEqual(inviterValue);
    // The assumption: the two would have disagreed. The raw cell is not the
    // cleaned value, so a party matching on it matches nothing the other offers.
    expect(cleaned).not.toEqual(raw);
  });

  test.each(["state", "county"])(
    "the built-in key and an added key over %s hold the cleaning the accepting party derives",
    (field) => {
      const { draft } = seedAdvancedInvite("Inviter", COLUMNS, ROWS);
      for (const keyed of [draft, addKey(draft, field), expertKeyed(field)]) {
        const terms = buildAdvancedTerms(keyed);
        const stepsFor = (standardization: Standardization) =>
          standardization.find((t) => t.output === field)?.steps;
        const acceptorSteps = stepsFor(
          getDefaultStandardization(
            keyed.metadata,
            deriveAcceptedLinkageTerms(terms, "Acceptor"),
          ),
        );
        expect(acceptorSteps).toBeDefined();
        expect(stepsFor(keyed.standardization)).toEqual(acceptorSteps);
      }
    },
  );

  test("the authored key generates and mints holding its cleaning", async () => {
    const { seed } = seedAdvancedInvite("Inviter", COLUMNS, ROWS);
    const draft = expertKeyed("zip_code");
    const terms = buildAdvancedTerms(draft);
    expect(safeParseLinkageTerms(terms).success).toBe(true);
    expect(
      validateAdvancedInvite(draft, seed, new Date("2026-06-20T00:00:00.000Z"))
        .errors,
    ).toEqual({});

    const minted = await generateInvitation({
      allowedRelays: undefined,
      inviterName: draft.identity,
      profiledColumns: COLUMNS,
      location,
      lifetimeSeconds: draft.lifetimeSeconds,
      linkageTerms: terms,
      metadata: draft.metadata,
      standardization: draft.standardization,
    });
    // The mint reconciles the cleaning to the terms it embeds, so what an
    // invitation hands its keeper holds the pipeline rather than dropping it.
    expect(
      validateStandardizationAgainstTerms(
        minted.standardization ?? [],
        minted.linkageTerms,
      ),
    ).toEqual([]);
    const mintedZip = minted.standardization?.find(
      (t) => t.output === "zip_code",
    );
    expect(mintedZip?.input).toBe("zip");
    expect(mintedZip?.steps?.length).toBeGreaterThan(0);
  });

  test("keying a type a guided key already turned on adds no second pipeline", () => {
    // The guided checkbox binds the same type-named field this key references, so
    // the expert edit must find the cleaning already there and leave it -- including
    // any steps the operator edited into it -- rather than appending a duplicate
    // output the built terms could not declare twice.
    const { draft } = seedAdvancedInvite("Inviter", COLUMNS, ROWS);
    const offered = draft.keys.findIndex((entry) =>
      entry.key.elements.some((element) => element.field === "zip_code"),
    );
    expect(offered).toBeGreaterThan(-1);
    const on = draftWithKeyEnabled(draft, offered, true);
    const edited: AdvancedInviteDraft = {
      ...on,
      standardization: on.standardization.map((transformation) =>
        transformation.output === "zip_code"
          ? { ...transformation, steps: [{ function: "trim_whitespace" }] }
          : transformation,
      ),
    };

    const keyed = addElement(
      addKey(edited, "last_name"),
      edited.keys.length,
      "zip_code",
    );
    const zip = keyed.standardization.filter((t) => t.output === "zip_code");
    expect(zip).toHaveLength(1);
    expect(zip[0].steps).toEqual([{ function: "trim_whitespace" }]);
  });
});

describe("addElement keeps element identifiers unique within a key", () => {
  test("a second element of the same field gets a distinct alias, not a colliding identifier", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    // A fresh key holds one element of the first declared field, and the picker
    // defaults the next element to that same field -- both would take the bare
    // "first_name" identifier, so addElement aliases the second to tell them apart.
    let d: AdvancedInviteDraft = { ...draft, keys: [] };
    d = addKey(d, "first_name");
    d = addElement(d, 0, "first_name");

    const elements = d.keys[0].key.elements;
    expect(elements).toHaveLength(2);
    expect(elements[0]).toEqual({ field: "first_name" });
    expect(elements[1].field).toBe("first_name");
    expect(elements[1].name).toBe("first_name_2");

    // The identifiers (`name ?? field`) the schema requires unique -- and the values
    // the swap control offers -- contain no duplicate, so no Select is ever fed a
    // colliding option set.
    const ids = elements.map((el) => el.name ?? el.field);
    expect(new Set(ids).size).toBe(ids.length);
    // The built terms are schema-valid: the duplicate-identifier refine passes.
    expect(safeParseLinkageTerms(buildAdvancedTerms(d)).success).toBe(true);
  });

  test("a second element of a different field needs no alias", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    let d: AdvancedInviteDraft = { ...draft, keys: [] };
    d = addKey(d, "first_name");
    d = addElement(d, 0, "last_name");
    // No identifier collision, so the element stays a bare field reference with no
    // spurious alias (the round-trip and swap tests above rely on this shape).
    expect(d.keys[0].key.elements[1]).toEqual({ field: "last_name" });
  });

  test("the alias steps past an existing alias that already holds the next name", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    let d: AdvancedInviteDraft = { ...draft, keys: [] };
    d = addKey(d, "first_name");
    // Two existing elements: the bare field ("first_name") and one already aliased
    // "first_name_2". The next first_name element collides with the bare field AND
    // its first candidate alias is taken, so it must step to "first_name_3".
    d = updateKeyAt(d, 0, (key) => ({
      ...key,
      elements: [
        { field: "first_name" },
        { field: "first_name", name: "first_name_2" },
      ],
    }));
    d = addElement(d, 0, "first_name");
    expect(d.keys[0].key.elements[2].name).toBe("first_name_3");
    const ids = d.keys[0].key.elements.map((el) => el.name ?? el.field);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("two elements sharing an identifier are schema-invalid, so the alias is required", () => {
    const { draft } = seedAdvancedInvite("Org", ALL_COLUMNS);
    let d: AdvancedInviteDraft = { ...draft, keys: [] };
    d = addKey(d, "first_name");
    // Force the collision addElement avoids: a second bare first_name element.
    d = updateKeyAt(d, 0, (key) => ({
      ...key,
      elements: [...key.elements, { field: "first_name" }],
    }));
    expect(safeParseLinkageTerms(buildAdvancedTerms(d)).success).toBe(false);
  });
});

describe("a key over a street number cleans as its partner does", () => {
  // The inviter's house_number column is inferred; the acceptor holds the whole
  // address line, typed street_number by its operator. Both clean to the number.
  const INVITER_COLUMNS = ["first_name", "last_name", "dob", "house_number"];
  const INVITER_ROWS: Array<CSVRow> = [
    {
      first_name: "Ada",
      last_name: "Lovelace",
      dob: "12/10/1985",
      house_number: "0042",
    },
  ];
  const ACCEPTOR_COLUMNS = ["first_name", "last_name", "dob", "address"];
  const ACCEPTOR_ROWS: Array<CSVRow> = [
    {
      first_name: "Ada",
      last_name: "Lovelace",
      dob: "12/10/1985",
      address: "42-B Main St Apt 4",
    },
  ];

  function seededDraft(): AdvancedInviteDraft {
    return seedAdvancedInvite("Inviter", INVITER_COLUMNS, INVITER_ROWS).draft;
  }

  function keyedDrafts(): Array<AdvancedInviteDraft> {
    const draft = seededDraft();
    return [
      addKey(draft, "street_number"),
      addElement(
        addKey({ ...draft, keys: [] }, "last_name"),
        0,
        "street_number",
      ),
    ];
  }

  test("the draft holds no street number cleaning until a key uses the field", () => {
    const cleaned = seededDraft().standardization.map((t) => t.output);
    expect(cleaned).not.toContain("street_number");
  });

  test("the inviter's cleaning is the pipeline the accepting party derives", () => {
    for (const keyed of keyedDrafts()) {
      const terms = buildAdvancedTerms(keyed);
      const stepsFor = (standardization: Standardization) =>
        standardization.find((t) => t.output === "street_number")?.steps;
      const acceptorSteps = stepsFor(
        getDefaultStandardization(
          keyed.metadata,
          deriveAcceptedLinkageTerms(terms, "Acceptor"),
        ),
      );
      expect(acceptorSteps).toBeDefined();
      expect(stepsFor(keyed.standardization)).toEqual(acceptorSteps);
    }
  });

  test("a padded number and an address line match as the same number", () => {
    const acceptorMetadata: Metadata = [
      ...inferMetadata(ACCEPTOR_COLUMNS, []),
      {
        name: "address",
        type: "street_number",
        role: "linkage",
        isPayload: false,
      },
    ];
    for (const keyed of keyedDrafts()) {
      const terms = buildAdvancedTerms(keyed);
      const inviter = prepareForExchange(
        inviterExchangeDataSpec(terms, {
          metadata: keyed.metadata,
          standardization: keyed.standardization,
        }),
        "Inviter",
        INVITER_ROWS,
        INVITER_COLUMNS,
      );
      const acceptor = prepareForExchange(
        {
          metadata: acceptorMetadata,
          linkageTerms: deriveAcceptedLinkageTerms(terms, "Acceptor"),
        },
        "Acceptor",
        ACCEPTOR_ROWS,
        ACCEPTOR_COLUMNS,
      );
      const inviterValue = inviter.dataset.getField("street_number")?.get(0);
      expect(inviterValue).toEqual(["42"]);
      expect(acceptor.dataset.getField("street_number")?.get(0)).toEqual(
        inviterValue,
      );
    }
  });
});

describe("a key over a street name, unit and city cleans as its partner does", () => {
  // The inviter's columns are inferred by name; the acceptor's are typed by its
  // operator. Both write the same address differently.
  const ADDRESS_FIELDS = ["street_name", "unit", "city"] as const;
  const INVITER_COLUMNS = ["last_name", "street_name", "apt", "city"];
  const INVITER_ROWS: Array<CSVRow> = [
    {
      last_name: "Lovelace",
      street_name: "St. Mary's Rd.",
      apt: "#4-B",
      city: "winston-salem",
    },
  ];
  const ACCEPTOR_COLUMNS = ["last_name", "road", "address2", "town"];
  const ACCEPTOR_ROWS: Array<CSVRow> = [
    {
      last_name: "Lovelace",
      road: "ST MARYS RD",
      address2: "4B",
      town: " Winston  Salem ",
    },
  ];

  function keyedDraft(): AdvancedInviteDraft {
    const { draft } = seedAdvancedInvite(
      "Inviter",
      INVITER_COLUMNS,
      INVITER_ROWS,
    );
    let keyed = addKey({ ...draft, keys: [] }, "last_name");
    for (const field of ADDRESS_FIELDS) keyed = addElement(keyed, 0, field);
    return keyed;
  }

  test("the draft holds no cleaning for them until a key uses the fields", () => {
    const { draft } = seedAdvancedInvite(
      "Inviter",
      INVITER_COLUMNS,
      INVITER_ROWS,
    );
    const cleaned = draft.standardization.map((t) => t.output);
    for (const field of ADDRESS_FIELDS) expect(cleaned).not.toContain(field);
  });

  test("the inviter's cleaning is the pipeline the accepting party derives", () => {
    const keyed = keyedDraft();
    const terms = buildAdvancedTerms(keyed);
    expect(safeParseLinkageTerms(terms).success).toBe(true);
    const acceptorStandardization = getDefaultStandardization(
      keyed.metadata,
      deriveAcceptedLinkageTerms(terms, "Acceptor"),
    );
    for (const field of ADDRESS_FIELDS) {
      const stepsFor = (standardization: Standardization) =>
        standardization.find((t) => t.output === field)?.steps;
      expect(stepsFor(acceptorStandardization)).toBeDefined();
      expect(stepsFor(keyed.standardization)).toEqual(
        stepsFor(acceptorStandardization),
      );
    }
  });

  test("differently written addresses match as the same values", () => {
    const keyed = keyedDraft();
    const terms = buildAdvancedTerms(keyed);
    const acceptorMetadata: Metadata = [
      ...inferMetadata(ACCEPTOR_COLUMNS, []),
      { name: "road", type: "street_name", role: "linkage", isPayload: false },
      { name: "address2", type: "unit", role: "linkage", isPayload: false },
      { name: "town", type: "city", role: "linkage", isPayload: false },
    ];
    const inviter = prepareForExchange(
      inviterExchangeDataSpec(terms, {
        metadata: keyed.metadata,
        standardization: keyed.standardization,
      }),
      "Inviter",
      INVITER_ROWS,
      INVITER_COLUMNS,
    );
    const acceptor = prepareForExchange(
      {
        metadata: acceptorMetadata,
        linkageTerms: deriveAcceptedLinkageTerms(terms, "Acceptor"),
      },
      "Acceptor",
      ACCEPTOR_ROWS,
      ACCEPTOR_COLUMNS,
    );
    const valuesOf = (prepared: typeof inviter) =>
      ADDRESS_FIELDS.map((field) => prepared.dataset.getField(field)?.get(0));
    expect(valuesOf(inviter)).toEqual([
      ["ST MARYS RD"],
      ["4B"],
      ["WINSTON SALEM"],
    ]);
    expect(valuesOf(acceptor)).toEqual(valuesOf(inviter));
  });
});

describe("a key over a Common ID cleans as its partner does", () => {
  // Neither party's ID column is inferred: each operator chooses Common ID.
  const INVITER_COLUMNS = ["first_name", "last_name", "dob", "member_number"];
  const INVITER_ROWS: Array<CSVRow> = [
    {
      first_name: "Ada",
      last_name: "Lovelace",
      dob: "12/10/1985",
      member_number: "ab-12 34",
    },
  ];
  const ACCEPTOR_COLUMNS = ["last_name", "program_number"];
  const ACCEPTOR_ROWS: Array<CSVRow> = [
    { last_name: "Lovelace", program_number: "AB1234" },
  ];

  function retypedDraft(): AdvancedInviteDraft {
    const { draft } = seedAdvancedInvite(
      "Inviter",
      INVITER_COLUMNS,
      INVITER_ROWS,
    );
    return setDraftMetadata(
      draft,
      setColumnTypeForMatching(draft.metadata, "member_number", "common_id"),
      INVITER_ROWS,
    );
  }

  function keyedDraft(): AdvancedInviteDraft {
    return addElement(
      addKey({ ...retypedDraft(), keys: [] }, "last_name"),
      0,
      "common_id",
    );
  }

  test("no built-in key uses it, and it has the recommended cleaning", () => {
    const draft = retypedDraft();
    expect(draft.keys.length).toBeGreaterThan(0);
    for (const { key } of draft.keys)
      expect(key.elements.map((element) => element.field)).not.toContain(
        "common_id",
      );
    expect(
      draft.standardization.find((t) => t.output === "common_id")?.steps,
    ).toEqual(defaultStepsForType("common_id"));
  });

  test("the inviter's cleaning is the pipeline the accepting party derives", () => {
    const keyed = keyedDraft();
    const terms = buildAdvancedTerms(keyed);
    expect(safeParseLinkageTerms(terms).success).toBe(true);
    const stepsFor = (standardization: Standardization) =>
      standardization.find((t) => t.output === "common_id")?.steps;
    const acceptorSteps = stepsFor(
      getDefaultStandardization(
        keyed.metadata,
        deriveAcceptedLinkageTerms(terms, "Acceptor"),
      ),
    );
    expect(acceptorSteps).toBeDefined();
    expect(stepsFor(keyed.standardization)).toEqual(acceptorSteps);
  });

  test("IDs written differently match as the same value", () => {
    const keyed = keyedDraft();
    const terms = buildAdvancedTerms(keyed);
    // program_number infers the record identifier, so the acceptor retypes it.
    const acceptorMetadata = setColumnTypeForMatching(
      inferMetadata(ACCEPTOR_COLUMNS, []),
      "program_number",
      "common_id",
    );
    const inviter = prepareForExchange(
      inviterExchangeDataSpec(terms, {
        metadata: keyed.metadata,
        standardization: keyed.standardization,
      }),
      "Inviter",
      INVITER_ROWS,
      INVITER_COLUMNS,
    );
    const acceptor = prepareForExchange(
      {
        metadata: acceptorMetadata,
        linkageTerms: deriveAcceptedLinkageTerms(terms, "Acceptor"),
      },
      "Acceptor",
      ACCEPTOR_ROWS,
      ACCEPTOR_COLUMNS,
    );
    const inviterValue = inviter.dataset.getField("common_id")?.get(0);
    expect(inviterValue).toEqual(["AB1234"]);
    expect(acceptor.dataset.getField("common_id")?.get(0)).toEqual(
      inviterValue,
    );
  });
});
