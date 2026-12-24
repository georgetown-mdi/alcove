import { FileSyncConnection } from "@alcove/core/connection/fileSyncConnection";
import { UsageError } from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { classifyFailure } from "@alcove/core/failureClass";
import { getLogger } from "@alcove/untrusted-text/logger";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderOperatorSuppliedText,
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { PresentedHostKey } from "@alcove/core/utils/sshHostKey";

import { SSH2SFTPClientAdapter } from "./connection/ssh2SftpAdapter";
import {
  HOST_KEY_PROBE_DIALS_ONCE,
  markHostKeyTrustForRunOnly,
} from "./failureRemedy";
import { persistHostKeyFingerprint } from "./config";
import { exitCodeForError, withExitCode } from "./util/exit";
import { logFileSeparateFromStderr } from "./util/logging";
import { promptConfirm, writePromptLine } from "./util/prompt";

/**
 * How a confirmed first-use pin is persisted. Every connect path mutates the
 * in-memory connection so the real `open()` enforces the just-confirmed key; the
 * mode only governs how it reaches disk:
 *
 * - `write-now`: the config already exists on disk and the command does not
 *   re-write it (the `exchange` command), so the pin is written in place
 *   immediately.
 * - `save-with-config`: the command writes the connection to `configPath` later,
 *   after the handshake (the `invite`/`accept` online paths and `zero-setup
 *   --save`); the in-memory mutation flows into that write, so no separate write
 *   is needed here.
 * - `ephemeral`: nothing is persisted (a `zero-setup` run without `--save`, or
 *   an acceptance whose connection names another server than the kept
 *   configuration at `keptConfigPath`); the key is trusted for this exchange
 *   only, the way `ssh` to an unsaved host is.
 */
export type HostKeyPersistence =
  | { mode: "write-now"; configPath: string }
  | { mode: "save-with-config"; configPath: string }
  | { mode: "ephemeral"; keptConfigPath?: string };

/**
 * The two external effects {@link establishHostKeyTrust} performs, injectable so
 * the prompt/persist glue is unit-testable without a live server or a real TTY.
 * @internal
 */
export interface HostKeyTrustDeps {
  /** Connect just far enough to read the server's host key (see {@link FileSyncConnection.probeHostKeyFingerprint}). */
  probe: (
    connection: ConnectionConfig,
    verbosity: number,
  ) => Promise<PresentedHostKey>;
  /** Ask the operator to confirm; returns true only on an explicit yes. */
  confirm: (question: string) => Promise<boolean>;
}

/**
 * Compose a host-key refusal as a cause chain rather than one string:
 * `summary` becomes the error's own message and each `details` entry a
 * `cause` link of its own, in order -- first-party copy on its own link(s),
 * then one labelled link per chooser of the rest -- so the display cap
 * (`sanitizeErrorForDisplay`) bounds each chooser to its own budget. See
 * docs/spec/DISPLAY_REDACTION.md#message-display-budgets.
 */
const hostKeyRefusal = (summary: string, details: string[]): UsageError =>
  new UsageError(summary, {
    cause: details.reduceRight<unknown>(
      (cause, detail) => new Error(detail, { cause }),
      undefined,
    ),
  });

/**
 * A {@link hostKeyRefusal} whose summary is the catalog's sentence for
 * `cause`, tagged with it, so the remedy beneath it is the app's.
 */
const catalogRefusal = (cause: FailureCause, details: string[]): UsageError =>
  markFailureCause(hostKeyRefusal(failureCauseSentence(cause), details), cause);

const HOST_KEY_NOT_PINNED: FailureCause = { kind: "sftp-host-key-not-pinned" };
const HOST_KEY_NOT_TRUSTED: FailureCause = {
  kind: "sftp-host-key-not-trusted",
};
const HOST_KEY_NOT_READ: FailureCause = { kind: "sftp-host-key-not-read" };

export { HOST_KEY_PROBE_DIALS_ONCE };

/**
 * The refusal for a first-use probe that read no host key. It keeps the probe's
 * rejection as its cause, and the exit status that rejection maps to, so the
 * run exits as it would have had the exchange's own connect failed. A
 * rejection the catalog already names, such as a server that is not an SSH
 * server, keeps its own cause and remedy.
 */
function probeFailureRefusal(failure: unknown): Error {
  const refusal = new Error(failureCauseSentence(HOST_KEY_NOT_READ), {
    cause: failure,
  });
  return withExitCode(
    failureCauseOf(failure) === undefined
      ? markFailureCause(refusal, HOST_KEY_NOT_READ)
      : refusal,
    exitCodeForError(failure),
  );
}

const REAL_DEPS: HostKeyTrustDeps = {
  probe: (connection, verbosity) => {
    // The caller guarantees an sftp connection before invoking the probe (see
    // establishHostKeyTrust); narrow for probeHostKeyFingerprint's signature.
    const config = connection as Extract<ConnectionConfig, { channel: "sftp" }>;
    // A dial that dies before the peer identifies itself as an SSH server is
    // diagnosed by the adapter this probe dials through, which is the single
    // point every dial passes -- see connection/sftpPeerIdentification.
    return new FileSyncConnection(new SSH2SFTPClientAdapter({ verbosity }), {
      verbose: verbosity,
    }).probeHostKeyFingerprint(config);
  },
  confirm: promptConfirm,
};

/** The labelled refusal link naming the configured host. */
function hostDetailOf(host: string): string {
  return `configured host: ${redactPrivateKeyMaterial(host)}`;
}

/**
 * Refuse, from the configuration and the terminal alone, a first-use host-key
 * step that could never finish: an sftp connection with no
 * `host_key_fingerprint` pinned, on a run whose stdin is not an interactive
 * terminal. A no-op wherever {@link establishHostKeyTrust} is one.
 * `establishHostKeyTrust` makes the same check before it probes; a command
 * with network contact of its own ahead of that step calls this first, so a
 * run refused here contacts nothing.
 */
export function assertHostKeyTrustCanBeEstablished(
  connection: ConnectionConfig,
  persistence: HostKeyPersistence,
): void {
  if (connection.channel !== "sftp") return;
  if (connection.server.hostKeyFingerprint !== undefined) return;
  // stdin must be an interactive terminal to prompt. The strict `!== true` test
  // mirrors openInputSource: isTTY is `undefined` (not `false`) for a pipe, a
  // `< file` redirect, or a CSV piped through stdin, so this fails closed for
  // every non-interactive run rather than hang on a prompt that can never be
  // answered or silently auto-accept.
  if (process.stdin.isTTY === true) return;
  // On an offline-accept-seeded config the host is the PARTNER's, copied
  // verbatim out of the invitation endpoint (connectionFromEndpoint), and
  // unbounded by SFTPServerSchema in length or format; the config path is the
  // operator's own, and unbounded too. Each rides a labelled link of its own
  // in the refusal, passed through the private-key redaction where it is
  // interpolated -- see
  // docs/spec/DISPLAY_REDACTION.md#message-display-budgets.
  const hostDetail = hostDetailOf(connection.server.host);
  const refusal = catalogRefusal(
    HOST_KEY_NOT_PINNED,
    persistence.mode !== "ephemeral"
      ? [
          `configuration file: ${redactPrivateKeyMaterial(persistence.configPath)}`,
          hostDetail,
        ]
      : [hostDetail],
  );
  throw persistence.mode === "ephemeral"
    ? markHostKeyTrustForRunOnly(refusal)
    : refusal;
}

/**
 * Establish first-use SSH host-key trust for an sftp connection with no
 * `host_key_fingerprint` pinned, the moment before it is opened. Modeled on
 * ssh's trust-on-first-use; shared by every interactive connect path
 * (`exchange`, the online `invite`/`accept`, and `zero-setup`), persistence
 * differing per command. Full behavior:
 * docs/spec/SFTP_CONNECTION.md#sftp-host-key-verification ("First-use trust
 * (ssh-style)").
 *
 * Not sftp, or a pin already set, is a no-op: the caller proceeds and the
 * real connect that follows still verifies the pin and fails closed on a
 * mismatch. A changed key is never handled here -- it fails closed in core
 * and is re-pinned only by a manual config edit.
 *
 * Mutates `connection.server.hostKeyFingerprint` in place on success so the
 * caller's subsequent open() verifies the just-confirmed key, which also
 * catches a key swapped between this probe and that connect. A caller that
 * clones the connection for live use (`applyConnectionCredentials`) must
 * invoke this on the ORIGINAL before cloning, so the mutation reaches both the
 * live connect and the persisted config.
 *
 * @param deps injectable probe/confirm; defaults to the real implementations
 *   (a throwaway probe connection and the stderr y/N prompt). `@internal`.
 */
export async function establishHostKeyTrust(
  connection: ConnectionConfig,
  options: {
    verbosity: number;
    loggerName: string;
    persistence: HostKeyPersistence;
  },
  deps: HostKeyTrustDeps = REAL_DEPS,
): Promise<void> {
  assertHostKeyTrustCanBeEstablished(connection, options.persistence);
  if (connection.channel !== "sftp") return;
  if (connection.server.hostKeyFingerprint !== undefined) return;

  const { verbosity, loggerName, persistence } = options;
  const log = getLogger(loggerName);
  // The host reaches the operator down two routes with different escape points:
  // the refusal below, composed raw because the display boundary escapes the
  // rendered cause chain once, and the log/prompt lines, whose call sites are
  // themselves that value's display sink.
  const host = connection.server.host;
  const hostDisplay = redactAndSanitizeForDisplay(host);

  // Probe on a throwaway connection (its own adapter): the verifier records the
  // presented key and refuses, so no credential is ever sent and nothing needs
  // closing. One dial, so the connect timeout bounds the operator's wait for
  // the prompt; the exchange's own connect keeps its reconnect setting.
  const probeConnection: ConnectionConfig = {
    ...connection,
    options: { ...connection.options, maxReconnectAttempts: 0 },
  };
  let presented: PresentedHostKey;
  try {
    presented = await deps.probe(probeConnection, verbosity);
  } catch (err) {
    // An internal fault (bare or behind the transport's message-bridge wraps)
    // is not the probe's own connect failure the refusal below narrates;
    // rethrow it unchanged so it keeps exit 70 and its own next-step line.
    if (classifyFailure(err) === "internal-fault") throw err;
    throw probeFailureRefusal(err);
  }

  const keptConfigDisplay =
    persistence.mode === "ephemeral" && persistence.keptConfigPath !== undefined
      ? redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(persistence.keptConfigPath),
        )
      : undefined;

  // presented.keyType is the server's choice within the bound core's
  // keyTypeFromBlob applies, so escape it before it reaches the operator's
  // terminal/log (the same treatment fileSyncConnection's verifiers give it).
  // The fingerprint is base64. The question is answered against this line, so
  // it goes where the question is asked whatever the log level and sink; a
  // `--log-file` other than stderr also gets a copy.
  const notPinned =
    keptConfigDisplay === undefined
      ? "no host_key_fingerprint is pinned"
      : `the configuration at ${keptConfigDisplay} pins no key for this ` +
        "host and port";
  const presentedKeyLine =
    `The authenticity of host ${hostDisplay} cannot be established: ` +
    `${notPinned}. It presented a ` +
    `${redactAndSanitizeForDisplay(presented.keyType)} host key with ` +
    `fingerprint ${presented.fingerprint}. Verify this matches the server's ` +
    `published fingerprint out-of-band if you can; confirming ` +
    (keptConfigDisplay === undefined
      ? "pins it for this connection."
      : "trusts it for this exchange only.");
  if (logFileSeparateFromStderr()) log.warn(presentedKeyLine);
  writePromptLine(presentedKeyLine);
  const trusted = await deps.confirm(`Trust this host key for ${hostDisplay}?`);
  if (!trusted)
    throw catalogRefusal(HOST_KEY_NOT_TRUSTED, [hostDetailOf(host)]);

  // Pin in memory so the real open() that follows enforces the confirmed key.
  connection.server.hostKeyFingerprint = presented.fingerprint;

  switch (persistence.mode) {
    case "write-now":
      // The config is already on disk and the command does not re-write it, so
      // write the pin in place now; future runs enforce it without prompting.
      persistHostKeyFingerprint(persistence.configPath, presented.fingerprint);
      log.info(
        `pinned ${hostDisplay}'s host key (${presented.fingerprint}) to ` +
          `${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(persistence.configPath),
          )}; future ` +
          `connections will verify it automatically.`,
      );
      break;
    case "save-with-config":
      // The command writes the connection (now holding the pin) to its config
      // after the handshake; no separate write here.
      log.info(
        `trusted ${hostDisplay}'s host key (${presented.fingerprint}); it ` +
          `will be saved to ` +
          `${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(persistence.configPath),
          )} and ` +
          `verified automatically on future connections.`,
      );
      break;
    case "ephemeral":
      log.info(
        `trusting ${hostDisplay}'s host key (${presented.fingerprint}) for ` +
          `this exchange only; ` +
          (keptConfigDisplay === undefined
            ? "it is not saved. Use a saved configuration " +
              "(alcove invite/accept, or --save) to pin it for future runs."
            : `it is not saved in the configuration at ${keptConfigDisplay}.`),
      );
      break;
  }
}
