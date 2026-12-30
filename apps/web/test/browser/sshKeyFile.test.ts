/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { commands } from "vitest/browser";

import { BrowserSftpTransport } from "@psi/transport/browserSsh/browserSftpTransport";
import { connectBrowserSsh } from "@psi/transport/browserSsh/browserSshClient";
import { readSshKeyFile } from "@psi/transport/browserSsh/sshKeyFile";

import {
  SshClientSession,
  SshProtocolExtensionNames,
} from "@psi/transport/browserSsh/sshLibrary";
import { BrowserSshAuthenticationRefusedError } from "@psi/transport/browserSsh/browserSshErrors";

import { READABLE_KEY_FILES, refusedKeyFiles } from "../sshKeyFileCases";
import { KEY_FILE_PASSPHRASE } from "../sshKeyFilePassphrase";

import type { SshKeyFile, SshKeyFileSpec } from "../devServer/sshKeyFiles";
import type {
  SshTarget,
  SshTargetOptions,
} from "../devServer/sshTargetCommands";
import type { KeyFileKeyPair } from "@psi/transport/browserSsh/keyFileKeyPair";

/**
 * A person's own key file read in Chromium, its bcrypt derivation in the real
 * worker, and signing in with it to a real OpenSSH sshd through the SFTP relay
 * (test/devServer/sshTargetCommands.ts). The formats and refusals in full are
 * in test/unit/psi/browserSsh/sshKeyFile.test.ts.
 */

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    sshTargetAvailable: () => Promise<boolean>;
    startSshTarget: (options: SshTargetOptions) => Promise<SshTarget>;
    authorizeSshKey: (id: number, line: string) => Promise<void>;
    sshKeyFileToolsAvailable: () => Promise<boolean>;
    makeSshKeyFile: (spec: SshKeyFileSpec) => Promise<SshKeyFile>;
    stopSshTarget: (id: number) => Promise<void>;
  }
}

// Without an sshd these skip, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names it, failing the run in CI.
const sshTest = test.skipIf(!(await commands.sshTargetAvailable()));

const keyFileTest = test.skipIf(!(await commands.sshKeyFileToolsAvailable()));

const cleanups: Array<() => Promise<void>> = [];
let signatures: number;
/** The hash of each RSA signature. */
let rsaHashes: Array<string>;

beforeEach(() => {
  signatures = 0;
  rsaHashes = [];
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "sign").mockImplementation((...args) => {
    signatures += 1;
    const { name, hash } = args[1].algorithm as RsaHashedKeyAlgorithm;
    if (name === "RSASSA-PKCS1-v1_5") rsaHashes.push(hash.name);
    return sign(...args);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startTarget(
  extraDirectives: ReadonlyArray<string> = [],
): Promise<SshTarget> {
  const target = await commands.startSshTarget({
    origin: location.origin,
    extraDirectives,
  });
  cleanups.push(() => commands.stopSshTarget(target.id));
  return target;
}

/** The key of a new file of `spec`, authorized on `target`. */
async function authorizedFileKey(
  target: SshTarget,
  spec: SshKeyFileSpec,
): Promise<KeyFileKeyPair> {
  const file = await commands.makeSshKeyFile(spec);
  await commands.authorizeSshKey(target.id, file.publicLine);
  return await readSshKeyFile(new Blob([file.text]), {
    passphrase: KEY_FILE_PASSPHRASE,
  });
}

sshTest.for([
  "ed25519",
  "rsa",
  "ecdsa-p256",
  "ecdsa-p384",
  "ecdsa-p521",
] as const)(
  "signs in with an encrypted %s key file, whose key cannot be exported",
  async (kind) => {
    const target = await startTarget();
    const key = await authorizedFileKey(target, { kind, encrypted: true });
    for (const format of ["pkcs8", "jwk"] as const)
      await expect(
        crypto.subtle.exportKey(format, key.privateKey),
      ).rejects.toMatchObject({ name: "InvalidAccessError" });
    const session = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey: () => true,
    });
    await session.close();
    expect(signatures).toBe(1);
  },
);

/** Sign in with a new RSA key file to an sshd that takes only `algorithm`, and
 * give the error where it is refused. */
async function rsaSignIn(algorithm: string): Promise<unknown> {
  const target = await startTarget([`PubkeyAcceptedAlgorithms ${algorithm}`]);
  const key = await authorizedFileKey(target, { kind: "rsa" });
  try {
    const session = await connectBrowserSsh({
      relayUrl: target.relayUrl,
      username: target.username,
      key,
      onHostKey: () => true,
    });
    await session.close();
    return undefined;
  } catch (error) {
    return error;
  }
}

sshTest("signs in to an sshd that takes only rsa-sha2-512", async () => {
  expect(await rsaSignIn("rsa-sha2-512")).toBeUndefined();
  expect(rsaHashes).toEqual(["SHA-512"]);
});

sshTest(
  "signs in to an sshd that takes only rsa-sha2-256, where its list says so",
  async () => {
    const session = Object.getPrototypeOf(
      SshClientSession.prototype,
    ) as SshClientSession;
    vi.spyOn(session, "protocolExtensions", "get").mockReturnValue(
      new Map([
        [
          SshProtocolExtensionNames.serverSignatureAlgorithms,
          "ssh-ed25519,rsa-sha2-256",
        ],
      ]),
    );
    expect(await rsaSignIn("rsa-sha2-256")).toBeUndefined();
    expect(rsaHashes).toEqual(["SHA-256"]);
  },
);

// OpenSSH 9.2 lists every algorithm it knows, whatever PubkeyAcceptedAlgorithms
// states, so the client cannot tell that it takes rsa-sha2-256 alone.
sshTest(
  "tries an sshd that takes only rsa-sha2-256 once, and names the algorithm where it is refused",
  async () => {
    const error = await rsaSignIn("rsa-sha2-256");
    expect(signatures).toBe(1);
    if (rsaHashes[0] === "SHA-256") {
      expect(error).toBeUndefined();
      return;
    }
    expect(error).toBeInstanceOf(BrowserSshAuthenticationRefusedError);
    expect((error as Error).message).toContain("rsa-sha2-512");
  },
);

sshTest(
  "signs nothing before the server's key is confirmed, on the first connect and on each retry",
  async () => {
    const target = await startTarget();
    const key = await authorizedFileKey(target, { kind: "ed25519" });
    const transport = new BrowserSftpTransport({
      relayUrl: target.relayUrl,
      key,
    });
    cleanups.push(() => transport.end());
    /** Dial, answer the host-key check, and count the signatures at it. */
    const dial = async (accepted: boolean) => {
      let atHostKey: number | undefined;
      const outcome = await transport
        .connect({
          username: target.username,
          hostVerifier: (_blob: Uint8Array, verdict: (ok: boolean) => void) => {
            // Long enough for a client that did not wait to have signed.
            setTimeout(() => {
              atHostKey = signatures;
              verdict(accepted);
            }, 300);
          },
        })
        .then(
          () => "signed in",
          () => "refused",
        );
      return { outcome, atHostKey, after: signatures };
    };
    expect(await dial(false)).toEqual({
      outcome: "refused",
      atHostKey: 0,
      after: 0,
    });
    expect(await dial(false)).toEqual({
      outcome: "refused",
      atHostKey: 0,
      after: 0,
    });
    expect(await dial(true)).toEqual({
      outcome: "signed in",
      atHostKey: 0,
      after: 1,
    });
  },
);

keyFileTest(
  "an abort ends the worker deriving the key and rejects with its reason",
  async () => {
    const { text } = await commands.makeSshKeyFile({
      kind: "ed25519",
      encrypted: true,
      keygen: ["-a", "200"],
    });
    const controller = new AbortController();
    const reason = new Error("stopped");
    const post = vi.spyOn(Worker.prototype, "postMessage");
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    const read = readSshKeyFile(new Blob([text]), {
      passphrase: KEY_FILE_PASSPHRASE,
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    expect(terminate).not.toHaveBeenCalled();
    controller.abort(reason);
    await expect(read).rejects.toBe(reason);
    expect(terminate).toHaveBeenCalledOnce();
    // The passphrase went to the worker, and no copy stayed in that buffer.
    const [request] = post.mock.calls[0] as [{ passphrase: Uint8Array }];
    expect(request.passphrase).toHaveLength(0);
  },
);

// Node's WebCrypto takes keys Chromium's refuses, AES-192 among them.
keyFileTest(
  "this browser reads each format, cipher and derivation",
  { timeout: 60_000 },
  async () => {
    const wrong: Array<unknown> = [];
    for (const [name, spec] of READABLE_KEY_FILES) {
      const file = await commands.makeSshKeyFile(spec);
      const read = await readSshKeyFile(new Blob([file.text]), {
        passphrase: KEY_FILE_PASSPHRASE,
      }).then(
        (key) => btoa(String.fromCharCode(...key.publicKeyBlob)),
        (error: unknown) => String(error),
      );
      if (read !== file.publicLine.split(" ")[1]) wrong.push([name, read]);
    }
    expect(wrong).toEqual([]);
  },
);

/** Every place a page could write or send data to, watched. The worker's own
 * script, which the browser fetches from the page's origin, is not one. */
function watchedOutlets() {
  return {
    storage: vi.spyOn(Storage.prototype, "setItem"),
    indexedDb: vi.spyOn(IDBFactory.prototype, "open"),
    cache: vi.spyOn(CacheStorage.prototype, "open"),
    pushState: vi.spyOn(history, "pushState"),
    replaceState: vi.spyOn(history, "replaceState"),
    fetch: vi.spyOn(globalThis, "fetch"),
    xhr: vi.spyOn(XMLHttpRequest.prototype, "send"),
    beacon: vi.spyOn(Navigator.prototype, "sendBeacon"),
    socket: vi.spyOn(WebSocket.prototype, "send"),
    log: vi.spyOn(console, "log"),
    info: vi.spyOn(console, "info"),
    debug: vi.spyOn(console, "debug"),
    warn: vi.spyOn(console, "warn"),
    error: vi.spyOn(console, "error"),
  };
}

keyFileTest(
  "a read writes, logs and sends nothing of the file, and a refusal's error has nothing of the file or passphrase",
  async () => {
    const good = await commands.makeSshKeyFile({
      kind: "ecdsa-p256",
      encrypted: true,
    });
    const refused = await refusedKeyFiles((spec) =>
      commands.makeSshKeyFile(spec),
    );
    const place = { url: location.href, cookies: document.cookie };
    const read = async (text: string, passphrase?: string) => {
      const outlets = watchedOutlets();
      const outcome = await readSshKeyFile(
        new Blob([text]),
        passphrase === undefined ? {} : { passphrase },
      ).catch((error: unknown) => error);
      const used = Object.entries(outlets)
        .filter(([, outlet]) => outlet.mock.calls.length > 0)
        .map(([name]) => name);
      for (const outlet of Object.values(outlets)) outlet.mockRestore();
      expect(used).toEqual([]);
      expect({ url: location.href, cookies: document.cookie }).toEqual(place);
      return outcome;
    };

    expect(await read(good.text, KEY_FILE_PASSPHRASE)).toMatchObject({
      kind: "ecdsa-p256",
    });
    for (const [refusal, { text, passphrase }] of Object.entries(refused)) {
      const error = await read(text, passphrase);
      expect(error).toMatchObject({ name: "BrowserSshKeyFileError", refusal });
      const { message, stack, cause } = error as Error;
      if (refusal === "not-imported")
        expect(cause).toMatchObject({ name: "DataError" });
      else expect(cause).toBeUndefined();
      const said = `${message} ${stack} ${String(cause)} ${JSON.stringify(error)}`;
      if (passphrase !== undefined) expect(said).not.toContain(passphrase);
      const characters = text.replace(/-----[^-]+-----|\s/g, "");
      for (let at = 0; at + 12 <= characters.length; at += 1)
        if (said.includes(characters.slice(at, at + 12)))
          throw new Error(`the ${refusal} error quotes the file`);
    }
  },
);
