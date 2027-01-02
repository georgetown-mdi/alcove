import { describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import {
  PEM_MAPPING_KEY,
  pemBodyPartsIn,
} from "@alcove/untrusted-text/testing/pemMappingKey";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  MAX_IMPORT_CHARS,
  exportLinkageTerms,
  importLinkageTerms,
} from "../../../src/psi/linkageTermsIO.js";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A complete, valid terms object spanning the surface an expert can author:
// multiple keys, a transformed element, and a swap.
const TERMS: LinkageTerms = getDefaultLinkageTerms("Example Org", [
  { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  {
    name: "dob",
    type: "date_of_birth",
    role: "linkage",
    isPayload: false,
  },
]);

describe("exportLinkageTerms", () => {
  test("emits snake_case JSON for the user-facing on-disk form", () => {
    const json = exportLinkageTerms(TERMS, "json");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    // Keys are snake_cased, matching alcove.yaml and the EXCHANGE_REFERENCE
    // snippets -- not the camelCase the TypeScript uses.
    expect(parsed).toHaveProperty("linkage_fields");
    expect(parsed).toHaveProperty("linkage_keys");
    expect(parsed).not.toHaveProperty("linkageFields");
  });

  test("emits YAML when asked", () => {
    const yaml = exportLinkageTerms(TERMS, "yaml");
    expect(yaml).toContain("linkage_fields:");
    // Not JSON: a YAML scalar line, not a brace.
    expect(yaml.trimStart().startsWith("{")).toBe(false);
  });
});

describe("importLinkageTerms round-trip", () => {
  test("JSON export re-imports to equal terms", () => {
    const result = importLinkageTerms(exportLinkageTerms(TERMS, "json"));
    expect(result.success).toBe(true);
    if (result.success) expect(result.terms).toEqual(TERMS);
  });

  test("YAML export re-imports to equal terms", () => {
    const result = importLinkageTerms(exportLinkageTerms(TERMS, "yaml"));
    expect(result.success).toBe(true);
    if (result.success) expect(result.terms).toEqual(TERMS);
  });

  test("accepts a hand-written snake_case YAML document directly", () => {
    // A document a human authored by hand (not produced by exportLinkageTerms):
    // snake_case keys, its own formatting, a single key. It must parse through the
    // same path -- snake_case is the on-disk form the importer camelizes.
    const handWritten = [
      "version: 1.0.0",
      "identity: County Records Office",
      "date: 2026-01-15",
      "algorithm: psi",
      "output:",
      "  expects_output: true",
      "  share_with_partner: true",
      "deduplicate: false",
      "linkage_fields:",
      "  - name: ssn",
      "    type: ssn",
      "linkage_keys:",
      "  - name: SSN only",
      "    elements:",
      "      - field: ssn",
      "",
    ].join("\n");
    const result = importLinkageTerms(handWritten);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.terms.identity).toBe("County Records Office");
      expect(result.terms.linkageKeys.map((key) => key.name)).toEqual([
        "SSN only",
      ]);
    }
  });

  test("a document holding a rule-set citation imports without it", () => {
    const document = JSON.parse(exportLinkageTerms(TERMS, "json")) as Record<
      string,
      unknown
    >;
    document["linkage_rule_set"] = { name: "alcove-default", version: "1.0.0" };
    const result = importLinkageTerms(JSON.stringify(document));
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.terms).not.toHaveProperty("linkageRuleSet");
      expect(result.terms).toEqual(TERMS);
    }
  });
});

describe("importLinkageTerms rejection", () => {
  test("rejects a syntactically broken document with a readable message", () => {
    const result = importLinkageTerms("{ not: valid json or yaml ::: ");
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/JSON or YAML/);
  });

  test("rejects valid JSON that is not linkage terms", () => {
    const result = importLinkageTerms(JSON.stringify({ hello: "world" }));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/not valid/i);
  });

  test("rejects terms with a dangling field reference (referential integrity)", () => {
    // A key element referencing a field that is not declared: the schema's
    // referential-integrity refine rejects it, so import cannot smuggle it in.
    const broken = {
      ...TERMS,
      linkageKeys: [
        { name: "bad", elements: [{ field: "not_a_declared_field" }] },
      ],
    };
    const result = importLinkageTerms(JSON.stringify(broken));
    expect(result.success).toBe(false);
  });

  test("never echoes a parsed value in the error", () => {
    // A hostile identity containing control/markup bytes: it must not appear in
    // the rejection message (the no-echo parse-error contract).
    const hostile = "[31mPWNED[0m<script>";
    const result = importLinkageTerms(
      JSON.stringify({ ...TERMS, algorithm: hostile }),
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).not.toContain("PWNED");
      expect(result.error).not.toContain("script");
    }
  });

  test("forwards a custom refine message without echoing a partner value", () => {
    // readableTermsError forwards issue.message verbatim ONLY for `custom`-code
    // issues, trusting the schema's referential-integrity refines to use static,
    // value-free messages (the useful, safe ones). Pin that contract at the door: a
    // refine fired on a hostile value must show its static message and never the
    // value. A swap target that matches no element identifier triggers such a refine
    // with the hostile target in the offending position.
    const hostile = "HOSTILE<script>VALUE";
    const broken = {
      ...TERMS,
      linkageKeys: [
        { name: "k", elements: [{ field: "ssn" }], swap: [hostile, "ssn"] },
      ],
    };
    const result = importLinkageTerms(JSON.stringify(broken));
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).not.toContain("HOSTILE");
      expect(result.error).not.toContain("script");
      // The static refine message is still forwarded, locating the problem.
      expect(result.error).toMatch(/swap/i);
    }
  });

  test("never echoes a transform params key (a partner-controlled path segment)", () => {
    // The one partner-controlled segment a Zod issue path can include is a transform
    // `params` record key (params is a record over arbitrary keys). An over-long
    // key fails the schema's key-length bound with the key in the issue path; the
    // readable error must locate it ("...params") without echoing the key.
    const hostileKey = "x".repeat(300) + "PWNEDKEY";
    const broken = {
      ...TERMS,
      linkageKeys: [
        {
          name: "k",
          elements: [
            {
              field: "first_name",
              transform: [
                { function: "substring", params: { [hostileKey]: 1 } },
              ],
            },
          ],
        },
      ],
    };
    const result = importLinkageTerms(JSON.stringify(broken));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).not.toContain("PWNEDKEY");
  });

  test("localizes a string-format failure (version regex) without echoing the value", () => {
    // `version` is a `.regex()` field, so a malformed value fails with Zod 4's
    // `invalid_format` code. The readable error must locate it ("version") and use
    // fixed copy ("not in the expected format"), never the hostile value Zod's own
    // message could quote.
    const hostile = "9.9.9<script>PWNED";
    const result = importLinkageTerms(
      JSON.stringify({ ...TERMS, version: hostile }),
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/version/);
      expect(result.error).toMatch(/format/i);
      expect(result.error).not.toContain("PWNED");
      expect(result.error).not.toContain("script");
    }
  });

  test("names a nested offending key as the document writes it", () => {
    // Validation runs on the camelized shape, so the issue path locates this
    // field as `linkageFields.2.constraints.affixesAllowed` -- while the operator
    // is reading the exported document, which writes every one of those keys in
    // snake_case. The rendered error must name the spelling the document has, at
    // every segment of a nested path and not merely at a top-level key.
    const document = JSON.parse(exportLinkageTerms(TERMS, "json")) as {
      linkage_fields: Array<{ constraints?: Record<string, unknown> }>;
    };
    const constraints = document.linkage_fields[2].constraints;
    expect(constraints).toHaveProperty("affixes_allowed");
    constraints!.affixes_allowed = "no";

    const result = importLinkageTerms(JSON.stringify(document));
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain(
        "linkage_fields.2.constraints.affixes_allowed",
      );
      expect(result.error).not.toContain("linkageFields");
      expect(result.error).not.toContain("affixesAllowed");
    }
  });

  test("rejects a JSON document over the parser's structural limits", () => {
    const exported = JSON.parse(exportLinkageTerms(TERMS, "json")) as Record<
      string,
      unknown
    >;
    const wide = Object.fromEntries(
      Array.from({ length: 70_000 }, (_unused, i) => [`k${i}`, 0]),
    );
    const text = JSON.stringify({ ...exported, extra: wide });
    expect(text.length).toBeLessThan(MAX_IMPORT_CHARS);
    const result = importLinkageTerms(text);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/deeper nesting/);
  });

  test("rejects an over-length document before parsing", () => {
    const huge = " ".repeat(MAX_IMPORT_CHARS + 1);
    const result = importLinkageTerms(huge);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toMatch(/too large/i);
  });
});

test("a YAML 1.1 document is imported, and refused where it merges", () => {
  const terms = exportLinkageTerms(TERMS, "json");
  const imported = importLinkageTerms(`%YAML 1.1\n---\n${terms}`);
  expect(imported).toEqual({ success: true, terms: TERMS });
  const merging = importLinkageTerms(`%YAML 1.1\n---\n{<<: ${terms}}`);
  expect(merging).toEqual({
    success: false,
    error:
      "Alcove cannot import this JSON or YAML document. It has a merge key " +
      "(<<) at line 3, column 2. Write out the settings it adds, and try again.",
  });
});

test.each([
  [
    "a repeated key",
    "version: 1.0.0\nversion: 1.0.0\n",
    "a duplicate key at line 2, column 1",
  ],
  [
    "JSON with a bracket missing",
    '{"version": "1.0.0"',
    "an unclosed quote or bracket at line 1, column 20",
  ],
])("%s is refused with its place", (_, text, problem) => {
  expect(importLinkageTerms(text)).toEqual({
    success: false,
    error: `Alcove cannot import this JSON or YAML document. It has ${problem}. Correct it, and try again.`,
  });
});

describe("importLinkageTerms on a step's own settings", () => {
  const withSetting = (setting: string): string =>
    [
      "version: 1.0.0",
      "identity: County Records Office",
      "date: 2026-01-15",
      "algorithm: psi",
      "output: {expects_output: true, share_with_partner: true}",
      "deduplicate: false",
      "linkage_fields: [{name: ssn, type: ssn}]",
      "linkage_keys:",
      "  - name: SSN only",
      "    elements:",
      "      - field: ssn",
      "        transform:",
      "          - function: noop",
      `            params: {provider_options: {a: ${setting}}}`,
      "",
    ].join("\n");

  test.each(["text", "1.5", "[1, {b: true}]", "!!pairs [b: 1]"])(
    "%s is imported",
    (setting) => {
      expect(importLinkageTerms(withSetting(setting))).toMatchObject({
        success: true,
      });
    },
  );

  test.each([
    ["!!omap [b: 1]", "an ordered map"],
    ["!!set {b}", "a set"],
    ["!!timestamp 2026-01-15", "a date"],
    ["!!binary c2Vj", "binary data"],
  ])("%s is refused by the parse", (setting, kind) => {
    const column = 44 + setting.indexOf(" ") + 1;
    expect(importLinkageTerms(withSetting(setting))).toEqual({
      success: false,
      error:
        "Alcove cannot import this JSON or YAML document. It has " +
        `${kind} at line 14, column ${column}. Write it as text in quotes, a ` +
        "list or a map, with no tag, and try again.",
    });
  });

  test.each([".inf", "-.inf", ".nan", "9007199254740993", "-1e300"])(
    "%s is refused by the terms schema",
    (setting) => {
      expect(importLinkageTerms(withSetting(setting))).toMatchObject({
        success: false,
        error: expect.stringContaining("The imported terms are not valid"),
      });
    },
  );
});

describe("importLinkageTerms on a pasted configuration's cleaning steps", () => {
  // A CLI configuration fanning out last names in its cleaning, the shape
  // docs/EXCHANGE_REFERENCE.md documents for split_on.
  const configuration = (standardization: unknown) =>
    stringifyYaml({
      linkage_terms: JSON.parse(exportLinkageTerms(TERMS, "json")),
      standardization,
    });

  test("returns the standardization block beside the terms", () => {
    const result = importLinkageTerms(
      configuration([
        {
          output: "last_name",
          input: "surname",
          steps: [
            { function: "to_upper_case" },
            {
              function: "split_on",
              params: { delimiter: "-", include_original: true },
            },
          ],
        },
      ]),
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.terms).toEqual(TERMS);
    expect(result.standardization).toEqual([
      {
        output: "last_name",
        input: "surname",
        steps: [
          { function: "to_upper_case" },
          {
            function: "split_on",
            params: { delimiter: "-", includeOriginal: true },
          },
        ],
      },
    ]);
  });

  test("a configuration with no standardization block returns none", () => {
    const result = importLinkageTerms(configuration(undefined));
    expect(result.success && result.standardization).toBeUndefined();
  });

  test("an invalid standardization block refuses the import", () => {
    const result = importLinkageTerms(
      configuration([{ output: "last_name", steps: "secret-value-xyz" }]),
    );
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBe(
      "The standardization block in this configuration is not valid: " +
        "standardization.0.input is missing or has the wrong type. (and 1 " +
        "more problem) Correct it, or paste the configuration without it.",
    );
    expect(result.error).not.toContain("secret-value-xyz");
  });

  test("a bare terms document's standardization key is not read", () => {
    // Only a configuration wrapping its terms in linkage_terms has cleaning
    // steps of its own; a terms document has no such block.
    const result = importLinkageTerms(
      JSON.stringify({
        ...(JSON.parse(exportLinkageTerms(TERMS, "json")) as object),
        standardization: [
          {
            output: "last_name",
            input: "last_name",
            steps: [{ function: "to_upper_case" }],
          },
        ],
      }),
    );
    expect(result.success).toBe(true);
    expect(result.success && result.standardization).toBeUndefined();
  });
});

test("an imported document's refusal redacts a private-key mapping key", () => {
  const result = importLinkageTerms(
    JSON.stringify({
      ...JSON.parse(exportLinkageTerms(TERMS, "json")),
      [PEM_MAPPING_KEY]: { a_b: 1, aB: 2 },
    }),
  );
  expect(result.success).toBe(false);
  if (result.success) return;
  expect(result.error).toContain("[redacted private key]");
  expect(pemBodyPartsIn(result.error)).toEqual([]);
});
