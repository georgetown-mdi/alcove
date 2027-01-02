import net from "node:net";

import { describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import { UsageError } from "@alcove/errors/errors";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { keyTypeFromBlob } from "@alcove/file-sync/sshHostKey";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";

import {
  buildProbeConfig,
  handler as probeHostKeyHandler,
  probeDiagnosisJsonLine,
  probeHostKeyLines,
  type ProbeHostKeyDeps,
} from "../../../src/commands/probeHostKey";
import { explainPeerIdentificationFailure } from "../../../src/connection/sftpPeerIdentification";
import {
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";
import { captureProcessExit } from "../../exitCapture";

snapshotDiagnosticSinkAndLevel();

const FP = "SHA256:" + "A".repeat(43);

// An injectable probe recording the config it was handed, so a test can assert
// both the emitted line and that the minimal config held no credential.
function makeDeps(presented: PresentedHostKey): ProbeHostKeyDeps & {
  lastConfig?: SFTPConnectionConfig;
} {
  const state: { lastConfig?: SFTPConnectionConfig } = {};
  return {
    probe: (config): Promise<PresentedHostKey> => {
      state.lastConfig = config;
      return Promise.resolve(presented);
    },
    get lastConfig() {
      return state.lastConfig;
    },
  };
}

function rejectingDeps(error: unknown): ProbeHostKeyDeps {
  return { probe: () => Promise.reject(error) };
}

// A raw OpenSSH host-key blob naming `keyType`: a uint32 length prefix, the type
// bytes, then key bytes. Nothing bounds what a server puts in the type field, so
// the bytes are written here exactly as a hostile server would send them.
function hostKeyBlobNaming(keyType: string): Uint8Array {
  const type = new TextEncoder().encode(keyType);
  const blob = new Uint8Array(4 + type.length + 32);
  new DataView(blob.buffer).setUint32(0, type.length);
  blob.set(type, 4);
  return blob;
}

describe("buildProbeConfig parses the URL into a minimal connection", () => {
  test("keeps host and port, and never a credential or the URL's userinfo", () => {
    // Even a URL holding userinfo and a path yields host+port plus a fixed
    // placeholder username: no password/path is composed, and the username is a
    // placeholder ssh2 requires -- never the URL's "user", and never sent.
    const config = buildProbeConfig(
      "sftp://user:pass@sftp.example.org:2222/exchange",
      10,
    );
    expect(config.channel).toBe("sftp");
    expect(config.server.host).toBe("sftp.example.org");
    expect(config.server.port).toBe(2222);
    expect(config.server.password).toBeUndefined();
    expect(config.server.path).toBeUndefined();
    // The username is a non-empty placeholder, never the URL's userinfo.
    expect(config.server.username).toBeTypeOf("string");
    expect(config.server.username).not.toBe("user");
    expect(config.server.username?.length).toBeGreaterThan(0);
    expect(config.options?.serverConnectTimeoutMs).toBe(10_000);
  });

  test("leaves the connect timeout unset when none is given", () => {
    const config = buildProbeConfig("sftp://sftp.example.org", undefined);
    expect(config.server.host).toBe("sftp.example.org");
    expect(config.server.port).toBeUndefined();
    expect(config.options?.serverConnectTimeoutMs).toBeUndefined();
  });

  test("dials once, so --connect-timeout is the probe's whole wait", () => {
    // A re-dial would spend the operator's stated budget again, and the
    // command exposes no reconnect setting to ask for one attempt with. What
    // the value costs against a silent endpoint is measured in
    // apps/cli/test/integration/droppedEndpointDialBudget.test.ts.
    for (const timeout of [10, undefined])
      expect(
        buildProbeConfig("sftp://sftp.example.org", timeout).options
          ?.maxReconnectAttempts,
      ).toBe(0);
  });

  test("a non-sftp scheme is a UsageError (exit 64)", () => {
    expect(() => buildProbeConfig("ws://sftp.example.org", 10)).toThrow(
      UsageError,
    );
    expect(() => buildProbeConfig("file:///drop", 10)).toThrow(UsageError);
  });

  test("reads the server from a URL whose userinfo and path do not decode", () => {
    // Only the host and port are read, so an unresolved or stray-% credential
    // does not stop the probe.
    const config = buildProbeConfig(
      "sftp://us%er:50%@sftp.example.org:2222/drop%zz",
      10,
    );
    expect(config.server.host).toBe("sftp.example.org");
    expect(config.server.port).toBe(2222);
  });

  test("an unparseable URL is a UsageError", () => {
    expect(() => buildProbeConfig("not a url", 10)).toThrow(UsageError);
  });

  test("an unparseable URL's refusal does not repeat the argument", () => {
    // The port is out of range, so the URL does not parse; its password must
    // not reach stderr or a log file.
    const typed = "sftp://alice:s3cretPW@sftp.example.org:99999";
    let thrown: unknown;
    try {
      buildProbeConfig(typed, 10);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(UsageError);
    const message = (thrown as Error).message;
    expect(message).toBe("could not read the URL; expected sftp://host[:port]");
    expect(message).not.toContain("s3cretPW");
  });

  test("a host-less sftp URL is a UsageError", () => {
    expect(() => buildProbeConfig("sftp:///exchange", 10)).toThrow(UsageError);
  });
});

describe("probeHostKeyLines formats and validates the presented key", () => {
  test("--json emits exactly the snake_case machine line", async () => {
    const deps = makeDeps({ fingerprint: FP, keyType: "ssh-ed25519" });
    const result = await probeHostKeyLines(
      {
        sftpUrl: "sftp://sftp.example.org",
        connectTimeoutSeconds: 10,
        json: true,
        verbosity: 0,
      },
      deps,
    );
    expect(result.summary).toBeUndefined();
    expect(result.stdout).toBeDefined();
    expect(JSON.parse(result.stdout!)).toEqual({
      fingerprint: FP,
      key_type: "ssh-ed25519",
    });
    // The probe connection held no credential -- the verifier refuses before
    // auth -- and no URL-derived username.
    expect(deps.lastConfig?.server.password).toBeUndefined();
    expect(deps.lastConfig?.server.username).not.toBe("user");
  });

  test("the human summary names the fingerprint and key type", async () => {
    const deps = makeDeps({ fingerprint: FP, keyType: "ssh-ed25519" });
    const result = await probeHostKeyLines(
      {
        sftpUrl: "sftp://sftp.example.org",
        connectTimeoutSeconds: 10,
        json: false,
        verbosity: 0,
      },
      deps,
    );
    expect(result.stdout).toBeUndefined();
    expect(result.summary).toContain(FP);
    expect(result.summary).toContain("ssh-ed25519");
  });

  test("neither output form holds a rejected key type's bytes", async () => {
    // Both forms print whatever the probe observed, and what it observes is
    // keyTypeFromBlob's output -- so the type is taken from the real primitive
    // over a hostile blob rather than from a string chosen here. The console
    // ingests the --json line, so the placeholder is what has to reach it.
    const keyType = keyTypeFromBlob(
      hostKeyBlobNaming("ssh-\x1b[31mevil\r\nINJECTED"),
    );
    const args = {
      sftpUrl: "sftp://sftp.example.org",
      connectTimeoutSeconds: 10,
      verbosity: 0,
    };

    const json = await probeHostKeyLines(
      { ...args, json: true },
      makeDeps({ fingerprint: FP, keyType }),
    );
    const emitted = JSON.parse(json.stdout!) as { key_type: string };
    expect(emitted.key_type).toMatch(/^\(unknown:[0-9a-f]+\)$/);
    expect(json.stdout).not.toContain("INJECTED");

    const human = await probeHostKeyLines(
      { ...args, json: false },
      makeDeps({ fingerprint: FP, keyType }),
    );
    expect(human.summary).toMatch(/presented a \(unknown:[0-9a-f]+\) host key/);
    expect(human.summary).not.toContain("INJECTED");
    // The comparison step the operator acts on is untouched.
    expect(human.summary).toContain(FP);
  });

  test("both output forms hold a conforming key type verbatim", async () => {
    const keyType = keyTypeFromBlob(
      hostKeyBlobNaming("ecdsa-sha2-nistp521-cert-v01@openssh.com"),
    );
    const args = {
      sftpUrl: "sftp://sftp.example.org",
      connectTimeoutSeconds: 10,
      verbosity: 0,
    };

    const json = await probeHostKeyLines(
      { ...args, json: true },
      makeDeps({ fingerprint: FP, keyType }),
    );
    expect(JSON.parse(json.stdout!)).toEqual({
      fingerprint: FP,
      key_type: "ecdsa-sha2-nistp521-cert-v01@openssh.com",
    });

    const human = await probeHostKeyLines(
      { ...args, json: false },
      makeDeps({ fingerprint: FP, keyType }),
    );
    expect(human.summary).toContain(
      "presented a ecdsa-sha2-nistp521-cert-v01@openssh.com host key",
    );
  });

  test("a private-key marker cannot be the probed host", async () => {
    // A percent-encoded marker would decode back to its spaces; a host holding
    // whitespace is not a bare address, so the URL is refused before any dial
    // or summary line.
    const marker = "-----BEGIN OPENSSH PRIVATE KEY-----";
    await expect(
      probeHostKeyLines(
        {
          sftpUrl: `sftp://${encodeURIComponent(marker)}`,
          connectTimeoutSeconds: 10,
          json: false,
          verbosity: 0,
        },
        makeDeps({ fingerprint: FP, keyType: "ssh-ed25519" }),
      ),
    ).rejects.toBeInstanceOf(UsageError);
  });

  test("a non-canonical fingerprint is rejected before any line is produced", async () => {
    const deps = makeDeps({ fingerprint: "not-a-fingerprint", keyType: "x" });
    await expect(
      probeHostKeyLines(
        {
          sftpUrl: "sftp://sftp.example.org",
          connectTimeoutSeconds: 10,
          json: true,
          verbosity: 0,
        },
        deps,
      ),
    ).rejects.toThrow(/canonical/i);
  });

  test("exit mapping: a non-sftp URL rejects UsageError (64)", async () => {
    await expect(
      probeHostKeyLines(
        {
          sftpUrl: "ws://sftp.example.org",
          connectTimeoutSeconds: 10,
          json: true,
          verbosity: 0,
        },
        makeDeps({ fingerprint: FP, keyType: "ssh-ed25519" }),
      ),
    ).rejects.toBeInstanceOf(UsageError);
  });

  // The exit-69 path's machine form. A caller that discards this command's stderr
  // -- the console's probe driver does, since stderr can hold server-controlled
  // bytes -- would otherwise see an unreachable host where the dial in fact
  // reached a peer that answered wrongly.
  test("the diagnosis line names a non-SSH answer, its shape, and the peer's own bytes", () => {
    expect(
      JSON.parse(
        probeDiagnosisJsonLine({
          kind: "non-ssh",
          shape: "tls-alert",
          excerpt: "\u0015\u0003\u0003",
        }),
      ),
    ).toEqual({
      diagnosis: "non_ssh",
      shape: "tls-alert",
      excerpt: "\u0015\u0003\u0003",
    });
  });

  test("the diagnosis line is one line: the peer's control bytes are JSON-escaped", () => {
    const line = probeDiagnosisJsonLine({
      kind: "non-ssh",
      shape: "http",
      excerpt: "HTTP/1.1 403\r\nX: y\n",
    });
    expect(line.includes("\n")).toBe(false);
    expect(line.includes("\r")).toBe(false);
  });

  test("a peer that closed having sent nothing has no excerpt at all", () => {
    expect(
      JSON.parse(probeDiagnosisJsonLine({ kind: "closed-unanswered" })),
    ).toEqual({ diagnosis: "closed_unanswered" });
  });

  test("the success line has no diagnosis key, so the two shapes cannot collide", async () => {
    const result = await probeHostKeyLines(
      {
        sftpUrl: "sftp://sftp.example.org",
        connectTimeoutSeconds: 10,
        json: true,
        verbosity: 0,
      },
      makeDeps({ fingerprint: FP, keyType: "ssh-ed25519" }),
    );
    expect(
      Object.keys(JSON.parse(result.stdout!) as Record<string, unknown>),
    ).toEqual(["fingerprint", "key_type"]);
  });

  test("exit mapping: a transport failure rejects a plain Error (69)", async () => {
    const run = probeHostKeyLines(
      {
        sftpUrl: "sftp://sftp.example.org",
        connectTimeoutSeconds: 10,
        json: true,
        verbosity: 0,
      },
      rejectingDeps(new Error("ECONNREFUSED")),
    );
    await expect(run).rejects.toThrow(/ECONNREFUSED/);
    await expect(run).rejects.not.toBeInstanceOf(UsageError);
  });
});

// What the machine route puts ON A TERMINAL. A `--json` consumer's commonest
// reflex with a line it did not expect is to print it, so what these assert is
// the emitted LINE's own bytes rather than only that it parses back. The bytes
// are built by code point so this file stays readable ASCII.
describe("the --json lines are safe to print as they stand", () => {
  const byte = (code: number): string => String.fromCharCode(code);
  /** DEL and a C1 control: the ranges a JSON encoding leaves raw, both
   * reachable, since the peer's answer is decoded latin1 byte for byte. */
  const DEL = byte(0x7f);
  const C1_CSI = byte(0x9b);
  const PRINTABLE_ASCII_ONLY = /^[\x20-\x7e]*$/;

  const nonSshLine = (excerpt: string): string =>
    probeDiagnosisJsonLine({ kind: "non-ssh", shape: "unrecognized", excerpt });

  test("a peer answering with DEL and a C1 byte has both escaped", () => {
    const line = nonSshLine(`a${DEL}b${C1_CSI}c`);
    expect(line).toContain("\\u007f");
    expect(line).toContain("\\u009b");
    expect(line.includes(DEL)).toBe(false);
    expect(line.includes(C1_CSI)).toBe(false);
  });

  test("every byte a latin1-decoded answer can hold leaves the line printable ASCII", () => {
    const everyByte = Array.from({ length: 256 }, (_, code) => byte(code)).join(
      "",
    );
    expect(PRINTABLE_ASCII_ONLY.test(nonSshLine(everyByte))).toBe(true);
  });

  test("the success line escapes the server's key type the same way", async () => {
    const result = await probeHostKeyLines(
      {
        sftpUrl: "sftp://sftp.example.org",
        connectTimeoutSeconds: 10,
        json: true,
        verbosity: 0,
      },
      makeDeps({ fingerprint: FP, keyType: `ssh-ed25519${DEL}${C1_CSI}` }),
    );
    expect(PRINTABLE_ASCII_ONLY.test(result.stdout ?? "")).toBe(true);
    expect(result.stdout).toContain("\\u007f");
  });

  test("the line keeps its keys and its value types", () => {
    const parsed = JSON.parse(nonSshLine(`a${DEL}`)) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(["diagnosis", "shape", "excerpt"]);
    expect(typeof parsed["excerpt"]).toBe("string");
    expect(
      Object.keys(
        JSON.parse(
          probeDiagnosisJsonLine({ kind: "closed-unanswered" }),
        ) as Record<string, unknown>,
      ),
    ).toEqual(["diagnosis"]);
  });

  // The escapes are the JSON encoding's own, so a consumer parses back the
  // peer's bytes unchanged and escapes them ONCE at its own display sink. Held
  // as a check because the console's re-validation sits downstream: escaping
  // rather than encoding here would arrive there as text its own pass escapes a
  // second time.
  test("the parsed excerpt is the peer's own bytes, so a consumer escapes once", () => {
    const excerpt = `a${DEL}b${C1_CSI}c`;
    const parsed = JSON.parse(nonSshLine(excerpt)) as { excerpt: string };
    expect(parsed.excerpt).toBe(excerpt);
    expect(sanitizeForDisplay(parsed.excerpt)).toBe("a\\x7fb\\x9bc");
  });
});

// A peer that answers the port with PEM-shaped bytes reaches both routes with
// its private-key material already stripped: the strip runs where the excerpt
// is produced, ahead of the bound that clips it (driven in
// test/unit/connection/sftpPeerIdentification.test.ts, and from the wire through to this
// line in test/integration/backendAgnostic/hostKeyProbePeerIdentification.test.ts).
// This checks that neither route treats those bytes a second time.
describe("both routes hold the producer's excerpt as it stands", () => {
  const PRODUCED_EXCERPT = "HTTP/1.0 200 OK\r\n\r\n[redacted private key]";

  test("the machine route emits it byte for byte", () => {
    const parsed = JSON.parse(
      probeDiagnosisJsonLine({
        kind: "non-ssh",
        shape: "http",
        excerpt: PRODUCED_EXCERPT,
      }),
    ) as { excerpt: string };
    expect(parsed.excerpt).toBe(PRODUCED_EXCERPT);
  });

  test("the human route holds the same bytes, escaped once at its sink", () => {
    const rendered = sanitizeErrorForDisplay(
      explainPeerIdentificationFailure(
        new Error("Connection lost before handshake"),
        { kind: "non-ssh", shape: "http", excerpt: PRODUCED_EXCERPT },
        { host: "sftp.example.org", port: 22 },
      ),
    );
    expect(rendered).toContain(
      `first bytes the peer sent; PEM private-key blocks replaced: ${sanitizeForDisplay(PRODUCED_EXCERPT)}`,
    );
  });
});

const SSH_MSG_DISCONNECT = 1;
const SSH_MSG_KEXINIT = 20;

const uint32 = (value: number): Buffer => {
  const encoded = Buffer.alloc(4);
  encoded.writeUInt32BE(value);
  return encoded;
};

const sshString = (text: string): Buffer =>
  Buffer.concat([uint32(Buffer.byteLength(text)), Buffer.from(text)]);

/** An unencrypted SSH binary packet (RFC 4253 6). */
function sshPacket(payload: Buffer): Buffer {
  const block = 8 - ((payload.length + 5) % 8);
  const padding = Buffer.alloc(block < 4 ? block + 8 : block);
  return Buffer.concat([
    uint32(payload.length + padding.length + 1),
    Buffer.from([padding.length]),
    payload,
    padding,
  ]);
}

/** The SSH_MSG_KEXINIT of a server with these two lists and otherwise
 * algorithms ssh2 offers. Written here so that the host key type can be one
 * ssh2 does not have. */
const kexinit = (kex: string, hostKeyType: string): Buffer =>
  Buffer.concat([
    Buffer.from([SSH_MSG_KEXINIT]),
    Buffer.alloc(16),
    ...[
      kex,
      hostKeyType,
      "aes128-ctr",
      "aes128-ctr",
      "hmac-sha2-256",
      "hmac-sha2-256",
      "none",
      "none",
      "",
      "",
    ].map(sshString),
    Buffer.from([0]),
    uint32(0),
  ]);

const disconnect = (description: string): Buffer =>
  Buffer.concat([
    Buffer.from([SSH_MSG_DISCONNECT]),
    uint32(3),
    sshString(description),
    sshString(""),
  ]);

/** Run the whole command, real SSH library included, against a server that
 * identifies itself and answers with `payload`. */
async function probeServerAnswering(
  payload: Buffer,
  json: boolean,
): Promise<{ stdout: unknown[][]; stderr: string }> {
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.write("SSH-2.0-test\r\n");
    socket.once("data", () => socket.write(sshPacket(payload)));
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as net.AddressInfo;
  const stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  const stdio = captureStdio();
  const exit = captureProcessExit();
  try {
    await expect(
      probeHostKeyHandler({
        _: [],
        $0: "alcove",
        "sftp-url": `sftp://127.0.0.1:${port}`,
        "connect-timeout": "5s",
        "log-level": "info",
        json,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:69");
    return {
      stdout: [...stdout.mock.calls],
      stderr: stdio.stderrWrites.join(""),
    };
  } finally {
    stdio.restore();
    exit.mockRestore();
    stdout.mockRestore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("a server that shares no algorithm with Alcove", () => {
  const SHARED_KEX = "ecdh-sha2-nistp256";
  const SHARED_HOST_KEY_TYPE = "ecdsa-sha2-nistp256";
  const HOST_KEY_STEP =
    "Ask the server's administrator to add an ECDSA or RSA host key.";

  test.each([
    {
      value: "no_shared_key_exchange",
      answer: kexinit("diffie-hellman-group1-sha1", SHARED_HOST_KEY_TYPE),
    },
    {
      value: "no_shared_host_key_type",
      answer: kexinit(SHARED_KEX, "ssh-ed448"),
    },
  ])(
    "--json prints $value alone on stdout and exits 69",
    async ({ value, answer }) => {
      const { stdout } = await probeServerAnswering(answer, true);
      expect(stdout).toEqual([[`{"diagnosis":"${value}"}`]]);
    },
  );

  test("without --json, no shared host key type ends with what to ask for", async () => {
    const { stdout, stderr } = await probeServerAnswering(
      kexinit(SHARED_KEX, "ssh-ed448"),
      false,
    );
    expect(stdout).toEqual([]);
    expect(stderr).toContain("no matching host key format");
    expect(stderr.trimEnd().endsWith(`\n${HOST_KEY_STEP}`)).toBe(true);
  });

  test("without --json, no shared key exchange ends with what to ask for", async () => {
    const { stdout, stderr } = await probeServerAnswering(
      kexinit("diffie-hellman-group1-sha1", SHARED_HOST_KEY_TYPE),
      false,
    );
    expect(stdout).toEqual([]);
    expect(stderr).toContain("no matching key exchange algorithm");
    expect(
      stderr
        .trimEnd()
        .endsWith(
          "\nAsk the server's administrator to enable ecdh-sha2-nistp256 or " +
            "diffie-hellman-group14-sha256.",
        ),
    ).toBe(true);
  });

  test("a server that writes the library's words chooses the value and no text", async () => {
    const { stdout } = await probeServerAnswering(
      disconnect("no matching host key format -- SERVER TEXT"),
      true,
    );
    expect(stdout).toEqual([['{"diagnosis":"no_shared_host_key_type"}']]);
  });

  test("any other failure after the server answered prints no line", async () => {
    const { stdout } = await probeServerAnswering(
      disconnect("SERVER TEXT"),
      true,
    );
    expect(stdout).toEqual([]);
  });
});

describe("--connect-timeout is capped", () => {
  test("a value above 2147483s is refused with exit 64 naming the flag and the maximum", async () => {
    const stdio = captureStdio();
    const exit = captureProcessExit();
    try {
      await expect(
        probeHostKeyHandler({
          _: [],
          $0: "alcove",
          "sftp-url": "sftp://sftp.example.org",
          "connect-timeout": "2147484s",
          "log-level": "info",
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
      expect(exit).toHaveBeenCalledWith(64);
      expect(stdio.stderrWrites.join("")).toContain(
        "--connect-timeout must not exceed 2147483s (about 24 days); got 2147484s",
      );
    } finally {
      stdio.restore();
      exit.mockRestore();
    }
  });
});
