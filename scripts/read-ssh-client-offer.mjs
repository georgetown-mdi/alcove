#!/usr/bin/env node
// Accepts one SSH client connection, reads the client's SSH_MSG_KEXINIT, and
// prints the algorithms it offers as one JSON object on stdout. The first
// binary packet of an SSH connection is unencrypted, so the offer is read off
// the wire without a host key or any key exchange.
//
// Usage: read-ssh-client-offer.mjs <port> <timeout-seconds>
//
// Listens on 127.0.0.1:<port> (0 picks a free port) and writes
// "listening on <port>" to stderr once it accepts connections. It sends an
// identification line, reads the client's identification and first packet,
// closes the connection, and exits 0. It exits 1 when no KEXINIT arrives
// within the timeout or the first packet is something else.
// image_smoke.yaml runs it inside the -fips image, where the console's
// host-key probe dials it.

import net from "node:net";
import { fileURLToPath } from "node:url";

const SSH_MSG_KEXINIT = 20;
// RFC 4253 6.1: an implementation must accept packets of 35000 bytes, and a
// KEXINIT is far smaller, so anything past this is not a client's offer.
const MAX_BUFFERED_BYTES = 64 * 1024;
const MAX_IDENTIFICATION_LINE_BYTES = 255;

/** The ten name-lists of a KEXINIT payload, in wire order (RFC 4253 7.1). */
export const NAME_LIST_FIELDS = [
  "kex",
  "serverHostKey",
  "encryptionClientToServer",
  "encryptionServerToClient",
  "macClientToServer",
  "macServerToClient",
  "compressionClientToServer",
  "compressionServerToClient",
  "languagesClientToServer",
  "languagesServerToClient",
];

/**
 * Decodes a KEXINIT payload (message number, cookie, ten name-lists) into an
 * object keyed by {@link NAME_LIST_FIELDS}. Throws when the payload is not a
 * KEXINIT or a name-list runs past its end.
 */
export function decodeKexinit(payload) {
  if (payload.length < 17 || payload.readUInt8(0) !== SSH_MSG_KEXINIT)
    throw new Error(
      `the client's first packet is not SSH_MSG_KEXINIT (message ${payload.length === 0 ? "none" : payload.readUInt8(0)})`,
    );
  const offer = {};
  let offset = 17;
  for (const field of NAME_LIST_FIELDS) {
    if (offset + 4 > payload.length)
      throw new Error(`the KEXINIT ends before its ${field} name-list`);
    const length = payload.readUInt32BE(offset);
    offset += 4;
    if (offset + length > payload.length)
      throw new Error(`the KEXINIT's ${field} name-list runs past its end`);
    const text = payload.subarray(offset, offset + length).toString("latin1");
    offer[field] = text === "" ? [] : text.split(",");
    offset += length;
  }
  return offer;
}

/**
 * Reads, from the bytes a client sent, its identification line and the
 * payload of its first binary packet. Returns undefined while more bytes are
 * needed, and throws when the bytes cannot be an SSH client's opening.
 */
export function firstPacketPayload(received) {
  const lineEnd = received.indexOf("\n");
  if (lineEnd === -1) {
    if (received.length > MAX_IDENTIFICATION_LINE_BYTES)
      throw new Error("the client sent no SSH identification line");
    return undefined;
  }
  if (!received.subarray(0, 4).equals(Buffer.from("SSH-")))
    throw new Error("the client's first line is not an SSH identification");
  const packet = received.subarray(lineEnd + 1);
  if (packet.length < 5) return undefined;
  const packetLength = packet.readUInt32BE(0);
  if (packetLength + 4 > MAX_BUFFERED_BYTES)
    throw new Error(`the client's first packet claims ${packetLength} bytes`);
  if (packet.length < 4 + packetLength) return undefined;
  const paddingLength = packet.readUInt8(4);
  if (paddingLength + 1 > packetLength)
    throw new Error("the client's first packet has more padding than bytes");
  return packet.subarray(5, 4 + packetLength - paddingLength);
}

/**
 * Listens for one client and resolves with its decoded offer. `onListening`
 * receives the bound port.
 */
export function readClientOffer({ port, timeoutSeconds, onListening }) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      server.close();
      reject(
        new Error(`no SSH client sent a KEXINIT within ${timeoutSeconds}s`),
      );
    }, timeoutSeconds * 1000);
    const finish = (socket, settle) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      server.close();
      settle();
    };
    server.once("connection", (socket) => {
      server.close();
      socket.write("SSH-2.0-AlcoveImageSmoke\r\n");
      let received = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        if (settled) return;
        received = Buffer.concat([received, chunk]);
        let payload;
        try {
          if (received.length > MAX_BUFFERED_BYTES)
            throw new Error("the client sent more than a KEXINIT's bytes");
          payload = firstPacketPayload(received);
          if (payload === undefined) return;
          const offer = decodeKexinit(payload);
          finish(socket, () => resolve(offer));
        } catch (error) {
          finish(socket, () => reject(error));
        }
      });
      socket.on("error", (error) => finish(socket, () => reject(error)));
      socket.on("close", () =>
        finish(socket, () =>
          reject(new Error("the client closed before sending its KEXINIT")),
        ),
      );
    });
    server.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.listen(port, "127.0.0.1", () => onListening(server.address().port));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [portArgument, timeoutArgument] = process.argv.slice(2);
  const port = Number(portArgument);
  const timeoutSeconds = Number(timeoutArgument);
  if (
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !Number.isFinite(timeoutSeconds) ||
    timeoutSeconds <= 0
  ) {
    console.error("usage: read-ssh-client-offer.mjs <port> <timeout-seconds>");
    process.exit(2);
  }
  try {
    const offer = await readClientOffer({
      port,
      timeoutSeconds,
      onListening: (bound) => console.error(`listening on ${bound}`),
    });
    console.log(JSON.stringify(offer));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
