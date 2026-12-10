import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  acceptArgv,
  acceptanceConfigSet,
  runAcceptChild,
} from "@jobs/acceptChild";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  trackScratchDirs,
} from "../../utils/jobFixtures";

import type { AcceptedConnection } from "@jobs/intentConfig";
import type { JobAcceptanceIntent } from "@jobContract/intentSchemas";

// The console accepts an invitation through an offline `alcove accept
// --no-run` child: a fixed template of server paths, with this party's label
// and delimiter each one token, the connection the console holds as the
// CLI's own flags, and the invitation read from a file. Its other choices
// are an `alcove config set` run's settings.

const { scratchDir, cleanup } = trackScratchDirs();

afterEach(() => {
  cleanup();
});

const WEBRTC: AcceptedConnection = {
  channel: "webrtc",
  signalingServer: { host: "peers.example.org", path: "/", secure: true },
};

const paths = {
  binaryPath: "/app/cli.js",
  configPath: "/data/alcove.yaml",
  keyPath: "/data/.alcove.key",
  invitationPath: "/tmp/alcove-accept-x/invitation",
  inputPath: "/inputs/clients.csv",
  connection: WEBRTC,
};

const OTHER_FINGERPRINT = `SHA256:${"B".repeat(42)}A`;

describe("the alcove accept connection flags", () => {
  const head = [
    "/app/cli.js",
    "accept",
    "--consent-to-terms",
    "--no-run",
    "--config-file=/data/alcove.yaml",
    "--key-file=/data/.alcove.key",
    "--identity=Accepting Org",
  ];
  const tail = ["@/tmp/alcove-accept-x/invitation", "/inputs/clients.csv"];

  test("an sftp acceptance passes the authored sign-in, each fingerprint its own flag", () => {
    expect(
      acceptArgv({
        ...paths,
        identity: "Accepting Org",
        connection: {
          channel: "sftp",
          serverEntry: {
            host: "sftp.example.org",
            path: "/drop",
            username: "agency-b",
            privateKey: "@/secrets/id_alcove",
            privateKeyPassphrase: "@/secrets/passphrase",
            keyboardInteractive: true,
            hostKeyFingerprint: [TEST_HOST_KEY_FINGERPRINT, OTHER_FINGERPRINT],
          },
        },
      }),
    ).toEqual([
      ...head,
      "--server-username=agency-b",
      "--server-private-key=@/secrets/id_alcove",
      "--server-private-key-passphrase=@/secrets/passphrase",
      "--server-keyboard-interactive",
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
      `--server-host-key-fingerprint=${OTHER_FINGERPRINT}`,
      ...tail,
    ]);
  });

  test("a password credential, with no username or toggle", () => {
    const argv = acceptArgv({
      ...paths,
      identity: "Accepting Org",
      connection: {
        channel: "sftp",
        serverEntry: {
          host: "sftp.example.org",
          password: "@/secrets/sftp-password",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        },
      },
    });
    expect(argv.slice(head.length, -tail.length)).toEqual([
      "--server-password=@/secrets/sftp-password",
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
    ]);
  });

  test.each<[string, AcceptedConnection, Array<string>]>([
    [
      "one shared folder",
      { channel: "filedrop", rendezvousPath: "/rendezvous" },
      ["--folder-path=/rendezvous"],
    ],
    [
      "a split pair",
      {
        channel: "filedrop",
        rendezvousPath: "/rendezvous/in",
        outboundRendezvousPath: "/rendezvous/out",
      },
      ["--folder-path=/rendezvous/in", "--outbound-path=/rendezvous/out"],
    ],
    ["a webrtc acceptance, none", WEBRTC, []],
  ])("%s", (_, connection, flags) => {
    expect(
      acceptArgv({ ...paths, identity: "Accepting Org", connection }).slice(
        head.length,
        -tail.length,
      ),
    ).toEqual(flags);
  });

  test("states --deduplicate only where the intent asks for it", () => {
    expect(
      acceptArgv({ ...paths, identity: "Accepting Org", deduplicate: true }),
    ).toContain("--deduplicate");
    expect(
      acceptArgv({ ...paths, identity: "Accepting Org", deduplicate: false }),
    ).not.toContain("--deduplicate");
  });
});

describe("the alcove config set an acceptance runs", () => {
  const base = {
    side: "acceptor",
    invitation: "QUJD",
    identity: "Accepting Org",
    inputFile: { name: "clients.csv" },
  } as const;

  test("states each choice the intent sets, and nothing it leaves unset", () => {
    const intent = {
      ...base,
      channel: "filedrop",
      options: { pollIntervalMs: 500, retainFiles: true },
      includeOwnColumns: "all",
      includeMatchingKey: true,
      retentionDisposition: "Filed with the records office",
      tokenMaxAgeDays: 30,
      signing: { mode: "certificate" },
      metadata: [
        { name: "ssn", type: "ssn", role: "payload", isPayload: true },
      ],
    } as unknown as JobAcceptanceIntent;
    expect(
      acceptanceConfigSet(
        intent,
        { channel: "filedrop", rendezvousPath: "/rendezvous" },
        "/secrets/identity.json",
      ),
    ).toEqual({
      settings: {
        pollIntervalMs: 500,
        retainFiles: true,
        includeOwnColumns: "all",
        includeMatchingKey: true,
        retentionDisposition: "Filed with the records office",
        tokenMaxAgeDays: 30,
        signingMode: "certificate",
      },
      terms: {
        metadata: [
          { name: "ssn", type: "ssn", role: "payload", isPayload: true },
        ],
      },
      identityFile: "/secrets/identity.json",
    });
    expect(
      acceptanceConfigSet(
        { ...base, channel: "sftp" } as unknown as JobAcceptanceIntent,
        { channel: "filedrop", rendezvousPath: "/rendezvous" },
      ),
    ).toEqual({ settings: {} });
  });

  test("a webrtc acceptance states its relays, and a server reached without TLS", () => {
    const intent = {
      ...base,
      channel: "webrtc",
      allowedRelays: ["relay.example.org"],
    } as unknown as JobAcceptanceIntent;
    expect(acceptanceConfigSet(intent, WEBRTC).settings).toEqual({
      allowedRelays: ["relay.example.org"],
    });
    expect(
      acceptanceConfigSet(intent, {
        channel: "webrtc",
        signalingServer: { host: "localhost", path: "/", secure: false },
      }).settings,
    ).toEqual({ allowedRelays: ["relay.example.org"], serverSecure: false });
  });
});

describe("the alcove accept argv", () => {
  test("consents in advance, writes no run, and reads the invitation from its file", () => {
    expect(acceptArgv({ ...paths, identity: "Accepting Org" })).toEqual([
      "/app/cli.js",
      "accept",
      "--consent-to-terms",
      "--no-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "--identity=Accepting Org",
      "@/tmp/alcove-accept-x/invitation",
      "/inputs/clients.csv",
    ]);
  });

  test("states a delimiter as one token before the positionals", () => {
    expect(
      acceptArgv({ ...paths, identity: "Accepting Org", csvDelimiter: "\t" }),
    ).toEqual([
      "/app/cli.js",
      "accept",
      "--consent-to-terms",
      "--no-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "--identity=Accepting Org",
      "--csv-delimiter=\t",
      "@/tmp/alcove-accept-x/invitation",
      "/inputs/clients.csv",
    ]);
  });

  test.each(["--no-run", "@/etc/passwd", "a b --help"])(
    "keeps a label of %j inside its own token",
    (identity) => {
      const argv = acceptArgv({ ...paths, identity });
      expect(argv).toContain(`--identity=${identity}`);
      expect(argv).toHaveLength(9);
      expect(argv.at(-2)).toBe("@/tmp/alcove-accept-x/invitation");
    },
  );
});

describe("runAcceptChild", () => {
  function childPaths() {
    const dir = scratchDir("accept-child");
    const invitationPath = path.join(dir, "invitation");
    fs.writeFileSync(invitationPath, "QUJD");
    return {
      binaryPath: STUB_CLI_PATH,
      configPath: path.join(dir, "alcove.yaml"),
      keyPath: path.join(dir, ".alcove.key"),
      invitationPath,
      inputPath: path.join(dir, "input.csv"),
      identity: "Accepting Org",
      connection: WEBRTC,
      cwd: dir,
    };
  }

  test("is accepted on exit 0", async () => {
    const args = childPaths();
    expect(
      await runAcceptChild({
        ...args,
        childEnv: { STUB_ACCEPT_KEY: '{"sharedSecret":"x"}' },
      }),
    ).toEqual({ kind: "accepted" });
    expect(fs.existsSync(args.keyPath)).toBe(true);
  });

  test("is refused on a non-zero exit, with what it last wrote on stderr", async () => {
    const result = await runAcceptChild({
      ...childPaths(),
      childEnv: {
        STUB_ACCEPT_EXIT_CODE: "65",
        STUB_ACCEPT_STDERR: "error: the invitation has expired\n",
      },
    });
    expect(result.kind).toBe("refused");
    expect(
      result.kind === "refused" ? String(result.stderrTail) : undefined,
    ).toContain("the invitation has expired");
  });

  test("is refused with no message where it wrote nothing on stderr", async () => {
    expect(
      await runAcceptChild({
        ...childPaths(),
        childEnv: { STUB_ACCEPT_EXIT_CODE: "70" },
      }),
    ).toEqual({ kind: "refused", stderrTail: null });
  });
});
