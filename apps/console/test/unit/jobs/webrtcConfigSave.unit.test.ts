import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { configSetArgv, runConfigSetChild } from "@jobs/settingsChild";
import { handBackSettings } from "@jobs/jobManager";
import { jobConfigurationHandBackSchema } from "@alcove/console-job-api/intentSchemas";
import { mountedConfigurationDocument } from "@jobs/configLoad";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { STUB_CLI_PATH } from "../../utils/jobFixtures";

import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { JobConfigurationHandBack } from "@alcove/console-job-api/intentSchemas";

// The save of an opened webrtc configuration runs `alcove config set` on it:
// the own settings the steps state otherwise than the file, and the terms
// through a file the console writes and removes.

const PARTNER_FINGERPRINT = "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA";

const { scratchDir, cleanup } = trackScratchDirs();

afterEach(() => {
  cleanup();
});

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
          signing: { mode: "session-derived" },
          retentionDisposition: "Destroyed after 90 days.",
        },
        document,
      ),
    ).toEqual({
      csvDelimiter: "tab",
      includeMatchingKey: true,
      includeOwnColumns: null,
      retentionDisposition: "Destroyed after 90 days.",
      signingMode: "session-derived",
    });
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

describe("the alcove config set argv of a webrtc save", () => {
  test("gives the identity file and the terms file after the settings", () => {
    expect(
      configSetArgv({
        binaryPath: "/opt/alcove/index.js",
        configPath: "/data/alcove.yaml",
        settings: { csvDelimiter: ";" },
        identityFile: "/data/.alcove-signing-identity.json",
        termsPath: "/tmp/alcove-config-set-x/terms.yaml",
      }),
    ).toEqual([
      "/opt/alcove/index.js",
      "config",
      "set",
      "--config-file=/data/alcove.yaml",
      "--csv-delimiter=;",
      "--identity-file=/data/.alcove-signing-identity.json",
      "--terms-file=/tmp/alcove-config-set-x/terms.yaml",
    ]);
  });

  test("the terms file is removed after a refusal too", async () => {
    const record = path.join(scratchDir("record"), "config-set.json");
    const configPath = path.join(scratchDir("folder"), "alcove.yaml");
    fs.writeFileSync(configPath, "connection: {}\n");
    expect(
      await runConfigSetChild({
        binaryPath: STUB_CLI_PATH,
        configPath,
        settings: {},
        terms: { linkageTerms: getDefaultLinkageTerms("County Health") },
        cwd: path.dirname(configPath),
        childEnv: {
          STUB_CONFIG_SET_RECORD_FILE: record,
          STUB_CONFIG_SET_EXIT_CODE: "65",
          STUB_CONFIG_SET_STDERR: "alcove: would not load\n",
        },
      }),
    ).toEqual({ kind: "refused", stderrTail: expect.anything() });
    const { argv } = JSON.parse(fs.readFileSync(record, "utf8")) as {
      argv: Array<string>;
    };
    const termsPath = argv.at(-1)!.slice("--terms-file=".length);
    expect(fs.existsSync(path.dirname(termsPath))).toBe(false);
  });
});
