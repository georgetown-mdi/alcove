import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import logLibrary from "loglevel";
import YAML from "yaml";
import { UNALLOCATED_SERVER_HOST_MESSAGE } from "@alcove/connection-settings/connection";
import { decodeInvitation } from "@alcove/core/config/invitation";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { UsageError } from "@alcove/errors/errors";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";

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

// A create-mode server.provision block through the offline `alcove invite`
// from a configuration: the call runs before the mint, the returned address
// is what the invitation names and what the configuration is updated to, and
// a failed call leaves no token printed and no key file written.

const BEARER = "create-bearer-2468";
const RETURNED_PIN = `SHA256:${"R".repeat(42)}A`;
const STATED_PIN = `SHA256:${"S".repeat(42)}A`;
const OTHER_STATED_PIN = `SHA256:${"T".repeat(42)}A`;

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
 * a file, under an operator comment the in-place write must keep. */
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
  fs.writeFileSync(
    configPath,
    `# operator note: keep me\n${fs.readFileSync(configPath, "utf8")}`,
  );
  return configPath;
}

const sftpCreate: ExchangeSpec["connection"] = {
  channel: "sftp",
  server: {
    host: "pending",
    port: 2200,
    username: "alice",
    provision: { mode: "create", host: "api.example.org", path: "/create" },
  },
};

const webrtcCreate: ExchangeSpec["connection"] = {
  channel: "webrtc",
  role: "inviter",
  server: {
    host: "pending",
    provision: { mode: "create", host: "api.example.org", path: "/create" },
  },
};

/** Remove the placeholder `host` a fixture's server states, leaving the
 * create-mode block to supply it. */
function omitServerHost(configPath: string): void {
  const text = fs.readFileSync(configPath, "utf8");
  const without = text.replace(/^ {4}host: pending\n/m, "");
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

test("an sftp create-mode configuration names the returned server in the invitation", async () => {
  const dir = scratch();
  writeConfig(dir, sftpCreate);
  const fetch = stubFetch(
    JSON.stringify({ host: "sftp-7.example.org", port: 22, path: "/drop" }),
  );
  const ready = await validateInvite({
    resolved: { mode: "offline" },
    options: optionsIn(dir),
    acceptTimeout: 900,
    log: quietLog(),
  });
  if (ready.mode !== "offlineFromConfig")
    throw new Error("expected the offline-from-config mode");
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(String(url)).toBe("https://api.example.org/create");
  expect(init?.method).toBe("POST");
  expect(new Headers(init?.headers).get("authorization")).toBe(
    `Bearer ${BEARER}`,
  );
  const token = await decodeInvitation(ready.invitation);
  expect(token.connectionEndpoint).toEqual({
    channel: "sftp",
    host: "sftp-7.example.org",
    port: 22,
    path: "/drop",
  });
  expect(JSON.stringify(token)).not.toContain("api.example.org");
  expect(JSON.stringify(token)).not.toContain(BEARER);
});

test("a webrtc create-mode configuration names the returned coordination server", async () => {
  const dir = scratch();
  writeConfig(dir, webrtcCreate);
  stubFetch(JSON.stringify({ host: "peers-4.example.org", path: "/psi" }));
  const ready = await validateInvite({
    resolved: { mode: "offline" },
    options: optionsIn(dir),
    acceptTimeout: 900,
    log: quietLog(),
  });
  const token = await decodeInvitation(ready.invitation);
  expect(token.connectionEndpoint).toEqual({
    channel: "webrtc",
    host: "peers-4.example.org",
    path: "/psi",
  });
});

test("a webrtc create-mode configuration given a bare IPv6 address names it bracketed", async () => {
  const dir = scratch();
  writeConfig(dir, webrtcCreate);
  stubFetch(JSON.stringify({ host: "2001:db8::1", path: "/psi" }));
  const ready = await validateInvite({
    resolved: { mode: "offline" },
    options: optionsIn(dir),
    acceptTimeout: 900,
    log: quietLog(),
  });
  const token = await decodeInvitation(ready.invitation);
  expect(token.connectionEndpoint).toEqual({
    channel: "webrtc",
    host: "[2001:db8::1]",
    path: "/psi",
  });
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

test("a server block another key aliases is refused before the server is created", async () => {
  const dir = scratch();
  const configPath = writeConfig(dir, sftpCreate);
  const text = fs
    .readFileSync(configPath, "utf8")
    .replace(/^ {2}server:$/m, "  server: &srv")
    .concat("about:\n  copy: *srv\n");
  expect(text).toContain("  server: &srv\n");
  fs.writeFileSync(configPath, text);
  const fetch = stubFetch(JSON.stringify({ host: "sftp-7.example.org" }));
  const err = await validateInvite({
    resolved: { mode: "offline" },
    options: optionsIn(dir),
    acceptTimeout: 900,
    log: quietLog(),
  }).catch((raised: unknown) => raised);
  expect(err).toBeInstanceOf(UsageError);
  const line = text.split("\n").indexOf("  server: &srv") + 1;
  expect((err as Error).message).toContain(
    "uses a YAML anchor, alias, or merge key for connection.server.host at " +
      `line ${line}, so this run, which may write it, stopped before ` +
      "creating a server or an invitation. Remove the anchor, alias, or " +
      "merge key on that line so each value is written out in full, then " +
      "run the command again.",
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(fs.readFileSync(configPath, "utf8")).toBe(text);
  expect(fs.existsSync(path.join(dir, ".alcove.key"))).toBe(false);
});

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

test.each([
  ["a host name", "sftp-7.example.org", "sftp-7.example.org"],
  ["an IPv6 address", "2001:db8::7", "[2001:db8::7]"],
])(
  "a returned path the sftp block cannot hold beside its split directories is refused, naming the created host (%s)",
  async (_kind, returnedHost, shownHost) => {
    const dir = scratch();
    writeConfig(dir, {
      channel: "sftp",
      server: {
        ...(sftpCreate.channel === "sftp" ? sftpCreate.server : { host: "" }),
        inboundPath: "/in",
        outboundPath: "/out",
      },
      options: {
        retainFiles: true,
        timestampInFilename: true,
        locklessRendezvous: true,
      },
    });
    stubFetch(JSON.stringify({ host: returnedHost, path: "/drop-t0ken-2468" }));
    const err = await validateInvite({
      resolved: { mode: "offline" },
      options: optionsIn(dir),
      acceptTimeout: 900,
      log: quietLog(),
    }).catch((raised: unknown) => raised);
    expect(err).toBeInstanceOf(UsageError);
    const shown = sanitizeErrorForDisplay(err);
    expect(shown).toContain(
      "the provisioning endpoint at api.example.org:443 returned a server address",
    );
    expect(shown).toContain(
      `The endpoint created a server at ${shownHost}, which this ` +
        "configuration does not record",
    );
    expect(shown).not.toContain("t0ken");
    expect(shown).not.toContain("/drop");
  },
);

test.each([
  ["sftp", sftpCreate, { host: "sftp-7.example.org", path: "/drop" }],
  ["webrtc", webrtcCreate, { host: "peers-4.example.org", path: "/psi" }],
] as Array<[string, ExchangeSpec["connection"], Record<string, string>]>)(
  "handler: a %s create-mode configuration stating no host is refused by a run until the invite writes the returned one",
  async (_, connection, answer) => {
    const dir = scratch();
    const configPath = writeConfig(dir, connection);
    omitServerHost(configPath);
    const options = optionsIn(dir);
    saveKeyFile(options.keyFile, {
      sharedSecret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    });
    let refusal: unknown;
    try {
      loadConfig({ configFile: options.configFile, keyFile: options.keyFile });
    } catch (err) {
      refusal = err;
    }
    expect(refusal).toBeInstanceOf(UsageError);
    expect((refusal as Error).message).toContain(
      `connection.server.host: ${UNALLOCATED_SERVER_HOST_MESSAGE}`,
    );
    fs.rmSync(options.keyFile);

    stubFetch(JSON.stringify(answer));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exitSpy = captureProcessExit();
    try {
      await inviteHandler(inviteArgv(dir));
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      exitSpy.mockRestore();
    }
    const written = YAML.parse(fs.readFileSync(configPath, "utf8"));
    expect(written.connection.server).toMatchObject(answer);
    expect(written.connection.server.provision.mode).toBe("create");
    const loaded = loadConfig({
      configFile: options.configFile,
      keyFile: options.keyFile,
    });
    if (loaded.connection.channel === "filedrop")
      throw new Error("expected a connection with a server");
    expect(loaded.connection.server.host).toBe(answer.host);
  },
);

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

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "handler: a key file the filesystem refuses, after the endpoint created a server, names that server and says a re-run creates another",
  async () => {
    const dir = scratch();
    writeConfig(dir, sftpCreate);
    const readOnlyDir = path.join(dir, "read-only");
    fs.mkdirSync(readOnlyDir);
    fs.chmodSync(readOnlyDir, 0o555);
    const fetch = stubFetch(
      JSON.stringify({ host: "sftp-7.example.org", path: "/drop" }),
    );
    const stderr: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      stderr.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exitSpy = captureProcessExit();
    try {
      await expect(
        inviteHandler({
          ...inviteArgv(dir),
          "key-file": path.join(readOnlyDir, ".alcove.key"),
          "log-level": "error",
        } as unknown as Arguments),
      ).rejects.toThrow("exit:64");
    } finally {
      stderrSpy.mockRestore();
      logSpy.mockRestore();
      exitSpy.mockRestore();
      fs.chmodSync(readOnlyDir, 0o755);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(stderr.join("")).toContain(
      "then generate the invitation again. The provisioning endpoint already " +
        "created a server at sftp-7.example.org, and generating the " +
        "invitation again creates another.",
    );
  },
);

test("handler: the returned address is written into the configuration in place, its provision block kept", async () => {
  const dir = scratch();
  const configPath = writeConfig(dir, sftpCreate);
  stubFetch(JSON.stringify({ host: "sftp-7.example.org", path: "/drop" }));
  const printed: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
    printed.push(args.map(String).join(" "));
  });
  const exitSpy = captureProcessExit();
  try {
    await inviteHandler(inviteArgv(dir));
    expect(exitSpy).not.toHaveBeenCalled();
  } finally {
    logSpy.mockRestore();
    exitSpy.mockRestore();
  }
  expect(printed).toHaveLength(1);
  const text = fs.readFileSync(configPath, "utf8");
  expect(text.startsWith("# operator note: keep me\n")).toBe(true);
  const written = YAML.parse(text);
  expect(written.connection.server).toEqual({
    host: "sftp-7.example.org",
    port: 2200,
    path: "/drop",
    username: "alice",
    provision: {
      mode: "create",
      host: "api.example.org",
      path: "/create",
      auth: { bearer: "@provision.token" },
    },
  });
  expect(fs.existsSync(path.join(dir, ".alcove.key"))).toBe(true);
});

test.each([
  ["an HTTP 503 answer", null, 503, 69],
  ["an HTTP 401 answer", null, 401, 64],
  ["an answer with an extra key", '{"host":"a.example.org","x":1}', 200, 64],
  ["an answer that is not JSON", "<html>", 200, 64],
  ...[
    ["whitespace", "a b.example.org"],
    ["a control character", "a\u0001b.example.org"],
    ["a line break", "a\nb.example.org"],
    ["a leading @", "@evil.example.org"],
    ["/?#", "a.example.org/?#x"],
    ["a leading-hyphen label", "-bad.example.org"],
  ].map(([what, host]) => [
    `a returned host holding ${what}`,
    JSON.stringify({ host }),
    200,
    64,
  ]),
  [
    "a returned path holding a control character",
    JSON.stringify({ host: "a.example.org", path: "/a\u0001b" }),
    200,
    64,
  ],
  [
    "a returned path holding relative/../../etc",
    JSON.stringify({ host: "a.example.org", path: "relative/../../etc" }),
    200,
    64,
  ],
  [
    "a returned path holding /ok path",
    JSON.stringify({ host: "a.example.org", path: "/ok path" }),
    200,
    64,
  ],
  [
    "a returned host_key_fingerprint not in OpenSSH SHA256 form",
    JSON.stringify({
      host: "a.example.org",
      host_key_fingerprint: `SHA256:${"_".repeat(42)}w`,
    }),
    200,
    64,
  ],
  [
    "a returned host_key_fingerprint given as a list",
    JSON.stringify({
      host: "a.example.org",
      host_key_fingerprint: [RETURNED_PIN],
    }),
    200,
    64,
  ],
] as Array<[string, string | null, number, number]>)(
  "handler: %s stops the invite before any token or key file",
  async (_, body, status, code) => {
    const dir = scratch();
    const configPath = writeConfig(dir, sftpCreate);
    const before = fs.readFileSync(configPath, "utf8");
    const fetch = stubFetch(body, status);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exitSpy = captureProcessExit();
    try {
      await expect(inviteHandler(inviteArgv(dir))).rejects.toThrow(
        `exit:${code}`,
      );
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      exitSpy.mockRestore();
    }
    expect(fs.existsSync(path.join(dir, ".alcove.key"))).toBe(false);
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  },
);

/** Run the invite handler to completion with console output discarded. */
async function inviteSucceeds(dir: string): Promise<void> {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exitSpy = captureProcessExit();
  try {
    await inviteHandler(inviteArgv(dir));
    expect(exitSpy).not.toHaveBeenCalled();
  } finally {
    logSpy.mockRestore();
    exitSpy.mockRestore();
  }
}

/** The sftp create-mode fixture with `pin` stated as its host-key pin. */
function sftpCreatePinned(pin: string | string[]): ExchangeSpec["connection"] {
  if (sftpCreate.channel !== "sftp") throw new Error("expected sftp");
  return {
    ...sftpCreate,
    server: { ...sftpCreate.server, hostKeyFingerprint: pin },
  };
}

test.each([
  ["no pin", sftpCreate],
  ["a pin", sftpCreatePinned(STATED_PIN)],
  ["a list of pins", sftpCreatePinned([STATED_PIN, OTHER_STATED_PIN])],
] as Array<[string, ExchangeSpec["connection"]]>)(
  "handler: a returned host_key_fingerprint is written over %s and is the pin later runs load",
  async (_, connection) => {
    const dir = scratch();
    const configPath = writeConfig(dir, connection);
    stubFetch(
      JSON.stringify({
        host: "sftp-7.example.org",
        host_key_fingerprint: RETURNED_PIN,
      }),
    );
    await inviteSucceeds(dir);
    const text = fs.readFileSync(configPath, "utf8");
    expect(text.startsWith("# operator note: keep me\n")).toBe(true);
    const written = YAML.parse(text);
    expect(written.connection.server.host).toBe("sftp-7.example.org");
    expect(written.connection.server.host_key_fingerprint).toBe(RETURNED_PIN);
    expect(written.connection.server.provision.mode).toBe("create");
    const options = optionsIn(dir);
    const loaded = loadConfig({
      configFile: options.configFile,
      keyFile: options.keyFile,
    });
    if (loaded.connection.channel !== "sftp")
      throw new Error("expected an sftp connection");
    expect(loaded.connection.server.hostKeyFingerprint).toBe(RETURNED_PIN);
  },
);

test("handler: an answer with no host_key_fingerprint leaves the stated pin in place", async () => {
  const dir = scratch();
  const configPath = writeConfig(dir, sftpCreatePinned(STATED_PIN));
  stubFetch(JSON.stringify({ host: "sftp-7.example.org" }));
  await inviteSucceeds(dir);
  const written = YAML.parse(fs.readFileSync(configPath, "utf8"));
  expect(written.connection.server.host).toBe("sftp-7.example.org");
  expect(written.connection.server.host_key_fingerprint).toBe(STATED_PIN);
});

test("handler: a returned host_key_fingerprint for a webrtc configuration stops the invite before any token or key file", async () => {
  const dir = scratch();
  const configPath = writeConfig(dir, webrtcCreate);
  const before = fs.readFileSync(configPath, "utf8");
  stubFetch(
    JSON.stringify({
      host: "peers-4.example.org",
      host_key_fingerprint: RETURNED_PIN,
    }),
  );
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exitSpy = captureProcessExit();
  try {
    await expect(inviteHandler(inviteArgv(dir))).rejects.toThrow("exit:64");
    expect(logSpy).not.toHaveBeenCalled();
  } finally {
    logSpy.mockRestore();
    exitSpy.mockRestore();
  }
  expect(fs.existsSync(path.join(dir, ".alcove.key"))).toBe(false);
  expect(fs.readFileSync(configPath, "utf8")).toBe(before);
});

test("a returned host_key_fingerprint for a webrtc configuration is refused, naming the endpoint and the created host and not the fingerprint", async () => {
  const dir = scratch();
  writeConfig(dir, webrtcCreate);
  stubFetch(
    JSON.stringify({
      host: "peers-4.example.org",
      host_key_fingerprint: RETURNED_PIN,
    }),
  );
  const err = await validateInvite({
    resolved: { mode: "offline" },
    options: optionsIn(dir),
    acceptTimeout: 900,
    log: quietLog(),
  }).catch((raised: unknown) => raised);
  expect(err).toBeInstanceOf(UsageError);
  const shown = sanitizeErrorForDisplay(err);
  expect(shown).toContain(
    "the provisioning endpoint at api.example.org:443 answered with a " +
      "host_key_fingerprint for a webrtc connection, which has no SSH host " +
      "key to pin",
  );
  expect(shown).toContain(
    "The endpoint created a server at peers-4.example.org, which this " +
      "configuration does not record",
  );
  expect(shown).not.toContain(RETURNED_PIN);
});

test("handler: a returned path of / is accepted and written into connection.server.path", async () => {
  const dir = scratch();
  const configPath = writeConfig(dir, sftpCreate);
  stubFetch(JSON.stringify({ host: "sftp-7.example.org", path: "/" }));
  const exitSpy = captureProcessExit();
  try {
    await inviteHandler(inviteArgv(dir));
    expect(exitSpy).not.toHaveBeenCalled();
  } finally {
    exitSpy.mockRestore();
  }
  const written = YAML.parse(fs.readFileSync(configPath, "utf8"));
  expect(written.connection.server.path).toBe("/");
  expect(fs.existsSync(path.join(dir, ".alcove.key"))).toBe(true);
});

/** Give the configuration at `configPath` these terms, and keep its key in
 * Vault, so that the key store and the provisioning endpoint would both be
 * contacted. */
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
