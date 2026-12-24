import YAML from "yaml";
import { expect, test } from "vitest";

import {
  annotateUnsetPayloadReceive,
  removeUnsetPayloadReceiveNote,
} from "../../src/config/exchangeDocument.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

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

function documentFor(value: unknown): YAML.Document {
  return new YAML.Document(value);
}

test("an unset receive list is stated at the end of linkage_terms, or of payload", () => {
  const noPayload = documentFor({ linkage_terms: { version: "1.0.0" } });
  annotateUnsetPayloadReceive(noPayload, terms);
  expect(noPayload.toString()).toMatch(
    /version: 1\.0\.0\n {2}# payload\.receive is not set: the first exchange/,
  );

  const withSend = documentFor({
    linkage_terms: { payload: { send: [{ name: "x" }] } },
  });
  annotateUnsetPayloadReceive(withSend, {
    ...terms,
    payload: { send: [{ name: "x" }] },
  });
  expect(withSend.toString()).toMatch(
    /- name: x\n {4}# receive is not set: the first exchange/,
  );
});

test("no note where the terms state a receive list or the fill does not apply", () => {
  for (const stated of [
    { ...terms, payload: { receive: [] } },
    { ...terms, algorithm: "psi-c" as const },
  ]) {
    const doc = documentFor({ linkage_terms: { version: "1.0.0" } });
    annotateUnsetPayloadReceive(doc, stated);
    expect(doc.toString()).not.toContain("#");
  }
});

test("the note is removed once the list is set, and an operator's own comment is kept", () => {
  const doc = documentFor({ linkage_terms: { version: "1.0.0" } });
  annotateUnsetPayloadReceive(doc, terms);
  const reparsed = YAML.parseDocument(doc.toString());
  removeUnsetPayloadReceiveNote(reparsed);
  expect(reparsed.toString()).not.toContain("payload.receive is not set");

  const own = YAML.parseDocument(
    "linkage_terms:\n  version: 1.0.0\n  # my own note\n",
  );
  removeUnsetPayloadReceiveNote(own);
  expect(own.toString()).toContain("# my own note");
});
