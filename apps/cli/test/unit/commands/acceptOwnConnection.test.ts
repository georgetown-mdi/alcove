import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parseExchangeSpec } from "@alcove/core/config/exchangeSpec";
import { encodeInvitation } from "@alcove/core/config/invitation";
import {
  CONSENT_FACTS,
  DEDUPLICATE_ACCEPTOR_SETTABLE_SIDE_NOTE,
  DEDUPLICATE_ACCEPTOR_SIDE_NOTE,
  DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
} from "@alcove/core/consent/consentFacts";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { ConnectionEndpoint } from "@alcove/core/config/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { buildCli } from "../../../src/cliParser";
import { parseSensitiveYaml } from "../../../src/sensitiveFile";
import { captureProcessExit } from "../../exitCapture";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { platformAbsolutePath } from "../../platformPaths";

// An offline acceptance places this party's own connection settings on the
// connection it seeds from the invitation: the sign-in flags on an sftp
// server, and its folders on a shared-folder invitation. Driven through the
// command-line parser, as the console's accept child runs it.

const FINGERPRINT_A = `SHA256:${"A".repeat(43)}`;
const FINGERPRINT_B = `SHA256:${"B".repeat(42)}A`;

const PASSWORD = `@${platformAbsolutePath("/run/secrets/sftp-password")}`;
const PRIVATE_KEY = `@${platformAbsolutePath("/run/secrets/id_alcove")}`;
const PASSPHRASE = `@${platformAbsolutePath("/run/secrets/passphrase")}`;
const IDENTITY_FILE = platformAbsolutePath("/run/signing/identity.json");

let dir: string;
let configFile: string;
let keyFile: string;
let input: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-accept-own-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  input = path.join(dir, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,123456789\n",
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function run(
  argv: readonly string[],
): Promise<{ exit: string; stderr: string }> {
  const consoleErrors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    consoleErrors.push(parts.map(String).join(" "));
  });
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([...argv]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    stderr: [...stdio.stderrWrites, ...consoleErrors].join("\n"),
  };
}

/** Run an offline `alcove accept` of an invitation naming `endpoint`, with
 * `flags`, the way the console's accept child runs it. */
async function accept(
  endpoint: ConnectionEndpoint,
  flags: readonly string[],
  inviterTerms: Partial<LinkageTerms> = {},
): Promise<{ exit: string; stderr: string }> {
  const token = sampleToken(FUTURE(), endpoint);
  const invitationPath = path.join(dir, "invitation");
  fs.writeFileSync(
    invitationPath,
    await encodeInvitation({
      ...token,
      linkageTerms: { ...token.linkageTerms, ...inviterTerms },
      ...("inboundPath" in endpoint ? { inviterRetainsFiles: true } : {}),
    }),
  );
  return run([
    "accept",
    "--consent-to-terms",
    "--no-run",
    `--config-file=${configFile}`,
    `--key-file=${keyFile}`,
    "--identity=Agency B",
    ...flags,
    `@${invitationPath}`,
    input,
  ]);
}

function written(): Record<string, unknown> {
  return parseSensitiveYaml(
    fs.readFileSync(configFile, "utf8"),
    "test configuration",
  ) as Record<string, unknown>;
}

function writtenSpec(): ExchangeSpec {
  return parseExchangeSpec(written());
}

const SFTP_ENDPOINT: ConnectionEndpoint = {
  channel: "sftp",
  host: "sftp.example.org",
  path: "/drop",
};

describe("an sftp invitation", () => {
  test("takes the sign-in flags into the server block, each credential as given", async () => {
    const { exit, stderr } = await accept(SFTP_ENDPOINT, [
      "--server-username=agency-b",
      `--server-password=${PASSWORD}`,
      "--server-keyboard-interactive",
      `--server-host-key-fingerprint=${FINGERPRINT_A}`,
      `--server-host-key-fingerprint=${FINGERPRINT_B}`,
    ]);
    expect(exit).toBe("");
    expect(stderr).not.toContain("--server-");
    expect((written().connection as Record<string, unknown>).server).toEqual({
      host: "sftp.example.org",
      path: "/drop",
      username: "agency-b",
      password: PASSWORD,
      keyboard_interactive: true,
      host_key_fingerprint: [FINGERPRINT_A, FINGERPRINT_B],
    });
  });

  test("a private key and its passphrase", async () => {
    const { exit } = await accept(SFTP_ENDPOINT, [
      "--server-username=agency-b",
      `--server-private-key=${PRIVATE_KEY}`,
      `--server-private-key-passphrase=${PASSPHRASE}`,
      `--server-host-key-fingerprint=${FINGERPRINT_A}`,
    ]);
    expect(exit).toBe("");
    expect(writtenSpec().connection).toMatchObject({
      channel: "sftp",
      server: {
        privateKey: PRIVATE_KEY,
        privateKeyPassphrase: PASSPHRASE,
        hostKeyFingerprint: FINGERPRINT_A,
      },
    });
  });

  test("without the flags keeps the username placeholder", async () => {
    expect((await accept(SFTP_ENDPOINT, [])).exit).toBe("");
    expect(
      (
        (written().connection as Record<string, unknown>).server as Record<
          string,
          unknown
        >
      ).username,
    ).toBe("REPLACE_WITH_SSH_USERNAME");
  });

  test("--folder-path has no effect, and says so", async () => {
    const { exit, stderr } = await accept(SFTP_ENDPOINT, [
      `--folder-path=${platformAbsolutePath("/mnt/share")}`,
    ]);
    expect(exit).toBe("");
    expect(stderr).toContain("--folder-path has no effect");
  });
});

describe("a shared-folder invitation", () => {
  const shared: ConnectionEndpoint = { channel: "filedrop", path: "exchange" };
  const split: ConnectionEndpoint = {
    channel: "filedrop",
    inboundPath: "to-inviter",
    outboundPath: "from-inviter",
  };
  const mine = platformAbsolutePath("/mnt/exchange");
  const readFrom = platformAbsolutePath("/mnt/from-inviter");
  const writeTo = platformAbsolutePath("/mnt/to-inviter");

  test("--folder-path replaces the one folder it names", async () => {
    expect((await accept(shared, [`--folder-path=${mine}`])).exit).toBe("");
    expect(writtenSpec().connection).toMatchObject({
      channel: "filedrop",
      path: mine,
    });
  });

  test("--folder-path and --outbound-path replace a separate pair", async () => {
    const { exit } = await accept(split, [
      `--folder-path=${readFrom}`,
      `--outbound-path=${writeTo}`,
    ]);
    expect(exit).toBe("");
    const { connection } = writtenSpec();
    expect(connection).toMatchObject({
      channel: "filedrop",
      inboundPath: readFrom,
      outboundPath: writeTo,
      options: { retainFiles: true },
    });
  });

  test("names the invitation's separate pair as its own where no folder flags replace it", async () => {
    const { exit, stderr } = await accept(split, []);
    expect(exit).toBe("");
    expect(stderr).toContain("directories this invitation names");
  });

  test("does not name this party's own pair as the invitation's directories", async () => {
    const { exit, stderr } = await accept(split, [
      `--folder-path=${readFrom}`,
      `--outbound-path=${writeTo}`,
    ]);
    expect(exit).toBe("");
    expect(stderr).not.toContain("directories this invitation names");
    expect(stderr).not.toContain("To use your own directories");
  });

  test.each<[string, ConnectionEndpoint, string[], string]>([
    [
      "--outbound-path on one shared folder",
      shared,
      [`--folder-path=${readFrom}`, `--outbound-path=${writeTo}`],
      "names one shared folder",
    ],
    [
      "one path for a separate pair",
      split,
      [`--folder-path=${readFrom}`],
      "Give both",
    ],
    [
      "a folder name in place of a path",
      shared,
      ["--folder-path=exchange"],
      "--folder-path takes the absolute path of your folder",
    ],
  ])("refuses %s, writing nothing", async (_, endpoint, flags, message) => {
    const { exit, stderr } = await accept(endpoint, flags);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(message);
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  });
});

describe("the line after the configuration is written", () => {
  const FROM_FLAGS = "your connection flags; review it before running";
  const ADD_CREDENTIALS = "add your own credentials";

  test.each<[string, ConnectionEndpoint, string[]]>([
    [
      "the sftp sign-in flags",
      SFTP_ENDPOINT,
      ["--server-username=agency-b", `--server-password=${PASSWORD}`],
    ],
    [
      "--folder-path on a shared folder",
      { channel: "filedrop", path: "exchange" },
      [`--folder-path=${platformAbsolutePath("/mnt/exchange")}`],
    ],
  ])(
    "says the file holds %s rather than asking for them",
    async (_, endpoint, flags) => {
      const { exit, stderr } = await accept(endpoint, flags);
      expect(exit).toBe("");
      expect(stderr).toContain(FROM_FLAGS);
      expect(stderr).not.toContain(ADD_CREDENTIALS);
    },
  );

  test.each<[string, string[]]>([
    ["no sign-in flags", []],
    ["a username without a credential", ["--server-username=agency-b"]],
  ])("asks for credentials after %s", async (_, flags) => {
    const { exit, stderr } = await accept(SFTP_ENDPOINT, flags);
    expect(exit).toBe("");
    expect(stderr).toContain(ADD_CREDENTIALS);
    expect(stderr).not.toContain(FROM_FLAGS);
  });
});

describe("--deduplicate", () => {
  test("writes this party's own side; absent, false", async () => {
    expect((await accept(SFTP_ENDPOINT, ["--deduplicate"])).exit).toBe("");
    expect(writtenSpec().linkageTerms.deduplicate).toBe(true);
    fs.rmSync(keyFile);
    fs.rmSync(configFile);
    expect((await accept(SFTP_ENDPOINT, [])).exit).toBe("");
    expect(writtenSpec().linkageTerms.deduplicate).toBe(false);
  });

  test.each([
    { flags: ["--deduplicate"], inviter: true, grouped: true },
    { flags: ["--deduplicate"], inviter: false, grouped: true },
    { flags: [], inviter: true, grouped: false },
  ])(
    "given $flags against an inviter whose grouping is $inviter, the terms display states this party's own side",
    async ({ flags, inviter, grouped }) => {
      const { exit, stderr } = await accept(SFTP_ENDPOINT, flags, {
        deduplicate: inviter,
      });
      expect(exit).toBe("");
      expect(stderr.includes(DEDUPLICATE_ACCEPTOR_SIDE_NOTE)).toBe(!grouped);
      expect(stderr.includes(DEDUPLICATE_ACCEPTOR_SETTABLE_SIDE_NOTE)).toBe(
        grouped && inviter,
      );
      expect(
        stderr.includes(
          "several of your records may match a single one of your partner's",
        ),
      ).toBe(grouped);
    },
  );

  test.each<{
    linkageStrategy: LinkageTerms["linkageStrategy"];
    inviterReceives: boolean;
    states: string;
  }>([
    {
      linkageStrategy: "cascade",
      inviterReceives: true,
      states: DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
    },
    {
      linkageStrategy: "single-pass",
      inviterReceives: true,
      states: DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
    },
    {
      linkageStrategy: "cascade",
      inviterReceives: false,
      states: CONSENT_FACTS.partnerReadsDuplicateGrouping.note,
    },
    {
      linkageStrategy: "single-pass",
      inviterReceives: false,
      states: CONSENT_FACTS.partnerDuplicateGroupingWithheld.note,
    },
  ])(
    "under $linkageStrategy, inviter receives: $inviterReceives, the terms display states what the inviter is sent of the grouping",
    async ({ linkageStrategy, inviterReceives, states }) => {
      const { exit, stderr } = await accept(SFTP_ENDPOINT, ["--deduplicate"], {
        linkageStrategy,
        output: { expectsOutput: inviterReceives, shareWithPartner: true },
        payload: { send: [] },
      });
      expect(exit).toBe("");
      expect(
        [
          DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
          CONSENT_FACTS.partnerReadsDuplicateGrouping.note,
          CONSENT_FACTS.partnerDuplicateGroupingWithheld.note,
        ].filter((note) => stderr.includes(note)),
      ).toEqual([states]);
    },
  );
});

describe("the console's acceptance: alcove accept, then alcove config set", () => {
  test("every setting the console states lands in alcove.yaml", async () => {
    const mine = platformAbsolutePath("/mnt/exchange");
    expect(
      (
        await accept({ channel: "filedrop", path: "exchange" }, [
          "--deduplicate",
          `--folder-path=${mine}`,
        ])
      ).exit,
    ).toBe("");
    const pinned = writtenSpec().signing;
    const termsPath = path.join(dir, "terms.yaml");
    const metadata = [
      {
        name: "first_name",
        type: "first_name",
        role: "linkage",
        is_payload: false,
      },
      {
        name: "last_name",
        type: "last_name",
        role: "linkage",
        is_payload: false,
      },
      {
        name: "dob",
        type: "date_of_birth",
        role: "linkage",
        is_payload: false,
      },
      { name: "ssn", type: "ssn", role: "payload", is_payload: true },
    ];
    fs.writeFileSync(termsPath, JSON.stringify({ metadata }));
    const { exit, stderr } = await run([
      "config",
      "set",
      `--config-file=${configFile}`,
      "--polling-frequency=500ms",
      "--peer-timeout=600s",
      "--retain-files",
      "--include-matching-key=true",
      "include_own_columns=all",
      "retention_disposition=Filed with the records office",
      "authentication.token_max_age_days=30",
      "signing.mode=certificate",
      `--identity-file=${IDENTITY_FILE}`,
      `--terms-file=${termsPath}`,
    ]);
    expect(stderr).not.toContain("[ERROR]");
    expect(exit).toBe("");
    const spec = writtenSpec();
    expect(spec.connection).toMatchObject({
      channel: "filedrop",
      path: mine,
      options: {
        pollIntervalMs: 500,
        peerTimeoutMs: 600_000,
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
      },
    });
    expect(spec.linkageTerms.deduplicate).toBe(true);
    expect(spec.metadata?.find((column) => column.name === "ssn")).toEqual({
      name: "ssn",
      type: "ssn",
      role: "payload",
      isPayload: true,
    });
    expect(spec).toMatchObject({
      includeMatchingKey: true,
      includeOwnColumns: "all",
      retentionDisposition: "Filed with the records office",
      authentication: { tokenMaxAgeDays: 30 },
      signing: {
        mode: "certificate",
        identityFile: IDENTITY_FILE,
      },
    });
    expect(spec.signing?.partnerFingerprint).toBe(pinned?.partnerFingerprint);
  });

  test("a webrtc acceptance takes its relays and a coordination server without TLS", async () => {
    expect(
      (
        await accept(
          { channel: "webrtc", host: "peers.example.org", path: "/psi" },
          [],
        )
      ).exit,
    ).toBe("");
    const { exit } = await run([
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.allowed_relays=relay.example.org",
      "connection.server.secure=false",
    ]);
    expect(exit).toBe("");
    expect(writtenSpec().connection).toMatchObject({
      channel: "webrtc",
      role: "acceptor",
      allowedRelays: ["relay.example.org"],
      server: { host: "peers.example.org", secure: false },
    });
  });
});
