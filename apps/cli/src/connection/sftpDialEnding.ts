// What this side itself knows of why one SFTP dial failed. ssh2 raises a
// server's SSH_MSG_DISCONNECT with the server's own description as the message
// and its reason number as the `code`, so neither says which failure it was;
// ssh2's `level`, which it never sets on that error, does, and ssh2-sftp-client
// drops it. docs/spec/SFTP_STACK.md, Host-key diagnostics and authentication.

/**
 * Why a dial ended, by this side's own evidence:
 *
 * - `host-key-refused`: the dial's host-key verifier refused the server's key.
 * - `sign-in-refused`: the key exchange completed, so the server had proved a
 *   key the verifier accepted, and ssh2 then ran out of sign-in methods.
 * - `connect-timed-out`: ssh2's connect timer, `readyTimeout`, ended the dial.
 */
export type DialEnding =
  "host-key-refused" | "sign-in-refused" | "connect-timed-out";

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

type HostVerifier = (
  keyBlob: Buffer,
  verify: (permitted: boolean) => void,
) => unknown;

/** One watched dial. */
export interface DialEndingWatch<O> {
  /** The connect options to dial with, whose verifier reports to this watch. */
  readonly options: O;
  /** The ending read so far; undefined for one this side cannot vouch for. */
  ending(): DialEnding | undefined;
  /** Required on every path: the `Client` outlives the dial. */
  cancel(): void;
}

/**
 * Watch the dial about to be made on `client` with `options`. Only the first
 * `error` is read, the one ssh2-sftp-client rejects the dial with.
 */
export function watchDialEnding<O extends object>(
  client: DialEndingTarget | undefined,
  options: O,
): DialEndingWatch<O> {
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
    // A key this side could not sign with has the same level and a `code`.
    else if (
      level === "client-authentication" &&
      code === undefined &&
      keyExchanged
    )
      ending = "sign-in-refused";
  };
  client?.once?.("handshake", onHandshake);
  client?.once?.("ready", onReady);
  client?.once?.("error", onError);

  const { hostVerifier } = options as { hostVerifier?: unknown };
  const watched =
    typeof hostVerifier === "function"
      ? {
          ...options,
          hostVerifier: (
            keyBlob: Buffer,
            verify: (permitted: boolean) => void,
          ): unknown => {
            const verdict = (hostVerifier as HostVerifier)(
              keyBlob,
              (permitted) => {
                if (!permitted) hostKeyRefused = true;
                verify(permitted);
              },
            );
            if (verdict === false) hostKeyRefused = true;
            return verdict;
          },
        }
      : options;

  return {
    options: watched,
    ending: () => (hostKeyRefused ? "host-key-refused" : ending),
    cancel(): void {
      client?.removeListener?.("handshake", onHandshake);
      client?.removeListener?.("ready", onReady);
      client?.removeListener?.("error", onError);
    },
  };
}
