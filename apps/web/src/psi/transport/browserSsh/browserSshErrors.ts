import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

import type { FailureCause } from "@alcove/failure-causes/failureCause";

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

/** The server refused the client's key, tagged with the
 * `sftp-sign-in-refused` cause its message states. */
export class BrowserSshAuthenticationRefusedError extends Error {
  override readonly name = "BrowserSshAuthenticationRefusedError";
  constructor(readonly username: string) {
    const cause: FailureCause = {
      kind: "sftp-sign-in-refused",
      username,
      credential: "key",
    };
    super(failureCauseSentence(cause));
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
