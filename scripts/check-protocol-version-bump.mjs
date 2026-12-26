#!/usr/bin/env node
// PROTOCOL_VERSION bump check after the compatibility policy binds:
// `npm run check:protocol-version-bump`;
// `--root <tree>` reads another tree. Enforces docs/spec/FAN_OUT_MATCHING.md's
// "Wire-format deltas: existing frames only, and no version bump": from release
// 1.0.0 on, a wire-format delta takes a version bump.
//
// Reads, from the tree alone:
//   - the release marker, apps/cli/package.json's version; the rule binds once
//     it reaches 1.0.0, and every 0.x version leaves it inert;
//   - the wire-format pin, a digest of each known-answer vectors file under
//     packages/testkit/vectors/, taken over its parsed JSON; every *.json
//     there must be classified below as covered by PROTOCOL_VERSION or by a
//     neighbouring version marker;
//   - the pin ledger, scripts/protocol-version-pins.json, empty until the marker
//     moves and append-only after;
//   - PROTOCOL_VERSION, as the `export const` integer literal in source.
//
// Once the rule binds, fails on a missing pin for the current version (printing
// the entry to record), a moved pin, or a ledger with a malformed, future or
// dropped entry; at any time, on a vectors file classified in neither list or
// listed but absent. Exit 1 on a finding or an unreadable input, 2 on a
// `--root` naming no tree. An in-place edit of a recorded entry is a reviewer's
// call. What the pin does not cover: docs/notes/repo-check-scripts.md.

import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  obligationRoot,
  reportBlocked,
  reportViolations,
} from "./lib/deferredObligation.mjs";
import {
  COMPATIBILITY_RELEASE,
  RELEASE_MANIFEST,
  isCompatibilityRelease,
  manifestVersion,
  parseReleaseVersion,
} from "./lib/releaseManifest.mjs";

export {
  COMPATIBILITY_RELEASE,
  RELEASE_MANIFEST,
  isCompatibilityRelease,
  manifestVersion,
  parseReleaseVersion,
};

/** The source the build's PROTOCOL_VERSION literal is read from. */
export const PROTOCOL_VERSION_SOURCE =
  "packages/connection/src/versionHello.ts";

/** The vectors directory the wire-format pin is taken over. */
export const VECTORS_DIRECTORY = "packages/testkit/vectors";

/** The recorded pin per published PROTOCOL_VERSION. */
export const PINS_FILE = "scripts/protocol-version-pins.json";

/** This file, named by the usage line its command line prints. */
export const CHECK_SOURCE = "scripts/check-protocol-version-bump.mjs";

/** The paragraph stating the rule, named by every failure this check reports. */
export const SPEC_PARAGRAPH =
  'docs/spec/FAN_OUT_MATCHING.md, "Wire-format deltas: existing frames only, and no version bump"';

/**
 * The vectors files pinning what PROTOCOL_VERSION covers: the content of the
 * frames the linkage rounds exchange.
 */
export const COVERED_VECTORS = [
  {
    vectors: "index-table-vectors.json",
    reason:
      "the wire layout of single-pass message 2 -- the four-part frame's boundaries, the same message sent in parts, and the distinct-value index table in both the layouts a sender ships (fixed-width and ragged), which a partner reads from session state with no wire flag.",
  },
  {
    vectors: "matched-list-part-vectors.json",
    reason:
      "the header every part of a cascade's matched-record lists -- the mapped-element lists and the payload rows -- begins with, how a list is cut into parts, and the body of each word-list layout and of a payload part, which a partner reads to join the list and read its values.",
  },
  {
    vectors: "psi-engine-wire-vectors.json",
    reason:
      "the byte-for-byte packed sets the PSI engine operations make -- a setup, a request and a response of 49-byte P-384 points -- which is what the linkage rounds' setup, request, and response frames carry; a peer on another build reads these bytes.",
  },
  {
    vectors: "psi-intersection-vectors.json",
    reason:
      "the resolved intersection membership and the association/permutation mapping back to input rows -- what message 3's association table states and what both parties must resolve identically.",
  },
  {
    vectors: "psi-p384-masking-vectors.json",
    reason:
      "the P-384 masking every PSI element is made by -- the RFC 9380 map under the tag `ALCOVE-PSI-V02-with-P384_XMD:SHA-384_SSWU_RO_`, the masked, re-masked and unmasked points, and the encodings a party refuses -- so a peer on another build masks a value to the same point.",
  },
  {
    vectors: "psi-set-part-vectors.json",
    reason:
      "the header every part of a cascade or count-only round's PSI set begins with and how a set is cut into parts, which a partner reads to join the set before decoding it.",
  },
  {
    vectors: "terms-envelope-vectors.json",
    reason:
      "the field set, field order, and values each terms-exchange frame slot carries beside `linkageTerms` -- the record count, the protocol version, the save intent, the payload-intent flag, the observed host key, and the signing certificate a party that will sign presents -- which a partner reads by name on the one round-trip every exchange performs.",
  },
];

/**
 * The vectors files PROTOCOL_VERSION does not cover, each with the version
 * marker that does. The three neighbouring identifiers are the ones
 * docs/spec/TERMS_EXCHANGE.md distinguishes PROTOCOL_VERSION from under
 * "Protocol-version reconcile at the terms exchange".
 */
export const UNCOVERED_VECTORS = [
  {
    vectors: "aead-chunked-envelope-vectors.json",
    versionedBy:
      "the same leading version byte, at envelope version 2, the chunked envelope (docs/spec/CHANNEL_SECURITY.md), which the version hello negotiates beneath the terms layer PROTOCOL_VERSION marks.",
  },
  {
    vectors: "aead-envelope-vectors.json",
    versionedBy:
      "the channel AEAD envelope's own leading version byte (docs/spec/CHANNEL_SECURITY.md), a transport-layer format beneath the terms layer PROTOCOL_VERSION marks.",
  },
  {
    vectors: "canonical-vectors.json",
    versionedBy:
      "RFC 8785 itself: a conformance corpus transcribed from docs/spec/CANONICAL_ENCODING.md rather than an Alcove frame layout, so the external standard carries its versioning.",
  },
  {
    vectors: "exchange-record-vectors.json",
    versionedBy:
      "the record document's own `alcove-exchange-record/v1` discriminant (docs/spec/EXCHANGE_RECORD.md). The record is written locally and never sent to the partner.",
  },
  {
    vectors: "kex-vectors.json",
    versionedBy:
      "the KEX protocol-name tag hashed into the handshake transcript (`alcove-kex-v3`), which docs/spec/TERMS_EXCHANGE.md names as a marker distinct from this one.",
  },
  {
    vectors: "psi-prebuild-manifest.json",
    versionedBy:
      "the vendored lib/*.tgz it re-derives: a build-input manifest, not a wire artifact.",
  },
  {
    vectors: "receipt-terms-derivation-vectors.json",
    versionedBy:
      "the `-v2` of the `alcove-signed-receipt-payload-v2:*` and `alcove-terms-update-v2:*` label families it pins (docs/spec/KEY_EXCHANGE.md, The domain-separation label space), with the signed receipt's own format version and the terms update body's `version`: values a party derives and checks against the same secret, not frames of the linkage exchange.",
  },
  {
    vectors: "relay-proof-vectors.json",
    versionedBy:
      "the `-v2` of the `alcove-relay-websocket-v2:*` label family it pins (docs/spec/KEY_EXCHANGE.md, The domain-separation label space): a proof a party presents to the WebSocket relay, which no partner reads.",
  },
  {
    vectors: "signed-receipt-vectors.json",
    versionedBy:
      "the receipt and certificate formats, which move with the signing suite (docs/spec/EXCHANGE_RECORD.md) rather than with the linkage frames.",
  },
  {
    vectors: "signing-cert-vectors.json",
    versionedBy:
      "the signing identity and certificate formats, which move with the signing suite (docs/spec/EXCHANGE_RECORD.md).",
  },
  {
    vectors: "transform-regex-divergent-vectors.json",
    versionedBy:
      "nothing: the transform dialect may change between releases, and the release notes name each change of meaning (docs/spec/TRANSFORM_REGEX_DIALECT.md, Transform regular-expression dialect). packages/linkage-terms/test/linear-regex-golden.jsonl guards the engine.",
  },
  {
    vectors: "transform-regex-vectors.json",
    versionedBy:
      "nothing: the transform dialect may change between releases, and the release notes name each change of meaning (docs/spec/TRANSFORM_REGEX_DIALECT.md, Transform regular-expression dialect). packages/linkage-terms/test/linear-regex-golden.jsonl guards the engine.",
  },
  {
    vectors: "webrtc-interop-vectors.json",
    versionedBy:
      "the invitation-token `version` (docs/spec/INVITATION_TOKEN.md, Version policy), which covers the invitation encoding and the rendezvous derivation these pin.",
  },
];

/**
 * The PROTOCOL_VERSION a source file declares, or undefined when its `export
 * const` initializer is not an integer literal.
 */
export function protocolVersionFrom(source) {
  const match = /^export const PROTOCOL_VERSION = (\d+);$/m.exec(source);
  return match === null ? undefined : Number(match[1]);
}

/**
 * The pin a vectors file's source holds: sha256 over its parsed-and-
 * reserialized JSON, so whitespace and the repo's formatter do not move it while
 * every value, key, and ordering does.
 */
export function wireFormatDigest(vectorsSource) {
  const canonical = JSON.stringify(JSON.parse(vectorsSource));
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

/**
 * Vectors files the two manifests above do not account for, and manifest entries
 * the directory does not hold, as `{unclassified, missing}`. Only `*.json` is in
 * scope here; the generators beside them are classified by
 * check-vectors-generators.mjs.
 */
export function classifyVectorsDirectory(entries) {
  const present = entries.filter((entry) => entry.endsWith(".json"));
  const classified = [...COVERED_VECTORS, ...UNCOVERED_VECTORS].map(
    (entry) => entry.vectors,
  );
  return {
    unclassified: present.filter((entry) => !classified.includes(entry)).sort(),
    missing: classified.filter((entry) => !present.includes(entry)).sort(),
  };
}

/** The ledger the tree implies, with `digests` recorded under `version`. */
export function suggestedLedger(pins, version, digests) {
  return `${JSON.stringify({ pins: { ...pins, [version]: digests } }, null, 2)}\n`;
}

// The shape a ledger key has: the PROTOCOL_VERSION integer written out, and
// nothing else. JSON object keys are text, so every lookup here is by exactly
// `String(protocolVersion)` -- a key in any other shape ("abc", "1.0", "01") is
// one this check never looks up and never compares, so it fails rather than
// staying in the ledger unchecked.
const LEDGER_VERSION_KEY = /^[1-9][0-9]*$/;

/**
 * The reasons the recorded pin and the tree do not agree, as `{kind, message}`;
 * empty when they agree, and empty while the rule is inert. `digests` is the
 * covered files' current pins by file name, `pins` the ledger's recorded entries
 * by version. `kind` is `record` (a pin is missing and printing one is the
 * remedy), `moved` (a published pin has moved), or `ledger` (the ledger's own
 * shape is wrong, which no printed pin repairs).
 */
export function pinViolations({ bound, protocolVersion, digests, pins }) {
  if (!bound) return [];
  const violations = [];

  const keys = Object.keys(pins);
  const malformed = keys.filter((key) => !LEDGER_VERSION_KEY.test(key));
  for (const key of malformed) {
    violations.push({
      kind: "ledger",
      message: `${PINS_FILE} records a pin under "${key}", which is not a PROTOCOL_VERSION. Rename the key to the version's integer written out ("1", "2"): this check looks a pin up by that string only, so it never compares a pin under any other key.`,
    });
  }
  const recorded = keys
    .filter((key) => LEDGER_VERSION_KEY.test(key))
    .map((version) => Number(version))
    .sort((a, b) => a - b);

  for (const version of recorded) {
    if (version > protocolVersion) {
      violations.push({
        kind: "ledger",
        message: `${PINS_FILE} records a pin for PROTOCOL_VERSION ${version}, above the ${protocolVersion} this build advertises. Remove that entry, or raise PROTOCOL_VERSION in ${PROTOCOL_VERSION_SOURCE} in the same change: a pin records a version that shipped.`,
      });
    }
  }

  const entry = pins[String(protocolVersion)];
  if (entry === undefined) {
    violations.push({
      kind: "record",
      message:
        recorded.length === 0
          ? `${RELEASE_MANIFEST} names a release at or above ${COMPATIBILITY_RELEASE}, and ${PINS_FILE} records none for PROTOCOL_VERSION ${protocolVersion} yet. Write the ledger printed below: its entry records the wire format this release publishes, and every later change to that format takes a version bump (${SPEC_PARAGRAPH}).`
          : `${PINS_FILE} records no pin for PROTOCOL_VERSION ${protocolVersion}. Write the ledger printed below, which adds the entry recording the wire format this version ships (${SPEC_PARAGRAPH}).`,
    });
  } else {
    for (const { vectors } of COVERED_VECTORS) {
      const pinned = entry[vectors];
      if (pinned === undefined) {
        violations.push({
          kind: "ledger",
          message: `${PINS_FILE}'s PROTOCOL_VERSION ${protocolVersion} entry pins nothing for ${VECTORS_DIRECTORY}/${vectors}, which this check covers. ${digests[vectors] === undefined ? "Restore the file, then add its pin to that entry" : `Add "${vectors}": "${digests[vectors]}" to that entry`}: until it has one, a change to that file is not compared against anything.`,
        });
      } else if (pinned !== digests[vectors]) {
        violations.push({
          kind: "moved",
          message: `${VECTORS_DIRECTORY}/${vectors} has moved under published PROTOCOL_VERSION ${protocolVersion} (recorded ${pinned}, tree ${digests[vectors]}). Raise PROTOCOL_VERSION in ${PROTOCOL_VERSION_SOURCE} and write the ledger printed below, or revert the change to the file: from the release at or above ${COMPATIBILITY_RELEASE} on, a wire-format delta takes a version bump (${SPEC_PARAGRAPH}).`,
        });
      }
    }
    for (const vectors of Object.keys(entry).sort()) {
      if (!COVERED_VECTORS.some((covered) => covered.vectors === vectors)) {
        violations.push({
          kind: "ledger",
          message: `${PINS_FILE}'s PROTOCOL_VERSION ${protocolVersion} entry pins ${vectors}, which this check does not cover. Remove it from that entry, or move the file from UNCOVERED_VECTORS to COVERED_VECTORS in ${CHECK_SOURCE} if PROTOCOL_VERSION is the marker for its format.`,
        });
      }
    }
  }

  const lowest = recorded[0] ?? protocolVersion;
  for (let version = lowest; version < protocolVersion; version += 1) {
    if (pins[String(version)] === undefined) {
      violations.push({
        kind: "ledger",
        message: `${PINS_FILE} records pins for ${recorded.join(", ")} but none for ${version}, which sits between them and this build's ${protocolVersion}. Restore the dropped entry from git history: the ledger is append-only, and each entry records what that version published.`,
      });
    }
  }

  return violations;
}

/**
 * Read the tree at `root` and report what the rule finds there, as
 * `{bound, releaseVersion, protocolVersion, digests, pins, coverage,
 * violations, blocked}`. `violations` are `{kind, message}`, `kind` also
 * taking `coverage` for a vectors file neither manifest classifies. `blocked`
 * lists the reasons the check could not read an input at all, which fail
 * rather than passing as inert.
 */
export function inspect(root) {
  const read = (relative) => readFileSync(resolve(root, relative), "utf8");
  const blocked = [];

  const releaseVersion = manifestVersion(read(RELEASE_MANIFEST));
  const bound = isCompatibilityRelease(releaseVersion);
  if (bound === undefined) {
    blocked.push(
      `${RELEASE_MANIFEST} has ${releaseVersion === undefined ? "no version" : `"${releaseVersion}"`}, which is not a release version this can compare against ${COMPATIBILITY_RELEASE}. Set it to a release version (major.minor.patch); until then this check cannot tell whether the rule applies.`,
    );
  }

  const protocolVersion = protocolVersionFrom(read(PROTOCOL_VERSION_SOURCE));
  if (protocolVersion === undefined) {
    blocked.push(
      `${PROTOCOL_VERSION_SOURCE} declares no \`export const PROTOCOL_VERSION = <integer>;\` this can read. Declare it in that form, or update the pattern in ${CHECK_SOURCE} to read the new one: the pins are compared under that version.`,
    );
  }

  const entries = readdirSync(resolve(root, VECTORS_DIRECTORY));
  const coverage = classifyVectorsDirectory(entries);

  const digests = {};
  for (const { vectors } of COVERED_VECTORS) {
    if (!entries.includes(vectors)) continue;
    digests[vectors] = wireFormatDigest(
      read(`${VECTORS_DIRECTORY}/${vectors}`),
    );
  }

  const { pins } = JSON.parse(read(PINS_FILE));
  if (pins === null || typeof pins !== "object" || Array.isArray(pins)) {
    blocked.push(
      `${PINS_FILE} has no \`pins\` object. Restore it from git history, or as \`{"pins": {}}\` if no release at or above ${COMPATIBILITY_RELEASE} has shipped.`,
    );
  }

  const violations = [];
  for (const vectors of coverage.unclassified) {
    violations.push({
      kind: "coverage",
      message: `${VECTORS_DIRECTORY}/${vectors} is classified by neither manifest in this check. Add it to COVERED_VECTORS if it pins what the linkage rounds put on the wire, or to UNCOVERED_VECTORS naming the version marker that does cover it.`,
    });
  }
  for (const vectors of coverage.missing) {
    violations.push({
      kind: "coverage",
      message: `${VECTORS_DIRECTORY}/${vectors} is classified by this check but is not in that directory. Drop its entry, or restore the file.`,
    });
  }
  if (blocked.length === 0) {
    violations.push(
      ...pinViolations({ bound, protocolVersion, digests, pins }),
    );
  }

  return {
    bound,
    releaseVersion,
    protocolVersion,
    digests,
    pins: pins ?? {},
    coverage,
    violations,
    blocked,
  };
}

/**
 * One line per classified vectors file: what the pin covers, and for everything
 * else the version marker that covers it instead. Reported on every passing run
 * so a classification that has gone wrong is read rather than inferred -- the
 * whole check rests on it, and nothing else displays it.
 */
export function classificationReport() {
  return [
    ...COVERED_VECTORS.map(
      ({ vectors, reason }) => `  pinned     ${vectors} -- ${reason}`,
    ),
    ...UNCOVERED_VECTORS.map(
      ({ vectors, versionedBy }) =>
        `  elsewhere  ${vectors} -- versioned by ${versionedBy}`,
    ),
  ];
}

/**
 * The version a suggested ledger should record under: the current one when it
 * has no entry, the next one when its entry has moved -- so the printed block
 * is never the in-place rewrite of a published pin.
 */
export function ledgerSuggestionVersion(pins, protocolVersion) {
  return pins[String(protocolVersion)] === undefined
    ? protocolVersion
    : protocolVersion + 1;
}

/** This check as its reports name it. */
const LABEL = "Protocol version bump check";

// CLI entry: only runs when invoked directly, so the tests can import the pure
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = inspect(obligationRoot(process.argv.slice(2), CHECK_SOURCE));
  if (reportBlocked(LABEL, report.blocked)) process.exit(1);

  if (reportViolations(LABEL, report.violations)) {
    if (
      report.violations.some(
        ({ kind }) => kind === "record" || kind === "moved",
      )
    ) {
      const version = ledgerSuggestionVersion(
        report.pins,
        report.protocolVersion,
      );
      console.error(
        `\nWrite this to ${PINS_FILE}; it adds the entry for PROTOCOL_VERSION ${version}:\n`,
      );
      console.error(suggestedLedger(report.pins, version, report.digests));
      console.error(
        `Then run \`npm run format\`. Leave every entry already recorded unchanged: an entry rewritten in place records a version that never shipped that wire format (${SPEC_PARAGRAPH}).`,
      );
    }
    process.exit(1);
  }

  for (const line of classificationReport()) console.log(line);
  console.log(
    report.bound
      ? `\nProtocol version bump check passed: ${RELEASE_MANIFEST} names release ${report.releaseVersion}, at or above ${COMPATIBILITY_RELEASE}, and every pinned file matches what ${PINS_FILE} records for PROTOCOL_VERSION ${report.protocolVersion}.`
      : `\nProtocol version bump check passed: ${RELEASE_MANIFEST} names ${report.releaseVersion}, below ${COMPATIBILITY_RELEASE}, so a wire-format delta still ships within PROTOCOL_VERSION ${report.protocolVersion} (${SPEC_PARAGRAPH}). The pinned files bind once a release at or above ${COMPATIBILITY_RELEASE} lands.`,
  );
}
