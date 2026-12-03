import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { stringify as stringifyYaml } from "yaml";

import { FINGERPRINT_REGEX, parseSensitiveYaml } from "@alcove/core";

import { fillInConnection } from "../interop/cliParty.ts";

import {
  BUILT_CLI,
  CLI_ACCEPT_TIMEOUT_MS,
  CLI_DEADLINE_MS,
  INVITATION_SHAPE,
  UNREACHABLE_STUN,
  outcomeOf,
  requireBuiltCli,
  runCliToExit,
  spawnCli,
} from "./cliPeer.ts";
import {
  CLI_IDENTITY,
  CLI_PARTY_CSV,
  LEG_ENVIRONMENT_FAILURE,
} from "./legTypes.ts";

import type {
  BrowserReceiptFiles,
  DownloadedFile,
  MadeIdentityFile,
  ReceiptVerification,
  SignedCliOutcome,
} from "./legTypes.ts";
import type { CliProgram, SpawnedCli } from "./cliPeer.ts";

/**
 * The signing `alcove` party of the signed live WebRTC leg, in either seat:
 * the real program with a signing identity of its own, `signing.mode:
 * certificate` in its configuration and no partner pin, as an operator turns
 * on signed receipts for a one-off exchange. It adopts the browser party's
 * certificate at first contact, and its receipt and the browser party's are
 * both checked with `alcove verify-receipt`.
 */

/** Where a coordination server is, as a configuration's connection block
 * states it. */
export interface BrokerLocation {
  port: number;
  path: string;
}

/** A signing `alcove` party: its identity made, and once started, an
 * `alcove exchange` running in its working directory. */
export interface SignedCliParty {
  /** The fingerprint `alcove fingerprint` printed for its identity. */
  fingerprint: string;
  /** Write a signing identity file for `name` with `alcove fingerprint`, as
   * a party moving to the browser has one. */
  identityFileFor: (name: string) => Promise<MadeIdentityFile>;
  /** Mint an invitation from a webrtc inviter configuration at the broker,
   * start the exchange, and return the invitation. */
  invite: () => Promise<string>;
  /** Accept `invitation` into a configuration, point it at the broker over
   * `ws://`, and start the exchange. */
  accept: (invitation: string) => Promise<void>;
  /** Wait for the exchange to end, then check its receipt. */
  outcome: () => Promise<SignedCliOutcome>;
  /** Check the browser party's receipt with `alcove verify-receipt`, anchored
   * by the files and fingerprint its holder has. */
  verifyBrowserReceipt: (
    files: BrowserReceiptFiles,
  ) => Promise<ReceiptVerification>;
  /** Kill the run if it is still going, and remove the working directory.
   * Idempotent. */
  stop: () => Promise<void>;
}

/** The webrtc connection block of the inviting seat, at `broker` over
 * `ws://`, gathering host candidates only. */
function inviterConnectionBlock(broker: BrokerLocation): string {
  return [
    "connection:",
    "  channel: webrtc",
    "  role: inviter",
    "  server:",
    "    host: 127.0.0.1",
    `    port: ${broker.port}`,
    `    path: ${broker.path}`,
    "    secure: false",
    "  stun:",
    `    - ${UNREACHABLE_STUN}`,
    "  options:",
    `    peer_timeout_ms: ${CLI_ACCEPT_TIMEOUT_MS}`,
    "",
  ].join("\n");
}

function readConfig(configPath: string): Record<string, unknown> {
  return parseSensitiveYaml(
    readFileSync(configPath, "utf8"),
    "CLI configuration",
  ) as Record<string, unknown>;
}

/** Turn on signed receipts in `configPath` with `identityFile`, with no
 * partner pin. */
function signWith(configPath: string, identityFile: string): void {
  const config = readConfig(configPath);
  config.signing = { mode: "certificate", identity_file: identityFile };
  writeFileSync(configPath, stringifyYaml(config), { mode: 0o600 });
}

/** The one file in `folder` whose name starts with `prefix` and ends with
 * `suffix`, leaving out the keys and terms files beside a record. */
function onlyFile(folder: string, prefix: string, suffix: string): string {
  const names = readdirSync(folder).filter(
    (name) =>
      name.startsWith(prefix) &&
      name.endsWith(suffix) &&
      !name.endsWith(".keys.json") &&
      !name.endsWith(".terms.json"),
  );
  if (names.length !== 1)
    throw new Error(
      `expected one ${prefix}*${suffix} in ${folder}, found ${names.length}`,
    );
  return path.join(folder, names[0]);
}

/** The identities the two certificates of the receipt `receiptText` state,
 * initiator first. */
function receiptParties(receiptText: string): [string, string] {
  const receipt = JSON.parse(receiptText) as {
    initiator: { certificate: { identity: string } };
    responder: { certificate: { identity: string } };
  };
  return [
    receipt.initiator.certificate.identity,
    receipt.responder.certificate.identity,
  ];
}

/** Longest one `alcove verify-receipt` may take. It is local work over a few
 * small files, so this bounds a process that hung rather than a slow one. */
const VERIFY_DEADLINE_MS = 60_000;

/** Run `alcove <args>` to its exit, whatever its exit code, and report what
 * it wrote. */
async function runToVerdict(
  program: CliProgram,
  args: Array<string>,
  cwd: string,
): Promise<ReceiptVerification> {
  const run = spawnCli(program, args, { cwd, deadlineMs: VERIFY_DEADLINE_MS });
  try {
    const { exitCode } = await run.ended;
    if (run.killedOnDeadline())
      throw new Error(
        `${LEG_ENVIRONMENT_FAILURE} 'alcove ${args[0]}' was killed on its ` +
          `deadline\n${run.output()}`,
      );
    return { exitCode, output: run.output() };
  } finally {
    await run.stop();
  }
}

/**
 * Make the signing CLI party's identity under {@link CLI_IDENTITY} with
 * `alcove fingerprint`, in a working directory of its own, ready to take
 * either seat at `broker`.
 *
 * Rejects with a {@link LEG_ENVIRONMENT_FAILURE} message when the CLI is not
 * built or `alcove fingerprint` fails.
 */
export async function makeSignedCliParty(
  broker: BrokerLocation,
  program: CliProgram = BUILT_CLI,
): Promise<SignedCliParty> {
  requireBuiltCli(program);

  const work = mkdtempSync(path.join(tmpdir(), "alcove-live-signed-cli-"));
  const inputPath = path.join(work, "input.csv");
  const outputPath = path.join(work, "results");
  const configPath = path.join(work, "alcove.yaml");
  const keyPath = path.join(work, "alcove.key");
  const identityPath = path.join(work, "identity.json");
  const browserFiles = path.join(work, "browser");
  writeFileSync(inputPath, CLI_PARTY_CSV);
  mkdirSync(browserFiles);

  let run: SpawnedCli | undefined;
  const stop = async (): Promise<void> => {
    await run?.stop();
    rmSync(work, { recursive: true, force: true });
  };

  const fingerprintOf = async (
    identityFile: string,
    name: string,
  ): Promise<string> => {
    const lines = (
      await runCliToExit(
        program,
        ["fingerprint", "--identity-file", identityFile, "--identity", name],
        work,
      )
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => FINGERPRINT_REGEX.test(line));
    if (lines.length !== 1)
      throw new Error(
        `${LEG_ENVIRONMENT_FAILURE} 'alcove fingerprint' printed ` +
          `${lines.length} fingerprints for ${name}`,
      );
    return lines[0];
  };

  const startExchange = (): void => {
    run = spawnCli(
      program,
      [
        "exchange",
        inputPath,
        outputPath,
        "--config-file",
        configPath,
        "--key-file",
        keyPath,
        "--log-level",
        "info",
      ],
      { cwd: work, deadlineMs: CLI_DEADLINE_MS },
    );
  };

  let fingerprint: string;
  try {
    fingerprint = await fingerprintOf(identityPath, CLI_IDENTITY);
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    fingerprint,
    identityFileFor: async (name) => {
      const identityFile = path.join(
        mkdtempSync(path.join(work, "made-")),
        "identity.json",
      );
      const made = await fingerprintOf(identityFile, name);
      return { text: readFileSync(identityFile, "utf8"), fingerprint: made };
    },
    invite: async () => {
      // A first invite writes the configuration with a connection block to
      // fill in; its invitation and key are discarded, and the second mints
      // from the filled-in, signing configuration.
      await runCliToExit(
        program,
        [
          "invite",
          inputPath,
          "--config-file",
          configPath,
          "--key-file",
          path.join(work, "discarded.key"),
          "--identity",
          CLI_IDENTITY,
        ],
        work,
      );
      fillInConnection(configPath, inviterConnectionBlock(broker));
      signWith(configPath, identityPath);
      const invitation = (
        await runCliToExit(
          program,
          [
            "invite",
            inputPath,
            "--config-file",
            configPath,
            "--key-file",
            keyPath,
          ],
          work,
        )
      ).trim();
      if (!INVITATION_SHAPE.test(invitation))
        throw new Error(
          `${LEG_ENVIRONMENT_FAILURE} 'alcove invite' printed no invitation ` +
            `from ${configPath}`,
        );
      startExchange();
      return invitation;
    },
    accept: async (invitation) => {
      await runCliToExit(
        program,
        [
          "accept",
          "--no-run",
          "--consent-to-terms",
          "--identity",
          CLI_IDENTITY,
          "--config-file",
          configPath,
          "--key-file",
          keyPath,
          invitation,
          inputPath,
        ],
        work,
      );
      // An invitation's endpoint has no scheme, so the configuration accept
      // seeds dials over TLS; the broker here serves plain `ws://`, which the
      // operator states as `accept` says to.
      const config = readConfig(configPath);
      const connection = config.connection as {
        server: Record<string, unknown>;
        stun?: Array<string>;
        options?: Record<string, unknown>;
      };
      connection.server.secure = false;
      connection.stun = [UNREACHABLE_STUN];
      connection.options = { peer_timeout_ms: CLI_ACCEPT_TIMEOUT_MS };
      writeFileSync(configPath, stringifyYaml(config), { mode: 0o600 });
      signWith(configPath, identityPath);
      startExchange();
    },
    outcome: async () => {
      if (run === undefined)
        throw new Error("the signing CLI party's exchange was never started");
      const cli = await outcomeOf(run, outputPath);
      if (cli.exitCode !== 0 || cli.killedOnDeadline)
        return {
          cli,
          configuration: readFileSync(configPath, "utf8"),
          receiptParties: null,
          verification: null,
        };
      const receipt = onlyFile(outputPath, "alcove-receipt-", ".json");
      const verification = await runToVerdict(
        program,
        [
          "verify-receipt",
          onlyFile(outputPath, "alcove-record-", ".json"),
          inputPath,
          onlyFile(outputPath, "alcove-results-", ".csv"),
          "--signed-record",
          receipt,
          "--config-file",
          configPath,
        ],
        work,
      );
      return {
        cli,
        configuration: readFileSync(configPath, "utf8"),
        receiptParties: receiptParties(readFileSync(receipt, "utf8")),
        verification,
      };
    },
    verifyBrowserReceipt: async (files) => {
      const save = (file: DownloadedFile): string => {
        const target = path.join(browserFiles, path.basename(file.fileName));
        writeFileSync(target, file.text, { mode: 0o600 });
        return target;
      };
      const record = save(files.record);
      save(files.keys);
      return await runToVerdict(
        program,
        [
          "verify-receipt",
          record,
          save({ fileName: "input.csv", text: files.input }),
          save(files.result),
          "--signed-record",
          save(files.receipt),
          "--identity-file",
          save({ fileName: "identity.json", text: files.identityFile }),
          "--partner-fingerprint",
          files.partnerFingerprint,
        ],
        browserFiles,
      );
    },
    stop,
  };
}
