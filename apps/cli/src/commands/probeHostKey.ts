import type { Argv, Arguments } from "yargs";

import { HOST_KEY_FINGERPRINT_REGEX } from "@alcove/connection-settings/connection";
import { parseSftpServerAddress } from "@alcove/connection-settings/sftpUrl";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { redactUrlCredentials } from "@alcove/connection-settings/urlComponents";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";
import type { NothingSharedDiagnosis } from "../connection/sftpNegotiationFailure";
import type { PeerIdentificationDiagnosis } from "../connection/sftpPeerIdentification";

import { channelFromURL } from "../connectionFromUrl";
import { SSH2SFTPClientAdapter } from "../connection/ssh2SftpAdapter";
import { markRemedyContext, markRemedyForRun } from "../failureRemedy";
import { HOST_KEY_PROBE_DIALS_ONCE } from "../hostKeyTrust";
import { nothingSharedDiagnosisOf } from "../connection/sftpNegotiationFailure";
import { peerIdentificationDiagnosisOf } from "../connection/sftpPeerIdentification";
import { runOrExit } from "../util/exit";
import { declarePositionals } from "../util/positionals";
import {
  durationFlagSeconds,
  MAX_TIMEOUT_SECONDS,
  parseOrExit,
  singleValue,
} from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";
import { asciiSafeJsonLine } from "../util/jsonLine";
import { addLoggingOptions, addVerboseOption } from "../optionDefinitions";

// `alcove doctor host-key` is the ssh-keyscan analogue: it connects only far
// enough to read the SFTP server's presented host key, then refuses before any
// credential is offered (see FileSyncConnection.probeHostKeyFingerprint). It
// establishes no trust on its own -- reading a key over the same untrusted
// network the exchange will use is not a substitute for verifying it. Full
// behavior: docs/CLI.md, "Reading a host key with doctor host-key".

/**
 * The single external effect the probe performs, injectable so the URL/format
 * glue is unit-testable without a live server.
 * @internal
 */
export interface ProbeHostKeyDeps {
  /** Connect just far enough to read the server's host key, then refuse (see
   * {@link FileSyncConnection.probeHostKeyFingerprint}). */
  probe: (
    config: SFTPConnectionConfig,
    verbosity: number,
  ) => Promise<PresentedHostKey>;
}

const REAL_DEPS: ProbeHostKeyDeps = {
  // A dial that dies before the peer identifies itself as an SSH server is
  // diagnosed by the adapter this probe dials through, which is the single point
  // every dial passes -- see connection/sftpPeerIdentification.
  probe: (config, verbosity) =>
    new FileSyncConnection(new SSH2SFTPClientAdapter({ verbosity }), {
      verbose: verbosity,
    }).probeHostKeyFingerprint(config),
};

export function builder(cmd: Argv): Argv {
  const beforeLogging = declarePositionals(cmd, {
    command: "doctor host-key",
    usage: "SFTP_URL [options]",
    required: ["sftp-url"],
  })
    .usage(
      "Usage: $0 doctor host-key SFTP_URL [options]\n\n" +
        "Connect to an SFTP server and print its host-key fingerprint, without\n" +
        "sending a credential, so you can pin it in the configuration.",
    )
    .positional("sftp-url", {
      type: "string",
      describe: "sftp://host[:port] server to read the host key from",
      demandOption: true,
    })
    .option("connect-timeout", {
      type: "string",
      describe:
        "how long to wait for the connection before giving up (e.g. 10s); " +
        "enforced as the SSH ready timeout, and the whole wait - " +
        HOST_KEY_PROBE_DIALS_ONCE,
    })
    .option("json", {
      type: "boolean",
      default: false,
      describe:
        "print one line of machine-readable JSON " +
        '({"fingerprint":"SHA256:...","key_type":"..."}) on stdout instead ' +
        "of the human-readable summary. A dial that failed because something " +
        "other than an SSH server answered the port, the server refused the " +
        "connection, or the server shares no key exchange method or no host " +
        "key type with Alcove, prints a diagnosis line " +
        '({"diagnosis":"non_ssh"|"closed_unanswered"|"connections_refused"|' +
        '"no_shared_key_exchange"|"no_shared_host_key_type", ' +
        "...}) on stdout before exiting 69, so a caller that discards stderr " +
        "still gets the cause",
    });
  return addVerboseOption(addLoggingOptions(beforeLogging));
}

/**
 * A fixed placeholder username the probe connects with. ssh2 requires a username
 * string at `connect()` time (a client-side precondition), but the value is only
 * sent in the SSH userauth phase -- which the host-key verifier aborts BEFORE, by
 * calling `verify(false)` at host-key verification -- so it never reaches the
 * server. A neutral placeholder rather than a real account keeps even a
 * hypothetical from exposing the operator's identity.
 */
const PROBE_USERNAME = "alcove-host-key-probe";

/**
 * Build the minimal probe connection from an `sftp://host[:port]` URL: host,
 * port, a placeholder {@link PROBE_USERNAME}, the connect timeout as
 * `serverConnectTimeoutMs`, and a single dial attempt, so that timeout bounds
 * the whole read. It includes NO credential and no username FROM THE URL --
 * the host-key verifier refuses before authenticating, so none is ever sent,
 * and only the host and port are read (@alcove/connection-settings's `parseSftpServerAddress`), so an
 * unresolved credential or path does not block the probe. A non-sftp scheme,
 * an unparseable URL, or a host or port that reader refuses is a
 * {@link UsageError} (exit 64), never a transport failure.
 *
 * @internal exported for testing
 */
export function buildProbeConfig(
  rawUrl: string,
  connectTimeoutSeconds: number | undefined,
): SFTPConnectionConfig {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UsageError("could not read the URL; expected sftp://host[:port]");
  }
  // channelFromURL maps the scheme to a channel (throwing a UsageError for a
  // truly-unknown scheme); ws/file map to webrtc/filedrop, which this command
  // does not probe, so anything but sftp is rejected here with a clear message.
  if (channelFromURL(url) !== "sftp")
    throw new UsageError(
      `doctor host-key requires an sftp:// URL; got ` +
        `${redactUrlCredentials(url)}`,
    );
  const { host, port } = parseSftpServerAddress(url);
  return {
    channel: "sftp",
    server: {
      host,
      ...(port !== undefined ? { port } : {}),
      username: PROBE_USERNAME,
    },
    options: {
      // The command has no reconnect setting of its own, so the default three
      // re-dials would spend four connect budgets plus their pauses against a
      // host that accepts the connection and answers nothing -- measured at
      // 7.0 s for a 1 s budget -- and leave the operator no way to ask for the
      // total they stated. One attempt makes --connect-timeout the whole wait.
      maxReconnectAttempts: 0,
      ...(connectTimeoutSeconds !== undefined
        ? { serverConnectTimeoutMs: connectTimeoutSeconds * 1000 }
        : {}),
    },
  };
}

/**
 * Confirm the presented fingerprint is in canonical OpenSSH SHA256 form before
 * it is printed. `computeHostKeyFingerprint` already produces this shape, so a
 * value that fails here is an anomaly (a corrupt or subverted probe result), not
 * ordinary input, and is refused rather than printed.
 */
function assertCanonicalFingerprint(presented: PresentedHostKey): void {
  if (!HOST_KEY_FINGERPRINT_REGEX.test(presented.fingerprint))
    throw new InternalConsistencyError(
      "the server's presented host-key fingerprint is not in canonical " +
        "OpenSSH SHA256 form",
    );
}

/** The single stdout line the `--json` form emits: snake_case keys, the machine
 * form the console consumes. `keyType` is the server's choice within
 * `@alcove/file-sync`'s charset and length bound, so it is included as a JSON
 * string value and re-validated at the console's trust boundary; the line rides
 * {@link asciiSafeJsonLine} like every machine line this command emits, so a
 * bound that ever admitted a byte outside printable ASCII could still not put
 * one on a terminal. */
function probeJsonLine(presented: PresentedHostKey): string {
  return asciiSafeJsonLine({
    fingerprint: presented.fingerprint,
    key_type: presented.keyType,
  });
}

/** Why a dial reached the port and read no host key. */
type ProbeDiagnosis = PeerIdentificationDiagnosis | NothingSharedDiagnosis;

/** The `diagnosis` values the `--json` line can hold. The console admits this
 * list alone (`parseProbeDiagnosis` in apps/console/src/jobs/sftpProbe.ts). */
const PROBE_DIAGNOSIS_VALUES: Readonly<Record<ProbeDiagnosis["kind"], string>> =
  {
    "non-ssh": "non_ssh",
    "closed-unanswered": "closed_unanswered",
    "connections-refused": "connections_refused",
    "no-shared-key-exchange": "no_shared_key_exchange",
    "no-shared-host-key-type": "no_shared_host_key_type",
  };

/** The diagnosis of a failed dial, or undefined. The peer's own answer is read
 * first: the words a negotiation failure is known by can stand in its excerpt. */
function probeDiagnosisOf(err: unknown): ProbeDiagnosis | undefined {
  return peerIdentificationDiagnosisOf(err) ?? nothingSharedDiagnosisOf(err);
}

/** The next step beneath a dial that shared no host key type with the server:
 * both types are in Alcove's offer on every supported crypto provider. */
const NO_SHARED_HOST_KEY_TYPE_STEP =
  "Ask the server's administrator to add an ECDSA or RSA host key.";

/** The next step beneath a dial that shared no key exchange method with the
 * server: both methods are in Alcove's offer on every supported crypto
 * provider. */
const NO_SHARED_KEY_EXCHANGE_STEP =
  "Ask the server's administrator to enable ecdh-sha2-nistp256 or " +
  "diffie-hellman-group14-sha256.";

/**
 * The single stdout line the `--json` form emits for a dial that reached the
 * port and read no host key: the classification and, for a peer that answered
 * with something other than SSH, the shape and the first bytes it sent. `diagnosis` is the
 * discriminant key -- the success line never includes it, so the two shapes
 * are never read for one another.
 *
 * The excerpt is untrusted bytes, already redacted of private-key material and
 * bounded where it is produced (`classifyPeerAnswer`, `PEER_EXCERPT_MAX_BYTES`
 * in connection/sftpPeerIdentification) and emitted through
 * {@link asciiSafeJsonLine}. Its escapes are JSON's own, not a display
 * boundary: a consumer parses back the peer's bytes unchanged, and one that
 * renders the excerpt to a human still escapes it once at that sink (see
 * docs/spec/SFTP_CONNECTION.md, "SFTP host-key verification", and
 * CONTRIBUTING.md, Operator-facing escaping).
 *
 * @internal exported for testing
 */
export function probeDiagnosisJsonLine(diagnosis: ProbeDiagnosis): string {
  return asciiSafeJsonLine({
    diagnosis: PROBE_DIAGNOSIS_VALUES[diagnosis.kind],
    ...(diagnosis.kind === "non-ssh"
      ? { shape: diagnosis.shape, excerpt: diagnosis.excerpt }
      : {}),
  });
}

/** The human-readable summary, mirroring the trust-prompt copy in
 * hostKeyTrust.ts. `keyType` is the server's choice within the library's bound, so it
 * is escaped before display like sftpSession.ts; the fingerprint is base64
 * and format-validated, and the host -- already a bare address -- is escaped
 * defensively too, both ahead of the out-of-band verification step so neither
 * depends on the log sink's own pass. */
function probeHumanSummary(host: string, presented: PresentedHostKey): string {
  return (
    `${redactAndSanitizeForDisplay(host)} presented a ` +
    `${redactAndSanitizeForDisplay(presented.keyType)} host key with ` +
    `fingerprint ${presented.fingerprint}. Verify it matches the server's ` +
    `published fingerprint out-of-band before pinning it.`
  );
}

/**
 * Probe the server and produce the line(s) to emit, without printing or exiting:
 * the `--json` stdout line, or the human summary. Throws a {@link UsageError}
 * (bad URL/scheme) or a plain {@link Error} (a transport failure, or a
 * non-canonical fingerprint) which the handler maps to exit 64 or 69. Deps are
 * injectable so the URL/format/validation glue is exercised without a live
 * server.
 *
 * @internal exported for testing
 */
export async function probeHostKeyLines(
  args: {
    sftpUrl: string;
    connectTimeoutSeconds: number | undefined;
    json: boolean;
    verbosity: number;
  },
  deps: ProbeHostKeyDeps = REAL_DEPS,
): Promise<{ stdout?: string; summary?: string }> {
  const config = buildProbeConfig(args.sftpUrl, args.connectTimeoutSeconds);
  const presented = await deps.probe(config, args.verbosity);
  // Validate before either output path so a non-canonical value never reaches
  // stdout (where the console would ingest it) or the terminal.
  assertCanonicalFingerprint(presented);
  return args.json
    ? { stdout: probeJsonLine(presented) }
    : { summary: probeHumanSummary(config.server.host, presented) };
}

/**
 * A dial that did not reach the server, as the one sentence that says so: the
 * links it replaces only repeat it in the SSH library's words. Any other
 * failure is returned as it stands.
 */
function unreachableOnce(err: unknown): unknown {
  const cause = failureCauseOf(err);
  if (cause?.kind !== "sftp-server-unreachable") return err;
  return markFailureCause(new Error(failureCauseSentence(cause)), cause);
}

export async function handler(argv: Arguments): Promise<void> {
  // Resolve and apply the log level before the logger exists (a bad --log-level
  // or a repeated --log-file is a UsageError mapped to stderr + exit 64 here),
  // the same bootstrap boundary as `alcove signing fingerprint`.
  const logLevel = parseOrExit(() => logLevelFlag(argv));
  const { log, close: closeLogging } = parseOrExit(() =>
    configureLogging({
      logLevel,
      logFile: singleValue(argv, "log-file") as string | undefined,
      name: "doctor-host-key",
    }),
  );

  const json = argv["json"] === true;
  try {
    await runOrExit(log, async () => {
      // singleValue and durationFlagSeconds raise a flag-named UsageError
      // (exit 64) on a repeated or malformed flag; buildProbeConfig raises one
      // on a bad URL.
      const result = await probeHostKeyLines({
        sftpUrl: singleValue(argv, "sftp-url") as string,
        connectTimeoutSeconds: durationFlagSeconds(
          argv,
          "connect-timeout",
          MAX_TIMEOUT_SECONDS,
        ),
        json,
        verbosity: (argv["verbose"] as number | undefined) ?? 0,
      }).catch((err: unknown) => {
        // The dial's own diagnosis goes to stdout on the --json path, where the
        // exit-69 result would otherwise be indistinguishable from an
        // unreachable host: a machine consumer discards stderr because it can
        // hold server-controlled bytes. The human path reads it off the
        // rendered cause chain.
        const diagnosis = probeDiagnosisOf(err);
        if (json && diagnosis !== undefined)
          console.log(probeDiagnosisJsonLine(diagnosis));
        const failure = markRemedyContext(unreachableOnce(err), {
          sftpSettings: "host-key-probe",
        });
        if (diagnosis?.kind === "no-shared-host-key-type")
          throw markRemedyForRun(failure, NO_SHARED_HOST_KEY_TYPE_STEP);
        // A host missing a primitive has the catalog's step, which names it.
        if (
          diagnosis?.kind === "no-shared-key-exchange" &&
          failureCauseOf(err)?.kind !== "sftp-key-exchange-unsupported"
        )
          throw markRemedyForRun(failure, NO_SHARED_KEY_EXCHANGE_STEP);
        throw failure;
      });
      // The --json line is the command's sole result, so it goes to stdout via
      // console.log (like `alcove signing fingerprint`), keeping a
      // capture/pipe clean; the human summary is a diagnostic and routes
      // through the logger to stderr.
      if (result.stdout !== undefined) console.log(result.stdout);
      if (result.summary !== undefined) log.info(result.summary);
    });
  } finally {
    closeLogging();
  }
}
