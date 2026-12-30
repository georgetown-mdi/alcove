import { DEFAULT_SERVER_CONNECT_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { sftpDialHost } from "@alcove/connection-settings/sftpUrl";
import {
  PROVISION_ASK_PAUSE_MS,
  PROVISION_WAIT_LIMIT_MS,
  callProvisionEndpoint,
  provisionEndpointLabel,
  provisionModeOf,
  provisionRequest,
  serverProvisionOf,
} from "@alcove/exchange-file/serverProvision";
import {
  ConnectionError,
  InternalConsistencyError,
  chainDetailCauses,
} from "@alcove/errors/errors";
import {
  NAME_NOT_RESOLVED_CODES,
  NO_CONNECTION_CODES,
  formatWaitDuration,
} from "@alcove/failure-causes/failureCause";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  ConnectionConfig,
  SFTPConnectionConfig,
  ServerProvision,
} from "@alcove/connection-settings/connection";
import type { CallProvisionEndpointOptions } from "@alcove/exchange-file/serverProvision";
import type { PeerAnswer } from "./connection/sftpPeerIdentification";

import {
  observePeerAnswer,
  peerProbeTargetFromConnectOptions,
} from "./connection/sftpPeerIdentification";

/** The clock and pauses of {@link wakeServerThrough}'s whole wait. */
export type WakeWaitOptions = Pick<
  CallProvisionEndpointOptions,
  "limitMs" | "now" | "pauseMs" | "sleep"
>;

/**
 * The start-mode `server.provision` block a run wakes its server through, or
 * `undefined` when the connection states none or one with `mode: create`,
 * whose endpoint nothing calls.
 */
export function startModeProvisionOf(
  connection: ConnectionConfig,
): ServerProvision | undefined {
  const provision = serverProvisionOf(connection);
  if (provision === undefined || provisionModeOf(provision) !== "start")
    return undefined;
  return provision;
}

/**
 * The start-mode block `connection` states, in the form `read` holds it: the
 * same block with its auth `@path` references read. For a block from
 * `--server-provision` that is done at argument parsing
 * (`serverProvisionRead`), while the connection keeps the references so the
 * configuration it saves records them and not the secret.
 * `undefined` when the connection states no start-mode block. A block the
 * connection states with no `read` is an {@link InternalConsistencyError}
 * rather than a wake call sending an unread reference.
 */
export function startModeProvisionAsRead(
  connection: ConnectionConfig,
  read: ServerProvision | undefined,
): ServerProvision | undefined {
  if (startModeProvisionOf(connection) === undefined) return undefined;
  if (read === undefined)
    throw new InternalConsistencyError(
      "internal error: the connection states a server.provision block whose " +
        "credential references were not read",
    );
  return read;
}

/**
 * What a try of the SFTP port met, where that leaves the server possibly
 * still starting. A port that answered anything ends the wait: the run's own
 * connection reports what is wrong with an answer that is not an SSH server's.
 */
function metWhileStarting(answer: PeerAnswer): string | undefined {
  if (answer.kind === "closed-unanswered")
    return "connection closed before an answer";
  if (answer.kind !== "unobserved") return undefined;
  const { code } = answer;
  if (code === undefined) return "no answer";
  if (code === "ECONNREFUSED") return "connection refused";
  if ((NAME_NOT_RESOLVED_CODES as readonly string[]).includes(code))
    return "the server's host name did not resolve";
  // EHOSTDOWN: a host on the local network that is down.
  if (
    code === "EHOSTDOWN" ||
    (NO_CONNECTION_CODES as readonly string[]).includes(code)
  )
    return "no connection";
  return undefined;
}

/**
 * Try the SFTP port until an SSH server answers on it, or until the time
 * `timeLeft` gives runs out. Each try sends nothing and signs in to nothing.
 * The first has its full time even past the limit, so that a 2xx answer just
 * before the limit does not fail a server that is up.
 */
async function waitForSftpPort(
  connection: SFTPConnectionConfig,
  wait: {
    limit: string;
    pauseMs: number;
    timeLeft: () => number;
    sleep: (ms: number) => Promise<void>;
    log: { info: (message: string) => void };
  },
): Promise<void> {
  const target = peerProbeTargetFromConnectOptions({
    host: sftpDialHost(connection.server.host),
    port: connection.server.port,
  });
  if (target === undefined) return;
  const tryMs =
    connection.options?.serverConnectTimeoutMs ??
    DEFAULT_SERVER_CONNECT_TIMEOUT_MS;
  for (let firstTry = true; ; firstTry = false) {
    const met = metWhileStarting(
      await observePeerAnswer(
        target,
        firstTry ? tryMs : Math.max(1, Math.min(tryMs, wait.timeLeft())),
      ),
    );
    if (met === undefined) return;
    if (wait.timeLeft() <= wait.pauseMs)
      throw new ConnectionError(
        `the SFTP server did not accept connections within ${wait.limit} ` +
          `(last try: ${met}). Check that the server is starting and that ` +
          "its host and port are right, then run the command again.",
        "transport",
        {
          cause: chainDetailCauses([
            `configured endpoint: ` +
              `${redactPrivateKeyMaterial(target.host)}:${target.port}`,
          ]),
        },
      );
    if (firstTry)
      wait.log.info(
        `the SFTP server does not accept connections yet (${met}); trying ` +
          `again until it does, or until the ${wait.limit} are over`,
      );
    await wait.sleep(wait.pauseMs);
  }
}

/**
 * Send the wake call a start-mode block states before the run's first
 * connection to the server, and wait until the server is up, saying for how
 * long at most; a no-op on `undefined`. On `sftp` the wait goes on after the
 * endpoint's 2xx answer until the server's port answers, one limit covering
 * both but for the first try of the port, which may run past it. The block's
 * auth must
 * already hold values rather than `@path` references. Rejects with the
 * classified failure {@link callProvisionEndpoint} raises, or, where the port
 * never answers, a `transport`-kind {@link ConnectionError}; the caller's
 * exit boundary maps them to 64 or 69.
 */
export async function wakeServerThrough(
  provision: ServerProvision | undefined,
  connection: ConnectionConfig,
  log: { info: (message: string) => void },
  options: WakeWaitOptions = {},
): Promise<void> {
  if (provision === undefined) return;
  // Validated before the log line below, so a block callProvisionEndpoint
  // would refuse (an invalid host, say) is never announced as a wake under
  // way; callProvisionEndpoint's own call to this is redundant but cheap and
  // pure, and keeps the request-building logic in one place.
  provisionRequest(provision);
  const limitMs = options.limitMs ?? PROVISION_WAIT_LIMIT_MS;
  const pauseMs = options.pauseMs ?? PROVISION_ASK_PAUSE_MS;
  const now = options.now ?? (() => performance.now());
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const limit = formatWaitDuration(limitMs);
  log.info(
    `starting the server through ${redactAndSanitizeForDisplay(provisionEndpointLabel(provision))}, ` +
      `and waiting up to ${limit} for it to be up`,
  );
  let saidAskingAgain = false;
  const deadline = now() + limitMs;
  await callProvisionEndpoint(provision, {
    limitMs,
    pauseMs,
    now,
    sleep,
    onAskAgain: (met) => {
      if (saidAskingAgain) return;
      saidAskingAgain = true;
      log.info(
        `the server is not up yet (${met}); asking again until it is, or ` +
          `until the ${limit} are over`,
      );
    },
  });
  if (connection.channel === "sftp")
    await waitForSftpPort(connection, {
      limit,
      pauseMs,
      timeLeft: () => deadline - now(),
      sleep,
      log,
    });
}

/**
 * Make the refusal a start-mode block's wake call raises before it sends -- a
 * block that cannot form the request -- for a caller that must refuse before
 * it writes anything. A no-op when the connection states no start-mode block.
 *
 * @throws {UsageError} naming the field the request cannot be formed from.
 */
export function assertWakeCallFormable(connection: ConnectionConfig): void {
  const provision = startModeProvisionOf(connection);
  if (provision !== undefined) provisionRequest(provision);
}

/**
 * {@link wakeServerThrough} for a connection whose `@path` references were
 * already read, as `alcove exchange` reads them at configuration load.
 */
export async function wakeProvisionedServer(
  connection: ConnectionConfig,
  log: { info: (message: string) => void },
  options: WakeWaitOptions = {},
): Promise<void> {
  await wakeServerThrough(
    startModeProvisionOf(connection),
    connection,
    log,
    options,
  );
}
