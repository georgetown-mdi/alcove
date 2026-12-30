#!/usr/bin/env node
// WebRTC provider_options unread check:
// `npm run check:webrtc-provider-options-unread`.
// Enforces the claim in docs/spec/WEBRTC_TRANSPORT.md (ICE) and
// docs/EXCHANGE_REFERENCE.md (`### connection.provider_options`) that no WebRTC
// transport reads `connection.provider_options`.
//
// Scans CLI_FILES, every file under apps/cli/src/connection/webrtc/ (the CLI's
// transport), checked against the directory listing; LIBRARY_FILES, the framing,
// bounded reassembly, relay client and relay race the CLI's transport uses, which
// live in @alcove/webrtc and @alcove/relay, each checked to exist; and
// WEB_FILES, rendezvous.ts, managedRendezvous.ts and peerMessageConnection.ts
// plus every local module they import statically, one hop out, checked against
// their import statements through `ts.resolveModuleName`; and
// MANAGED_RECORD_FILES, the writes of the saved exchange record that those
// imports do not reach, read from the directory by the managedRecord prefix. A
// file outside these lists is unexamined, not cleared. Fails on drift in the
// CLI or web list, and on a property access, a literal bracket access or a
// destructured key naming `providerOptions` or `provider_options`. A mention in
// a comment or string is not a read; a computed key and a renamed re-export are
// not seen. Exit 0 clean, 1 on a finding. Why the web set is a list:
// docs/notes/repo-check-scripts.md.

import ts from "typescript";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { filesIn, tsconfigChain } from "./lib/checkInputs.mjs";
import {
  descendants,
  parseFile,
  parseSource,
  readSource,
  sourceModules,
} from "./lib/typeScriptSources.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The CLI's WebRTC transport; its framing, bounded reassembly, relay client and relay fallback race live in `@alcove/webrtc` and `@alcove/relay`, under `LIBRARY_FILES`. */
export const CLI_WEBRTC_DIR = "apps/cli/src/connection/webrtc";

/** `CLI_WEBRTC_DIR`'s files, repository-relative, held to the real listing. */
export const CLI_FILES = [
  "apps/cli/src/connection/webrtc/brokerClient.ts",
  "apps/cli/src/connection/webrtc/iceDiagnostics.ts",
  "apps/cli/src/connection/webrtc/providerTurn.ts",
  "apps/cli/src/connection/webrtc/relayFallback.ts",
  "apps/cli/src/connection/webrtc/signalingTls.ts",
  "apps/cli/src/connection/webrtc/webrtcMessageConnection.ts",
  "apps/cli/src/connection/webrtc/websocketRelayConnection.ts",
  "apps/cli/src/connection/webrtc/websocketRelayDial.ts",
  "apps/cli/src/connection/webrtc/weriftPeer.ts",
];

/** The framing, bounded reassembly, relay client and relay fallback race in `@alcove/webrtc` and `@alcove/relay` that the CLI's transport uses, repository-relative; each must exist. */
export const LIBRARY_FILES = [
  "packages/webrtc/src/framedTransport.ts",
  "packages/webrtc/src/peerjsWire.ts",
  "packages/relay/src/relayFallback.ts",
  "packages/relay/src/websocketRelayClient.ts",
  "packages/webrtc/src/webrtcInboundBounds.ts",
];

/** The web app's tsconfig, whose `paths` aliases `webFilesDrift` resolves against. */
const WEB_TSCONFIG = "apps/web/tsconfig.json";

/** The three sources the issue names; `webFilesDrift` holds WEB_FILES to these plus their one-hop first-party imports. */
export const WEB_ENTRY_POINTS = [
  "apps/web/src/psi/transport/rendezvous.ts",
  "apps/web/src/psi/managed/managedRendezvous.ts",
  "apps/web/src/psi/transport/peerMessageConnection.ts",
];

/** WEB_ENTRY_POINTS plus their one-hop first-party imports, held to that derivation by webFilesDrift below. */
export const WEB_FILES = [
  "apps/web/src/psi/transport/rendezvous.ts",
  "apps/web/src/psi/managed/managedRendezvous.ts",
  "apps/web/src/psi/transport/peerMessageConnection.ts",
  "apps/web/src/psi/transport/waitForConnection.ts",
  "apps/web/src/psi/transport/peerLogging.ts",
  "apps/web/src/psi/transport/partnerChannel.ts",
  "apps/web/src/psi/managed/managedExchangeRecord.ts",
  "apps/web/src/psi/managed/managedRecordRotation.ts",
  "apps/web/src/psi/managed/managedFailureCopy.ts",
  "apps/web/src/psi/transport/boundedReassembly.ts",
  "apps/web/src/psi/transport/iterativePacking.ts",
  "apps/web/src/psi/transport/waitForOpen.ts",
  "apps/web/src/psi/transport/waitForPeerClose.ts",
  "apps/web/src/psi/transport/runRelayPlan.ts",
  "apps/web/src/psi/transport/defaultRelay.ts",
  "apps/web/src/psi/transport/iceGathering.ts",
  "apps/web/src/psi/transport/relayFallback.ts",
  "apps/web/src/psi/transport/signalingAddress.ts",
  "apps/web/src/psi/transport/signalingBounds.ts",
  "apps/web/src/psi/transport/inboundConnections.ts",
  "apps/web/src/psi/transport/turnIceServer.ts",
  "apps/web/src/psi/transport/exchangeRelayCheck.ts",
  "apps/web/src/psi/transport/providerTurn.ts",
  "apps/web/src/psi/managed/managedTurnProviderToken.ts",
  "apps/web/src/utils/diagnostics.ts",
  "apps/web/src/utils/clientConfig.ts",
];

const MANAGED_DIR = "apps/web/src/psi/managed";

/** Every managedRecord*.ts file, the writes of the saved exchange record, that WEB_FILES does not hold. */
export const MANAGED_RECORD_FILES = sourceModules(MANAGED_DIR).filter(
  (file) => /\/managedRecord[^/]*\.ts$/.test(file) && !WEB_FILES.includes(file),
);

/** What this check reads, for `npm run check:changed`. */
export const webrtcProviderOptionsInputs = (repoRoot = root) => ({
  inputs: [
    ...filesIn([CLI_WEBRTC_DIR]),
    ...LIBRARY_FILES,
    ...WEB_FILES,
    ...MANAGED_RECORD_FILES,
    ...tsconfigChain(repoRoot, WEB_TSCONFIG),
  ],
  addedOrDeletedInputs: filesIn([MANAGED_DIR]),
});

/** The property/key names a read is watched for, in both spellings. */
const TARGET_NAMES = new Set(["providerOptions", "provider_options"]);

/**
 * Every read of `providerOptions` / `provider_options` in `sourceFile`, as
 * `{line, text}` pairs, in source order. See the module header for the exact
 * shapes matched.
 */
export function providerOptionsReads(sourceFile) {
  const found = [];
  const record = (node) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
    found.push({ line: line + 1, text: node.getText() });
  };
  for (const node of descendants(sourceFile)) {
    if (
      ts.isPropertyAccessExpression(node) &&
      TARGET_NAMES.has(node.name.text)
    ) {
      record(node);
      continue;
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      TARGET_NAMES.has(node.argumentExpression.text)
    ) {
      record(node);
      continue;
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name;
      if (
        (ts.isIdentifier(key) || ts.isStringLiteral(key)) &&
        TARGET_NAMES.has(key.text)
      )
        record(node);
    }
  }
  return found;
}

/**
 * Where `dir`'s real directory listing differs from `files`, which must be
 * exactly that listing, repository-relative: names on disk `files` does not
 * list ("added" -- a real coverage gap, an unscanned new file) and names
 * `files` lists that are no longer on disk ("removed" -- the list still
 * promises to scan something gone). Both must be empty for the explicit list to
 * still BE the directory.
 */
export function directoryDrift(dir, files) {
  const onDisk = new Set(sourceModules(dir));
  const listed = new Set(files);
  return {
    added: [...onDisk].filter((file) => !listed.has(file)).sort(),
    removed: [...listed].filter((file) => !onDisk.has(file)).sort(),
  };
}

/**
 * `tsconfigFile`'s resolved compiler options -- `paths`, `baseUrl`, and
 * `extends` all merged the way `tsc` merges them -- read with the TypeScript
 * API rather than a hand re-parse of the JSON, so a `paths` alias here is the
 * one the compiler actually holds, not a guess at it.
 */
function resolvedCompilerOptions(tsconfigFile) {
  const absolute = resolve(root, tsconfigFile);
  const { config, error } = ts.readConfigFile(absolute, ts.sys.readFile);
  if (error)
    throw new Error(
      `${tsconfigFile}: ${ts.flattenDiagnosticMessageText(error.messageText, "\n")}`,
    );
  // Only the options are read, so no `include` glob is expanded.
  const host = { ...ts.sys, readDirectory: () => [] };
  return ts.parseJsonConfigFileContent(config, host, dirname(absolute)).options;
}

/**
 * `entry`'s (repository-relative `entryPath`, parsed `sourceFile`) own static
 * `import` and `export ... from` specifiers, resolved one hop with the real
 * TypeScript resolver (`ts.resolveModuleName`, under `options`) -- the same
 * resolution `tsc`/the bundler would perform, not a re-implementation of the
 * `paths` map or an extension guess. A specifier the resolver cannot place is
 * dropped; one it places via a package resolution
 * (`resolvedModule.isExternalLibraryImport`, e.g. `peerjs` or the workspace
 * package `@alcove/exchange`) is dropped too -- neither is local to the web app's
 * own source, whatever file the resolver happens to land the package's own
 * types or dist output on.
 */
function firstPartyImports(entryPath, sourceFile, options) {
  const containingFile = resolve(root, entryPath);
  const resolved = new Set();
  for (const node of descendants(sourceFile)) {
    if (
      !(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ||
      !node.moduleSpecifier ||
      !ts.isStringLiteralLike(node.moduleSpecifier)
    )
      continue;
    const { resolvedModule } = ts.resolveModuleName(
      node.moduleSpecifier.text,
      containingFile,
      options,
      ts.sys,
    );
    if (!resolvedModule || resolvedModule.isExternalLibraryImport) continue;
    resolved.add(relative(root, resolvedModule.resolvedFileName));
  }
  return resolved;
}

/**
 * Where the derived web scan set -- each of `entries` (`{path, sourceFile}`)
 * plus its one-hop first-party imports -- differs from `files`. Mirrors
 * `directoryDrift`: both `added` and `removed` must be empty for WEB_FILES to
 * still BE that derivation.
 */
export function webFilesDrift(entries, files, tsconfigFile = WEB_TSCONFIG) {
  const options = resolvedCompilerOptions(tsconfigFile);
  const derived = new Set();
  for (const { path, sourceFile } of entries) {
    derived.add(path);
    for (const file of firstPartyImports(path, sourceFile, options))
      derived.add(file);
  }
  const listed = new Set(files);
  return {
    added: [...derived].filter((file) => !listed.has(file)).sort(),
    removed: [...listed].filter((file) => !derived.has(file)).sort(),
  };
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const failures = [];

  const { added, removed } = directoryDrift(CLI_WEBRTC_DIR, CLI_FILES);
  for (const file of added)
    failures.push(
      `${file}: on disk under ${CLI_WEBRTC_DIR} but not in CLI_FILES -- add it to scripts/check-webrtc-provider-options-unread.mjs, or this new file is never scanned.`,
    );
  for (const file of removed)
    failures.push(
      `${file}: listed in CLI_FILES but no longer on disk -- it moved or was renamed; update scripts/check-webrtc-provider-options-unread.mjs to follow it.`,
    );

  const webEntries = [];
  for (const path of WEB_ENTRY_POINTS) {
    try {
      webEntries.push({ path, sourceFile: parseFile(path) });
    } catch (error) {
      if (error.code === "ENOENT") {
        failures.push(
          `${path}: no longer exists -- it moved or was renamed; update scripts/check-webrtc-provider-options-unread.mjs to follow it.`,
        );
        continue;
      }
      throw error;
    }
  }
  const { added: webAdded, removed: webRemoved } = webFilesDrift(
    webEntries,
    WEB_FILES,
  );
  for (const file of webAdded)
    failures.push(
      `${file}: reachable one hop from a WEB_ENTRY_POINTS import but not in WEB_FILES -- add it to scripts/check-webrtc-provider-options-unread.mjs, or this new import is never scanned.`,
    );
  for (const file of webRemoved)
    failures.push(
      `${file}: listed in WEB_FILES but no longer reachable one hop from WEB_ENTRY_POINTS's imports -- it moved, was renamed, or the entry point stopped importing it; update scripts/check-webrtc-provider-options-unread.mjs to follow it.`,
    );

  const scanned = [];
  for (const file of [
    ...CLI_FILES,
    ...LIBRARY_FILES,
    ...WEB_FILES,
    ...MANAGED_RECORD_FILES,
  ]) {
    let source;
    try {
      source = readSource(file);
    } catch (error) {
      if (error.code === "ENOENT") {
        failures.push(
          `${file}: no longer exists -- it moved or was renamed; update scripts/check-webrtc-provider-options-unread.mjs to follow it.`,
        );
        continue;
      }
      throw error;
    }
    scanned.push(file);
    const sourceFile = parseSource(file, source);
    for (const { line, text } of providerOptionsReads(sourceFile))
      failures.push(
        `${file}:${line}: reads \`${text}\` -- connection.provider_options is documented as inert on the webrtc channel (docs/spec/WEBRTC_TRANSPORT.md, ICE); either this read is a bug, or the claim and this check both need to change together.`,
      );
  }

  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    process.exit(1);
  }
  console.log(
    `WebRTC provider_options unread check passed: no read of providerOptions/provider_options in ${scanned.length} scanned file(s):\n${scanned.map((file) => `  ${file}`).join("\n")}`,
  );
}
