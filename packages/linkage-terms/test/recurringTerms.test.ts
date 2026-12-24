import { expect, test } from "vitest";

import {
  payloadReceiveFilledNotice,
  payloadReceiveFillsOnFirstRun,
  termsResolvingPayloadReceive,
} from "../src/recurringTerms.ts";

import type { LinkageTerms } from "../src/linkageTermsSchema.ts";

const terms: LinkageTerms = {
  version: "1.0.0",
  identity: "Inviting Org",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

test("terms with no payload.receive fill it on the first run", () => {
  expect(payloadReceiveFillsOnFirstRun(terms)).toBe(true);
  expect(
    payloadReceiveFillsOnFirstRun({
      ...terms,
      payload: { send: [{ name: "enrollment_date" }] },
    }),
  ).toBe(true);
});

test("a stated receive list, empty or not, is not filled", () => {
  expect(
    payloadReceiveFillsOnFirstRun({ ...terms, payload: { receive: [] } }),
  ).toBe(false);
  expect(
    payloadReceiveFillsOnFirstRun({
      ...terms,
      payload: { receive: [{ name: "enrollment_date" }] },
    }),
  ).toBe(false);
});

test("terms under which the partner sends this party no payload fill nothing", () => {
  expect(payloadReceiveFillsOnFirstRun({ ...terms, algorithm: "psi-c" })).toBe(
    false,
  );
  expect(
    payloadReceiveFillsOnFirstRun({
      ...terms,
      output: { expectsOutput: false, shareWithPartner: true },
    }),
  ).toBe(false);
});

test("an unset receive list resolves to the partner's stated send set, by name, and a resolved one to itself", () => {
  const partner: LinkageTerms = {
    ...terms,
    identity: "Accepting Org",
    payload: {
      send: [{ name: "enrollment_date", description: "first enrolled" }],
    },
  };
  const resolved = termsResolvingPayloadReceive(terms, partner);
  expect(resolved.payload).toStrictEqual({
    receive: [{ name: "enrollment_date" }],
  });
  expect(termsResolvingPayloadReceive(resolved, partner)).toBe(resolved);
  expect(
    termsResolvingPayloadReceive(terms, { ...partner, payload: undefined })
      .payload,
  ).toStrictEqual({ receive: [] });
  const countOnly: LinkageTerms = { ...terms, algorithm: "psi-c" };
  expect(termsResolvingPayloadReceive(countOnly, partner)).toBe(countOnly);
});

test("the fill notice names each column raw, for its sink to escape, or states that none were declared", () => {
  expect(payloadReceiveFilledNotice(["program", "a\u202eb"])).toContain(
    '"program", "a\u202eb"',
  );
  expect(payloadReceiveFilledNotice([])).toContain("no payload columns");
});
