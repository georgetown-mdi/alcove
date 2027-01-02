// Loaded into an `alcove` process with `node --import` to make its exchange
// record slow to build, as a large payload does: the HMAC that commits to the
// payload this party sent waits ALCOVE_TEST_RECORD_DELAY_MS first.

import { setTimeout as delay } from "node:timers/promises";

const DOMAIN = "alcove-commit-payload-sent/";
const delayMs = Number(process.env.ALCOVE_TEST_RECORD_DELAY_MS);
const { subtle } = globalThis.crypto;
const sign = subtle.sign.bind(subtle);

subtle.sign = async (algorithm, key, data) => {
  const bytes = ArrayBuffer.isView(data)
    ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    : Buffer.from(data);
  if (bytes.includes(DOMAIN)) await delay(delayMs);
  return sign(algorithm, key, data);
};
