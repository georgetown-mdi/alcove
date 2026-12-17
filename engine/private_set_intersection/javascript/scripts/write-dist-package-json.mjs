// Writes the packed tarball's package.json: the engine's package.json without
// `engines` and `allowScripts`. Both bind only at the engine's own npm prefix,
// and npm copies a dependency's `engines` into the consumer's lockfile entry.
// The output is a function of the input alone, so a rebuild of the same commit
// reproduces it byte for byte.
//
// Usage: node write-dist-package-json.mjs <source package.json> <destination>

import { readFileSync, writeFileSync } from "node:fs";

const STRIPPED_FIELDS = ["engines", "allowScripts"];

const [source, destination, ...extra] = process.argv.slice(2);
if (!source || !destination || extra.length > 0) {
  console.error("usage: write-dist-package-json.mjs <source> <destination>");
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(source, "utf8"));
for (const field of STRIPPED_FIELDS) delete manifest[field];
writeFileSync(destination, `${JSON.stringify(manifest, null, 2)}\n`);
