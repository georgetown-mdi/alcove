import {
  chmodSync,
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
import { stringify as stringifyYaml } from "yaml";

import {
  generateSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";
import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/core/exchange/signingChecks";
import { decodeInvitation } from "@alcove/core/config/invitation";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import {
  createSigningIdentity,
  getSigningIdentity,
  loadSigningIdentityFile,
} from "@psi/signingIdentityStore";
import { buildRunOutputs } from "@psi/runOutputs";
import { ownCertificateRefusalCopy } from "@exchange/partnerCertificateCopy";
import { signedRunReceipt } from "@psi/signedRunReceipt";

import {
  expectCliSucceeded,
  fillInFileDropConnection,
  invitationFrom,
  startCli,
} from "@alcove/testkit/cliParty";

import { createFakeIndexedDb } from "../utils/fakeIndexedDb";

import {
  acceptAsWebParty,
  inviteAsWebParty,
  runWebPartyExchange,
} from "./webParty";

import type { WebPartyOutcome, WebPartySetup } from "./webParty";
import type { CliRun } from "@alcove/testkit/cliParty";
import type { ObjectUrls } from "@psi/runOutputs";

/**
 * A web party and a CLI party that both sign complete one live exchange over a
 * shared file-drop directory, with either side inviting, and the receipt each
 * keeps passes the real `alcove receipt verify`. An invitation stating the
 * inviter's signing fingerprint is pinned by the acceptor before its first
 * send, and one stating none is pinned at first contact.
 *
 * The web party signs with an identity from the app's own store
 * (`signingIdentityStore.ts`, over a fake IndexedDB), and its receipt is the
 * bytes the completion screen offers (`buildRunOutputs` over
 * `signedRunReceipt`). It is checked the way its holder would check it: with
 * the identity file the browser offered, the CLI's fingerprint the completion
 * screen lists, the input, and the result, record, keys and agreed terms the
 * screen offered.
 */

const CLI_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223333,bob,smith,1990-01-02\n" +
  "222334444,carol,jones,1985-11-30\n" +
  "333445555,dave,lee,1979-04-02\n";

const WEB_CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "444556666,erin,park,1970-07-07\n" +
  "111223333,bob,smith,1990-01-02\n" +
  "222334444,carol,jones,1985-11-30\n";

const CLI_IDENTITY = "Agency A, a@agency-a.example";
const WEB_IDENTITY = "Agency B, b@agency-b.example";

// A test-only P-256 key whose certificate for CLI_IDENTITY has a fingerprint
// starting with "-", the value the web party's holder passes to
// --partner-fingerprint.
const DASH_FINGERPRINT_CLI_KEY = {
  kty: "EC",
  crv: "P-256",
  x: "DUe7wfJ7FKpLr-AdGq8yMWvCmLbdu2NSn8_8XNGQncI",
  y: "lBwcWiUwzI-kgP2KtrQqR5fiE35S5tCcha-4XGw_r0g",
  d: "4PmHb_VJA6XsE6FgVRb_xLog8wXSycvWLXnin885iOs",
} as const;
const DASH_CLI_FINGERPRINT = "-ADw5TVY6zGhyd6UZHI9U0bhlXf3VO84i5Sq0X-Q3G8";

const POLL_INTERVAL_MS = 20;
const PEER_TIMEOUT_MS = 60_000;
const CLI_DEADLINE_MS = 150_000;

interface Workspace {
  root: string;
  dropDir: string;
  cliDir: string;
  cliInput: string;
  cliOutput: string;
  cliConfig: string;
  cliIdentityFile: string;
  webDir: string;
  webInput: string;
}

let workspace: Workspace;

beforeEach(() => {
  const root = mkdtempSync(path.join(tmpdir(), "alcove-signed-receipt-"));
  const dropDir = path.join(root, "drop");
  const cliDir = path.join(root, "cli");
  const cliIdentityDir = path.join(root, "cli-identity");
  const webDir = path.join(root, "web");
  for (const dir of [dropDir, cliDir, cliIdentityDir, webDir]) mkdirSync(dir);
  const cliInput = path.join(cliDir, "input.csv");
  const webInput = path.join(webDir, "input.csv");
  writeFileSync(cliInput, CLI_CSV);
  writeFileSync(webInput, WEB_CSV);
  workspace = {
    root,
    dropDir,
    cliDir,
    cliInput,
    cliOutput: path.join(cliDir, "out"),
    cliConfig: path.join(cliDir, "alcove.yaml"),
    cliIdentityFile: path.join(cliIdentityDir, "identity.json"),
    webDir,
    webInput,
  };
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(workspace.root, { recursive: true, force: true });
});

async function cli(args: Array<string>, what: string): Promise<CliRun> {
  const run = await startCli({
    args,
    cwd: workspace.cliDir,
    timeoutMs: CLI_DEADLINE_MS,
  });
  expectCliSucceeded(run, what);
  return run;
}

/** The fingerprint `alcove identity fingerprint` printed for `identityFile`, creating
 * the identity under `name`. */
async function fingerprintMade(
  identityFile: string,
  name: string,
): Promise<string> {
  const run = await cli(
    [
      "identity",
      "fingerprint",
      "--identity-file",
      identityFile,
      "--identity",
      name,
    ],
    "fingerprint",
  );
  const lines = run.output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => FINGERPRINT_REGEX.test(line));
  expect(lines, run.output).toHaveLength(1);
  return lines[0];
}

/** The CLI party's configuration, parsed. */
function cliConfig(): Record<string, unknown> {
  return parseSensitiveYaml(
    readFileSync(workspace.cliConfig, "utf8"),
    "CLI configuration",
  ) as Record<string, unknown>;
}

/** Give the CLI party's configuration the connection and certificate mode,
 * keeping any pin an acceptance wrote, as an operator turning on signed
 * receipts does. */
function cliSignsReceipts(): void {
  fillInFileDropConnection({
    configPath: workspace.cliConfig,
    dropDir: workspace.dropDir,
    pollIntervalMs: POLL_INTERVAL_MS,
    peerTimeoutMs: PEER_TIMEOUT_MS,
  });
  const config = cliConfig();
  config.signing = {
    ...(config.signing as Record<string, unknown> | undefined),
    mode: "certificate",
    identity_file: workspace.cliIdentityFile,
  };
  writeFileSync(workspace.cliConfig, stringifyYaml(config));
}

/**
 * The invitation the CLI party mints once its configuration signs: a first
 * `alcove invite` writes the configuration, the operator turns signing on, and
 * a second `alcove invite` over that configuration states the fingerprint of
 * the identity file it names.
 */
async function cliInvitesSigning(): Promise<string> {
  await cli(
    ["invite", "--identity", CLI_IDENTITY, workspace.cliInput],
    "invite",
  );
  cliSignsReceipts();
  rmSync(path.join(workspace.cliDir, ".alcove.key"));
  return invitationFrom(await cli(["invite", workspace.cliInput], "invite"));
}

/** The CLI party replaces its signing identity with a new one under the same
 * name, without a new invitation. */
async function cliReplacesIdentity(): Promise<void> {
  writeFileSync(
    workspace.cliIdentityFile,
    serializeSigningIdentity(await generateSigningIdentity(CLI_IDENTITY)),
    { mode: 0o600 },
  );
}

/** A signing web acceptor of `token`, with an identity it made. */
async function webAcceptorSigning(token: string): Promise<{
  setup: WebPartySetup;
  webIdentityFile: string;
  webFingerprint: string;
}> {
  const { identity, file } = await createSigningIdentity(WEB_IDENTITY);
  const webIdentityFile = path.join(workspace.webDir, file.fileName);
  writeFileSync(webIdentityFile, file.contents(), { mode: 0o600 });
  chmodSync(webIdentityFile, 0o600);
  file.discard();
  const stored = await getSigningIdentity(identity.fingerprint);
  if (stored === undefined) throw new Error("the made identity is not held");
  return {
    setup: {
      ...(await acceptAsWebParty({
        token,
        identity: stored.name,
        inputCsvPath: workspace.webInput,
      })),
      signer: stored.handle,
    },
    webIdentityFile,
    webFingerprint: identity.fingerprint,
  };
}

async function runBothParties(setup: WebPartySetup): Promise<WebPartyOutcome> {
  const [cliRun, web] = await Promise.allSettled([
    startCli({
      args: ["exchange", workspace.cliInput, workspace.cliOutput],
      cwd: workspace.cliDir,
      timeoutMs: CLI_DEADLINE_MS,
    }),
    runWebPartyExchange({
      dropDir: workspace.dropDir,
      setup,
      pollIntervalMs: POLL_INTERVAL_MS,
      peerTimeoutMs: PEER_TIMEOUT_MS,
    }),
  ]);
  if (web.status === "rejected") throw web.reason;
  if (cliRun.status === "rejected") throw cliRun.reason;
  expectCliSucceeded(cliRun.value, "exchange");
  return web.value;
}

/** The files the web party's completion screen offers, written where its
 * holder would save them, with the fingerprints it lists. */
async function saveWebDownloads(
  outcome: WebPartyOutcome,
  setup: WebPartySetup,
): Promise<{
  record: string;
  result: string;
  receipt: string;
  ownFingerprint: string;
  partnerFingerprint: string;
}> {
  const { result, handshakeRole } = outcome;
  if (result.signedReceipt === undefined)
    throw new Error("the web party's run signed no receipt");
  const blobs = new Map<string, Blob>();
  const urls: ObjectUrls = {
    create: (blob) => {
      const url = `blob:download-${blobs.size}`;
      blobs.set(url, blob);
      return url;
    },
    revoke: () => {},
  };
  const outputs = buildRunOutputs(
    result,
    setup.prepared,
    urls,
    undefined,
    await signedRunReceipt(result.signedReceipt, handshakeRole),
  );
  if (
    outputs.kind !== "matched" ||
    outputs.record === undefined ||
    outputs.receipt === undefined
  )
    throw new Error(
      "the completion screen offers no result, record or receipt",
    );
  const save = async (url: string, name: string): Promise<string> => {
    const target = path.join(workspace.webDir, name);
    const blob = blobs.get(url);
    if (blob === undefined) throw new Error(`no download behind ${name}`);
    writeFileSync(target, await blob.text(), { mode: 0o600 });
    return target;
  };
  const record = await save(
    outputs.record.recordUrl,
    outputs.record.recordFileName,
  );
  await save(outputs.record.keysUrl, outputs.record.keysFileName);
  if (outputs.record.terms === undefined)
    throw new Error("the completion screen offers no agreed-terms file");
  // Saved under the name the screen offers, which is where receipt verify
  // looks for it beside the record.
  await save(outputs.record.terms.url, outputs.record.terms.fileName);
  return {
    record,
    result: await save(outputs.resultsUrl, "results.csv"),
    receipt: await save(
      outputs.receipt.receiptUrl,
      outputs.receipt.receiptFileName,
    ),
    ownFingerprint: outputs.receipt.ownFingerprint,
    partnerFingerprint: outputs.receipt.partnerFingerprint,
  };
}

/** The one file in the CLI's output folder whose name starts with `prefix`
 * and ends with `suffix`. */
function cliOutputFile(prefix: string, suffix: string): string {
  const names = readdirSync(workspace.cliOutput).filter(
    (name) =>
      name.startsWith(prefix) &&
      name.endsWith(suffix) &&
      !name.endsWith(".keys.json") &&
      !name.endsWith(".terms.json"),
  );
  if (names.length !== 1)
    throw new Error(`expected one ${prefix}*${suffix}, found ${names.length}`);
  return path.join(workspace.cliOutput, names[0]);
}

/** Both parties' receipts pass `alcove receipt verify`, each anchored by its
 * holder's own identity and the fingerprint it took from the partner. */
async function expectBothReceiptsVerify(params: {
  web: Awaited<ReturnType<typeof saveWebDownloads>>;
  webIdentityFile: string;
  webFingerprint: string;
  cliFingerprint: string;
}): Promise<void> {
  const { web, webIdentityFile, webFingerprint, cliFingerprint } = params;
  expect(web.ownFingerprint).toBe(webFingerprint);
  expect(web.partnerFingerprint).toBe(cliFingerprint);
  // The CLI pinned the web party's certificate, at accept or at first
  // contact.
  expect(cliConfig().signing).toMatchObject({
    partner_fingerprint: webFingerprint,
  });

  const webVerify = await cli(
    [
      "receipt",
      "verify",
      web.record,
      workspace.webInput,
      web.result,
      "--signed-record",
      web.receipt,
      "--identity-file",
      webIdentityFile,
      "--partner-fingerprint",
      web.partnerFingerprint,
    ],
    "receipt verify (the web party's receipt)",
  );
  expect(webVerify.output).toContain("SIGNED RECEIPT VERIFIED");
  // The record verifies too: its agreed-terms hash is checked from the
  // agreed-terms file the screen offered beside it.
  expect(webVerify.output).toMatch(/^\s*VERIFIED: /m);
  expect(webVerify.output).not.toContain("not checked");

  const cliVerify = await cli(
    [
      "receipt",
      "verify",
      cliOutputFile("alcove-record-", ".json"),
      workspace.cliInput,
      cliOutputFile("alcove-results-", ".csv"),
      "--signed-record",
      cliOutputFile("alcove-receipt-", ".json"),
      "--config-file",
      workspace.cliConfig,
    ],
    "receipt verify (the CLI party's receipt)",
  );
  expect(cliVerify.output).toContain("SIGNED RECEIPT VERIFIED");
}

describe("a web party and a CLI party that both sign", () => {
  test("the CLI invites before it signs, with a fingerprint starting with a dash; the web party pins it at first contact", async () => {
    writeFileSync(
      workspace.cliIdentityFile,
      serializeSigningIdentity(
        await generateSigningIdentity(CLI_IDENTITY, {
          privateKey: DASH_FINGERPRINT_CLI_KEY,
        }),
      ),
      { mode: 0o600 },
    );
    const cliFp = await fingerprintMade(
      workspace.cliIdentityFile,
      CLI_IDENTITY,
    );
    expect(cliFp).toBe(DASH_CLI_FINGERPRINT);
    const invite = await cli(
      ["invite", "--identity", CLI_IDENTITY, workspace.cliInput],
      "invite",
    );
    cliSignsReceipts();
    const token = invitationFrom(invite);
    expect(await decodeInvitation(token)).not.toHaveProperty(
      "inviterSigningFingerprint",
    );

    const { setup, webIdentityFile, webFingerprint } =
      await webAcceptorSigning(token);
    expect(setup).not.toHaveProperty("partnerFingerprint");
    const outcome = await runBothParties(setup);

    await expectBothReceiptsVerify({
      web: await saveWebDownloads(outcome, setup),
      webIdentityFile,
      webFingerprint,
      cliFingerprint: cliFp,
    });
  });

  test("the CLI invites signing; the web party pins the fingerprint the invitation states before the first send", async () => {
    const cliFp = await fingerprintMade(
      workspace.cliIdentityFile,
      CLI_IDENTITY,
    );
    const token = await cliInvitesSigning();
    expect((await decodeInvitation(token)).inviterSigningFingerprint).toBe(
      cliFp,
    );

    const { setup, webIdentityFile, webFingerprint } =
      await webAcceptorSigning(token);
    expect(setup.partnerFingerprint).toBe(cliFp);
    const outcome = await runBothParties(setup);

    await expectBothReceiptsVerify({
      web: await saveWebDownloads(outcome, setup),
      webIdentityFile,
      webFingerprint,
      cliFingerprint: cliFp,
    });
  });

  test("the CLI replaces its identity after inviting; the web party refuses it before any data is sent", async () => {
    await fingerprintMade(workspace.cliIdentityFile, CLI_IDENTITY);
    const token = await cliInvitesSigning();
    await cliReplacesIdentity();
    const { setup } = await webAcceptorSigning(token);

    const [cliRun, web] = await Promise.allSettled([
      startCli({
        args: ["exchange", workspace.cliInput, workspace.cliOutput],
        cwd: workspace.cliDir,
        timeoutMs: CLI_DEADLINE_MS,
      }),
      runWebPartyExchange({
        dropDir: workspace.dropDir,
        setup,
        pollIntervalMs: POLL_INTERVAL_MS,
        peerTimeoutMs: PEER_TIMEOUT_MS,
      }),
    ]);
    if (web.status === "fulfilled")
      throw new Error("the web party ran against the replaced identity");
    const refusal = String((web.reason as Error).message);
    expect(refusal).toContain(PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent);
    expect(ownCertificateRefusalCopy(refusal, "acceptor")).toContain(
      "ask your partner for a new invitation",
    );
    if (cliRun.status === "rejected") throw cliRun.reason;
    expect(cliRun.value.exitCode, cliRun.value.output).not.toBe(0);
    expect(
      existsSync(workspace.cliOutput)
        ? readdirSync(workspace.cliOutput).filter((name) =>
            name.endsWith(".csv"),
          )
        : [],
    ).toEqual([]);
  });

  test("the web party invites, signing with an identity loaded from a file; the CLI pins it at accept", async () => {
    const cliFp = await fingerprintMade(
      workspace.cliIdentityFile,
      CLI_IDENTITY,
    );
    const webIdentityFile = path.join(workspace.webDir, "identity.json");
    const webFp = await fingerprintMade(webIdentityFile, WEB_IDENTITY);
    const { identity } = await loadSigningIdentityFile(
      readFileSync(webIdentityFile, "utf8"),
    );
    expect(identity.fingerprint).toBe(webFp);

    const minted = await inviteAsWebParty({
      identity: identity.name,
      inputCsvPath: workspace.webInput,
      dropDir: workspace.dropDir,
      signingFingerprint: webFp,
    });
    expect(
      (await decodeInvitation(minted.encoded)).inviterSigningFingerprint,
    ).toBe(webFp);
    await cli(
      [
        "accept",
        "--identity",
        CLI_IDENTITY,
        "--consent-to-terms",
        minted.encoded,
        workspace.cliInput,
      ],
      "accept",
    );
    expect(cliConfig().signing).toEqual({
      mode: "none",
      partner_fingerprint: webFp,
    });
    cliSignsReceipts();

    const setup: WebPartySetup = { ...minted, signer: identity.handle };
    const outcome = await runBothParties(setup);

    await expectBothReceiptsVerify({
      web: await saveWebDownloads(outcome, setup),
      webIdentityFile,
      webFingerprint: webFp,
      cliFingerprint: cliFp,
    });
  });
});
