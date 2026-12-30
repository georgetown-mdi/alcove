import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import logLibrary from "loglevel";
import YAML from "yaml";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";
import { configFileArgument } from "@alcove/party-files/commandLine";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";

import { loadConfig } from "../../../src/config/exchangeConfig";
import {
  handler as inviteHandler,
  validateInvite,
} from "../../../src/commands/invite";
import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// The offline `alcove invite` from a configuration whose server states a
// `provision` block. It calls no provisioning endpoint in either mode: a
// block with `mode: create`, which 0.9.0-beta.1 and 0.9.0-beta.2 called, is
// read, and the invitation names the server the file states.

const BEARER = "create-bearer-2468";

const tmpDirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of tmpDirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-provision-"));
  tmpDirs.push(dir);
  return dir;
}

function optionsIn(dir: string): CommonBootstrapOptions {
  return {
    configFile: path.join(dir, "alcove.yaml"),
    keyFile: path.join(dir, ".alcove.key"),
    record: false,
    eventStream: false,
    logLevel: logLibrary.levels.SILENT,
    verbosity: 0,
  };
}

/** Write a configuration whose server states `provision`, its bearer token in
 * a file. */
function writeConfig(
  dir: string,
  connection: ExchangeSpec["connection"],
): string {
  const tokenFile = path.join(dir, "provision.token");
  fs.writeFileSync(tokenFile, `${BEARER}\n`);
  const configPath = path.join(dir, "alcove.yaml");
  const withAuth =
    connection.channel === "filedrop" ||
    connection.server.provision === undefined
      ? connection
      : {
          ...connection,
          server: {
            ...connection.server,
            provision: {
              ...connection.server.provision,
              auth: { bearer: `@${tokenFile}` },
            },
          },
        };
  saveConfig(configPath, {
    connection: withAuth,
    linkageTerms: {
      ...getDefaultLinkageTerms(
        "Agency A",
        inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
      ),
      payload: { receive: [] },
    },
  } as ExchangeSpec);
  return configPath;
}

const sftpCreate: ExchangeSpec["connection"] = {
  channel: "sftp",
  server: {
    host: "sftp-7.example.org",
    port: 2200,
    username: "alice",
    provision: { mode: "create", host: "api.example.org", path: "/create" },
  },
};

const webrtcCreate: ExchangeSpec["connection"] = {
  channel: "webrtc",
  role: "inviter",
  server: {
    host: "peers-4.example.org",
    provision: { mode: "create", host: "api.example.org", path: "/create" },
  },
};

/** Remove the `host` a fixture's server states. */
function omitServerHost(configPath: string): void {
  const text = fs.readFileSync(configPath, "utf8");
  const without = text.replace(/^ {4}host: .*\n/m, "");
  expect(without).not.toBe(text);
  fs.writeFileSync(configPath, without);
}

/** Stub the global fetch, answering `status` with `body`. */
function stubFetch(body: string | null, status = 200) {
  const fetch = vi.fn(
    async (_input: URL | RequestInfo, _init?: RequestInit) =>
      new Response(body, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function quietLog() {
  const log = getLogger("invite-provision");
  log.setLevel("silent");
  return log;
}

test.each([
  [
    "sftp",
    sftpCreate,
    { channel: "sftp", host: "sftp-7.example.org", port: 2200 },
  ],
  [
    "webrtc",
    webrtcCreate,
    { channel: "webrtc", host: "peers-4.example.org", path: "/" },
  ],
] as Array<[string, ExchangeSpec["connection"], object]>)(
  "handler: a %s configuration with mode create makes an invitation for the server it states, calls nothing, reads no token file, and says once how to take the block out",
  async (_, connection, endpoint) => {
    const dir = scratch();
    const configPath = writeConfig(dir, connection);
    fs.rmSync(path.join(dir, "provision.token"));
    const before = fs.readFileSync(configPath, "utf8");
    const fetch = stubFetch("{}");
    const printed: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
      printed.push(args.map(String).join(" "));
    });
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    try {
      await inviteHandler({ ...inviteArgv(dir), "log-level": "warn" });
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
      logSpy.mockRestore();
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(printed).toHaveLength(1);
    const token = await decodeInvitation(printed[0].trim());
    expect(token.connectionEndpoint).toEqual(endpoint);
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    const shown = stdio.stderrWrites.join("");
    expect(shown.split("no longer makes a new server")).toHaveLength(2);
    expect(shown).toContain(
      `  alcove config set${configFileArgument(configPath)} ` +
        "--unset connection.server.provision",
    );
  },
);

test.each([
  ["sftp", sftpCreate],
  ["webrtc", webrtcCreate],
  [
    "sftp with a placeholder username",
    {
      ...sftpCreate,
      server: { ...sftpCreate.server, username: "REPLACE_WITH_USERNAME" },
    },
  ],
] as Array<[string, ExchangeSpec["connection"]]>)(
  "a %s configuration with mode create and no host is refused by an invitation and by a run, naming where the address goes",
  async (_, connection) => {
    const dir = scratch();
    omitServerHost(writeConfig(dir, connection));
    const options = optionsIn(dir);
    const fetch = stubFetch("{}");
    const refusal =
      /connection\.server\.host: the server's address is missing; put it in connection\.server\.host/;
    await expect(
      validateInvite({
        resolved: { mode: "offline" },
        options,
        acceptTimeout: 900,
        log: quietLog(),
      }),
    ).rejects.toThrow(refusal);
    saveKeyFile(options.keyFile, {
      sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    });
    expect(() =>
      loadConfig({ configFile: options.configFile, keyFile: options.keyFile }),
    ).toThrow(refusal);
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("a run is refused over a placeholder left in a block with mode create", () => {
  const dir = scratch();
  const configPath = writeConfig(dir, sftpCreate);
  fs.writeFileSync(
    configPath,
    fs
      .readFileSync(configPath, "utf8")
      .replace("host: api.example.org", "host: REPLACE_WITH_API_HOST"),
  );
  const { configFile, keyFile } = optionsIn(dir);
  saveKeyFile(keyFile, {
    sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  });
  expect(() => loadConfig({ configFile, keyFile })).toThrow(
    /connection\.server\.provision\.host/,
  );
});

test.each([
  [
    "sftp",
    {
      ...sftpCreate,
      server: { ...sftpCreate.server, provision: { host: "api.example.org" } },
    },
  ],
  [
    "webrtc",
    {
      ...webrtcCreate,
      server: {
        host: "peers.example.org",
        provision: { host: "api.example.org" },
      },
    },
  ],
] as Array<[string, ExchangeSpec["connection"]]>)(
  "a %s start-mode configuration sends no call at invite time",
  async (_, connection) => {
    const dir = scratch();
    writeConfig(dir, connection);
    const fetch = stubFetch("{}");
    await validateInvite({
      resolved: { mode: "offline" },
      options: optionsIn(dir),
      acceptTimeout: 900,
      log: quietLog(),
    });
    expect(fetch).not.toHaveBeenCalled();
  },
);

test("an unknown mode in an sftp configuration is refused before any call", async () => {
  const dir = scratch();
  const configPath = writeConfig(dir, sftpCreate);
  fs.writeFileSync(
    configPath,
    fs
      .readFileSync(configPath, "utf8")
      .replace("mode: create", "mode: allocate"),
  );
  const fetch = stubFetch("{}");
  await expect(
    validateInvite({
      resolved: { mode: "offline" },
      options: optionsIn(dir),
      acceptTimeout: 900,
      log: quietLog(),
    }),
  ).rejects.toThrow(/unknown mode "allocate"/);
  expect(fetch).not.toHaveBeenCalled();
});

function inviteArgv(dir: string): Arguments {
  return {
    _: [],
    $0: "alcove",
    args: [],
    "config-file": path.join(dir, "alcove.yaml"),
    "key-file": path.join(dir, ".alcove.key"),
    "log-level": "silent",
    record: false,
  } as unknown as Arguments;
}

/** Give the configuration at `configPath` these terms, and keep its key in
 * Vault, so that the key store would be contacted. */
function changeTermsAndKeepKeyInVault(
  configPath: string,
  change: Record<string, unknown>,
): void {
  const document = YAML.parse(fs.readFileSync(configPath, "utf8")) as {
    linkage_terms: object;
  };
  fs.writeFileSync(
    path.join(path.dirname(configPath), "sa-token"),
    "eyJfake-service-account-token\n",
  );
  fs.writeFileSync(
    configPath,
    YAML.stringify({
      ...document,
      linkage_terms: { ...document.linkage_terms, ...change },
      key_store: {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-a",
        auth: {
          method: "kubernetes",
          role: "alcove-agency-a",
          service_account_token: "@sa-token",
        },
      },
    }),
  );
}

test.each([
  {
    reason: "legal agreement expired on 2000-01-01",
    setting: "linkage_terms.legal_agreement.expiration_date",
    change: {
      legal_agreement: { reference: "DSA-1", expiration_date: "2000-01-01" },
    },
  },
  {
    reason: "neither you nor your partner expects output",
    setting: "linkage_terms.output",
    change: { output: { expects_output: false, share_with_partner: false } },
  },
])(
  "handler: terms every run refuses exit 64 before any call or file: $reason",
  async ({ reason, setting, change }) => {
    const dir = scratch();
    const configPath = writeConfig(dir, sftpCreate);
    changeTermsAndKeepKeyInVault(configPath, change);
    const before = fs.readFileSync(configPath, "utf8");
    const fetch = stubFetch("{}");
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    try {
      await expect(
        inviteHandler({ ...inviteArgv(dir), "log-level": "error" }),
      ).rejects.toThrow("exit:64");
      expect(printed).not.toHaveBeenCalled();
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
      printed.mockRestore();
    }
    expect(stdio.stderrWrites.join("")).toContain(
      `no invitation was made from the configuration at ${configPath}: ` +
        `every exchange under its terms would be refused: ${reason}. ` +
        `Agree with your partner on a correction to ${setting}, then set ` +
        "the exchange up from a new invitation.",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, ".alcove.key"))).toBe(false);
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  },
);

test("working terms with an agreement that has not expired reach the key store", async () => {
  const dir = scratch();
  const configPath = writeConfig(dir, sftpCreate);
  changeTermsAndKeepKeyInVault(configPath, {
    legal_agreement: { reference: "DSA-1", expiration_date: "2999-01-01" },
  });
  const fetch = stubFetch("{}");
  await expect(
    validateInvite({
      resolved: { mode: "offline" },
      options: optionsIn(dir),
      acceptTimeout: 900,
      log: quietLog(),
    }),
  ).rejects.toThrow();
  expect(fetch).toHaveBeenCalled();
});
