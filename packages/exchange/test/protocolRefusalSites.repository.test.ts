import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { expect, test } from "vitest";

import { librarySourceDirs } from "../../../scripts/lib/libraryPackages.mjs";

import {
  PartnerProtocolRefusalError,
  ProtocolRefusalError,
} from "@alcove/errors/errors";
import { isPartnerProtocolRefusal } from "@alcove/connection/failureClass";
import { TermsChangeRefusedError } from "../src/protocolSetup.ts";

// Every construction of a ProtocolRefusalError or a subclass, keyed by file and
// enclosing function, with the class each one raises. The class is the
// classification: only a PartnerProtocolRefusalError reads as this party's
// refusal of what the partner sent. A site added later fails this test until it
// is entered here with the class it chose.
//
// What the scan reaches: the source trees below, parsed syntactically. A member
// class is ProtocolRefusalError or a class written `extends <member>`, matched
// by name; a site is a `new <member>(...)` written with that name. A member
// declared elsewhere, or constructed through an alias, is not seen.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SOURCE_TREES = [
  ...librarySourceDirs(),
  "apps/cli/src",
  "apps/web/src",
  "apps/console/src",
];

const PARTNER = "PartnerProtocolRefusalError";
const PLAIN = "ProtocolRefusalError";
const TERMS_CHANGE = "TermsChangeRefusedError";

// Constructions under one anchor are listed in source order.
const RECORDED_SITES: Readonly<Record<string, readonly string[]>> = {
  // The partner's envelope version byte is not this build's.
  "packages/file-sync/src/fileSyncMessageLoop.ts :: FileSyncMessageLoop.consumeMessage > parseMessage":
    [PARTNER],
  // The partner's first PSI-phase frame is data, then its local-fault abort,
  // where a still-working frame was due.
  "packages/exchange/src/stillWorking.ts :: stillWorkingLayer > refuseFirstFrame":
    [PARTNER, PARTNER],
  // The partner's payload frame: not arrays, wrong cell shape, lengths that
  // disagree, repeated indices, rows missing.
  "packages/exchange/src/payloadExchange.ts :: buildOutputTableRows": [
    PARTNER,
    PARTNER,
    PARTNER,
    PARTNER,
    PARTNER,
    PARTNER,
    PARTNER,
    PARTNER,
  ],
  // The partner's terms frame omits the record count, then the receive
  // ceiling; then the partner's terms fail to parse, on the initiator and the
  // responder path. A parse failure can be a newer build's terms read by an
  // older one, so it is not marked as the partner's.
  "packages/exchange/src/protocolSetup.ts :: exchangeTerms": [
    PARTNER,
    PARTNER,
    PLAIN,
    PLAIN,
  ],
  // The partner's value for the next shared secret: sent where no key exchange
  // ran, or missing or unreadable on a proceeding terms message 2.
  "packages/exchange/src/protocolSetup.ts :: nextSecretFromTermsReply": [
    PARTNER,
    PARTNER,
  ],
  // The partner's own abort at the terms exchange.
  "packages/exchange/src/protocolSetup.ts :: partnerAbortError": [PLAIN, PLAIN],
  // The partner states a protocol version other than the negotiated one.
  "packages/exchange/src/protocolSetup.ts :: checkProtocolVersion": [PARTNER],
  // This party does not take on the partner's changed terms.
  "packages/exchange/src/protocolSetup.ts :: settleTermsChange > refuse": [
    TERMS_CHANGE,
  ],
  "apps/web/src/psi/managed/managedTermsProposal.ts :: managedTermsChangeHandler > refusal":
    [TERMS_CHANGE],
  "apps/web/src/psi/managed/managedTermsProposal.ts :: managedTermsChangeHandler":
    [TERMS_CHANGE],
  // The partner's single-pass reply frame cannot be read.
  "packages/psi/src/singlePassReplyCodec.ts :: decodeInt32LE": [PARTNER],
  "packages/psi/src/singlePassReplyCodec.ts :: decodeSinglePassReply": [
    PARTNER,
  ],
  "packages/psi/src/singlePassReplyCodec.ts :: decodeSinglePassReply > readSlice":
    [PARTNER, PARTNER],
  "packages/psi/src/singlePassReplyCodec.ts :: decodeSinglePassReplyTail": [
    PARTNER,
  ],
  // The partner's PSI frames: unreadable, over the ceiling, a response with no
  // request, or a response larger than the request or of another element count.
  "packages/psi/src/participant.ts :: PSIParticipant.assertResponseMatchesRequest":
    [PARTNER, PARTNER],
  "packages/psi/src/participant.ts :: PSIParticipant.assertScanWithinCeiling": [
    PARTNER,
    PARTNER,
  ],
  "packages/psi/src/participant.ts :: PSIParticipant.requestAnswered": [
    PARTNER,
  ],
  "packages/psi/src/psiEngine.ts :: InProcessPsiEngine.matchStreamed": [
    PARTNER,
  ],
  // A partner's PSI request that is not a whole number of elements, and a
  // count-only-permuted round's partner frames: a request whose element
  // count is not the declared record count, or of another size than the
  // exchange's first; an index table of the wrong length, another length
  // than the first, or not a permutation; a response of the wrong size, not
  // a list of 49-byte elements, or repeating an element; and any round call
  // or count after one of those was refused.
  "packages/psi/src/psiEngine.ts :: InProcessPsiEngine.processClientRequest": [
    PARTNER,
    PARTNER,
  ],
  "packages/psi/src/psiEngine.ts :: InProcessPsiEngine.permutedResponse": [
    PARTNER,
  ],
  "packages/psi/src/psiEngine.ts :: InProcessPsiEngine.takeIndexTable": [
    PARTNER,
    PARTNER,
  ],
  "packages/psi/src/psiEngine.ts :: InProcessPsiEngine.refuseAfterFailedRound":
    [PARTNER],
  "packages/psi/src/internal/countOnlyPermutation.ts :: assertIndexTableNamesEachPseudonym > refusal":
    [PARTNER],
  "packages/psi/src/psiEngine.ts :: InProcessPsiEngine.permutedRoundOf": [
    PARTNER,
  ],
  "packages/psi/src/internal/countOnlyPermutation.ts :: assertResponseElementsDistinct > refusal":
    [PARTNER],
  // A count-only round's partner set or index table is not of the record
  // count the partner declared.
  "packages/psi/src/internal/countOnlyPermutation.ts :: decodeIndexTable": [
    PARTNER,
  ],
  "packages/psi/src/participant.ts :: PSIParticipant.sendPermutedRound": [
    PARTNER,
  ],
  "packages/psi/src/participant.ts :: PSIParticipant.receivePermutedRound": [
    PARTNER,
  ],
  // The partner's PSI setup is not in ascending order, or ends inside an
  // element.
  "packages/psi/src/psiEngine.ts :: setupNotStrictlyAscendingError": [PARTNER],
  "packages/psi/src/psiEngine.ts :: setupNotWholePointsError": [PARTNER],
  // A part of the partner's PSI set breaks the part sequence.
  "packages/psi/src/psiSetParts.ts :: receivePsiSetInPieces > refuse": [
    PARTNER,
  ],
  // A worker's refusal rebuilt as the class it was.
  "packages/psi/src/psiWorkerEngine.ts :: rebuildWorkerFailure": [
    PARTNER,
    PLAIN,
  ],
  // The two hellos share no version in some layer.
  "packages/connection/src/versionHello.ts :: noCommonVersionError": [PARTNER],
  // The two rendezvous hellos of a run with no key exchange share no version
  // in a layer.
  "packages/file-sync/src/fileSyncRendezvous.ts :: selectRendezvousVersions": [
    PARTNER,
  ],
};

// Each member class the scan finds, constructed bare, so the predicate is read
// off the class itself.
const MEMBER_CLASSES: Readonly<Record<string, { prototype: object }>> = {
  [PLAIN]: ProtocolRefusalError,
  [PARTNER]: PartnerProtocolRefusalError,
  [TERMS_CHANGE]: TermsChangeRefusedError,
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

const parsed = SOURCE_TREES.flatMap((tree) =>
  sourceFiles(join(ROOT, tree)),
).map((path) => ({
  file: relative(ROOT, path).split(/[\\/]/).join(posix.sep),
  source: ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  ),
}));

function forEachNode(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => {
    forEachNode(child, visit);
  });
}

function memberClasses(): Set<string> {
  const extendsOf = new Map<string, string[]>();
  for (const { file, source } of parsed)
    forEachNode(source, (node) => {
      if (!ts.isClassDeclaration(node) || node.name === undefined) return;
      const base = node.heritageClauses?.find(
        (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword,
      )?.types[0]?.expression;
      if (base === undefined || !ts.isIdentifier(base)) return;
      const name = node.name.text;
      extendsOf.set(name, [
        ...(extendsOf.get(name) ?? []),
        `${base.text} in ${file}`,
      ]);
    });
  const members = new Set([PLAIN]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, bases] of extendsOf)
      if (
        !members.has(name) &&
        bases.some((base) => members.has(base.split(" in ")[0]))
      ) {
        expect(bases, `${name} is declared more than once`).toHaveLength(1);
        members.add(name);
        grew = true;
      }
  }
  return members;
}

function anchorOf(node: ts.Node): string {
  const names: string[] = [];
  for (let at = node.parent; !ts.isSourceFile(at); at = at.parent) {
    if (ts.isFunctionDeclaration(at) && at.name !== undefined)
      names.unshift(at.name.text);
    else if (
      (ts.isMethodDeclaration(at) || ts.isConstructorDeclaration(at)) &&
      ts.isClassLike(at.parent)
    )
      names.unshift(
        `${at.parent.name?.text ?? "class"}.${
          ts.isConstructorDeclaration(at)
            ? "constructor"
            : at.name.getText(at.getSourceFile())
        }`,
      );
    else if (
      ts.isVariableDeclaration(at) &&
      ts.isIdentifier(at.name) &&
      at.initializer !== undefined &&
      (ts.isArrowFunction(at.initializer) ||
        ts.isFunctionExpression(at.initializer))
    )
      names.unshift(at.name.text);
  }
  return names.join(" > ") || "(module)";
}

function scannedSites(members: Set<string>): Record<string, string[]> {
  const sites: Record<string, string[]> = {};
  for (const { file, source } of parsed)
    forEachNode(source, (node) => {
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        members.has(node.expression.text)
      )
        (sites[`${file} :: ${anchorOf(node)}`] ??= []).push(
          node.expression.text,
        );
    });
  return sites;
}

test("every protocol refusal site is recorded with the class it raises", () => {
  const members = memberClasses();
  expect([...members].sort()).toEqual(Object.keys(MEMBER_CLASSES).sort());
  expect(scannedSites(members)).toEqual(RECORDED_SITES);
});

test("only a partner protocol refusal reads as one", () => {
  for (const [name, memberClass] of Object.entries(MEMBER_CLASSES))
    expect(
      isPartnerProtocolRefusal(Object.create(memberClass.prototype)),
      name,
    ).toBe(name === PARTNER);
});
