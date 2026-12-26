import {
  PROVISION_WAIT_LIMIT_MS,
  callProvisionEndpoint,
  provisionEndpointLabel,
  provisionModeOf,
  provisionRequest,
  serverProvisionOf,
} from "@alcove/core/config/serverProvision";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { formatWaitDuration } from "@alcove/failure-causes/failureCause";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  ConnectionConfig,
  ServerProvision,
} from "@alcove/connection-settings/connection";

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
 * Send the wake call a start-mode block states before the run's first
 * connection to the server, and wait until the server is up, saying for how
 * long at most; a no-op on `undefined`. The block's auth must
 * already hold values rather than `@path` references. Rejects with the
 * classified failure {@link callProvisionEndpoint} raises, which the caller's
 * exit boundary maps to 64 or 69.
 */
export async function wakeServerThrough(
  provision: ServerProvision | undefined,
  log: { info: (message: string) => void },
): Promise<void> {
  if (provision === undefined) return;
  // Validated before the log line below, so a block callProvisionEndpoint
  // would refuse (an invalid host, say) is never announced as a wake under
  // way; callProvisionEndpoint's own call to this is redundant but cheap and
  // pure, and keeps the request-building logic in one place.
  provisionRequest(provision);
  const limit = formatWaitDuration(PROVISION_WAIT_LIMIT_MS);
  log.info(
    `starting the server through ${redactAndSanitizeForDisplay(provisionEndpointLabel(provision))}, ` +
      `and waiting up to ${limit} for it to be up`,
  );
  let saidAskingAgain = false;
  await callProvisionEndpoint(provision, {
    onAskAgain: (met) => {
      if (saidAskingAgain) return;
      saidAskingAgain = true;
      log.info(
        `the server is not up yet (${met}); asking again until it is, or ` +
          `until the ${limit} are over`,
      );
    },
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
): Promise<void> {
  await wakeServerThrough(startModeProvisionOf(connection), log);
}
