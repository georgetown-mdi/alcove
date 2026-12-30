import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  expectCliSucceeded,
  fillInFileDropConnection,
  invitationFrom,
  namesFileDrop,
  pairsFromResultCsv,
  resultFileIn,
  sharedSecretIn,
  startCli,
} from "@alcove/testkit/cliParty";

import {
  runFilesStamp,
  writeRunRecordToWorkingFolder,
  writeRunResultsToWorkingFolder,
} from "@psi/managed/managedWorkingDirectory";
import { buildRunOutputs } from "@psi/runOutputs";

import {
  acceptAsWebParty,
  inviteAsWebParty,
  runWebPartyExchange,
} from "./webParty";

import type { CliRun } from "@alcove/testkit/cliParty";
import type { WebPartyOutcome } from "./webParty";

/**
 * A CLI party and a web party completing one live exchange over a shared
 * file-drop directory -- the only transport a Node host can stand up without
 * a browser and a broker. This proves the two runtimes complete a handshake
 * and PSI rounds WITH each other (byte-parity fixtures only pin that their
 * outputs agree). The CLI party is the real `alcove` program; the web party
 * is assembled from the web app's own modules (apps/web/src).
 *
 * The harness supplies the one piece apps/web has none of and may not import
 * from the CLI: the file-sync client (./fileDropTransport). The handshake and
 * the AEAD wrap over the exchange are the app's own.
 */

// Two rows in common, at different offsets on each side, so a party reading its
// own table back cannot pass by symmetry: the CLI's rows 0 and 1 are the web
// party's rows 1 and 2.
const CLI_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223334,bob,smith,1990-01-02\n" +
  "222334445,carol,jones,1985-11-30\n" +
  "333445556,dave,lee,1979-04-02\n";

const WEB_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "444556667,erin,park,1970-07-07\n" +
  "111223334,bob,smith,1990-01-02\n" +
  "222334445,carol,jones,1985-11-30\n";

const CLI_IDENTITY = "Agency A, a@agency-a.example";
const WEB_IDENTITY = "Agency B, b@agency-b.example";

// The pairs each side must resolve: [own row, partner row].
const CLI_PAIRS: Array<[number, number]> = [
  [0, 1],
  [1, 2],
];
const WEB_PAIRS: Array<[number, number]> = [
  [1, 0],
  [2, 1],
];

// A local directory answers in microseconds, so the poll interval is set to
// what keeps the rounds moving rather than to a production cadence.
const POLL_INTERVAL_MS = 20;

// The peer budget for the arms that COMPLETE: it bounds the gaps between a live
// partner's messages, so it is the deadline for a partner that stopped, never
// the test's runtime.
const COMPLETING_PEER_TIMEOUT_MS = 60_000;

// A hard deadline on each `alcove` invocation, comfortably past the peer
// budget above so a run that hangs is reported as a hang rather than absorbed
// into a budget's expiry.
const CLI_DEADLINE_MS = 150_000;

interface Workspace {
  root: string;
  dropDir: string;
  cliDir: string;
  cliInput: string;
  cliOutput: string;
  cliConfig: string;
  webInput: string;
}

function makeWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "alcove-cli-web-interop-"));
  const dropDir = path.join(root, "drop");
  const cliDir = path.join(root, "cli");
  const webDir = path.join(root, "web");
  for (const dir of [dropDir, cliDir, webDir]) mkdirSync(dir);
  const cliInput = path.join(cliDir, "input.csv");
  const webInput = path.join(webDir, "input.csv");
  writeFileSync(cliInput, CLI_CSV);
  writeFileSync(webInput, WEB_CSV);
  return {
    root,
    dropDir,
    cliDir,
    cliInput,
    cliOutput: path.join(cliDir, "out"),
    cliConfig: path.join(cliDir, "alcove.yaml"),
    webInput,
  };
}

/** Run both parties at once and settle both, so a party that fails while the
 * other is still running is reported rather than raised as an unhandled
 * rejection. */
async function runBothParties(params: {
  workspace: Workspace;
  webSetup: Awaited<ReturnType<typeof acceptAsWebParty>>;
  peerTimeoutMs: number;
}): Promise<{
  cli: PromiseSettledResult<CliRun>;
  web: PromiseSettledResult<WebPartyOutcome>;
}> {
  const { workspace, webSetup, peerTimeoutMs } = params;
  const cli = startCli({
    args: ["exchange", workspace.cliInput, workspace.cliOutput],
    cwd: workspace.cliDir,
    timeoutMs: CLI_DEADLINE_MS,
  });
  const web = runWebPartyExchange({
    dropDir: workspace.dropDir,
    setup: webSetup,
    pollIntervalMs: POLL_INTERVAL_MS,
    peerTimeoutMs,
  });
  const [cliResult, webResult] = await Promise.allSettled([cli, web]);
  return { cli: cliResult, web: webResult };
}

let workspace: Workspace;

beforeEach(() => {
  workspace = makeWorkspace();
});

afterEach(() => {
  rmSync(workspace.root, { recursive: true, force: true });
});

describe("a CLI party and a web party complete one live exchange", () => {
  test("the CLI invites and the web app's acceptor assembly accepts", async () => {
    const invite = await startCli({
      args: ["invite", "--identity", CLI_IDENTITY, workspace.cliInput],
      cwd: workspace.cliDir,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expectCliSucceeded(invite, "invite");
    const token = invitationFrom(invite);

    // An offline invite embeds no endpoint, so its configuration names none
    // and Alcove says so; supplying the shared directory is the operator step
    // it asks for.
    expect(namesFileDrop(workspace.cliConfig, workspace.dropDir)).toBe(false);
    fillInFileDropConnection({
      configPath: workspace.cliConfig,
      dropDir: workspace.dropDir,
      pollIntervalMs: POLL_INTERVAL_MS,
      peerTimeoutMs: COMPLETING_PEER_TIMEOUT_MS,
    });

    const webSetup = await acceptAsWebParty({
      token,
      identity: WEB_IDENTITY,
      inputCsvPath: workspace.webInput,
    });
    const { cli, web } = await runBothParties({
      workspace,
      webSetup,
      peerTimeoutMs: COMPLETING_PEER_TIMEOUT_MS,
    });

    expectBothPartiesLinked({
      cli,
      web,
      webSharedSecret: webSetup.sharedSecret,
    });
  });

  test("the web app mints the invitation and the real CLI accepts it", async () => {
    const minted = await inviteAsWebParty({
      identity: WEB_IDENTITY,
      inputCsvPath: workspace.webInput,
      dropDir: workspace.dropDir,
    });

    const accept = await startCli({
      args: [
        "accept",
        "--identity",
        CLI_IDENTITY,
        "--consent-to-terms",
        minted.encoded,
        workspace.cliInput,
      ],
      cwd: workspace.cliDir,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expectCliSucceeded(accept, "accept");

    // The endpoint the web app minted onto the token is what the CLI's own
    // accept wrote into its configuration: no operator fill-in here, unlike
    // the endpoint-less offline invite above.
    expect(namesFileDrop(workspace.cliConfig, workspace.dropDir)).toBe(true);
    fillInFileDropConnection({
      configPath: workspace.cliConfig,
      dropDir: workspace.dropDir,
      pollIntervalMs: POLL_INTERVAL_MS,
      peerTimeoutMs: COMPLETING_PEER_TIMEOUT_MS,
    });

    const { cli, web } = await runBothParties({
      workspace,
      webSetup: minted,
      peerTimeoutMs: COMPLETING_PEER_TIMEOUT_MS,
    });

    expectBothPartiesLinked({
      cli,
      web,
      webSharedSecret: minted.sharedSecret,
    });
  });
});

describe("the files a web run leaves in its working folder", () => {
  test("pass the command line's record verify against that run's input and results", async () => {
    // A column that is no linkage field on each side, so the record commits to
    // a payload each way as well as to the pairing.
    writeFileSync(workspace.cliInput, withColumn(CLI_CSV, "clinic"));
    writeFileSync(workspace.webInput, withColumn(WEB_CSV, "dose"));
    const invite = await startCli({
      args: ["invite", "--identity", CLI_IDENTITY, workspace.cliInput],
      cwd: workspace.cliDir,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expectCliSucceeded(invite, "invite");
    fillInFileDropConnection({
      configPath: workspace.cliConfig,
      dropDir: workspace.dropDir,
      pollIntervalMs: POLL_INTERVAL_MS,
      peerTimeoutMs: COMPLETING_PEER_TIMEOUT_MS,
    });
    const webSetup = await acceptAsWebParty({
      token: invitationFrom(invite),
      identity: WEB_IDENTITY,
      inputCsvPath: workspace.webInput,
    });
    const { cli, web } = await runBothParties({
      workspace,
      webSetup,
      peerTimeoutMs: COMPLETING_PEER_TIMEOUT_MS,
    });
    if (web.status === "rejected") throw web.reason;
    if (cli.status === "rejected") throw cli.reason;

    const { audit } = web.value.result;
    if (audit === undefined) throw new Error("the run built no record");
    expect(Object.keys(audit.record.commitments).sort()).toEqual([
      "associationTable",
      "localPayloadSent",
      "partnerPayloadReceived",
    ]);
    const folder = path.dirname(workspace.webInput);
    const fileNames = await writeRunFiles(folder, web.value, webSetup.prepared);

    const verify = await startCli({
      args: [
        "record",
        "verify",
        path.join(folder, fileNames.record),
        workspace.webInput,
        path.join(folder, fileNames.results),
      ],
      cwd: folder,
      timeoutMs: CLI_DEADLINE_MS,
    });
    expect(verify.output).toContain("VERIFIED");
    expectCliSucceeded(verify, "record verify");
  });
});

/** `csv` with a last column `name` holding one value per row. */
function withColumn(csv: string, name: string): string {
  return csv
    .trimEnd()
    .split("\n")
    .map((line, row) => `${line},${row === 0 ? name : `${name}-${row}`}`)
    .join("\n")
    .concat("\n");
}

/** Write a run's files through the app's own writers into a real folder, the
 * directory handle standing over `node:fs`. */
async function writeRunFiles(
  folder: string,
  outcome: WebPartyOutcome,
  prepared: Awaited<ReturnType<typeof acceptAsWebParty>>["prepared"],
): Promise<{ record: string; results: string }> {
  vi.stubGlobal("FileSystemDirectoryHandle", class {});
  try {
    const { audit } = outcome.result;
    if (audit === undefined) throw new Error("the run built no record");
    const created = new Map<string, Blob>();
    const outputs = buildRunOutputs(outcome.result, prepared, {
      create: (blob) => {
        const url = `blob:${created.size}`;
        created.set(url, blob);
        return url;
      },
      revoke: (url) => created.delete(url),
    });
    if (outputs.kind !== "matched") throw new Error("the run matched nothing");
    const csv = created.get(outputs.resultsUrl);
    if (csv === undefined) throw new Error("the run built no results file");
    const record = {
      label: "Riverbend",
      workingDirectoryHandle: folderHandle(folder),
    };
    const granted = {
      query: () => Promise.resolve("granted" as const),
      request: () => Promise.resolve("granted" as const),
    };
    expect(
      await writeRunRecordToWorkingFolder(record, audit, granted),
    ).toMatchObject({ kind: "written" });
    const results = await writeRunResultsToWorkingFolder(
      record,
      runFilesStamp(audit, new Date().toISOString()),
      csv,
      granted,
    );
    if (results.kind !== "written") throw new Error("no results were written");
    const recordName = readdirSync(folder).find(
      (name) =>
        name.startsWith("alcove-record-") &&
        !name.endsWith(".keys.json") &&
        !name.endsWith(".terms.json"),
    );
    if (recordName === undefined) throw new Error("no record was written");
    return { record: recordName, results: results.fileName };
  } finally {
    vi.unstubAllGlobals();
  }
}

/** A directory handle over a real folder, of the calls the writers make. */
function folderHandle(folder: string): FileSystemDirectoryHandle {
  return {
    name: path.basename(folder),
    getFileHandle: (fileName: string, options?: { create?: boolean }) => {
      const filePath = path.join(folder, fileName);
      if (!existsSync(filePath)) {
        if (options?.create !== true)
          return Promise.reject(
            new DOMException("no such entry", "NotFoundError"),
          );
        writeFileSync(filePath, "");
      }
      return Promise.resolve({
        createWritable: () =>
          Promise.resolve({
            write: async (content: Blob) =>
              writeFileSync(
                filePath,
                new Uint8Array(await content.arrayBuffer()),
              ),
            close: () => Promise.resolve(),
            abort: () => Promise.resolve(),
          }),
      });
    },
    removeEntry: (fileName: string) => {
      rmSync(path.join(folder, fileName));
      return Promise.resolve();
    },
  } as unknown as FileSystemDirectoryHandle;
}

/** Both parties finished, the web party naming the CLI's declared identity off
 * the agreed terms, and each resolved the same intersection from its own side --
 * at the offsets its own file holds, which differ between the two -- and both
 * stored the same next shared secret, in place of the invitation's. */
function expectBothPartiesLinked(settled: {
  cli: PromiseSettledResult<CliRun>;
  web: PromiseSettledResult<WebPartyOutcome>;
  webSharedSecret: string;
}): void {
  const { webSharedSecret } = settled;
  if (settled.web.status === "rejected") throw settled.web.reason;
  if (settled.cli.status === "rejected") throw settled.cli.reason;
  expectCliSucceeded(settled.cli.value, "exchange");

  const web = settled.web.value;
  expect(web.partnerIdentity).toBe(CLI_IDENTITY);
  expect(web.pairs).toEqual(WEB_PAIRS);
  expect(pairsFromResultCsv(resultFileIn(workspace.cliOutput))).toEqual(
    CLI_PAIRS,
  );
  expect(web.nextSecret).toBe(sharedSecretIn(workspace.cliDir));
  expect(web.nextSecret).not.toBe(webSharedSecret);
}
