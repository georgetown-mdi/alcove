import { expect, test } from "vitest";
import { type Document } from "yaml";

import { removeUnsetPayloadReceiveNote } from "../src/exchangeDocument.ts";
import { editSensitiveYamlDocument } from "@alcove/document-schema/sensitiveFile";

// Every line an edit does not change keeps its bytes; docs/CLI.md,
// Configuration, states the exceptions pinned at the end of this file.

const LABEL = "config file /tmp/alcove.yaml";

function edit(source: string, change: (doc: Document) => void): string {
  return editSensitiveYamlDocument(source, LABEL, change);
}

test("filling payload.receive drops the unset note and keeps every other line", () => {
  const note = [
    "    # receive is not set: the first exchange sets it to the payload columns your",
    "    # partner declares it sends, and later exchanges refuse a partner that sends",
    "    # a different list. Write receive: [] to receive none.",
  ].join("\n");
  const source = [
    "connection:",
    "  channel: sftp     # padded",
    "  server: {host: example.org,  port: 22}",
    "linkage_terms:",
    "  version: 1.0.0   # padded",
    "  payload:",
    "    send: [{name: x},  {name: y}]",
    note,
    "  deduplicate: {left: true,  right: false}",
    "",
  ].join("\n");
  expect(
    edit(source, (doc) => {
      doc.setIn(
        ["linkage_terms", "payload", "receive"],
        doc.createNode([{ name: "z" }]),
      );
      removeUnsetPayloadReceiveNote(doc);
    }),
  ).toBe(source.replace(`${note}\n`, "    receive:\n      - name: z\n"));
});
