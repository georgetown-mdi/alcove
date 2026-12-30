import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { UsageError } from "@alcove/errors/errors";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  assertPathsSavable,
  assertSavablePathForm,
  assertUsablePathForm,
  credentialSettingsReplacedBy,
  pathsAsWritten,
  pathToWriteInConfigFile,
  rebaseConfigFilePaths,
  referencesNameOneFile,
  resolveConfigFilePath,
  resolveConfigFilePaths,
  resolveKeyStorePaths,
  settingsUnreadBy,
  warnOfNonPortableSavedPaths,
} from "@alcove/party-files/configFilePaths";

import { parentThroughLink, platformAbsolutePath } from "../../platformPaths";

let root: string;
let folder: string;
let elsewhere: string;
let configFile: string;
let cwd: string;

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-paths-")),
  );
  folder = path.join(root, "exchange");
  elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(folder);
  fs.mkdirSync(elsewhere);
  configFile = path.join(folder, "alcove.yaml");
  cwd = process.cwd();
  process.chdir(elsewhere);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(root, { recursive: true, force: true });
});

function captureConfigWarnings(): string[] {
  const warnings: string[] = [];
  vi.spyOn(getLogger("config"), "warn").mockImplementation(
    (...args: unknown[]) => {
      warnings.push(String(args[0]));
    },
  );
  return warnings;
}

const sftpSpec = (server: Record<string, unknown>): ExchangeSpec =>
  ({
    connection: {
      channel: "sftp",
      server: { host: "sftp.example.org", ...server },
      providerOptions: { nested: { key: "@opt/key" }, plain: "value" },
    },
    signing: { mode: "certificate", identityFile: "id.json" },
    keyStore: {
      backend: "vault",
      address: "https://vault.example.org",
      path: "alcove/x",
      auth: { method: "kubernetes", role: "r", serviceAccountToken: "@sa" },
    },
  }) as unknown as ExchangeSpec;

describe("resolveConfigFilePaths", () => {
  test("keeps an absolute path as written, a .. after a linked folder not collapsed", () => {
    fs.mkdirSync(path.join(root, "real", "sub"), { recursive: true });
    fs.symlinkSync(path.join(root, "real", "sub"), path.join(root, "link"));
    const written = `${root}/link/../pw`;
    const resolved = resolveConfigFilePaths(
      sftpSpec({ password: `@${written}` }),
      configFile,
    );
    if (resolved.connection.channel !== "sftp") throw new Error("not sftp");
    expect(resolved.connection.server.password).toBe(`@${written}`);
  });

  test("makes each relative path in the file absolute against its folder", () => {
    const absoluteKey = `@${platformAbsolutePath("/abs/id_ed25519")}`;
    const resolved = resolveConfigFilePaths(
      sftpSpec({
        password: "@secrets/pw",
        privateKey: absoluteKey,
        privateKeyPassphrase: "inline",
        hostKeyFingerprint: ["@pins/a", "SHA256:literal"],
        provision: { url: "https://p.example.org", auth: { bearer: "@b" } },
      }),
      configFile,
    );
    if (resolved.connection.channel !== "sftp") throw new Error("not sftp");
    const { server, providerOptions } = resolved.connection;
    expect(server.password).toBe(`@${path.join(folder, "secrets", "pw")}`);
    expect(server.privateKey).toBe(absoluteKey);
    expect(server.privateKeyPassphrase).toBe("inline");
    expect(server.hostKeyFingerprint).toEqual([
      `@${path.join(folder, "pins", "a")}`,
      "SHA256:literal",
    ]);
    expect(server.provision?.auth?.bearer).toBe(`@${path.join(folder, "b")}`);
    expect(providerOptions).toEqual({
      nested: { key: `@${path.join(folder, "opt", "key")}` },
      plain: "value",
    });
    expect(resolved.signing?.identityFile).toBe(path.join(folder, "id.json"));
    expect(resolved.keyStore?.auth.serviceAccountToken).toBe(
      `@${path.join(folder, "sa")}`,
    );
  });

  test("resolves the turn credentials", () => {
    const webrtc = resolveConfigFilePaths(
      {
        connection: {
          channel: "webrtc",
          server: { host: "peer.example.org" },
          turn: [
            { urls: ["turn:t.example.org"], credential: "@turn/pw" },
            { provider: "cloudflare", keyId: "k", apiToken: "@turn/token" },
          ],
        },
      } as unknown as ExchangeSpec,
      configFile,
    );
    expect(webrtc.connection).toMatchObject({
      turn: [
        { credential: `@${path.join(folder, "turn", "pw")}` },
        { apiToken: `@${path.join(folder, "turn", "token")}` },
      ],
    });
  });

  test("leaves a credential a flag replaces as written", () => {
    fs.mkdirSync(path.join(elsewhere, "secrets"));
    fs.writeFileSync(path.join(elsewhere, "secrets", "pw"), "old");
    const resolved = resolveConfigFilePaths(
      sftpSpec({ password: "@secrets/pw" }),
      configFile,
      credentialSettingsReplacedBy({ serverPassword: "x" }),
    );
    if (resolved.connection.channel !== "sftp") throw new Error("not sftp");
    expect(resolved.connection.server.password).toBe("@secrets/pw");
  });

  test("reads the folder's file and warns once, naming both, where the working directory holds a different file", () => {
    fs.mkdirSync(path.join(elsewhere, "secrets"));
    fs.writeFileSync(path.join(elsewhere, "secrets", "pw"), "old");
    const warnings = captureConfigWarnings();
    const run = () =>
      resolveConfigFilePaths(sftpSpec({ password: "@secrets/pw" }), configFile);
    const resolved = run();
    run();
    if (resolved.connection.channel !== "sftp") throw new Error("not sftp");
    expect(resolved.connection.server.password).toBe(
      `@${path.join(folder, "secrets", "pw")}`,
    );
    expect(warnings).toEqual([
      `connection.server.password in ${configFile} is written @secrets/pw, ` +
        `so this run reads ${path.join(folder, "secrets", "pw")}, beside the ` +
        `configuration. Earlier releases read ` +
        `${path.join(elsewhere, "secrets", "pw")}, from the working ` +
        "directory. If you meant that file, write its path in " +
        "connection.server.password.",
    ]);
    expect(warnings[0]).not.toContain("absolute");
  });

  test("escapes control characters in the setting name the warning repeats", () => {
    fs.mkdirSync(path.join(elsewhere, "secrets"));
    fs.writeFileSync(path.join(elsewhere, "secrets", "pw"), "old");
    const warnings = captureConfigWarnings();
    resolveConfigFilePath(
      configFile,
      "connection.provider_options.\x1b]0;T\x07\nkey",
      "secrets/pw",
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain("\x1b");
    expect(warnings[0]).not.toContain("\x07");
    expect(warnings[0]).not.toContain("\n");
    expect(warnings[0]).toContain("\\x1b]0;T\\x07\\x0akey");
  });

  test("names the joined path uncollapsed in the warning where the written path has a ..", () => {
    fs.mkdirSync(path.join(elsewhere, "sub"));
    fs.writeFileSync(path.join(elsewhere, "pw"), "old");
    const warnings = captureConfigWarnings();
    expect(
      resolveConfigFilePath(
        configFile,
        "connection.server.password",
        "sub/../pw",
      ),
    ).toBe(`${folder}${path.sep}sub/../pw`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      `connection.server.password in ${configFile} is written sub/../pw, so this run reads ${folder}${path.sep}sub/../pw, beside the configuration.`,
    );
  });

  test("leaves the settings a run does not read as written", () => {
    fs.mkdirSync(path.join(elsewhere, "secrets"));
    fs.writeFileSync(path.join(elsewhere, "secrets", "pw"), "old");
    fs.writeFileSync(path.join(elsewhere, "id.json"), "{}");
    const spec = sftpSpec({
      provision: {
        url: "https://p.example.org",
        auth: { bearer: "@secrets/pw" },
      },
    });
    spec.signing = { mode: "none", identityFile: "id.json" };
    const unread = settingsUnreadBy(spec, { serverProvision: {} });
    expect(unread).toContain("connection.server.provision");
    const warnings = captureConfigWarnings();
    const resolved = resolveConfigFilePaths(spec, configFile, unread);
    if (resolved.connection.channel !== "sftp") throw new Error("not sftp");
    expect(resolved.connection.server.provision?.auth?.bearer).toBe(
      "@secrets/pw",
    );
    expect(resolved.signing?.identityFile).toBe("id.json");
    expect(warnings).toEqual([]);
  });

  test("reads a signing identity file of the mode that signs with it, and warns of it", () => {
    fs.writeFileSync(path.join(elsewhere, "id.json"), "{}");
    const spec = sftpSpec({});
    expect(settingsUnreadBy(spec, {}).has("signing.identity_file")).toBe(false);
    const warnings = captureConfigWarnings();
    const resolved = resolveConfigFilePaths(
      spec,
      configFile,
      settingsUnreadBy(spec, {}),
    );
    expect(resolved.signing?.identityFile).toBe(path.join(folder, "id.json"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^signing\.identity_file in /);
  });

  test("reads the folder's file where it sits in both folders, and warns only while the two differ", () => {
    fs.writeFileSync(path.join(elsewhere, "id.json"), "{}");
    fs.writeFileSync(path.join(folder, "id.json"), "{}");
    const warnings = captureConfigWarnings();
    expect(
      resolveConfigFilePath(configFile, "signing.identity_file", "id.json"),
    ).toBe(path.join(folder, "id.json"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(path.join(elsewhere, "id.json"));
    fs.rmSync(path.join(elsewhere, "id.json"));
    process.chdir(folder);
    expect(
      resolveConfigFilePath(configFile, "signing.identity_file", "id.json"),
    ).toBe(path.join(folder, "id.json"));
    expect(warnings).toHaveLength(1);
  });
});

function refusalOf(body: () => unknown): string {
  try {
    body();
  } catch (err) {
    expect(err).toBeInstanceOf(UsageError);
    return sanitizeErrorForDisplay(err);
  }
  throw new Error("no refusal");
}

describe("a path in a form that cannot name its file here", () => {
  test
    .skipIf(process.platform === "win32")
    .each(["C:\\data\\id.json", "C:/data/id.json", "C:id.json", "c:"])(
    "refuses %j off Windows, naming the setting, the path and the folder",
    (written) => {
      const rendered = refusalOf(() =>
        resolveConfigFilePath(configFile, "signing.identity_file", written),
      );
      expect(rendered).toBe(
        `signing.identity_file in ${configFile} is written ${written}, ` +
          "which reads as a Windows drive path. Write the path where this " +
          "system sees the file (in a container, where the file is " +
          "mounted), or a path relative to the configuration's folder, " +
          `${folder}.` +
          (written === "C:id.json" || written === "c:"
            ? ` For a file of that name, write ./${written}.`
            : ""),
      );
      expect(rendered).not.toContain("cannot open");
    },
  );

  test.skipIf(process.platform === "win32")(
    "refuses an @path reference by its setting and the reference as written",
    () => {
      const rendered = refusalOf(() =>
        resolveConfigFilePaths(
          sftpSpec({ password: "@C:\\secrets\\pw" }),
          configFile,
        ),
      );
      expect(rendered).toContain(
        `connection.server.password in ${configFile} is written @C:\\secrets\\pw, which reads as a Windows drive path`,
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "leaves a setting the run does not read",
    () => {
      const resolved = resolveConfigFilePaths(
        sftpSpec({ password: "@C:\\secrets\\pw" }),
        configFile,
        new Set(["connection.server.password"]),
      );
      if (resolved.connection.channel !== "sftp") throw new Error("not sftp");
      expect(resolved.connection.server.password).toBe("@C:\\secrets\\pw");
    },
  );

  test
    .skipIf(process.platform === "win32")
    .each([
      "data/C:id.json",
      "./C:id.json",
      "back\\slash.json",
      "a\\:b.json",
      "1:id.json",
      "\\data\\id.json",
    ])("keeps the POSIX name %j", (written) => {
    expect(
      resolveConfigFilePath(configFile, "signing.identity_file", written),
    ).toBe(path.join(folder, written));
  });

  test.each([
    ["C:id.json", "a path from the current folder of a drive"],
    ["\\data\\id.json", "a path from the root of the current drive"],
    ["/data/id.json", "a path from the root of the current drive"],
  ])("refuses %j on Windows", (written, reason) => {
    const rendered = refusalOf(() =>
      assertUsablePathForm(
        configFile,
        "signing.identity_file",
        written,
        written,
        "win32",
      ),
    );
    expect(rendered).toBe(
      `signing.identity_file in ${configFile} is written ${written}, ` +
        `${reason}, not from the configuration's folder. Write the full ` +
        "path, starting with its drive letter, or a path relative to the " +
        `configuration's folder, ${folder}.`,
    );
  });

  test.each(["C:\\data\\id.json", "C:/data/id.json", "\\\\host\\share\\id"])(
    "keeps %j on Windows",
    (written) => {
      expect(() =>
        assertUsablePathForm(
          configFile,
          "signing.identity_file",
          written,
          written,
          "win32",
        ),
      ).not.toThrow();
    },
  );
});

describe("a path a command would save in a form the load refuses", () => {
  test.skipIf(process.platform === "win32")(
    "saves a drive form typed in the file's folder with ./ in front, and the load reads the file of that name",
    () => {
      process.chdir(folder);
      for (const given of ["C:id.json", "C:x"]) {
        const { written } = pathToWriteInConfigFile(
          configFile,
          "--identity-file",
          given,
        );
        expect(written).toBe(`./${given}`);
        expect(
          resolveConfigFilePath(configFile, "signing.identity_file", written),
        ).toBe(path.join(folder, given));
      }
    },
  );

  test
    .skipIf(process.platform === "win32")
    .each(["C:\\data\\id.json", "C:/data/id.json"])(
    "refuses %j typed in the file's folder off Windows, advising where the system sees the file and offering no file of that name",
    (given) => {
      process.chdir(folder);
      const rendered = refusalOf(() =>
        pathToWriteInConfigFile(configFile, "--identity-file", given),
      );
      expect(rendered).toBe(
        `--identity-file is ${given}, which reads as a Windows drive path. ` +
          "Write the path where this system sees the file (in a container, " +
          "where the file is mounted), or a path relative to the " +
          `configuration's folder, ${folder}. Nothing was written.`,
      );
      expect(rendered).not.toContain("For a file of that name");
    },
  );

  test.skipIf(process.platform === "win32")(
    "refuses a drive path typed in the file's folder in each setting a command writes, by flag",
    () => {
      process.chdir(folder);
      const refused = (spec: ExchangeSpec): string =>
        refusalOf(() => assertPathsSavable(spec, configFile));
      expect(refused(sftpSpec({ password: "@C:\\pw" }))).toContain(
        "--server-password is @C:\\pw, ",
      );
      const signing = sftpSpec({});
      signing.signing = {
        mode: "certificate",
        identityFile: "C:\\data\\id.json",
      };
      expect(refused(signing)).toContain(
        "--identity-file is C:\\data\\id.json, ",
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "saves a drive form reference typed in the file's folder in each setting a command writes",
    () => {
      process.chdir(folder);
      const saved = (spec: ExchangeSpec): ExchangeSpec =>
        rebaseConfigFilePaths(spec, configFile).spec;
      const connection = saved(sftpSpec({ password: "@C:pw" })).connection;
      if (connection.channel !== "sftp") throw new Error("not sftp");
      expect(connection.server.password).toBe("@./C:pw");
      const signing = sftpSpec({});
      signing.signing = { mode: "certificate", identityFile: "C:id.json" };
      expect(saved(signing).signing).toEqual({
        mode: "certificate",
        identityFile: "./C:id.json",
      });
      expect(() => assertPathsSavable(signing, configFile)).not.toThrow();
    },
  );

  test("refuses a root-relative path on Windows, naming the flag and the path as given", () => {
    const rendered = refusalOf(() =>
      assertSavablePathForm(
        configFile,
        "--identity-file",
        "\\data\\id.json",
        "\\data\\id.json",
        "\\data\\id.json",
        "win32",
      ),
    );
    expect(rendered).toBe(
      "--identity-file is \\data\\id.json, a path from the root of the " +
        "current drive, not from the configuration's folder. Write the full " +
        "path, starting with its drive letter, or a path relative to the " +
        `configuration's folder, ${folder}. Nothing was written.`,
    );
  });

  test.skipIf(process.platform === "win32")(
    "words the save refusal of a drive form off Windows as the load does",
    () => {
      const refused = (given: string, shown = given): string =>
        refusalOf(() =>
          assertSavablePathForm(
            configFile,
            "--identity-file",
            given,
            given,
            shown,
          ),
        );
      const instead =
        "Write the path where this system sees the file (in a container, " +
        `where the file is mounted), or a path relative to the configuration's folder, ${folder}.`;
      expect(refused("C:id.json")).toBe(
        "--identity-file is C:id.json, which reads as a Windows drive path. " +
          `${instead} Nothing was written.`,
      );
      expect(refused("C:\\data\\id.json")).toBe(
        "--identity-file is C:\\data\\id.json, which reads as a Windows drive " +
          `path. ${instead} Nothing was written.`,
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "words the load refusal of a drive-relative reference with the remedy for a file of that name",
    () => {
      const rendered = refusalOf(() =>
        resolveConfigFilePaths(sftpSpec({ password: "@C:pw" }), configFile),
      );
      expect(rendered).toContain(
        `connection.server.password in ${configFile} is written @C:pw, which reads as a Windows drive path. `,
      );
      expect(rendered).toMatch(/ For a file of that name, write @\.\/C:pw\.$/);
    },
  );

  test.skipIf(process.platform === "win32")(
    "saves ./C:id.json as typed, and the load reads the file of that name",
    () => {
      process.chdir(folder);
      expect(
        pathToWriteInConfigFile(configFile, "--identity-file", "./C:id.json")
          .written,
      ).toBe("./C:id.json");
      expect(
        resolveConfigFilePath(
          configFile,
          "signing.identity_file",
          "./C:id.json",
        ),
      ).toBe(path.join(folder, "C:id.json"));
    },
  );

  test.skipIf(process.platform === "win32")(
    "saves a drive form from outside the file's folder as the file it names there, which the load accepts",
    () => {
      const { written } = pathToWriteInConfigFile(
        configFile,
        "--identity-file",
        "C:id.json",
      );
      expect(written).toBe(path.join(elsewhere, "C:id.json"));
      expect(() =>
        assertSavablePathForm(
          configFile,
          "--identity-file",
          "C:id.json",
          written,
        ),
      ).not.toThrow();
    },
  );

  test("words a drive-relative path on Windows as the load does, from the current folder of a drive", () => {
    const rendered = refusalOf(() =>
      assertSavablePathForm(
        configFile,
        "--identity-file",
        "C:id.json",
        "C:id.json",
        "C:id.json",
        "win32",
      ),
    );
    expect(rendered).toBe(
      "--identity-file is C:id.json, a path from the current folder of a " +
        "drive, not from the configuration's folder. Write the full path, " +
        "starting with its drive letter, or a path relative to the " +
        `configuration's folder, ${folder}. Nothing was written.`,
    );
  });
});

describe("pathsAsWritten", () => {
  test("records each local path by setting as the file writes it", () => {
    const written = pathsAsWritten(
      sftpSpec({ password: "@../secrets/pw", hostKeyFingerprint: ["@pin"] }),
    );
    expect(written.get("connection.server.password")).toBe("@../secrets/pw");
    expect(written.get("connection.server.host_key_fingerprint[0]")).toBe(
      "@pin",
    );
    expect(written.get("signing.identity_file")).toBe("id.json");
    expect(written.get("key_store.auth.service_account_token")).toBe("@sa");
    expect(written.get("connection.provider_options.nested.key")).toBe(
      "@opt/key",
    );
  });
});

describe("resolveKeyStorePaths", () => {
  test("resolves the service account token and keeps its absence", () => {
    const keyStore = sftpSpec({}).keyStore;
    if (keyStore === undefined) throw new Error("no key store");
    expect(
      resolveKeyStorePaths(keyStore, configFile).auth.serviceAccountToken,
    ).toBe(`@${path.join(folder, "sa")}`);
    const absent = { ...keyStore, auth: { method: "kubernetes", role: "r" } };
    expect(
      resolveKeyStorePaths(absent as typeof keyStore, configFile).auth
        .serviceAccountToken,
    ).toBeUndefined();
  });
});

describe("rebaseConfigFilePaths", () => {
  test("rewrites a command-line path to name the same file from the file's folder", () => {
    const { spec: rebased, nonPortable } = rebaseConfigFilePaths(
      sftpSpec({ password: "@../exchange/pw", privateKey: "@~/id" }),
      configFile,
    );
    if (rebased.connection.channel !== "sftp") throw new Error("not sftp");
    expect(rebased.connection.server.password).toBe("@pw");
    expect(rebased.connection.server.privateKey).toBe("@~/id");
    expect(rebased.signing?.identityFile).toBe(path.join(elsewhere, "id.json"));
    expect(rebased.keyStore?.auth.serviceAccountToken).toBe(
      `@${path.join(elsewhere, "sa")}`,
    );
    expect(
      nonPortable.map(({ setting, saved }) => [setting, saved]).sort(),
    ).toEqual(
      [
        [
          "connection.provider_options.nested.key",
          `@${path.join(elsewhere, "opt", "key")}`,
        ],
        ["connection.server.private_key", "@~/id"],
        [
          "key_store.auth.service_account_token",
          `@${path.join(elsewhere, "sa")}`,
        ],
        ["signing.identity_file", path.join(elsewhere, "id.json")],
      ].sort(),
    );
  });

  test("rewrites a path inside the file's folder relative to it", () => {
    process.chdir(root);
    const { spec: rebased, nonPortable } = rebaseConfigFilePaths(
      sftpSpec({ password: "@exchange/pw" }),
      configFile,
    );
    if (rebased.connection.channel !== "sftp") throw new Error("not sftp");
    expect(rebased.connection.server.password).toBe("@pw");
    expect(nonPortable.map(({ setting }) => setting)).not.toContain(
      "connection.server.password",
    );
  });

  test("keeps a path as given when the working directory is the file's folder", () => {
    process.chdir(folder);
    expect(
      pathToWriteInConfigFile(
        "alcove.yaml",
        "--server-password",
        "./secrets/pw",
      ),
    ).toEqual({
      written: "./secrets/pw",
      outsideFolder: false,
      climbsAboveFolder: false,
    });
  });

  test("keeps a path typed in the file's folder that leaves it and comes back in, and lists it", () => {
    process.chdir(folder);
    fs.writeFileSync(path.join(folder, "pw"), "x");
    fs.writeFileSync(path.join(folder, "id.json"), "{}");
    const { spec: rebased, nonPortable } = rebaseConfigFilePaths(
      sftpSpec({ password: "@../exchange/pw" }),
      "alcove.yaml",
    );
    if (rebased.connection.channel !== "sftp") throw new Error("not sftp");
    expect(rebased.connection.server.password).toBe("@../exchange/pw");
    expect(rebased.signing?.identityFile).toBe("id.json");
    expect(nonPortable).toContainEqual({
      setting: "connection.server.password",
      saved: "@../exchange/pw",
      problem: "climbsAboveFolder",
    });
    expect(nonPortable.map(({ setting }) => setting)).not.toContain(
      "signing.identity_file",
    );
  });
});

describe("warnOfNonPortableSavedPaths", () => {
  test("names the setting and the saved path, and does not warn of none", () => {
    const warnings = captureConfigWarnings();
    warnOfNonPortableSavedPaths(configFile, []);
    expect(warnings).toEqual([]);
    warnOfNonPortableSavedPaths(configFile, [
      {
        setting: "signing.identity_file",
        saved: "/elsewhere/id.json",
        problem: "outsideFolder",
      },
      {
        setting: "connection.server.password",
        saved: "@../exchange/pw",
        problem: "climbsAboveFolder",
      },
    ]);
    expect(warnings).toEqual([
      `signing.identity_file in ${configFile} is saved as /elsewhere/id.json, ` +
        "because the file is outside the configuration's folder. It will not " +
        "be found if the configuration is used on another machine or mounted " +
        "in a container. Moving the file into the folder keeps the " +
        "configuration portable.",
      `connection.server.password in ${configFile} is saved as ` +
        "@../exchange/pw, which leaves the configuration's folder and comes " +
        "back in by the folder's name. It will not be found if the folder " +
        "is renamed or mounted under another name. To keep the configuration " +
        'portable, change it to a path from the folder with no "..".',
    ]);
  });
});

describe("a relative path through a linked folder and a .. segment", () => {
  /**
   * A folder `real` under the root, with `elsewhere/link` leading to its
   * `sub`; the folder `elsewhere/link/..` opens.
   */
  function linkToSub(real: string): string {
    const target = path.join(root, real, "sub");
    const link = path.join(elsewhere, "link");
    fs.mkdirSync(target, { recursive: true });
    fs.symlinkSync(target, link);
    return parentThroughLink(link, target);
  }

  test("reads the file the system opens where the working directory is the file's folder", () => {
    linkToSub("d");
    const target = path.join(root, "d", "sub");
    const link = path.join(folder, "link");
    fs.symlinkSync(target, link);
    fs.writeFileSync(path.join(parentThroughLink(link, target), "x"), "system");
    process.chdir(folder);
    const resolved = resolveConfigFilePath(
      "alcove.yaml",
      "signing.identity_file",
      "link/../x",
    );
    expect(fs.readFileSync(resolved, "utf8")).toBe("system");
  });

  test("is no conflict where a link in each folder leads to one folder", () => {
    fs.mkdirSync(path.join(folder, "sub"));
    fs.writeFileSync(path.join(folder, "x"), "x");
    fs.symlinkSync(path.join(folder, "sub"), path.join(folder, "link"));
    fs.symlinkSync(path.join(folder, "sub"), path.join(elsewhere, "link"));
    const warnings = captureConfigWarnings();
    expect(
      resolveConfigFilePath(configFile, "signing.identity_file", "link/../x"),
    ).toBe(`${folder}${path.sep}link/../x`);
    expect(warnings).toEqual([]);
  });

  test("names the file the system opens in a warning", () => {
    fs.writeFileSync(path.join(linkToSub("e"), "x"), "other");
    fs.writeFileSync(path.join(folder, "x"), "folder");
    fs.mkdirSync(path.join(folder, "sub"));
    fs.symlinkSync(path.join(folder, "sub"), path.join(folder, "link"));
    const warnings = captureConfigWarnings();
    const resolved = resolveConfigFilePath(
      configFile,
      "signing.identity_file",
      "link/../x",
    );
    expect(fs.readFileSync(resolved, "utf8")).toBe("folder");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`${folder}${path.sep}link/../x`);
    expect(warnings[0]).toContain(`${elsewhere}${path.sep}link/../x`);
  });

  test("tells a flag's reference from a kept one by the file", () => {
    const opened = linkToSub("e");
    const other = opened === elsewhere ? path.join(root, "e") : elsewhere;
    fs.writeFileSync(path.join(root, "e", "tok"), "t");
    fs.writeFileSync(path.join(elsewhere, "tok"), "t");
    expect(
      referencesNameOneFile(
        `@${path.join(opened, "tok")}`,
        configFile,
        "@link/../tok",
      ),
    ).toBe(true);
    expect(
      referencesNameOneFile(
        `@${path.join(other, "tok")}`,
        configFile,
        "@link/../tok",
      ),
    ).toBe(false);
  });

  test("writes a command-line path to read the same file from the file's folder", () => {
    fs.writeFileSync(path.join(linkToSub("d"), "id.json"), "system");
    const { written } = pathToWriteInConfigFile(
      configFile,
      "--identity-file",
      "link/../id.json",
    );
    expect(
      fs.readFileSync(
        resolveConfigFilePath(configFile, "signing.identity_file", written),
        "utf8",
      ),
    ).toBe("system");
  });

  test("resolves the settings of a file named through a link and a .. against the folder the system opened", () => {
    const opened = linkToSub("d");
    fs.writeFileSync(path.join(opened, "alcove.yaml"), "x");
    fs.writeFileSync(path.join(opened, "pw"), "system");
    const resolved = resolveConfigFilePath(
      "link/../alcove.yaml",
      "connection.server.password",
      "pw",
    );
    expect(fs.readFileSync(resolved, "utf8")).toBe("system");
  });
});
