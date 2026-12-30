// What is shown in place of the SFTP server's own text while a sign-in is under
// way: from the key exchange's completion until the sign-in succeeds, and on a
// dial that failed in between. An error or a trace line that can hold the
// server's text or a number it chose is replaced by fixed words of this side.
// docs/spec/SFTP_CONNECTION.md, The server's text during a sign-in.

/**
 * The SSH disconnect reasons by their number (RFC 4250, section 4.2.2). Number
 * 4 is reserved.
 */
const DISCONNECT_REASONS: ReadonlyMap<number, string> = new Map([
  [1, "this host is not allowed to connect"],
  [2, "protocol error"],
  [3, "key exchange failed"],
  [5, "message authentication code error"],
  [6, "compression error"],
  [7, "service not available"],
  [8, "protocol version not supported"],
  [9, "host key not verifiable"],
  [10, "connection lost"],
  [11, "disconnected by application"],
  [12, "too many connections"],
  [13, "sign-in cancelled by the user"],
  [14, "no more sign-in methods available"],
  [15, "illegal user name"],
]);

/**
 * The description OpenSSH's `sshd` sends once the refusals reach its
 * `MaxAuthTries`, under reason 2, a protocol error. Compared whole, so nothing
 * else a server writes beside it is shown.
 */
const TOO_MANY_FAILURES = "Too many authentication failures";

const disconnectReason = (code: number, description: string): string =>
  description === TOO_MANY_FAILURES
    ? "too many authentication failures"
    : (DISCONNECT_REASONS.get(code) ??
      "it gave a reason this side does not know");

/** Whether a disconnect's `description` holds text for the server's
 * administrator to look up. It is undefined where its length overruns the
 * packet. */
export const disconnectHidesText = (description: unknown): boolean =>
  typeof description === "string" &&
  description !== "" &&
  description !== TOO_MANY_FAILURES;

/** Worded for a sign-in with a key too, which sends the server no password. */
const TEXT_NOT_SHOWN =
  "The server also sent a message. It is not shown because it could contain " +
  "a password. The server's administrator can look it up.";

/** Adds to the message of `failure` that the server sent one that is not shown.
 * The error stays the same object, since callers read its class and fields. */
export function addTextNotShownNotice(failure: unknown): void {
  if (failure instanceof Error)
    failure.message = `${failure.message}. ${TEXT_NOT_SHOWN}`;
}

/** The ssh2 error levels whose message is ssh2's own or this host's. */
const OWN_TEXT_LEVELS: ReadonlySet<unknown> = new Set([
  "agent",
  "client-authentication",
  "client-dns",
  "client-socket",
  "client-timeout",
]);

/** ssh2's message for a host key this side's verifier refused. */
const HOST_KEY_REFUSED = "Host denied (verification failed)";

/**
 * The error to report for `raised`, an `error` ssh2 raised during a sign-in,
 * where its message can hold the server's text; `undefined` where it cannot.
 * ssh2 raises a server's disconnect with its description as the message, its
 * reason number as the `code`, and no `level`. The error returned keeps neither
 * `raised` nor its `code`.
 */
export function signInErrorWithoutServerText(
  raised: unknown,
): Error | undefined {
  const { level, code, message } = (raised ?? {}) as {
    level?: unknown;
    code?: unknown;
    message?: unknown;
  };
  if (OWN_TEXT_LEVELS.has(level)) return undefined;
  if (level === "handshake")
    return message === HOST_KEY_REFUSED
      ? undefined
      : new Error("a key exchange during the sign-in failed");
  if (level === undefined && typeof code === "number")
    return new Error(
      `the server disconnected: ${disconnectReason(code, String(message))}`,
    );
  return new Error("the server's answer broke the SSH protocol");
}

/** The sign-in methods a server's list of them is shown with, in this order. */
const SIGN_IN_METHODS = [
  "publickey",
  "password",
  "keyboard-interactive",
  "hostbased",
  "gssapi-with-mic",
];

/** The stack's lines that hold no more than its own words. */
const OWN_LINES: ReadonlyArray<RegExp> = [
  /^Outbound: Sending (?:SERVICE_REQUEST|USERAUTH_REQUEST) \([a-z -]+\)$/,
  /^Client: [a-z-]+(?: \([\w@.-]+\))? auth failed$/,
  /^Client: Sending automatic USERAUTH_INFO_RESPONSE$/,
  /^Socket (?:ended|closed)$/,
  /^Socket error: /,
  /^Handshake completed$/,
  /^(?:Verifying signature \.\.\.|Verified signature)$/,
  /^Host (?:accepted|denied) \([a-z ]+\)$/,
  /^CLIENT\[sftp\]: Global (?:end|close) event: [A-Za-z ]+$/,
  /^CLIENT\[sftp\]: \w+ (?:end|close)Listener - [a-z ]+$/,
];

const NOT_SHOWN = "not shown while a sign-in is under way";

/**
 * One line of the SSH stack's trace as it is shown during a sign-in: whole where
 * it is one of the stack's own, a packet line by its message's name, and
 * otherwise a fixed line in its place.
 */
export function signInTraceLine(line: string): string {
  if (OWN_LINES.some((own) => own.test(line))) return line;
  const disconnect = /^Inbound: Received DISCONNECT \((\d+), "([^]*)"\)$/.exec(
    line,
  );
  if (disconnect !== null)
    return `Inbound: Received DISCONNECT (${disconnectReason(
      Number(disconnect[1]),
      disconnect[2],
    )})`;
  const methods = /^Inbound: Received USERAUTH_FAILURE \(([^]*)\)$/.exec(line);
  if (methods !== null) {
    const offered = methods[1].split(",");
    const known = SIGN_IN_METHODS.filter((method) => offered.includes(method));
    return `Inbound: Received USERAUTH_FAILURE (${known.join(",")})`;
  }
  const packet = /^(?:Inbound: (?:Received )?|Outbound: Sending )[A-Z_]+/.exec(
    line,
  )?.[0];
  if (packet === line) return line;
  return packet !== undefined && line.startsWith(`${packet} `)
    ? `${packet} (the rest is ${NOT_SHOWN})`
    : `a line of the SSH stack is ${NOT_SHOWN}`;
}
