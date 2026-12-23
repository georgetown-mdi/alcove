/**
 * The `alcove invite` child that mints a console invitation: offline,
 * over the `alcove.yaml` the console wrote into the working folder, as an
 * operator runs it there by hand. The CLI generates the shared secret, writes
 * `.alcove.key` beside the configuration, and prints the token on stdout.
 * Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Invite invocation".
 */

import { MAX_ENCODED_INVITATION_LENGTH } from "@alcove/core/config/invitation";
import { isBareFolderName } from "@alcove/core/config/folderName";

import { runCapturedCliChild } from "./capturedCliChild";

import type { CapturedChildStop } from "./capturedCliChild";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";

/** The child's budget: it reads the whole input file to check it against the
 * terms, so a large mounted file takes a while. */
const INVITE_SIGTERM_MS = 300_000;

const INVITE_SIGKILL_GRACE_MS = 5_000;

/** The token and the line break `alcove invite` prints after it. */
const INVITE_STDOUT_CAP = MAX_ENCODED_INVITATION_LENGTH + 2;

/** The stderr kept for a refusal: the CLI writes its reason last. */
const INVITE_STDERR_TAIL_CAP = 8192;

/** An encoded invitation is unpadded base64url. */
const ENCODED_INVITATION_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * How the child ended: `minted` with the token it printed; `refused` when it
 * exited non-zero, with what it last wrote on stderr; `failed` when it could
 * not be spawned, was killed, or printed something other than one token.
 */
export type InviteChildResult =
  | { kind: "minted"; token: string }
  | { kind: "refused"; stderrTail: PartnerOriginText | null }
  | { kind: "failed" };

/** The paths and lifetime one invite child is given, every path server-chosen. */
export interface InviteChildArgs {
  binaryPath: string;
  configPath: string;
  keyPath: string;
  /** The invitation's lifetime, a schema-bounded whole number of seconds. */
  lifetimeSeconds: number;
  /** The mounted input, joined under the server's input mount. */
  inputPath: string;
  /** For a filedrop configuration, the names the invitation gives its
   * folders: the console's own names for its mounts, each a single folder
   * name ({@link isBareFolderName}). */
  folderNames?: { folderName?: string; outboundFolderName?: string };
}

/**
 * The child's argv: a fixed template, every element a server constant, a
 * server-anchored path, or a folder name from the server's environment in a
 * single `--folder-name=` token. The one client-derived value, the lifetime,
 * is an integer in a single `--expires-in=<N>s` token, and the input path's
 * final segment, admitted as a single safe name, is a positional.
 *
 * @internal exported for testing
 */
export function inviteArgv(args: InviteChildArgs): Array<string> {
  if (!Number.isSafeInteger(args.lifetimeSeconds) || args.lifetimeSeconds < 1)
    throw new Error("an invitation lifetime is a positive whole number");
  const { folderName, outboundFolderName } = args.folderNames ?? {};
  for (const name of [folderName, outboundFolderName])
    if (name !== undefined && !isBareFolderName(name))
      throw new Error("an invitation folder name is a single folder name");
  return [
    args.binaryPath,
    "invite",
    `--config-file=${args.configPath}`,
    `--key-file=${args.keyPath}`,
    `--expires-in=${args.lifetimeSeconds}s`,
    ...(folderName !== undefined ? [`--folder-name=${folderName}`] : []),
    ...(outboundFolderName !== undefined
      ? [`--outbound-folder-name=${outboundFolderName}`]
      : []),
    args.inputPath,
  ];
}

/**
 * The token a successful child printed, or undefined unless stdout is one
 * encoded invitation within core's length bound and a line break.
 *
 * @internal exported for testing
 */
export function invitationTokenOf(stdout: string): string | undefined {
  const token = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  return token.length > 0 &&
    token.length <= MAX_ENCODED_INVITATION_LENGTH &&
    ENCODED_INVITATION_PATTERN.test(token)
    ? token
    : undefined;
}

/**
 * Run `alcove invite` in the working folder (`cwd`) through the shared
 * captured-child boundary and reconcile how it ended.
 */
export async function runInviteChild(
  args: InviteChildArgs & {
    cwd: string;
    childEnv?: NodeJS.ProcessEnv;
    stop?: CapturedChildStop;
  },
): Promise<InviteChildResult> {
  const outcome = await runCapturedCliChild({
    argv: inviteArgv(args),
    cwd: args.cwd,
    ...(args.childEnv !== undefined ? { childEnv: args.childEnv } : {}),
    sigtermMs: INVITE_SIGTERM_MS,
    sigkillGraceMs: INVITE_SIGKILL_GRACE_MS,
    stdoutCap: INVITE_STDOUT_CAP,
    stderrTailCap: INVITE_STDERR_TAIL_CAP,
    ...(args.stop !== undefined ? { stop: args.stop } : {}),
  });
  if (outcome.kind !== "exited" || outcome.code === null)
    return { kind: "failed" };
  if (outcome.code !== 0)
    return { kind: "refused", stderrTail: outcome.stderrTail ?? null };
  const token =
    outcome.stdout === undefined
      ? undefined
      : invitationTokenOf(outcome.stdout);
  return token === undefined ? { kind: "failed" } : { kind: "minted", token };
}
