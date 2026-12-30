import { expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { prepareForExchange } from "../src/exchange.ts";
import { OperatorConfigError } from "@alcove/errors/errors";
import {
  PEM_MAPPING_KEY,
  pemBodyPartsIn,
} from "@alcove/untrusted-text/testing/pemMappingKey";

import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A column typed `identifier` is valid metadata, and a linkage field of that
// type satisfies every local check, but the partner's parse of the terms
// admits no linkage field of that type.
const columns = ["short_id"];
const rows = [{ short_id: "abc123def456" }, { short_id: "zyx987wvu654" }];
const metadata: Metadata = [
  { name: "short_id", type: "identifier", role: "linkage", isPayload: false },
];
const defaultTerms = getDefaultLinkageTerms("Party A");
const identifierTerms = {
  ...defaultTerms,
  linkageFields: [{ name: "short_id", type: "identifier" }],
  linkageKeys: [{ name: "ID", elements: [{ field: "short_id" }] }],
} as unknown as LinkageTerms;

function refusalOf(linkageTerms: LinkageTerms): unknown {
  try {
    prepareForExchange({ linkageTerms, metadata }, "Party A", rows, columns);
  } catch (err) {
    return err;
  }
  return undefined;
}

test("terms holding a field type the partner's parser lacks are refused at prepare, naming the field and value", () => {
  const err = refusalOf(identifierTerms);
  expect(err).toBeInstanceOf(OperatorConfigError);
  const message = (err as Error).message;
  expect(message).toContain("your partner would refuse these linkage terms");
  expect(message).toContain("linkage_fields.0.type");
  expect(message).toContain('(the value is "identifier")');
});

test("a quoted value is cut short so the refusal stays on one line", () => {
  const err = refusalOf({
    ...identifierTerms,
    version: `${"9".repeat(60)}\nsecond line`,
  });
  expect(err).toBeInstanceOf(OperatorConfigError);
  const message = (err as Error).message;
  expect(message).toContain(`"${"9".repeat(40)}..."`);
  expect(message).not.toContain("\n");
});

test("a quoted value doubles its delimiter and replaces its control characters", () => {
  const err = refusalOf({ ...identifierTerms, version: 'a"b\tc' });
  expect(err).toBeInstanceOf(OperatorConfigError);
  const message = (err as Error).message;
  expect(message).toContain('(the value is "a""b');
  expect(message).not.toContain("\t");
});

test("valid terms still prepare", () => {
  const prepared = prepareForExchange(
    {
      linkageTerms: {
        ...identifierTerms,
        linkageFields: [{ name: "short_id", type: "ssn" }],
      },
      metadata: [
        { name: "short_id", type: "ssn", role: "linkage", isPayload: false },
      ],
    },
    "Party A",
    [{ short_id: "536221234" }, { short_id: "987654321" }],
    columns,
  );
  expect(prepared.linkageTerms.linkageFields).toEqual([
    { name: "short_id", type: "ssn" },
  ]);
});

test("a refusal path through a private-key mapping key redacts the key", () => {
  const err = refusalOf({
    ...identifierTerms,
    [PEM_MAPPING_KEY]: { a_b: 1, aB: 2 },
  } as unknown as LinkageTerms);
  expect(err).toBeInstanceOf(OperatorConfigError);
  const message = (err as Error).message;
  expect(message).toContain("[redacted private key]");
  expect(pemBodyPartsIn(message)).toEqual([]);
});
