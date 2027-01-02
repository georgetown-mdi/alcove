import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { UsageError } from "@alcove/errors/errors";
import { getLogger } from "@alcove/untrusted-text/logger";
import type { WebRTCConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { saveConfig } from "../../src/config";
import { literalCredentials } from "@alcove/party-files/literalCredentials";
import {
  assertBootstrapUrlPasswordStorable,
  BOOTSTRAP_CREDENTIAL_FLAGS,
  commandLineLiteralCredentialNotice,
  commandLineLiteralCredentials,
  literalTurnProviderTokenWarning,
  savedLiteralCredentialWarning,
  urlPasswordIsNotStorable,
} from "../../src/literalCredentials";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-literal-credentials-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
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

describe("literalCredentials", () => {
  test("each credential field holding a value as typed is found", () => {
    expect(
      literalCredentials({
        password: "pw",
        privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----",
        privateKeyPassphrase: "phrase",
        provision: { auth: { bearer: "token" } },
      }).map((field) => field.configField),
    ).toEqual([
      "connection.server.password",
      "connection.server.private_key",
      "connection.server.private_key_passphrase",
      "connection.server.provision.auth.bearer",
    ]);
    expect(
      literalCredentials({
        provision: { auth: { username: "svc", password: "pw" } },
      }).map((field) => field.flag),
    ).toEqual(["--server-provision-password"]);
  });

  test("an @path reference, or no credential, is not a credential as typed", () => {
    expect(
      literalCredentials({
        password: "@./sftp-password.txt",
        privateKeyPassphrase: "@~/passphrase.txt",
        provision: { auth: { username: "svc", password: "@./basic.txt" } },
      }),
    ).toEqual([]);
    expect(literalCredentials({})).toEqual([]);
    expect(literalCredentials(undefined)).toEqual([]);
  });
});

describe("savedLiteralCredentialWarning", () => {
  test("names the file, the field and the @path form", () => {
    expect(
      savedLiteralCredentialWarning("./alcove.yaml", {
        channel: "sftp",
        server: { password: "pw" },
      }),
    ).toBe(
      "the configuration saved to ./alcove.yaml holds a credential as typed " +
        "in connection.server.password, and anyone with a copy of the file " +
        "can use it. Before you commit or share the file, put the value in a " +
        "file of its own and write its path with a leading @ in its place, " +
        'e.g. password: "@./sftp-password.txt".',
    );
  });

  test("lists every field holding one", () => {
    expect(
      savedLiteralCredentialWarning("alcove.yaml", {
        channel: "webrtc",
        server: { provision: { auth: { username: "u", password: "pw" } } },
      }),
    ).toContain(
      "holds a credential as typed in connection.server.provision.auth.password",
    );
    expect(
      savedLiteralCredentialWarning("alcove.yaml", {
        channel: "sftp",
        server: { privateKey: "key", privateKeyPassphrase: "phrase" },
      }),
    ).toContain(
      "holds credentials as typed in connection.server.private_key and " +
        "connection.server.private_key_passphrase",
    );
  });

  test("a connection with no server block, or only references, gets none", () => {
    expect(
      savedLiteralCredentialWarning("alcove.yaml", { channel: "filedrop" }),
    ).toBeUndefined();
    expect(
      savedLiteralCredentialWarning("alcove.yaml", {
        channel: "sftp",
        server: { password: "@./pw.txt" },
      }),
    ).toBeUndefined();
  });
});

describe("literalTurnProviderTokenWarning", () => {
  const TOKEN = "placeholder-turn-api-token-5555";
  const connection = (apiToken: string): WebRTCConnectionConfig => ({
    channel: "webrtc",
    server: { host: "peers.example.org" },
    turn: [
      { url: "turns:relay.example.org:443" },
      {
        provider: "cloudflare",
        keyId: "0123456789abcdef0123456789abcdef",
        apiToken,
      },
    ],
  });

  test("names the file, the field and the @path form, and not the token", () => {
    const warning = literalTurnProviderTokenWarning(
      "./alcove.yaml",
      connection(TOKEN),
    );
    expect(warning).toBe(
      "the configuration ./alcove.yaml holds a Cloudflare API token as " +
        "typed in the api_token of a connection.turn entry, and anyone with " +
        "a copy of the file can use it. Put the token in a file of its own " +
        "and write its path with a leading @ in its place, e.g. " +
        'api_token: "@./cloudflare-api-token.txt".',
    );
    expect(warning).not.toContain(TOKEN);
  });

  test("a token read from an @-file, or no provider entry, gets none", () => {
    expect(
      literalTurnProviderTokenWarning("alcove.yaml", connection("@./token")),
    ).toBeUndefined();
    expect(
      literalTurnProviderTokenWarning("alcove.yaml", {
        channel: "webrtc",
        server: { host: "peers.example.org" },
        turn: [{ url: "turns:relay.example.org:443", credential: "pw" }],
      }),
    ).toBeUndefined();
  });
});

function noticeFor(
  argv: Record<string, unknown>,
  url: URL | undefined,
  definedFlags: readonly string[] = BOOTSTRAP_CREDENTIAL_FLAGS,
): string | undefined {
  const found = commandLineLiteralCredentials(argv, url, definedFlags);
  return found === undefined
    ? undefined
    : commandLineLiteralCredentialNotice(found);
}

describe("commandLineLiteralCredentialNotice", () => {
  test("a password in the URL is named, with the URL as it should be typed", () => {
    expect(noticeFor({}, new URL("sftp://alice:pw@host/drop"))).toBe(
      "the command line holds a credential as typed in the URL, which other " +
        "users of this machine can see while the command runs and your shell " +
        "may keep in its history. Put each value in a file of its own and " +
        "pass its path with a leading @, leaving the password out of the " +
        "URL, e.g. sftp://alice@host/drop --server-password @./sftp-password.txt.",
    );
  });

  test("a command with no credential flag names only the configuration form", () => {
    const notice = noticeFor({}, new URL("sftp://alice:pw@host/drop"), []);
    expect(notice).toBe(
      "the command line holds a credential as typed in the URL, which other " +
        "users of this machine can see while the command runs and your shell " +
        "may keep in its history. Put the password in a file of its own, " +
        "give the URL without the password, and set the file's path with a " +
        "leading @ in connection.server of the written configuration, e.g. " +
        'password: "@./sftp-password.txt".',
    );
    expect(notice).not.toContain("--server-password");
  });

  test("each credential flag given a value as typed is named", () => {
    const notice = noticeFor(
      {
        "server-private-key": "key",
        "server-private-key-passphrase": "phrase",
        "server-provision-bearer": "token",
      },
      undefined,
    );
    expect(notice).toContain(
      "holds credentials as typed in --server-private-key, " +
        "--server-private-key-passphrase and --server-provision-bearer,",
    );
    expect(notice).toContain("e.g. --server-private-key @~/.ssh/id_alcove.");
  });

  test("a flag the command does not define is not read", () => {
    expect(
      noticeFor({ "server-password": "pw" }, undefined, [
        "--server-private-key",
      ]),
    ).toBeUndefined();
  });

  test.each([
    "sftp://user:P@ss#word1@host/x",
    "sftp://user:P@ss?word1@host/x",
    "sftp://user:P@ss/word1@host/x",
  ])("%s, whose password is cut short, is not the example", (url) => {
    const notice = noticeFor({}, new URL(url));
    expect(notice).toContain(
      "e.g. sftp://user@host/path --server-password @./sftp-password.txt.",
    );
    expect(notice).not.toContain("word1");
    expect(notice).not.toContain("ss#");
  });

  test("a URL password percent-encoding an @path is a reference", () => {
    expect(
      noticeFor({}, new URL("sftp://alice:%40.%2Fpw.txt@host/drop")),
    ).toBeUndefined();
  });

  test("references, and a URL with no password, get no notice", () => {
    expect(
      noticeFor(
        {
          "server-password": "@./pw.txt",
          "server-provision-username": "svc",
          "server-provision-password": "@./basic.txt",
        },
        new URL("sftp://alice@host/drop"),
      ),
    ).toBeUndefined();
  });

  test("an invitation as typed is named with its @path form, and an @path invitation is not", () => {
    const notice = (invitation: { value: string; flag?: string }) => {
      const found = commandLineLiteralCredentials(
        {},
        undefined,
        BOOTSTRAP_CREDENTIAL_FLAGS,
        invitation,
      );
      return found === undefined
        ? undefined
        : commandLineLiteralCredentialNotice(found);
    };
    expect(notice({ value: "eyJ2IjoiMSJ9" })).toBe(
      "the command line holds a credential as typed in the INVITATION " +
        "argument, which other users of this machine can see while the " +
        "command runs and your shell may keep in its history. Put each value " +
        "in a file of its own and pass its path with a leading @, e.g. " +
        '"@invitation.txt".',
    );
    expect(notice({ value: "eyJ2IjoiMSJ9", flag: "--invitation" })).toBe(
      "the command line holds a credential as typed in --invitation, which " +
        "other users of this machine can see while the command runs and " +
        "your shell may keep in its history. Put each value in a file of " +
        "its own and pass its path with a leading @, e.g. --invitation " +
        '"@invitation.txt".',
    );
    expect(notice({ value: "@invitation.txt" })).toBeUndefined();
    expect(
      notice({ value: "@invitation.txt", flag: "--invitation" }),
    ).toBeUndefined();
  });

  test("an invitation as typed beside a credential flag is listed after it", () => {
    const found = commandLineLiteralCredentials(
      { "server-password": "pw" },
      undefined,
      BOOTSTRAP_CREDENTIAL_FLAGS,
      { value: "eyJ2IjoiMSJ9", flag: "--invitation" },
    );
    expect(found?.sources).toEqual(["--server-password", "--invitation"]);
    expect(commandLineLiteralCredentialNotice(found!)).toContain(
      "e.g. --server-password @./sftp-password.txt.",
    );
  });

  test("a URL password is named even when the flag overrides it with a reference", () => {
    expect(
      noticeFor(
        { "server-password": "@./pw.txt" },
        new URL("sftp://alice:pw@host/drop"),
      ),
    ).toContain("holds a credential as typed in the URL,");
  });
});

describe("savedLiteralCredentialWarning and the command line", () => {
  test("the saved-file warning states the file only", () => {
    const warning = savedLiteralCredentialWarning("alcove.yaml", {
      channel: "sftp",
      server: { password: "pw" },
    });
    expect(warning).toMatch(/^the configuration saved to alcove\.yaml holds/);
    expect(warning).not.toContain("command line");
  });
});

describe("urlPasswordIsNotStorable", () => {
  test("a URL password beginning with @ cannot be stored as typed", () => {
    expect(
      urlPasswordIsNotStorable(new URL("sftp://alice:%40secret@host/drop")),
    ).toBe(true);
    expect(
      urlPasswordIsNotStorable(new URL("sftp://alice:p%40ss@host/drop")),
    ).toBe(false);
    expect(urlPasswordIsNotStorable(new URL("sftp://alice@host/drop"))).toBe(
      false,
    );
    expect(urlPasswordIsNotStorable(undefined)).toBe(false);
  });

  test("a bootstrap command refuses it unless --server-password replaces it", () => {
    const url = new URL("sftp://alice:%40secret@host/drop");
    expect(() => assertBootstrapUrlPasswordStorable({}, url)).toThrow(
      UsageError,
    );
    expect(() => assertBootstrapUrlPasswordStorable({}, url)).toThrow(
      "e.g. --server-password @./sftp-password.txt.",
    );
    expect(() =>
      assertBootstrapUrlPasswordStorable(
        { "server-password": "@./pw.txt" },
        url,
      ),
    ).not.toThrow();
  });
});

describe("saveConfig", () => {
  const terms = {
    identity: "Party A",
    version: "1.0.0",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "cascade",
    deduplicate: false,
    output: { expectsOutput: true, shareWithPartner: true },
    linkageFields: [{ name: "firstName", type: "first_name" }],
    linkageKeys: [{ name: "firstName", elements: [{ field: "firstName" }] }],
  } as ExchangeSpec["linkageTerms"];

  function spec(password: string): ExchangeSpec {
    return {
      connection: {
        channel: "sftp",
        server: { host: "h", username: "alice", password },
      },
      linkageTerms: terms,
    };
  }

  test("warns once when the saved connection holds a password as typed", () => {
    const configPath = path.join(dir, "alcove.yaml");
    const warnings = captureConfigWarnings();
    saveConfig(configPath, spec("pw"));
    expect(warnings).toEqual([
      savedLiteralCredentialWarning(configPath, spec("pw").connection),
    ]);
    if (process.platform !== "win32")
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
  });

  test("warns through the logger it is given", () => {
    const configPath = path.join(dir, "alcove.yaml");
    const configWarnings = captureConfigWarnings();
    const warnings: string[] = [];
    saveConfig(configPath, spec("pw"), {
      log: { warn: (message) => warnings.push(message) },
    });
    expect(warnings).toHaveLength(1);
    expect(configWarnings).toEqual([]);
  });

  test("does not warn for an @path, and writes the file owner-only all the same", () => {
    const configPath = path.join(dir, "alcove.yaml");
    const warnings = captureConfigWarnings();
    saveConfig(configPath, spec(`@${path.join(dir, "sftp-password.txt")}`));
    expect(warnings).toEqual([]);
    if (process.platform !== "win32")
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
  });
});
