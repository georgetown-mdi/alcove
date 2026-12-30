import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import type { AddressInfo, Socket } from "node:net";

import logLibrary from "loglevel";
import ssh2 from "ssh2";
import { afterEach, expect, test, vi } from "vitest";
import { computeHostKeyFingerprint } from "@alcove/file-sync/sshHostKey";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { setLogLevel } from "@alcove/untrusted-text/logger";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";
import type { Connection } from "ssh2";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { SubsystemOpenTimeoutError } from "../../src/connection/sftpSubsystemOpen";
import { buildErrorEvent } from "../../src/eventStream";
import { renderFailureForOperator } from "../../src/util/exit";
import { describeCliRun, startCli } from "../cliProcess";

/**
 * What is shown of an SSH server's text while a sign-in is under way, against a
 * server that answers the offered password with a message of its own wording.
 * Each case is one place in the protocol where a server can put text. Every
 * line logged at the trace level, the failure as the operator and the event
 * stream state it, and the error itself with all it holds are read.
 */

vi.setConfig({ testTimeout: 60_000 });

const PASSWORD = "example-test-password";
/** The text the server writes, in each place it can write some. */
const SERVER_TEXT = "text-of-the-server";
/** What a failure says where the server's text was held back. */
const NOTICE =
  "The server also sent a message. It is not shown because it could contain " +
  "a password. The server's administrator can look it up.";
const HOST_KEY = ssh2.utils.generateKeyPairSync("ecdsa", { bits: 256 });

const u32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value, 0);
  return bytes;
};
const text = (value: string): Buffer =>
  Buffer.concat([u32(Buffer.byteLength(value)), Buffer.from(value)]);
const message = (type: number, ...fields: Buffer[]): Buffer =>
  Buffer.concat([Buffer.from([type]), ...fields]);
const NO = Buffer.from([0]);

const disconnect = (reason: number, description: string): Buffer =>
  message(1, u32(reason), text(description), text(""));

/** ssh2's `Server` words no message itself, so each is written through its
 * packet layer, encrypted as any other. */
function sendRaw(client: Connection, payload: Buffer): void {
  const { _protocol: protocol } = client as unknown as {
    _protocol: {
      _packetRW: {
        write: {
          allocStart: number;
          alloc(size: number): Uint8Array;
          finalize(packet: Uint8Array): Uint8Array;
        };
      };
      _cipher: { encrypt(packet: Uint8Array): void };
    };
  };
  const { write } = protocol._packetRW;
  const start = write.allocStart;
  const packet = write.alloc(payload.length);
  packet.set(payload, start);
  protocol._cipher.encrypt(write.finalize(packet));
}

/** Sends `payloads` after `delayMs`, then ends the connection, though the client
 * has ended its half by then: ssh2's `Server` would answer that by ending the
 * connection and dropping its cipher, so the packets are encrypted beforehand. */
function sendLate(
  client: Connection,
  delayMs: number,
  payloads: Buffer[],
): void {
  const { _sock: socket } = client as unknown as { _sock: Socket };
  const write = socket.write.bind(socket);
  const end = socket.end.bind(socket);
  const packets: Buffer[] = [];
  socket.write = ((packet: Uint8Array) =>
    packets.push(Buffer.from(packet)) > 0) as Socket["write"];
  for (const payload of payloads) sendRaw(client, payload);
  socket.write = write;
  socket.allowHalfOpen = true;
  socket.end = (() => socket) as Socket["end"];
  setTimeout(() => {
    write(Buffer.concat(packets));
    end();
  }, delayMs);
}

const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** A server that answers each password, or key, with `answer`, and accepts it where
 * `answer` is absent, then answers the first channel with `onChannel`. */
async function serverAnswering(
  answer: ((client: Connection, ctx: { accept(): void }) => void) | undefined,
  {
    method = "password",
    prompt = false,
    onChannel,
  }: {
    method?: "password" | "publickey";
    prompt?: boolean;
    onChannel?: (client: Connection) => void;
  } = {},
): Promise<{ host: string; port: number; connections(): number }> {
  const clients = new Set<Connection>();
  const server = new ssh2.Server({ hostKeys: [HOST_KEY.private] }, (client) => {
    clients.add(client);
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      if (prompt && ctx.method === "keyboard-interactive")
        ctx.prompt(
          [{ prompt: SERVER_TEXT, echo: true }],
          SERVER_TEXT,
          SERVER_TEXT,
          () => ctx.reject(),
        );
      else if (prompt || ctx.method !== method)
        ctx.reject([prompt ? "keyboard-interactive" : method]);
      else if (answer === undefined) ctx.accept();
      else answer(client, ctx);
    });
    client.on("session", () => onChannel?.(client));
  });
  stops.push(() => {
    for (const client of clients) client.end();
    server.close();
  });
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", () => listening());
  });
  return {
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    connections: () => clients.size,
  };
}

/** One dial that fails, at the trace level, and all it reports. */
async function failedDial(
  { host, port }: { host: string; port: number },
  options: Record<string, unknown> = {},
): Promise<{ failure: unknown; lines: string[]; everything: string }> {
  const previousLevel = logLibrary.getLevel();
  setLogLevel(logLibrary.levels.TRACE);
  try {
    const [failure, logs] = await withCapturedLogs(
      async () => {
        const adapter = new SSH2SFTPClientAdapter({ verbosity: 3 });
        try {
          await adapter.connect({
            host,
            port,
            username: "ana",
            password: PASSWORD,
            readyTimeout: 5_000,
            maxReconnectAttempts: 0,
            ...options,
          });
          throw new Error("the dial succeeded");
        } catch (error) {
          return error;
        } finally {
          await adapter.end().catch(() => {});
        }
      },
      () => true,
    );
    const lines = logs.map((entry) => entry.message);
    return {
      failure,
      lines,
      everything: [
        ...lines,
        renderFailureForOperator(failure),
        JSON.stringify(buildErrorEvent(failure, "run")),
        inspect(failure, { depth: null, showHidden: true }),
      ].join("\n"),
    };
  } finally {
    setLogLevel(previousLevel);
  }
}

const NAME_LISTS = [
  SERVER_TEXT,
  "ssh-ed25519",
  "aes128-ctr",
  "aes128-ctr",
  "hmac-sha2-256",
  "hmac-sha2-256",
  "none",
  "none",
  SERVER_TEXT,
  SERVER_TEXT,
];

test.each<
  [
    answer: string,
    sent: Buffer[],
    caused: string | undefined,
    trace: string,
    noticed: boolean,
  ]
>([
  [
    "a disconnect in sshd's words for too many failures",
    [disconnect(2, "Too many authentication failures")],
    "the server disconnected: too many authentication failures",
    "Inbound: Received DISCONNECT (too many authentication failures)",
    false,
  ],
  [
    "a disconnect that adds its own words to sshd's",
    [disconnect(2, `Too many authentication failures ${SERVER_TEXT}`)],
    "the server disconnected: protocol error",
    "Inbound: Received DISCONNECT (protocol error)",
    true,
  ],
  [
    "a disconnect with a reason the protocol defines",
    [disconnect(14, `one line\n${SERVER_TEXT}")`)],
    "the server disconnected: no more sign-in methods available",
    "Inbound: Received DISCONNECT (no more sign-in methods available)",
    true,
  ],
  [
    "a disconnect with a reason the protocol does not define",
    [disconnect(1_952_807_028, SERVER_TEXT)],
    "the server disconnected: it gave a reason this side does not know",
    "Inbound: Received DISCONNECT (it gave a reason this side does not know)",
    true,
  ],
  [
    "a debug message",
    [message(4, Buffer.from([1]), text(SERVER_TEXT), text(""))],
    undefined,
    "a line of the SSH stack is not shown while a sign-in is under way",
    false,
  ],
  [
    "a banner",
    [message(53, text(SERVER_TEXT), text(""))],
    undefined,
    "Inbound: Received USERAUTH_BANNER",
    false,
  ],
  [
    "a request to change the password",
    [message(60, text(SERVER_TEXT), text(""))],
    undefined,
    "Inbound: Received USERAUTH_PASSWD_CHANGEREQ",
    true,
  ],
  [
    "a service name",
    [message(6, text(SERVER_TEXT))],
    undefined,
    "Inbound: Received SERVICE_ACCEPT (the rest is not shown while a sign-in is under way)",
    false,
  ],
  [
    "a request name",
    [message(80, text(SERVER_TEXT), NO)],
    undefined,
    "Inbound: GLOBAL_REQUEST (the rest is not shown while a sign-in is under way)",
    false,
  ],
  [
    "a channel type",
    [message(90, text(SERVER_TEXT), u32(0), u32(1_000), u32(1_000))],
    undefined,
    "Inbound: CHANNEL_OPEN (the rest is not shown while a sign-in is under way)",
    false,
  ],
  [
    "a list of sign-in methods",
    [message(51, text(`password,${SERVER_TEXT},publickey`), NO)],
    "getConnection: All configured authentication methods failed",
    "Inbound: Received USERAUTH_FAILURE (publickey,password)",
    false,
  ],
  [
    "the algorithms of a second key exchange",
    [message(20, Buffer.alloc(16), ...NAME_LISTS.map(text), NO, u32(0))],
    "a key exchange during the sign-in failed",
    "a line of the SSH stack is not shown while a sign-in is under way",
    false,
  ],
  [
    "a message the protocol does not allow",
    [message(1, u32(2), text(SERVER_TEXT))],
    "the server's answer broke the SSH protocol",
    "a line of the SSH stack is not shown while a sign-in is under way",
    false,
  ],
  [
    "a disconnect the application asked for",
    [disconnect(11, SERVER_TEXT)],
    "getConnection: Unexpected end event",
    "Inbound: Received DISCONNECT (disconnected by application)",
    true,
  ],
  [
    "a disconnect after its last refusal",
    [message(51, text("publickey"), NO), disconnect(2, SERVER_TEXT)],
    "getConnection: All configured authentication methods failed",
    "Inbound: Received DISCONNECT (protocol error)",
    true,
  ],
  [
    "a disconnect after one without any",
    [disconnect(2, ""), disconnect(2, SERVER_TEXT)],
    "the server disconnected: protocol error",
    "Inbound: Received DISCONNECT (protocol error)",
    true,
  ],
])(
  "the server's text in %s is not shown while a sign-in is under way",
  async (_, sent, caused, traced, noticed) => {
    const server = await serverAnswering((client) => {
      for (const payload of sent) sendRaw(client, payload);
      // Behind the messages, so the client reads them first.
      setTimeout(() => client.end(), 50);
    });
    const { failure, lines, everything } = await failedDial(server);
    expect(everything).not.toContain(SERVER_TEXT);
    expect(everything).not.toContain("1952807028");
    expect(everything).not.toContain(PASSWORD);
    expect(failureCauseOf(failure)).toEqual({
      kind:
        caused === "getConnection: All configured authentication methods failed"
          ? "sftp-sign-in-refused"
          : "sftp-sign-in-unfinished",
      username: "ana",
      credential: "password",
    });
    const shown = renderFailureForOperator(failure);
    if (caused !== undefined) expect(shown).toContain(`\ncaused by: ${caused}`);
    expect(shown.split(NOTICE)).toHaveLength(noticed ? 2 : 1);
    expect(lines.some((line) => line.endsWith(traced))).toBe(true);
  },
);

test.each([
  ["reason 2", [disconnect(2, "")]],
  ["reason 11", [disconnect(11, "")]],
  ["a reason the protocol does not define", [disconnect(99, "")]],
  ["a request to change the password", [message(60, text(""), text(""))]],
  [
    "a description under reason 2 that overruns its packet",
    [message(1, u32(2), u32(1_000), u32(0))],
  ],
  [
    "a description under reason 11 that overruns its packet",
    [message(1, u32(11), u32(1_000), u32(0))],
  ],
  [
    "a request to change the password that overruns its packet",
    [message(60, u32(1_000), u32(0))],
  ],
  ["no message at all", []],
])(
  "a failed sign-in says nothing of a message where the server sent no text, with %s",
  async (_, sent) => {
    const server = await serverAnswering((client) => {
      for (const payload of sent) sendRaw(client, payload);
      setTimeout(() => client.end(), 50);
    });
    const { failure, everything } = await failedDial(server);
    expect(failureCauseOf(failure)?.kind).toBe("sftp-sign-in-unfinished");
    expect(everything).not.toContain("also sent a message");
  },
);

test("the notice is the same whatever the server's text", async () => {
  const shown = new Set<string>();
  for (const description of ["x", PASSWORD, `${SERVER_TEXT}\n`.repeat(1_000)]) {
    const server = await serverAnswering((client) =>
      sendRaw(client, disconnect(2, description)),
    );
    shown.add(renderFailureForOperator((await failedDial(server)).failure));
  }
  expect([...shown]).toEqual([
    expect.stringContaining(
      `the server disconnected: protocol error. ${NOTICE}`,
    ),
  ]);
});

test("a sign-in with a key is told in the same words", async () => {
  const server = await serverAnswering(
    (client) => sendRaw(client, disconnect(2, SERVER_TEXT)),
    { method: "publickey" },
  );
  const { failure, everything } = await failedDial(server, {
    password: undefined,
    privateKey: HOST_KEY.private,
  });
  expect(failureCauseOf(failure)).toMatchObject({ credential: "key" });
  expect(renderFailureForOperator(failure)).toContain(NOTICE);
  expect(everything).not.toContain(SERVER_TEXT);
});

test("a password change the server asks for and waits on is noticed when the connect timer ends the sign-in", async () => {
  const server = await serverAnswering((client) =>
    sendRaw(client, message(60, text(SERVER_TEXT), text(""))),
  );
  const { failure, everything } = await failedDial(server, {
    readyTimeout: 1_000,
  });
  expect(failureCauseOf(failure)).toMatchObject({ timedOutMs: 1_000 });
  expect(renderFailureForOperator(failure)).toContain(NOTICE);
  expect(everything).not.toContain(SERVER_TEXT);
});

test.each([
  ["a disconnect", disconnect(2, SERVER_TEXT), "sftp-sign-in-unfinished"],
  [
    "its last refusal",
    message(51, text("publickey"), NO),
    "sftp-sign-in-refused",
  ],
])(
  "the server's text is not shown where it accepts the sign-in after %s",
  async (_, ends, kind) => {
    const server = await serverAnswering((client) => {
      sendRaw(client, ends);
      // While the client waits for the server's half of the connection to close.
      sendLate(client, 300, [
        message(52),
        message(4, Buffer.from([1]), text(SERVER_TEXT), text("")),
        disconnect(2, SERVER_TEXT),
      ]);
    });
    const { failure, lines, everything } = await failedDial(server);
    expect(lines.some((line) => /Received USERAUTH_SUCCESS/.test(line))).toBe(
      true,
    );
    expect(lines.at(-1)).not.toMatch(/Received USERAUTH_SUCCESS/);
    expect(everything).not.toContain(SERVER_TEXT);
    expect(renderFailureForOperator(failure)).toContain(NOTICE);
    expect(failureCauseOf(failure)?.kind).toBe(kind);
  },
);

test("a sign-in that succeeds after a request to change the password is not made again where the server leaves the subsystem unanswered", async () => {
  const server = await serverAnswering(
    (client, ctx) => {
      sendRaw(client, message(60, text(SERVER_TEXT), text("")));
      ctx.accept();
    },
    { onChannel: () => {} },
  );
  const { failure, lines, everything } = await failedDial(server, {
    readyTimeout: 500,
    maxReconnectAttempts: 2,
  });
  expect(
    lines.some((line) => line.endsWith("Received USERAUTH_PASSWD_CHANGEREQ")),
  ).toBe(true);
  expect(server.connections()).toBe(1);
  expect(failure).toBeInstanceOf(SubsystemOpenTimeoutError);
  expect(everything).not.toContain(NOTICE);
  expect(everything).not.toContain(SERVER_TEXT);
});

test("the server's text in a keyboard-interactive prompt is not shown while a sign-in is under way", async () => {
  const server = await serverAnswering(undefined, { prompt: true });
  const { failure, lines, everything } = await failedDial(server, {
    tryKeyboard: true,
  });
  expect(everything).not.toContain(SERVER_TEXT);
  expect(everything).not.toContain(NOTICE);
  expect(failureCauseOf(failure)?.kind).toBe("sftp-sign-in-refused");
  expect(
    lines.some((line) => line.endsWith("Received USERAUTH_INFO_REQUEST")),
  ).toBe(true);
});

test("the server's disconnect text is shown once the sign-in has succeeded", async () => {
  const server = await serverAnswering(undefined, {
    onChannel: (client) => sendRaw(client, disconnect(11, SERVER_TEXT)),
  });
  const { failure, lines, everything } = await failedDial(server);
  expect(failureCauseOf(failure)).toBeUndefined();
  expect(everything).not.toContain(NOTICE);
  expect(lines.join("\n")).toContain(
    `Inbound: Received DISCONNECT (11, "${SERVER_TEXT}")`,
  );
});

test("a run's error, event stream and log file hold a fixed reason in place of the server's text", async () => {
  const server = await serverAnswering((client) => {
    sendRaw(client, message(4, Buffer.from([1]), text(SERVER_TEXT), text("")));
    sendRaw(client, disconnect(12, `${SERVER_TEXT} ${PASSWORD}`));
  });
  const parsed = ssh2.utils.parseKey(HOST_KEY.private);
  if (parsed instanceof Error) throw parsed;
  const [hostKey] = [parsed].flat();
  const fingerprint = await computeHostKeyFingerprint(
    new Uint8Array(hostKey.getPublicSSH()),
  );
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-sign-in-text-"));
  try {
    fs.writeFileSync(
      path.join(work, "in.csv"),
      "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
    );
    fs.writeFileSync(path.join(work, "credential"), PASSWORD, { mode: 0o600 });
    const finished = await startCli({
      args: [
        "--server-host-key-fingerprint",
        fingerprint,
        "--server-password",
        "@credential",
        "--event-stream",
        "--log-level=trace",
        "--log-file=run.log",
        `sftp://ana@${server.host}:${server.port}/drop`,
        "in.csv",
        "out",
      ],
      cwd: work,
      timeoutMs: 50_000,
      eventStream: true,
    }).finished;
    const shown = describeCliRun("run", finished);
    expect(finished.exitCode, shown).toBe(69);
    expect(finished.stderr).toContain(
      "The connection to the SFTP server ended during the sign-in for user ana.",
    );
    const log = fs.readFileSync(path.join(work, "run.log"), "utf8");
    expect(log).toContain("Received DISCONNECT (too many connections)");
    for (const place of [finished.stderr, finished.fd3 ?? ""])
      expect(place).toContain(
        `the server disconnected: too many connections. ${NOTICE}`,
      );
    for (const place of [finished.stdout, finished.stderr, finished.fd3, log]) {
      expect(place).not.toContain(SERVER_TEXT);
      expect(place).not.toContain(PASSWORD);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
