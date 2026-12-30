import { describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { handBackSettings } from "@jobs/jobManager";
import { jobConfigurationHandBackSchema } from "@alcove/console-job-api/intentSchemas";
import { mountedConfigurationDocument } from "@jobs/configLoad";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { JobConfigurationHandBack } from "@alcove/console-job-api/intentSchemas";

// The save of an opened webrtc configuration edits it: the own settings the
// steps state otherwise than the file, and the terms.

const PARTNER_FINGERPRINT = "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA";

function webrtcDocument(overrides: Record<string, unknown> = {}): ExchangeSpec {
  return mountedConfigurationDocument(
    stringifyYaml({
      connection: {
        channel: "webrtc",
        role: "inviter",
        server: { host: "broker.example", path: "/peers" },
      },
      linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
      csv_delimiter: "|",
      include_own_columns: "all",
      retention_disposition: "Filed with the 2026 intake.",
      signing: {
        mode: "certificate",
        identity_file: "/home/county/.alcove/identity.json",
        partner_fingerprint: PARTNER_FINGERPRINT,
      },
      ...overrides,
    }),
  );
}

/** The hand-back of a document's own values: what the steps hold when the
 * operator changed nothing. */
function unchangedHandBack(document: ExchangeSpec): JobConfigurationHandBack {
  return jobConfigurationHandBackSchema.parse({
    linkageTerms: document.linkageTerms,
    ...(document.includeOwnColumns !== undefined
      ? { includeOwnColumns: document.includeOwnColumns }
      : {}),
    ...(document.csvDelimiter !== undefined
      ? { csvDelimiter: document.csvDelimiter }
      : {}),
    signing: { mode: document.signing?.mode ?? "none" },
    ...(document.retentionDisposition !== undefined
      ? { retentionDisposition: document.retentionDisposition }
      : {}),
  });
}

describe("the settings a webrtc save writes", () => {
  test("none, where the steps state what the file does", () => {
    const document = webrtcDocument();
    expect(handBackSettings(unchangedHandBack(document), document)).toEqual({});
  });

  test("each setting the steps state otherwise, and null for one they leave out", () => {
    const document = webrtcDocument();
    expect(
      handBackSettings(
        {
          linkageTerms: document.linkageTerms,
          csvDelimiter: "tab",
          includeMatchingKey: true,
          signing: { mode: "none" },
          retentionDisposition: "Destroyed after 90 days.",
        },
        document,
      ),
    ).toEqual({
      csvDelimiter: "tab",
      includeMatchingKey: true,
      includeOwnColumns: null,
      retentionDisposition: "Destroyed after 90 days.",
      signingMode: "none",
    });
  });

  test("the columns that may be blank are written, removed, or left as the file has them", () => {
    const document = webrtcDocument({ allowed_blank_columns: ["ssn"] });
    const changed = (allowedBlankColumns?: Array<string>) =>
      handBackSettings(
        { ...unchangedHandBack(document), allowedBlankColumns },
        document,
      );
    expect(changed(["ssn"])).toEqual({});
    expect(changed(["ssn", "dob"])).toEqual({
      allowedBlankColumns: ["ssn", "dob"],
    });
    expect(changed(undefined)).toEqual({ allowedBlankColumns: null });
  });

  test("a delimiter spelled otherwise than the file but read alike is no change", () => {
    const document = webrtcDocument({ csv_delimiter: "\t" });
    expect(
      handBackSettings(
        { ...unchangedHandBack(document), csvDelimiter: "tab" },
        document,
      ),
    ).toEqual({});
  });

  test("turning signing off writes mode none, and never the partner's pin", () => {
    const document = webrtcDocument();
    expect(
      handBackSettings(
        { ...unchangedHandBack(document), signing: { mode: "none" } },
        document,
      ),
    ).toEqual({ signingMode: "none" });
  });

  test("a file with no signing block stays without one when signing is off", () => {
    const document = webrtcDocument({ signing: undefined });
    expect(
      handBackSettings(
        { ...unchangedHandBack(document), signing: { mode: "none" } },
        document,
      ),
    ).toEqual({});
  });
});

describe("the hand-back body", () => {
  test("refuses a partner pin", () => {
    const document = webrtcDocument();
    expect(
      jobConfigurationHandBackSchema.safeParse({
        ...unchangedHandBack(document),
        signing: {
          mode: "certificate",
          partnerFingerprint: PARTNER_FINGERPRINT,
        },
      }).success,
    ).toBe(false);
  });
});
