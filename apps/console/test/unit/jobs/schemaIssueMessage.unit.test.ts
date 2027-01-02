import { describe, expect, test } from "vitest";
import { z } from "zod";

import { formatFirstIssue, formatIssues } from "@jobs/schemaIssueMessage";
import {
  jobConfigurationHandBackSchema,
  jobConfigurationSettingsSaveSchema,
} from "@alcove/console-job-api/intentSchemas";

import { validLinkageTerms } from "../../utils/jobFixtures";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

const ADMITTED_KEY = "submitted-key";
const REFUSED_KEY = `submitted-key-${"k".repeat(400)}`;

/** The issues of `value` refused by `schema`. */
function issuesOf(schema: z.ZodType, value: unknown) {
  const parsed = schema.safeParse(value);
  if (parsed.success) throw new Error("the schema admitted the value");
  return parsed.error.issues;
}

/** Linkage terms whose first transform takes `params`. */
function termsWithParams(
  params: Record<string, number | Array<number>>,
): LinkageTerms {
  const terms = structuredClone(validLinkageTerms());
  terms.linkageKeys[0].elements[0].transform = [
    { function: "substring", params },
  ];
  return terms;
}

describe("a key of a record in a refused body", () => {
  const saves = [
    {
      save: "a hand-back",
      schema: jobConfigurationHandBackSchema,
      body: { signing: { mode: "none" } },
    },
    {
      save: "a settings save",
      schema: jobConfigurationSettingsSaveSchema,
      body: {},
    },
  ];
  const refusals = [
    { refused: "the key", params: { [REFUSED_KEY]: 1 } },
    {
      refused: "the value under it",
      params: { [ADMITTED_KEY]: Array<number>(5000).fill(1) },
    },
  ];

  test.each(
    saves.flatMap((save) =>
      refusals.map((refusal) => ({ ...save, ...refusal })),
    ),
  )(
    "$save refused for $refused names the record and never the key",
    ({ schema, body, params }) => {
      const issues = issuesOf(schema, {
        ...body,
        linkageTerms: termsWithParams(params),
      });
      const message = formatFirstIssue(issues);
      expect(message).toMatch(
        /^linkageTerms\.linkageKeys\.0\.elements\.0\.transform\.0\.params: /,
      );
      expect(message).not.toContain("submitted-key");
    },
  );

  test("is the body or the root where the record is the whole value", () => {
    const issues = issuesOf(z.record(z.string().max(4), z.number()), {
      [REFUSED_KEY]: 1,
    });
    expect(issues[0].code).toBe("invalid_key");
    expect(formatFirstIssue(issues)).toMatch(/^body: /);
    expect(formatIssues(issues, "server")).toMatch(/^server: /);
    for (const message of [
      formatFirstIssue(issues),
      formatIssues(issues, "server"),
    ])
      expect(message).not.toContain("submitted-key");
  });
});
