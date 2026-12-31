import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, test } from "vitest";

import { librarySourceDirs } from "../../../scripts/lib/libraryPackages.mjs";

import { ABORT_TOKEN_ROLES, AEAD_CONTEXTS } from "@alcove/session/auth";
import { TERMS_UPDATE_DERIVATIONS } from "@alcove/exchange-file/termsUpdate";
import { RENDEZVOUS_ROLES } from "../src/rendezvous.ts";
import { ROTATION_HISTORY_DERIVATIONS } from "@alcove/session/rotationHistory";

// The domain-separation label space of docs/spec/KEY_EXCHANGE.md ("The
// domain-separation label space"). The HKDF info strings are not
// length-prefixed, so the space must be prefix-free; the three JSON-field
// domains at the end are held to it as well.
const SINGLE_LABELS: readonly string[] = [
  "alcove-shared-secret-wrap-v2",
  "alcove-shared-secret-wrap-responder-v2",
  "alcove-shared-secret-next-v2",
  "alcove-relay-key-v2",
  "alcove-relay-exchange-id-v2",
  "alcove-signed-receipt-content/v1",
  "alcove-signing-cert-signature/v2",
  "alcove-signing-cert-fingerprint/v2",
  // Held back from use: v0.9.0-beta.2's signing keys signed under it.
  "alcove-signing-cert-succession/v1",
];

// Each suffix family, keyed by its prefix with the `:`, and its fixed suffix
// set. The receipt families' suffix sets have no exported constant in source.
const LABEL_FAMILIES: ReadonlyMap<string, readonly string[]> = new Map<
  string,
  readonly string[]
>([
  [
    "alcove-kex-v2:",
    [
      "session",
      "confirm",
      "initiator-confirm",
      "responder-confirm",
      "key-agreement",
      "hybrid-inputs",
    ],
  ],
  ["alcove-aead-v2:", AEAD_CONTEXTS],
  ["alcove-abort-token-v2:", ABORT_TOKEN_ROLES],
  ["alcove-webrtc-peerid-v2:", RENDEZVOUS_ROLES],
  ["alcove-relay-registrar-v2:", ["proof-key", "request"]],
  ["alcove-relay-websocket-v2:", ["proof-key", "hello"]],
  [
    "alcove-signed-receipt-payload-v2:",
    ["initiator-to-responder", "responder-to-initiator"],
  ],
  ["alcove-signed-receipt-binder-v2:", ["initiator", "responder"]],
  ["alcove-terms-update-v2:", TERMS_UPDATE_DERIVATIONS],
  ["alcove-rotation-history-v2:", ROTATION_HISTORY_DERIVATIONS],
]);

// alcove- strings in the library's source outside the label space: the key
// exchange's protocol name (hashed into the transcript), document version
// tags, the record-layer domains of docs/spec/EXCHANGE_RECORD.md, and the
// exchange-id prefix the relay registrar keeps for its own checks. Listed
// exactly, so a new or changed one is placed here deliberately.
const OTHER_ALCOVE_STRINGS: readonly string[] = [
  "alcove-verify-",
  "alcove-kex-v3:NNpsk0_P256_SHA256",
  "alcove-kex-v4:NNpsk0_P256+MLKEM1024_SHA256",
  "alcove-signed-receipt/v1",
  "alcove-signed-receipt/v2",
  "alcove-signing-cert/v1",
  "alcove-signing-identity/v1",
  "alcove-exchange-record/v1",
  "alcove-exchange-record/v2",
  "alcove-exchange-keys/v1",
  "alcove-commit-association-table/v2",
  "alcove-commit-payload-sent/v2",
  "alcove-commit-payload-received/v2",
  "alcove-agreed-terms/v3",
  "alcove-agreed-terms-file/v1",
  "alcove-signing-keypair-probe/v2",
  "alcove-signing-cert/v2",
  "alcove-signing-identity/v2",
  "alcove-signing-keypair-probe/ml-dsa-87/v1",
  "alcove-ml-dsa-87-probe/v1",
];

// Names of the files a console run writes and of the sample data files, which
// no key derivation, hash or signature takes as a domain. A name built around
// the run's time is listed by its fixed text before that time.
const FILE_NAMES: readonly string[] = [
  "alcove-sample-inviter.csv",
  "alcove-sample-partner.csv",
];
const TIMED_FILE_NAME_STEMS: readonly string[] = [
  "alcove-results-",
  "alcove-record-",
  "alcove-receipt-",
];

const REPOSITORY_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

interface SourceLiteral {
  /** The whole literal, or a template's fixed text before its first `${`. */
  text: string;
  interpolated: boolean;
  site: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function alcoveLiterals(file: string): SourceLiteral[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const found: SourceLiteral[] = [];
  const record = (node: ts.Node, text: string, interpolated: boolean): void => {
    if (!text.startsWith("alcove-")) return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    const site = `${relative(REPOSITORY_ROOT, file)}:${line + 1}`;
    found.push({ text, interpolated, site });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      record(node, node.text, false);
    } else if (ts.isTemplateExpression(node)) {
      record(node, node.head.text, true);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function displayLiteral(literal: SourceLiteral): string {
  const marker = literal.interpolated ? "${...}" : "";
  return `${literal.text}${marker} (${literal.site})`;
}

// The unit a source literal stands for in the label space, or undefined when it
// is not an enumerated member. A family member, its bare prefix, a template
// interpolating after that prefix, and the prefix's stem (composed with `:` in
// a template) all stand for the family's prefix.
function enumeratedUnit(literal: SourceLiteral): string | undefined {
  if (literal.interpolated) {
    return LABEL_FAMILIES.has(literal.text) ||
      TIMED_FILE_NAME_STEMS.includes(literal.text)
      ? literal.text
      : undefined;
  }
  if (FILE_NAMES.includes(literal.text)) return literal.text;
  if (SINGLE_LABELS.includes(literal.text)) return literal.text;
  if (OTHER_ALCOVE_STRINGS.includes(literal.text)) return literal.text;
  if (LABEL_FAMILIES.has(literal.text)) return literal.text;
  if (LABEL_FAMILIES.has(`${literal.text}:`)) return `${literal.text}:`;
  for (const [prefix, suffixes] of LABEL_FAMILIES) {
    if (
      literal.text.startsWith(prefix) &&
      suffixes.includes(literal.text.slice(prefix.length))
    ) {
      return prefix;
    }
  }
  return undefined;
}

const SOURCE_LITERALS = librarySourceDirs()
  .flatMap((tree) => sourceFiles(join(REPOSITORY_ROOT, tree)))
  .flatMap(alcoveLiterals);

describe("the domain-separation label space", () => {
  test("every alcove- literal in the libraries' source is enumerated", () => {
    const unlisted = SOURCE_LITERALS.filter(
      (literal) => enumeratedUnit(literal) === undefined,
    ).map(displayLiteral);
    expect(SOURCE_LITERALS.length).toBeGreaterThan(0);
    expect(unlisted).toEqual([]);
  });

  test("each family's suffix set is non-empty, colon-free and prefix-free", () => {
    const faults: string[] = [];
    for (const [prefix, suffixes] of LABEL_FAMILIES) {
      if (suffixes.length === 0) faults.push(`${prefix} has no suffixes`);
      for (const [i, a] of suffixes.entries()) {
        if (a === "" || a.includes(":")) faults.push(`${prefix}${a}`);
        for (const [j, b] of suffixes.entries()) {
          if (i !== j && b.startsWith(a)) {
            faults.push(`${prefix}${a} / ${prefix}${b}`);
          }
        }
      }
    }
    expect(faults).toEqual([]);
  });

  test("no member of the space or of the libraries' source is a prefix of another", () => {
    const members = new Set<string>([
      ...SINGLE_LABELS,
      ...LABEL_FAMILIES.keys(),
      ...OTHER_ALCOVE_STRINGS,
      ...FILE_NAMES,
      ...TIMED_FILE_NAME_STEMS,
      ...SOURCE_LITERALS.map(
        (literal) => enumeratedUnit(literal) ?? literal.text,
      ),
    ]);
    const clashes: string[] = [];
    for (const a of members) {
      for (const b of members) {
        if (a !== b && b.startsWith(a)) clashes.push(`${a} / ${b}`);
      }
    }
    expect(clashes).toEqual([]);
  });
});
