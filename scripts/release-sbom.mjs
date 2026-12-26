#!/usr/bin/env node
// Writes the release SBOM. Run from the workspace root, by the sbom job of
// .github/workflows/release.yaml and by hand (docs/RELEASES.md).
//
// `npm sbom --omit=dev` over a full install leaves out a shipped package that a
// development dependency also uses. So this copies what an install reads into a
// temporary folder, deletes every devDependencies block from the copy, installs
// it with `npm ci --omit=dev --ignore-scripts`, and runs `npm sbom` there. It
// writes no file when a third-party name and version that `npm ls` lists in that
// install is missing from the BOM. The checkout is only read.
//
// `npm sbom` names the root component after its folder and gives it the root
// manifest's version, 0.0.0, with a bom-ref and package URL from the root
// manifest's name. This sets the name and version to the product's, read from
// apps/cli/package.json (release step 2 sets it), the package URL to the tagged
// source, and the bom-ref, at every use, to that package URL: the CLI's own
// component already has the bom-ref `<name>@<version>`, and a bom-ref is unique
// within a BOM.
//
// `npm sbom -w <workspace>` lists an app's component but no dependency of the
// root on it, so a reader following dependsOn from the root would miss the apps
// and what only they use. This adds each shipped workspace the root lacks, and
// writes no file when the BOM does not list one.
//
// Usage: node scripts/release-sbom.mjs <bom-file>

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE_PURL = "pkg:github/georgetown-mdi/alcove";
const SHIPPED = [
  "packages/core",
  "apps/cli",
  "apps/web",
  "apps/console",
  "packages/sftp-relay",
];
const SCOPE = SHIPPED.flatMap((workspace) => ["-w", workspace]);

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

/** Adds each `<name>@<version>` in `shipped` to what the root depends on. */
function linkShipped(bom, shipped) {
  const listed = new Set((bom.components ?? []).map((c) => c["bom-ref"]));
  const absent = shipped.filter((ref) => !listed.has(ref));
  if (absent.length > 0)
    throw new Error(
      `npm sbom left out ${absent.join(", ")}, which the release ships, so no BOM was written. See docs/RELEASES.md, step 8.`,
    );
  const rootRef = bom.metadata.component["bom-ref"];
  const root = bom.dependencies.find((entry) => entry.ref === rootRef);
  root.dependsOn = [...new Set([...root.dependsOn, ...shipped])];
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/**
 * Lays out in `copy` what `npm ci` reads from `checkout`, without any
 * devDependencies, and returns the names of the workspace packages.
 */
function copyWithoutDevDependencies(checkout, copy) {
  const place = (path) => {
    mkdirSync(dirname(join(copy, path)), { recursive: true });
    return join(copy, path);
  };
  const put = (path) => copyFileSync(join(checkout, path), place(path));
  const writeJson = (path, value) =>
    writeFileSync(place(path), `${JSON.stringify(value, null, 2)}\n`);

  const lock = readJson(join(checkout, "package-lock.json"));
  const ownNames = new Set();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (entry.resolved?.startsWith("file:")) put(entry.resolved.slice(5));
    // The other keys are the root and the workspaces.
    if (path.includes("node_modules")) continue;
    const manifest = readJson(join(checkout, path, "package.json"));
    ownNames.add(manifest.name);
    delete manifest.devDependencies;
    delete entry.devDependencies;
    writeJson(join(path, "package.json"), manifest);
  }
  writeJson("package-lock.json", lock);
  if (existsSync(join(checkout, ".npmrc"))) put(".npmrc");
  return ownNames;
}

/** Runs npm in `cwd` and returns its stdout where `stdout` is "pipe". */
function npm(cwd, args, stdout = "pipe") {
  const run = spawnSync("npm", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 2 ** 28,
    stdio: ["ignore", stdout, "inherit"],
  });
  if (run.status !== 0) {
    throw new Error(
      `npm ${args.join(" ")} failed (${run.error?.message ?? `exit ${run.status ?? run.signal}`}). Fix what npm reports above and run this again.`,
    );
  }
  return run.stdout;
}

/** Parses what `npm <args>` printed. */
function parseNpmJson(args, text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      `npm ${args.join(" ")} printed no usable JSON, so no BOM was written. Check the npm version and run this again.`,
    );
  }
}

/** The third-party `name@version`s in `npm ls`'s tree that the BOM lacks. */
function missingFromBom(bom, tree, ownNames) {
  const listed = new Set(
    (bom.components ?? []).map((c) => `${c.name}@${c.version}`),
  );
  const missing = new Set();
  const walk = (node) => {
    for (const [name, dependency] of Object.entries(node.dependencies ?? {})) {
      // npm ls writes an optional peer it did not install as an empty object.
      if (!dependency.version) continue;
      const id = `${name}@${dependency.version}`;
      if (!ownNames.has(name) && !listed.has(id)) missing.add(id);
      walk(dependency);
    }
  };
  walk(tree);
  return [...missing].sort();
}

/** The BOM of the production install of `checkout`, as `npm sbom` writes it. */
function productionBom(checkout) {
  // npm writes real paths, which the replacement below has to match.
  const copy = realpathSync(mkdtempSync(join(tmpdir(), "release-sbom-copy-")));
  try {
    const ownNames = copyWithoutDevDependencies(checkout, copy);
    npm(
      copy,
      ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
      "inherit",
    );
    const sbomArgs = [
      "sbom",
      "--sbom-format",
      "cyclonedx",
      "--omit=dev",
      ...SCOPE,
    ];
    const written = npm(copy, sbomArgs);
    // A vendored tarball's URL would otherwise name the temporary folder.
    const bom = parseNpmJson(
      sbomArgs,
      written.replaceAll(`file:${copy}/`, "file:"),
    );
    const lsArgs = ["ls", "--all", "--omit=dev", "--json", ...SCOPE];
    const tree = parseNpmJson(lsArgs, npm(copy, lsArgs));
    const missing = missingFromBom(bom, tree, ownNames);
    if (missing.length > 0) {
      throw new Error(
        `npm sbom left out ${missing.join(", ")}, which the production install holds, so no BOM was written. See docs/RELEASES.md, step 8.`,
      );
    }
    linkShipped(
      bom,
      SHIPPED.map((workspace) => {
        const own = readJson(join(checkout, workspace, "package.json"));
        return `${own.name}@${own.version}`;
      }),
    );
    return bom;
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

function main(argv) {
  if (argv.length !== 1) {
    process.stderr.write("usage: node scripts/release-sbom.mjs <bom-file>\n");
    return 2;
  }
  const [bomFile] = argv;
  try {
    const { name, version } = readJson(resolve("apps/cli/package.json"));
    const bom = nameReleaseRoot(productionBom(process.cwd()), {
      name,
      version,
    });
    writeFileSync(bomFile, `${JSON.stringify(bom, null, 2)}\n`);
    process.stdout.write(
      `${bomFile}: ${bom.components.length} components, root component ${bom.metadata.component["bom-ref"]}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(`release-sbom: ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
