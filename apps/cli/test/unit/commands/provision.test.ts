import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { ConnectionError, UsageError } from "@alcove/errors/errors";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  assertNoProvisionConflicts,
  provisionConfigAndKey,
  provisionConfigAndStoredKey,
  provisionLeftConfigOnDisk,
} from "../../../src/commands/provision";
import {
  persistExpectedPartnerDeduplicate,
  saveConfig,
} from "../../../src/config";
import { loadKeyFile } from "../../../src/keyFile";
import {
  KeyStoreWriteConflictError,
  type KeyStore,
} from "../../../src/keyStore";
import { renderFailureForOperator } from "../../../src/util/exit";

// 43-char base64url token satisfying the sharedSecret format constraint.
const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function sampleSpec(): ExchangeSpec {
  return {
    connection: { channel: "filedrop", path: "/mnt/share" },
    linkageTerms: getDefaultLinkageTerms("Test Party"),
  };
}

let dir: string;
let configPath: string;
let keyPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-provision-"));
  configPath = path.join(dir, "alcove.yaml");
  keyPath = path.join(dir, ".alcove.key");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// --- conflict detection ------------------------------------------------------

test("provisionConfigAndKey reports a pre-existing config file and writes nothing", () => {
  fs.writeFileSync(configPath, "channel: filedrop\n");
  expect(() =>
    provisionConfigAndKey(
      { write: sampleSpec() },
      { sharedSecret: TOKEN },
      { configPath, keyPath },
    ),
  ).toThrow(configPath);
  expect(fs.readFileSync(configPath, "utf8")).toBe("channel: filedrop\n");
  expect(fs.existsSync(keyPath)).toBe(false);
});

test("provisionConfigAndKey reports a pre-existing key file and writes nothing", () => {
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  expect(() =>
    provisionConfigAndKey(
      { write: sampleSpec() },
      { sharedSecret: TOKEN },
      { configPath, keyPath },
    ),
  ).toThrow(keyPath);
  expect(fs.existsSync(configPath)).toBe(false);
});

test("assertNoProvisionConflicts reports the conflicting path before any write", () => {
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  expect(() => assertNoProvisionConflicts({ configPath, keyPath })).toThrow(
    keyPath,
  );
});

type Route = "quick-exchange-save" | "online-invite";

const ROUTE_STEPS: { readonly [R in Route]: string } = {
  "quick-exchange-save":
    ". To run the exchange the existing files set up, run 'alcove exchange'",
  "online-invite":
    ". To make a new invitation from the existing configuration, run " +
    "'alcove invite' without a URL, after removing its key file",
};

const OFFLINE_INVITE_STEP_WITHOUT_KEY_FILE =
  ". To make a new invitation from the existing configuration, run " +
  "'alcove invite' without a URL";

const ELSEWHERE = "or pass --config-file / --key-file to write elsewhere";

function refusalFor(route?: Route): string {
  try {
    assertNoProvisionConflicts({ configPath, keyPath }, undefined, route);
  } catch (err) {
    return (err as Error).message;
  }
  return "";
}

test("the quick exchange's refusal of an existing configuration alone leaves the refusal without a step", () => {
  fs.writeFileSync(configPath, "channel: filedrop\n");
  const generic = `refusing to overwrite existing file: ${configPath}; move or remove it, ${ELSEWHERE}`;
  expect(refusalFor("quick-exchange-save")).toBe(generic);
  expect(refusalFor()).toBe(generic);
});

test("the online invite's refusal of an existing configuration alone names the offline invite without the key file's removal", () => {
  fs.writeFileSync(configPath, "channel: filedrop\n");
  const generic = `refusing to overwrite existing file: ${configPath}; move or remove it, ${ELSEWHERE}`;
  expect(refusalFor("online-invite")).toBe(
    `${generic}${OFFLINE_INVITE_STEP_WITHOUT_KEY_FILE}`,
  );
  expect(refusalFor()).toBe(generic);
});

test.each<Route>(["quick-exchange-save", "online-invite"])(
  "the %s refusal of an existing key file alone leaves the refusal without a step",
  (route) => {
    fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
    const generic = `refusing to overwrite existing file: ${keyPath}; move or remove it, ${ELSEWHERE}`;
    expect(refusalFor(route)).toBe(generic);
    expect(refusalFor()).toBe(generic);
  },
);

test.each<Route>(["quick-exchange-save", "online-invite"])(
  "the %s refusal of an existing configuration and key file adds that command's step",
  (route) => {
    fs.writeFileSync(configPath, "channel: filedrop\n");
    fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
    const generic = `refusing to overwrite existing files: ${configPath}, ${keyPath}; move or remove it, ${ELSEWHERE}`;
    expect(refusalFor()).toBe(generic);
    expect(refusalFor(route)).toBe(`${generic}${ROUTE_STEPS[route]}`);
  },
);

test("assertNoProvisionConflicts passes when neither target exists", () => {
  expect(() =>
    assertNoProvisionConflicts({ configPath, keyPath }),
  ).not.toThrow();
});

test("provisionConfigAndKey rejects the same path for config and key", () => {
  const both = path.join(dir, "shared.yaml");
  expect(() =>
    provisionConfigAndKey(
      { write: sampleSpec() },
      { sharedSecret: TOKEN },
      { configPath: both, keyPath: both },
    ),
  ).toThrow(UsageError);
  // Nothing is written: the key write would otherwise clobber the config.
  expect(fs.existsSync(both)).toBe(false);
});

test("assertNoProvisionConflicts rejects the same path for config and key", () => {
  // Caught up front, before any network activity, with two spellings of one
  // file treated as the same path.
  const both = path.join(dir, "shared.yaml");
  fs.mkdirSync(path.join(dir, "sub"));
  expect(() =>
    assertNoProvisionConflicts({
      configPath: both,
      keyPath: `${dir}/sub/../shared.yaml`,
    }),
  ).toThrow(UsageError);
});

// --- key file writing --------------------------------------------------------

test("provisionConfigAndKey writes a key file with expires when set", () => {
  provisionConfigAndKey(
    { write: sampleSpec() },
    { sharedSecret: TOKEN, expires: "2028-06-01T12:00:00.000Z" },
    { configPath, keyPath },
  );
  const key = loadKeyFile(keyPath);
  expect(key?.sharedSecret).toBe(TOKEN);
  expect(key?.expires).toBe("2028-06-01T12:00:00.000Z");
});

test("provisionConfigAndKey omits expires when absent", () => {
  provisionConfigAndKey(
    { write: sampleSpec() },
    { sharedSecret: TOKEN },
    { configPath, keyPath },
  );
  expect(fs.readFileSync(keyPath, "utf8")).not.toContain("expires");
  expect(loadKeyFile(keyPath)?.expires).toBeUndefined();
});

test.skipIf(process.platform === "win32")(
  "provisionConfigAndKey writes the key file with mode 0600",
  () => {
    // Windows uses a restricted ACL, not POSIX mode bits; fs.statSync reports a
    // synthetic mode there, so this assertion is Unix-only (mirrors saveKeyFile).
    provisionConfigAndKey(
      { write: sampleSpec() },
      { sharedSecret: TOKEN },
      { configPath, keyPath },
    );
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
  },
);

// --- both files / defaults ---------------------------------------------------

test("provisionConfigAndKey writes both files and returns the resolved paths", () => {
  const result = provisionConfigAndKey(
    { write: sampleSpec() },
    { sharedSecret: TOKEN },
    { configPath, keyPath },
  );
  expect(result).toEqual({ configPath, keyPath });
  expect(fs.existsSync(configPath)).toBe(true);
  expect(loadKeyFile(keyPath)?.sharedSecret).toBe(TOKEN);
});

// --- rollback ----------------------------------------------------------------

test("provisionConfigAndKey rolls back the written config when the key write fails", () => {
  // A malformed token makes saveKeyFile throw -- but only after saveConfig has
  // already written the config (config is written first), so this exercises the
  // catch block's rollback rather than the up-front conflict gate.
  expect(() =>
    provisionConfigAndKey(
      { write: sampleSpec() },
      { sharedSecret: "too-short" },
      { configPath, keyPath },
    ),
  ).toThrow("base64url-encoded 32-byte value");
  expect(fs.existsSync(configPath)).toBe(false);
  expect(fs.existsSync(keyPath)).toBe(false);
});

function specWithPassword(): ExchangeSpec {
  return {
    connection: {
      channel: "sftp",
      server: { host: "h", username: "alice", password: "pw" },
    },
    linkageTerms: getDefaultLinkageTerms("Test Party"),
  };
}

test("provisionConfigAndKey warns about a saved credential once the key is written", () => {
  const warnings: string[] = [];
  provisionConfigAndKey(
    { write: specWithPassword() },
    { sharedSecret: TOKEN },
    { configPath, keyPath },
    { savedConfigWarning: { log: { warn: (m) => warnings.push(m) } } },
  );
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("connection.server.password");
});

test("provisionConfigAndKey does not warn about a config the key-write failure removed", () => {
  const warnings: string[] = [];
  expect(() =>
    provisionConfigAndKey(
      { write: specWithPassword() },
      { sharedSecret: "too-short" },
      { configPath, keyPath },
      { savedConfigWarning: { log: { warn: (m) => warnings.push(m) } } },
    ),
  ).toThrow("base64url-encoded 32-byte value");
  expect(fs.existsSync(configPath)).toBe(false);
  expect(warnings).toEqual([]);
});

function specWithIdentityFileOutside(): ExchangeSpec {
  return {
    ...sampleSpec(),
    signing: {
      mode: "certificate",
      identityFile: path.join(os.tmpdir(), "alcove-outside-folder", "id.json"),
    },
  };
}

test("provisionConfigAndKey warns once of a path saved outside the folder, after the key is written", () => {
  const warnings: string[] = [];
  provisionConfigAndKey(
    { write: specWithIdentityFileOutside() },
    { sharedSecret: TOKEN },
    { configPath, keyPath },
    { savedConfigWarning: { log: { warn: (m) => warnings.push(m) } } },
  );
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("signing.identity_file");
  expect(warnings[0]).toContain("is saved as");
});

test("provisionConfigAndKey does not warn of a path saved outside the folder in a config the key-write failure removed", () => {
  const warnings: string[] = [];
  expect(() =>
    provisionConfigAndKey(
      { write: specWithIdentityFileOutside() },
      { sharedSecret: "too-short" },
      { configPath, keyPath },
      { savedConfigWarning: { log: { warn: (m) => warnings.push(m) } } },
    ),
  ).toThrow("base64url-encoded 32-byte value");
  expect(fs.existsSync(configPath)).toBe(false);
  expect(warnings).toEqual([]);
});

test("provisionConfigAndKey warns once, after the key is written, of a path typed in the folder that comes back in by its name", () => {
  const warnings: string[] = [];
  const previous = process.cwd();
  process.chdir(dir);
  try {
    provisionConfigAndKey(
      {
        write: {
          ...sampleSpec(),
          signing: {
            mode: "certificate",
            identityFile: `../${path.basename(dir)}/id.json`,
          },
        },
      },
      { sharedSecret: TOKEN },
      { configPath, keyPath },
      { savedConfigWarning: { log: { warn: (m) => warnings.push(m) } } },
    );
  } finally {
    process.chdir(previous);
  }
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("signing.identity_file");
  expect(warnings[0]).toContain("comes back in by the folder's name");
});

test("provisionConfigAndKey leaves the error unmarked when the rollback succeeds", () => {
  // The negative half of the marking contract: the config really was removed, so
  // a caller's report is right to name it as never having reached disk.
  let thrown: unknown;
  try {
    provisionConfigAndKey(
      { write: sampleSpec() },
      { sharedSecret: "too-short" },
      { configPath, keyPath },
    );
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(Error);
  expect(provisionLeftConfigOnDisk(thrown)).toBe(false);
  expect(fs.existsSync(configPath)).toBe(false);
});

test("provisionConfigAndKey marks the error when the config rollback also fails", () => {
  // The key write fails for real (the malformed token above); its rollback is
  // stubbed, because no portable filesystem state makes a removal fail while the
  // write that placed the file, in the same directory moments earlier,
  // succeeds. What the caller must be able to tell apart is the two files'
  // outcomes: the key never landed, the config did and is still there.
  const realRmSync = fs.rmSync;
  const rmSpy = vi.spyOn(fs, "rmSync").mockImplementation(((
    target: fs.PathLike,
    options?: fs.RmOptions,
  ) => {
    if (target === configPath)
      throw Object.assign(new Error("EACCES: permission denied, unlink"), {
        code: "EACCES",
      });
    return realRmSync(target, options);
  }) as typeof fs.rmSync);
  try {
    let thrown: unknown;
    try {
      provisionConfigAndKey(
        { write: sampleSpec() },
        { sharedSecret: "too-short" },
        { configPath, keyPath },
      );
    } catch (err) {
      thrown = err;
    }
    // The key-write error still propagates: the failed rollback is recorded on
    // it, never substituted for it.
    expect((thrown as Error).message).toContain("base64url-encoded 32-byte");
    expect(provisionLeftConfigOnDisk(thrown)).toBe(true);
    expect(
      provisionLeftConfigOnDisk(new Error("setup failed", { cause: thrown })),
    ).toBe(true);
    expect(
      provisionLeftConfigOnDisk(
        new ConnectionError("the message send failed", "transport", {
          cause: thrown,
        }),
      ),
    ).toBe(true);
    expect(fs.existsSync(configPath)).toBe(true);
    expect(fs.existsSync(keyPath)).toBe(false);
  } finally {
    rmSpy.mockRestore();
  }
});

describe("provisionConfigAndStoredKey on a key write another writer won", () => {
  const conflictingStore = {
    kind: "vault",
    location: "the Vault secret secret/alcove/agency-b",
    save: () =>
      Promise.reject(new KeyStoreWriteConflictError("check-and-set refused")),
  } as unknown as KeyStore;
  const provision = async (): Promise<unknown> => {
    try {
      await provisionConfigAndStoredKey(
        { writingFor: "this invitation", rerun: "run 'alcove invite' again" },
        { write: sampleSpec() },
        { sharedSecret: TOKEN },
        conflictingStore,
        configPath,
      );
    } catch (err) {
      return err;
    }
    throw new Error("the key write did not fail");
  };

  test("states that nothing was written where the configuration was removed", async () => {
    const thrown = await provision();
    expect((thrown as Error).message).toContain("so nothing was written");
    expect(renderFailureForOperator(thrown)).not.toContain("left on disk");
    expect(fs.existsSync(configPath)).toBe(false);
  });

  test("names the configuration left behind where removing it failed", async () => {
    const realRmSync = fs.rmSync;
    const rmSpy = vi.spyOn(fs, "rmSync").mockImplementation(((
      target: fs.PathLike,
      options?: fs.RmOptions,
    ) => {
      if (target === configPath)
        throw Object.assign(new Error("EACCES: permission denied, unlink"), {
          code: "EACCES",
        });
      return realRmSync(target, options);
    }) as typeof fs.rmSync);
    try {
      const thrown = await provision();
      expect(thrown).toBeInstanceOf(UsageError);
      expect((thrown as Error).message).toContain("so the key was not saved");
      expect(provisionLeftConfigOnDisk(thrown)).toBe(true);
      expect(renderFailureForOperator(thrown)).toContain(
        `The configuration ${configPath} was left on disk with no key, ` +
          "because removing it failed. Remove it before you run this " +
          "command again.",
      );
      expect(fs.existsSync(configPath)).toBe(true);
    } finally {
      rmSpy.mockRestore();
    }
  });
});

test("provisionConfigAndStoredKey on a kept configuration says the key was not saved, as reusing it may have edited it", async () => {
  fs.writeFileSync(configPath, "channel: filedrop\n");
  const conflictingStore = {
    kind: "vault",
    location: "the Vault secret secret/alcove/agency-b",
    save: () =>
      Promise.reject(new KeyStoreWriteConflictError("check-and-set refused")),
  } as unknown as KeyStore;
  let thrown: unknown;
  try {
    await provisionConfigAndStoredKey(
      { writingFor: "this invitation", rerun: "run 'alcove invite' again" },
      { reuse: (kept) => fs.appendFileSync(kept, "# edited\n") },
      { sharedSecret: TOKEN },
      conflictingStore,
      configPath,
    );
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(UsageError);
  expect((thrown as Error).message).toContain("so the key was not saved");
  expect((thrown as Error).message).not.toContain("nothing was written");
  expect(provisionLeftConfigOnDisk(thrown)).toBe(false);
  expect(fs.readFileSync(configPath, "utf8")).toContain("# edited");
});

test.skipIf(process.platform === "win32")(
  "provisionConfigAndKey writes no key file when the config write fails",
  () => {
    // Induce a config-write failure with a non-writable destination directory.
    // POSIX-permission-based; Windows ignores the directory mode, so Unix-only.
    const ro = path.join(dir, "ro");
    fs.mkdirSync(ro);
    fs.chmodSync(ro, 0o500); // r-x: lstat sees children as absent, but writes EACCES
    try {
      const badConfig = path.join(ro, "alcove.yaml");
      // keyPath is in a writable directory; it must stay unwritten because the
      // config write fails first (saveConfig runs before saveKeyFile).
      expect(() =>
        provisionConfigAndKey(
          { write: sampleSpec() },
          { sharedSecret: TOKEN },
          { configPath: badConfig, keyPath },
        ),
      ).toThrow();
      expect(fs.existsSync(badConfig)).toBe(false);
      expect(fs.existsSync(keyPath)).toBe(false);
    } finally {
      fs.chmodSync(ro, 0o700); // restore so afterEach cleanup can remove it
    }
  },
);

// --- reusing an existing config ----------------------------------------------

test("provisionConfigAndKey reusing a config writes only the key, keeping the config", () => {
  const original = "channel: filedrop\npath: /mnt/share\n# user-authored\n";
  fs.writeFileSync(configPath, original);
  const result = provisionConfigAndKey(
    { reuse: () => {} },
    { sharedSecret: TOKEN },
    { configPath, keyPath },
  );
  expect(result).toEqual({ configPath, keyPath });
  expect(fs.readFileSync(configPath, "utf8")).toBe(original);
  expect(loadKeyFile(keyPath)?.sharedSecret).toBe(TOKEN);
});

test("provisionConfigAndKey reusing a config still rejects a pre-existing key file", () => {
  fs.writeFileSync(configPath, "channel: filedrop\npath: /mnt/share\n");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  expect(() =>
    provisionConfigAndKey(
      { reuse: () => {} },
      { sharedSecret: TOKEN },
      { configPath, keyPath },
    ),
  ).toThrow(keyPath);
  expect(fs.readFileSync(configPath, "utf8")).toBe(
    "channel: filedrop\npath: /mnt/share\n",
  );
});

test("provisionConfigAndKey reusing a config does not delete the config when the key write fails", () => {
  const original = "channel: filedrop\npath: /mnt/share\n";
  fs.writeFileSync(configPath, original);
  // A malformed token makes saveKeyFile throw; the reused config must survive
  // (the rollback only removes a config THIS call wrote, never the user's).
  expect(() =>
    provisionConfigAndKey(
      { reuse: () => {} },
      { sharedSecret: "too-short" },
      { configPath, keyPath },
    ),
  ).toThrow("base64url-encoded 32-byte value");
  expect(fs.readFileSync(configPath, "utf8")).toBe(original);
  expect(fs.existsSync(keyPath)).toBe(false);
});

test("provisionConfigAndKey reusing a config aborts when the config was removed, writing no key", () => {
  // The caller reconciled a config for reuse, but it was deleted in the window
  // before this call. Writing the key would orphan it (a key with no matching
  // config), so the re-gate must abort -- nothing written -- rather than leave
  // inconsistent on-disk state. (configPath does not exist in this test.)
  expect(() =>
    provisionConfigAndKey(
      { reuse: () => {} },
      { sharedSecret: TOKEN },
      { configPath, keyPath },
    ),
  ).toThrow(UsageError);
  expect(fs.existsSync(configPath)).toBe(false);
  expect(fs.existsSync(keyPath)).toBe(false);
});

test("assertNoProvisionConflicts can check only the key path (accept reconciles the config)", () => {
  fs.writeFileSync(configPath, "channel: filedrop\n");
  // A pre-existing config does not trip the gate when only the key is checked.
  expect(() =>
    assertNoProvisionConflicts({ configPath, keyPath }, ["key"]),
  ).not.toThrow();
  // ... but a pre-existing key still does.
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  expect(() =>
    assertNoProvisionConflicts({ configPath, keyPath }, ["key"]),
  ).toThrow(keyPath);
});

test("assertNoProvisionConflicts can check only the config path (online invite warns on the key)", () => {
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  // A pre-existing key does not trip the gate when only the config is checked.
  expect(() =>
    assertNoProvisionConflicts({ configPath, keyPath }, ["config"]),
  ).not.toThrow();
  // ... but a pre-existing config still does.
  fs.writeFileSync(configPath, "channel: filedrop\n");
  expect(() =>
    assertNoProvisionConflicts({ configPath, keyPath }, ["config"]),
  ).toThrow(configPath);
});

test("assertNoProvisionConflicts keeps the same-path guard even when narrowing the check", () => {
  const both = path.join(dir, "shared.yaml");
  // Neither file exists, but config and key resolve to one path: the same-path
  // guard must still fire regardless of which targets are checked.
  expect(() =>
    assertNoProvisionConflicts({ configPath: both, keyPath: both }, ["key"]),
  ).toThrow(UsageError);
});

// --- create-if-absent and record order ---------------------------------------

/**
 * Run `fn` with `hidden` reported absent to every lstat, as though the file
 * appeared only after the conflict gate looked.
 */
function withFileAppearingAfterGate<T>(hidden: string, fn: () => T): T {
  const realLstat = fs.lstatSync;
  const spy = vi.spyOn(fs, "lstatSync").mockImplementation(((
    target: fs.PathLike,
    options?: fs.StatSyncOptions,
  ) => {
    if (target === hidden)
      throw Object.assign(new Error("ENOENT: no such file or directory"), {
        code: "ENOENT",
      });
    return realLstat(target, options);
  }) as typeof fs.lstatSync);
  try {
    return fn();
  } finally {
    spy.mockRestore();
  }
}

test("provisionConfigAndKey refuses a config that appears after the gate, leaving it as it was", () => {
  fs.writeFileSync(configPath, "appeared: late\n");
  withFileAppearingAfterGate(configPath, () =>
    expect(() =>
      provisionConfigAndKey(
        { write: sampleSpec() },
        { sharedSecret: TOKEN },
        { configPath, keyPath },
      ),
    ).toThrow(`refusing to overwrite existing file: ${configPath}`),
  );
  expect(fs.readFileSync(configPath, "utf8")).toBe("appeared: late\n");
  expect(fs.existsSync(keyPath)).toBe(false);
});

test("provisionConfigAndKey refuses a key that appears after the gate and removes the config it wrote", () => {
  fs.writeFileSync(keyPath, "appeared late\n");
  withFileAppearingAfterGate(keyPath, () =>
    expect(() =>
      provisionConfigAndKey(
        { write: sampleSpec() },
        { sharedSecret: TOKEN },
        { configPath, keyPath },
      ),
    ).toThrow(`refusing to overwrite existing file: ${keyPath}`),
  );
  expect(fs.readFileSync(keyPath, "utf8")).toBe("appeared late\n");
  expect(fs.existsSync(configPath)).toBe(false);
});

test("provisionConfigAndKey reusing a config writes the records before the key", () => {
  fs.writeFileSync(configPath, "channel: filedrop\n");
  const keyExistedAtRefresh: boolean[] = [];
  provisionConfigAndKey(
    {
      reuse: (kept) => {
        expect(kept).toBe(configPath);
        keyExistedAtRefresh.push(fs.existsSync(keyPath));
      },
    },
    { sharedSecret: TOKEN },
    { configPath, keyPath },
  );
  expect(keyExistedAtRefresh).toEqual([false]);
  expect(loadKeyFile(keyPath)?.sharedSecret).toBe(TOKEN);
});

test("provisionConfigAndKey reusing a config writes no key when a record write fails", () => {
  fs.writeFileSync(configPath, "channel: filedrop\n");
  expect(() =>
    provisionConfigAndKey(
      {
        reuse: () => {
          throw new Error("record write failed");
        },
      },
      { sharedSecret: TOKEN },
      { configPath, keyPath },
    ),
  ).toThrow("record write failed");
  expect(fs.existsSync(keyPath)).toBe(false);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a reused config in a read-only directory leaves no key, and the rerun succeeds once it is writable",
  () => {
    const confDir = path.join(dir, "conf");
    fs.mkdirSync(confDir);
    const keptConfig = path.join(confDir, "alcove.yaml");
    saveConfig(keptConfig, sampleSpec());
    const provision = () =>
      provisionConfigAndKey(
        { reuse: (kept) => persistExpectedPartnerDeduplicate(kept, true) },
        { sharedSecret: TOKEN },
        { configPath: keptConfig, keyPath },
      );
    fs.chmodSync(confDir, 0o555);
    try {
      expect(provision).toThrow(/EACCES/);
      expect(fs.existsSync(keyPath)).toBe(false);
    } finally {
      fs.chmodSync(confDir, 0o755);
    }
    provision();
    expect(loadKeyFile(keyPath)?.sharedSecret).toBe(TOKEN);
    expect(fs.readFileSync(keptConfig, "utf8")).toContain(
      "expected_partner_deduplicate",
    );
  },
);
