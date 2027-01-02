import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { MockInstance } from "vitest";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { localTimeText } from "@alcove/failure-causes/localTime";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { MATCHED_KEY_COLUMN } from "@alcove/exchange/payloadExchange";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { buildCli } from "../../../src/cliParser";
import { saveConfig } from "../../../src/config";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import { DEFAULT_RECORD_BASENAME } from "../../../src/recordFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// `alcove accept URL INVITATION INPUT_FILE` over a kept configuration with no
// stored key, driven through the real yargs builder and handler against a
// partner running `alcove exchange`: the run applies the settings that file
// holds for this party's own result and record, as `alcove exchange` does.
// Filedrop only, since nothing here depends on the channel.

const INVITED_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const RETENTION_NOTE = "Filed in the test share; purged after 90 days.";

// Inference leaves `site_note` undeclared, so it reaches the result only under
// `include_own_columns: all` with no `metadata` block.
const CSV_FIELDS = [
  "ssn",
  "last_name",
  "first_name",
  "date_of_birth",
  "site_note",
];
const ACCEPTOR_CSV =
  `${CSV_FIELDS.join(",")}\n` +
  "531247869,SMITH,JOHN,19900115,north\n" +
  "234567891,JONES,MARY,19850623,south\n" +
  "345678901,BROWN,ROBERT,19920815,east\n";
const INVITER_CSV =
  "ssn,last_name,first_name,date_of_birth\n" +
  "531247869,SMITH,JOHN,19900115\n" +
  "234567891,JONES,MARY,19850624\n" +
  "456789012,WHITE,JAMES,19880520\n";
const PROVISION_ROWS = [
  {
    ssn: "223456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
    site_note: "west",
  },
];

let work: string;
let exitSpy: MockInstance<typeof process.exit> | undefined;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-accept-settings-"));
  exitSpy = captureProcessExit();
});

afterEach(() => {
  exitSpy?.mockRestore();
  exitSpy = undefined;
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

async function runCli(argv: string[]): Promise<void> {
  await buildCli(argv).exitProcess(false).fail(false).parseAsync();
}

async function runBoth(argvA: string[], argvB: string[]): Promise<void> {
  const results = await Promise.allSettled([runCli(argvA), runCli(argvB)]);
  const reasons = results
    .filter((r) => r.status === "rejected")
    .map((r) => (r as PromiseRejectedResult).reason);
  if (reasons.length === 1) throw reasons[0];
  if (reasons.length > 1)
    throw new AggregateError(reasons, "both parties failed");
}

type KeptSettings = Pick<
  ExchangeSpec,
  | "includeOwnColumns"
  | "includeMatchingKey"
  | "retentionDisposition"
  | "signing"
  | "authentication"
>;
type DataBlock = "metadata" | "standardization";

async function provision(params: {
  settings: KeptSettings;
  /** The kept file's own `linkage_terms.deduplicate`. */
  deduplicate?: boolean;
  /** The kept file's own `linkage_terms.output`, where it is not the one the
   * invitation's terms leave this party. */
  output?: LinkageTerms["output"];
  acceptorCsv?: string;
  blocks?: ReadonlyArray<DataBlock>;
  linkageStrategy?: "cascade" | "single-pass";
}) {
  const {
    settings,
    deduplicate = false,
    output,
    acceptorCsv = ACCEPTOR_CSV,
    blocks = ["metadata"],
    linkageStrategy = "cascade",
  } = params;
  const drop = path.join(work, "drop");
  fs.mkdirSync(drop);
  const input = path.join(work, "acceptor.csv");
  const partnerInput = path.join(work, "inviter.csv");
  fs.writeFileSync(input, acceptorCsv);
  fs.writeFileSync(partnerInput, INVITER_CSV);

  const prepared = prepareForExchange(
    {},
    "acceptor",
    PROVISION_ROWS,
    CSV_FIELDS,
  );
  const linkageTerms = { ...prepared.linkageTerms, linkageStrategy };
  const connection = {
    channel: "filedrop" as const,
    path: drop,
    options: { pollIntervalMs: 1 },
  };
  const config = path.join(work, "acceptor.yaml");
  const partnerConfig = path.join(work, "inviter.yaml");
  saveConfig(config, {
    connection,
    linkageTerms: {
      ...linkageTerms,
      deduplicate,
      ...(output !== undefined && { output }),
    },
    ...(blocks.includes("metadata") && { metadata: prepared.metadata }),
    ...(blocks.includes("standardization") && {
      standardization: getDefaultStandardization(
        prepared.metadata,
        linkageTerms,
        { dateInputFormat: "YYYYMMDD" },
      ),
    }),
    ...settings,
  });
  const partnerTerms = { ...linkageTerms, identity: "inviter" };
  saveConfig(partnerConfig, { connection, linkageTerms: partnerTerms });
  const partnerKey = path.join(work, "inviter.key");
  saveKeyFile(partnerKey, { sharedSecret: INVITED_SECRET });
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const invitation = await encodeInvitation({
    version: "1",
    linkageTerms: partnerTerms,
    sharedSecret: INVITED_SECRET,
    expires,
  });

  const keyFile = path.join(work, "acceptor.key");
  const files = ["--config-file", config, "--key-file", keyFile];
  const pace = ["--peer-timeout", "30s", "--polling-frequency", "10ms"];
  return {
    drop,
    config,
    keyFile,
    expires,
    acceptWithoutRunning: [
      "accept",
      invitation,
      "--consent-to-terms",
      ...files,
      "--log-level",
      "silent",
    ],
    accept: (out: string, extra: string[] = [], logLevel = "silent") => [
      "accept",
      pathToFileURL(drop).href,
      invitation,
      input,
      out,
      "--consent-to-terms",
      ...files,
      ...pace,
      "--log-level",
      logLevel,
      ...extra,
    ],
    exchange: (out: string, logLevel = "silent") => [
      "exchange",
      input,
      out,
      ...files,
      ...pace,
      "--log-level",
      logLevel,
    ],
    partner: (out: string) => [
      "exchange",
      partnerInput,
      out,
      "--config-file",
      partnerConfig,
      "--key-file",
      partnerKey,
      "--no-record",
      ...pace,
      "--log-level",
      "silent",
    ],
  };
}

function resultText(dir: string): string {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.startsWith("alcove-results-"));
  expect(files).toHaveLength(1);
  return fs.readFileSync(path.join(dir, files[0]), "utf8");
}

const headerOf = (dir: string): string[] =>
  resultText(dir).split("\n")[0].split(",");

function recordOf(dir: string): Record<string, unknown> {
  const files = fs
    .readdirSync(dir)
    .filter(
      (name) =>
        name.startsWith(`${DEFAULT_RECORD_BASENAME}-`) &&
        !name.endsWith(".keys.json"),
    );
  expect(files).toHaveLength(1);
  return JSON.parse(
    fs.readFileSync(path.join(dir, files[0]), "utf8"),
  ) as Record<string, unknown>;
}

const cases: Array<{
  declares: string;
  blocks: ReadonlyArray<DataBlock>;
  writesUndeclared: boolean;
}> = [
  { declares: "metadata", blocks: ["metadata"], writesUndeclared: false },
  {
    declares: "standardization alone",
    blocks: ["standardization"],
    writesUndeclared: true,
  },
  {
    declares: "neither data block",
    blocks: [],
    writesUndeclared: true,
  },
];

test.each(cases)(
  "an online acceptance over a kept file declaring $declares writes the result alcove exchange writes from it",
  async ({ blocks, writesUndeclared }) => {
    const { accept, exchange, partner } = await provision({
      settings: {
        includeOwnColumns: "all",
        includeMatchingKey: true,
        retentionDisposition: RETENTION_NOTE,
      },
      blocks,
    });
    const accepted = path.join(work, "accepted");
    const exchanged = path.join(work, "exchanged");

    await runBoth(accept(accepted), partner(path.join(work, "partner-1")));
    await runBoth(exchange(exchanged), partner(path.join(work, "partner-2")));

    const header = headerOf(exchanged);
    expect(header).toContain("last_name");
    expect(header.includes("site_note")).toBe(writesUndeclared);
    expect(header.at(-1)).toBe(MATCHED_KEY_COLUMN);
    expect(resultText(accepted)).toBe(resultText(exchanged));
    expect(recordOf(exchanged).retentionDisposition).toBe(RETENTION_NOTE);
    expect(recordOf(accepted).retentionDisposition).toBe(RETENTION_NOTE);
  },
  90_000,
);

test.each([
  { flag: "--include-matching-key", configured: false, written: true },
  { flag: "--no-include-matching-key", configured: true, written: false },
])(
  "$flag overrides include_matching_key: $configured on an online acceptance over a kept file",
  async ({ flag, configured, written }) => {
    const { accept, partner } = await provision({
      settings: { includeMatchingKey: configured },
    });
    const accepted = path.join(work, "accepted");

    await runBoth(
      accept(accepted, [flag, "--no-record"]),
      partner(path.join(work, "partner")),
    );

    expect(headerOf(accepted).includes(MATCHED_KEY_COLUMN)).toBe(written);
  },
  90_000,
);

test.each([
  {
    configured: true,
    flags: [],
    cardinality: "many-to-one",
    smithRows: 2,
  },
  {
    configured: false,
    flags: ["--deduplicate"],
    cardinality: "one-to-one",
    smithRows: 0,
  },
])(
  "linkage_terms.deduplicate: $configured governs an online acceptance over a kept file given $flags",
  async ({ configured, flags, cardinality, smithRows }) => {
    const { accept, exchange, partner } = await provision({
      settings: { includeOwnColumns: "all" },
      deduplicate: configured,
      acceptorCsv: `${ACCEPTOR_CSV}531247869,SMITH,JOHN,19900115,west\n`,
    });
    const accepted = path.join(work, "accepted");
    const exchanged = path.join(work, "exchanged");

    await runBoth(
      accept(accepted, flags),
      partner(path.join(work, "partner-1")),
    );
    await runBoth(exchange(exchanged), partner(path.join(work, "partner-2")));

    expect(resultText(accepted).match(/SMITH/g) ?? []).toHaveLength(smithRows);
    expect(resultText(accepted)).toBe(resultText(exchanged));
    for (const dir of [accepted, exchanged])
      expect(recordOf(dir).governance).toMatchObject({
        matching: {
          localDeduplicate: configured,
          partnerDeduplicate: false,
          cardinality,
        },
      });
  },
  90_000,
);

test("authentication.token_max_age_days of a kept file sets the expiry of the key an online acceptance saves", async () => {
  const { accept, partner, keyFile } = await provision({
    settings: { authentication: { tokenMaxAgeDays: 30 } },
  });
  const earliest = Date.now() + 30 * 86_400_000;

  await runBoth(
    accept(path.join(work, "accepted")),
    partner(path.join(work, "partner")),
  );

  const expires = loadKeyFile(keyFile)?.expires;
  expect(Date.parse(expires ?? "")).toBeGreaterThanOrEqual(earliest);
  expect(Date.parse(expires ?? "")).toBeLessThan(earliest + 3_600_000);
}, 90_000);

test.each([{ tokenMaxAgeDays: 30 }, { tokenMaxAgeDays: undefined }])(
  "the first exchange after an acceptance that ran none replaces the invitation's expiry, token_max_age_days: $tokenMaxAgeDays",
  async ({ tokenMaxAgeDays }) => {
    const { acceptWithoutRunning, exchange, partner, keyFile, expires } =
      await provision({
        settings:
          tokenMaxAgeDays === undefined
            ? {}
            : { authentication: { tokenMaxAgeDays } },
      });
    await runCli(acceptWithoutRunning);
    expect(loadKeyFile(keyFile)).toMatchObject({
      sharedSecret: INVITED_SECRET,
      expires,
    });
    const before = Date.now();

    await runBoth(
      exchange(path.join(work, "exchanged")),
      partner(path.join(work, "partner")),
    );

    const rotated = loadKeyFile(keyFile);
    expect(rotated?.sharedSecret).not.toBe(INVITED_SECRET);
    if (tokenMaxAgeDays === undefined) {
      expect(rotated?.expires).toBeUndefined();
      return;
    }
    const stamped = Date.parse(rotated?.expires ?? "");
    const limit = tokenMaxAgeDays * 86_400_000;
    expect(stamped).toBeGreaterThanOrEqual(before + limit);
    expect(stamped).toBeLessThanOrEqual(Date.now() + limit);
  },
  90_000,
);

test("a first exchange after the accepted invitation's expiry is refused before any connection", async () => {
  const { acceptWithoutRunning, exchange, drop, keyFile, expires } =
    await provision({ settings: {} });
  await runCli(acceptWithoutRunning);
  const stored = fs.readFileSync(keyFile, "utf8");
  const stdio = captureStdio();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(expires) + 1_000);
  try {
    await expect(
      runCli(exchange(path.join(work, "exchanged"), "error")),
    ).rejects.toThrow("exit:64");
  } finally {
    vi.useRealTimers();
    stdio.restore();
  }
  expect(stdio.stderrWrites.join("")).toContain(
    `expired ${localTimeText(expires)}, so no exchange was attempted.`,
  );
  expect(fs.readdirSync(drop)).toEqual([]);
  expect(fs.readFileSync(keyFile, "utf8")).toBe(stored);
}, 30_000);

test.each<{
  setting: string;
  provisioned: Parameters<typeof provision>[0];
  refusal: string;
}>([
  {
    setting: "include_matching_key on a kept single-pass file",
    provisioned: {
      settings: { includeMatchingKey: true },
      linkageStrategy: "single-pass",
    },
    refusal:
      "include_matching_key is set on an exchange that tries all keys at once",
  },
  {
    setting: "a kept linkage_terms.output every later run would be refused on",
    provisioned: {
      settings: {},
      output: { expectsOutput: true, shareWithPartner: false },
    },
    refusal:
      "linkage_terms.output.share_with_partner: existing false vs required true",
  },
  {
    setting: "a placeholder retention_disposition in a kept file",
    provisioned: { settings: { retentionDisposition: "REPLACE_WITH_NOTE" } },
    refusal:
      "still has a REPLACE_WITH_... placeholder as retention_disposition",
  },
])(
  "$setting is refused on an online acceptance before the partner is contacted",
  async ({ provisioned, refusal }) => {
    const { accept, drop, config, keyFile } = await provision(provisioned);
    const before = fs.readFileSync(config, "utf8");
    const stdio = captureStdio();
    try {
      await expect(
        runCli(accept(path.join(work, "accepted"), [], "error")),
      ).rejects.toThrow("exit:64");
    } finally {
      stdio.restore();
    }
    expect(stdio.stderrWrites.join("")).toContain(refusal);
    expect(fs.readdirSync(drop)).toEqual([]);
    expect(fs.readFileSync(config, "utf8")).toBe(before);
    expect(fs.existsSync(keyFile)).toBe(false);
  },
  30_000,
);
