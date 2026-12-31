// Key-exchange message 3 failing on file sync: the initiator has already put
// the encryption layer over the connection when the responder's cleartext abort
// arrives, so its transport refuses the abort unparsed as a `security` failure
// and consumes it, and the responder's teardown does not wait out its drain
// (docs/spec/KEY_EXCHANGE.md, "A failure of message 3").

import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, test, vi } from "vitest";

import { EncryptedMessageConnection } from "../src/encryptedMessageConnection.ts";
import {
  FileSyncConnection,
  TERMINAL_FRAME_DRAIN_TIMEOUT_MS,
} from "@alcove/file-sync/fileSyncConnection";
import { ackMarkerName } from "@alcove/file-sync/fileSyncNames";
import {
  fromEventConnection,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import {
  AuthenticationError,
  ConnectionError,
  PartnerProtocolRefusalError,
} from "@alcove/errors/errors";
import { runKex, supportedVersions } from "../src/kex.ts";
import {
  isKeyExchangeAbort,
  partnerAbortedKeyExchange,
  unencryptedMessageRefused,
} from "@alcove/connection/keyExchangeAbort";
import { deriveHistoryVerifier } from "../src/rotationHistory.ts";
import * as BoundedJson from "@alcove/untrusted-text/boundedJson";
import {
  encodeHello,
  helloWire,
  readHello,
} from "@alcove/connection/versionHello";
import { fromBase64Url, toBase64Url } from "@alcove/crypto-primitives/crypto";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";

vi.mock("@alcove/untrusted-text/boundedJson", async (importOriginal) => {
  const original = await importOriginal<typeof BoundedJson>();
  return { ...original, parseBoundedJson: vi.fn(original.parseBoundedJson) };
});

const ID_A = "00000000-0000-4000-8000-000000000001";
const ID_B = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const DIR = "/test";
const PSK = new Uint8Array(32).fill(7);
const OTHER_PSK = new Uint8Array(32).fill(8);
const ABORT_JSON = Buffer.from('"kexMsg":"abort"');
// Well under the drain the responder's close waits for an unconsumed file.
const CLOSE_WITHIN_MS = 5_000;

type PartyOptions = Partial<
  NonNullable<ConstructorParameters<typeof FileSyncConnection>[1]>
>;

function party(
  id: string,
  files: Map<string, Buffer>,
  opts: PartyOptions,
): FileSyncConnection {
  const conn = new FileSyncConnection(makeMockClient({ files }).client, {
    pollingFrequency: 5,
    timeToLive: new Date(Date.now() + 100_000),
    verbose: -1,
    ...opts,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = DIR;
  return conn;
}

// Flips the first character of message 3's confirmation tag, so the responder
// fails it and sends the abort.
function corruptMessage3(conn: MessageConnection): void {
  const send = conn.send.bind(conn);
  conn.send = (message: unknown) => {
    const msg = message as { kexMsg?: string; confirm?: string };
    if (msg.kexMsg === "3" && msg.confirm !== undefined)
      return send({
        ...msg,
        confirm: (msg.confirm[0] === "A" ? "B" : "A") + msg.confirm.slice(1),
      });
    return send(message);
  };
}

const parsed = (json: Buffer): boolean =>
  vi
    .mocked(BoundedJson.parseBoundedJson)
    .mock.calls.some(([input]) =>
      Buffer.from(
        typeof input === "string" ? Buffer.from(input) : input,
      ).includes(json),
    );

const MODES: { mode: string; opts: PartyOptions }[] = [
  { mode: "the lock rendezvous, delete mode", opts: {} },
  {
    mode: "the lockless rendezvous, delete mode",
    opts: { locklessRendezvous: true },
  },
  {
    mode: "retain mode",
    opts: {
      locklessRendezvous: true,
      retainFiles: true,
      timestampInFilename: true,
    },
  },
];

describe.each(MODES)("message 3 failing after $mode", ({ opts }) => {
  test("the initiator refuses the abort unparsed as a security failure and consumes it, and the responder's close does not wait out the drain", async () => {
    expect(CLOSE_WITHIN_MS).toBeLessThan(TERMINAL_FRAME_DRAIN_TIMEOUT_MS);
    vi.mocked(BoundedJson.parseBoundedJson).mockClear();
    const files = new Map<string, Buffer>();
    const a = party(ID_A, files, opts);
    const b = party(ID_B, files, opts);
    await Promise.all([a.synchronize(), b.synchronize()]);
    const initiatorConn = fromEventConnection(a, { inactivityTimeoutMs: 3000 });
    const responderConn = fromEventConnection(b, { inactivityTimeoutMs: 3000 });
    a.start();
    b.start();
    corruptMessage3(initiatorConn);

    const initiator = (async () => {
      const keying = await runKex(initiatorConn, "initiator", PSK, true);
      const secure = await EncryptedMessageConnection.create(
        initiatorConn,
        keying,
        "initiator",
      );
      // The refusal can fail the connection before this send completes.
      await secure.send({ terms: 1 });
      await secure.receive();
    })().then(
      () => undefined,
      (err: unknown) => err,
    );
    const responder = runKex(responderConn, "responder", PSK, true).then(
      () => undefined,
      (err: unknown) => err,
    );
    const [initiatorFailure, responderFailure] = await Promise.all([
      initiator,
      responder,
    ]);

    expect(responderFailure).toBeInstanceOf(Error);
    expect(initiatorFailure).toBeInstanceOf(ConnectionError);
    expect((initiatorFailure as ConnectionError).kind).toBe("security");
    expect((initiatorFailure as Error).message).toMatch(
      /unencrypted message on an encrypted channel/,
    );
    expect(unencryptedMessageRefused(initiatorFailure)).toBe(true);
    expect(unencryptedMessageRefused(responderFailure)).toBe(false);
    // Message 3 went through the spied parse, so the abort's absence counts.
    expect(parsed(Buffer.from('"kexMsg":"3"'))).toBe(true);
    expect(parsed(ABORT_JSON)).toBe(false);

    const abortFiles = [...files.entries()]
      .filter(([, body]) => body.includes(ABORT_JSON))
      .map(([path]) => path.slice(DIR.length + 1));
    if (opts.retainFiles) {
      expect(abortFiles).toHaveLength(1);
      const ack = ackMarkerName(ID_A, abortFiles[0]!.slice(0, -".json".length));
      expect(files.has(`${DIR}/${ack}`)).toBe(true);
    } else {
      expect(abortFiles).toEqual([]);
    }

    const closing = responderConn.close().then(() => "closed");
    const outcome = await Promise.race([
      closing,
      delay(CLOSE_WITHIN_MS).then(() => "still waiting"),
    ]);
    expect(outcome).toBe("closed");
    await initiatorConn.close().catch(() => {});
  });
});

// A message 2 whose hello does not parse: the initiator aborts before it has
// negotiated, at envelope version 1 as every JSON message is, while the
// responder has negotiated version 2 (docs/spec/FILE_SYNC.md, "Message body
// format").
describe.each(MODES)("message 2 failing after $mode", ({ opts }) => {
  test("the responder reads the initiator's pre-negotiation abort and fails with the generic failure, not an incompatible version", async () => {
    const files = new Map<string, Buffer>();
    const a = party(ID_A, files, opts);
    const b = party(ID_B, files, opts);
    await Promise.all([a.synchronize(), b.synchronize()]);
    const initiatorConn = fromEventConnection(a, { inactivityTimeoutMs: 3000 });
    const responderConn = fromEventConnection(b, { inactivityTimeoutMs: 3000 });
    a.start();
    b.start();
    const send = responderConn.send.bind(responderConn);
    responderConn.send = (message: unknown) => {
      const msg = message as { kexMsg?: string };
      return send(msg.kexMsg === "2" ? { ...msg, hello: "!" } : message);
    };

    const [initiatorFailure, responderFailure] = await Promise.all([
      runKex(initiatorConn, "initiator", PSK, true).catch((e: unknown) => e),
      runKex(responderConn, "responder", PSK, true).catch((e: unknown) => e),
    ]);

    expect(initiatorFailure).toBeInstanceOf(AuthenticationError);
    expect(responderFailure).toBeInstanceOf(AuthenticationError);
    expect(responderFailure).not.toBeInstanceOf(PartnerProtocolRefusalError);
    const abortFile = [...files.values()].find((body) =>
      body.includes(ABORT_JSON),
    );
    if (opts.retainFiles) expect(abortFile?.[0]).toBe(1);
    await Promise.all([
      initiatorConn.close().catch(() => {}),
      responderConn.close().catch(() => {}),
    ]);
  });
});

// Rewrites the hello of one key-exchange message on the wire to offer envelope
// version 1 alone, so the two parties adopt different envelope versions before
// either tag is checked.
function narrowHelloToEnvelope1(
  conn: MessageConnection,
  kexMsg: "1" | "2",
): void {
  const send = conn.send.bind(conn);
  conn.send = (message: unknown) => {
    const msg = message as { kexMsg?: string; hello?: string };
    if (msg.kexMsg !== kexMsg || msg.hello === undefined) return send(message);
    const hello = readHello(msg.hello);
    if (hello === undefined) throw new Error("the test's hello did not parse");
    return send({
      ...msg,
      hello: helloWire(encodeHello({ ...hello.versions, envelope: [1] })),
    });
  };
}

// Each side writes every JSON message at envelope version 1, so the abort and
// its reply are read and consumed whichever envelope version each side adopted
// (docs/spec/FILE_SYNC.md, "Message body format").
describe.each(MODES)(
  "a hello narrowed to envelope version 1 after $mode",
  ({ opts }) => {
    test.each([
      { kexMsg: "1" as const, closing: "initiator" },
      { kexMsg: "2" as const, closing: "responder" },
    ])(
      "in message $kexMsg, both sides fail with the generic failure and the $closing's close does not wait out the drain",
      async ({ kexMsg, closing }) => {
        expect(CLOSE_WITHIN_MS).toBeLessThan(TERMINAL_FRAME_DRAIN_TIMEOUT_MS);
        const files = new Map<string, Buffer>();
        const a = party(ID_A, files, opts);
        const b = party(ID_B, files, opts);
        await Promise.all([a.synchronize(), b.synchronize()]);
        const initiatorConn = fromEventConnection(a, {
          inactivityTimeoutMs: 3000,
        });
        const responderConn = fromEventConnection(b, {
          inactivityTimeoutMs: 3000,
        });
        a.start();
        b.start();
        narrowHelloToEnvelope1(
          kexMsg === "1" ? initiatorConn : responderConn,
          kexMsg,
        );

        const [initiatorFailure, responderFailure] = await Promise.all([
          runKex(initiatorConn, "initiator", PSK, true).catch(
            (e: unknown) => e,
          ),
          runKex(responderConn, "responder", PSK, true).catch(
            (e: unknown) => e,
          ),
        ]);

        for (const failure of [initiatorFailure, responderFailure]) {
          expect(failure).toBeInstanceOf(AuthenticationError);
          expect((failure as AuthenticationError).kind).toBe("security");
          expect(failure).not.toBeInstanceOf(PartnerProtocolRefusalError);
        }

        const closingSide = closing === "initiator" ? a : b;
        const started = Date.now();
        const outcome = await Promise.race([
          closingSide.close().then(() => "closed"),
          delay(CLOSE_WITHIN_MS).then(() => "still waiting"),
        ]);
        expect(
          outcome,
          `${closing} close after ${Date.now() - started} ms`,
        ).toBe("closed");
        await Promise.all([
          initiatorConn.close().catch(() => {}),
          responderConn.close().catch(() => {}),
        ]);
      },
    );
  },
);

interface KexSide {
  psk?: Uint8Array<ArrayBuffer>;
  retired?: Uint8Array<ArrayBuffer>;
  supported?: ReturnType<typeof supportedVersions>;
}

const otherProtocol = { ...supportedVersions(), protocol: [999] };

// Which side reads the other's abort: `told` in its failure's mark, `tells` in
// its connection's written abort. A side can do both.
const REFUSALS: {
  refusal: string;
  initiator?: KexSide;
  responder?: KexSide;
  initiatorShows: { told: boolean; tells: boolean };
  responderShows: { told: boolean; tells: boolean };
}[] = [
  {
    refusal: "a shared secret that does not match",
    responder: { psk: OTHER_PSK },
    initiatorShows: { told: true, tells: true },
    responderShows: { told: true, tells: true },
  },
  {
    refusal: "no version in common",
    responder: { supported: otherProtocol },
    initiatorShows: { told: true, tells: false },
    responderShows: { told: false, tells: true },
  },
  {
    refusal: "an older copy at the responder",
    initiator: { psk: OTHER_PSK, retired: PSK },
    initiatorShows: { told: false, tells: true },
    responderShows: { told: true, tells: true },
  },
  {
    refusal: "an older copy at the initiator",
    responder: { psk: OTHER_PSK, retired: PSK },
    initiatorShows: { told: true, tells: true },
    responderShows: { told: true, tells: true },
  },
];

async function refusedKeyExchange(
  opts: PartyOptions,
  sides: { initiator?: KexSide; responder?: KexSide },
  arrange: (
    connections: Record<"a" | "b", FileSyncConnection>,
  ) => void = () => {},
) {
  const files = new Map<string, Buffer>();
  const a = party(ID_A, files, opts);
  const b = party(ID_B, files, opts);
  await Promise.all([a.synchronize(), b.synchronize()]);
  arrange({ a, b });
  const run = async (
    conn: FileSyncConnection,
    role: "initiator" | "responder",
    side: KexSide = {},
  ) => {
    const messages = fromEventConnection(conn, { inactivityTimeoutMs: 1000 });
    conn.start();
    const failure = await runKex(
      messages,
      role,
      side.psk ?? PSK,
      true,
      {
        history:
          side.retired === undefined
            ? []
            : [
                fromBase64Url(
                  await deriveHistoryVerifier(toBase64Url(side.retired)),
                ),
              ],
      },
      side.supported,
    ).then(
      () => {
        throw new Error("the key exchange completed");
      },
      (error: unknown) => error,
    );
    return {
      messages,
      shows: {
        told: partnerAbortedKeyExchange(failure),
        tells: conn.abortFrameWritten,
      },
    };
  };
  const [initiator, responder] = await Promise.all([
    run(a, "initiator", sides.initiator),
    run(b, "responder", sides.responder),
  ]);
  await Promise.all(
    [initiator, responder].map(({ messages }) =>
      messages.close().catch(() => {}),
    ),
  );
  return { initiator: initiator.shows, responder: responder.shows };
}

describe.each(MODES)("a key exchange refused after $mode", ({ opts }) => {
  test.each(REFUSALS)(
    "over $refusal shows on each side that it wrote its abort or read its partner's",
    async ({ initiator, responder, initiatorShows, responderShows }) => {
      expect(await refusedKeyExchange(opts, { initiator, responder })).toEqual({
        initiator: initiatorShows,
        responder: responderShows,
      });
    },
  );
});

test("an abort of the key exchange that could not be written shows on neither side", async () => {
  expect(
    await refusedKeyExchange({}, { responder: { psk: OTHER_PSK } }, ({ a }) => {
      const { client } = a as unknown as {
        client: { put: (chunks: Buffer[], ...rest: unknown[]) => unknown };
      };
      const put = client.put.bind(client);
      client.put = (chunks, ...rest) =>
        Buffer.concat([chunks].flat()).includes(ABORT_JSON)
          ? Promise.reject(new Error("the folder is gone"))
          : put(chunks, ...rest);
    }),
  ).toEqual({
    initiator: { told: false, tells: false },
    responder: { told: false, tells: false },
  });
});

test.each([undefined, null, "abort", { kexMsg: "3" }, { decision: "abort" }])(
  "%j is not an abort of the key exchange",
  (frame) => {
    expect(isKeyExchangeAbort(frame)).toBe(false);
  },
);
