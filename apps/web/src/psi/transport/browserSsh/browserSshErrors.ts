import { UsageError, markStatesItsOwnNextStep } from "@alcove/errors/errors";
import {
  failureCauseSentence,
  formatWaitDuration,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";

import {
  keepOperatorSuppliedText,
  markOwnValue,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { findInCauseChain } from "@alcove/errors/failureAnnotation";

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
    super(
      "The SFTP server's fingerprint was refused, so no credential was sent.",
    );
  }
}

/** The key a sign-in offers: `key` is one this browser made for a saved
 * exchange, `key-file` one read from the person's own file. */
export type BrowserSshSignInKey = "key" | "key-file";

/**
 * This browser could not sign with the key it signs in with, so it offered the
 * server no sign-in. What failed is the `cause` link.
 */
export class BrowserSshSignInKeyUnusableError extends Error {
  override readonly name = "BrowserSshSignInKeyUnusableError";
  readonly credential: BrowserSshSignInKey;
  constructor({
    cause,
    credential = "key",
  }: {
    cause: unknown;
    credential?: BrowserSshSignInKey;
  }) {
    super(
      credential === "key"
        ? "This browser could not sign with its SFTP sign-in key, so it did " +
            "not try to sign in to the SFTP server."
        : "This browser could not sign with the key in your private key file, " +
            "so it did not try to sign in to the SFTP server. Choose the file " +
            "of another key, then run the exchange again.",
      { cause },
    );
    this.credential = credential;
  }
}

/** The step after a sign-in with this browser's key that did not succeed. */
export const SIGN_IN_KEY_STEP =
  "Before you run the exchange again, choose Replace under SFTP sign-in on " +
  "the exchange's page and give your private key file or password, or ask " +
  "the SFTP server's administrator whether the account still accepts this " +
  "browser's key: repeated failed sign-ins can lock the account.";

/** The step after a sign-in with the person's own key file that did not
 * succeed; `alsoCheck` is a further thing for the administrator to check. */
const keyFileStep = (alsoCheck = "") =>
  "Before you run the exchange again, check the username and that you chose " +
  "the right key file. If both are right, ask the server's administrator to " +
  `check that the account accepts this key${alsoCheck}. Repeated failed ` +
  "sign-ins can lock the account.";

/** What a server's administrator checks where it refused an RSA key's
 * rsa-sha2-512 signature: a server can refuse the algorithm, for a good key,
 * with the same answer. */
export const RSA_SHA512_CHECK =
  "that the server accepts RSA signatures with SHA-512 (rsa-sha2-512)";

const SIGN_IN_KEY_STEPS: Readonly<Record<BrowserSshSignInKey, string>> = {
  key: SIGN_IN_KEY_STEP,
  "key-file": keyFileStep(),
};

/** A sign-in that did not succeed: what happened, then the step. */
export abstract class BrowserSshSignInFailedError extends Error {
  constructor(
    readonly username: string,
    private readonly happened: string,
    step: string,
    options?: ErrorOptions,
  ) {
    super(`${happened} ${step}`, options);
    markUsername(this, username);
  }

  /** The same failure with `step` in place of its own, for a page where the
   * step is another. */
  withStep(step: string): Error {
    const error = new Error(`${this.happened} ${step}`, {
      cause: this.cause,
    });
    markUsername(error, this.username);
    return error;
  }
}

/** The server refused the client's key, tagged with the
 * `sftp-sign-in-refused` cause its message states before the step. Where
 * `signedRsaSha512`, a key file's RSA key signed as rsa-sha2-512, and the step
 * names that algorithm too. */
export class BrowserSshAuthenticationRefusedError extends BrowserSshSignInFailedError {
  override readonly name = "BrowserSshAuthenticationRefusedError";
  constructor(
    username: string,
    readonly credential: BrowserSshSignInKey = "key",
    readonly signedRsaSha512 = false,
  ) {
    const cause: FailureCause = {
      kind: "sftp-sign-in-refused",
      username,
      credential: "key",
    };
    super(
      username,
      failureCauseSentence(cause),
      signedRsaSha512
        ? keyFileStep(` and ${RSA_SHA512_CHECK}`)
        : SIGN_IN_KEY_STEPS[credential],
    );
    markFailureCause(this, cause);
  }
}

/** The server offers password sign-in and refused the password given, tagged
 * with the `sftp-sign-in-refused` cause its message states before the step. */
export class BrowserSshPasswordRefusedError extends BrowserSshSignInFailedError {
  override readonly name = "BrowserSshPasswordRefusedError";
  constructor(username: string) {
    const cause: FailureCause = {
      kind: "sftp-sign-in-refused",
      username,
      credential: "password",
    };
    super(
      username,
      failureCauseSentence(cause),
      "Check the username and password, then run the exchange again.",
    );
    markFailureCause(this, cause);
  }
}

/**
 * The connection ended after the sign-in request went out and before the
 * server had accepted it, tagged with the `sftp-sign-in-unfinished` cause. The
 * message says that the server closed it only where `serverEnded`: the server
 * disconnected, or the relay reported that the server's connection ended.
 * Otherwise the relay, this browser's network or the connect deadline of
 * `timedOutMs` ended it, and the message says only that the connection ended,
 * with the relay's account as the `cause` link.
 */
export class BrowserSshSignInUnfinishedError extends BrowserSshSignInFailedError {
  override readonly name = "BrowserSshSignInUnfinishedError";
  /** Whether the server is known to have ended the connection. */
  readonly serverEnded: boolean;
  constructor(
    username: string,
    readonly credential: "password" | BrowserSshSignInKey,
    {
      serverEnded = false,
      timedOutMs,
      ...options
    }: ErrorOptions & { serverEnded?: boolean; timedOutMs?: number } = {},
  ) {
    const cause: FailureCause = {
      kind: "sftp-sign-in-unfinished",
      username,
      credential: credential === "password" ? "password" : "key",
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
      username,
      ended,
      credential === "password"
        ? "Check the username and password before you run the exchange " +
            "again: a server can refuse a wrong one this way, and repeats can " +
            "lock the account."
        : SIGN_IN_KEY_STEPS[credential],
      options,
    );
    this.serverEnded = serverEnded;
    markFailureCause(this, cause);
  }
}

/** The server does not offer password sign-in, and a password was given. */
export class BrowserSshPasswordNotOfferedError extends BrowserSshSignInFailedError {
  override readonly name = "BrowserSshPasswordNotOfferedError";
  constructor(username: string) {
    super(
      username,
      `The SFTP server does not accept a password for user ${username}.`,
      "Choose a private key file to sign in with instead, then run the " +
        "exchange again. If you have none, ask the server's administrator.",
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

/** What a close with {@link RELAY_CLOSE_SERVER_UNREACHABLE} means, with no
 * step. */
export const RELAY_SERVER_UNREACHABLE_TEXT =
  "The SFTP relay could not reach the SFTP server.";

/** What a close of the relay WebSocket was, with no step. */
export function relayCloseText(
  code: number,
  reason: string,
  opened = true,
): string {
  const happened = opened
    ? "The SFTP relay closed the connection"
    : "The connection to the SFTP relay did not open";
  return `${happened} (code ${code}${reason === "" ? "" : `: ${reason}`}).`;
}

/** The relay WebSocket closed, or never opened; `code` is from the relay's
 * close-code table, or the browser's own. */
export class BrowserSshRelayClosedError extends Error {
  override readonly name = "BrowserSshRelayClosedError";
  constructor(
    readonly code: number,
    readonly reason: string,
    /** Whether the server had sent anything before the close. */
    readonly serverAnswered: boolean,
    /** Whether the socket had opened. */
    readonly opened = true,
  ) {
    super(
      code === RELAY_CLOSE_SERVER_UNREACHABLE && !serverAnswered
        ? `${RELAY_SERVER_UNREACHABLE_TEXT} Ask whoever runs ` +
            "the relay to check that the server is running and that the relay " +
            "has the server's address and port, then run the exchange again."
        : relayCloseText(code, reason, opened),
    );
  }
}

/** The relay address answered with text, which an SFTP relay never sends. */
export class BrowserSshRelayTextMessageError extends Error {
  override readonly name = "BrowserSshRelayTextMessageError";
  constructor() {
    super("The SFTP relay sent a text message.");
  }
}

/** What happened when the server went over one of the limits on what the
 * client holds, with no step. True of bytes that arrived and of messages kept
 * back alike. */
export const SERVER_SENT_TOO_MUCH_TEXT =
  "The SFTP server made this browser hold more data at once than the " +
  "browser allows, so the run was stopped.";

/** The step after {@link SERVER_SENT_TOO_MUCH_TEXT}. */
export const SERVER_SENT_TOO_MUCH_STEP =
  "Run the exchange again. If this keeps happening, tell the SFTP server's " +
  "administrator.";

/**
 * The server went over one of the limits on what the client holds of a session
 * (docs/spec/TRANSPORT_BOUNDS.md, Browser SFTP transport bounds). Like the
 * library's refusals of a partner's oversized file or a stalled operation, it
 * is a `UsageError`, by which the exchange ends at once.
 */
export abstract class BrowserSshServerExcessError extends UsageError {
  constructor() {
    super(`${SERVER_SENT_TOO_MUCH_TEXT} ${SERVER_SENT_TOO_MUCH_STEP}`);
    markStatesItsOwnNextStep(this);
  }
}

/** The server sent more than `limitBytes` bytes that the client had not read
 * (./sshSessionConfiguration.ts, `sshUnreadLimitBytes`). */
export class BrowserSshUnreadLimitError extends BrowserSshServerExcessError {
  override readonly name = "BrowserSshUnreadLimitError";
  constructor(readonly limitBytes: number) {
    super();
  }
}

/** The client had more than `limitMessages` messages to keep back in one key
 * exchange (./sshSessionConfiguration.ts, `SSH_KEPT_MESSAGES_LIMIT`). */
export class BrowserSshKeptMessagesLimitError extends BrowserSshServerExcessError {
  override readonly name = "BrowserSshKeptMessagesLimitError";
  constructor(readonly limitMessages: number) {
    super();
  }
}

/** The {@link BrowserSshServerExcessError} in `error`'s cause chain, if any. */
export function serverExcessErrorIn(
  error: unknown,
): BrowserSshServerExcessError | undefined {
  return findInCauseChain(error, (link) =>
    link instanceof BrowserSshServerExcessError ? link : undefined,
  );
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
  | "unreadable"
  | "not-a-key-file"
  | "public-key-file"
  | "putty-file"
  | "unsupported-kind"
  | "unsupported-cipher"
  | "too-many-rounds"
  | "passphrase-needed"
  | "passphrase-wrong"
  | "not-imported"
  | "damaged";

/**
 * The names a refusal may give a key's kind or a file's protection, each with
 * the identifiers files state it by: PEM labels, SSH names, and object
 * identifiers. An identifier outside this table is never repeated, since damage
 * can make one of the key's own bytes.
 */
const KEY_FILE_ALGORITHM_NAMES: Readonly<
  Record<string, ReadonlyArray<string>>
> = {
  Ed25519: ["ssh-ed25519"],
  RSA: ["ssh-rsa"],
  "ECDSA P-256": ["ecdsa-sha2-nistp256"],
  "ECDSA P-384": ["ecdsa-sha2-nistp384"],
  "ECDSA P-521": ["ecdsa-sha2-nistp521"],
  DSA: ["DSA", "ssh-dss", "1.2.840.10040.4.1"],
  "RSA-PSS": ["1.2.840.113549.1.1.10"],
  Ed448: ["ssh-ed448", "1.3.101.113"],
  X25519: ["1.3.101.110"],
  "ECDSA P-224": ["1.3.132.0.33"],
  "ECDSA secp256k1": ["1.3.132.0.10"],
  "ECDSA on a curve it does not name": ["unnamed curve"],
  "Ed25519 on a security key": ["sk-ssh-ed25519@openssh.com"],
  "ECDSA on a security key": ["sk-ecdsa-sha2-nistp256@openssh.com"],
  "3DES": ["3des-cbc", "DES-EDE3-CBC", "1.2.840.113549.3.7"],
  DES: ["DES-CBC", "1.3.14.3.2.7"],
  "AES-192": [
    ...["aes192-ctr", "aes192-cbc", "AES-192-CBC"],
    "2.16.840.1.101.3.4.1.22",
  ],
  "ChaCha20-Poly1305": ["chacha20-poly1305@openssh.com"],
  Blowfish: ["blowfish-cbc", "BF-CBC"],
  "MD5 and DES": ["1.2.840.113549.1.5.3"],
  "SHA-1 and DES": ["1.2.840.113549.1.5.10"],
  "SHA-1 and 3DES": ["1.2.840.113549.1.12.1.3"],
  "HMAC-SHA-224": ["1.2.840.113549.2.8"],
  scrypt: ["1.3.6.1.4.1.11591.4.11"],
};

const REWRITE_KEY_FILE_STEP =
  "Ask whoever gave you the file for one this browser can read. Or run " +
  "ssh-keygen -p -f with the file's name to write it again, then choose it " +
  "again.";

const KEY_FILE_REFUSAL_WORDS: Readonly<
  Record<BrowserSshKeyFileRefusal, (algorithm: string) => string>
> = {
  "too-large": () =>
    "This file is too large to be an SSH private key file. Choose the private " +
    "key file you sign in to the server with.",
  unreadable: () =>
    "This browser could not read the key file. It may have been moved, " +
    "deleted or changed since you chose it. Choose it again.",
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
    `This file's key is of ${algorithm === "" ? "a kind" : `the kind ${algorithm}, which`} ` +
    "this browser cannot sign in with. Choose a key file of another kind, such " +
    "as RSA. If you have none, ask the server's administrator.",
  "unsupported-cipher": (algorithm) =>
    `This key file is protected with ${algorithm === "" ? "a cipher" : `${algorithm}, which`} ` +
    `this browser cannot use. ${REWRITE_KEY_FILE_STEP}`,
  "too-many-rounds": () =>
    "Opening this key file with its passphrase would take this browser too " +
    `long. ${REWRITE_KEY_FILE_STEP}`,
  "passphrase-needed": () =>
    "This key file needs its passphrase. Enter it, then choose Open key file.",
  "passphrase-wrong": () =>
    "The passphrase does not open this key file. Check it and enter it again.",
  "not-imported": () =>
    "This browser could not use the key in this file, which may be damaged. " +
    "Ask whoever gave you the file for another copy, or try another " +
    "browser.",
  damaged: () =>
    "This key file is damaged or incomplete. Choose another copy of it.",
};

/**
 * A private key file was refused before anything was sent. The message has
 * nothing of the file or the passphrase: `algorithm` is a name of this module's
 * own, empty where the file states an identifier it has none for. Where the
 * browser refused to import the key, its error is the `cause` link.
 */
export class BrowserSshKeyFileError extends Error {
  override readonly name = "BrowserSshKeyFileError";
  readonly algorithm: string;
  constructor(
    refusal: "unsupported-kind" | "unsupported-cipher",
    identifier: string,
    options?: ErrorOptions,
  );
  constructor(
    refusal: "not-imported",
    identifier: undefined,
    options: ErrorOptions,
  );
  constructor(
    refusal: Exclude<
      BrowserSshKeyFileRefusal,
      "unsupported-kind" | "unsupported-cipher" | "not-imported"
    >,
  );
  constructor(
    readonly refusal: BrowserSshKeyFileRefusal,
    identifier = "",
    options?: ErrorOptions,
  ) {
    const [algorithm = ""] =
      Object.entries(KEY_FILE_ALGORITHM_NAMES).find(([, identifiers]) =>
        identifiers.includes(identifier),
      ) ?? [];
    super(KEY_FILE_REFUSAL_WORDS[refusal](algorithm), options);
    this.algorithm = algorithm;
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
