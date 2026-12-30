/**
 * The wait and the further tries of an SFTP run a person started by hand,
 * where the server refuses the SFTP relay's address for a short time. A
 * scheduled run is retried by its schedule and never here. Rules:
 * docs/spec/SFTP_CONNECTION.md, The browser SFTP path.
 */

import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { causeChainSome } from "@alcove/errors/errors";
import { hasExpiryInstantPassed } from "@alcove/exchange-file/invitation";

import {
  BrowserSshConnectionsRefusedError,
  BrowserSshRelayClosedError,
} from "./browserSsh/browserSshErrors";

/** The relay's close for a target whose connection failed after it was
 * accepted (docs/spec/SFTP_RELAY.md, Close codes); one that never accepted is
 * another code. */
const RELAY_TARGET_FAILED = 4000;

/** How long (ms) a refused run waits before it connects again.
 * An arbitrary working value. */
export const SERVER_REFUSAL_WAIT_MS = 30_000;

/** The most times one run connects again after a refusal, over both of its
 * dials: the read of the server's key and the sign-in.
 * An arbitrary working value. */
export const SERVER_REFUSAL_RETRIES = 4;

/** How a refusal arrived: `stated` in the server's own line, or `unstated`,
 * where the server took the connection and dropped it before its first byte. */
export type ServerRefusal = "stated" | "unstated";

/** What a page says of each kind of refusal. */
export const SERVER_REFUSAL_TEXT: Readonly<Record<ServerRefusal, string>> = {
  stated:
    "The SFTP server is refusing connections from the SFTP relay for a short " +
    "time, usually after failed sign-ins.",
  unstated:
    "The SFTP server dropped the SFTP relay's connection before answering. " +
    "It may be refusing connections for a short time, usually after " +
    "failed sign-ins.",
};

/** The bound past which a run cannot succeed: its invitation's expiry, or its
 * saved exchange's shared secret's. */
export interface RunExpiry {
  /** ISO 8601; undefined where the run has no bound. */
  expires: string | undefined;
  /** The run's failure in place of a dial once the bound has passed. */
  expired: () => Error;
  /** The run's failure at a refusal whose next try would come at or after the
   * bound. Absent, the refusal itself. */
  expiresBeforeRetry?: (refusal: unknown) => Error;
}

/** A wait before a refused run connects again. */
export interface ServerRefusalWait {
  refusal: ServerRefusal;
  retryAt: Date;
  /** Which further try this wait is for, from 1. */
  retry: number;
  /** Ends the wait and the run at once, with the refusal as its failure. */
  stop: () => void;
}

/** Shows a wait, or takes it down (`undefined`) as it ends. */
export type OnServerRefusalWait = (wait: ServerRefusalWait | undefined) => void;

/**
 * How `error` says the server refused the connection before it identified
 * itself, so before any sign-in; undefined for every other failure.
 */
export function serverRefusalOf(error: unknown): ServerRefusal | undefined {
  if (
    causeChainSome(
      error,
      (link) => link instanceof BrowserSshConnectionsRefusedError,
    )
  )
    return "stated";
  return causeChainSome(
    error,
    (link) =>
      link instanceof BrowserSshRelayClosedError &&
      link.code === RELAY_TARGET_FAILED &&
      !link.serverAnswered,
  )
    ? "unstated"
    : undefined;
}

const RETRIES_BEFORE = annotationKey<number>("retries before a refusal");

/** The sentence a failure's alert adds where the run had connected again
 * before the refusal that ended it; undefined for any other failure. */
export function serverRefusalRetriedNote(error: unknown): string | undefined {
  const retries = annotationOf(error, RETRIES_BEFORE);
  if (retries === undefined) return undefined;
  return `This page tried again ${retries === 1 ? "once" : `${retries} times`}.`;
}

/**
 * One run's dialer: it runs a dial and, where the server refuses it, waits
 * {@link SERVER_REFUSAL_WAIT_MS} and runs it again, up to
 * {@link SERVER_REFUSAL_RETRIES} times over every dial of the run. Any other
 * failure, a stopped wait and the last refusal reject with the dial's own
 * error, and an abort of `signal` during a wait with its reason. With no
 * `onWait`, as on a scheduled run, each dial runs once. No dial starts at or
 * after the run's expiry, and a refusal whose next try would is not waited
 * out: either rejects at once, as {@link RunExpiry} says.
 */
export function serverRefusalRetry({
  signal,
  onWait,
  expiry,
}: {
  signal: AbortSignal;
  onWait: OnServerRefusalWait | undefined;
  expiry: RunExpiry;
}): <T>(dial: () => Promise<T>) => Promise<T> {
  let retries = 0;
  const expiredIn = (ms: number) =>
    hasExpiryInstantPassed(expiry.expires, new Date(Date.now() + ms), {
      onUnparseable: "fail-closed",
    });
  return async (dial) => {
    for (;;) {
      if (expiredIn(0)) throw expiry.expired();
      try {
        return await dial();
      } catch (error) {
        const refusal = serverRefusalOf(error);
        if (refusal === undefined || onWait === undefined) throw error;
        const triesLeft = retries < SERVER_REFUSAL_RETRIES;
        const tooLate = expiredIn(SERVER_REFUSAL_WAIT_MS);
        if (triesLeft && tooLate && expiry.expiresBeforeRetry !== undefined)
          throw expiry.expiresBeforeRetry(error);
        if (
          !triesLeft ||
          tooLate ||
          !(await waited(refusal, retries + 1, signal, onWait))
        ) {
          if (retries > 0) annotate(error as object, RETRIES_BEFORE, retries);
          throw error;
        }
        retries += 1;
      }
    }
  };
}

/** Wait to connect again: true once the wait is over, false where the person
 * stopped it. */
function waited(
  refusal: ServerRefusal,
  retry: number,
  signal: AbortSignal,
  onWait: OnServerRefusalWait,
): Promise<boolean> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let ended = false;
    const end = (settle: () => void) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      onWait(undefined);
      settle();
    };
    const onAbort = () => end(() => reject(signal.reason as Error));
    const timer = setTimeout(
      () => end(() => resolve(true)),
      SERVER_REFUSAL_WAIT_MS,
    );
    signal.addEventListener("abort", onAbort, { once: true });
    onWait({
      refusal,
      retryAt: new Date(Date.now() + SERVER_REFUSAL_WAIT_MS),
      retry,
      stop: () => end(() => resolve(false)),
    });
  });
}
