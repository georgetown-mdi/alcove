#!/usr/bin/env node
// Names the root component of the release SBOM, run by the sbom job of
// .github/workflows/release.yaml on the file `npm sbom` wrote, from the
// workspace root.
//
// `npm sbom` names the root component after the checkout's directory and gives
// it the root manifest's version, 0.0.0, with a bom-ref and package URL from
// the root manifest's name. This sets the name and version to the product's,
// read from apps/cli/package.json (release step 2 sets it), the package URL to
// the tagged source, and the bom-ref, at every use, to that package URL: the
// CLI's own component already has the bom-ref `<name>@<version>`, and a
// bom-ref is unique within a BOM.
//
// Usage: node scripts/release-sbom.mjs <bom-file>

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_PURL = "pkg:github/georgetown-mdi/alcove";

/**
 * Returns the BOM with its root component named for the product release.
 * @param {object} bom a CycloneDX BOM as `npm sbom` writes it
 * @param {{ name: string, version: string }} product the CLI package's name and version
 */
export function nameReleaseRoot(bom, product) {
  const root = bom.metadata?.component;
  if (!root) throw new Error("the BOM has no metadata.component to name");
  const oldRef = root["bom-ref"];
  const newRef = `${SOURCE_PURL}@v${product.version}`;
  if ((bom.components ?? []).some((c) => c["bom-ref"] === newRef))
    throw new Error(`a component of the BOM already has the bom-ref ${newRef}`);
  root.name = product.name;
  root.version = product.version;
  root["bom-ref"] = newRef;
  root.purl = newRef;
  root.type = "application";
  root.properties = (root.properties ?? []).filter(
    (property) => property.name !== "cdx:npm:package:private",
  );
  if (root.properties.length === 0) delete root.properties;
  for (const entry of bom.dependencies ?? []) {
    if (entry.ref === oldRef) entry.ref = newRef;
    if (entry.dependsOn)
      entry.dependsOn = entry.dependsOn.map((ref) =>
        ref === oldRef ? newRef : ref,
      );
  }
  return bom;
}

function main(argv) {
  if (argv.length !== 1) {
    process.stderr.write("usage: node scripts/release-sbom.mjs <bom-file>\n");
    return 2;
  }
  const [bomFile] = argv;
  const { name, version } = JSON.parse(
    readFileSync(resolve("apps/cli/package.json"), "utf8"),
  );
  const bom = nameReleaseRoot(JSON.parse(readFileSync(bomFile, "utf8")), {
    name,
    version,
  });
  writeFileSync(bomFile, `${JSON.stringify(bom, null, 2)}\n`);
  process.stdout.write(
    `${bomFile}: root component ${bom.metadata.component["bom-ref"]}\n`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
