import {
  failureCauseSentence,
  formatWaitDuration,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

import {
  keepOperatorSuppliedText,
  markOwnValue,
} from "@alcove/untrusted-text/operatorSuppliedText";

import type { FailureCause } from "@alcove/failure-causes/failureCause";

/** Mark `username` in `error`'s message as this party's own: it is typed into
 * the app or kept with the exchange, and no invitation has one. */
function markUsername(error: Error, username: string): void {
  keepOperatorSuppliedText(error, markOwnValue(error.message, username));
}

/** The algorithm lists an SSH key exchange negotiates, one at a time. */
export type BrowserSshNegotiationCategory =
  | "KeyExchange"
  | "PublicKey"
  | "ClientEncryption"
  | "ServerEncryption"
  | "ClientHmac"
  | "ServerHmac"
  | "ClientCompression"
  | "ServerCompression";

const NEGOTIATION_CATEGORY_WORDS: Readonly<
  Record<BrowserSshNegotiationCategory, string>
> = {
  KeyExchange: "key exchange",
  PublicKey: "host key",
  ClientEncryption: "encryption",
  ServerEncryption: "encryption",
  ClientHmac: "message authentication",
  ServerHmac: "message authentication",
  ClientCompression: "compression",
  ServerCompression: "compression",
};

function isNegotiationCategory(
  category: string,
): category is BrowserSshNegotiationCategory {
  return Object.hasOwn(NEGOTIATION_CATEGORY_WORDS, category);
}

/**
 * The server offered no algorithm in one category that the client supports,
 * so the session ended before authentication. The server's list is the
 * server's own text, composed raw for the display sink to escape.
 */
export class BrowserSshNoCommonAlgorithmError extends Error {
  override readonly name = "BrowserSshNoCommonAlgorithmError";
  constructor(
    readonly category: BrowserSshNegotiationCategory,
    readonly serverAlgorithms: ReadonlyArray<string>,
    readonly clientAlgorithms: ReadonlyArray<string>,
    options?: ErrorOptions,
  ) {
    super(
      `The SFTP server offers no ${NEGOTIATION_CATEGORY_WORDS[category]} algorithm this client supports. ` +
        `Server: ${serverAlgorithms.join(", ") || "(none)"}. ` +
        `Client: ${clientAlgorithms.join(", ")}. ` +
        "Ask the SFTP server's administrator to enable one of the client's algorithms.",
      options,
    );
  }
}

/**
 * The server answered with OpenSSH's refusal line in place of its
 * identification, tagged with the `sftp-connections-refused` cause its message
 * states.
 */
export class BrowserSshConnectionsRefusedError extends Error {
  override readonly name = "BrowserSshConnectionsRefusedError";
  constructor(options?: ErrorOptions) {
    const cause: FailureCause = { kind: "sftp-connections-refused" };
    super(failureCauseSentence(cause), options);
    markFailureCause(this, cause);
  }
}

/** The caller's host-key check refused the server's key. */
export class BrowserSshHostKeyRefusedError extends Error {
  override readonly name = "BrowserSshHostKeyRefusedError";
  constructor() {
    super("The SFTP server's host key was refused, so no credential was sent.");
  }
}

/**
 * This browser could not sign with the key it signs in with, so it offered the
 * server no sign-in. What failed is the `cause` link.
 */
export class BrowserSshSignInKeyUnusableError extends Error {
  override readonly name = "BrowserSshSignInKeyUnusableError";
  constructor(options: { cause: unknown }) {
    super(
      "This browser could not sign with its SFTP sign-in key, so it did not " +
        "try to sign in to the SFTP server.",
      options,
    );
  }
}

/** The step after a sign-in with this browser's key that did not succeed. */
export const SIGN_IN_KEY_STEP =
  "Before you run the exchange again, check with the SFTP server's " +
  "administrator that the authorized_keys line for this browser's sign-in " +
  "key is on the account: repeated failed sign-ins can lock the account.";

/** The server refused the client's key, tagged with the
 * `sftp-sign-in-refused` cause its message states before the step. */
export class BrowserSshAuthenticationRefusedError extends Error {
  override readonly name = "BrowserSshAuthenticationRefusedError";
  constructor(readonly username: string) {
    const cause: FailureCause = {
      kind: "sftp-sign-in-refused",
      username,
      credential: "key",
    };
    super(`${failureCauseSentence(cause)} ${SIGN_IN_KEY_STEP}`);
    markUsername(this, username);
    markFailureCause(this, cause);
  }
}

/** The server offers password sign-in and refused the password given, tagged
 * with the `sftp-sign-in-refused` cause its message states before the step. */
export class BrowserSshPasswordRefusedError extends Error {
  override readonly name = "BrowserSshPasswordRefusedError";
  constructor(readonly username: string) {
    const cause: FailureCause = {
      kind: "sftp-sign-in-refused",
      username,
      credential: "password",
    };
    super(
      `${failureCauseSentence(cause)} ` +
        "Check the username and password, then run the exchange again.",
    );
    markUsername(this, username);
    markFailureCause(this, cause);
  }
}

/**
 * The connection ended after the host key was accepted and before the sign-in
 * had succeeded, tagged with the `sftp-sign-in-unfinished` cause. The message
 * says that the server closed it only where `serverEnded`: the server
 * disconnected, or the relay reported that the server's connection ended.
 * Otherwise the relay, this browser's network or the connect deadline of
 * `timedOutMs` ended it, and the message says only that the connection ended,
 * with the relay's account as the `cause` link.
 */
export class BrowserSshSignInUnfinishedError extends Error {
  override readonly name = "BrowserSshSignInUnfinishedError";
  /** Whether the server is known to have ended the connection. */
  readonly serverEnded: boolean;
  constructor(
    readonly username: string,
    readonly credential: "password" | "key",
    {
      serverEnded = false,
      timedOutMs,
      ...options
    }: ErrorOptions & { serverEnded?: boolean; timedOutMs?: number } = {},
  ) {
    const cause: FailureCause = {
      kind: "sftp-sign-in-unfinished",
      username,
      credential,
      ...(timedOutMs === undefined ? {} : { timedOutMs }),
    };
    const ended = serverEnded
      ? "The SFTP server closed the connection during the sign-in for " +
        `user ${username}.`
      : "The connection to the SFTP server ended during the sign-in for " +
        `user ${username}` +
        (timedOutMs === undefined
          ? "."
          : `: the sign-in did not finish within ${formatWaitDuration(timedOutMs)}.`);
    super(
      `${ended} ` +
        (credential === "password"
          ? "Check the username and password before you run the exchange " +
            "again: a server can refuse a wrong one this way, and repeats can " +
            "lock the account."
          : SIGN_IN_KEY_STEP),
      options,
    );
    this.serverEnded = serverEnded;
    markUsername(this, username);
    markFailureCause(this, cause);
  }
}

/**
 * The server does not offer password sign-in, the one way this browser signs
 * in for a one-off run.
 */
export class BrowserSshPasswordNotOfferedError extends Error {
  override readonly name = "BrowserSshPasswordNotOfferedError";
  constructor(readonly username: string) {
    super(
      `The SFTP server does not accept a password for user ${username}. ` +
        "Run this exchange with the command-line tool.",
    );
    markUsername(this, username);
  }
}

/** The server refused the `sftp` subsystem on an open session channel. */
export class BrowserSshSubsystemRefusedError extends Error {
  override readonly name = "BrowserSshSubsystemRefusedError";
  constructor() {
    super("The SFTP server refused to start its sftp subsystem.");
  }
}

/** The relay's close code for a server that refused its connection or did not
 * accept it in time (docs/spec/SFTP_RELAY.md, Close codes). */
export const RELAY_CLOSE_SERVER_UNREACHABLE = 4001;

/** The relay WebSocket closed; `code` is from the relay's close-code table. */
export class BrowserSshRelayClosedError extends Error {
  override readonly name = "BrowserSshRelayClosedError";
  constructor(
    readonly code: number,
    readonly reason: string,
    /** Whether the server had sent anything before the close. */
    readonly serverAnswered: boolean,
  ) {
    super(
      code === RELAY_CLOSE_SERVER_UNREACHABLE
        ? "The SFTP relay could not reach the SFTP server. Ask whoever runs " +
            "the relay to check that the server is running and that the relay " +
            "has the server's address and port, then run the exchange again."
        : `The SFTP relay closed the connection (code ${code}${reason === "" ? "" : `: ${reason}`}).`,
    );
  }
}

/** This client closed its connection to the relay, and then used it. */
export class BrowserSshClientClosedError extends Error {
  override readonly name = "BrowserSshClientClosedError";
  constructor() {
    super("This client closed its connection to the SFTP relay.");
  }
}

/**
 * Finite-field Diffie-Hellman was called. The browser bundle replaces the
 * library's `diffie-hellman` dependency with a stub that throws this, and the
 * session offers only ECDH key exchanges, so reaching it means a configuration
 * offered a key exchange this client does not ship.
 */
export class BrowserSshUnsupportedKeyExchangeError extends Error {
  override readonly name = "BrowserSshUnsupportedKeyExchangeError";
  constructor(readonly entry: string) {
    super(
      `Finite-field Diffie-Hellman (${entry}) is not available in the browser SSH client; only ECDH key exchanges are offered.`,
    );
  }
}

/** A signing call reached a public-key algorithm this client only verifies. */
export class BrowserSshVerifyOnlyError extends Error {
  override readonly name = "BrowserSshVerifyOnlyError";
  constructor(readonly algorithm: string) {
    super(`${algorithm} is supported for host-key verification only.`);
  }
}

/** Why a private key file was not read. */
export type BrowserSshKeyFileRefusal =
  | "too-large"
  | "not-a-key-file"
  | "public-key-file"
  | "putty-file"
  | "unsupported-kind"
  | "unsupported-cipher"
  | "too-many-rounds"
  | "passphrase-needed"
  | "passphrase-wrong"
  | "damaged";

const REWRITE_KEY_FILE_STEP =
  "Run ssh-keygen -p -f with the file's name to write it again in a form this " +
  "browser can read, then choose it again.";

const KEY_FILE_REFUSAL_WORDS: Readonly<
  Record<BrowserSshKeyFileRefusal, (algorithm: string) => string>
> = {
  "too-large": () =>
    "This file is too large to be an SSH private key file. Choose the private " +
    "key file you sign in to the server with.",
  "not-a-key-file": () =>
    "This is not an SSH private key file. Choose the private key file you sign " +
    "in to the server with.",
  "public-key-file": () =>
    "This is a public key file. Choose the private key file, which usually has " +
    "the same name without .pub.",
  "putty-file": () =>
    "This is a PuTTY key file, which this browser cannot read. Open it in " +
    "PuTTYgen, choose Export OpenSSH key from the Conversions menu, and choose " +
    "the file that saves.",
  "unsupported-kind": (algorithm) =>
    `This file's key is of the kind ${algorithm}, which this browser cannot ` +
    "sign in with. Choose the file of a key of another kind, such as RSA.",
  "unsupported-cipher": (algorithm) =>
    `This key file is protected with ${algorithm}, which this browser cannot ` +
    `use. ${REWRITE_KEY_FILE_STEP}`,
  "too-many-rounds": () =>
    "Opening this key file with its passphrase would take this browser too " +
    `long. ${REWRITE_KEY_FILE_STEP}`,
  "passphrase-needed": () =>
    "This key file needs its passphrase. Enter the passphrase and try again.",
  "passphrase-wrong": () =>
    "The passphrase does not open this key file. Check it and enter it again.",
  damaged: () =>
    "This key file is damaged or incomplete. Choose another copy of it.",
};

/**
 * A private key file was refused before anything was sent. The message has
 * nothing of the file but the name of the `algorithm` it states, where that is
 * the reason, and nothing of the passphrase.
 */
export class BrowserSshKeyFileError extends Error {
  override readonly name = "BrowserSshKeyFileError";
  constructor(
    refusal: "unsupported-kind" | "unsupported-cipher",
    algorithm: string,
  );
  constructor(
    refusal: Exclude<
      BrowserSshKeyFileRefusal,
      "unsupported-kind" | "unsupported-cipher"
    >,
  );
  constructor(
    readonly refusal: BrowserSshKeyFileRefusal,
    readonly algorithm = "",
  ) {
    super(KEY_FILE_REFUSAL_WORDS[refusal](algorithm));
  }
}

const NEGOTIATION_FAILURE =
  /^Failed (\w+) negotiation: Server \((.*)\) Client \((.*)\)$/s;

function splitList(list: string): Array<string> {
  return list === "" ? [] : list.split(", ");
}

/**
 * The named error for the library's negotiation failure (`keyExchangeService`'s
 * `chooseAlgorithm`, a plain `Error`), or `null` for any other error.
 */
export function noCommonAlgorithmError(
  error: unknown,
): BrowserSshNoCommonAlgorithmError | null {
  if (!(error instanceof Error)) return null;
  const match = NEGOTIATION_FAILURE.exec(error.message);
  if (match === null) return null;
  const [, category, server, client] = match;
  if (!isNegotiationCategory(category)) return null;
  return new BrowserSshNoCommonAlgorithmError(
    category,
    splitList(server),
    splitList(client),
    { cause: error },
  );
}
