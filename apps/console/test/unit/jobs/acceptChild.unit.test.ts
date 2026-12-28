import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  acceptArgv,
  acceptConnectionArgv,
  acceptanceEdit,
  runAcceptChild,
} from "@jobs/acceptChild";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
} from "../../utils/jobFixtures";

import type { AcceptedConnection } from "@jobs/intentConfig";
import type { JobAcceptanceIntent } from "@alcove/console-job-api/intentSchemas";

// The console accepts an invitation through an `alcove accept --no-run`
// child: a fixed template of server paths, with this party's label and
// delimiter each one token, and the invitation read from a file. An SFTP or
// shared-folder acceptance takes the online form, the connection the console
// holds as its URL and the CLI's own flags; a WebRTC one the offline form.
// Its other choices are one edit of the alcove.yaml the command wrote.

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
  connectionArgv: [],
};

const OTHER_FINGERPRINT = `SHA256:${"B".repeat(42)}A`;

describe("the alcove accept connection argv", () => {
  test("an sftp acceptance passes the authored sign-in, each fingerprint its own flag, then the server's URL", () => {
    expect(
      acceptConnectionArgv({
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
      }),
    ).toEqual([
      "--keep-url-folder",
      "--server-username=agency-b",
      "--server-private-key=@/secrets/id_alcove",
      "--server-private-key-passphrase=@/secrets/passphrase",
      "--server-keyboard-interactive",
      `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
      `--server-host-key-fingerprint=${OTHER_FINGERPRINT}`,
      "sftp://sftp.example.org/drop",
    ]);
  });

  test.each<[string, AcceptedConnection, Array<string>]>([
    [
      "an sftp password credential on a port, with no username or toggle",
      {
        channel: "sftp",
        serverEntry: {
          host: "sftp.example.org",
          port: 2222,
          path: "/drop",
          password: "@/secrets/sftp-password",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        },
      },
      [
        "--keep-url-folder",
        "--server-password=@/secrets/sftp-password",
        `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
        "sftp://sftp.example.org:2222/drop",
      ],
    ],
    [
      "an sftp split pair, its inbound leg in the URL",
      {
        channel: "sftp",
        serverEntry: {
          host: "sftp.example.org",
          inboundPath: "/drop/in",
          outboundPath: "/drop/out",
          password: "@/secrets/sftp-password",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        },
      },
      [
        "--retain-files",
        "--outbound-path=/drop/out",
        "--server-password=@/secrets/sftp-password",
        `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
        "sftp://sftp.example.org/drop/in",
      ],
    ],
    [
      "an sftp directory under the login directory",
      {
        channel: "sftp",
        serverEntry: {
          host: "sftp.example.org",
          path: "exchange",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        },
      },
      [
        "--keep-url-folder",
        `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
        "sftp://sftp.example.org/~/exchange",
      ],
    ],
    [
      "an sftp server with no directory, the login directory",
      {
        channel: "sftp",
        serverEntry: {
          host: "sftp.example.org",
          hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        },
      },
      [
        "--keep-url-folder",
        `--server-host-key-fingerprint=${TEST_HOST_KEY_FINGERPRINT}`,
        "sftp://sftp.example.org",
      ],
    ],
    [
      "one shared folder",
      { channel: "filedrop", rendezvousPath: "/rendezvous" },
      ["--keep-url-folder", "file:///rendezvous"],
    ],
    [
      "a split pair of shared folders, its inbound leg in the URL",
      {
        channel: "filedrop",
        rendezvousPath: "/rendezvous/in",
        outboundRendezvousPath: "/rendezvous/out",
      },
      [
        "--retain-files",
        "--outbound-path=/rendezvous/out",
        "file:///rendezvous/in",
      ],
    ],
    ["a webrtc acceptance, none", WEBRTC, []],
  ])("%s", (_, connection, argv) => {
    expect(acceptConnectionArgv(connection)).toEqual(argv);
  });

  test.each(["/", "/drop/../etc"])(
    "refuses an sftp directory of %j, which has no URL form",
    (directory) => {
      expect(() =>
        acceptConnectionArgv({
          channel: "sftp",
          serverEntry: {
            host: "sftp.example.org",
            path: directory,
            hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
          },
        }),
      ).toThrow(/sftp URL/);
    },
  );

  test("the URL comes just before the invitation, after every flag", () => {
    const connectionArgv = acceptConnectionArgv({
      channel: "filedrop",
      rendezvousPath: "/rendezvous/in",
      outboundRendezvousPath: "/rendezvous/out",
    });
    expect(
      acceptArgv({
        ...paths,
        identity: "Accepting Org",
        deduplicate: true,
        connectionArgv,
      }),
    ).toEqual([
      "/app/cli.js",
      "accept",
      "--log-level=warn",
      "--consent-to-terms",
      "--no-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      '--identity="Accepting Org"',
      "--deduplicate",
      "--retain-files",
      "--outbound-path=/rendezvous/out",
      "file:///rendezvous/in",
      "@/tmp/alcove-accept-x/invitation",
      "/inputs/clients.csv",
    ]);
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

describe("the edit an acceptance makes", () => {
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
      allowedBlankColumns: ["ssn"],
      retentionDisposition: "Filed with the records office",
      tokenMaxAgeDays: 30,
      signing: { mode: "certificate" },
      metadata: [
        { name: "ssn", type: "ssn", role: "payload", isPayload: true },
      ],
    } as unknown as JobAcceptanceIntent;
    expect(
      acceptanceEdit(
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
        allowedBlankColumns: ["ssn"],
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
      acceptanceEdit(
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
    expect(acceptanceEdit(intent, WEBRTC).settings).toEqual({
      allowedRelays: ["relay.example.org"],
    });
    expect(
      acceptanceEdit(intent, {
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
      "--log-level=warn",
      "--consent-to-terms",
      "--no-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      '--identity="Accepting Org"',
      "@/tmp/alcove-accept-x/invitation",
      "/inputs/clients.csv",
    ]);
  });

  test("states no --identity where the intent has no label", () => {
    expect(acceptArgv(paths)).toEqual([
      "/app/cli.js",
      "accept",
      "--log-level=warn",
      "--consent-to-terms",
      "--no-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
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
      "--log-level=warn",
      "--consent-to-terms",
      "--no-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      '--identity="Accepting Org"',
      "--csv-delimiter=\t",
      "@/tmp/alcove-accept-x/invitation",
      "/inputs/clients.csv",
    ]);
  });

  test.each(["--no-run", "@/etc/passwd", "a b --help"])(
    "keeps a label of %j inside its own token",
    (identity) => {
      const argv = acceptArgv({ ...paths, identity });
      expect(argv).toContain(`--identity="${identity}"`);
      expect(argv).toHaveLength(10);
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
      connectionArgv: [],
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

  test("is refused on a non-zero exit, with what it wrote on stderr", async () => {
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
