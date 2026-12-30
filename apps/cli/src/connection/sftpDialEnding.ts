// What this side itself knows of why one SFTP dial failed. ssh2 raises a
// server's SSH_MSG_DISCONNECT with the server's own description as the message
// and its reason number as the `code`, so neither says which failure it was;
// ssh2's `level`, which it never sets on that error, does, and ssh2-sftp-client
// drops it. docs/spec/SFTP_STACK.md, Host-key diagnostics and authentication.

import type { ConnectConfig } from "ssh2";

import {
  disconnectHidesText,
  signInErrorWithoutServerText,
  withTextNotShownNotice,
} from "./sftpSignInText";

/**
 * Why a dial ended, by this side's own evidence:
 *
 * - `host-key-refused`: the dial's verifier refused a host key the server
 *   presented, at the first key exchange or a later one, whatever else ended
 *   the dial.
 * - `sign-in-refused`: the key exchange completed, so the server had proved a
 *   key the verifier accepted, and ssh2 then ran out of sign-in methods.
 * - `key-cannot-sign`: the server accepted the public key, and signing with the
 *   private key failed here. A password may have been refused before it.
 * - `sign-in-dropped`: the connection ended after the key exchange and before
 *   the sign-in had succeeded, for no reason above. A server that refuses a
 *   credential by dropping the connection ends a dial this way.
 * - `sign-in-timed-out`: ssh2's connect timer, `readyTimeout`, ended the dial in
 *   that same time.
 * - `connect-timed-out`: that timer ended the dial before the key exchange had
 *   completed, so the dial offered no credential.
 */
export type DialEnding =
  | "host-key-refused"
  | "sign-in-refused"
  | "key-cannot-sign"
  | "sign-in-dropped"
  | "sign-in-timed-out"
  | "connect-timed-out";

const FAILED_SIGN_INS: ReadonlySet<DialEnding | undefined> = new Set([
  "sign-in-refused",
  "key-cannot-sign",
  "sign-in-dropped",
  "sign-in-timed-out",
]);

/** Whether the ending is that of a sign-in that did not succeed. */
export const isFailedSignIn = (ending: DialEnding | undefined): boolean =>
  FAILED_SIGN_INS.has(ending);

type HostVerifier = NonNullable<ConnectConfig["hostVerifier"]>;

/**
 * `verifier` with its answers, by callback or by return value, recorded before
 * ssh2 has them. `refused` waits for every check begun, since a check answers
 * asynchronously and the connection can end first. The wait has no bound of its
 * own, so `verifier` must answer every key it is given.
 */
function recordingAnswers(verifier: HostVerifier): {
  hostVerifier: HostVerifier;
  refused(): Promise<boolean>;
} {
  let refused = false;
  const unanswered = new Set<Promise<void>>();
  const verify = verifier as (
    key: Buffer,
    settle: (permitted: boolean) => void,
  ) => boolean | void;
  return {
    hostVerifier: ((key: Buffer, settle: (permitted: boolean) => void) => {
      let markAnswered!: () => void;
      const answered = new Promise<void>((resolve) => {
        markAnswered = resolve;
      });
      unanswered.add(answered);
      const record = (permitted: boolean): void => {
        if (permitted === false) refused = true;
        unanswered.delete(answered);
        markAnswered();
      };
      const answer = verify(key, (permitted) => {
        record(permitted);
        settle(permitted);
      });
      if (answer !== undefined) record(answer);
      return answer;
    }) as HostVerifier,
    async refused() {
      while (unanswered.size > 0) await Promise.all(unanswered);
      return refused;
    },
  };
}

/** ssh2's handlers of the messages whose text says why a sign-in failed. */
interface MessageHandlers {
  DISCONNECT?(protocol: unknown, reason: number, description: string): void;
  USERAUTH_PASSWD_CHANGEREQ?(protocol: unknown, prompt: string): void;
}

/** The ssh2 `Client` members a dial is watched through. */
interface DialEndingTarget {
  once?(
    event: "error" | "handshake" | "ready",
    listener: (detail?: unknown) => void,
  ): void;
  removeListener?(
    event: "error" | "handshake" | "ready",
    listener: (detail?: unknown) => void,
  ): void;
  /** ssh2's own, made anew for each dial. */
  _protocol?: { _handlers?: MessageHandlers };
}

/** One watched dial, and the connection it opened. */
export interface DialEndingWatch {
  /** The verifier to dial with in place of the one given; undefined for none. */
  readonly hostVerifier: HostVerifier | undefined;
  /** Why the dial, which has failed, ended; undefined for one this side cannot
   * vouch for. Read from the events up to the call, and, once `closed` has
   * settled, from the answer of every host-key check: the server can present a
   * key until its connection is closed. */
  ending(closed: Promise<void>): Promise<DialEnding | undefined>;
  /** Whether a check has refused a host key the server presented on this
   * connection, once every check begun has answered. A later key exchange can
   * bring one after the dial succeeded, so it reads on past {@link cancel}. */
  hostKeyRefused(): Promise<boolean>;
  /** Whether the key exchange completed and the sign-in did not succeed before
   * the dial ended, whatever ended it: a credential may have been offered on
   * it. */
  signInUnfinished(): boolean;
  /** The dial's `rejection` as it may be reported: an error without the
   * server's own text in its place, where ssh2 ended the dial during the sign-in
   * on one that can hold some, and with a notice where the server sent text that
   * is not shown. Ask once {@link ending} has settled: the server can send some
   * until its connection is closed. */
  reportable(rejection: unknown): unknown;
  /** Required on every path: the `Client` outlives the dial. */
  cancel(): void;
}

/**
 * Watch the dial about to be made on `client` with `hostVerifier`. Only the
 * first `error` is read, the one ssh2-sftp-client rejects the dial with. A
 * refused host key is read from the verifier's own answer, not from an event,
 * and a connection dropped during the sign-in from `handshake` without `ready`,
 * since ssh2 raises no `error` where the server just closes it.
 */
export function watchDialEnding(
  client: DialEndingTarget | undefined,
  hostVerifier?: HostVerifier,
): DialEndingWatch {
  let ending: DialEnding | undefined;
  const checks = hostVerifier && recordingAnswers(hostVerifier);
  let keyExchanged = false;
  let signedIn = false;
  // Set at the first `error`, or as the ending is asked for. The connection can
  // stay open after that, and a sign-in that succeeds on it is not the dial's.
  let failed = false;
  let withoutServerText: Error | undefined;
  let textNotShown = false;
  const signInUnfinished = (): boolean => keyExchanged && !signedIn;
  const hostKeyRefused = async (): Promise<boolean> =>
    (await checks?.refused()) ?? false;
  // Read from ssh2's handlers: it raises no event for a disconnect with reason
  // 11, words an `error` itself for one without a description, and this side
  // leaves a request to change the password unanswered.
  const watchServerText = (handlers: MessageHandlers): void => {
    const { DISCONNECT, USERAUTH_PASSWD_CHANGEREQ } = handlers;
    if (DISCONNECT !== undefined)
      handlers.DISCONNECT = (protocol, reason, description) => {
        textNotShown ||= signInUnfinished() && disconnectHidesText(description);
        DISCONNECT(protocol, reason, description);
      };
    if (USERAUTH_PASSWD_CHANGEREQ !== undefined)
      handlers.USERAUTH_PASSWD_CHANGEREQ = (protocol, prompt) => {
        textNotShown ||= signInUnfinished() && prompt !== "";
        USERAUTH_PASSWD_CHANGEREQ(protocol, prompt);
      };
  };
  const onHandshake = (): void => {
    keyExchanged = true;
    watchServerText(client?._protocol?._handlers ?? {});
  };
  const onReady = (): void => {
    signedIn = !failed;
  };
  const onError = (detail: unknown): void => {
    failed = true;
    const { level, code } = (detail ?? {}) as {
      level?: unknown;
      code?: unknown;
    };
    if (signInUnfinished()) {
      withoutServerText = signInErrorWithoutServerText(detail);
      // A disconnect, whose `code` is a number, is read from its handler.
      textNotShown ||=
        withoutServerText !== undefined && typeof code !== "number";
    }
    // A keepalive timeout has the same level, but only after 'ready'.
    if (level === "client-timeout" && !signedIn)
      ending = keyExchanged ? "sign-in-timed-out" : "connect-timed-out";
    // A key this side could not sign with has the same level as a refused
    // sign-in, and a `code`.
    else if (level === "client-authentication" && keyExchanged)
      ending = code === undefined ? "sign-in-refused" : "key-cannot-sign";
  };
  client?.once?.("handshake", onHandshake);
  client?.once?.("ready", onReady);
  client?.once?.("error", onError);

  return {
    hostVerifier: checks?.hostVerifier,
    async ending(closed) {
      failed = true;
      const byEvents =
        ending ?? (signInUnfinished() ? "sign-in-dropped" : undefined);
      await closed;
      return (await hostKeyRefused()) ? "host-key-refused" : byEvents;
    },
    hostKeyRefused,
    signInUnfinished,
    reportable(rejection) {
      const failure = withoutServerText ?? rejection;
      return textNotShown ? withTextNotShownNotice(failure) : failure;
    },
    cancel(): void {
      client?.removeListener?.("handshake", onHandshake);
      client?.removeListener?.("ready", onReady);
      client?.removeListener?.("error", onError);
    },
  };
}
