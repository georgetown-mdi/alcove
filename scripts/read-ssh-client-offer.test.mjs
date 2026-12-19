import { spawn } from "node:child_process";
import net from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ssh2 from "ssh2";
import { describe, expect, it } from "vitest";

import {
  NAME_LIST_FIELDS,
  decodeKexinit,
  firstPacketPayload,
  readClientOffer,
} from "./read-ssh-client-offer.mjs";

const SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "read-ssh-client-offer.mjs",
);

function kexinitPayload(lists) {
  const parts = [Buffer.from([20]), Buffer.alloc(16)];
  for (const list of lists) {
    const text = Buffer.from(list.join(","), "latin1");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(text.length);
    parts.push(length, text);
  }
  parts.push(Buffer.from([0]), Buffer.alloc(4));
  return Buffer.concat(parts);
}

function packetOf(payload) {
  const paddingLength = 4;
  const header = Buffer.alloc(5);
  header.writeUInt32BE(payload.length + paddingLength + 1);
  header.writeUInt8(paddingLength, 4);
  return Buffer.concat([header, payload, Buffer.alloc(paddingLength)]);
}

/** Dials `port` with a real ssh2 client, which the reader cuts off. */
function dialWithSsh2(port) {
  const client = new ssh2.Client();
  client.on("error", () => {});
  client.connect({ host: "127.0.0.1", port, username: "smoke" });
  return client;
}

describe("decodeKexinit", () => {
  it("reads the ten name-lists in wire order", () => {
    const lists = NAME_LIST_FIELDS.map((field, index) =>
      index < 6 ? [`${field}-a`, `${field}-b`] : [],
    );
    const offer = decodeKexinit(kexinitPayload(lists));
    expect(Object.keys(offer)).toEqual(NAME_LIST_FIELDS);
    expect(offer.kex).toEqual(["kex-a", "kex-b"]);
    expect(offer.encryptionClientToServer).toEqual([
      "encryptionClientToServer-a",
      "encryptionClientToServer-b",
    ]);
    expect(offer.languagesServerToClient).toEqual([]);
  });

  it("refuses a packet that is not a KEXINIT", () => {
    const payload = kexinitPayload(NAME_LIST_FIELDS.map(() => []));
    payload.writeUInt8(1, 0);
    expect(() => decodeKexinit(payload)).toThrow(/not SSH_MSG_KEXINIT/);
  });

  it("refuses a name-list that runs past the payload", () => {
    const payload = kexinitPayload([["kex-a"]]).subarray(0, -5);
    expect(() => decodeKexinit(payload)).toThrow(/serverHostKey/);
  });
});

describe("firstPacketPayload", () => {
  const payload = kexinitPayload(NAME_LIST_FIELDS.map(() => ["x"]));
  const opening = Buffer.concat([
    Buffer.from("SSH-2.0-client\r\n"),
    packetOf(payload),
  ]);

  it("waits for the whole packet, then returns its payload", () => {
    expect(firstPacketPayload(opening.subarray(0, 20))).toBeUndefined();
    expect(firstPacketPayload(opening)).toEqual(payload);
  });

  it("refuses a first line that is not an SSH identification", () => {
    expect(() => firstPacketPayload(Buffer.from("GET / HTTP/1.1\r\n"))).toThrow(
      /not an SSH identification/,
    );
  });
});

describe("readClientOffer", () => {
  it("decodes the offer a real ssh2 client sends", async () => {
    let client;
    const offer = await readClientOffer({
      port: 0,
      timeoutSeconds: 10,
      onListening: (port) => {
        client = dialWithSsh2(port);
      },
    });
    client.end();
    expect(offer.kex.length).toBeGreaterThan(0);
    expect(offer.kex).toContain("kex-strict-c-v00@openssh.com");
    expect(offer.encryptionClientToServer).toContain("aes256-gcm@openssh.com");
    expect(offer.encryptionServerToClient).toEqual(
      offer.encryptionClientToServer,
    );
    expect(offer.serverHostKey.length).toBeGreaterThan(0);
  });

  it("rejects a client that closes before its KEXINIT", async () => {
    await expect(
      readClientOffer({
        port: 0,
        timeoutSeconds: 10,
        onListening: (port) => {
          const socket = net.connect(port, "127.0.0.1", () => socket.end());
        },
      }),
    ).rejects.toThrow(/closed before sending its KEXINIT/);
  });
});

describe("the command line", () => {
  it("prints the offer as JSON once a client has dialed", async () => {
    const child = spawn(process.execPath, [SCRIPT, "0", "10"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let client;
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      const listening = /listening on (\d+)/.exec(stderr);
      if (listening !== null && client === undefined)
        client = dialWithSsh2(Number(listening[1]));
    });
    const code = await new Promise((settle) => child.on("close", settle));
    client?.end();
    expect(code).toBe(0);
    const offer = JSON.parse(stdout);
    expect(offer.kex).toContain("kex-strict-c-v00@openssh.com");
  });

  it("refuses a malformed argument list", async () => {
    const child = spawn(process.execPath, [SCRIPT, "port"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    const code = await new Promise((settle) => child.on("close", settle));
    expect(code).toBe(2);
  });
});
