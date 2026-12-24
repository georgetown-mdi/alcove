import { describe, expect, test } from "vitest";

import {
  assertPayloadSendDisclosed,
  preparePayload,
} from "@alcove/core/payloadExchange";
import {
  inferMetadata,
  inferMetadataForEveryColumn,
  isDisclosedToPartner,
} from "@alcove/linkage-terms/metadata";
import { SEMANTIC_TYPES } from "@alcove/linkage-terms/semanticType";

import {
  SEMANTIC_TYPE_LABELS,
  applyDisclosure,
  disclosedColumnNames,
  disclosureChoicesForType,
  disclosureOf,
  disclosureOptions,
  hasMultipleIdentifiers,
  labelWithinSentence,
  normalizeForEditor,
  payloadSendForMetadata,
  quickInviteDisclosedColumns,
  setColumnDisclosure,
  setColumnType,
  setColumnTypeForMatching,
  withIndefiniteArticle,
} from "../../../src/psi/metadataEditing.js";

import type { ColumnMetadata, Metadata } from "@alcove/linkage-terms/metadata";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";

import type { DisclosureChoice } from "../../../src/psi/metadataEditing.js";

function col(over: Partial<ColumnMetadata> & { name: string }): ColumnMetadata {
  return {
    type: "other",
    role: "payload",
    isPayload: true,
    ...over,
  };
}

describe("disclosure choice <-> {role, isPayload}", () => {
  // The single security-relevant mapping: each choice sets BOTH fields, and only
  // `match-sent`, `identifier-sent` and `payload` send, so disclosedColumnNames
  // (the preparePayload predicate) tracks the control exactly.
  const cases: Array<[DisclosureChoice, ColumnMetadata["role"], boolean]> = [
    ["match", "linkage", false],
    ["match-sent", "linkage", true],
    ["identifier", "identifier", false],
    ["identifier-sent", "identifier", true],
    ["payload", "payload", true],
    ["ignored", "ignored", false],
  ];

  test.each(cases)(
    "applyDisclosure(%s) sets role and isPayload",
    (choice, role, isPayload) => {
      const out = applyDisclosure(col({ name: "x" }), choice);
      expect(out.role).toBe(role);
      expect(out.isPayload).toBe(isPayload);
      expect(isDisclosedToPartner(out)).toBe(isPayload);
    },
  );

  test.each(cases)("disclosureOf inverts applyDisclosure(%s)", (choice) => {
    expect(disclosureOf(applyDisclosure(col({ name: "x" }), choice))).toBe(
      choice,
    );
  });
});

describe("normalizeForEditor seeds the grid's choices", () => {
  test("the grid starts each column sent exactly when a run with no metadata block sends it", () => {
    for (const columns of [
      ["id", "first_name", "notes"],
      ["identifier", "ssn"],
      ["patient_id", "last_name"],
      ["case_id", "id", "dob"],
    ]) {
      const declared = inferMetadata(columns, []);
      const seeded = normalizeForEditor(
        inferMetadataForEveryColumn(columns, []),
      );
      expect(disclosedColumnNames(seeded), columns.join()).toEqual(
        disclosedColumnNames(declared),
      );
    }
  });

  test("an inferred id identifier starts not sent, until it is chosen as sent", () => {
    const normalized = normalizeForEditor(
      inferMetadata(["id", "first_name", "notes"], []),
    );
    const idCol = normalized.find((c) => c.name === "id")!;
    expect(disclosureOf(idCol)).toBe("identifier");
    expect(disclosedColumnNames(normalized)).toEqual([]);
    expect(
      disclosedColumnNames(
        setColumnDisclosure(normalized, "id", "identifier-sent").metadata,
      ),
    ).toEqual(["id"]);
  });

  test("a declared sent identifier stays sent", () => {
    const normalized = normalizeForEditor([
      { name: "id", type: "identifier", role: "identifier", isPayload: true },
    ]);
    expect(disclosedColumnNames(normalized)).toEqual(["id"]);
  });

  test("a role: identifier, is_payload: true column keeps its choice through the grid", () => {
    const loaded: Metadata = [
      col({
        name: "record_id",
        type: "identifier",
        role: "identifier",
        isPayload: true,
      }),
      col({
        name: "first_name",
        type: "first_name",
        role: "linkage",
        isPayload: false,
      }),
    ];
    expect(disclosureOf(loaded[0])).toBe("identifier-sent");
    expect(
      setColumnDisclosure(loaded, "record_id", disclosureOf(loaded[0]))
        .metadata,
    ).toEqual(loaded);
  });

  test("a matching column marked sent stays matched and sent", () => {
    const normalized = normalizeForEditor([
      col({ name: "dob", type: "date_of_birth", role: "linkage" }),
    ]);
    expect(disclosureOf(normalized[0])).toBe("match-sent");
    expect(disclosedColumnNames(normalized)).toEqual(["dob"]);
  });

  test("a column stated ignored and sent is not sent", () => {
    const normalized = normalizeForEditor([
      col({ name: "notes", role: "ignored", isPayload: true }),
    ]);
    expect(normalized[0]?.isPayload).toBe(false);
    expect(disclosedColumnNames(normalized)).toEqual([]);
  });

  test("an unrecognized column the editor lists stays unsent, as a linkage column does", () => {
    const normalized = normalizeForEditor(
      inferMetadataForEveryColumn(["first_name", "notes"], []),
    );
    // `notes` -> other/ignored: listed, not sent. `first_name`: matched, not sent.
    expect(normalized.find((c) => c.name === "notes")?.role).toBe("ignored");
    expect(disclosedColumnNames(normalized)).toEqual([]);
  });

  test("normalization is idempotent (already on the diagonal)", () => {
    const once = normalizeForEditor(inferMetadata(["patient_id", "ssn"], []));
    expect(normalizeForEditor(once)).toEqual(once);
  });
});

describe("disclosedColumnNames mirrors what is sent", () => {
  test("lists exactly the payload, non-ignored columns in order", () => {
    const md: Metadata = [
      col({ name: "a", type: "first_name", role: "linkage", isPayload: false }),
      col({ name: "b", role: "payload", isPayload: true }),
      col({ name: "c", role: "ignored", isPayload: true }), // ignored wins
      col({ name: "d", role: "payload", isPayload: true }),
    ];
    expect(disclosedColumnNames(md)).toEqual(["b", "d"]);
  });
});

describe("quickInviteDisclosedColumns mirrors the quick path's wire", () => {
  // A representative inviter file: a linkage column, the `id` row identifier,
  // and an unrecognized column inference leaves out, none of them sent.
  const columns = ["first_name", "id", "notes"];

  test("lists no column, the `id` identifier included", () => {
    expect(quickInviteDisclosedColumns(columns)).toEqual([]);
  });

  test("is empty when the quick path would send nothing", () => {
    // Every column is a linkage type, so none is disclosed -- the empty list is
    // the caller's cue to show no disclosed-columns statement.
    expect(quickInviteDisclosedColumns(["first_name", "ssn"])).toEqual([]);
  });

  test("no drift: equals disclosedColumnNames over the same inferred metadata", () => {
    // The displayed set MUST derive from the same predicate the wire gates on, not
    // a hand-rolled second list. Pinned over a fuller column mix.
    const mixed = ["first_name", "record_id", "notes", "email", "extra_id"];
    expect(quickInviteDisclosedColumns(mixed)).toEqual(
      disclosedColumnNames(inferMetadata(mixed, [])),
    );
  });

  test("no drift: equals the columns preparePayload actually transmits", () => {
    // Anchored to the bytes on the wire, not just to disclosedColumnNames: the
    // quick path runs prepareForExchange with inferMetadata (no authored metadata)
    // and preparePayload gathers exactly the isDisclosedToPartner columns, so the
    // statement and the transmitted column set are one and the same.
    const rawRows = [{ first_name: "Alice", id: "1", notes: "vip" }];
    const sent = preparePayload(rawRows, inferMetadata(columns, []), [
      [0],
      [0],
    ]);
    expect(sent).toEqual({ hasData: false });
    expect(quickInviteDisclosedColumns(columns)).toEqual([]);
  });
});

describe("payloadSendForMetadata authors the shared send declaration", () => {
  test("send equals disclosedColumnNames; receive is never authored", () => {
    const metadata = setColumnDisclosure(
      normalizeForEditor(inferMetadata(["first_name", "id", "notes"], [])),
      "id",
      "identifier-sent",
    ).metadata;
    const payload = payloadSendForMetadata(metadata);
    expect(disclosedColumnNames(metadata)).toEqual(["id"]);
    expect(payload?.send?.map((c) => c.name)).toEqual(
      disclosedColumnNames(metadata),
    );
    // The inviter declares only its own send -- the lazy-reconcile contract both
    // invite paths share -- so receive is left unset for the acceptor to mirror.
    expect(payload?.receive).toBeUndefined();
  });

  test("returns undefined (no empty block) when nothing is disclosed", () => {
    expect(
      payloadSendForMetadata(inferMetadata(["first_name", "ssn"], [])),
    ).toBe(undefined);
  });

  test("the authored send can never over-declare what metadata transmits", () => {
    // Derived from the disclosed set, so it is a subset of (equal to) what
    // preparePayload sends -- core's over-declaration reject accepts it.
    const metadata = inferMetadata(
      ["ssn", "first_name", "notes", "member_id"],
      [],
    );
    const payload = payloadSendForMetadata(metadata);
    expect(() =>
      assertPayloadSendDisclosed(payload, metadata, {
        expectsOutput: true,
        shareWithPartner: true,
      }),
    ).not.toThrow();
  });
});

describe("single-identifier rule", () => {
  test("choosing identifier demotes any prior identifier to ignored (not sent)", () => {
    const md: Metadata = [
      col({
        name: "a",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      }),
      col({ name: "b", type: "identifier", role: "payload", isPayload: true }),
    ];
    const { metadata: next, demotedIdentifiers } = setColumnDisclosure(
      md,
      "b",
      "identifier",
    );
    expect(demotedIdentifiers).toEqual(["a"]);
    expect(next.find((c) => c.name === "a")?.role).toBe("ignored");
    expect(next.find((c) => c.name === "b")?.role).toBe("identifier");
    expect(disclosedColumnNames(next)).toEqual([]);
    expect(hasMultipleIdentifiers(next)).toBe(false);
  });

  test("choosing identifier-sent demotes a prior sent identifier and sends only the new one", () => {
    const md: Metadata = [
      col({
        name: "a",
        type: "identifier",
        role: "identifier",
        isPayload: true,
      }),
      col({
        name: "b",
        type: "identifier",
        role: "ignored",
        isPayload: false,
      }),
    ];
    const { metadata: next, demotedIdentifiers } = setColumnDisclosure(
      md,
      "b",
      "identifier-sent",
    );
    expect(demotedIdentifiers).toEqual(["a"]);
    expect(next.find((c) => c.name === "a")?.role).toBe("ignored");
    expect(disclosedColumnNames(next)).toEqual(["b"]);
    expect(hasMultipleIdentifiers(next)).toBe(false);
  });

  test("demotes every prior identifier and names them all, not just the last", () => {
    // An authored metadata block can declare two identifiers, so choosing
    // identifier on a third column must demote both -- and report both, or a
    // screen-reader user hears only one displacement.
    const md: Metadata = [
      col({
        name: "a",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      }),
      col({
        name: "b",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      }),
      col({ name: "c", type: "first_name", role: "linkage", isPayload: false }),
    ];
    const { metadata: next, demotedIdentifiers } = setColumnDisclosure(
      md,
      "c",
      "identifier",
    );
    expect(demotedIdentifiers).toEqual(["a", "b"]);
    expect(next.find((x) => x.name === "a")?.role).toBe("ignored");
    expect(next.find((x) => x.name === "b")?.role).toBe("ignored");
    expect(next.find((x) => x.name === "c")?.role).toBe("identifier");
    expect(hasMultipleIdentifiers(next)).toBe(false);
  });

  test("editing a non-identifier column leaves a seeded identifier pair untouched", () => {
    // The rule only fires when an edit LANDS a column on the identifier role; it
    // never auto-resolves an inferred two-identifier seed (which would silently
    // pick one of two equally-valid identifiers). Editing an unrelated column must
    // leave both standing, so the grid error and launch gate still bite.
    const md: Metadata = [
      col({
        name: "a",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      }),
      col({
        name: "b",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      }),
      col({ name: "c", type: "first_name", role: "linkage", isPayload: false }),
    ];
    expect(
      hasMultipleIdentifiers(setColumnDisclosure(md, "c", "payload").metadata),
    ).toBe(true);
    expect(
      hasMultipleIdentifiers(setColumnType(md, "c", "last_name").metadata),
    ).toBe(true);
  });
});

describe("setColumnDisclosure discloses only on an explicit sending choice", () => {
  // The disclosure-path counterpart to the setColumnType safety property: a
  // disclosure edit sends the edited column iff the operator explicitly chose
  // `match-sent`, `identifier-sent` or `payload`, and never raises a bystander
  // column's disclosure.
  const CHOICES: Array<DisclosureChoice> = [
    "match",
    "match-sent",
    "identifier",
    "identifier-sent",
    "payload",
    "ignored",
  ];
  for (const from of CHOICES)
    for (const to of CHOICES)
      test(`${from} -> ${to}`, () => {
        const target = applyDisclosure(col({ name: "x" }), from);
        const bystander = col({
          name: "y",
          type: "first_name",
          role: "linkage",
          isPayload: false,
        });
        const { metadata } = setColumnDisclosure([target, bystander], "x", to);
        expect(
          isDisclosedToPartner(metadata.find((c) => c.name === "x")!),
        ).toBe(
          to === "payload" || to === "identifier-sent" || to === "match-sent",
        );
        expect(
          isDisclosedToPartner(metadata.find((c) => c.name === "y")!),
        ).toBe(false);
      });
});

describe("setColumnType keeps disclosure intent", () => {
  test("a not-sent column does not start being sent when its type changes", () => {
    const md: Metadata = [
      col({ name: "x", type: "first_name", role: "linkage", isPayload: false }),
    ];
    const next = setColumnType(md, "x", "other").metadata;
    expect(disclosureOf(next[0])).not.toBe("payload");
    expect(isDisclosedToPartner(next[0])).toBe(false);
  });

  test("a sent column stays sent when its type changes", () => {
    const md: Metadata = [
      col({ name: "y", type: "first_name", role: "payload", isPayload: true }),
    ];
    const next = setColumnType(md, "y", "other").metadata;
    expect(disclosureOf(next[0])).toBe("payload");
  });

  test("a matched and sent column stays so when retyped to another linkage type", () => {
    const md: Metadata = [
      col({ name: "y", type: "first_name", role: "linkage", isPayload: true }),
    ];
    expect(disclosureOf(setColumnType(md, "y", "last_name").metadata[0])).toBe(
      "match-sent",
    );
  });

  test("a sent column survives a retype to a matchable type (it is not demoted)", () => {
    // The highest-risk keep-branch case: retyping a column sent by design to a
    // linkage or identifier type must KEEP it sent, not drop it to a not-sent
    // fallback. The "never starts disclosing" property below does not cover this
    // (staying sent), so pin it explicitly.
    const md: Metadata = [
      col({ name: "y", type: "other", role: "payload", isPayload: true }),
    ];
    expect(disclosureOf(setColumnType(md, "y", "first_name").metadata[0])).toBe(
      "payload",
    );
    expect(disclosureOf(setColumnType(md, "y", "identifier").metadata[0])).toBe(
      "payload",
    );
  });

  // The disclosure-safety invariant, as a property over the whole space rather
  // than two examples: changing a column's type must NEVER yield a sent column
  // unless it was already sent. This is the line the editor cannot cross.
  describe("a type change never starts disclosing a column", () => {
    const CHOICES: Array<DisclosureChoice> = [
      "match",
      "match-sent",
      "identifier",
      "identifier-sent",
      "payload",
      "ignored",
    ];
    for (const from of CHOICES)
      for (const type of SEMANTIC_TYPES)
        test(`${from} -> ${type}`, () => {
          const start = applyDisclosure(col({ name: "x" }), from);
          const out = setColumnType([start], "x", type).metadata[0];
          if (isDisclosedToPartner(out))
            expect(isDisclosedToPartner(start)).toBe(true);
        });
  });

  test("retyping a not-yet-usable column to a linkage type promotes it to match", () => {
    // The grid's type dropdown: an `ignored` column retyped to satisfy a field must
    // actually become usable (resolveFieldColumns skips `role: ignored`), not silently
    // stay ignored -- and `match` is not sent, so disclosure does not increase. (The
    // "Map a column to each missing field" quick-fix forces match outright instead --
    // see setColumnTypeForMatching below.)
    const md: Metadata = [
      col({ name: "x", type: "other", role: "ignored", isPayload: false }),
    ];
    const out = setColumnType(md, "x", "first_name").metadata[0];
    expect(disclosureOf(out)).toBe("match");
    expect(isDisclosedToPartner(out)).toBe(false);
  });

  test("retyping an ignored column to other leaves it ignored", () => {
    // `other` cannot be matched, so there is nothing to promote it to: it stays
    // not-participating rather than being forced into a linkage role.
    const md: Metadata = [
      col({ name: "x", type: "first_name", role: "ignored", isPayload: false }),
    ];
    expect(disclosureOf(setColumnType(md, "x", "other").metadata[0])).toBe(
      "ignored",
    );
  });

  test("retyping to identifier lands on identifier and demotes the prior one", () => {
    // The single-identifier rule is enforced on the type path too: a retype that
    // mints a new identifier displaces the old one and reports it.
    const md: Metadata = [
      col({
        name: "old",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      }),
      col({ name: "x", type: "first_name", role: "linkage", isPayload: false }),
    ];
    const { metadata, demotedIdentifiers } = setColumnType(
      md,
      "x",
      "identifier",
    );
    expect(disclosureOf(metadata.find((c) => c.name === "x")!)).toBe(
      "identifier",
    );
    expect(metadata.find((c) => c.name === "old")?.role).toBe("ignored");
    expect(demotedIdentifiers).toEqual(["old"]);
    expect(hasMultipleIdentifiers(metadata)).toBe(false);
  });
});

describe("setColumnTypeForMatching forces the match role", () => {
  test("a sent column picked for the quick-fix becomes a match column", () => {
    // The reported bug: a column inferred as role: payload (every unrecognized
    // header starts there) picked in "Map a column to each missing field" must
    // actually satisfy the field. setColumnType would keep it sent (see the
    // keep-branch tests above) and leave it unusable for linkage; this forces match.
    const md: Metadata = [
      col({ name: "postal", type: "other", role: "payload", isPayload: true }),
    ];
    const out = setColumnTypeForMatching(md, "postal", "zip_code");
    expect(out[0].type).toBe("zip_code");
    expect(out[0].role).toBe("linkage");
    expect(disclosureOf(out[0])).toBe("match");
    // `match` is not sent, so binding a column for matching never discloses it.
    expect(isDisclosedToPartner(out[0])).toBe(false);
  });

  test("an ignored column is promoted to match too", () => {
    const md: Metadata = [
      col({ name: "z", type: "other", role: "ignored", isPayload: false }),
    ];
    const out = setColumnTypeForMatching(md, "z", "first_name");
    expect(out[0].type).toBe("first_name");
    expect(out[0].role).toBe("linkage");
    expect(disclosureOf(out[0])).toBe("match");
  });

  test("only the named column changes", () => {
    const md: Metadata = [
      col({ name: "a", type: "other", role: "payload", isPayload: true }),
      col({ name: "b", type: "other", role: "payload", isPayload: true }),
    ];
    const out = setColumnTypeForMatching(md, "a", "last_name");
    expect(out.find((c) => c.name === "b")).toEqual(md[1]);
  });
});

describe("disclosureChoicesForType gates nonsensical pairings", () => {
  test("identifier type offers identifier, sent or not, and not match", () => {
    expect(disclosureChoicesForType("identifier")).toEqual([
      "identifier",
      "identifier-sent",
      "payload",
      "ignored",
    ]);
  });
  test("other type can only be sent or ignored", () => {
    expect(disclosureChoicesForType("other")).toEqual(["payload", "ignored"]);
  });
  test("a linkage type offers match, sent or not", () => {
    expect(disclosureChoicesForType("first_name")).toEqual([
      "match",
      "match-sent",
      "payload",
      "ignored",
    ]);
  });
});

describe("the state and county column types", () => {
  test("are offered for matching with a label of their own", () => {
    for (const type of ["state", "county"] as const) {
      expect(SEMANTIC_TYPES).toContain(type);
      expect(disclosureChoicesForType(type)).toContain("match");
    }
    expect(SEMANTIC_TYPE_LABELS.state).toBe("State");
    expect(SEMANTIC_TYPE_LABELS.county).toBe("County");
  });

  test("a column picked for a state field becomes a match column", () => {
    const md: Metadata = [
      col({ name: "st", type: "other", role: "payload", isPayload: true }),
    ];
    const out = setColumnTypeForMatching(md, "st", "state");
    expect(out[0].type).toBe("state");
    expect(disclosureOf(out[0])).toBe("match");
    expect(isDisclosedToPartner(out[0])).toBe(false);
  });
});

describe("the street number column type", () => {
  test("is offered for matching with a label of its own", () => {
    expect(SEMANTIC_TYPES).toContain("street_number");
    expect(disclosureChoicesForType("street_number")).toContain("match");
    expect(SEMANTIC_TYPE_LABELS.street_number).toBe("Street number");
  });

  test("an address column picked as a street number becomes a match column", () => {
    const [address] = inferMetadataForEveryColumn(["address"], []);
    expect(address.type).toBe("other");
    const out = setColumnTypeForMatching([address], "address", "street_number");
    expect(out[0].type).toBe("street_number");
    expect(disclosureOf(out[0])).toBe("match");
    expect(isDisclosedToPartner(out[0])).toBe(false);
  });
});

describe("the street name, unit and city column types", () => {
  test.each([
    ["street_name", "Street name"],
    ["unit", "Apartment or unit number"],
    ["city", "City"],
  ] as const)("%s is offered for matching as %j", (type, label) => {
    expect(SEMANTIC_TYPES).toContain(type);
    expect(disclosureChoicesForType(type)).toContain("match");
    expect(SEMANTIC_TYPE_LABELS[type]).toBe(label);
  });

  test("each is inferred from its column name as a match column, not sent", () => {
    const out = inferMetadataForEveryColumn(["street_name", "apt", "city"], []);
    expect(out.map((column) => column.type)).toEqual([
      "street_name",
      "unit",
      "city",
    ]);
    for (const column of out) {
      expect(disclosureOf(column)).toBe("match");
      expect(isDisclosedToPartner(column)).toBe(false);
    }
  });

  test("an address-line column picked as a unit becomes a match column", () => {
    const [address2] = inferMetadataForEveryColumn(["address2"], []);
    expect(address2.type).toBe("other");
    const out = setColumnTypeForMatching([address2], "address2", "unit");
    expect(out[0].type).toBe("unit");
    expect(disclosureOf(out[0])).toBe("match");
    expect(isDisclosedToPartner(out[0])).toBe(false);
  });
});

describe("a type label inside a sentence", () => {
  test.each([
    ["Common ID", "common ID"],
    ["ZIP code", "ZIP code"],
    ["First name", "first name"],
  ])("%s reads %s", (label, within) => {
    expect(labelWithinSentence(label)).toBe(within);
  });
});

describe("the common ID column type", () => {
  test("is listed after the SSN types", () => {
    expect(Object.keys(SEMANTIC_TYPE_LABELS).slice(0, 3)).toEqual([
      "ssn",
      "ssn4",
      "common_id",
    ]);
  });

  test("is offered to match on, and to match on and send, as Common ID", () => {
    expect(SEMANTIC_TYPES).toContain("common_id");
    expect(disclosureChoicesForType("common_id")).toEqual([
      "match",
      "match-sent",
      "payload",
      "ignored",
    ]);
    expect(SEMANTIC_TYPE_LABELS.common_id).toBe("Common ID");
  });

  test("is worded by what it does where no key reads it, its choices unchanged", () => {
    const column: ColumnMetadata = {
      name: "Medicaid ID",
      type: "common_id",
      role: "linkage",
      isPayload: false,
    };
    const labels = (use: Parameters<typeof disclosureOptions>[1]) =>
      disclosureOptions(column, use).map(({ value, label }) => [value, label]);
    expect(labels(undefined)).toEqual([
      ["match", "Used to match - not sent"],
      ["match-sent", "Used to match - sent to your partner"],
      ["payload", "Sent to your partner"],
      ["ignored", "Ignored"],
    ]);
    expect(labels("labels-rows")).toEqual([
      ["match", "Unique record identifier - not sent"],
      ["match-sent", "Unique record identifier - sent to your partner"],
      ["payload", "Sent to your partner"],
      ["ignored", "Ignored"],
    ]);
    expect(labels("no-key")).toEqual([
      ["match", "Not in a matching key - not sent"],
      ["match-sent", "Not in a matching key - sent to your partner"],
      ["payload", "Sent to your partner"],
      ["ignored", "Ignored"],
    ]);
  });

  test.each([
    [false, "identifier", "Unique record identifier - not sent"],
    [
      true,
      "identifier-sent",
      "Unique record identifier - sent to your partner",
    ],
  ] as const)(
    "is offered the identifier choices beside its own where it has role: identifier (is_payload: %s)",
    (isPayload, current, label) => {
      const column: ColumnMetadata = {
        name: "Medicaid ID",
        type: "common_id",
        role: "identifier",
        isPayload,
      };
      const options = disclosureOptions(column, undefined);
      expect(options.map(({ value }) => value)).toEqual([
        "identifier",
        "identifier-sent",
        "match",
        "match-sent",
        "payload",
        "ignored",
      ]);
      expect(new Set(options.map((option) => option.label)).size).toBe(6);
      expect(disclosureOf(column)).toBe(current);
      expect(options).toContainEqual({ value: current, label });
    },
  );

  test("is not inferred from another ID name, and a column picked as one becomes a match column that can be sent", () => {
    const out = inferMetadataForEveryColumn(
      ["common_id_2", "program_id", "client_number"],
      [],
    );
    expect(out.some((column) => column.type === "common_id")).toBe(false);
    const picked = setColumnTypeForMatching(out, "program_id", "common_id");
    const column = picked.find(({ name }) => name === "program_id");
    expect(column?.type).toBe("common_id");
    expect(disclosureOf(column!)).toBe("match");
    expect(isDisclosedToPartner(column!)).toBe(false);
    const sent = setColumnDisclosure(picked, "program_id", "match-sent");
    const sentColumn = sent.metadata.find(({ name }) => name === "program_id");
    expect(disclosureOf(sentColumn!)).toBe("match-sent");
    expect(isDisclosedToPartner(sentColumn!)).toBe(true);
    // Picked again for another field, it stays sent.
    expect(
      setColumnTypeForMatching(sent.metadata, "program_id", "common_id"),
    ).toEqual(sent.metadata);
  });
});

describe("a column with role: identifier", () => {
  test.each(
    SEMANTIC_TYPES.flatMap((type) => [
      { type, isPayload: false },
      { type, isPayload: true },
    ]),
  )(
    "is offered its own use, once, whatever its type: $type, is_payload: $isPayload",
    ({ type, isPayload }) => {
      const column: ColumnMetadata = {
        name: "record",
        type,
        role: "identifier",
        isPayload,
      };
      const options = disclosureOptions(column, undefined);
      const values = options.map(({ value }) => value);
      expect(new Set(values).size).toBe(values.length);
      expect(
        options.find(({ value }) => value === disclosureOf(column))?.label,
      ).toBe(
        isPayload
          ? "Unique record identifier - sent to your partner"
          : "Unique record identifier - not sent",
      );
    },
  );
});

describe("withIndefiniteArticle", () => {
  test("reads each type label with the article it is spoken with", () => {
    const article: Record<SemanticType, "a" | "an"> = {
      ssn: "a",
      ssn4: "a",
      first_name: "a",
      last_name: "a",
      date_of_birth: "a",
      identifier: "a",
      common_id: "a",
      phone_number: "a",
      email_address: "an",
      street_number: "a",
      street_name: "a",
      unit: "an",
      city: "a",
      zip_code: "a",
      state: "a",
      county: "a",
      other: "an",
    };
    for (const [type, label] of Object.entries(SEMANTIC_TYPE_LABELS)) {
      expect(withIndefiniteArticle(label)).toBe(
        `${article[type as SemanticType]} ${label}`,
      );
    }
  });
});
