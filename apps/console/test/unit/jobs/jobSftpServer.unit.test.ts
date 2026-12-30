import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { JobApiConfigError } from "@jobs/gate";
import { validateAuthoredSftpServer } from "@jobs/sftpServer";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { TEST_HOST_KEY_FINGERPRINT } from "../../utils/jobFixtures";
import { stubPlatform } from "../../utils/stubPlatform";

// validateAuthoredSftpServer is the gate between an operator's in-console
// authoring request and the connection block the console later composes into
// CLI configs. These pin its strictness: only the allowlisted fields, an @path
// credential that resolves, only literal canonical fingerprints, the library's
// cross-field refines.

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

afterEach(() => {
  vi.restoreAllMocks();
  removeScratchDirs();
});

/** Write a secret file the @path references can point at, returning its path. */
function writeSecretFile(dir: string): string {
  const filePath = path.join(dir, "server-password");
  fs.writeFileSync(filePath, "not-read-by-validation\n");
  return filePath;
}

describe("validateAuthoredSftpServer (request-sourced authoring path)", () => {
  /** A minimal valid authoring body with a file-reference password credential. */
  function authoredBody(
    overrides: Record<string, unknown> = {},
    credential?: unknown,
  ) {
    return {
      host: "sftp.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: credential ?? {
        kind: "ref",
        ref: "@PLACEHOLDER",
        credType: "password",
      },
      ...overrides,
    };
  }

  test("validates a file-reference credential through the shared chain", () => {
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    const dataRoot = path.join(dir, "data-root");
    const { entry, credentialWarnings } = validateAuthoredSftpServer(
      authoredBody(
        { port: 2222, username: "linkage", path: "/exchange" },
        { kind: "ref", ref: `@${secretPath}`, credType: "password" },
      ),
      dataRoot,
      [],
    );
    expect(entry.host).toBe("sftp.partner.example");
    expect(entry.port).toBe(2222);
    expect(entry.username).toBe("linkage");
    expect(entry.path).toBe("/exchange");
    expect(entry.password).toBe(`@${secretPath}`);
    expect(entry.privateKey).toBeUndefined();
    expect(entry.hostKeyFingerprint).toBe(TEST_HOST_KEY_FINGERPRINT);
    // A credential safely outside the excluded dirs raises no warning.
    expect(credentialWarnings).toEqual([]);
  });

  test("credType private_key maps the ref to the privateKey field", () => {
    const dir = scratchDir("sftp-server");
    const keyPath = writeSecretFile(dir);
    const dataRoot = path.join(dir, "data-root");
    const { entry } = validateAuthoredSftpServer(
      authoredBody(
        {},
        { kind: "ref", ref: `@${keyPath}`, credType: "private_key" },
      ),
      dataRoot,
      [],
    );
    expect(entry.privateKey).toBe(`@${keyPath}`);
    expect(entry.password).toBeUndefined();
  });

  test("a credential.kind other than ref is refused with a clear message", () => {
    const dir = scratchDir("sftp-server");
    expect(() =>
      validateAuthoredSftpServer(
        authoredBody(
          {},
          { kind: "inline", ref: "hunter2", credType: "password" },
        ),
        path.join(dir, "data-root"),
        [],
      ),
    ).toThrowError(
      expect.objectContaining({
        name: "JobApiConfigError",
        message: expect.stringContaining('kind must be "ref"') as string,
      }) as Error,
    );
  });

  test("a host with userinfo, a scheme/path, or whitespace is rejected", () => {
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    const dataRoot = path.join(dir, "data-root");
    for (const host of ["sftp://user:pw@evil", "user:pw@evil", "sftp .evil"]) {
      let caught: Error | null = null;
      try {
        validateAuthoredSftpServer(
          authoredBody(
            { host },
            { kind: "ref", ref: `@${secretPath}`, credType: "password" },
          ),
          dataRoot,
          [],
        );
      } catch (error) {
        caught = error as Error;
      }
      expect(caught).toBeInstanceOf(JobApiConfigError);
      expect(caught?.message).toContain("server.host");
      // The rejection names the field, never the smuggled value.
      expect(caught?.message).not.toContain(host);
    }
  });

  test("a bare hostname, an IPv4, and a bracketed IPv6 host are accepted", () => {
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    const dataRoot = path.join(dir, "data-root");
    for (const host of ["sftp.partner.example", "10.0.0.5", "[2001:db8::1]"]) {
      const { entry } = validateAuthoredSftpServer(
        authoredBody(
          { host },
          { kind: "ref", ref: `@${secretPath}`, credType: "password" },
        ),
        dataRoot,
        [],
      );
      expect(entry.host).toBe(host);
    }
  });

  test("an unknown top-level field is rejected (strict body)", () => {
    const dir = scratchDir("sftp-server");
    expect(() =>
      validateAuthoredSftpServer(
        authoredBody({ remote: "prod_east" }),
        path.join(dir, "data-root"),
        [],
      ),
    ).toThrow(JobApiConfigError);
  });

  test("a missing fingerprint is rejected", () => {
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    expect(() =>
      validateAuthoredSftpServer(
        {
          host: "sftp.partner.example",
          credential: {
            kind: "ref",
            ref: `@${secretPath}`,
            credType: "password",
          },
        },
        path.join(dir, "data-root"),
        [],
      ),
    ).toThrow(JobApiConfigError);
  });

  test("an @-file fingerprint is rejected (literal pin required)", () => {
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    expect(() =>
      validateAuthoredSftpServer(
        authoredBody(
          { hostKeyFingerprint: "@/etc/alcove/fingerprint" },
          { kind: "ref", ref: `@${secretPath}`, credType: "password" },
        ),
        path.join(dir, "data-root"),
        [],
      ),
    ).toThrowError(
      expect.objectContaining({
        name: "JobApiConfigError",
        message: expect.stringContaining("literal") as string,
      }) as Error,
    );
  });

  test("a malformed fingerprint is rejected", () => {
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    expect(() =>
      validateAuthoredSftpServer(
        authoredBody(
          { hostKeyFingerprint: "SHA256:not-canonical" },
          { kind: "ref", ref: `@${secretPath}`, credType: "password" },
        ),
        path.join(dir, "data-root"),
        [],
      ),
    ).toThrow(JobApiConfigError);
  });

  test("a relative @path credential is rejected", () => {
    const dir = scratchDir("sftp-server");
    expect(() =>
      validateAuthoredSftpServer(
        authoredBody(
          {},
          { kind: "ref", ref: "@secrets/pw", credType: "password" },
        ),
        path.join(dir, "data-root"),
        [],
      ),
    ).toThrowError(
      expect.objectContaining({
        name: "JobApiConfigError",
        message: expect.stringContaining("absolute") as string,
      }) as Error,
    );
  });

  test("a credential ref to a missing file is rejected without echoing it", () => {
    const dir = scratchDir("sftp-server");
    const missing = path.join(dir, "never-created", "pw");
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        authoredBody(
          {},
          { kind: "ref", ref: `@${missing}`, credType: "password" },
        ),
        path.join(dir, "data-root"),
        [],
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).toContain("password file reference");
    expect(caught?.message).not.toContain(missing);
  });

  test("a credential ref under the data root warns without echoing it", () => {
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    const ref = path.join(dataRoot, "planted", "pw");
    fs.mkdirSync(path.dirname(ref), { recursive: true });
    fs.writeFileSync(ref, "x");
    const { entry, credentialWarnings } = validateAuthoredSftpServer(
      authoredBody({}, { kind: "ref", ref: `@${ref}`, credType: "password" }),
      dataRoot,
      [],
    );
    // Accepted (the connection is authored), with a single non-blocking warning
    // that names the field and the directory only, never the reference.
    expect(entry.password).toBe(`@${ref}`);
    expect(credentialWarnings).toHaveLength(1);
    expect(credentialWarnings[0]).toContain("password");
    expect(credentialWarnings[0]).toContain("inside your folder");
    expect(credentialWarnings[0]).not.toContain(ref);
  });

  test("a credential ref under a distinct rendezvous dir warns", () => {
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    const rendezvousDir = path.join(dir, "rendezvous");
    fs.mkdirSync(path.join(rendezvousDir, "planted"), { recursive: true });
    const ref = path.join(rendezvousDir, "planted", "pw");
    fs.writeFileSync(ref, "x");
    const { credentialWarnings } = validateAuthoredSftpServer(
      authoredBody({}, { kind: "ref", ref: `@${ref}`, credType: "password" }),
      dataRoot,
      [rendezvousDir],
    );
    expect(credentialWarnings).toHaveLength(1);
    expect(credentialWarnings[0]).toContain("inside the shared folder");
    expect(credentialWarnings[0]).not.toContain(ref);
  });

  test("a credential ref under the OUTBOUND leg of a split pair warns too", () => {
    // The outbound mount is as partner-synced as the inbound one -- the party
    // writes into it and the partner's sync tool reads it -- so a leg that reached
    // the exclusion list only through the first would leave a credential
    // referenced out of the second unremarked.
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    const inbound = path.join(dir, "from-partner");
    const outbound = path.join(dir, "to-partner");
    fs.mkdirSync(path.join(outbound, "planted"), { recursive: true });
    const ref = path.join(outbound, "planted", "pw");
    fs.writeFileSync(ref, "x");
    const { credentialWarnings } = validateAuthoredSftpServer(
      authoredBody({}, { kind: "ref", ref: `@${ref}`, credType: "password" }),
      dataRoot,
      [inbound, outbound],
    );
    expect(credentialWarnings).toHaveLength(1);
    expect(credentialWarnings[0]).toContain("inside the shared folder");
    expect(credentialWarnings[0]).not.toContain(ref);
  });

  test("a symlink that resolves back under the data root warns", () => {
    // The ref path is lexically OUTSIDE the data root, but a symlink in the chain
    // resolves back inside it -- the realpath arm must still catch it and warn, so
    // this pins that arm against a future refactor dropping it.
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    fs.mkdirSync(path.join(dataRoot, "planted"), { recursive: true });
    const real = path.join(dataRoot, "planted", "pw");
    fs.writeFileSync(real, "x");
    const link = path.join(dir, "cred-link");
    fs.symlinkSync(real, link);
    const { entry, credentialWarnings } = validateAuthoredSftpServer(
      authoredBody({}, { kind: "ref", ref: `@${link}`, credType: "password" }),
      dataRoot,
      [],
    );
    // Lexically outside, so only the realpath arm catches it -- and it warns.
    expect(entry.password).toBe(`@${link}`);
    expect(credentialWarnings).toHaveLength(1);
    expect(credentialWarnings[0]).toContain("inside your folder");
    expect(credentialWarnings[0]).not.toContain(link);
  });

  test("an encrypted-key passphrase inside the data root warns, not blocks", () => {
    // The single-mount encrypted-key case: the private key lives outside, but its
    // passphrase file is in the one mounted folder. It warns, not rejects.
    const dir = scratchDir("sftp-server");
    const keyPath = writeSecretFile(dir);
    const dataRoot = path.join(dir, "data-root");
    const passphrase = path.join(dataRoot, "passphrase");
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(passphrase, "x");
    const { entry, credentialWarnings } = validateAuthoredSftpServer(
      authoredBody(
        { privateKeyPassphrase: { kind: "ref", ref: `@${passphrase}` } },
        { kind: "ref", ref: `@${keyPath}`, credType: "private_key" },
      ),
      dataRoot,
      [],
    );
    expect(entry.privateKeyPassphrase).toBe(`@${passphrase}`);
    expect(credentialWarnings).toHaveLength(1);
    expect(credentialWarnings[0]).toContain("private key passphrase");
    expect(credentialWarnings[0]).not.toContain(passphrase);
  });

  test("an inline (non-@) credential ref is rejected", () => {
    const dir = scratchDir("sftp-server");
    expect(() =>
      validateAuthoredSftpServer(
        authoredBody({}, { kind: "ref", ref: "hunter2", credType: "password" }),
        path.join(dir, "data-root"),
        [],
      ),
    ).toThrow(JobApiConfigError);
  });

  test("a split remote directory is admitted as the inbound/outbound pair", () => {
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    const { entry } = validateAuthoredSftpServer(
      authoredBody(
        { inboundPath: "/exchange/in", outboundPath: "/exchange/out" },
        { kind: "ref", ref: `@${secretPath}`, credType: "password" },
      ),
      path.join(dir, "data-root"),
      [],
    );
    expect(entry.inboundPath).toBe("/exchange/in");
    expect(entry.outboundPath).toBe("/exchange/out");
    expect(entry.path).toBeUndefined();
  });

  test("the split's retain precondition is NOT applied at authoring time", () => {
    // Retain mode is a rule over the exchange's tuning options, which the
    // connection does not have and this endpoint cannot know. Enforcing it here
    // would make every split connection unauthorable; it is enforced where the
    // two meet (the console's form, the config compose, the CLI's own guard).
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    expect(() =>
      validateAuthoredSftpServer(
        authoredBody(
          { inboundPath: "/exchange/in", outboundPath: "/exchange/out" },
          { kind: "ref", ref: `@${secretPath}`, credType: "password" },
        ),
        path.join(dir, "data-root"),
        [],
      ),
    ).not.toThrow();
  });

  test("the library's directory-mode rules decide the pair, and reject each bad shape", () => {
    const dir = scratchDir("sftp-server");
    const secretPath = writeSecretFile(dir);
    const credential = {
      kind: "ref",
      ref: `@${secretPath}`,
      credType: "password",
    };
    const rejected = [
      // A shared path alongside the pair: reconciled by nobody, refused here.
      {
        path: "/exchange",
        inboundPath: "/exchange/in",
        outboundPath: "/exchange/out",
      },
      // Half a pair.
      { inboundPath: "/exchange/in" },
      { outboundPath: "/exchange/out" },
      // Two directories that resolve to the same one.
      { inboundPath: "/exchange/in", outboundPath: "/exchange/in/" },
      { inboundPath: "/exchange/in", outboundPath: "/exchange/./in" },
    ];
    for (const overrides of rejected)
      expect(() =>
        validateAuthoredSftpServer(
          authoredBody(overrides, credential),
          path.join(dir, "data-root"),
          [],
        ),
      ).toThrow(JobApiConfigError);
  });

  test("the library's cross-field refine (keyboard_interactive needs password) holds", () => {
    const dir = scratchDir("sftp-server");
    const keyPath = writeSecretFile(dir);
    expect(() =>
      validateAuthoredSftpServer(
        authoredBody(
          { keyboardInteractive: true },
          { kind: "ref", ref: `@${keyPath}`, credType: "private_key" },
        ),
        path.join(dir, "data-root"),
        [],
      ),
    ).toThrow(JobApiConfigError);
  });
});

describe("validateAuthoredSftpServer mountRef credential path", () => {
  /** A secrets mount holding a loose credential file and a nested dotfile key. */
  function secretsMount(): string {
    const dir = scratchDir("sftp-server");
    fs.writeFileSync(path.join(dir, "partner-password"), "s3cret\n");
    fs.mkdirSync(path.join(dir, ".ssh"));
    fs.writeFileSync(path.join(dir, ".ssh", "id_ed25519"), "PRIVATE\n");
    return dir;
  }

  function mountBody(
    subPath: Array<string>,
    credType: "password" | "private_key" = "password",
  ) {
    return {
      host: "sftp.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "mountRef", mount: "secrets", subPath, credType },
    };
  }

  test("resolves a picked file to an @path and validates it", () => {
    const dir = scratchDir("sftp-server");
    const secretsDir = secretsMount();
    const { entry } = validateAuthoredSftpServer(
      mountBody(["partner-password"]),
      path.join(dir, "data-root"),
      [],
      secretsDir,
    );
    expect(entry.password).toBe(
      `@${fs.realpathSync(path.join(secretsDir, "partner-password"))}`,
    );
  });

  test("resolves a nested dotfile key for a private_key credential", () => {
    const dir = scratchDir("sftp-server");
    const secretsDir = secretsMount();
    const { entry } = validateAuthoredSftpServer(
      mountBody([".ssh", "id_ed25519"], "private_key"),
      path.join(dir, "data-root"),
      [],
      secretsDir,
    );
    expect(entry.privateKey).toBe(
      `@${fs.realpathSync(path.join(secretsDir, ".ssh", "id_ed25519"))}`,
    );
    expect(entry.password).toBeUndefined();
  });

  test("a subPath that escapes the mount is refused, no path echoed", () => {
    const dir = scratchDir("sftp-server");
    const secretsDir = secretsMount();
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        mountBody([".."]),
        path.join(dir, "data-root"),
        [],
        secretsDir,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).toContain("password file you chose");
    expect(caught?.message).not.toContain(secretsDir);
  });

  test("a subPath naming no regular file is refused", () => {
    const dir = scratchDir("sftp-server");
    const secretsDir = secretsMount();
    expect(() =>
      validateAuthoredSftpServer(
        mountBody(["absent"]),
        path.join(dir, "data-root"),
        [],
        secretsDir,
      ),
    ).toThrow(JobApiConfigError);
  });

  test("a directory subPath is not a credential file", () => {
    const dir = scratchDir("sftp-server");
    const secretsDir = secretsMount();
    expect(() =>
      validateAuthoredSftpServer(
        mountBody([".ssh"]),
        path.join(dir, "data-root"),
        [],
        secretsDir,
      ),
    ).toThrow(JobApiConfigError);
  });

  test("an unset secrets mount refuses a mountRef, naming the field", () => {
    const dir = scratchDir("sftp-server");
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        mountBody(["partner-password"]),
        path.join(dir, "data-root"),
        [],
        undefined,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).toBe(
      "connection.credential names the secrets folder, which this console " +
        "does not have. Choose the file again.",
    );
  });

  test("an unknown mount id is rejected naming the field", () => {
    const dir = scratchDir("sftp-server");
    const secretsDir = secretsMount();
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        {
          host: "sftp.partner.example",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          credential: {
            kind: "mountRef",
            mount: "inputs",
            subPath: ["partner-password"],
            credType: "password",
          },
        },
        path.join(dir, "data-root"),
        [],
        secretsDir,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).toContain("connection.credential.mount");
  });

  const CONTAINER_PLATFORM = "linux";
  const NATIVE_PLATFORM = "win32";

  test.each([
    [
      CONTAINER_PLATFORM,
      "The console looks for it inside its container, not on your computer, " +
        "so a path on your computer is not found. Choose the file from your " +
        "folder instead of typing it.",
    ],
    [
      NATIVE_PLATFORM,
      "Check the path and that your account can open the file, or choose the " +
        "file instead of typing its path.",
    ],
  ] as const)(
    "on %s, a typed reference naming no file says what to check",
    (platform, step) => {
      const dir = scratchDir("sftp-server");
      stubPlatform(platform);
      expect(() =>
        validateAuthoredSftpServer(
          {
            host: "sftp.partner.example",
            hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
            credential: {
              kind: "ref",
              ref: `@${path.join(dir, "absent")}`,
              credType: "password",
            },
          },
          path.join(dir, "data-root"),
          [],
        ),
      ).toThrow(
        new JobApiConfigError(
          "The password file reference names no file the console can see. " +
            step,
        ),
      );
    },
  );

  test.each([
    [
      CONTAINER_PLATFORM,
      "start the console with that folder mounted read-only as its secrets " +
        "folder (add -v <that folder>:/secrets:ro --env " +
        "JOB_SECRETS_DIR=/secrets to docker run), and choose the file there.",
    ],
    [
      NATIVE_PLATFORM,
      "start the console again with JOB_SECRETS_DIR set to that folder, and " +
        "choose the file there.",
    ],
  ] as const)(
    "on %s, the warning for a credential in a folder of the exchange says how to move it",
    (platform, step) => {
      const dataRoot = scratchDir("sftp-server");
      const sharedFolder = scratchDir("sftp-server");
      stubPlatform(platform);
      const warnings = [dataRoot, sharedFolder].flatMap(
        (folder) =>
          validateAuthoredSftpServer(
            {
              host: "sftp.partner.example",
              hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
              credential: {
                kind: "ref",
                ref: `@${writeSecretFile(folder)}`,
                credType: "password",
              },
            },
            dataRoot,
            [sharedFolder],
          ).credentialWarnings,
      );
      expect(warnings).toHaveLength(2);
      for (const warning of warnings) {
        expect(
          warning.endsWith(
            "For better isolation, move the file to a folder of its own, " +
              step,
          ),
        ).toBe(true);
        if (platform === NATIVE_PLATFORM)
          expect(warning).not.toMatch(/mount|docker|container/i);
      }
    },
  );

  test("a resolved mountRef under the data root warns", () => {
    // The secrets mount is (mis)configured INSIDE the data root: the resolved
    // @path lands under the data root, so the containment check warns -- the picker
    // path is held to the same advisory posture as a typed ref.
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    const secretsDir = path.join(dataRoot, "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.writeFileSync(path.join(secretsDir, "pw"), "x");
    const { credentialWarnings } = validateAuthoredSftpServer(
      mountBody(["pw"]),
      dataRoot,
      [],
      secretsDir,
    );
    expect(credentialWarnings).toHaveLength(1);
    expect(credentialWarnings[0]).toContain("inside your folder");
  });

  test("a folder locator resolves in the working folder with no secrets mount, and warns", () => {
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(dataRoot, "sftp-password.txt"), "x");
    const { entry, credentialWarnings } = validateAuthoredSftpServer(
      {
        host: "sftp.partner.example",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        credential: {
          kind: "mountRef",
          mount: "folder",
          subPath: ["sftp-password.txt"],
          credType: "password",
        },
      },
      dataRoot,
      [],
      undefined,
    );
    expect(entry.password).toBe(
      `@${fs.realpathSync(path.join(dataRoot, "sftp-password.txt"))}`,
    );
    expect(credentialWarnings).toHaveLength(1);
    expect(credentialWarnings[0]).toContain("inside your folder");
    expect(credentialWarnings[0]).toContain("JOB_SECRETS_DIR=/secrets");
    expect(credentialWarnings[0]).not.toContain(dataRoot);
  });

  test.each([
    [[".alcove.key"]],
    [["0b9b3a0e-6f0d-4c58-9a57-3f0e1f3c7a11", ".alcove.key"]],
  ])(
    "a folder locator naming a console-owned file %j is refused, no path echoed",
    (subPath) => {
      const dir = scratchDir("sftp-server");
      const dataRoot = path.join(dir, "data-root");
      const jobDir = path.join(
        dataRoot,
        "0b9b3a0e-6f0d-4c58-9a57-3f0e1f3c7a11",
      );
      fs.mkdirSync(jobDir, { recursive: true });
      fs.writeFileSync(path.join(dataRoot, ".alcove.key"), "secret");
      fs.writeFileSync(path.join(jobDir, ".alcove.key"), "secret");
      let caught: Error | null = null;
      try {
        validateAuthoredSftpServer(
          {
            host: "sftp.partner.example",
            hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
            credential: {
              kind: "mountRef",
              mount: "folder",
              subPath,
              credType: "password",
            },
          },
          dataRoot,
          [],
          undefined,
        );
      } catch (error) {
        caught = error as Error;
      }
      expect(caught).toBeInstanceOf(JobApiConfigError);
      expect(caught?.message).toContain("belongs to the console");
      expect(caught?.message).not.toContain(dir);
    },
  );

  test("a folder locator naming a symlink to the console's own key is refused, no path echoed", () => {
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    const subfolder = path.join(dataRoot, "links");
    fs.mkdirSync(subfolder, { recursive: true });
    fs.writeFileSync(path.join(dataRoot, ".alcove.key"), "secret");
    fs.symlinkSync(
      path.join(dataRoot, ".alcove.key"),
      path.join(subfolder, "innocent.txt"),
    );
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        {
          host: "sftp.partner.example",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          credential: {
            kind: "mountRef",
            mount: "folder",
            subPath: ["links", "innocent.txt"],
            credType: "password",
          },
        },
        dataRoot,
        [],
        undefined,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).toContain(
      "belongs to the console and is not a credential",
    );
    expect(caught?.message).not.toContain(dir);
  });

  test("a folder locator escaping the working folder is refused, no path echoed", () => {
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(dir, "outside.txt"), "x");
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        {
          host: "sftp.partner.example",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          credential: {
            kind: "mountRef",
            mount: "folder",
            subPath: ["..", "outside.txt"],
            credType: "password",
          },
        },
        dataRoot,
        [],
        undefined,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).toContain("your folder");
    expect(caught?.message).not.toContain(dir);
  });
});

describe("validateAuthoredSftpServer raw (pasted) credential path", () => {
  function rawBody(
    value: unknown,
    credType: "password" | "private_key" = "password",
  ) {
    return {
      host: "sftp.partner.example",
      hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
      credential: { kind: "raw", value, credType },
    };
  }

  test("materializes a pasted value to a 0600 @path and validates it", () => {
    const dir = scratchDir("sftp-server");
    const scratch = scratchDir("sftp-scratch");
    const result = validateAuthoredSftpServer(
      rawBody("s3cret-password"),
      path.join(dir, "data-root"),
      [],
      undefined,
      scratch,
    );
    const materialized = result.materializedCredentialPaths[0];
    expect(materialized).toBeDefined();
    expect(path.dirname(materialized)).toBe(scratch);
    // The entry has the @path, never the value.
    expect(result.entry.password).toBe(`@${materialized}`);
    expect(result.entry.password).not.toContain("s3cret");
    expect(fs.statSync(materialized).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(materialized, "utf8")).toBe("s3cret-password");
  });

  test("a pasted private_key maps to the privateKey field", () => {
    const dir = scratchDir("sftp-server");
    const scratch = scratchDir("sftp-scratch");
    const result = validateAuthoredSftpServer(
      rawBody("-----BEGIN KEY-----", "private_key"),
      path.join(dir, "data-root"),
      [],
      undefined,
      scratch,
    );
    expect(result.entry.privateKey).toBe(
      `@${result.materializedCredentialPaths[0]}`,
    );
    expect(result.entry.password).toBeUndefined();
  });

  test("a raw credential with no scratch dir configured is refused", () => {
    const dir = scratchDir("sftp-server");
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        rawBody("s3cret"),
        path.join(dir, "data-root"),
        [],
        undefined,
        undefined,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).toContain("connection.credential");
    // The rejection never echoes the pasted value.
    expect(caught?.message).not.toContain("s3cret");
  });

  test("an empty pasted value is rejected without echoing it", () => {
    const dir = scratchDir("sftp-server");
    const scratch = scratchDir("sftp-scratch");
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        rawBody(""),
        path.join(dir, "data-root"),
        [],
        undefined,
        scratch,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).toContain("connection.credential");
    // Nothing was materialized for a shape-invalid credential.
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test("a non-string pasted value is rejected without echoing it", () => {
    const dir = scratchDir("sftp-server");
    const scratch = scratchDir("sftp-scratch");
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        rawBody({ nested: "leak-me" }),
        path.join(dir, "data-root"),
        [],
        undefined,
        scratch,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(caught?.message).not.toContain("leak-me");
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test("a validation failure after materialization deletes the scratch file", () => {
    // The value materializes, then the (bad) fingerprint fails validation;
    // the just-written secret must not linger at rest.
    const dir = scratchDir("sftp-server");
    const scratch = scratchDir("sftp-scratch");
    let caught: Error | null = null;
    try {
      validateAuthoredSftpServer(
        {
          host: "sftp.partner.example",
          hostKeyFingerprint: "not-a-fingerprint",
          credential: { kind: "raw", value: "s3cret", credType: "password" },
        },
        path.join(dir, "data-root"),
        [],
        undefined,
        scratch,
      );
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  test("a materialized value is never written under the data root", () => {
    const dir = scratchDir("sftp-server");
    const dataRoot = path.join(dir, "data-root");
    const scratch = scratchDir("sftp-scratch");
    const result = validateAuthoredSftpServer(
      rawBody("s3cret"),
      dataRoot,
      [],
      undefined,
      scratch,
    );
    const materialized = result.materializedCredentialPaths[0];
    const relative = path.relative(path.resolve(dataRoot), materialized);
    expect(relative.startsWith("..") || path.isAbsolute(relative)).toBe(true);
  });
});

describe("validateAuthoredSftpServer key passphrase", () => {
  interface Places {
    dataRoot: string;
    secrets: string;
    scratch: string;
  }

  function places(): Places {
    const dataRoot = scratchDir("sftp-server");
    const secrets = scratchDir("sftp-secrets");
    fs.writeFileSync(path.join(secrets, "id_key"), "KEY\n");
    fs.writeFileSync(path.join(secrets, "phrase"), "placeholder\n");
    fs.writeFileSync(path.join(dataRoot, "phrase"), "placeholder\n");
    return { dataRoot, secrets, scratch: scratchDir("sftp-scratch") };
  }

  const KEY_FILE = {
    kind: "mountRef",
    mount: "secrets",
    subPath: ["id_key"],
    credType: "private_key",
  };
  const PASTED_KEY = {
    kind: "raw",
    value: "pasted-key-value",
    credType: "private_key",
  };

  function author(
    { dataRoot, secrets, scratch }: Places,
    privateKeyPassphrase: unknown,
    credential: unknown = KEY_FILE,
  ) {
    return validateAuthoredSftpServer(
      {
        host: "sftp.partner.example",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        credential,
        privateKeyPassphrase,
      },
      dataRoot,
      [],
      secrets,
      scratch,
    );
  }

  /** The refusal of `privateKeyPassphrase`, with no pasted file left. */
  function refusal(
    at: Places,
    privateKeyPassphrase: unknown,
    credential?: unknown,
  ): string {
    let caught: unknown;
    try {
      author(at, privateKeyPassphrase, credential);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(JobApiConfigError);
    expect(fs.readdirSync(at.scratch)).toEqual([]);
    return (caught as Error).message;
  }

  test("a typed reference and a file chosen in either mount become its @path", () => {
    const at = places();
    const secretFile = path.join(fs.realpathSync(at.secrets), "phrase");
    const typed = author(at, { kind: "ref", ref: `@${secretFile}` });
    expect(typed.entry.privateKeyPassphrase).toBe(`@${secretFile}`);
    const chosen = author(at, {
      kind: "mountRef",
      mount: "secrets",
      subPath: ["phrase"],
    });
    expect(chosen.entry.privateKeyPassphrase).toBe(`@${secretFile}`);
    expect(chosen.credentialWarnings).toEqual([]);

    const inFolder = author(at, {
      kind: "mountRef",
      mount: "folder",
      subPath: ["phrase"],
    });
    expect(inFolder.entry.privateKeyPassphrase).toBe(
      `@${path.join(fs.realpathSync(at.dataRoot), "phrase")}`,
    );
    expect(inFolder.credentialWarnings).toHaveLength(1);
    expect(inFolder.credentialWarnings[0]).toContain("private key passphrase");
    expect(inFolder.materializedCredentialPaths).toEqual([]);
  });

  test("a pasted one is written to an owner-only file of its own beside a pasted key's", () => {
    const at = places();
    const { entry, materializedCredentialPaths } = author(
      at,
      { kind: "raw", value: "pasted-phrase" },
      PASTED_KEY,
    );
    expect(entry.privateKeyPassphrase).not.toBe(entry.privateKey);
    expect(materializedCredentialPaths.map((file) => `@${file}`)).toEqual([
      entry.privateKey,
      entry.privateKeyPassphrase,
    ]);
    expect(
      materializedCredentialPaths.map((file) => fs.readFileSync(file, "utf8")),
    ).toEqual(["pasted-key-value", "pasted-phrase"]);
    for (const file of materializedCredentialPaths)
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(entry)).not.toContain("pasted-");
  });

  test.each(["typed", "chosen"])(
    "one of the console's own files is refused when %s, and a key pasted beside it is deleted",
    (form) => {
      const at = places();
      const own = path.join(at.dataRoot, ".alcove.key");
      fs.writeFileSync(own, "{}");
      const message = refusal(
        at,
        form === "typed"
          ? { kind: "ref", ref: `@${own}` }
          : { kind: "mountRef", mount: "folder", subPath: [".alcove.key"] },
        PASTED_KEY,
      );
      expect(message).toContain("the exchange's key file");
      expect(message).toContain("private key passphrase");
      expect(message).not.toContain(at.dataRoot);
    },
  );

  test("a file holding a signing identity is refused under any name", () => {
    const at = places();
    const identity = path.join(at.secrets, "phrase");
    fs.writeFileSync(
      identity,
      JSON.stringify({ version: 1, privateKey: { d: "x" }, certificate: {} }),
    );
    expect(refusal(at, { kind: "ref", ref: `@${identity}` })).toContain(
      "your signing key",
    );
  });

  test.each([
    ["a bare string", "@/secrets/leak-me"],
    ["an unknown form", { kind: "inline", value: "leak-me" }],
    ["an empty paste", { kind: "raw", value: "" }],
    [
      "a paste that is no string",
      { kind: "raw", value: { nested: "leak-me" } },
    ],
    [
      "a sign-in method",
      { kind: "raw", value: "leak-me", credType: "password" },
    ],
  ])("%s is refused naming the field alone", (_label, passphrase) => {
    const message = refusal(places(), passphrase, PASTED_KEY);
    expect(message).toContain("connection.privateKeyPassphrase");
    expect(message).not.toContain("leak-me");
    expect(message).not.toContain("pasted-key-value");
  });

  test("one pasted beside a password is refused and both files are deleted", () => {
    const message = refusal(
      places(),
      { kind: "raw", value: "pasted-phrase" },
      { kind: "raw", value: "pasted-password", credType: "password" },
    );
    expect(message).not.toContain("pasted-");
  });
});
