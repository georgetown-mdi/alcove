import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSigningIdentity } from "@alcove/signing/signingIdentity";
import { camelizeKeys } from "@alcove/document-schema/camelizeKeys";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { buildCli } from "../../../src/cliParser";
import { captureProcessExit } from "../../exitCapture";
import { fakeVault, type FakeVault } from "../../fakeVault";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";

let dir: string;
let configFile: string;
let keyFile: string;
let input: string;
let tokenFile: string;
let vault: FakeVault;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-key-store-writers-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,123456789\n",
  );
  tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
  vault = fakeVault();
  vi.stubGlobal("fetch", vault.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

function vaultFlags(vaultPath = vault.path): string[] {
  return [
    "--vault-address",
    vault.address,
    "--vault-path",
    vaultPath,
    "--vault-role",
    vault.role,
    "--vault-service-account-token",
    `@${tokenFile}`,
  ];
}

/** Run `alcove ARGS`, returning how it exited ("" for no exit) and stderr. */
async function run(
  args: readonly string[],
): Promise<{ exit: string; stderr: string }> {
  // The printed invitation.
  vi.spyOn(console, "log").mockImplementation(() => {});
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([...args]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return { exit, stderr: stdio.stderrWrites.join("") };
}

const OTHER_PATH = "alcove/agency-b-2";

/** Extend the policy to a second secret, at {@link OTHER_PATH}. */
function coverOtherSecret(): FakeVault {
  const other = fakeVault({ path: OTHER_PATH });
  vi.stubGlobal("fetch", ((url: string | URL, init?: RequestInit) =>
    new URL(String(url)).pathname.endsWith(`/data/${OTHER_PATH}`)
      ? other.fetch(url, {
          ...init,
          headers: { "X-Vault-Token": "fake-vault-client-token" },
        })
      : vault.fetch(url, init)) as typeof fetch);
  return other;
}

/** The refusal of a kept configuration whose secret holds a key. */
const HELD_KEY_REFUSAL = () =>
  "already holds a key, so nothing was written. To start this exchange over " +
  `with a new invitation, set key_store.path in ${configFile} to a secret ` +
  "that holds no key and that your Vault policy covers, or have this " +
  "secret's current version deleted in Vault, then run the command again.";

function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

function writtenKeyStore(): unknown {
  return (
    YAML.parse(fs.readFileSync(configFile, "utf8")) as Record<string, unknown>
  )["key_store"];
}

function storedKey(): Record<string, unknown> {
  const stored = vault.stored();
  if (stored === undefined) throw new Error("the secret holds no key");
  return JSON.parse(stored) as Record<string, unknown>;
}

const EXPECTED_BLOCK = () => ({
  backend: "vault",
  address: vault.address,
  path: vault.path,
  auth: {
    method: "kubernetes",
    role: vault.role,
    service_account_token: `@${path.basename(tokenFile)}`,
  },
});

function invite(extra: readonly string[] = []) {
  return run([
    "invite",
    "--identity",
    "Agency A",
    "--config-file",
    configFile,
    "--key-file",
    keyFile,
    "--log-level",
    "info",
    "--no-record",
    ...extra,
  ]);
}

async function accept(extra: readonly string[] = []) {
  const token = sampleToken(FUTURE());
  const outcome = await run([
    "accept",
    await encodeInvitation(token),
    input,
    "--identity",
    "Agency B",
    "--consent-to-terms",
    "--config-file",
    configFile,
    "--key-file",
    keyFile,
    "--log-level",
    "info",
    "--no-record",
    ...extra,
  ]);
  return { ...outcome, token };
}

describe("alcove invite with the Vault flags", () => {
  test("writes key_store into the new configuration and the key into the secret, with no key file", async () => {
    const { exit } = await invite([input, ...vaultFlags()]);
    expect(exit).toBe("");
    expect(writtenKeyStore()).toEqual(EXPECTED_BLOCK());
    expect(
      parseExchangeSpec(YAML.parse(fs.readFileSync(configFile, "utf8")))
        .keyStore?.path,
    ).toBe(vault.path);
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(storedKey()).toMatchObject({
      sharedSecret: expect.any(String),
      invitationVerifier: expect.any(String),
    });
  });

  test("an invite from a configuration naming key_store saves its key there", async () => {
    expect((await invite([input, ...vaultFlags()])).exit).toBe("");
    const first = storedKey()["sharedSecret"];
    vault.deleteCurrent();
    const { exit } = await invite();
    expect(exit).toBe("");
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(storedKey()["sharedSecret"]).not.toBe(first);
  });

  test("an invite from a configuration naming key_store refuses a secret already holding a key", async () => {
    expect((await invite([input, ...vaultFlags()])).exit).toBe("");
    const held = vault.stored();
    const { exit, stderr } = await invite();
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(HELD_KEY_REFUSAL());
    expect(stderr).not.toContain("--vault-path");
    expect(vault.stored()).toBe(held);
    expect(fs.existsSync(keyFile)).toBe(false);
  });

  const setOtherPath = () =>
    run([
      "config",
      "set",
      `--config-file=${configFile}`,
      `key_store.path=${OTHER_PATH}`,
    ]);

  test("once the configuration names another secret, the refused invite runs again, saving its key there", async () => {
    expect((await invite([input, ...vaultFlags()])).exit).toBe("");
    const held = vault.stored();
    const other = coverOtherSecret();
    expect((await invite()).exit).toBe("exit:64");
    expect((await setOtherPath()).exit).toBe("");
    expect((await invite()).exit).toBe("");
    expect(other.stored()).toBeDefined();
    expect(vault.stored()).toBe(held);
    expect(fs.existsSync(keyFile)).toBe(false);
  });

  test.each([
    { rerun: "without the Vault flags", flags: () => [] },
    { rerun: "with --vault-path changed", flags: () => vaultFlags(OTHER_PATH) },
  ])(
    "an invite refused with the Vault flags given names them in its step, and runs again $rerun",
    async ({ flags }) => {
      expect((await invite([input, ...vaultFlags()])).exit).toBe("");
      const other = coverOtherSecret();
      const { exit, stderr } = await invite(vaultFlags());
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(
        `${HELD_KEY_REFUSAL()} If you change key_store.path, leave out the ` +
          "Vault flags, or change --vault-path to match.",
      );
      expect((await setOtherPath()).exit).toBe("");
      expect((await invite(flags())).exit).toBe("");
      expect(other.stored()).toBeDefined();
    },
  );

  /** Rewrite the configuration with its key_store block spelled as `written`. */
  const respellKeyStore = (written: "key_store" | "keyStore" | "both") => {
    const { key_store: block, ...rest } = YAML.parse(
      fs.readFileSync(configFile, "utf8"),
    ) as Record<string, unknown>;
    fs.writeFileSync(
      configFile,
      YAML.stringify({
        ...rest,
        ...(written !== "keyStore" && { key_store: block }),
        ...(written !== "key_store" && { keyStore: camelizeKeys(block) }),
      }),
    );
  };

  test("an invite from a configuration spelling the block keyStore saves its key there", async () => {
    expect((await invite([input, ...vaultFlags()])).exit).toBe("");
    const first = storedKey()["sharedSecret"];
    vault.deleteCurrent();
    respellKeyStore("keyStore");
    const { exit } = await invite();
    expect(exit).toBe("");
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(storedKey()["sharedSecret"]).not.toBe(first);
  });

  test.each(["key_store", "keyStore"] as const)(
    "an invite from a configuration naming %s writes no key file where Vault is unreachable",
    async (spelling) => {
      expect((await invite([input, ...vaultFlags()])).exit).toBe("");
      vault.deleteCurrent();
      respellKeyStore(spelling);
      vi.stubGlobal("fetch", async () => {
        throw new TypeError("fetch failed");
      });
      const { exit, stderr } = await invite();
      expect(exit).toBe("exit:69");
      expect(stderr).toContain(`could not reach Vault at ${vault.address}`);
      expect(fs.existsSync(keyFile)).toBe(false);
    },
  );

  test("an invite from a configuration writing the block in both spellings is refused, with no key saved", async () => {
    expect((await invite([input, ...vaultFlags()])).exit).toBe("");
    vault.deleteCurrent();
    respellKeyStore("both");
    const { exit, stderr } = await invite();
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      'Keys "key_store" and "keyStore" are read as one setting. ' +
        "Write the setting once.",
    );
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(vault.stored()).toBeUndefined();
  });

  test("an invite whose identity file two path rules read as different files warns once and signs with the configuration folder's file", async () => {
    expect((await invite([input, ...vaultFlags()])).exit).toBe("");
    vault.deleteCurrent();
    const document = YAML.parse(fs.readFileSync(configFile, "utf8")) as Record<
      string,
      unknown
    >;
    document["signing"] = { mode: "certificate", identity_file: "id.json" };
    fs.writeFileSync(configFile, YAML.stringify(document));
    saveSigningIdentity(
      path.join(dir, "id.json"),
      await generateSigningIdentity("Agency A"),
    );
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-invite-cwd-"));
    fs.writeFileSync(path.join(other, "id.json"), "{}");
    const previous = process.cwd();
    process.chdir(other);
    try {
      const { exit, stderr } = await invite();
      expect(exit).toBe("");
      expect(
        occurrences(
          stderr,
          `signing.identity_file in ${configFile} is written id.json, so ` +
            `this run reads ${path.join(dir, "id.json")}, beside the ` +
            "configuration. Earlier releases read " +
            `${path.join(fs.realpathSync(other), "id.json")}, from the ` +
            "working directory.",
        ),
      ).toBe(1);
      expect(storedKey()).toMatchObject({ sharedSecret: expect.any(String) });
    } finally {
      process.chdir(previous);
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  const failKeyWrites = (): void => {
    vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) =>
      init?.method === "POST" && !String(url).includes("/auth/")
        ? new Response(JSON.stringify({ errors: ["internal error"] }), {
            status: 500,
          })
        : vault.fetch(url, init)) as typeof fetch);
  };

  test("a failed key save removes the configuration it wrote", async () => {
    failKeyWrites();
    const { exit, stderr } = await invite([input, ...vaultFlags()]);
    expect(exit).not.toBe("");
    expect(stderr).toContain("could not write");
    expect(stderr).not.toContain("left on disk");
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(vault.stored()).toBeUndefined();
  });

  test("a failed key save whose configuration cannot be removed names the configuration left behind", async () => {
    failKeyWrites();
    const realRmSync = fs.rmSync;
    vi.spyOn(fs, "rmSync").mockImplementation(((
      target: fs.PathLike,
      options?: fs.RmOptions,
    ) => {
      if (target === configFile)
        throw Object.assign(new Error("EACCES: permission denied, unlink"), {
          code: "EACCES",
        });
      return realRmSync(target, options);
    }) as typeof fs.rmSync);
    const { exit, stderr } = await invite([input, ...vaultFlags()]);
    expect(exit).not.toBe("");
    expect(stderr).toContain("could not write");
    expect(stderr).toContain(
      `The configuration ${configFile} was left on disk with no key, ` +
        "because removing it failed. Remove it before you run this command " +
        "again.",
    );
    expect(fs.existsSync(configFile)).toBe(true);
    expect(vault.stored()).toBeUndefined();
  });

  const isSecretWrite = (url: string | URL, init?: RequestInit): boolean =>
    init?.method === "POST" && new URL(String(url)).pathname.includes("/data/");

  test("a key save Vault cannot be reached for names the secret, and keeps exit 69", async () => {
    vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) => {
      if (isSecretWrite(url, init)) throw new TypeError("fetch failed");
      return vault.fetch(url, init);
    }) as typeof fetch);
    const { exit, stderr } = await invite([input, ...vaultFlags()]);
    expect(exit).toBe("exit:69");
    expect(stderr).toContain(`could not reach Vault at ${vault.address}`);
    expect(stderr).toContain(
      `while saving the key in the Vault secret secret/${vault.path}.`,
    );
    expect(occurrences(stderr, vault.address)).toBe(1);
    expect(stderr).toContain("Check the Vault address");
    expect(fs.existsSync(configFile)).toBe(false);
  });

  test("a key save Vault refuses the sign-in for names the secret, and keeps exit 64", async () => {
    let signIns = 0;
    vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes("/auth/")) {
        signIns += 1;
        if (signIns > 1)
          return new Response(
            JSON.stringify({ errors: ["permission denied"] }),
            {
              status: 403,
            },
          );
      }
      if (isSecretWrite(url, init))
        return new Response(JSON.stringify({ errors: ["permission denied"] }), {
          status: 403,
        });
      return vault.fetch(url, init);
    }) as typeof fetch);
    const { exit, stderr } = await invite([input, ...vaultFlags()]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(`refused the sign-in for role ${vault.role}`);
    expect(stderr).toContain(
      `while saving the key in the Vault secret secret/${vault.path}.`,
    );
    expect(occurrences(stderr, vault.address)).toBe(1);
    expect(stderr).toContain("Check that the Vault role is bound");
    expect(fs.existsSync(configFile)).toBe(false);
  });

  test("a flag the schema refuses is named, and nothing is written", async () => {
    const { exit, stderr } = await invite([
      input,
      ...vaultFlags(),
      "--vault-mount",
      "../secret",
    ]);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("--vault-mount:");
    expect(fs.existsSync(configFile)).toBe(false);
    expect(vault.requests).toEqual([]);
  });
});

// What an online setup leaves when it stops between saving its key and writing
// its configuration (`keyFileSavedConfigNotWrittenRemedy`).
describe.each([
  { command: "invite", setUp: () => invite([input, ...vaultFlags()]) },
  { command: "accept", setUp: () => accept(vaultFlags()) },
])(
  "alcove $command over a secret holding a key, with no configuration",
  ({ command, setUp }) => {
    beforeEach(async () => {
      expect((await setUp()).exit).toBe("");
      fs.rmSync(configFile);
    });

    test("is refused, writing nothing and naming the delete only where no other exchange uses the key", async () => {
      const held = vault.stored();
      const { exit, stderr } = await setUp();
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(
        "already holds a key, so nothing was written. Change --vault-path to " +
          "a secret that holds no key and that your Vault policy covers, " +
          "or, if no other exchange uses the key this secret holds, have " +
          "this secret's current version deleted in Vault. Then run the " +
          "command again.",
      );
      expect(vault.stored()).toBe(held);
      expect(fs.existsSync(configFile)).toBe(false);
    });

    test("runs with --vault-path naming another secret the policy covers", async () => {
      const other = coverOtherSecret();
      const flags = vaultFlags(OTHER_PATH);
      const { exit } = await (command === "invite"
        ? invite([input, ...flags])
        : accept(flags));
      expect(exit).toBe("");
      expect(other.stored()).toBeDefined();
      expect(writtenKeyStore()).toMatchObject({ path: OTHER_PATH });
    });

    test("runs once the secret's current version is deleted", async () => {
      vault.deleteCurrent();
      expect((await setUp()).exit).toBe("");
      expect(storedKey()).toMatchObject({ sharedSecret: expect.any(String) });
    });
  },
);

describe("alcove accept with the Vault flags", () => {
  test("writes key_store into the new configuration and the invitation's secret into the store, with no key file", async () => {
    const { exit, token } = await accept(vaultFlags());
    expect(exit).toBe("");
    expect(writtenKeyStore()).toEqual(EXPECTED_BLOCK());
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(storedKey()).toMatchObject({
      sharedSecret: token.sharedSecret,
      expires: token.expires,
      invitationVerifier: expect.any(String),
    });
  });

  test("refuses flags that differ from a kept configuration's key_store, writing nothing, and prints the command that writes them", async () => {
    expect((await accept()).exit).toBe("");
    fs.rmSync(keyFile);
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await accept(vaultFlags());
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("names no key store");
    expect(fs.readFileSync(configFile, "utf8")).toBe(before);
    expect(fs.existsSync(keyFile)).toBe(false);
    expect(vault.requests).toEqual([]);

    const [command = ""] = /^ {2}alcove config set .*$/m.exec(stderr) ?? [];
    const words = command.replaceAll('"', "").trim().split(" ").slice(1);
    expect((await run(words)).exit).toBe("");
    expect(writtenKeyStore()).toEqual(EXPECTED_BLOCK());
  });

  describe("into a kept configuration", () => {
    const isSecretWrite = (url: string | URL, init?: RequestInit): boolean =>
      init?.method === "POST" &&
      new URL(String(url)).pathname.includes("/data/");

    beforeEach(async () => {
      expect((await accept(vaultFlags())).exit).toBe("");
      vault.deleteCurrent();
    });

    test("the key saved in the empty secret keeps the invitation's expiry", async () => {
      const { exit, token } = await accept(vaultFlags());
      expect(exit).toBe("");
      expect(storedKey()).toMatchObject({
        sharedSecret: token.sharedSecret,
        expires: token.expires,
      });
    });

    test("a key save Vault cannot be reached for names the secret, and keeps exit 69", async () => {
      vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) => {
        if (isSecretWrite(url, init)) throw new TypeError("fetch failed");
        return vault.fetch(url, init);
      }) as typeof fetch);
      const { exit, stderr, token } = await accept(vaultFlags());
      expect(exit).toBe("exit:69");
      expect(stderr).toContain(`could not reach Vault at ${vault.address}`);
      expect(stderr).toContain(
        `while saving the key in the Vault secret secret/${vault.path}.`,
      );
      expect(occurrences(stderr, vault.address)).toBe(1);
      expect(stderr).toContain("Check the Vault address");
      expect(stderr).not.toContain(token.sharedSecret);
      expect(vault.stored()).toBeUndefined();
    });

    test("a key save Vault refuses the sign-in for names the secret, and keeps exit 64", async () => {
      const refused = (): Response =>
        new Response(JSON.stringify({ errors: ["permission denied"] }), {
          status: 403,
        });
      let signIns = 0;
      vi.stubGlobal("fetch", (async (url: string | URL, init?: RequestInit) => {
        if (String(url).includes("/auth/")) {
          signIns += 1;
          if (signIns > 1) return refused();
        }
        if (isSecretWrite(url, init)) return refused();
        return vault.fetch(url, init);
      }) as typeof fetch);
      const { exit, stderr, token } = await accept(vaultFlags());
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(`refused the sign-in for role ${vault.role}`);
      expect(stderr).toContain(
        `while saving the key in the Vault secret secret/${vault.path}.`,
      );
      expect(occurrences(stderr, vault.address)).toBe(1);
      expect(stderr).toContain("Check that the Vault role is bound");
      expect(stderr).not.toContain(token.sharedSecret);
      expect(vault.stored()).toBeUndefined();
    });
  });
});
