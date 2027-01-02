/**
 * Format versions of the files that pass between parties or are authored for
 * the CLI: how a writer picks the lowest version its content needs, and how a
 * reader refuses a file a newer Alcove made, naming the field
 * (docs/spec/EXCHANGE_FILE.md, "Versioning and compatibility policy").
 */

import { z } from "zod";

import { fittedPathSegment } from "@alcove/untrusted-text/describeDecodeError";
import { quotesValue } from "./quotedValue.ts";
import { unreadKeyIssues, unrecognizedKeysAsWritten } from "./unreadKeys.ts";

/** A {@link FormatFeature.path} segment naming each element of an array. */
export const EACH_ELEMENT = "[]";

/**
 * A field, or a value of a field, a format version after the first
 * introduced.
 */
export interface FormatFeature {
  /**
   * Where the field sits in the document, as camelCase keys. An
   * {@link EACH_ELEMENT} segment steps into every element of an array; the
   * last segment is a key.
   */
  readonly path: ReadonlyArray<string>;
  /** The field as the file spells it, for a message. */
  readonly name: string;
  /** The first version that has the field, or the {@link value}. */
  readonly version: number;
  /**
   * The value the version introduced. Where set, the field counts only
   * where it holds this value, so an older field's new value takes a version.
   */
  readonly value?: unknown;
  /**
   * The value an older reader takes the absent field to mean. A writer omits
   * a field holding it, so the file stays readable by that reader.
   */
  readonly oldDefault?: unknown;
  /**
   * Read in a file declaring an earlier version too, rather than refused, so
   * a hand edit adding the field need not change the file's version. A writer
   * still states {@link version} for a file holding it.
   */
  readonly readUnderEarlierVersions?: true;
}

/** One format's versions: the newest this build reads, and what each added. */
export interface FormatVersionPolicy {
  /** The newest version this build reads and writes. */
  readonly current: number;
  /** Every field a version after 1 introduced. */
  readonly features: ReadonlyArray<FormatFeature>;
}

/** The policy of a format whose every field is in its first version. */
export const FIRST_FORMAT_VERSION_POLICY: FormatVersionPolicy = Object.freeze({
  current: 1,
  features: Object.freeze([]),
});

/**
 * The informational block of an invitation, a minted exchange file, or a terms
 * update: notes about the file that no reader acts on. A reader of any version
 * skips every member, a member it does not know included, and a writer holds
 * the block as the file states it, key spelling included. Alcove's names for
 * the mint time, the minting build, a label, a comment and a form hint are
 * `mintedAt`, `mintedBy`, `label`, `comment` and `formHint` in the invitation
 * and the terms update, and `minted_at`, `minted_by`, `label`, `comment` and
 * `form_hint` in the exchange file.
 */
export type FormatInfoBlock = Record<string, unknown>;

/** Reads a {@link FormatInfoBlock}: any object, every member skipped. */
export const FormatInfoBlockSchema: z.ZodType<FormatInfoBlock> = z.record(
  z.string(),
  z.unknown(),
);

function isRecord(node: unknown): node is Record<string, unknown> {
  return typeof node === "object" && node !== null && !Array.isArray(node);
}

/** One field a {@link FormatFeature.path} reaches, where it sits. */
interface FieldFound {
  readonly parent: Record<string, unknown>;
  readonly key: string;
  readonly value: unknown;
  /** Its concrete path, an array element's index in place of each step. */
  readonly at: ReadonlyArray<string | number>;
}

function fieldsAtPath(
  document: unknown,
  path: ReadonlyArray<string>,
): FieldFound[] {
  const key = path.at(-1);
  if (key === undefined || key === EACH_ELEMENT) return [];
  let nodes: Array<{ node: unknown; at: Array<string | number> }> = [
    { node: document, at: [] },
  ];
  for (const segment of path.slice(0, -1)) {
    const next: typeof nodes = [];
    for (const { node, at } of nodes) {
      if (segment === EACH_ELEMENT) {
        if (Array.isArray(node))
          node.forEach((element: unknown, index) =>
            next.push({ node: element, at: [...at, index] }),
          );
      } else if (isRecord(node) && Object.hasOwn(node, segment))
        next.push({ node: node[segment], at: [...at, segment] });
    }
    nodes = next;
  }
  const found: FieldFound[] = [];
  for (const { node, at } of nodes)
    if (isRecord(node) && Object.hasOwn(node, key) && node[key] !== undefined)
      found.push({ parent: node, key, value: node[key], at: [...at, key] });
  return found;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** A version a document needs, and where above 1, the field that needs it. */
export interface FormatVersionNeeded {
  readonly version: number;
  readonly feature?: FormatFeature;
  /** Where the field sits in the document, an index for each array step. */
  readonly at?: ReadonlyArray<string | number>;
}

/**
 * The lowest version `document` can be written at, and the field that needs
 * it where that is above 1. A field present at any value counts, or, for a
 * feature naming a {@link FormatFeature.value}, one holding that value.
 */
export function formatVersionNeeded(
  document: unknown,
  policy: FormatVersionPolicy,
): FormatVersionNeeded {
  let needed: FormatVersionNeeded = { version: 1 };
  for (const feature of policy.features) {
    if (feature.version <= needed.version) continue;
    const found = fieldsAtPath(document, feature.path).find(
      (field) =>
        !Object.hasOwn(feature, "value") ||
        sameValue(field.value, feature.value),
    );
    if (found !== undefined)
      needed = { version: feature.version, feature, at: found.at };
  }
  return needed;
}

/**
 * A copy of `document` without each field that holds its
 * {@link FormatFeature.oldDefault}, so it is written at the lowest version.
 */
export function withoutOldDefaults<T>(
  document: T,
  policy: FormatVersionPolicy,
): T {
  const copy = structuredClone(document);
  for (const feature of policy.features) {
    if (!Object.hasOwn(feature, "oldDefault")) continue;
    for (const field of fieldsAtPath(copy, feature.path))
      if (sameValue(field.value, feature.oldDefault))
        delete field.parent[field.key];
  }
  return copy;
}

/**
 * A format version written as text: the decimal string of a positive integer
 * of at most nine digits, with no sign, leading zero or space.
 */
export const FORMAT_VERSION_TEXT = /^[1-9][0-9]{0,8}$/;

/**
 * A declared version as a number: a positive integer, or the decimal string of
 * one ({@link FORMAT_VERSION_TEXT}). `undefined` for anything else.
 */
export function declaredFormatVersion(value: unknown): number | undefined {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  if (typeof value === "string" && FORMAT_VERSION_TEXT.test(value))
    return Number(value);
  return undefined;
}

/**
 * The refusal of a file declaring a version above `current`. Names the
 * versions only, and `current` alone where `declared` is left out.
 */
export function newerFormatVersionMessage(
  fileName: string,
  declared: number | undefined,
  current: number,
  remedy: string,
): string {
  if (declared === undefined)
    return (
      `${fileName} was made by a newer version of Alcove than this one, ` +
      `which reads up to format version ${current}. ${remedy}`
    );
  return (
    `${fileName} is format version ${declared}, made by a newer version of ` +
    `Alcove than this one, which reads up to version ${current}. ${remedy}`
  );
}

/**
 * The refusal of members this build does not read. Each name comes from the
 * file and is composed raw, cut after a colon and fitted to one value's budget
 * ({@link fittedPathSegment}); the display sink escapes it (CONTRIBUTING.md,
 * Operator-facing escaping).
 */
export function newerFormatMemberMessage(
  fileName: string,
  names: ReadonlyArray<string>,
  remedy: string,
): string {
  const quoted = names.map((name) => `"${fittedPathSegment(name)}"`);
  const fields =
    quoted.length === 1
      ? `the field ${quoted.join("")}, which this version of Alcove does not`
      : `the fields ${quoted.join(", ")}, which this version of Alcove does not`;
  return (
    `${fileName} has ${fields} read: it was made by a newer version of ` +
    `Alcove. ${remedy}`
  );
}

/** The refusal of a field used under a declared version that predates it, which
 * is not named where `declared` is left out. */
export function formatVersionBelowNeededMessage(
  fileName: string,
  versionField: string,
  feature: FormatFeature,
  declared: number | undefined,
): string {
  return (
    `${fileName} declares ${declared === undefined ? "an earlier format version" : `format version ${declared}`}, but its field ` +
    `"${feature.name}" needs version ${feature.version}. Set ` +
    `${versionField} to ${feature.version}, or remove the field.`
  );
}

/**
 * The issue a document whose declared version is below what its fields need
 * raises, at the field's path; empty where the declaration covers them. A
 * field {@link FormatFeature.readUnderEarlierVersions} raises none.
 * `stated` is the document as the file holds it, before a schema fills its
 * defaults, so a default counts as no field stated.
 */
export function formatVersionBelowNeededIssues(
  fileName: string,
  versionField: string,
  stated: unknown,
  declared: number,
  policy: FormatVersionPolicy,
): Array<z.core.$ZodIssue> {
  const needed = formatVersionNeeded(stated, {
    ...policy,
    features: policy.features.filter(
      (feature) => feature.readUnderEarlierVersions !== true,
    ),
  });
  if (needed.feature === undefined || needed.version <= declared) return [];
  return [
    {
      code: "custom",
      path: [...(needed.at ?? needed.feature.path)],
      message: formatVersionBelowNeededMessage(
        fileName,
        versionField,
        needed.feature,
        declared,
      ),
      params: quotesValue(
        formatVersionBelowNeededMessage(
          fileName,
          versionField,
          needed.feature,
          undefined,
        ),
      ),
    },
  ];
}

/**
 * Each member of a nested document its parse dropped, as one issue per
 * member stating that a newer Alcove made the file. The member is named as
 * the raw document spells it, its path prefixed by `prefix`.
 */
export function droppedMemberIssues(
  fileName: string,
  remedy: string,
  prefix: ReadonlyArray<PropertyKey>,
  raw: unknown,
  camelized: unknown,
  parsed: unknown,
): Array<z.core.$ZodIssue> {
  return unrecognizedKeysAsWritten(raw, unreadKeyIssues(camelized, parsed))
    .filter((issue) => issue.code === "unrecognized_keys")
    .map((issue): z.core.$ZodIssue => ({
      code: "custom",
      path: [...prefix, ...issue.path],
      message: newerFormatMemberMessage(fileName, issue.keys, remedy),
    }));
}

/**
 * An error map refusing a strict object's unknown members as made by a newer
 * Alcove; Zod's own message for every other issue.
 */
export function newerFormatMemberErrorMap(
  fileName: string,
  remedy: string,
): z.core.$ZodErrorMap {
  return (issue) =>
    issue.code === "unrecognized_keys"
      ? newerFormatMemberMessage(fileName, issue.keys, remedy)
      : undefined;
}
