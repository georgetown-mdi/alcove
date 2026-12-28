// What this side itself knows of why one SFTP dial failed. ssh2 raises a
// server's SSH_MSG_DISCONNECT with the server's own description as the message
// and its reason number as the `code`, so neither says which failure it was;
// ssh2's `level`, which it never sets on that error, does, and ssh2-sftp-client
// drops it. docs/spec/SFTP_STACK.md, Host-key diagnostics and authentication.

import type { ConnectConfig } from "ssh2";

/**
 * Why a dial ended, by this side's own evidence:
 *
 * - `host-key-refused`: the dial's verifier refused a host key the server
 *   presented, so no credential went to the holder of that key.
 * - `sign-in-refused`: the key exchange completed, so the server had proved a
 *   key the verifier accepted, and ssh2 then ran out of sign-in methods.
 * - `key-cannot-sign`: the server accepted the public key, and signing with the
 *   private key failed here. A password may have been refused before it.
 * - `connect-timed-out`: ssh2's connect timer, `readyTimeout`, ended the dial.
 */
export type DialEnding =
  | "host-key-refused"
  | "sign-in-refused"
  | "key-cannot-sign"
  | "connect-timed-out";

/** Whether the dial's sign-in failed in a way it fails again with the same
 * credential, so that no later dial may offer it. */
export const isFailedSignIn = (ending: DialEnding | undefined): boolean =>
  ending === "sign-in-refused" || ending === "key-cannot-sign";

type HostVerifier = NonNullable<ConnectConfig["hostVerifier"]>;

/** `verifier` with each refusal it gives, by callback or by return value,
 * reported to `onRefusal` before ssh2 has it. */
function reportingRefusals(
  verifier: HostVerifier,
  onRefusal: () => void,
): HostVerifier {
  const verify = verifier as (
    key: Buffer,
    settle: (permitted: boolean) => void,
  ) => boolean | void;
  return ((key: Buffer, settle: (permitted: boolean) => void) => {
    const answer = verify(key, (permitted) => {
      if (permitted === false) onRefusal();
      settle(permitted);
    });
    if (answer === false) onRefusal();
    return answer;
  }) as HostVerifier;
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
}

/** One watched dial. */
export interface DialEndingWatch {
  /** The verifier to dial with in place of the one given; undefined for none. */
  readonly hostVerifier: HostVerifier | undefined;
  /** The ending read so far; undefined for one this side cannot vouch for. */
  ending(): DialEnding | undefined;
  /** Required on every path: the `Client` outlives the dial. */
  cancel(): void;
}

/**
 * Watch the dial about to be made on `client` with `hostVerifier`. Only the
 * first `error` is read, the one ssh2-sftp-client rejects the dial with. A
 * refused host key is read from the verifier's own verdict, not from an event.
 */
export function watchDialEnding(
  client: DialEndingTarget | undefined,
  hostVerifier?: HostVerifier,
): DialEndingWatch {
  let ending: DialEnding | undefined;
  let hostKeyRefused = false;
  let keyExchanged = false;
  let signedIn = false;
  const onHandshake = (): void => {
    keyExchanged = true;
  };
  const onReady = (): void => {
    signedIn = true;
  };
  const onError = (detail: unknown): void => {
    const { level, code } = (detail ?? {}) as {
      level?: unknown;
      code?: unknown;
    };
    // A keepalive timeout has the same level, but only after 'ready'.
    if (level === "client-timeout" && !signedIn) ending = "connect-timed-out";
    // A key this side could not sign with has the same level as a refused
    // sign-in, and a `code`.
    else if (level === "client-authentication" && keyExchanged)
      ending = code === undefined ? "sign-in-refused" : "key-cannot-sign";
  };
  client?.once?.("handshake", onHandshake);
  client?.once?.("ready", onReady);
  client?.once?.("error", onError);

  return {
    hostVerifier:
      hostVerifier &&
      reportingRefusals(hostVerifier, () => {
        hostKeyRefused = true;
      }),
    ending: () => (hostKeyRefused ? "host-key-refused" : ending),
    cancel(): void {
      client?.removeListener?.("handshake", onHandshake);
      client?.removeListener?.("ready", onReady);
      client?.removeListener?.("error", onError);
    },
  };
}
