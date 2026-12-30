/**
 * The `alcove accept` child that accepts an invitation in the console, with
 * advance consent and no run, as an operator runs it in the working folder
 * by hand: the online form, with the URL of the connection the console
 * holds, for an SFTP or shared-folder acceptance, and the offline form for
 * WebRTC. The CLI decodes and checks the invitation, writes `alcove.yaml`
 * and `.alcove.key` there, and stops; the console then writes this party's
 * other choices into that `alcove.yaml` ({@link acceptanceEdit}), and the
 * console's exchange child runs the pair. Contract:
 * docs/spec/SERVER_JOB_SUBPROCESS.md, "Accept invocation".
 */

import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

import { formatSftpUrl } from "@alcove/connection-settings/sftpUrl";

import {
  CREDENTIAL_FILE_FIELD_SPELLINGS,
  composedCredentialFields,
} from "@alcove/printed-run-commands/connectionPathFields";
import { composedSigning } from "@alcove/console-job-api/intentSchemas";

import { identityFlag, runCapturedCliChild } from "./capturedCliChild";
import { statedSettings } from "./ownSettingsEdit";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { JobAcceptanceIntent } from "@alcove/console-job-api/intentSchemas";
import type { JobSftpServerEntry } from "@alcove/console-job-api/sftpConnection";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

import type {
  OwnServerSettings,
  OwnSettingValues,
  OwnSettingsEdit,
  OwnTermsBlocks,
} from "./ownSettingsEdit";
import type { AcceptedConnection } from "./intentConfig";
import type { CapturedChildStop } from "./capturedCliChild";

/** The child's budget: it reads the whole input file to check it against the
 * terms, so a large mounted file takes a while. */
const ACCEPT_SIGTERM_MS = 300_000;

const ACCEPT_SIGKILL_GRACE_MS = 5_000;

/**
 * How the child ended: `accepted` when it exited 0; `refused` when it exited
 * non-zero, with what it wrote on stderr; `failed` when it could not be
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
  /** This party's label in the agreed terms; absent over a kept
   * `alcove.yaml`, whose own label the CLI uses. */
  identity?: string;
  /** The delimiter this party's input is read and result written with,
   * resolved by the intent schema; absent means commas. */
  csvDelimiter?: string;
  /** Whether several of this party's records may match one of the
   * partner's; absent or false keeps the `false` the CLI writes. */
  deduplicate?: boolean;
  /** The flags and URL of the connection the console holds
   * ({@link acceptConnectionArgv}). */
  connectionArgv: ReadonlyArray<string>;
}

/**
 * The child's argv: a fixed template, every path server-anchored. The two
 * client-derived values, the label and the delimiter, are each a single
 * `--flag=value` token, so neither is read as a flag or a positional
 * whatever it holds; the invitation is read from its file (`@path`), never
 * from the command line. The connection's flags and URL come last, the URL
 * just before the invitation as the online form's positionals require.
 *
 * @internal exported for testing
 */
export function acceptArgv(args: AcceptChildArgs): Array<string> {
  return [
    args.binaryPath,
    "accept",
    "--log-level=warn",
    "--consent-to-terms",
    "--no-run",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    ...(args.identity !== undefined ? [identityFlag(args.identity)] : []),
    ...(args.csvDelimiter !== undefined
      ? [`--csv-delimiter=${args.csvDelimiter}`]
      : []),
    ...(args.deduplicate === true ? ["--deduplicate"] : []),
    ...args.connectionArgv,
    `@${args.invitationPath}`,
    args.inputPath,
  ];
}

/**
 * The connection the console holds as `alcove accept` takes it, whatever
 * the invitation names: on sftp the authored entry's username, credential
 * `@path` references, keyboard-interactive toggle and each host-key
 * fingerprint, then its `sftp://` URL (@alcove/connection-settings's
 * `formatSftpUrl`); on filedrop the mounted folder's `file://` URL. A split
 * pair's URL names its inbound leg, and `--retain-files --outbound-path` its
 * outbound one; one folder takes `--keep-url-folder`, so the written folders
 * are always the held ones and never a pair the invitation names. A webrtc
 * acceptance takes the offline form, so none: what the console adds to that
 * connection it writes into the file itself ({@link acceptanceEdit}).
 *
 * @throws {Error} @alcove/connection-settings's refusal of an authored host,
 *   port, or directory with no `sftp://` URL form.
 */
export function acceptConnectionArgv(
  connection: AcceptedConnection,
): Array<string> {
  switch (connection.channel) {
    case "webrtc":
      return [];
    case "sftp": {
      const entry = connection.serverEntry;
      const urlPath = entry.inboundPath ?? entry.path;
      const url = formatSftpUrl({
        host: entry.host,
        ...(entry.port !== undefined ? { port: entry.port } : {}),
        ...(urlPath !== undefined ? { path: urlPath } : {}),
      });
      return [
        ...heldFoldersArgv(entry.outboundPath),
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
        url,
      ];
    }
    case "filedrop":
      return [
        ...heldFoldersArgv(connection.outboundRendezvousPath),
        pathToFileURL(connection.rendezvousPath).href,
      ];
  }
}

/** The flags that make the held folders the ones written, whatever folders
 * the invitation names: a split pair's outbound leg, which the CLI takes only
 * in retain mode, or, for one folder, `--keep-url-folder`. */
function heldFoldersArgv(outboundPath: string | undefined): Array<string> {
  return outboundPath === undefined
    ? ["--keep-url-folder"]
    : ["--retain-files", `--outbound-path=${outboundPath}`];
}

/**
 * This party's choices `alcove accept` takes no flag for, as one edit of the
 * `alcove.yaml` it wrote: the connection options, the output and
 * record-keeping settings, and the signing mode and identity file, each a
 * setting of its own, so the inviter's fingerprint `alcove accept` pinned is
 * kept; the metadata and standardization blocks; and on webrtc the intent's
 * allowed relays and, for a coordination server reached without TLS,
 * `connection.server.secure: false`, which an invitation cannot state. A
 * choice the intent leaves unset is not written, so the file keeps what the
 * CLI wrote. `identityFile` is the console's path for this party's signing
 * identity, read only under `certificate` mode. `connection` is absent for a
 * retry whose console no longer holds one, and read only on webrtc.
 */
export function acceptanceEdit(
  intent: JobAcceptanceIntent,
  connection: AcceptedConnection | undefined,
  identityFile?: string,
): OwnSettingsEdit {
  const signing = composedSigning(intent, identityFile);
  const settings: OwnSettingValues = {
    ...intent.options,
    ...(intent.includeOwnColumns !== undefined
      ? { includeOwnColumns: intent.includeOwnColumns }
      : {}),
    ...(intent.includeMatchingKey !== undefined
      ? { includeMatchingKey: intent.includeMatchingKey }
      : {}),
    ...(intent.allowedBlankColumns !== undefined
      ? { allowedBlankColumns: intent.allowedBlankColumns }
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
    ...(connection?.channel === "webrtc" && !connection.signalingServer.secure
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
 * The edit that makes an `alcove.yaml` whose `connection.server` was written
 * from `written` name `held` instead: each setting in which the two differ.
 */
export function changedServerSettings(
  written: JobSftpServerEntry,
  held: JobSftpServerEntry,
): OwnServerSettings {
  const removed = Object.keys(written)
    .filter((name) => !(name in held))
    .map((name) => [name, null]);
  const changed = Object.entries(held).filter(
    ([name, value]) =>
      !isDeepStrictEqual(value, written[name as keyof JobSftpServerEntry]),
  );
  return Object.fromEntries([...removed, ...changed]);
}

/**
 * The edit that makes `current`, the `alcove.yaml` an acceptance's run is
 * about to use, state this request's choices, on a first create and on a
 * retry alike. A choice the request leaves unset goes back to what `accepted`,
 * the file as `alcove accept` wrote it, states; one neither states is removed.
 * The delimiter and `deduplicate` were this party's own flags to that command,
 * so unset they go back to commas and `false`. The partner's pinned
 * fingerprint, the partner's part of the terms, and what a run wrote into the
 * terms are left as `current` has them.
 *
 * @param choices - {@link acceptanceEdit}'s, for the same request.
 */
export function acceptedConfigurationEdit(
  intent: JobAcceptanceIntent,
  choices: OwnSettingsEdit,
  accepted: ExchangeSpec,
  current: ExchangeSpec,
): OwnSettingsEdit {
  const stated = statedSettings(current);
  const {
    partnerFingerprint: _pin,
    signingMode: acceptedMode,
    csvDelimiter: _delimiter,
    ...written
  } = statedSettings(accepted);
  const signingMode =
    choices.settings.signingMode ??
    acceptedMode ??
    (current.signing !== undefined ? "none" : undefined);
  const wanted: OwnSettingValues = {
    ...written,
    // An edit that turns `retain_files` on writes these two with it, and the
    // file is refused where one is then removed.
    ...((choices.settings.retainFiles ?? written.retainFiles) === true
      ? { timestampInFilename: true, locklessRendezvous: true }
      : {}),
    ...choices.settings,
    ...(intent.csvDelimiter !== undefined
      ? { csvDelimiter: intent.csvDelimiter }
      : {}),
    ...(signingMode !== undefined ? { signingMode } : {}),
  };
  const changed = Object.entries(wanted).filter(
    ([name, value]) =>
      !isDeepStrictEqual(value, stated[name as keyof OwnSettingValues]),
  );
  const cleared = Object.keys(stated)
    .filter((name) => name !== "partnerFingerprint" && !(name in wanted))
    .map((name) => [name, null]);
  const terms = acceptedTermsEdit(intent, accepted, current);
  return {
    settings: Object.fromEntries([...changed, ...cleared]),
    ...(Object.keys(terms).length > 0 ? { terms } : {}),
    ...(choices.identityFile !== undefined
      ? { identityFile: choices.identityFile }
      : {}),
  };
}

/** The terms blocks {@link acceptedConfigurationEdit} writes: those in which
 * `current` differs from what the request asks for. */
function acceptedTermsEdit(
  intent: JobAcceptanceIntent,
  accepted: ExchangeSpec,
  current: ExchangeSpec,
): OwnTermsBlocks {
  const metadata = intent.metadata ?? accepted.metadata;
  const standardization = intent.standardization ?? accepted.standardization;
  const { linkageTerms } = current;
  const identity = intent.identity ?? linkageTerms.identity;
  const deduplicate = intent.deduplicate ?? false;
  return {
    ...(identity !== linkageTerms.identity ||
    deduplicate !== linkageTerms.deduplicate
      ? { linkageTerms: { ...linkageTerms, identity, deduplicate } }
      : {}),
    ...(isDeepStrictEqual(metadata, current.metadata)
      ? {}
      : { metadata: metadata ?? null }),
    ...(isDeepStrictEqual(standardization, current.standardization)
      ? {}
      : { standardization: standardization ?? null }),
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
    keepStderr: true,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  if (outcome.code !== 0)
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  return { kind: "accepted" };
}
