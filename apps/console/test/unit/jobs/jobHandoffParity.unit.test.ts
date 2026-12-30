import { describe, expect, test } from "vitest";

import { parse as parseYaml } from "yaml";

import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { serializeExchangeDocument } from "@alcove/exchange-file/exchangeDocument";

import {
  HANDOFF_CREDENTIAL_PATH_PLACEHOLDER,
  HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
  buildJobHandoff,
} from "@jobs/handoff";
import { composeSftpConfigDocument } from "@jobs/intentConfig";
import { jobCreateIntentSchema } from "@alcove/console-job-api/intentSchemas";

import {
  TEST_HOST_KEY_FINGERPRINT,
  testSftpServerEntry,
  validSftpIntent,
  validZeroSetupSftpIntent,
} from "../../utils/jobFixtures";

import type {
  JobExchangeOptions,
  JobSftpExchangeIntent,
  JobZeroSetupSftpIntent,
} from "@alcove/console-job-api/intentSchemas";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/**
 * The graduation invariant, pinned against drift: everything the console lets an
 * operator author reaches the recurring run -- the `alcove.yaml` a mint writes
 * into the working folder, which the scheduled `alcove exchange` runs on, or
 * the zero-setup mode's command line -- and the composed configuration stays
 * one format with one validator, the library's.
 *
 * The enumerations below are `Record`s keyed by the authoring surface's own
 * TYPES, so a field added to {@link JobExchangeOptions} or to either intent
 * leaves this file failing to compile until someone states where it graduates
 * (or why it does not). The assertions then drive the real composers over a
 * MAXIMAL intent -- every authorable field set to a non-default value -- so an
 * enumerated route that stops working fails here rather than at an operator's
 * first scheduled run.
 */

/** Where one authorable member is stated for the recurring run. */
type HandoffRoute =
  /** A top-level key of the composed `alcove.yaml`. */
  | { carries: "configKey"; key: string }
  /** An exact token of the zero-setup command line. */
  | { carries: "argvToken"; token: string }
  /** The connection's tuning block, routed member by member by
   * {@link TUNING_OPTION_ROUTES}. */
  | { carries: "tuningOptions" }
  /** Not passed, for the stated reason. */
  | { carries: "nothing"; because: string };

/** How one tuning option graduates: as a configuration key on the exchange
 * mode's document, and -- where the CLI has a flag for it -- as that flag on the
 * zero-setup command line. */
type TuningRoute =
  | { configKey: string; flag: string }
  | { configKey: string; flag: null; because: string };

/** Every tuning option the console can author, with the value the maximal intent
 * below sets it to. Typed `Required<...>`, so an option added to the surface
 * without a value here fails to compile. */
const MAXIMAL_OPTIONS: Required<JobExchangeOptions> = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
  peerId: "clinic-a",
  pollIntervalMs: 600_000,
  peerTimeoutMs: 7_200_000,
  inactivityTimeoutMs: 5_400_000,
  serverConnectTimeoutMs: 45_000,
  maxReconnectAttempts: 12,
  connectionPerPoll: true,
  writeWithoutRenaming: true,
  ignoreFilesOlderThanMs: 10_800_000,
};

/** Where each of those options graduates, for the values above. */
const TUNING_OPTION_ROUTES: Record<
  keyof Required<JobExchangeOptions>,
  TuningRoute
> = {
  retainFiles: { configKey: "retain_files", flag: "--retain-files" },
  locklessRendezvous: {
    configKey: "lockless_rendezvous",
    flag: "--lockless-rendezvous",
  },
  timestampInFilename: {
    configKey: "timestamp_in_filename",
    flag: "--timestamp-in-filename",
  },
  peerId: { configKey: "peer_id", flag: "--peer-id=clinic-a" },
  pollIntervalMs: {
    configKey: "poll_interval_ms",
    flag: "--polling-frequency=600000ms",
  },
  peerTimeoutMs: { configKey: "peer_timeout_ms", flag: "--peer-timeout=7200s" },
  inactivityTimeoutMs: {
    configKey: "inactivity_timeout_ms",
    flag: "--inactivity-timeout=5400s",
  },
  serverConnectTimeoutMs: {
    configKey: "server_connect_timeout_ms",
    flag: "--connection-timeout=45s",
  },
  maxReconnectAttempts: {
    configKey: "max_reconnect_attempts",
    flag: "--max-reconnect-attempts=12",
  },
  connectionPerPoll: {
    configKey: "connection_per_poll",
    flag: "--connection-per-poll",
  },
  writeWithoutRenaming: {
    configKey: "write_without_renaming",
    flag: "--write-without-renaming",
  },
  ignoreFilesOlderThanMs: {
    configKey: "ignore_files_older_than_ms",
    flag: "--ignore-files-older-than=10800s",
  },
};

const MAXIMAL_METADATA: Metadata = [
  { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
  { name: "notes", type: "other", role: "payload", isPayload: true },
];

const MAXIMAL_STANDARDIZATION: Standardization = [
  { output: "ssn", input: "ssn", steps: [{ function: "trim" }] },
];

/** A schema-valid shared secret whose base64 run is distinct from the all-`A`
 * host-key fingerprint, so an absent-from-the-document assertion is neither
 * satisfied nor defeated by the pin sitting beside it. */
const DISTINCT_SECRET = "b".repeat(42) + "A";

/** The container-internal paths the working folder's `alcove.yaml` names, none
 * of which may appear in a hand-off read on another machine. */
const CONTAINER_SIGNING_IDENTITY = "/data/jobs/job-7/signing-identity.json";
/** The container-internal credential reference the authored server entry holds. */
const CONTAINER_CREDENTIAL_PATH = "@/etc/alcove/prod-east-password";

/** An sftp exchange intent with every authorable field set. */
function maximalExchangeIntent(): JobSftpExchangeIntent {
  return validSftpIntent({
    sharedSecret: DISTINCT_SECRET,
    metadata: MAXIMAL_METADATA,
    standardization: MAXIMAL_STANDARDIZATION,
    side: "inviter",
    options: MAXIMAL_OPTIONS,
    eventStream: true,
    diagnosticRun: true,
    sweepExchangeFiles: true,
    signing: { mode: "certificate" },
    retentionDisposition: "Filed with the 2026 intake, kept seven years.",
    includeOwnColumns: "all",
    includeMatchingKey: true,
    allowedBlankColumns: ["ssn, last four"],
    csvDelimiter: "|",
    tokenMaxAgeDays: 30,
  });
}

/** An sftp zero-setup intent with every authorable field set. */
function maximalZeroSetupIntent(): JobZeroSetupSftpIntent {
  return validZeroSetupSftpIntent({
    options: MAXIMAL_OPTIONS,
    eventStream: true,
    diagnosticRun: true,
    sweepExchangeFiles: true,
    identity: "County Health",
    linkageStrategy: "single-pass",
    deduplicate: true,
    csvDelimiter: "|",
    allowedBlankColumns: ["ssn, last four", "-ssn", '"ssn"'],
  });
}

/** Every field of an sftp exchange intent, and where it graduates. */
const EXCHANGE_INTENT_ROUTES: Record<
  keyof Required<JobSftpExchangeIntent>,
  HandoffRoute
> = {
  mode: {
    carries: "nothing",
    because: "it selects a run of the working folder's files",
  },
  channel: { carries: "configKey", key: "connection" },
  linkageTerms: { carries: "configKey", key: "linkage_terms" },
  sharedSecret: {
    carries: "nothing",
    because:
      "alcove invite and alcove accept write it into the key file the hand-off " +
      "tells the operator to copy; no hand-off carries it",
  },
  inputCsv: {
    carries: "nothing",
    because:
      "the input is a positional of the fixed run command the hand-off prints, " +
      "not a value the template carries",
  },
  inputFile: {
    carries: "nothing",
    because:
      "a reference to a file in the appliance's mount; the scheduling machine " +
      "has its own, named by the fixed run command's positional",
  },
  metadata: { carries: "configKey", key: "metadata" },
  standardization: { carries: "configKey", key: "standardization" },
  side: {
    carries: "nothing",
    because:
      "it names this party's side, which the files a run reads already fix",
  },
  mountedConfigurationOpened: {
    carries: "nothing",
    because:
      "it says which control started the run of the working folder's files, " +
      "not what the exchange does",
  },
  options: { carries: "tuningOptions" },
  eventStream: {
    carries: "nothing",
    because:
      "it selects how the APPLIANCE watches this run (the machine-readable " +
      "event stream the console's own surface folds), not what the exchange does",
  },
  diagnosticRun: {
    carries: "nothing",
    because:
      "a per-run diagnostic whose log lands at a container path; a schedule " +
      "asks for one on the command line when it needs one",
  },
  sweepExchangeFiles: {
    carries: "nothing",
    because:
      "a per-run recovery action over a directory this run met, not a setting " +
      "a recurring run repeats",
  },
  signing: { carries: "configKey", key: "signing" },
  retentionDisposition: { carries: "configKey", key: "retention_disposition" },
  includeOwnColumns: { carries: "configKey", key: "include_own_columns" },
  includeMatchingKey: { carries: "configKey", key: "include_matching_key" },
  allowedBlankColumns: { carries: "configKey", key: "allowed_blank_columns" },
  csvDelimiter: { carries: "configKey", key: "csv_delimiter" },
  tokenMaxAgeDays: { carries: "configKey", key: "authentication" },
};

/** Every field of an sftp zero-setup intent, and where it graduates. */
const ZERO_SETUP_INTENT_ROUTES: Record<
  keyof Required<JobZeroSetupSftpIntent>,
  HandoffRoute
> = {
  mode: {
    carries: "nothing",
    because: "it selects a command line over the working folder's files",
  },
  channel: {
    carries: "nothing",
    because:
      "it selects the connection locator, which the command's own positional " +
      "carries as a placeholder",
  },
  // The input SOURCE does not travel -- the console's mount is not the
  // scheduling machine's -- but the command holds a positional for it, under
  // the fixed name the hand-off tells the operator to use.
  inputCsv: { carries: "argvToken", token: "input.csv" },
  inputFile: { carries: "argvToken", token: "input.csv" },
  options: { carries: "tuningOptions" },
  eventStream: {
    carries: "nothing",
    because:
      "it selects how the APPLIANCE watches this run (the machine-readable " +
      "event stream the console's own surface folds), not what the exchange does",
  },
  diagnosticRun: {
    carries: "nothing",
    because:
      "a per-run diagnostic whose log lands at a container path; a schedule " +
      "asks for one on the command line when it needs one",
  },
  sweepExchangeFiles: {
    carries: "nothing",
    because:
      "a per-run recovery action over a directory this run met, not a setting " +
      "a recurring run repeats",
  },
  identity: { carries: "argvToken", token: "--identity=County Health" },
  linkageStrategy: {
    carries: "argvToken",
    token: "--linkage-strategy=single-pass",
  },
  deduplicate: { carries: "argvToken", token: "--deduplicate" },
  csvDelimiter: { carries: "argvToken", token: "--csv-delimiter=|" },
  allowedBlankColumns: {
    carries: "argvToken",
    token: "--allow-blank-column=ssn, last four",
  },
};

/** `intent`'s configuration as a mint hands it to `alcove invite`. */
function mintedYaml(intent: JobSftpExchangeIntent): string {
  return composeSftpConfigDocument(
    intent,
    testSftpServerEntry(),
    CONTAINER_SIGNING_IDENTITY,
  );
}

/** The maximal exchange's configuration. */
function maximalExchangeYaml(): string {
  return mintedYaml(maximalExchangeIntent());
}

/** What the manager knows of either maximal run. */
const RUN_FACTS = {
  credentialPasted: false,
  filedropSplit: false,
  credentials: testSftpServerEntry(),
} as const;

/** The maximal zero-setup hand-off's command tokens. */
function maximalZeroSetupArgv(): Array<string> {
  const handoff = buildJobHandoff(
    maximalZeroSetupIntent(),
    testSftpServerEntry(),
    RUN_FACTS,
  );
  if (handoff.template.kind !== "command")
    throw new Error("a zero-setup hand-off composed no command template");
  return handoff.template.argv;
}

describe("every authorable option graduates into the hand-off", () => {
  test("the maximal intents are ones a client can actually author", () => {
    // The enumerations are only worth what they are enumerated over: an intent
    // the create route would refuse is not an authoring surface at all.
    expect(
      jobCreateIntentSchema.safeParse(maximalExchangeIntent()).success,
    ).toBe(true);
    expect(
      jobCreateIntentSchema.safeParse(maximalZeroSetupIntent()).success,
    ).toBe(true);
  });

  test("each tuning option reaches the exchange configuration's options block", () => {
    const options = (
      parseYaml(maximalExchangeYaml()) as {
        connection: { options: Record<string, unknown> };
      }
    ).connection.options;
    for (const [field, route] of Object.entries(TUNING_OPTION_ROUTES))
      expect({ field, value: options[route.configKey] }).toEqual({
        field,
        value: MAXIMAL_OPTIONS[field as keyof JobExchangeOptions],
      });
  });

  test("each tuning option with a flag reaches the zero-setup command line", () => {
    const argv = maximalZeroSetupArgv();
    for (const [field, route] of Object.entries(TUNING_OPTION_ROUTES)) {
      if (route.flag === null) {
        expect({ field, because: route.because.length > 0 }).toEqual({
          field,
          because: true,
        });
        continue;
      }
      expect({ field, present: argv.includes(route.flag) }).toEqual({
        field,
        present: true,
      });
    }
  });

  test("the exchange configuration's keys are exactly the routed ones", () => {
    // Two-way: an authorable field routed to a key the file does not hold
    // fails, and a key appearing in the file that no authorable field routes
    // to fails -- which is what would catch a console-only key. The format
    // version is the writer's, stated in every file whatever was authored.
    const routedKeys = Object.values(EXCHANGE_INTENT_ROUTES)
      .filter((route) => route.carries === "configKey")
      .map((route) => route.key);
    expect(
      Object.keys(parseYaml(maximalExchangeYaml()) as object).sort(),
    ).toEqual([...routedKeys, "format_version"].sort());
  });

  test("the zero-setup command is exactly the routed tokens", () => {
    // The whole command, in order: the connection portion the authored server
    // composes, then the tuning flags, the two selectors, and the positionals.
    expect(maximalZeroSetupArgv()).toEqual([
      "alcove",
      "sftp://sftp.example.org:2222/exchange",
      "--server-username=linkage",
      `--server-password=${HANDOFF_CREDENTIAL_PATH_PLACEHOLDER}`,
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
      "--retain-files",
      "--lockless-rendezvous",
      "--timestamp-in-filename",
      "--peer-id=clinic-a",
      "--polling-frequency=600000ms",
      "--peer-timeout=7200s",
      "--inactivity-timeout=5400s",
      "--connection-timeout=45s",
      "--max-reconnect-attempts=12",
      "--ignore-files-older-than=10800s",
      "--connection-per-poll",
      "--write-without-renaming",
      "--identity=County Health",
      "--linkage-strategy=single-pass",
      "--deduplicate",
      "--csv-delimiter=|",
      "--allow-blank-column=ssn, last four",
      "--allow-blank-column=-ssn",
      `--allow-blank-column=""ssn""`,
      "--log-file=exchange.log",
      "input.csv",
      "./",
    ]);
  });

  test("each zero-setup selector reaches the command line", () => {
    const argv = maximalZeroSetupArgv();
    for (const [field, route] of Object.entries(ZERO_SETUP_INTENT_ROUTES)) {
      if (route.carries === "argvToken")
        expect({ field, present: argv.includes(route.token) }).toEqual({
          field,
          present: true,
        });
      else if (route.carries === "nothing")
        expect({ field, because: route.because.length > 0 }).toEqual({
          field,
          because: true,
        });
    }
  });

  test("the linkage strategy graduates on the exchange mode inside the terms", () => {
    // The exchange mode has no `--linkage-strategy` of its own: the strategy is
    // part of the linkage terms both parties agreed on, and the file holds
    // them as they ran.
    // Without the matched-key column, which single-pass terms refuse.
    const { includeMatchingKey: _matchingKey, ...maximal } =
      maximalExchangeIntent();
    const intent = {
      ...maximal,
      linkageTerms: {
        ...maximal.linkageTerms,
        linkageStrategy: "single-pass" as const,
      },
    };
    expect(
      (
        parseYaml(mintedYaml(intent)) as {
          linkage_terms: { linkage_strategy: string };
        }
      ).linkage_terms.linkage_strategy,
    ).toBe("single-pass");
  });

  test("the tab delimiter renders as the word `tab` on the zero-setup command line", () => {
    // A literal tab is invisible in a copied command and a paste can drop it,
    // so the hand-off spells it as the word the CLI reads back as the
    // character (`normalizeCsvDelimiter`, packages/csv/src/csvDelimiter.ts).
    const intent = maximalZeroSetupIntent();
    intent.csvDelimiter = "\t";
    const handoff = buildJobHandoff(intent, testSftpServerEntry(), RUN_FACTS);
    if (handoff.template.kind !== "command")
      throw new Error("a zero-setup hand-off composed no command template");
    expect(handoff.template.argv).toContain("--csv-delimiter=tab");
    expect(maximalZeroSetupArgv()).toContain("--csv-delimiter=|");
  });

  test("a quoted identity keeps its quote marks on the zero-setup command line", () => {
    // The CLI's argument parser takes one pair of matching quotes off a flag's
    // value, so a name typed with its own quotes gains a pair for it to take.
    const intent = maximalZeroSetupIntent();
    intent.identity = '"Agency A"';
    const handoff = buildJobHandoff(intent, testSftpServerEntry(), RUN_FACTS);
    if (handoff.template.kind !== "command")
      throw new Error("a zero-setup hand-off composed no command template");
    expect(handoff.template.argv).toContain('--identity=""Agency A""');
  });
});

describe("the composed config stays one format with one validator", () => {
  test("the document parses through the same library entry point the CLI loads with", () => {
    // `loadConfig` (apps/cli/src/commands/exchange.ts) parses the operator's
    // alcove.yaml through @alcove/exchange-file's parseExchangeSpec and nothing else, so a
    // document that survives this parse is one the CLI loads.
    expect(() =>
      parseExchangeSpec(parseYaml(maximalExchangeYaml())),
    ).not.toThrow();
  });

  test("the document contains no key outside the library's schema", () => {
    // Re-serializing the library's own parse of the document through the writer
    // the CLI's saveConfig uses reproduces it byte for byte: nothing in the
    // document is outside the schema (it would be dropped), nothing the schema
    // fills in is missing from it, and the guidance comments are the CLI's.
    const yaml = maximalExchangeYaml();
    expect(serializeExchangeDocument(parseExchangeSpec(parseYaml(yaml)))).toBe(
      yaml,
    );
  });

  test("the authored values survive the round trip unchanged", () => {
    const spec = parseExchangeSpec(parseYaml(maximalExchangeYaml()));
    const intent = maximalExchangeIntent();
    expect(spec.linkageTerms).toEqual(intent.linkageTerms);
    expect(spec.metadata).toEqual(MAXIMAL_METADATA);
    expect(spec.standardization).toEqual(MAXIMAL_STANDARDIZATION);
    expect(spec.retentionDisposition).toBe(intent.retentionDisposition);
    expect(spec.signing?.mode).toBe("certificate");
    expect(spec.signing?.partnerFingerprint).toBeUndefined();
    expect(spec.connection.options).toMatchObject({
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
      peerId: "clinic-a",
      pollIntervalMs: 600_000,
      peerTimeoutMs: 7_200_000,
      inactivityTimeoutMs: 5_400_000,
      serverConnectTimeoutMs: 45_000,
      maxReconnectAttempts: 12,
      connectionPerPoll: true,
      writeWithoutRenaming: true,
    });
  });
});

describe("the placeholder invariants hold over every authorable option", () => {
  test("the maximal exchange configuration and hand-off contain no secret, and the hand-off no container path", () => {
    const intent = maximalExchangeIntent();
    const yaml = maximalExchangeYaml();
    // The file the mint writes names this console's own paths, and the
    // hand-off a placeholder for each.
    expect(yaml).toContain(CONTAINER_SIGNING_IDENTITY);
    expect(yaml).toContain(CONTAINER_CREDENTIAL_PATH);
    expect(yaml).not.toContain(intent.sharedSecret);
    expect(yaml.toLowerCase()).not.toContain("secret");

    const handoff = JSON.stringify(
      buildJobHandoff(intent, undefined, RUN_FACTS),
    );
    expect(handoff).not.toContain(intent.sharedSecret);
    expect(handoff.toLowerCase()).not.toContain("secret");
    expect(handoff).not.toContain(CONTAINER_CREDENTIAL_PATH.slice(1));
    expect(handoff).not.toContain(CONTAINER_SIGNING_IDENTITY);
    expect(handoff).toContain(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER.slice(1));
    expect(handoff).toContain(HANDOFF_SIGNING_IDENTITY_PLACEHOLDER);
  });

  test("the maximal zero-setup command contains no secret and no container path", () => {
    const line = maximalZeroSetupArgv().join(" ");
    expect(line).not.toContain(CONTAINER_CREDENTIAL_PATH);
    expect(line).not.toContain(CONTAINER_SIGNING_IDENTITY);
    expect(line.toLowerCase()).not.toContain("secret");
    expect(line).toContain(HANDOFF_CREDENTIAL_PATH_PLACEHOLDER);
  });
});
