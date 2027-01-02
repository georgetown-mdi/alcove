// The built Alcove CLI over a shared folder that stops responding while the
// CLI hands over its payload, with a payload whose exchange record is slow to
// build. From the first rename of a file of at least HELD_SEND_MIN_BYTES, each
// rename, listing and removal, which the CLI's close is made of, takes HELD_MS
// longer, and so does the record's commitment to the payload the CLI sent.
// HELD_SEND_FILE is written as the first begins. ALCOVE_CLI_ENTRY names the
// built CLI.
//
// The patches are on the promises API's default export, which the CLI's shared
// folder client calls, and on Web Crypto's HMAC, which the record is built
// with.

import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { pathToFileURL } from "node:url";

const minBytes = Number(process.env.HELD_SEND_MIN_BYTES);
const heldMs = Number(process.env.HELD_MS);
let stalled = false;
const held = async () => {
  if (stalled) await new Promise((resolve) => setTimeout(resolve, heldMs));
};

const rename = fsPromises.rename;
fsPromises.rename = async (from, to) => {
  if (!stalled && fs.statSync(from).size >= minBytes) {
    stalled = true;
    fs.writeFileSync(process.env.HELD_SEND_FILE, String(to));
  }
  await held();
  return rename(from, to);
};

for (const name of ["opendir", "unlink"]) {
  const call = fsPromises[name];
  fsPromises[name] = async (...args) => {
    await held();
    return call(...args);
  };
}

const { subtle } = globalThis.crypto;
const sign = subtle.sign.bind(subtle);
subtle.sign = async (algorithm, key, data) => {
  const bytes = ArrayBuffer.isView(data)
    ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    : Buffer.from(data);
  if (bytes.includes("alcove-commit-payload-sent/")) await held();
  return sign(algorithm, key, data);
};

process.argv[1] = process.env.ALCOVE_CLI_ENTRY;
await import(pathToFileURL(process.env.ALCOVE_CLI_ENTRY).href);
