import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { expectSpecTableLists, specTableRows } from "../src/testSupport.ts";
import {
  WARNING_SOURCES,
  WARNING_SOURCES_WITH_OWN_TEXT,
} from "../src/warningSources.ts";

const SPEC_PATH = fileURLToPath(
  new URL("../../../docs/spec/CLI_EVENTS.md", import.meta.url),
);
const TABLE_HEADING = "#### Warning sources";

describe("the CLI_EVENTS.md warning-source table", () => {
  it("lists exactly the values WARNING_SOURCES declares, each once", () => {
    expectSpecTableLists(SPEC_PATH, TABLE_HEADING, WARNING_SOURCES);
  });

  it("describes every value it lists", () => {
    const rows = specTableRows(readFileSync(SPEC_PATH, "utf8"), TABLE_HEADING);
    expect(
      rows
        .filter((row) => row.description.replace(/\|/g, "").trim() === "")
        .map((row) => row.source),
    ).toEqual([]);
  });

  it("names exactly the sources whose message marks this party's own text", () => {
    const row = readFileSync(SPEC_PATH, "utf8")
      .split("\n")
      .find((line) => line.startsWith("| `unescapedMessageSpans` |"));
    const named = WARNING_SOURCES.filter((source) =>
      row?.includes(`\`${source}\``),
    );
    expect([...named].sort()).toEqual(
      [...WARNING_SOURCES_WITH_OWN_TEXT].sort(),
    );
  });
});
