import { describe, expect, test } from "vitest";

import {
  TERMS_UPDATE_COPY_HINT,
  inputFileNewColumns,
} from "@recurring/managedTermsUpdateModel";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

// Only a run that gets past the terms check replaces the secret an update is
// made under (docs/spec/SHARED_SECRET_ROTATION.md); a run the changed terms
// stop stores nothing (packages/exchange/test/termsRotation.test.ts). The hint
// beside a made update asks for a new one only after such a run.

describe("the hint beside a made terms update", () => {
  test("asks for a new update only after a run goes ahead", () => {
    expect(TERMS_UPDATE_COPY_HINT).toBe(
      "Send all of it to your partner, unchanged. If a run between you goes " +
        "ahead before they apply it, make a new one.",
    );
  });
});

describe("the new columns listed from an input file's header", () => {
  const exchangeFile = {
    metadata: [
      { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
      { name: "notes", type: "other", role: "payload", isPayload: true },
    ],
  } as unknown as ExchangeSpec;

  test("are the undeclared ones where the header holds a declared column", () => {
    const listed = inputFileNewColumns(exchangeFile, ["notes", "region"]);
    expect(listed.noneDeclared).toBe(false);
    expect(listed.newColumns.map((column) => column.name)).toEqual(["region"]);
  });

  test.each([[["invoice", "amount"]], [["ssn;notes"]]])(
    "are none where the header %j holds no declared column",
    (header) => {
      expect(inputFileNewColumns(exchangeFile, header)).toEqual({
        newColumns: [],
        noneDeclared: true,
      });
    },
  );

  test("are none, with nothing to check, where no header was read", () => {
    expect(inputFileNewColumns(exchangeFile, undefined)).toEqual({
      newColumns: [],
      noneDeclared: false,
    });
  });
});
