import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { ExchangeSpec } from "@alcove/core";
import { UsageError } from "@alcove/core";

import {
  credentialSettingsReplacedBy,
  pathsAsWritten,
  pathToWriteInConfigFile,
  rebaseConfigFilePaths,
  referencesNameOneFile,
  resolveConfigFilePath,
  resolveConfigFilePaths,
  resolveKeyStorePaths,
  settingsUnreadBy,
} from "../../../src/config/configFilePaths";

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
  process.chdir(cwd);
  fs.rmSync(root, { recursive: true, force: true });
});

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
    const resolved = resolveConfigFilePaths(
      sftpSpec({
        password: "@secrets/pw",
        privateKey: "@/abs/id_ed25519",
        privateKeyPassphrase: "inline",
        hostKeyFingerprint: ["@pins/a", "SHA256:literal"],
        provision: { url: "https://p.example.org", auth: { bearer: "@b" } },
      }),
      configFile,
    );
    if (resolved.connection.channel !== "sftp") throw new Error("not sftp");
    const { server, providerOptions } = resolved.connection;
    expect(server.password).toBe(`@${path.join(folder, "secrets", "pw")}`);
    expect(server.privateKey).toBe("@/abs/id_ed25519");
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

  test("stops naming both paths where the working directory holds a different file", () => {
    fs.mkdirSync(path.join(elsewhere, "secrets"));
    fs.writeFileSync(path.join(elsewhere, "secrets", "pw"), "old");
    const run = () =>
      resolveConfigFilePaths(sftpSpec({ password: "@secrets/pw" }), configFile);
    expect(run).toThrow(UsageError);
    expect(run).toThrow("connection.server.password");
    expect(run).toThrow(path.join(folder, "secrets", "pw"));
    expect(run).toThrow(path.join(elsewhere, "secrets", "pw"));
  });

  test("names the joined path uncollapsed in the refusal where the written path has a ..", () => {
    fs.mkdirSync(path.join(elsewhere, "sub"));
    fs.writeFileSync(path.join(elsewhere, "pw"), "old");
    const run = () =>
      resolveConfigFilePath(
        configFile,
        "connection.server.password",
        "sub/../pw",
      );
    expect(run).toThrow(
      `connection.server.password in ${configFile} names sub/../pw, which resolves to ${folder}${path.sep}sub/../pw against the configuration file's folder`,
    );
  });

  test("names a reference in the refusal as the file writes it, with its @", () => {
    fs.mkdirSync(path.join(elsewhere, "secrets"));
    fs.writeFileSync(path.join(elsewhere, "secrets", "pw"), "old");
    const run = () =>
      resolveConfigFilePaths(sftpSpec({ password: "@secrets/pw" }), configFile);
    expect(run).toThrow("names @secrets/pw, which resolves to");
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
    const resolved = resolveConfigFilePaths(spec, configFile, unread);
    if (resolved.connection.channel !== "sftp") throw new Error("not sftp");
    expect(resolved.connection.server.provision?.auth?.bearer).toBe(
      "@secrets/pw",
    );
    expect(resolved.signing?.identityFile).toBe("id.json");
  });

  test("reads a signing identity file of the mode that signs with it", () => {
    fs.writeFileSync(path.join(elsewhere, "id.json"), "{}");
    const spec = sftpSpec({});
    expect(settingsUnreadBy(spec, {}).has("signing.identity_file")).toBe(false);
    expect(() =>
      resolveConfigFilePaths(spec, configFile, settingsUnreadBy(spec, {})),
    ).toThrow("signing.identity_file");
  });

  test("runs where the file sits in the configuration's folder too", () => {
    fs.writeFileSync(path.join(elsewhere, "id.json"), "{}");
    fs.writeFileSync(path.join(folder, "id.json"), "{}");
    expect(() =>
      resolveConfigFilePath(configFile, "signing.identity_file", "id.json"),
    ).toThrow("signing.identity_file");
    fs.rmSync(path.join(elsewhere, "id.json"));
    expect(
      resolveConfigFilePath(configFile, "signing.identity_file", "id.json"),
    ).toBe(path.join(folder, "id.json"));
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
    const rebased = rebaseConfigFilePaths(
      sftpSpec({ password: "@../exchange/pw", privateKey: "@~/id" }),
      configFile,
    );
    if (rebased.connection.channel !== "sftp") throw new Error("not sftp");
    expect(rebased.connection.server.password).toBe(
      `@${elsewhere}/../exchange/pw`,
    );
    expect(rebased.connection.server.privateKey).toBe("@~/id");
    expect(rebased.signing?.identityFile).toBe(path.join(elsewhere, "id.json"));
    expect(rebased.keyStore?.auth.serviceAccountToken).toBe(
      `@${path.join(elsewhere, "sa")}`,
    );
  });

  test("rewrites a path inside the file's folder relative to it", () => {
    process.chdir(root);
    const rebased = rebaseConfigFilePaths(
      sftpSpec({ password: "@exchange/pw" }),
      configFile,
    );
    if (rebased.connection.channel !== "sftp") throw new Error("not sftp");
    expect(rebased.connection.server.password).toBe("@pw");
  });

  test("keeps a path as given when the working directory is the file's folder", () => {
    process.chdir(folder);
    expect(pathToWriteInConfigFile("alcove.yaml", "./secrets/pw")).toBe(
      "./secrets/pw",
    );
  });
});

describe("a relative path through a linked folder and a .. segment", () => {
  /** A folder `real` under the root, with `elsewhere/link` leading to its `sub`. */
  function linkToSub(real: string): void {
    fs.mkdirSync(path.join(root, real, "sub"), { recursive: true });
    fs.symlinkSync(path.join(root, real, "sub"), path.join(elsewhere, "link"));
  }

  test("reads the file the system opens where the working directory is the file's folder", () => {
    linkToSub("d");
    fs.writeFileSync(path.join(root, "d", "x"), "system");
    fs.symlinkSync(path.join(root, "d", "sub"), path.join(folder, "link"));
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
    expect(
      resolveConfigFilePath(configFile, "signing.identity_file", "link/../x"),
    ).toBe(`${folder}/link/../x`);
  });

  test("names the file the system opens in a refusal", () => {
    linkToSub("e");
    fs.writeFileSync(path.join(root, "e", "x"), "other");
    fs.writeFileSync(path.join(folder, "x"), "folder");
    fs.mkdirSync(path.join(folder, "sub"));
    fs.symlinkSync(path.join(folder, "sub"), path.join(folder, "link"));
    const run = () =>
      resolveConfigFilePath(configFile, "signing.identity_file", "link/../x");
    expect(run).toThrow(`${folder}/link/../x`);
    expect(run).toThrow(`${elsewhere}/link/../x`);
  });

  test("tells a flag's reference from a kept one by the file", () => {
    linkToSub("e");
    fs.writeFileSync(path.join(root, "e", "tok"), "t");
    fs.writeFileSync(path.join(elsewhere, "tok"), "t");
    expect(
      referencesNameOneFile(`@${root}/e/tok`, configFile, "@link/../tok"),
    ).toBe(true);
    expect(
      referencesNameOneFile(`@${elsewhere}/tok`, configFile, "@link/../tok"),
    ).toBe(false);
  });

  test("writes a command-line path to read the same file from the file's folder", () => {
    linkToSub("d");
    fs.writeFileSync(path.join(root, "d", "id.json"), "system");
    const written = pathToWriteInConfigFile(configFile, "link/../id.json");
    expect(
      fs.readFileSync(
        resolveConfigFilePath(configFile, "signing.identity_file", written),
        "utf8",
      ),
    ).toBe("system");
  });

  test("resolves the settings of a file named through a link and a .. against the folder the system opened", () => {
    linkToSub("d");
    fs.writeFileSync(path.join(root, "d", "alcove.yaml"), "x");
    fs.writeFileSync(path.join(root, "d", "pw"), "system");
    const resolved = resolveConfigFilePath(
      "link/../alcove.yaml",
      "connection.server.password",
      "pw",
    );
    expect(fs.readFileSync(resolved, "utf8")).toBe("system");
  });
});
