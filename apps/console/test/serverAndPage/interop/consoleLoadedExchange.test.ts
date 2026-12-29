import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { waitFor } from "@alcove/testkit/waitFor";

import {
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/document-schema/sensitiveFile";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { recordFileStamp } from "@alcove/core/records/recordFileStamp";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { stringify as stringifyYaml } from "yaml";

import { RECEIPTS_DEFAULT, receiptsIntentFields } from "@psi/receiptsModel";
import {
  applyConsoleTermsUpdate,
  previewConsoleTermsUpdate,
} from "@psi/jobClient/termsUpdateClient";
import {
  parseRunArtifactName,
  runArtifactNames,
} from "@alcove/console-job-api/runArtifactNames";
import { JobManager } from "@jobs/jobManager";
import { TERMS_DIFFER_STOPPED } from "@alcove/failure-causes/termsDifference";
import { TERMS_PROPOSAL_FILE_NAME } from "@alcove/console-job-api/intentSchemas";
import { applyJobTermsProposal } from "@psi/jobClient/termsProposalClient";
import { authoringStateFromDocument } from "@console/loadedConfig";
import { computeCertificateFingerprint } from "@alcove/core/records/signingIdentity";
import { connectionTuningOptions } from "@console/connectionTuningModel";
import { openMountedConfiguration } from "@jobs/configLoad";
import { payloadReceiveTakenConsoleNotice } from "@jobs/payloadReceiveTakenNotice";
import { relayedTermsChangeOf } from "@psi/jobClient/serverJobExchangeDriver";
import { termsApplyOutcomeMessage } from "@console/termsChangeRecoveryModel";

import {
  cliEntry,
  expectCliSucceeded,
  fillInFileDropConnection,
  invitationFrom,
  pairsFromResultCsv,
  resultFileIn,
  startCli,
} from "@alcove/testkit/cliParty";

import { route as ApplyPastedTermsRoute } from "../../../src/server/routes/config/apply-terms";
import { route as ApplyTermsRoute } from "../../../src/server/routes/$jobId/apply-terms";
import { route as PreviewPastedTermsRoute } from "../../../src/server/routes/config/preview-terms";

import { awaitJobSucceeded } from "../../utils/jobFixtures";

import type { CliRun } from "@alcove/testkit/cliParty";
import type { JobFiledropExchangeIntent } from "@alcove/console-job-api/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";
import type { JobTermsApplyRequest } from "@alcove/console-job-api/termsUpdate";
import type { SigningCertificate } from "@alcove/core/records/signingIdentity";
import type { TermsProposalApplyOutcome } from "@psi/jobClient/termsProposalClient";

/**
 * The whole of "use the GUI for the settings and the CLI for the work", driven
 * end to end: `alcove` writes a file-drop configuration, the console opens it
 * off its mounted folder, runs the exchange it states against a real `alcove`
 * partner, and hands back the configuration a scheduled command-line run loads.
 *
 * Both parties here are the real program -- the partner spawned directly, this
 * side spawned by the console's own job manager over the configuration it
 * composed -- so what the test settles is that a console run of an OPENED
 * configuration links, on the terms the file states. The linkage terms are
 * passed through untouched: the invitation the partner minted is what both
 * sides run under, and the console changes nothing about it.
 */

// Two rows in common at different offsets on each side, so a party reading its
// own table back cannot pass by symmetry.
const PARTNER_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223334,bob,smith,1990-01-02\n" +
  "222334445,carol,jones,1985-11-30\n" +
  "333445556,dave,lee,1979-04-02\n";

const CONSOLE_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "444556667,erin,park,1970-07-07\n" +
  "111223334,bob,smith,1990-01-02\n" +
  "222334445,carol,jones,1985-11-30\n";

const PARTNER_IDENTITY = "Agency A, a@agency-a.example";
const CONSOLE_IDENTITY = "Agency B, b@agency-b.example";

/** The pairs each side must resolve: [own row, partner row]. */
const PARTNER_PAIRS: Array<[number, number]> = [
  [0, 1],
  [1, 2],
];
const CONSOLE_PAIRS: Array<[number, number]> = [
  [1, 0],
  [2, 1],
];

// A local directory answers in microseconds, so the poll interval is what keeps
// the rounds moving rather than a production cadence.
const POLL_INTERVAL_MS = 20;

// The peer budget: it bounds the gaps between a live partner's messages, so it
// is the deadline for a partner that stopped, never the test's runtime.
const PEER_TIMEOUT_MS = 60_000;

// A hard deadline on each `alcove` invocation, past the peer budget so a run
// that hangs is reported as a hang rather than absorbed into a budget's expiry.
const CLI_DEADLINE_MS = 150_000;

/** How long the console's job may take to reach its terminal event. */
const JOB_DEADLINE_MS = 150_000;

interface Workspace {
  root: string;
  dropDir: string;
  partnerDir: string;
  partnerOutput: string;
  partnerConfig: string;
  /** The console's single mounted working folder: the configuration, the key
   * file beside it, and the input CSV. */
  mount: string;
  mountedConfig: string;
}

function makeWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "alcove-console-loaded-"));
  const dropDir = path.join(root, "drop");
  const partnerDir = path.join(root, "partner");
  const mount = path.join(root, "mount");
  for (const dir of [dropDir, partnerDir, mount]) mkdirSync(dir);
  writeFileSync(path.join(partnerDir, "input.csv"), PARTNER_CSV);
  writeFileSync(path.join(mount, "input.csv"), CONSOLE_CSV);
  return {
    root,
    dropDir,
    partnerDir,
    partnerOutput: path.join(partnerDir, "out"),
    partnerConfig: path.join(partnerDir, "alcove.yaml"),
    mount,
    mountedConfig: path.join(mount, "alcove.yaml"),
  };
}

let workspace: Workspace;
const managers: Array<JobManager> = [];

beforeEach(() => {
  workspace = makeWorkspace();
});

afterEach(() => {
  vi.unstubAllEnvs();
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    undefined;
  for (const manager of managers.splice(0)) manager.shutdown();
  rmSync(workspace.root, { recursive: true, force: true });
});

/** The shared secret the key file beside the mounted configuration holds,
 * which is what the console's run holds the exchange to. */
function mountedSharedSecret(mount: string): string {
  const parsed = parseSensitiveJson(
    readFileSync(path.join(mount, ".alcove.key"), "utf8"),
    "mounted key file",
  );
  const { sharedSecret } = parsed as { sharedSecret?: unknown };
  if (typeof sharedSecret !== "string")
    throw new Error("the mounted key file states no shared secret");
  return sharedSecret;
}

/**
 * The exchange the console runs for the configuration it opened: the settings
 * the document states, through the manager's own open and the console's own
 * mapping. The linkage terms, metadata, and standardization are the file's,
 * unedited, and the intent reports the configuration as opened and states no
 * secret, which has the run use the file and the key file beside it in place.
 */
function intentFromOpen(manager: JobManager): JobFiledropExchangeIntent {
  const response = manager.openMountedConfiguration();
  if (response.document === undefined)
    throw new Error("the mount holds no configuration to open");
  const loaded = authoringStateFromDocument(response.document);
  if (loaded.channel !== "filedrop")
    throw new Error(`the mounted configuration runs over ${loaded.channel}`);
  const options = connectionTuningOptions(loaded.connectionTuning);
  return {
    channel: "filedrop",
    side: "acceptor",
    linkageTerms: loaded.linkageTerms,
    inputFile: { name: "input.csv" },
    mountedConfigurationOpened: true,
    ...(loaded.metadata !== undefined ? { metadata: loaded.metadata } : {}),
    ...(loaded.standardization !== undefined
      ? { standardization: loaded.standardization }
      : {}),
    ...(options !== undefined ? { options } : {}),
  };
}

/** The configuration the mount holds, as the export's merge base reads it. */
function mountedDocumentOf(mount: string) {
  const document = openMountedConfiguration(mount).opened?.document;
  if (document === undefined)
    throw new Error("the mount holds no configuration to open");
  return document;
}

/**
 * The partnership the console's mount holds: the partner's `alcove invite`,
 * accepted on the command line into the mount -- an alcove.yaml, the key file
 * beside it, and the operator's own input -- with each connection block filled
 * in, as an offline invitation asks. Both name the shared folder; the console
 * mounts none of its own, so its run meets the partner only through the
 * folder the file names.
 */
async function establishPartnership(): Promise<void> {
  const invite = await startCli({
    args: ["invite", "--identity", PARTNER_IDENTITY, "input.csv"],
    cwd: workspace.partnerDir,
    timeoutMs: CLI_DEADLINE_MS,
  });
  expectCliSucceeded(invite, "invite");
  fillInFileDropConnection({
    configPath: workspace.partnerConfig,
    dropDir: workspace.dropDir,
    pollIntervalMs: POLL_INTERVAL_MS,
    peerTimeoutMs: PEER_TIMEOUT_MS,
  });
  const accept = await startCli({
    args: [
      "accept",
      "--identity",
      CONSOLE_IDENTITY,
      "--consent-to-terms",
      invitationFrom(invite),
      "input.csv",
    ],
    cwd: workspace.mount,
    timeoutMs: CLI_DEADLINE_MS,
  });
  expectCliSucceeded(accept, "accept");
  fillInFileDropConnection({
    configPath: workspace.mountedConfig,
    dropDir: workspace.dropDir,
    pollIntervalMs: POLL_INTERVAL_MS,
    peerTimeoutMs: PEER_TIMEOUT_MS,
  });
}

/** A console job manager over the workspace's mount, as the console image
 * builds one, with no shared folder of its own. */
function consoleManager(): JobManager {
  const manager = new JobManager({
    dataRoot: workspace.mount,
    binaryPath: cliEntry,
    jobInputDir: workspace.mount,
  });
  managers.push(manager);
  return manager;
}

describe("a configuration Alcove wrote, opened in the console and run", () => {
  test("the console links against a real Alcove partner on the file's terms", async () => {
    await establishPartnership();
    const manager = consoleManager();

    const secretBeforeRun = mountedSharedSecret(workspace.mount);
    // Start saves the steps' changes into the file first, as the seat does.
    const intent = intentFromOpen(manager);
    expect(
      await manager.saveOpenedConfigurationSettings({ tokenMaxAgeDays: 30 }),
    ).toEqual({ kind: "saved", warnings: [] });
    const id = await manager.createJob({ ...intent, tokenMaxAgeDays: 30 });
    const createdAt = Date.now();
    const partner = startCli({
      args: ["exchange", "input.csv", "out/"],
      cwd: workspace.partnerDir,
      timeoutMs: CLI_DEADLINE_MS,
    });

    await awaitJobSucceeded(manager, id, JOB_DEADLINE_MS);
    expectCliSucceeded(await partner, "exchange");

    const record = manager.getJob(id);
    if (record === undefined) throw new Error("the job left the slot");
    expect(pairsFromResultCsv(manager.getJobView(id)!.outputPath!)).toEqual(
      CONSOLE_PAIRS,
    );
    expect(pairsFromResultCsv(resultFileIn(workspace.partnerOutput))).toEqual(
      PARTNER_PAIRS,
    );

    // The run continued the exchange under the key file beside the
    // configuration and left its rotated secret there, as a command-line run
    // does; it wrote no key file of its own.
    expect(mountedSharedSecret(workspace.mount)).not.toBe(secretBeforeRun);
    expect(
      mountedSharedSecret(workspace.mount) ===
        mountedSharedSecret(workspace.partnerDir),
    ).toBe(true);
    expect(existsSync(path.join(record.workdir, ".alcove.key"))).toBe(false);

    // The max-age policy the save wrote is the one the CLI stamped the
    // rotated secret with, as a command-line run under the same policy does.
    const { expires } = parseSensitiveJson(
      readFileSync(path.join(workspace.mount, ".alcove.key"), "utf8"),
      "mounted key file",
    ) as { expires?: string };
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    expect(Date.parse(expires ?? "")).toBeGreaterThanOrEqual(
      createdAt + thirtyDaysMs - 60_000,
    );
    expect(Date.parse(expires ?? "")).toBeLessThanOrEqual(
      Date.now() + thirtyDaysMs,
    );

    // The run used the file as written, so the hand-off is the working folder
    // itself, whose file still names the shared folder it ran over.
    expect(manager.getJobHandoff(id)?.template.kind).toBe("workingFolder");
    expect(readFileSync(workspace.mountedConfig, "utf8")).toContain(
      workspace.dropDir,
    );
  });
});

/** Have the partner sign a receipt: a signing identity beside its
 * configuration, and a certificate-mode block naming it with no pin, so the
 * run adopts the console's certificate as a first authenticated contact. */
async function partnerSignsReceipts(): Promise<void> {
  const identityFile = path.join(workspace.partnerDir, "signing-identity.json");
  const fingerprint = await startCli({
    args: ["signing", "fingerprint", `--identity-file=${identityFile}`],
    cwd: workspace.partnerDir,
    timeoutMs: CLI_DEADLINE_MS,
  });
  expectCliSucceeded(fingerprint, "fingerprint");
  const config = parseSensitiveYaml(
    readFileSync(workspace.partnerConfig, "utf8"),
    "partner configuration",
  ) as Record<string, unknown>;
  config.signing = { mode: "certificate", identity_file: identityFile };
  writeFileSync(workspace.partnerConfig, stringifyYaml(config));
}

describe("the artifacts one console run leaves in its folder", () => {
  test("every artifact shares one stamp, the record's createdAt made filesystem-safe", async () => {
    await establishPartnership();
    await partnerSignsReceipts();
    const manager = consoleManager();
    await manager.resolveSigningFingerprint({
      identityLabel: CONSOLE_IDENTITY,
    });

    const intent = intentFromOpen(manager);
    expect(
      await manager.saveOpenedConfigurationSettings({
        signingMode: "certificate",
      }),
    ).toEqual({ kind: "saved", warnings: [] });
    const { record, partner } = await runAgainstPartner(manager, {
      ...intent,
      signing: { mode: "certificate" },
    });
    expectRunSucceeded(record);
    expectCliSucceeded(partner, "exchange");

    const artifacts = readdirSync(record.workdir)
      .map(parseRunArtifactName)
      .filter((parsed) => parsed !== null);
    const stamps = new Set(artifacts.map(({ stamp }) => stamp));
    expect(stamps.size).toBe(1);
    const [stamp] = [...stamps] as [string];
    expect(new Set(artifacts.map(({ kind }) => kind))).toEqual(
      new Set(["result", "record", "keys", "terms", "receipt"]),
    );

    const { createdAt } = JSON.parse(
      readFileSync(
        path.join(record.workdir, runArtifactNames(stamp).record),
        "utf8",
      ),
    ) as { createdAt: string };
    expect(recordFileStamp(createdAt)).toBe(stamp);

    const view = manager.getJobView(record.id);
    if (view?.recordAvailable !== true || view.recordCreatedAt === undefined)
      throw new Error("the console offers no record for the run");
    expect(recordFileStamp(view.recordCreatedAt)).toBe(stamp);
    expect(view.resultFileName).toBe(runArtifactNames(stamp).result);
    expect(view.receiptAvailable).toBe(true);
  });
});

/** Has the console's `alcove.yaml` sign with the key file `identityFile`
 * names, made on the command line where `make` is set. */
async function consoleNamesKey(
  identityFile: string,
  make: boolean,
): Promise<void> {
  if (make)
    expectCliSucceeded(
      await startCli({
        args: [
          "signing",
          "fingerprint",
          `--identity=${CONSOLE_IDENTITY}`,
          `--identity-file=${identityFile}`,
        ],
        cwd: workspace.mount,
        timeoutMs: CLI_DEADLINE_MS,
      }),
      "fingerprint",
    );
  const config = parseSensitiveYaml(
    readFileSync(workspace.mountedConfig, "utf8"),
    "mounted configuration",
  ) as Record<string, unknown>;
  config.signing = { mode: "certificate", identity_file: identityFile };
  writeFileSync(workspace.mountedConfig, stringifyYaml(config));
}

/** The fingerprints of both certificates in the one receipt `folder` holds. */
async function receiptFingerprints(folder: string): Promise<Array<string>> {
  const receipts = readdirSync(folder).filter(
    (name) => parseRunArtifactName(name)?.kind === "receipt",
  );
  expect(receipts).toHaveLength(1);
  const { initiator, responder } = JSON.parse(
    readFileSync(path.join(folder, receipts[0]), "utf8"),
  ) as Record<"initiator" | "responder", { certificate: SigningCertificate }>;
  return Promise.all(
    [initiator, responder].map(({ certificate }) =>
      computeCertificateFingerprint(certificate),
    ),
  );
}

describe("the signing key file alcove.yaml names", () => {
  test.each(["agency-b.json", "keys/agency-b.json"])(
    "the console's run signs with %s, as the command line's does",
    async (identityFile) => {
      await establishPartnership();
      await partnerSignsReceipts();
      await consoleNamesKey(identityFile, true);
      const manager = consoleManager();
      const location = { mount: "configuration", identityFile } as const;
      const read = await manager.resolveSigningFingerprint({
        identityLabel: CONSOLE_IDENTITY,
        identityLocation: location,
      });
      if (read.kind !== "ok") throw new Error(`the read ended ${read.kind}`);

      const { record, partner } = await runAgainstPartner(manager, {
        ...intentFromOpen(manager),
        signing: { mode: "certificate", identityLocation: location },
      });
      expectRunSucceeded(record);
      expectCliSucceeded(partner, "exchange");
      const byConsole = await receiptFingerprints(record.workdir);
      expect(byConsole).toContain(read.fingerprint);

      const [own, theirs] = await Promise.all(
        [workspace.mount, workspace.partnerDir].map((cwd) =>
          startCli({
            args: ["exchange", "input.csv", "again/"],
            cwd,
            timeoutMs: CLI_DEADLINE_MS,
          }),
        ),
      );
      expectCliSucceeded(own, "exchange");
      expectCliSucceeded(theirs, "exchange");
      const byCommandLine = await receiptFingerprints(
        path.join(workspace.mount, "again"),
      );
      expect(new Set(byCommandLine)).toEqual(new Set(byConsole));
      expect(
        existsSync(path.join(workspace.mount, ".alcove-signing-identity.json")),
      ).toBe(false);
    },
  );

  test("a missing one stops the run, naming it, and signs with no other key", async () => {
    await establishPartnership();
    const manager = consoleManager();
    await manager.resolveSigningFingerprint({
      identityLabel: CONSOLE_IDENTITY,
    });
    await consoleNamesKey("agency-b.json", false);
    const location = {
      mount: "configuration",
      identityFile: "agency-b.json",
    } as const;
    expect(
      await manager.resolveSigningFingerprint({
        identityLabel: CONSOLE_IDENTITY,
        identityLocation: location,
      }),
    ).toEqual({ kind: "absent" });

    const id = await manager.createJob({
      ...intentFromOpen(manager),
      signing: { mode: "certificate", identityLocation: location },
    });
    await waitFor(() => manager.getJob(id)?.terminal !== null, {
      timeoutMs: JOB_DEADLINE_MS,
      intervalMs: 25,
      message: "the console run reached no terminal state",
    });
    const record = manager.getJob(id);
    expect(record?.terminal?.outcome).toBe("failed");
    expect(JSON.stringify(record?.events)).toContain("agency-b.json");
    expect(existsSync(path.join(workspace.mount, "agency-b.json"))).toBe(false);
    expect(readdirSync(workspace.dropDir)).toEqual([]);
  });
});

describe("an opened configuration's maximum age, held by the real Alcove", () => {
  test("a run whose shared secret is past its expiry is refused", async () => {
    // The mount an operator has once a max-age policy stamped the key file
    // and the exchange then went unrun past that stamp. No partner is needed:
    // the run is refused before it reaches the shared folder.
    writeFileSync(
      workspace.mountedConfig,
      stringifyYaml(
        snakeizeKeys({
          connection: { channel: "filedrop", path: workspace.dropDir },
          linkageTerms: getDefaultLinkageTerms(CONSOLE_IDENTITY),
          authentication: { tokenMaxAgeDays: 30 },
        }),
      ),
    );
    writeFileSync(
      path.join(workspace.mount, ".alcove.key"),
      JSON.stringify({
        sharedSecret: "c".repeat(42) + "A",
        expires: "2020-01-01T00:00:00.000Z",
      }),
      { mode: 0o600 },
    );

    const manager = consoleManager();
    const response = manager.openMountedConfiguration();
    if (response.document === undefined)
      throw new Error("the mount holds no configuration to open");
    const loaded = authoringStateFromDocument(response.document);
    const receipts = receiptsIntentFields({
      ...RECEIPTS_DEFAULT,
      ...loaded.receipts,
    });
    expect(receipts.tokenMaxAgeDays).toBe(30);

    const id = await manager.createJob({
      channel: "filedrop",
      side: "acceptor",
      linkageTerms: loaded.linkageTerms,
      inputFile: { name: "input.csv" },
      mountedConfigurationOpened: true,
      ...receipts,
    });

    await waitFor(() => manager.getJob(id)?.terminal !== null, {
      timeoutMs: JOB_DEADLINE_MS,
      intervalMs: 25,
      message: "the console run reached no terminal state",
    });
    const record = manager.getJob(id);
    if (record === undefined || record.terminal === null)
      throw new Error("the console run reached no terminal state");
    // The CLI's load-time refusal: a usage fault, before any exchange file.
    expect(record.terminal.outcome).not.toBe("succeeded");
    expect(record.terminal.exitCode).toBe(64);
    expect(JSON.stringify(record.events)).toContain(
      "one party removes its expired key file",
    );
    expect(readdirSync(workspace.dropDir)).toEqual([]);
    expect(
      JSON.parse(
        readFileSync(path.join(workspace.mount, ".alcove.key"), "utf8"),
      ),
    ).toMatchObject({ expires: "2020-01-01T00:00:00.000Z" });
  });
});

/** The partner's input once it adds a column to what it sends: the rows of
 * {@link PARTNER_CSV}, each with its county. */
const PARTNER_CSV_WITH_COUNTY =
  "ssn,first_name,last_name,date_of_birth,county\n" +
  "111223334,bob,smith,1990-01-02,Adams\n" +
  "222334445,carol,jones,1985-11-30,Brown\n" +
  "333445556,dave,lee,1979-04-02,Clark\n";

/** The county the console's result must hold for each of its matched rows. */
const COUNTY_BY_CONSOLE_ROW: Record<string, string> = {
  "1": "Adams",
  "2": "Brown",
};

/**
 * The partner changes its terms the common way: it adds a column to its input
 * and sends it, declaring it in its metadata and its `payload.send`. The key
 * file is untouched, so the partnership is the same one.
 */
function partnerStartsSendingCounty(): void {
  writeFileSync(
    path.join(workspace.partnerDir, "input.csv"),
    PARTNER_CSV_WITH_COUNTY,
  );
  const config = parseSensitiveYaml(
    readFileSync(workspace.partnerConfig, "utf8"),
    "partner configuration",
  ) as {
    linkage_terms: { payload?: Record<string, unknown> };
    metadata: Array<Record<string, unknown>>;
  };
  config.metadata.push({
    name: "county",
    type: "other",
    role: "payload",
    is_payload: true,
  });
  config.linkage_terms.payload = {
    ...config.linkage_terms.payload,
    send: [{ name: "county" }],
  };
  writeFileSync(workspace.partnerConfig, stringifyYaml(config));
}

/** Run one console exchange against the partner's `alcove exchange`, and
 * resolve once both have exited, however each ended. */
async function runAgainstPartner(
  manager: JobManager,
  intent: JobFiledropExchangeIntent,
): Promise<{ record: JobRecord; partner: CliRun }> {
  const id = await manager.createJob(intent);
  const partner = startCli({
    args: ["exchange", "input.csv", "out/"],
    cwd: workspace.partnerDir,
    timeoutMs: CLI_DEADLINE_MS,
  });
  await waitFor(() => manager.getJob(id)?.terminal !== null, {
    timeoutMs: JOB_DEADLINE_MS,
    intervalMs: 25,
    message: "the console run reached no terminal state",
  });
  const record = manager.getJob(id);
  if (record === undefined) throw new Error("the job left the slot");
  return { record, partner: await partner };
}

function expectRunSucceeded(record: JobRecord): void {
  if (record.terminal?.outcome !== "succeeded")
    throw new Error(
      `the console run ended ${String(record.terminal?.outcome)}: ` +
        JSON.stringify(record.events.slice(-3)),
    );
}

/**
 * An exchange on the agreed terms, then the partner's change, then the
 * console's next run of the opened configuration: the run the partner's
 * change stops.
 */
async function runRefusedOnPartnerChange(
  manager: JobManager,
): Promise<JobRecord> {
  const agreed = await runAgainstPartner(manager, intentFromOpen(manager));
  expectRunSucceeded(agreed.record);
  expectCliSucceeded(agreed.partner, "exchange");
  expect(await manager.deleteJob(agreed.record.id)).toBe(true);

  partnerStartsSendingCounty();
  const { record, partner } = await runAgainstPartner(
    manager,
    intentFromOpen(manager),
  );
  // The partner is refused by this side, which it reports as a partner
  // refusal rather than asking anything.
  if (partner.exitCode !== 76)
    throw new Error(
      `the partner's alcove exchange exited ${String(partner.exitCode)}, ` +
        `not with a partner refusal\n${partner.output}\n` +
        JSON.stringify(record.events.slice(-3)),
    );
  return record;
}

/** The refusal a partner's terms change ends a console run with, as the seat
 * reads it: the terms-change failure, stating a proposal the console holds. */
function expectTermsChangeRefusal(record: JobRecord): void {
  expect(record.terminal?.outcome).toBe("failed");
  expect(record.terminal?.exitCode).toBe(64);
  const terminal = record.events.at(-1)?.event;
  if (terminal === undefined) throw new Error("the run emitted no event");
  expect(terminal.type).toBe("error");
  expect(terminal.category).toBe("config");
  expect(terminal.message).toBe(TERMS_DIFFER_STOPPED);
  const termsChange = relayedTermsChangeOf(terminal);
  expect(termsChange?.proposalWritten).toBe(true);
  expect(termsChange?.delta.received).toEqual({
    added: ["county"],
    removed: [],
  });
  expect(record.termsProposal).toBe("available");
  expect(existsSync(proposalPath())).toBe(true);
}

/** Where a run of the opened file, which runs in place, writes its terms
 * proposal: beside the mounted `alcove.yaml`. */
function proposalPath(): string {
  return path.join(workspace.mount, TERMS_PROPOSAL_FILE_NAME);
}

/**
 * The seat's Apply: its own client, `POST /api/jobs/:jobId/apply-terms`,
 * answered by the route's handler over the console's job manager, as the
 * console server answers it on loopback.
 */
async function applyThroughConsoleRoute(
  manager: JobManager,
  jobId: string,
): Promise<TermsProposalApplyOutcome> {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", workspace.mount);
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  const handlers = ApplyTermsRoute.handlers as Record<
    string,
    (context: {
      request: Request;
      params: Record<string, string>;
    }) => Promise<Response>
  >;
  const fetchThroughRoute = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input), "http://localhost");
    const match = /^\/api\/jobs\/([^/]+)\/apply-terms$/.exec(url.pathname);
    if (match === null) throw new Error(`no route for ${url.pathname}`);
    return handlers[init?.method ?? "GET"]({
      request: new Request(url, {
        ...init,
        headers: { host: "localhost" },
      }),
      params: { jobId: decodeURIComponent(match[1]) },
    });
  };
  return applyJobTermsProposal(jobId, fetchThroughRoute);
}

/** The console's result rows, each keyed by its header. */
function resultRows(resultPath: string): Array<Record<string, string>> {
  const [header, ...rows] = readFileSync(resultPath, "utf8").trim().split("\n");
  const columns = header.split(",");
  return rows.map((row) => {
    const cells = row.split(",");
    return Object.fromEntries(columns.map((column, i) => [column, cells[i]]));
  });
}

describe("a partner's terms change, met by a console run of the opened configuration", () => {
  test("the run is refused, Apply takes the change into alcove.yaml, and the next run links on it", async () => {
    await establishPartnership();
    const manager = consoleManager();
    const refused = await runRefusedOnPartnerChange(manager);
    expectTermsChangeRefusal(refused);

    const beforeApply = readFileSync(workspace.mountedConfig, "utf8");
    expect(await applyThroughConsoleRoute(manager, refused.id)).toEqual({
      kind: "applied",
    });
    expect(refused.termsProposal).toBe("applied");
    expect(readFileSync(workspace.mountedConfig, "utf8")).not.toBe(beforeApply);
    const applied = mountedDocumentOf(workspace.mount);
    expect(applied.linkageTerms.payload?.receive).toEqual([{ name: "county" }]);

    // The seat reopens the configuration before the next run, which then
    // runs on the terms the file took on.
    expect(await manager.deleteJob(refused.id)).toBe(true);
    const rerun = await runAgainstPartner(manager, intentFromOpen(manager));
    expectRunSucceeded(rerun.record);
    expectCliSucceeded(rerun.partner, "exchange");
    const rows = resultRows(manager.getJobView(rerun.record.id)!.outputPath!);
    expect(rows.map((row) => [row.your_row, row.partner_row])).toEqual(
      CONSOLE_PAIRS.map(([own, partner]) => [String(own), String(partner)]),
    );
    for (const row of rows)
      expect(row.county).toBe(COUNTY_BY_CONSOLE_ROW[row.your_row]);
  });

  test("a declined apply leaves alcove.yaml unchanged", async () => {
    await establishPartnership();
    const manager = consoleManager();
    const refused = await runRefusedOnPartnerChange(manager);
    expectTermsChangeRefusal(refused);
    const beforeApply = readFileSync(workspace.mountedConfig, "utf8");

    // The image's command the page shows, run in the working folder with
    // nothing to answer the question: the proposal is read and shown, the
    // apply refused, and the configuration not changed.
    const { command } = termsApplyOutcomeMessage("error", false);
    if (command === undefined || "installedCommand" in command)
      throw new Error("expected the image's command");
    const words = command.runCommand.split(" ");
    const refusedApply = await startCli({
      args: words.slice(words.indexOf("terms")),
      cwd: workspace.mount,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expect(refusedApply.exitCode).toBe(64);
    expect(refusedApply.output).toContain("--consent-to-terms");
    expect(readFileSync(workspace.mountedConfig, "utf8")).toBe(beforeApply);
  });
});

/** The mounted configuration with no `linkage_terms.payload.receive`, as an
 * operator who has not listed what they receive writes it. */
function unsetMountedReceiveList(): void {
  const config = parseSensitiveYaml(
    readFileSync(workspace.mountedConfig, "utf8"),
    "mounted configuration",
  ) as { linkage_terms: { payload?: Record<string, unknown> } };
  delete config.linkage_terms.payload?.receive;
  writeFileSync(workspace.mountedConfig, stringifyYaml(config));
}

/** The partner drops the column {@link partnerStartsSendingCounty} added. */
function partnerStopsSendingCounty(): void {
  const config = parseSensitiveYaml(
    readFileSync(workspace.partnerConfig, "utf8"),
    "partner configuration",
  ) as {
    linkage_terms: { payload?: Record<string, unknown> };
    metadata: Array<Record<string, unknown>>;
  };
  config.metadata = config.metadata.filter(({ name }) => name !== "county");
  config.linkage_terms.payload = { ...config.linkage_terms.payload, send: [] };
  writeFileSync(workspace.partnerConfig, stringifyYaml(config));
  writeFileSync(path.join(workspace.partnerDir, "input.csv"), PARTNER_CSV);
}

describe("payload columns a console run of the opened configuration takes", () => {
  test("are recorded in alcove.yaml, and a later run stops on a different list", async () => {
    await establishPartnership();
    partnerStartsSendingCounty();
    unsetMountedReceiveList();
    const manager = consoleManager();

    const taking = await runAgainstPartner(manager, intentFromOpen(manager));
    expectRunSucceeded(taking.record);
    expectCliSucceeded(taking.partner, "exchange");
    expect(
      mountedDocumentOf(workspace.mount).linkageTerms.payload?.receive,
    ).toEqual([{ name: "county" }]);
    expect(
      taking.record.events
        .map(({ event }) => event)
        .filter((event) => event.source === "payloadReceiveTaken")
        .map((event) => event.message),
    ).toEqual([
      payloadReceiveTakenConsoleNotice(
        "exchange",
        { columns: ["county"], columnCount: 1 },
        "declared",
      ),
    ]);
    expect(await manager.deleteJob(taking.record.id)).toBe(true);

    partnerStopsSendingCounty();
    const later = await runAgainstPartner(manager, intentFromOpen(manager));
    expect(later.record.terminal?.outcome).toBe("failed");
    expect(later.record.events.at(-1)?.event.message).toBe(
      TERMS_DIFFER_STOPPED,
    );
    expect(later.partner.exitCode).toBe(76);
  });
});

/**
 * The review step's Apply for a pasted update: its own client,
 * `POST /api/jobs/config/apply-terms`, answered by the route's handler over
 * the console's job manager.
 */
async function applyPastedThroughConsoleRoute(
  manager: JobManager,
  request: JobTermsApplyRequest,
) {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", workspace.mount);
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  const handlers = ApplyPastedTermsRoute.handlers as Record<
    string,
    (context: {
      request: Request;
      params: Record<string, string>;
    }) => Promise<Response>
  >;
  return applyConsoleTermsUpdate(request, async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname !== "/api/jobs/config/apply-terms")
      throw new Error(`no route for ${url.pathname}`);
    const headers = new Headers(init?.headers);
    headers.set("host", "localhost");
    return handlers[init?.method ?? "GET"]({
      request: new Request(url, { ...init, headers }),
      params: {},
    });
  });
}

/**
 * The review step's preview of a pasted update: its own client,
 * `POST /api/jobs/config/preview-terms`, answered by the route's handler
 * over the console's job manager.
 */
async function previewPastedThroughConsoleRoute(
  manager: JobManager,
  pasted: string,
) {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", workspace.mount);
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  const handlers = PreviewPastedTermsRoute.handlers as Record<
    string,
    (context: {
      request: Request;
      params: Record<string, string>;
    }) => Promise<Response>
  >;
  return previewConsoleTermsUpdate(
    { kind: "pasted", update: pasted },
    undefined,
    async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname !== "/api/jobs/config/preview-terms")
        throw new Error(`no route for ${url.pathname}`);
      const headers = new Headers(init?.headers);
      headers.set("host", "localhost");
      return handlers[init?.method ?? "GET"]({
        request: new Request(url, { ...init, headers }),
        params: {},
      });
    },
  );
}

/** The update `alcove terms update` printed, from its interleaved output. */
function termsUpdateFrom(run: CliRun): string {
  const candidates = run.output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[A-Za-z0-9_-]{200,}\.[A-Za-z0-9_-]+$/.test(line));
  if (candidates.length !== 1)
    throw new Error(`expected one terms update in\n${run.output}`);
  return candidates[0];
}

describe("a terms update the partner sends by hand, pasted into the console", () => {
  test("a run the change stops leaves it applicable, Apply takes it into alcove.yaml, and the next run links on it", async () => {
    await establishPartnership();
    const manager = consoleManager();
    const agreed = await runAgainstPartner(manager, intentFromOpen(manager));
    expectRunSucceeded(agreed.record);
    expectCliSucceeded(agreed.partner, "exchange");
    expect(await manager.deleteJob(agreed.record.id)).toBe(true);

    partnerStartsSendingCounty();
    const made = await startCli({
      args: ["terms", "update"],
      cwd: workspace.partnerDir,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expectCliSucceeded(made, "terms update");
    const update = termsUpdateFrom(made);

    // The update reaches the console only after a run the change stopped:
    // that run replaced no secret, so the update still applies.
    const stopped = await runAgainstPartner(manager, intentFromOpen(manager));
    expectTermsChangeRefusal(stopped.record);
    expect(stopped.partner.exitCode).toBe(76);
    expect(await manager.deleteJob(stopped.record.id)).toBe(true);
    manager.openMountedConfiguration();

    const beforeApply = readFileSync(workspace.mountedConfig, "utf8");
    const altered = `${update.slice(0, 40)}${update[40] === "A" ? "B" : "A"}${update.slice(41)}`;
    const refused = await applyPastedThroughConsoleRoute(manager, {
      update: altered,
      previewDigest: "0".repeat(64),
    });
    expect(refused.kind).toBe("refused");
    expect(refused.kind === "refused" ? refused.cliMessage : "").toContain(
      "MAC check",
    );
    expect(readFileSync(workspace.mountedConfig, "utf8")).toBe(beforeApply);

    // Pasted from an email: wrapped, indented and ending in line breaks.
    const wrapped = update.match(/.{1,76}/g)?.join("\n  ") ?? update;
    const previewed = await previewPastedThroughConsoleRoute(
      manager,
      `\n  ${wrapped}\n\n`,
    );
    expect(previewed.kind).toBe("preview");
    expect(
      previewed.kind === "preview" ? previewed.preview.delta.received : null,
    ).toEqual({ added: ["county"], removed: [] });
    expect(readFileSync(workspace.mountedConfig, "utf8")).toBe(beforeApply);
    if (previewed.kind !== "preview") throw new Error("no preview listed");
    expect(
      await applyPastedThroughConsoleRoute(manager, {
        update: previewed.update,
        previewDigest: previewed.previewDigest,
      }),
    ).toEqual({ kind: "applied" });
    const applied = mountedDocumentOf(workspace.mount);
    expect(applied.linkageTerms.payload?.receive).toEqual([{ name: "county" }]);

    const rerun = await runAgainstPartner(manager, intentFromOpen(manager));
    expectRunSucceeded(rerun.record);
    expectCliSucceeded(rerun.partner, "exchange");
    const rows = resultRows(manager.getJobView(rerun.record.id)!.outputPath!);
    expect(rows.map((row) => [row.your_row, row.partner_row])).toEqual(
      CONSOLE_PAIRS.map(([own, partner]) => [String(own), String(partner)]),
    );
    for (const row of rows)
      expect(row.county).toBe(COUNTY_BY_CONSOLE_ROW[row.your_row]);
  });
});
