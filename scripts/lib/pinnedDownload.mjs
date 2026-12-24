// Downloads a file a committed pin names, refusing any other bytes than the
// ones the pin's SHA-256 names: the Node.js zip and the WiX installer the
// native Windows packaging scripts use.

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

/**
 * Throws unless `bytes` have the SHA-256 `expected`, a hex string. The failure
 * names the pin's file, `pinPath`, and where the release publishes its hash,
 * `hashSource`.
 */
export function verifySha256(bytes, expected, name, { pinPath, hashSource }) {
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected.toLowerCase()) {
    throw new Error(
      `${name} has SHA-256 ${actual}, but ${pinPath} expects ${expected}. Run the step again, and if the hash still differs, compare the pin with ${hashSource}.`,
    );
  }
}

/**
 * Downloads `url` and writes it to `destination` only once its SHA-256 matches
 * `sha256`, so a file with any other hash is never on disk. `releaseSite`
 * names where the releases the pin picks from are listed.
 */
export async function downloadPinned(
  { url, sha256, destination, pinPath, hashSource, releaseSite },
  fetchFile = fetch,
) {
  const response = await fetchFile(url);
  if (!response.ok) {
    throw new Error(
      `downloading ${url} failed with HTTP ${response.status}. For a 404, check that the version in ${pinPath} names a release on ${releaseSite}. Otherwise run the step again.`,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  verifySha256(bytes, sha256, url, { pinPath, hashSource });
  writeFileSync(destination, bytes);
}
