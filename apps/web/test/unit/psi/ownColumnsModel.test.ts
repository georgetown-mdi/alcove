import { Readable } from "node:stream";

import { describe, expect, test } from "vitest";

import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  OWN_COLUMNS_DEFAULT,
  OWN_COLUMNS_EMPTY_ALL_NOTICE,
  OWN_COLUMNS_EMPTY_DISCLOSED_NOTICE,
  OWN_COLUMNS_EMPTY_DISCLOSED_NO_IDENTIFIER_NOTICE,
  OWN_COLUMNS_LABELS,
  OWN_COLUMNS_ORDER,
  ownColumnsActionable,
  ownColumnsEmptySelectionNotice,
  ownColumnsField,
  ownColumnsLeadingColumnsNotice,
  ownColumnsPreview,
} from "@psi/ownColumnsModel";
import {
  editorFromCsv,
  editorWithImportedTerms,
  editorWithIncludeOwnColumns,
  metadataLabelingRows,
} from "@psi/inviterEditor";
import { generateInvitation } from "@psi/invitation";

import type {
  LinkageTerms,
  Output,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { AcquiredCsv } from "@psi/inviterEditor";
import type { InvitationLocation } from "@psi/invitation";
import type { Metadata } from "@alcove/linkage-terms/metadata";

// The authoring control's own model: which of this party's columns its result
// file holds, when the choice is offered at all, and the one place a choice is
// narrowed to terms that can act on it (the mint).

const columns = ["client_id", "first_name", "last_name", "dob", "program_code"];
// client_id/first_name/last_name/dob infer matching roles; program_code is not
// in the alias map, so it is declared as sent -- the one column that separates
// the `disclosed` selection from `all`.
const metadata: Metadata = [
  ...inferMetadata(columns.slice(0, 4), []),
  { name: "program_code", type: "other", role: "payload", isPayload: true },
];

const BOTH_RECEIVE: Output = { expectsOutput: true, shareWithPartner: true };
const PARTNER_ONLY: Output = { expectsOutput: false, shareWithPartner: true };

const location: InvitationLocation = {
  origin: "https://example.org:8443",
  signaling: {
    host: "example.org",
    port: 8443,
    path: "/api/",
    secure: true,
  },
};

const CSV = `${columns.join(",")}\n17,Alice,Smith,1990-01-02,A7\n`;

function csvStream(): Readable {
  return Readable.from(CSV);
}

function acquired(): AcquiredCsv {
  return {
    fileName: "clients.csv",
    sizeBytes: 4096,
    rawRows: [
      {
        client_id: "17",
        first_name: "Alice",
        last_name: "Smith",
        dob: "1990-01-02",
        program_code: "A7",
      },
    ],
    columns,
    rowCount: 1,
  };
}

function termsWith(overrides: Partial<LinkageTerms>): LinkageTerms {
  return { ...getDefaultLinkageTerms("County Health", metadata), ...overrides };
}

describe("the control's three states", () => {
  test("the default is the file the partner's values alone make up", () => {
    expect(OWN_COLUMNS_DEFAULT).toBe("none");
    expect(ownColumnsPreview(metadata, OWN_COLUMNS_DEFAULT)).toEqual([]);
  });

  test("every offered state has a label, in least-to-most order", () => {
    expect([...OWN_COLUMNS_ORDER]).toEqual(["none", "disclosed", "all"]);
    for (const choice of OWN_COLUMNS_ORDER)
      expect(OWN_COLUMNS_LABELS[choice].length).toBeGreaterThan(0);
  });

  test("`disclosed` previews the columns this party sends its partner", () => {
    // program_code is the declared payload column; the identifier is left out of
    // both selections because the result's first column already holds it.
    expect(ownColumnsPreview(metadata, "disclosed")).toEqual(["program_code"]);
  });

  test("`all` previews every declared column but the identifier", () => {
    expect(ownColumnsPreview(metadata, "all")).toEqual([
      "first_name",
      "last_name",
      "dob",
      "program_code",
    ]);
  });
});

describe("a selection that resolves to no column", () => {
  // A file whose only column is the record identifier the result already begins
  // with, and a file of matching columns and nothing else.
  const identifierOnly = inferMetadata(["client_id"], []);
  const linkageOnly = inferMetadata(
    ["client_id", "first_name", "last_name", "dob"],
    [],
  );

  test("`all` finds nothing where the identifier is the only column", () => {
    expect(ownColumnsPreview(identifierOnly, "all")).toEqual([]);
    expect(ownColumnsEmptySelectionNotice("all", identifierOnly)).toBe(
      OWN_COLUMNS_EMPTY_ALL_NOTICE,
    );
  });

  test("`disclosed` finds nothing where no column is marked as sent", () => {
    // The columns are there; matching is what they are for, so none of them is
    // sent -- a different reason than the file having no other column, and the
    // notice says so.
    expect(ownColumnsPreview(linkageOnly, "all")).toEqual([
      "first_name",
      "last_name",
      "dob",
    ]);
    expect(ownColumnsPreview(linkageOnly, "disclosed")).toEqual([]);
    expect(ownColumnsEmptySelectionNotice("disclosed", linkageOnly)).toBe(
      OWN_COLUMNS_EMPTY_DISCLOSED_NOTICE,
    );
    expect(OWN_COLUMNS_EMPTY_DISCLOSED_NOTICE).not.toBe(
      OWN_COLUMNS_EMPTY_ALL_NOTICE,
    );
  });

  test("`disclosed` with an identifier names it in the notice", () => {
    expect(ownColumnsEmptySelectionNotice("disclosed", linkageOnly)).toBe(
      "No column is left to add: no column other than your record identifier is " +
        "marked as sent to your partner, so this choice adds nothing. The " +
        "identifier already begins your result file; mark another column as sent " +
        "to keep it in your result file.",
    );
  });

  test("`disclosed` with no identifier does not claim one begins the result", () => {
    const noIdentifier = inferMetadata(["first_name", "last_name", "dob"], []);
    expect(noIdentifier.some((column) => column.role === "identifier")).toBe(
      false,
    );
    expect(ownColumnsPreview(noIdentifier, "disclosed")).toEqual([]);
    expect(ownColumnsEmptySelectionNotice("disclosed", noIdentifier)).toBe(
      "No column is left to add: no column is marked as sent to your partner, " +
        "so this choice adds nothing. Mark a column as sent to keep it in your " +
        "result file.",
    );
    expect(OWN_COLUMNS_EMPTY_DISCLOSED_NO_IDENTIFIER_NOTICE).not.toContain(
      "identifier",
    );
  });
});

describe("metadataLabelingRows", () => {
  const commonIdFile = (names: Array<string>): AcquiredCsv => ({
    fileName: "members.csv",
    sizeBytes: 4096,
    rawRows: [Object.fromEntries(names.map((name) => [name, "x"]))],
    columns: names,
    rowCount: 1,
  });
  const labelIn = (names: Array<string>) =>
    metadataLabelingRows(
      editorFromCsv("County Health", commonIdFile(names)).draft,
    ).find((column) => column.role === "identifier")?.name;

  test("a common ID that is the file's only ID labels the rows, and its role in the draft stays", () => {
    const names = ["Medicaid ID", "first_name", "last_name", "dob"];
    expect(labelIn(names)).toBe("Medicaid ID");
    const { draft } = editorFromCsv("County Health", commonIdFile(names));
    expect(draft.metadata[0]).toMatchObject({
      name: "Medicaid ID",
      role: "linkage",
    });
    expect(ownColumnsLeadingColumnsNotice(metadataLabelingRows(draft))).toBe(
      "Your result file already begins with your record identifier and your partner's row number.",
    );
  });

  test("another ID column beside it labels them instead", () => {
    expect(labelIn(["Medicaid ID", "client_id", "first_name", "dob"])).toBe(
      "client_id",
    );
  });
});

describe("ownColumnsLeadingColumnsNotice", () => {
  test("names the record identifier when the metadata declares one", () => {
    expect(
      ownColumnsLeadingColumnsNotice(inferMetadata(["client_id", "dob"], [])),
    ).toBe(
      "Your result file already begins with your record identifier and your partner's row number.",
    );
  });

  test("names this party's own row number when the metadata has no identifier", () => {
    expect(
      ownColumnsLeadingColumnsNotice(inferMetadata(["first_name", "dob"], [])),
    ).toBe(
      "Your result file already begins with your own row number and your partner's row number.",
    );
  });
});

describe("ownColumnsActionable", () => {
  test("terms that give this party a result table admit the choice", () => {
    expect(
      ownColumnsActionable({ algorithm: "psi", output: BOTH_RECEIVE }),
    ).toBe(true);
  });

  test("a count-only exchange writes no result file for anyone", () => {
    expect(
      ownColumnsActionable({ algorithm: "psi-c", output: BOTH_RECEIVE }),
    ).toBe(false);
  });

  test("terms handing the result to the partner alone leave this party none", () => {
    expect(
      ownColumnsActionable({ algorithm: "psi", output: PARTNER_ONLY }),
    ).toBe(false);
  });
});

describe("ownColumnsField", () => {
  test("each selection reaches the config as the key's own value", () => {
    const terms = termsWith({});
    expect(ownColumnsField("disclosed", terms)).toEqual({
      includeOwnColumns: "disclosed",
    });
    expect(ownColumnsField("all", terms)).toEqual({ includeOwnColumns: "all" });
  });

  test("`none` composes no key at all, not an explicit value", () => {
    const field = ownColumnsField("none", termsWith({}));
    expect(field).toEqual({});
    expect(field).not.toHaveProperty("includeOwnColumns");
  });

  test("a selection the terms cannot act on composes no key", () => {
    // The schema refuses the key beside a count-only algorithm outright, and
    // ignores it on a party with no result table; neither reaches a document.
    expect(ownColumnsField("all", termsWith({ algorithm: "psi-c" }))).toEqual(
      {},
    );
    expect(ownColumnsField("all", termsWith({ output: PARTNER_ONLY }))).toEqual(
      {},
    );
  });
});

describe("editorWithIncludeOwnColumns", () => {
  test("a selection is written to the draft and turning it off drops the field", () => {
    const editor = editorFromCsv("County Health", acquired());
    expect(editor.draft.includeOwnColumns).toBeUndefined();

    const chosen = editorWithIncludeOwnColumns(editor, "all");
    expect(chosen.draft.includeOwnColumns).toBe("all");

    const cleared = editorWithIncludeOwnColumns(chosen, "none");
    // Absent, not an explicit value: the key's own third state, so a draft turned
    // back off is indistinguishable from one that never set it.
    expect(cleared.draft).not.toHaveProperty("includeOwnColumns");
  });

  test("a sealed session refuses the edit like every other mutator", () => {
    const sealed = {
      ...editorFromCsv("County Health", acquired()),
      sealed: true,
    };
    expect(editorWithIncludeOwnColumns(sealed, "all")).toBe(sealed);
  });

  test("importing a terms document keeps the choice the operator set", () => {
    // The choice is per-party and local -- no terms document states it -- so an
    // import rebuilds the draft around it rather than over it.
    const chosen = editorWithIncludeOwnColumns(
      editorFromCsv("County Health", acquired()),
      "disclosed",
    );
    const imported = editorWithImportedTerms(chosen, acquired(), termsWith({}));
    expect(imported.draft.includeOwnColumns).toBe("disclosed");
  });

  test("importing over an untouched control leaves the field absent", () => {
    const imported = editorWithImportedTerms(
      editorFromCsv("County Health", acquired()),
      acquired(),
      termsWith({}),
    );
    expect(imported.draft).not.toHaveProperty("includeOwnColumns");
  });
});

describe("generateInvitation narrows the choice once, at the mint", () => {
  test("a chosen selection rides the mint and never the token", async () => {
    const minted = await generateInvitation({
      allowedRelays: undefined,
      inviterName: "County Health",
      file: csvStream(),
      location,
      metadata,
      includeOwnColumns: "all",
    });

    expect(minted.includeOwnColumns).toBe("all");
    // Local: the partner's copy of the terms holds nothing about it, so neither
    // the consent display nor the agreed-terms hash moves.
    const token = await decodeInvitation(minted.encoded);
    expect(JSON.stringify(token)).not.toContain("includeOwnColumns");
    expect(JSON.stringify(token)).not.toContain("include_own_columns");
  });

  test("terms that hand the result to the partner alone mint no selection", async () => {
    const minted = await generateInvitation({
      allowedRelays: undefined,
      inviterName: "County Health",
      file: csvStream(),
      location,
      linkageTerms: termsWith({ output: PARTNER_ONLY }),
      metadata,
      includeOwnColumns: "all",
    });
    expect(minted.includeOwnColumns).toBeUndefined();
  });

  test("an omitted choice mints no selection", async () => {
    const minted = await generateInvitation({
      allowedRelays: undefined,
      inviterName: "County Health",
      file: csvStream(),
      location,
      metadata,
    });
    expect(minted.includeOwnColumns).toBeUndefined();
  });
});
