/**
 * The `alcove accept` child that accepts an invitation in the console:
 * offline, with advance consent and no run, as an operator runs it in the
 * working folder by hand. The CLI decodes and checks the invitation, writes
 * `alcove.yaml` and `.alcove.key` there with the connection the console
 * holds, and stops; `alcove config set` then writes this party's other
 * choices into that `alcove.yaml` ({@link acceptanceConfigSet}), and the
 * console's exchange child runs the pair. Contract:
 * docs/spec/SERVER_JOB_SUBPROCESS.md, "Accept invocation".
 */

import {
  CREDENTIAL_FILE_FIELD_SPELLINGS,
  composedCredentialFields,
} from "@jobContract/connectionPathFields";
import { composedSigning } from "@jobContract/intentSchemas";

import { runCapturedCliChild } from "./capturedCliChild";

import type { JobAcceptanceIntent } from "@jobContract/intentSchemas";
import type { PartnerOriginText } from "@alcove/core";

import type { ConfigSetSettings, ConfigSetTerms } from "./settingsChild";
import type { AcceptedConnection } from "./intentConfig";
import type { CapturedChildStop } from "./capturedCliChild";

/** The child's budget: it reads the whole input file to check it against the
 * terms, so a large mounted file takes a while. */
const ACCEPT_SIGTERM_MS = 300_000;

const ACCEPT_SIGKILL_GRACE_MS = 5_000;

/** The stderr kept for a refusal: the CLI writes its reason last. */
const ACCEPT_STDERR_TAIL_CAP = 8192;

/**
 * How the child ended: `accepted` when it exited 0; `refused` when it exited
 * non-zero, with what it last wrote on stderr; `failed` when it could not be
 * spawned or was killed.
 */
export type AcceptChildResult =
  | { kind: "accepted" }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

/** The paths and choices one accept child is given. */
export interface AcceptChildArgs {
  binaryPath: string;
  configPath: string;
  keyPath: string;
  /** The server-written file holding the encoded invitation. */
  invitationPath: string;
  /** The mounted input, joined under the server's input mount. */
  inputPath: string;
  /** This party's label in the agreed terms. */
  identity: string;
  /** The delimiter this party's input is read and result written with,
   * resolved by the intent schema; absent means commas. */
  csvDelimiter?: string;
  /** Whether several of this party's records may match one of the
   * partner's; absent or false keeps the `false` the CLI writes. */
  deduplicate?: boolean;
  /** The connection the console holds, server-side state. */
  connection: AcceptedConnection;
}

/**
 * The child's argv: a fixed template, every path server-anchored. The two
 * client-derived values, the label and the delimiter, are each a single
 * `--flag=value` token, so neither is read as a flag or a positional
 * whatever it holds; the invitation is read from its file (`@path`), never
 * from the command line. The connection flags are drawn from the
 * connection the console holds ({@link acceptConnectionArgv}).
 *
 * @internal exported for testing
 */
export function acceptArgv(args: AcceptChildArgs): Array<string> {
  return [
    args.binaryPath,
    "accept",
    "--consent-to-terms",
    "--no-run",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    `--identity=${args.identity}`,
    ...(args.csvDelimiter !== undefined
      ? [`--csv-delimiter=${args.csvDelimiter}`]
      : []),
    ...(args.deduplicate === true ? ["--deduplicate"] : []),
    ...acceptConnectionArgv(args.connection),
    `@${args.invitationPath}`,
    args.inputPath,
  ];
}

/**
 * The flags placing this party's side of the connection the console holds
 * on the one `alcove accept` seeds from the invitation: on sftp the
 * authored entry's username, credential `@path` references, keyboard
 * interactive toggle and each host-key fingerprint; on filedrop the mounted
 * folders, a split pair's outbound leg as `--outbound-path`. A webrtc
 * acceptance takes none: what the console adds to that connection is
 * written by `alcove config set` ({@link acceptanceConfigSet}). The server,
 * port and directory are the invitation's, which the console checks against
 * its own once the CLI has written them.
 */
function acceptConnectionArgv(connection: AcceptedConnection): Array<string> {
  switch (connection.channel) {
    case "webrtc":
      return [];
    case "sftp": {
      const entry = connection.serverEntry;
      return [
        ...(entry.username !== undefined
          ? [`--server-username=${entry.username}`]
          : []),
        ...composedCredentialFields(entry).map(
          ({ field, value }) =>
            `${CREDENTIAL_FILE_FIELD_SPELLINGS[field].flag}=${value}`,
        ),
        ...(entry.keyboardInteractive === true
          ? ["--server-keyboard-interactive"]
          : []),
        ...[entry.hostKeyFingerprint]
          .flat()
          .map((fingerprint) => `--server-host-key-fingerprint=${fingerprint}`),
      ];
    }
    case "filedrop":
      return [
        `--folder-path=${connection.rendezvousPath}`,
        ...(connection.outboundRendezvousPath !== undefined
          ? [`--outbound-path=${connection.outboundRendezvousPath}`]
          : []),
      ];
  }
}

/** What an acceptance writes with `alcove config set` into the
 * `alcove.yaml` `alcove accept` wrote ({@link acceptanceConfigSet}). */
export interface AcceptanceConfigSet {
  settings: ConfigSetSettings;
  terms?: ConfigSetTerms;
  identityFile?: string;
}

/**
 * This party's choices `alcove accept` takes no flag for, as one
 * `alcove config set` run writes them: the connection options, the output
 * and record-keeping settings, and the signing mode and identity file, each
 * a setting of its own, so the inviter's fingerprint `alcove accept` pinned
 * is kept; the metadata and standardization blocks through its terms file;
 * and on webrtc the intent's allowed relays and, for a coordination server
 * reached without TLS, `connection.server.secure: false`, which an
 * invitation cannot state. A choice the intent leaves unset is not written,
 * so the file keeps what the CLI wrote. `identityFile` is the console's
 * path for this party's signing identity, read only under `certificate`
 * mode.
 */
export function acceptanceConfigSet(
  intent: JobAcceptanceIntent,
  connection: AcceptedConnection,
  identityFile?: string,
): AcceptanceConfigSet {
  const signing = composedSigning(intent, identityFile);
  const settings: ConfigSetSettings = {
    ...intent.options,
    ...(intent.includeOwnColumns !== undefined
      ? { includeOwnColumns: intent.includeOwnColumns }
      : {}),
    ...(intent.includeMatchingKey !== undefined
      ? { includeMatchingKey: intent.includeMatchingKey }
      : {}),
    ...(intent.retentionDisposition !== undefined
      ? { retentionDisposition: intent.retentionDisposition }
      : {}),
    ...(intent.tokenMaxAgeDays !== undefined
      ? { tokenMaxAgeDays: intent.tokenMaxAgeDays }
      : {}),
    ...(signing !== undefined ? { signingMode: signing.mode } : {}),
    ...(intent.channel === "webrtc" && intent.allowedRelays !== undefined
      ? { allowedRelays: intent.allowedRelays }
      : {}),
    ...(connection.channel === "webrtc" && !connection.signalingServer.secure
      ? { serverSecure: false }
      : {}),
  };
  const { metadata, standardization } = intent;
  return {
    settings,
    ...(metadata !== undefined || standardization !== undefined
      ? {
          terms: {
            ...(metadata !== undefined ? { metadata } : {}),
            ...(standardization !== undefined ? { standardization } : {}),
          },
        }
      : {}),
    ...(signing?.identityFile !== undefined
      ? { identityFile: signing.identityFile }
      : {}),
  };
}

/**
 * Run `alcove accept` in the working folder (`cwd`) through the shared
 * captured-child boundary and reconcile how it ended. Its stdout is not read:
 * the accept writes files and reports on stderr.
 */
export async function runAcceptChild(
  args: AcceptChildArgs & {
    cwd: string;
    childEnv?: NodeJS.ProcessEnv;
    stop?: CapturedChildStop;
  },
): Promise<AcceptChildResult> {
  const outcome = await runCapturedCliChild({
    argv: acceptArgv(args),
    cwd: args.cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    sigtermMs: ACCEPT_SIGTERM_MS,
    sigkillGraceMs: ACCEPT_SIGKILL_GRACE_MS,
    stderrTailCap: ACCEPT_STDERR_TAIL_CAP,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  if (outcome.code !== 0)
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  return { kind: "accepted" };
}
