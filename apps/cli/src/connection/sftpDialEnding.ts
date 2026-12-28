// What this side itself knows of why one SFTP dial failed. ssh2 raises a
// server's SSH_MSG_DISCONNECT with the server's own description as the message
// and its reason number as the `code`, so neither says which failure it was;
// ssh2's `level`, which it never sets on that error, does, and ssh2-sftp-client
// drops it. docs/spec/SFTP_STACK.md, Host-key diagnostics and authentication.

/**
 * Why a dial ended, by this side's own evidence:
 *
 * - `sign-in-refused`: the key exchange completed, so the server had proved a
 *   key the verifier accepted, and ssh2 then ran out of sign-in methods.
 * - `connect-timed-out`: ssh2's connect timer, `readyTimeout`, ended the dial.
 */
export type DialEnding = "sign-in-refused" | "connect-timed-out";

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
  /** The ending read so far; undefined for one this side cannot vouch for. */
  ending(): DialEnding | undefined;
  /** Required on every path: the `Client` outlives the dial. */
  cancel(): void;
}

/**
 * Watch the dial about to be made on `client`. Only the first `error` is read,
 * the one ssh2-sftp-client rejects the dial with.
 */
export function watchDialEnding(
  client: DialEndingTarget | undefined,
): DialEndingWatch {
  let ending: DialEnding | undefined;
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

  return {
    ending: () => ending,
    cancel(): void {
      client?.removeListener?.("handshake", onHandshake);
      client?.removeListener?.("ready", onReady);
      client?.removeListener?.("error", onError);
    },
  };
}
