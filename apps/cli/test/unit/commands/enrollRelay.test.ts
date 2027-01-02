import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { serializeKeyFile } from "@alcove/session/keyFile";
import { deriveRelayKey } from "@alcove/relay/relayCredential";
import { REMOVED_CREDENTIAL_TEXT } from "@alcove/relay/relayRegistrarClient";
import { getLogger } from "@alcove/untrusted-text/logger";

import { enrollRelay, readFirstLine } from "../../../src/commands/enrollRelay";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import {
  exitCodeForError,
  exitWithError,
  renderFailureForOperator,
} from "../../../src/util/exit";
import {
  fakeRegistrar,
  jsonResponse,
  registrationAnswer,
} from "../relayRegistrarFake";
import { captureProcessExit } from "../../exitCapture";
import { fakeVault } from "../../fakeVault";

const SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";
const OWNER_TOKEN = "0123456789abcdef-owner-token";

const linkageTerms = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

function webrtcConfig(connection: Record<string, unknown> = {}) {
  return {
    connection: {
      channel: "webrtc",
      server: { host: "peers.example.org" },
      role: "inviter",
      turn: [{ url: "turns:relay.example.org:443?transport=tcp" }],
      relay_registrar: {
        url: "https://relay.example.org:8443",
        exchange_id: "exchange-1",
      },
      ...connection,
    },
    authentication: { token_max_age_days: 45 },
    linkage_terms: linkageTerms,
  };
}

let dir: string;
let configFile: string;
let keyFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-relay-enroll-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("asks for the token once, sends it in one enrollment, and stores it nowhere", async () => {
  fs.writeFileSync(configFile, YAML.stringify(webrtcConfig()));
  saveKeyFile(keyFile, {
    sharedSecret: SECRET,
    relayRegistrationPendingSince: "2026-01-01T00:00:00.000Z",
  });
  const configBefore = fs.readFileSync(configFile, "utf8");
  const registrar = fakeRegistrar([
    jsonResponse(200, { maxAgeDays: 45, lapsesAt: "2026-02-15T00:00:00Z" }),
  ]);
  const readOwnerToken = vi.fn(async (_question: string) => `${OWNER_TOKEN}\n`);

  const notice = await enrollRelay({
    configFile,
    keyFile,
    replace: false,
    readOwnerToken,
    transport: { fetch: registrar.fetch },
  });

  expect(readOwnerToken).toHaveBeenCalledTimes(1);
  expect(readOwnerToken.mock.calls[0]![0]).toContain(
    "https://relay.example.org:8443",
  );
  expect(registrar.requests).toHaveLength(1);
  expect(registrar.requests[0]).toMatchObject({
    url: "https://relay.example.org:8443/exchanges/exchange-1",
    method: "POST",
    authorization: `Bearer ${OWNER_TOKEN}`,
  });
  expect(JSON.parse(registrar.requests[0]!.body)).toEqual({
    key: await deriveRelayKey(SECRET),
    maxAgeDays: 45,
  });
  expect(notice).not.toContain(OWNER_TOKEN);
  expect(fs.readFileSync(configFile, "utf8")).toBe(configBefore);
  const keyFileText = fs.readFileSync(keyFile, "utf8");
  expect(keyFileText).not.toContain(OWNER_TOKEN);
  expect(loadKeyFile(keyFile)).toEqual({ sharedSecret: SECRET });
  for (const name of fs.readdirSync(dir))
    expect(fs.readFileSync(path.join(dir, name), "utf8")).not.toContain(
      OWNER_TOKEN,
    );
});

test("--replace-relay-key sends the token on PUT, the operator's recovery route", async () => {
  fs.writeFileSync(configFile, YAML.stringify(webrtcConfig()));
  saveKeyFile(keyFile, { sharedSecret: SECRET });
  const registrar = fakeRegistrar([registrationAnswer()]);
  await enrollRelay({
    configFile,
    keyFile,
    replace: true,
    readOwnerToken: async () => OWNER_TOKEN,
    transport: { fetch: registrar.fetch },
  });
  expect(registrar.requests[0]).toMatchObject({
    method: "PUT",
    authorization: `Bearer ${OWNER_TOKEN}`,
  });
});

test("a configuration naming no registrar is refused before the token is asked for", async () => {
  fs.writeFileSync(
    configFile,
    YAML.stringify(webrtcConfig({ relay_registrar: undefined })),
  );
  saveKeyFile(keyFile, { sharedSecret: SECRET });
  const readOwnerToken = vi.fn(async () => OWNER_TOKEN);
  const failure = (await enrollRelay({
    configFile,
    keyFile,
    replace: false,
    readOwnerToken,
    transport: { fetch: fakeRegistrar([]).fetch },
  }).catch((err: unknown) => err)) as Error;
  expect(exitCodeForError(failure)).toBe(64);
  expect(failure.message).toContain("names no relay registrar");
  expect(readOwnerToken).not.toHaveBeenCalled();
});

test("an empty token sends nothing", async () => {
  fs.writeFileSync(configFile, YAML.stringify(webrtcConfig()));
  saveKeyFile(keyFile, { sharedSecret: SECRET });
  const registrar = fakeRegistrar([]);
  const failure = await enrollRelay({
    configFile,
    keyFile,
    replace: false,
    readOwnerToken: async () => "",
    transport: { fetch: registrar.fetch },
  }).catch((err: unknown) => err);
  expect(exitCodeForError(failure)).toBe(64);
  expect(registrar.requests).toHaveLength(0);
});

test.each([
  [401, 77, "Check the token"],
  [409, 64, "--replace-relay-key"],
])(
  "an enrollment answered %i exits %i and never repeats the token",
  async (status, code, step) => {
    fs.writeFileSync(configFile, YAML.stringify(webrtcConfig()));
    saveKeyFile(keyFile, { sharedSecret: SECRET });
    const registrar = fakeRegistrar([
      jsonResponse(status, { error: "refused" }),
    ]);
    const failure = (await enrollRelay({
      configFile,
      keyFile,
      replace: false,
      readOwnerToken: async () => OWNER_TOKEN,
      transport: { fetch: registrar.fetch },
    }).catch((err: unknown) => err)) as Error;
    expect(exitCodeForError(failure)).toBe(code);
    expect(failure.message).toContain(step);
    expect(failure.message).not.toContain(OWNER_TOKEN);
  },
);

async function enrollmentFailingWith(code: string): Promise<unknown> {
  fs.writeFileSync(configFile, YAML.stringify(webrtcConfig()));
  saveKeyFile(keyFile, { sharedSecret: SECRET });
  return enrollRelay({
    configFile,
    keyFile,
    replace: false,
    readOwnerToken: async () => OWNER_TOKEN,
    transport: {
      fetch: () =>
        Promise.reject(new TypeError("fetch failed", { cause: { code } })),
    },
  }).catch((err: unknown) => err);
}

const ENROLLMENT_FAILED =
  "the exchange could not be enrolled at the relay registrar at " +
  "https://relay.example.org:8443 (exchange exchange-1).";

test.each([
  [
    "cannot connect names the registrar port and the outbound access it needs",
    "ECONNREFUSED",
    "The relay registrar at relay.example.org port 8443 could not be " +
      "reached (ECONNREFUSED).",
    "This device needs outbound access to relay.example.org on TCP port " +
      "8443: if this network allows only some ports out, have that port " +
      "opened or run from a network that allows it.",
  ],
  [
    "whose registrar name does not resolve points at the address and DNS",
    "ENOTFOUND",
    "The relay registrar's host name relay.example.org did not resolve to " +
      "an address (ENOTFOUND).",
    "Check the registrar address in connection.relay_registrar.url and " +
      "that this device's DNS resolves relay.example.org, then run again.",
  ],
  [
    "whose connection is reset points at the registrar, not the port",
    "ECONNRESET",
    "The relay registrar at relay.example.org port 8443 closed the " +
      "connection without answering (ECONNRESET).",
    "The registrar did not complete the " +
      "request: ask whoever runs the relay to check that its registrar is " +
      "running and reachable from this network, then run again.",
  ],
])("an enrollment that %s", async (_, code, sentence, remedy) => {
  const failure = await enrollmentFailingWith(code);
  expect(exitCodeForError(failure)).toBe(69);
  expect(renderFailureForOperator(failure)).toBe(
    `${ENROLLMENT_FAILED} ${sentence} Run the command again once it ` +
      `answers.\n${remedy}`,
  );
});

/** The line `exitWithError`, the handler's failure path, logs for `failure`. */
function loggedFailureLine(failure: unknown): string {
  const lines: string[] = [];
  const exit = captureProcessExit();
  try {
    expect(() =>
      exitWithError({ error: (m) => lines.push(m) }, failure, 1),
    ).toThrow("exit:1");
  } finally {
    exit.mockRestore();
  }
  expect(lines).toHaveLength(1);
  return lines[0]!;
}

test("a registrar answer echoing the token is shown and logged with the token removed", async () => {
  fs.writeFileSync(configFile, YAML.stringify(webrtcConfig()));
  saveKeyFile(keyFile, { sharedSecret: SECRET });
  const registrar = fakeRegistrar([
    jsonResponse(401, {
      error:
        `bad credential in Authorization: Bearer ${OWNER_TOKEN} ` +
        `(${Buffer.from(OWNER_TOKEN).toString("base64")})`,
    }),
  ]);
  const failure = (await enrollRelay({
    configFile,
    keyFile,
    replace: false,
    readOwnerToken: async () => OWNER_TOKEN,
    transport: { fetch: registrar.fetch },
  }).catch((err: unknown) => err)) as Error;
  expect(exitCodeForError(failure)).toBe(77);
  const base64Token = Buffer.from(OWNER_TOKEN).toString("base64");
  for (const text of [
    failure.message,
    renderFailureForOperator(failure),
    loggedFailureLine(failure),
  ]) {
    expect(text).toContain(REMOVED_CREDENTIAL_TEXT);
    expect(text).not.toContain(OWNER_TOKEN);
    expect(text).not.toContain(base64Token);
  }
});

test("an enrollment answer whose lapsesAt holds control bytes is refused, and none of them is shown", async () => {
  fs.writeFileSync(configFile, YAML.stringify(webrtcConfig()));
  saveKeyFile(keyFile, {
    sharedSecret: SECRET,
    relayRegistrationPendingSince: "2026-01-01T00:00:00.000Z",
  });
  const registrar = fakeRegistrar([
    jsonResponse(200, {
      maxAgeDays: 45,
      lapsesAt: "2026-02-15T00:00:00Z\u001b[2K\u0007\nforged line",
    }),
  ]);
  const failure = (await enrollRelay({
    configFile,
    keyFile,
    replace: false,
    readOwnerToken: async () => OWNER_TOKEN,
    transport: { fetch: registrar.fetch },
  }).catch((err: unknown) => err)) as Error;
  expect(failure).toBeInstanceOf(Error);
  expect(failure.message).toContain("not a UTC timestamp");
  for (const text of [failure.message, loggedFailureLine(failure)]) {
    expect(text).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(text).not.toContain("forged");
    expect(text).not.toContain("2026-02-15");
  }
  expect(loadKeyFile(keyFile)?.relayRegistrationPendingSince).toBe(
    "2026-01-01T00:00:00.000Z",
  );
});

test("a piped token is read at its newline while the pipe stays open", async () => {
  const pipe = new PassThrough();
  pipe.write(`${OWNER_TOKEN}
later input`);
  await expect(readFirstLine(pipe)).resolves.toBe(OWNER_TOKEN);
});

test("a piped input with no newline in its first 4096 bytes is refused", async () => {
  const pipe = new PassThrough();
  pipe.write("x".repeat(5000));
  await expect(readFirstLine(pipe)).rejects.toThrow(
    "standard input holds no relay-owner token on its first line",
  );
});

test("a key_store config enrolls the secret Vault holds and clears the pending registration there", async () => {
  const tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...webrtcConfig(),
      key_store: {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-b",
        auth: {
          method: "kubernetes",
          role: "alcove-agency-b",
          service_account_token: `@${tokenFile}`,
        },
      },
    }),
  );
  const vault = fakeVault();
  vault.seed(
    serializeKeyFile({
      sharedSecret: SECRET,
      relayRegistrationPendingSince: "2026-01-01T00:00:00.000Z",
    }),
  );
  vi.stubGlobal("fetch", vault.fetch);
  const registrar = fakeRegistrar([registrationAnswer()]);
  try {
    await enrollRelay({
      configFile,
      keyFile,
      replace: false,
      readOwnerToken: async () => OWNER_TOKEN,
      transport: { fetch: registrar.fetch },
    });
  } finally {
    vi.unstubAllGlobals();
  }

  expect(JSON.parse(registrar.requests[0]!.body).key).toBe(
    await deriveRelayKey(SECRET),
  );
  const stored = JSON.parse(vault.stored() ?? "{}");
  expect(stored.sharedSecret).toBe(SECRET);
  expect(stored).not.toHaveProperty("relayRegistrationPendingSince");
  expect(fs.existsSync(keyFile)).toBe(false);
});

/**
 * A key_store configuration over `connection`, with `extra` at the top level,
 * and a Vault holding a secret pending registration that answers every
 * request.
 */
function keyStoreConfig(
  connection: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): ReturnType<typeof fakeVault> {
  const tokenFile = path.join(dir, "sa-token");
  fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      ...webrtcConfig(connection),
      key_store: {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-b",
        auth: {
          method: "kubernetes",
          role: "alcove-agency-b",
          service_account_token: `@${tokenFile}`,
        },
      },
      ...extra,
    }),
  );
  const vault = fakeVault();
  vault.seed(
    serializeKeyFile({
      sharedSecret: SECRET,
      relayRegistrationPendingSince: "2026-01-01T00:00:00.000Z",
    }),
  );
  vi.stubGlobal("fetch", vault.fetch);
  return vault;
}

test("a TURN credential reference it cannot read is refused before the key store is opened or the token asked for", async () => {
  const vault = keyStoreConfig({
    turn: [
      { url: "turns:relay.example.org:443?transport=tcp" },
      {
        url: "turn:static-relay.example.org:3478",
        username: "u",
        credential: "@missing/turn-pw",
      },
    ],
  });
  const registrar = fakeRegistrar([registrationAnswer()]);
  const readOwnerToken = vi.fn(async () => OWNER_TOKEN);
  try {
    const enrolled = enrollRelay({
      configFile,
      keyFile,
      replace: false,
      readOwnerToken,
      transport: { fetch: registrar.fetch },
    });
    await expect(enrolled).rejects.toThrow(
      "there is no file at the path given for connection.turn[1].credential. " +
        `Check that path, then run again. A relative path starts at ${dir}.`,
    );
  } finally {
    vi.unstubAllGlobals();
  }
  expect(vault.requests).toEqual([]);
  expect(readOwnerToken).not.toHaveBeenCalled();
  expect(registrar.requests).toEqual([]);
});

test("a setting relay enroll does not read stops nothing, however it is written", async () => {
  const vault = keyStoreConfig(
    {
      server: {
        host: "peers.example.org",
        provision: {
          host: "wake.example.org",
          auth: { bearer: "@missing/wake-token" },
        },
      },
    },
    { signing: { mode: "certificate", identity_file: "id.json" } },
  );
  fs.writeFileSync(path.join(dir, "id.json"), "{}");
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-cwd-"));
  fs.writeFileSync(path.join(elsewhere, "id.json"), "{}");
  const warn = vi.spyOn(getLogger("config"), "warn");
  const registrar = fakeRegistrar([registrationAnswer()]);
  const previous = process.cwd();
  process.chdir(elsewhere);
  try {
    await enrollRelay({
      configFile,
      keyFile,
      replace: false,
      readOwnerToken: async () => OWNER_TOKEN,
      transport: { fetch: registrar.fetch },
    });
  } finally {
    process.chdir(previous);
    vi.unstubAllGlobals();
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
  expect(registrar.requests).toHaveLength(1);
  expect(vault.requests).not.toEqual([]);
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});
