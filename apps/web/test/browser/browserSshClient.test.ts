/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { commands } from "vitest/browser";
import { computeHostKeyFingerprint } from "@alcove/file-sync/sshHostKey";

import {
  BROWSER_SSH_KEY_EXCHANGES,
  createBrowserSshConfiguration,
} from "@psi/transport/browserSsh/sshSessionConfiguration";
import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshHostKeyRefusedError,
  BrowserSshNoCommonAlgorithmError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshRelayClosedError,
  BrowserSshSignInKeyUnusableError,
  BrowserSshSignInUnfinishedError,
  BrowserSshUnsupportedKeyExchangeError,
  SIGN_IN_KEY_STEP,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  Buffer,
  SshAlgorithms,
  SshClientSession,
} from "@psi/transport/browserSsh/sshLibrary";
import {
  connectBrowserSsh,
  provideBufferGlobal,
} from "@psi/transport/browserSsh/browserSshClient";
import { NonExtractableEcdsaP256KeyPair } from "@psi/transport/browserSsh/nonExtractableEcdsaKey";
import { SshRelayStream } from "@psi/transport/browserSsh/sshRelayStream";

import type {
  SshTarget,
  SshTargetOptions,
} from "../devServer/sshTargetCommands";
import type { BrowserSshHostKey } from "@psi/transport/browserSsh/browserSshClient";
import type { SshChannel } from "@psi/transport/browserSsh/sshLibrary";

/**
 * The browser SSH client against a real OpenSSH sshd through the SFTP relay,
 * both started in the runner's process (test/devServer/sshTargetCommands.ts),
 * with the bundle's `diffie-hellman` replaced by the stub that throws.
 */

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    sshTargetAvailable: () => Promise<boolean>;
    sshPasswordTargetAvailable: () => Promise<boolean>;
    startSshTarget: (options: SshTargetOptions) => Promise<SshTarget>;
    authorizeSshKey: (id: number, line: string) => Promise<void>;
    stopSshTarget: (id: number) => Promise<void>;
  }
}

// Without an sshd these skip, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names it, failing the run in CI.
const sshTest = test.skipIf(!(await commands.sshTargetAvailable()));

// A native sshd takes a password on Linux only (`nativeSshdPasswordSupported`
// in @alcove/testkit/nativeSshd), where CI's browser legs run.
const passwordTest = test.skipIf(
  !(await commands.sshPasswordTargetAvailable()),
);

/** How long a refused negotiation may take to reject: no hang. */
const NEGOTIATION_FAILURE_BOUND_MS = 5_000;

const started: Array<number> = [];
let signatures: number;

beforeEach(() => {
  signatures = 0;
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "sign").mockImplementation((...args) => {
    signatures += 1;
    return sign(...args);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(started.splice(0).map((id) => commands.stopSshTarget(id)));
});

async function startTarget(
  options: Omit<SshTargetOptions, "origin"> = {},
): Promise<SshTarget> {
  const target = await commands.startSshTarget({
    ...options,
    origin: location.origin,
  });
  started.push(target.id);
  return target;
}

async function authorizedKey(
  target: SshTarget,
): Promise<{ key: NonExtractableEcdsaP256KeyPair; pair: CryptoKeyPair }> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const key = await NonExtractableEcdsaP256KeyPair.fromCryptoKeyPair(pair);
  await commands.authorizeSshKey(target.id, await key.authorizedKeysLine());
  return { key, pair };
}

/** Send SSH_FXP_INIT (version 3) and resolve with the reply's type and version. */
function sftpInit(
  channel: SshChannel,
): Promise<{ type: number; version: number }> {
  return new Promise((resolve, reject) => {
    let received = Buffer.alloc(0);
    const subscription = channel.onDataReceived((data) => {
      channel.adjustWindow(data.length);
      received = Buffer.concat([received, data]);
      if (received.length < 4) return;
      const length = received.readUInt32BE(0);
      if (received.length < 4 + length) return;
      subscription.dispose();
      resolve({ type: received[4], version: received.readUInt32BE(5) });
    });
    const init = Buffer.alloc(9);
    init.writeUInt32BE(5, 0);
    init[4] = 1;
    init.writeUInt32BE(3, 5);
    channel.send(init).catch(reject);
  });
}

sshTest(
  "exposes the host key before signing and refuses on the caller's word",
  async () => {
    const target = await startTarget();
    const { key } = await authorizedKey(target);
    let seen: { fingerprint: string; signaturesSoFar: number } | undefined;
    const refused = connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey: async (hostKey) => {
        seen = {
          fingerprint: await computeHostKeyFingerprint(hostKey.blob),
          signaturesSoFar: signatures,
        };
        return false;
      },
    });
    await expect(refused).rejects.toBeInstanceOf(BrowserSshHostKeyRefusedError);
    expect(seen).toEqual({
      fingerprint: target.hostKeyFingerprints.ed25519,
      signaturesSoFar: 0,
    });
    expect(signatures).toBe(0);
  },
);

sshTest(
  "authenticates with a key that never leaves WebCrypto and opens the sftp subsystem",
  async () => {
    const target = await startTarget();
    const { key, pair } = await authorizedKey(target);
    expect(pair.privateKey.extractable).toBe(false);
    for (const format of ["pkcs8", "jwk"] as const)
      await expect(
        crypto.subtle.exportKey(format, pair.privateKey),
      ).rejects.toMatchObject({ name: "InvalidAccessError" });

    let hostKey: BrowserSshHostKey | undefined;
    const session = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey: (offered) => {
        hostKey = offered;
        return true;
      },
    });
    try {
      expect(hostKey?.algorithm).toBe("ssh-ed25519");
      expect(await computeHostKeyFingerprint(session.hostKey.blob)).toBe(
        target.hostKeyFingerprints.ed25519,
      );
      expect(signatures).toBe(1);
      expect(await sftpInit(session.channel)).toEqual({ type: 2, version: 3 });
    } finally {
      await session.close();
    }
  },
);

sshTest.for([
  ["ecdsa-p256", "ecdsa-sha2-nistp256", []],
  ["ecdsa-p384", "ecdsa-sha2-nistp384", []],
  ["ecdsa-p521", "ecdsa-sha2-nistp521", []],
  ["rsa", "rsa-sha2-512", []],
  ["rsa", "rsa-sha2-256", ["HostKeyAlgorithms rsa-sha2-256"]],
] as const)(
  "verifies an %s host key signing with %s through the library's verifier",
  async ([hostKeyType, algorithm, extraDirectives]) => {
    const target = await startTarget({
      hostKeyTypes: [hostKeyType],
      extraDirectives,
    });
    const { key } = await authorizedKey(target);
    let offered: string | undefined;
    const session = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey: (hostKey) => {
        offered = hostKey.algorithm;
        return true;
      },
    });
    try {
      expect(offered).toBe(algorithm);
      expect(session.hostKey.algorithm).toBe(algorithm);
      expect(await computeHostKeyFingerprint(session.hostKey.blob)).toBe(
        target.hostKeyFingerprints[hostKeyType],
      );
      expect(await sftpInit(session.channel)).toEqual({ type: 2, version: 3 });
    } finally {
      await session.close();
    }
  },
);

sshTest(
  "an abort while the host-key check is pending closes the relay socket and rejects",
  async () => {
    const target = await startTarget();
    const { key } = await authorizedKey(target);
    const controller = new AbortController();
    const reason = new Error("stopped");
    let socket: WebSocket | undefined;
    const failure = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey: () => {
        queueMicrotask(() => controller.abort(reason));
        return new Promise<boolean>(() => {});
      },
      signal: controller.signal,
      createSocket: (url) => (socket = new WebSocket(url)),
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBe(reason);
    expect(socket?.readyState).toBeGreaterThanOrEqual(WebSocket.CLOSING);
    expect(signatures).toBe(0);
  },
);

sshTest(
  "a host-key check accepted after an abort calls no further session step",
  async () => {
    const target = await startTarget();
    const { key } = await authorizedKey(target);
    const controller = new AbortController();
    const reason = new Error("stopped");
    const unhandled: Array<unknown> = [];
    const onUnhandled = (event: PromiseRejectionEvent) => {
      unhandled.push(event.reason);
      event.preventDefault();
    };
    window.addEventListener("unhandledrejection", onUnhandled);
    try {
      let accept: ((accepted: boolean) => void) | undefined;
      const failure = await connectBrowserSsh({
        relayUrl: target.relayUrl,
        username: target.username,
        key,
        onHostKey: () => {
          queueMicrotask(() => controller.abort(reason));
          return new Promise<boolean>((resolve) => (accept = resolve));
        },
        signal: controller.signal,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBe(reason);
      expect(accept).toBeDefined();
      accept?.(true);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(unhandled).toEqual([]);
      expect(signatures).toBe(0);
    } finally {
      window.removeEventListener("unhandledrejection", onUnhandled);
    }
  },
);

/** Every rejection the page reports as unhandled while `work` runs, and for
 * `settleMs` after it settles. */
async function unhandledRejectionsDuring(
  work: () => Promise<unknown>,
  settleMs: number,
): Promise<Array<unknown>> {
  const unhandled: Array<unknown> = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    unhandled.push(event.reason);
    event.preventDefault();
  };
  window.addEventListener("unhandledrejection", onUnhandled);
  try {
    await work().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    return unhandled;
  } finally {
    window.removeEventListener("unhandledrejection", onUnhandled);
  }
}

sshTest(
  "an abort as the client writes its version line leaves no unhandled rejection",
  async () => {
    const target = await startTarget();
    const { key } = await authorizedKey(target);
    const controller = new AbortController();
    const reason = new Error("stopped");
    let failure: unknown;
    const unhandled = await unhandledRejectionsDuring(async () => {
      failure = await connectBrowserSsh({
        relayUrl: target.relayUrl,
        username: target.username,
        key,
        onHostKey: () => true,
        signal: controller.signal,
        createSocket: (url) => {
          const socket = new WebSocket(url);
          const send = socket.send.bind(socket);
          socket.send = (data) => {
            controller.abort(reason);
            send(data);
          };
          return socket;
        },
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
    }, 500);
    expect(failure).toBe(reason);
    expect(unhandled).toEqual([]);
    expect(signatures).toBe(0);
  },
);

sshTest(
  "an abort while the client key signs leaves no unhandled rejection",
  async () => {
    const target = await startTarget();
    const { key } = await authorizedKey(target);
    const controller = new AbortController();
    const reason = new Error("stopped");
    const counted = vi.mocked(crypto.subtle.sign).getMockImplementation()!;
    vi.mocked(crypto.subtle.sign).mockImplementation((...args) => {
      controller.abort(reason);
      return counted(...args);
    });
    let failure: unknown;
    const unhandled = await unhandledRejectionsDuring(async () => {
      failure = await connectBrowserSsh({
        relayUrl: target.relayUrl,
        username: target.username,
        key,
        onHostKey: () => true,
        signal: controller.signal,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
    }, 500);
    expect(failure).toBe(reason);
    expect(signatures).toBe(1);
    expect(unhandled).toEqual([]);
  },
);

sshTest("names a key the server does not authorize", async () => {
  const target = await startTarget();
  const key = await NonExtractableEcdsaP256KeyPair.generate();
  const failure = connectBrowserSsh({
    relayUrl: target.relayUrl,
    username: target.username,
    key,
    onHostKey: () => true,
  });
  await expect(failure).rejects.toBeInstanceOf(
    BrowserSshAuthenticationRefusedError,
  );
  await expect(failure).rejects.toThrow(
    `refused the key for user ${target.username}. ${SIGN_IN_KEY_STEP}`,
  );
});

sshTest(
  "states a connection the server closes at a refused key as closed",
  async () => {
    const target = await startTarget({ extraDirectives: ["MaxAuthTries 1"] });
    const key = await NonExtractableEcdsaP256KeyPair.generate();
    await expect(
      connectBrowserSsh({
        relayUrl: target.relayUrl,
        username: target.username,
        key,
        onHostKey: () => true,
      }),
    ).rejects.toThrow(
      "The SFTP server closed the connection during the sign-in for user " +
        `${target.username}. ${SIGN_IN_KEY_STEP}`,
    );
  },
);

/** A relay socket that, at the first message the client sends once it is
 * signing in, delivers `ending` and forwards nothing further. */
function endingAtSignIn(ending: () => Event) {
  let signingIn = false;
  let ended = false;
  return {
    onSigningIn: (value: boolean) => (signingIn = value),
    createSocket: (url: string) => {
      const socket = new WebSocket(url);
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        if (!signingIn) return send(data);
        if (ended) return;
        ended = true;
        socket.dispatchEvent(ending());
      };
      return socket;
    },
  };
}

async function signInEndedBy(ending: () => Event) {
  const target = await startTarget();
  const { key } = await authorizedKey(target);
  const failure = await connectBrowserSsh({
    relayUrl: target.relayUrl,
    username: target.username,
    key,
    onHostKey: () => true,
    ...endingAtSignIn(ending),
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(BrowserSshSignInUnfinishedError);
  return {
    username: target.username,
    failure: failure as BrowserSshSignInUnfinishedError,
  };
}

sshTest.for([1000, 4000])(
  "states a relay close %i during the sign-in as the server closing it",
  async (code) => {
    const { username, failure } = await signInEndedBy(
      () => new CloseEvent("close", { code }),
    );
    expect(failure.message).toBe(
      "The SFTP server closed the connection during the sign-in for user " +
        `${username}. ${SIGN_IN_KEY_STEP}`,
    );
    expect(failure.serverEnded).toBe(true);
  },
);

/** Dial options whose socket the relay is closing as the credential is written:
 * the write fails, and the close event with `code` comes `afterMs` later, or
 * never where that is undefined. */
function closingAtSignIn(code: number, afterMs: number | undefined) {
  let relay: WebSocket | undefined;
  return {
    onSigningIn: (value: boolean) => {
      if (!value || relay === undefined) return;
      const socket = relay;
      Object.defineProperty(socket, "readyState", {
        value: WebSocket.CLOSING,
      });
      if (afterMs !== undefined)
        setTimeout(
          () => socket.dispatchEvent(new CloseEvent("close", { code })),
          afterMs,
        );
    },
    createSocket: (url: string) => (relay = new WebSocket(url)),
  };
}

sshTest.for([
  { code: 1000, afterMs: 300, serverEnded: true },
  { code: 4000, afterMs: 300, serverEnded: true },
  { code: 1001, afterMs: 300, serverEnded: false },
  { code: 1000, afterMs: undefined, serverEnded: false },
])(
  "settles who ended a sign-in from the relay's close $code, $afterMs ms after the write failed",
  async ({ code, afterMs, serverEnded }) => {
    const target = await startTarget();
    const { key } = await authorizedKey(target);
    const failure = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey: () => true,
      ...closingAtSignIn(code, afterMs),
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BrowserSshSignInUnfinishedError);
    expect(failure).toMatchObject({ serverEnded });
  },
);

// 1001 is the relay shutting down, 1006 this browser losing its network, and
// 4002 the relay's control-frame limit.
sshTest.for([1001, 1006, 4002])(
  "does not blame the server for a relay close %i during the sign-in",
  async (code) => {
    const { username, failure } = await signInEndedBy(
      () => new CloseEvent("close", { code }),
    );
    expect(failure.message).toBe(
      "The connection to the SFTP server ended during the sign-in for user " +
        `${username}. ${SIGN_IN_KEY_STEP}`,
    );
    expect(failure.serverEnded).toBe(false);
    expect(failure.cause).toBeInstanceOf(BrowserSshRelayClosedError);
    expect((failure.cause as BrowserSshRelayClosedError).code).toBe(code);
  },
);

sshTest(
  "does not blame the server for a text message from the relay during the sign-in",
  async () => {
    const { username, failure } = await signInEndedBy(
      () => new MessageEvent("message", { data: "text" }),
    );
    expect(failure.message).toBe(
      "The connection to the SFTP server ended during the sign-in for user " +
        `${username}. ${SIGN_IN_KEY_STEP}`,
    );
    expect(failure.cause).toMatchObject({
      message: "The SFTP relay sent a text message.",
    });
  },
);

sshTest(
  "reports a key this browser cannot sign with as unusable, offering no sign-in",
  async () => {
    const target = await startTarget();
    const { key } = await authorizedKey(target);
    const signingError = new DOMException("cannot sign", "OperationError");
    let sent = 0;
    let sentBeforeSigning: number | undefined;
    vi.mocked(crypto.subtle.sign).mockImplementation(() => {
      sentBeforeSigning = sent;
      return Promise.reject(signingError);
    });
    const failure = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey: () => true,
      createSocket: (url) => {
        const socket = new WebSocket(url);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          sent += 1;
          send(data);
        };
        return socket;
      },
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(BrowserSshSignInKeyUnusableError);
    expect((failure as Error).cause).toBe(signingError);
    expect(sentBeforeSigning).toBeGreaterThan(0);
    expect(sent).toBe(sentBeforeSigning);
  },
);

const TEST_PASSWORD = "example-test-password";

passwordTest(
  "signs in with a password the server accepts and starts sftp, signing nothing",
  async () => {
    const target = await startTarget({ password: TEST_PASSWORD });
    const session = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      password: TEST_PASSWORD,
      onHostKey: () => true,
    });
    try {
      await expect(sftpInit(session.channel)).resolves.toEqual({
        type: 2,
        version: 3,
      });
    } finally {
      await session.close();
    }
    expect(signatures).toBe(0);
  },
);

passwordTest("names a password the server refuses", async () => {
  const target = await startTarget({ password: TEST_PASSWORD });
  const failure = connectBrowserSsh({
    relayUrl: target.relayUrl,
    username: target.username,
    password: "not-the-password",
    onHostKey: () => true,
  });
  await expect(failure).rejects.toBeInstanceOf(BrowserSshPasswordRefusedError);
  await expect(failure).rejects.toThrow(
    `refused the password for user ${target.username}`,
  );
});

// OpenSSH answers a password refused at `MaxAuthTries` with a disconnect.
passwordTest(
  "states a connection the server closes at a refused password as closed, not refused",
  async () => {
    const target = await startTarget({
      password: TEST_PASSWORD,
      extraDirectives: ["MaxAuthTries 1"],
    });
    const failure = connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      password: "not-the-password",
      onHostKey: () => true,
    });
    await expect(failure).rejects.toBeInstanceOf(
      BrowserSshSignInUnfinishedError,
    );
    await expect(failure).rejects.toMatchObject({ serverEnded: true });
    await expect(failure).rejects.toThrow(
      "The SFTP server closed the connection during the sign-in for user " +
        `${target.username}. Check the username and password`,
    );
  },
);

sshTest(
  "points a password sign-in on a server that takes only keys to the private key file choice",
  async () => {
    const target = await startTarget();
    const failure = connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      password: TEST_PASSWORD,
      onHostKey: () => true,
    });
    await expect(failure).rejects.toBeInstanceOf(
      BrowserSshPasswordNotOfferedError,
    );
    await expect(failure).rejects.toThrow(
      "Choose a private key file to sign in with instead",
    );
  },
);

sshTest.each([
  {
    directive: "KexAlgorithms diffie-hellman-group14-sha256",
    category: "KeyExchange",
    server: ["diffie-hellman-group14-sha256"],
  },
  {
    directive: "Ciphers aes128-ctr",
    category: "ClientEncryption",
    server: ["aes128-ctr"],
  },
])(
  "fails before authentication with a named error when the server offers only $directive",
  async ({ directive, category, server }) => {
    const target = await startTarget({ extraDirectives: [directive] });
    const { key } = await authorizedKey(target);
    const onHostKey = vi.fn(() => true);
    const startedAt = performance.now();
    const failure = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey,
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(performance.now() - startedAt).toBeLessThan(
      NEGOTIATION_FAILURE_BOUND_MS,
    );
    expect(failure).toBeInstanceOf(BrowserSshNoCommonAlgorithmError);
    const named = failure as BrowserSshNoCommonAlgorithmError;
    expect(named.category).toBe(category);
    expect(named.serverAlgorithms).toEqual(expect.arrayContaining(server));
    if (category === "KeyExchange")
      expect(named.clientAlgorithms).toEqual([...BROWSER_SSH_KEY_EXCHANGES]);
    expect(onHostKey).not.toHaveBeenCalled();
    expect(signatures).toBe(0);
  },
);

// The positive control for the alias: a configuration the client never builds
// offers finite-field Diffie-Hellman to a server that offers nothing else, so
// the pre-bundled library calls into `diffie-hellman`, and the stub answers.
// Matched by name: the optimizer bundles the stub, and the error class it
// imports, into the library's chunk, apart from this file's copy.
sshTest(
  "reaches the diffie-hellman stub when a finite-field exchange is negotiated",
  async () => {
    const target = await startTarget({
      extraDirectives: ["KexAlgorithms diffie-hellman-group14-sha256"],
    });
    provideBufferGlobal();
    const config = createBrowserSshConfiguration();
    config.keyExchangeAlgorithms.push(
      SshAlgorithms.keyExchange.dhGroup14Sha256,
    );
    const session = new SshClientSession(config);
    const stream = await SshRelayStream.open(target.relayUrl);
    try {
      await expect(session.connect(stream)).rejects.toMatchObject({
        name: new BrowserSshUnsupportedKeyExchangeError("").name,
        entry: "getDiffieHellman",
      });
    } finally {
      session.dispose();
      stream.dispose();
    }
  },
);
