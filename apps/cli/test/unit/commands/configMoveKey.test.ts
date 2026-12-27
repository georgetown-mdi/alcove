import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { serializeKeyFile } from "@alcove/core/config/keyFile";

import { buildCli } from "../../../src/cliParser";
import * as keyFileModule from "../../../src/keyFile";
import { saveKeyFile, type KeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { fakeVault, type FakeVault } from "../../fakeVault";
import {
  CATALOG_STEP_PARTS,
  LOADED_KEY_FILE_PROBLEMS,
  withKeyFileProblem,
} from "../../keyFileFaults";
import { captureStdio } from "../../loggingTestSupport";
import { useOlderRealpathSync } from "../../olderRealpath";

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  linkage_strategy: "cascade",
  output: { expects_output: true, share_with_partner: false },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

let dir: string;
let configFile: string;
let keyFile: string;
let vault: FakeVault;
let key: KeyFile;

function writeConfig(withKeyStore: boolean): void {
  const tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: { channel: "filedrop", path: "/mnt/share/drop" },
      linkage_terms: LINKAGE_TERMS,
      ...(withKeyStore && {
        key_store: {
          backend: "vault",
          address: vault.address,
          path: vault.path,
          auth: {
            method: "kubernetes",
            role: vault.role,
            service_account_token: `@${tokenFile}`,
          },
        },
      }),
    }),
  );
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-move-key-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  vault = fakeVault();
  key = { sharedSecret: generateSharedSecret(), expires: FAR_FUTURE };
  saveKeyFile(keyFile, key);
  writeConfig(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const FAR_FUTURE = "2099-01-01T00:00:00.000Z";
const SECRET_URL_PATH = "/v1/secret/data/alcove/agency-b";

/**
 * The fake server's fetch, with `around` run on each write to the secret:
 * before it reaches the server, answering in its place where it returns a
 * response, and `after` once the server has answered.
 */
function stubFetch(
  around: {
    before?: () => Response | undefined;
    after?: () => void;
  } = {},
): void {
  vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) => {
    const writesSecret =
      init?.method === "POST" &&
      new URL(String(url)).pathname === SECRET_URL_PATH;
    if (!writesSecret) return vault.fetch(url, init);
    const answered = around.before?.();
    if (answered !== undefined) return answered;
    const response = await vault.fetch(url, init);
    around.after?.();
    return response;
  }) as typeof fetch);
}

async function moveKey(): Promise<{ exit: string; stderr: string }> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([
      "config",
      "move-key",
      "--config-file",
      configFile,
      "--key-file",
      keyFile,
    ]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return { exit, stderr: stdio.stderrWrites.join("") };
}

function otherKey(): string {
  return serializeKeyFile({ sharedSecret: generateSharedSecret() });
}

/** The stderr of a failed move holds no part of the key. */
function expectNoSecret(stderr: string): void {
  expect(stderr).not.toContain(key.sharedSecret);
  expect(stderr).not.toContain("eyJfake-service-account-token");
  expect(stderr).not.toContain("fake-vault-client-token");
}

describe("alcove config move-key", () => {
  test("writes the key file's contents to the secret, reads them back, and removes the key file", async () => {
    stubFetch();
    const { exit, stderr } = await moveKey();
    expect(exit).toBe("");
    expect(vault.stored()).toBe(serializeKeyFile(key));
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(stderr).toContain("Moved the key file");
    expect(
      vault.requests
        .filter((request) => request.path === SECRET_URL_PATH)
        .map(({ method, body }) => [
          method,
          (body as { options?: unknown } | undefined)?.options,
        ]),
    ).toEqual([
      ["GET", undefined],
      ["POST", { cas: 0 }],
      ["GET", undefined],
    ]);
    expectNoSecret(stderr);
  });

  test.skipIf(process.platform === "win32")(
    "a key file that is a link has the file it names removed, then the link",
    async () => {
      const named = path.join(dir, "named-by-link");
      fs.renameSync(keyFile, named);
      fs.symlinkSync(named, keyFile);
      stubFetch();
      const { exit, stderr } = await moveKey();
      expect(exit).toBe("");
      expect(vault.stored()).toBe(serializeKeyFile(key));
      expect(fs.existsSync(named)).toBe(false);
      expect(() => fs.lstatSync(keyFile)).toThrow(/ENOENT/);
      expect(stderr).toContain("and removed the link and the file it names. ");
      expect(stderr).not.toContain("another name");
      expectNoSecret(stderr);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a key file link named with a .. through a linked folder has the file the system finds removed",
    async () => {
      const linked = path.join(dir, "a");
      fs.mkdirSync(path.join(linked, "b"), { recursive: true });
      fs.symlinkSync(path.join(linked, "b"), path.join(dir, "alias"));
      const byTheText = keyFile;
      const stored = path.join(linked, "stored.key");
      saveKeyFile(stored, key);
      fs.symlinkSync(stored, path.join(linked, ".alcove.key"));
      keyFile = `${dir}${path.sep}alias${path.sep}..${path.sep}.alcove.key`;
      stubFetch();
      const restoreRealpath = useOlderRealpathSync();
      try {
        expect((await moveKey()).exit).toBe("");
      } finally {
        restoreRealpath();
      }
      expect(fs.existsSync(stored)).toBe(false);
      expect(fs.existsSync(byTheText)).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a link re-pointed after the second read has the file it named removed, and the second file left in place",
    async () => {
      const named = path.join(dir, "named-by-link");
      const second = path.join(dir, "second-file");
      fs.renameSync(keyFile, named);
      fs.writeFileSync(second, "not the key file");
      fs.symlinkSync(named, keyFile);
      const read = keyFileModule.loadKeyFile;
      vi.spyOn(keyFileModule, "loadKeyFile").mockImplementation(
        (...args: Parameters<typeof read>) => {
          const result = read(...args);
          if (args[1]?.warnOnPermissive === false) {
            fs.rmSync(keyFile);
            fs.symlinkSync(second, keyFile);
          }
          return result;
        },
      );
      stubFetch();
      const { exit } = await moveKey();
      expect(exit).toBe("");
      expect(fs.existsSync(named)).toBe(false);
      expect(fs.readFileSync(second, "utf8")).toBe("not the key file");
    },
  );

  test.skipIf(process.platform === "win32")(
    "a link that cannot be resolved leaves the key file in place and keeps the key in Vault",
    async () => {
      const named = path.join(dir, "named-by-link");
      fs.renameSync(keyFile, named);
      fs.symlinkSync(named, keyFile);
      const realpath = fs.realpathSync.native;
      const resolving = vi
        .spyOn(fs.realpathSync, "native")
        .mockImplementation(((target: fs.PathLike, ...rest: unknown[]) => {
          if (target === keyFile)
            throw Object.assign(new Error("no such file or directory"), {
              code: "ENOENT",
            });
          return (realpath as (...args: unknown[]) => string)(target, ...rest);
        }) as typeof fs.realpathSync.native);
      const removing = vi.spyOn(fs, "rmSync");
      stubFetch();
      const { exit, stderr } = await moveKey();
      expect(resolving).toHaveBeenCalledWith(keyFile);
      expect(exit).not.toBe("");
      expect(stderr).toContain(
        `the key is stored in the Vault secret secret/${vault.path} at ` +
          `${vault.address}, but the key file at ${keyFile} could not be ` +
          "read again, so this command did not remove it. Do not delete the " +
          "key in Vault: it may be the only good copy. Once an exchange with " +
          "this configuration has completed, remove the key file if it is " +
          "still there.",
      );
      expect(stderr).not.toContain("could not be removed");
      expect(removing.mock.calls.map(([target]) => target)).not.toContain(
        keyFile,
      );
      expect(removing.mock.calls.map(([target]) => target)).not.toContain(
        named,
      );
      expect(fs.readlinkSync(keyFile)).toBe(named);
      expect(fs.readFileSync(named, "utf8")).toBe(serializeKeyFile(key));
      expectNoSecret(stderr);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a key file with another hard link warns that the other name still holds the key, and does not say the key was removed",
    async () => {
      const otherName = path.join(dir, "other-name");
      fs.linkSync(keyFile, otherName);
      stubFetch();
      const { exit, stderr } = await moveKey();
      expect(exit).toBe("");
      expect(fs.existsSync(keyFile)).toBe(false);
      expect(fs.readFileSync(otherName, "utf8")).toBe(serializeKeyFile(key));
      expect(stderr).toContain(
        `key file ${keyFile} has another name (a hard link). Removing ` +
          `${keyFile} leaves the other name, which still holds the shared ` +
          "secret.",
      );
      expect(stderr).toContain(
        "and removed that name, but another name of the file still holds " +
          "the shared secret.",
      );
      expect(stderr).not.toContain("and removed the file.");
      expectNoSecret(stderr);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a key file that is a link to a file with another hard link warns about the file the link names",
    async () => {
      const named = path.join(dir, "named-by-link");
      fs.renameSync(keyFile, named);
      fs.linkSync(named, path.join(dir, "other-name"));
      fs.symlinkSync(named, keyFile);
      stubFetch();
      const { exit, stderr } = await moveKey();
      expect(exit).toBe("");
      expect(fs.existsSync(named)).toBe(false);
      expect(() => fs.lstatSync(keyFile)).toThrow(/ENOENT/);
      expect(stderr).toContain(
        `key file ${path.join(fs.realpathSync(dir), "named-by-link")} has ` +
          "another name (a hard link). Removing " +
          `${path.join(fs.realpathSync(dir), "named-by-link")} leaves the ` +
          "other name, which still holds the shared secret.",
      );
      expect(stderr).toContain(
        "and removed the link and the file it names, but another name of " +
          "that file still holds the shared secret. ",
      );
      expect(stderr).not.toContain("and removed the file.");
      expect(stderr).not.toContain("and removed that name");
    },
  );

  test("a secret already holding the same contents is not written again, and the key file is removed", async () => {
    vault.seed(serializeKeyFile(key));
    stubFetch();
    expect((await moveKey()).exit).toBe("");
    expect(
      vault.requests.some(
        (request) =>
          request.method === "POST" && request.path === SECRET_URL_PATH,
      ),
    ).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  });

  test.each(LOADED_KEY_FILE_PROBLEMS)(
    "a key file that became %s after the copy is left in place, and the key in Vault is kept",
    async (problem) => {
      let written = (): void => {};
      const stored = new Promise<void>((resolve) => (written = resolve));
      let done = (): void => {};
      const moved = new Promise<void>((resolve) => (done = resolve));
      let faulted: Promise<void> | undefined;
      stubFetch({
        after: () => {
          faulted = withKeyFileProblem(problem, keyFile, () => {
            written();
            return moved;
          });
        },
      });
      const { exit, stderr } = await moveKey();
      await stored;
      expect(fs.existsSync(keyFile)).toBe(true);
      done();
      await faulted;
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(
        problem === "newer"
          ? "a newer version of Alcove changed the key file while this " +
              `command copied it to the Vault secret secret/${vault.path} at ` +
              `${vault.address}, and the key file at ${keyFile} was left in ` +
              "place. The key in Vault may be out of date. Run this command " +
              "again with that newer version, and until it succeeds, make " +
              "sure no exchange runs with this configuration or this key file."
          : `the key is stored in the Vault secret secret/${vault.path} at ` +
              `${vault.address}, but the key file at ${keyFile} could not be ` +
              "read again, so this command did not remove it. Do not delete " +
              "the key in Vault: it may be the only good copy. Once an " +
              "exchange with this configuration has completed, remove the " +
              "key file if it is still there.",
      );
      expect(stderr.includes("only good copy")).toBe(problem !== "newer");
      expect(stderr).not.toContain("the key file changed");
      expect(stderr).not.toContain("current version");
      for (const part of CATALOG_STEP_PARTS) expect(stderr).not.toContain(part);
      expect(vault.stored()).toBe(serializeKeyFile(key));
      expectNoSecret(stderr);
    },
  );

  test("a key file gone after the copy keeps the key in Vault", async () => {
    stubFetch({ after: () => fs.rmSync(keyFile) });
    const { exit, stderr } = await moveKey();
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("Do not delete the key in Vault");
    expect(stderr).not.toContain("the key file changed");
    expect(vault.stored()).toBe(serializeKeyFile(key));
    expectNoSecret(stderr);
  });

  test("a write conflict leaves the key file in place", async () => {
    stubFetch({ before: () => void vault.seed(otherKey()) });
    const { exit, stderr } = await moveKey();
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("after this command read it");
    expect(stderr).toContain("was left in place");
    expect(fs.readFileSync(keyFile, "utf8")).toBe(serializeKeyFile(key));
    expectNoSecret(stderr);
  });

  test("a read-back mismatch leaves the key file in place", async () => {
    stubFetch({ after: () => void vault.seed(otherKey()) });
    const { exit, stderr } = await moveKey();
    expect(exit).not.toBe("");
    expect(stderr).toContain("did not hold the key file's contents");
    expect(stderr).toContain("was left in place");
    expect(fs.readFileSync(keyFile, "utf8")).toBe(serializeKeyFile(key));
    expectNoSecret(stderr);
  });

  test("a failed write leaves the key file in place and names the step", async () => {
    stubFetch({
      before: () =>
        new Response(JSON.stringify({ errors: ["internal error"] }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        }),
    });
    const { exit, stderr } = await moveKey();
    expect(exit).not.toBe("");
    expect(stderr).toContain("could not write the Vault secret");
    expect(stderr).toContain("was left in place");
    expect(stderr).toContain("then run this command again");
    expect(fs.readFileSync(keyFile, "utf8")).toBe(serializeKeyFile(key));
    expect(vault.stored()).toBeUndefined();
    expectNoSecret(stderr);
  });

  test("a write Vault cannot be reached for names the secret and keeps the key file and exit 69", async () => {
    vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) => {
      if (
        init?.method === "POST" &&
        new URL(String(url)).pathname === SECRET_URL_PATH
      )
        throw new TypeError("fetch failed");
      return vault.fetch(url, init);
    }) as typeof fetch);
    const { exit, stderr } = await moveKey();
    expect(exit).toBe("exit:69");
    expect(stderr).toContain(`could not reach Vault at ${vault.address}`);
    expect(stderr).toContain(
      `while moving the key into the Vault secret secret/${vault.path}, and`,
    );
    expect(stderr.split(vault.address).length - 1).toBe(1);
    expect(stderr).toContain("was left in place");
    expect(fs.readFileSync(keyFile, "utf8")).toBe(serializeKeyFile(key));
    expectNoSecret(stderr);
  });

  test("a write Vault refuses the sign-in for names the secret and keeps the key file and exit 64", async () => {
    let signIns = 0;
    const refused = (): Response =>
      new Response(JSON.stringify({ errors: ["permission denied"] }), {
        status: 403,
      });
    vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path.includes("/auth/")) {
        signIns += 1;
        if (signIns > 1) return refused();
      }
      if (init?.method === "POST" && path === SECRET_URL_PATH) return refused();
      return vault.fetch(url, init);
    }) as typeof fetch);
    const { exit, stderr } = await moveKey();
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(`refused the sign-in for role ${vault.role}`);
    expect(stderr).toContain(
      `while moving the key into the Vault secret secret/${vault.path}, and`,
    );
    expect(stderr.split(vault.address).length - 1).toBe(1);
    expect(stderr).toContain("was left in place");
    expect(fs.readFileSync(keyFile, "utf8")).toBe(serializeKeyFile(key));
    expectNoSecret(stderr);
  });

  test("a secret holding another key is not written, and the key file is left in place", async () => {
    const held = otherKey();
    vault.seed(held);
    stubFetch();
    const { exit, stderr } = await moveKey();
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("already holds another key");
    expect(stderr).toContain(
      `To move the key, set key_store.path in ${configFile} to a secret ` +
        "that holds no key and that your Vault policy covers, or have this " +
        "secret's current version deleted in Vault, then run this command " +
        "again.",
    );
    expect(vault.stored()).toBe(held);
    expect(fs.readFileSync(keyFile, "utf8")).toBe(serializeKeyFile(key));
    expectNoSecret(stderr);
  });

  test("a configuration naming no key store is refused, pointing to config set", async () => {
    writeConfig(false);
    stubFetch();
    const { exit, stderr } = await moveKey();
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("names no key store");
    expect(stderr).toContain(
      "alcove config set key_store.backend=vault key_store.address=URL",
    );
    expect(vault.requests).toEqual([]);
    expect(fs.existsSync(keyFile)).toBe(true);
  });

  test("a missing key file is refused before Vault is reached", async () => {
    fs.rmSync(keyFile);
    stubFetch();
    const { exit, stderr } = await moveKey();
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("no key file is at");
    expect(vault.requests).toEqual([]);
  });
});
