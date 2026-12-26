/**
 * The keys a document held that its parse result does not: what a schema
 * dropped rather than read.
 *
 * The exchange file is one schema three applications consume, and a consumer
 * that parses a document, edits part of it, and writes it back out writes the
 * PARSE RESULT. A key the parse dropped is therefore gone from the file the next
 * writer produces, so dropping one silently loses a setting the operator wrote
 * (docs/spec/EXCHANGE_FILE.md, "What a consumer does with a setting it cannot
 * honor"). The top level, `authentication`, and the connection union's webrtc
 * member are strict and refuse an unrecognized key themselves; every other block
 * of the spec strips one, and this is what finds it.
 *
 * The comparison runs the camelized document against the parse result
 * ({@link unreadKeyIssues}), and reports a key no block read and an array entry
 * a normalizing schema dropped. Two sibling keys the camelize pre-pass reads as
 * one name never reach it: the pre-pass refuses them itself
 * (`KeyFoldCollisionError`), and {@link keyFoldCollisionIssue} states that
 * refusal as an issue.
 *
 * Each reports Zod issues, the shape a schema's own refusal takes, so a reader
 * that already words a refusal from those issues words these with no code of its
 * own.
 *
 * A further pass ({@link unrecognizedKeysAsWritten}) names the keys of every
 * such issue -- the ones above and the ones the strict blocks raise themselves --
 * as the raw document spells them, the one place that naming is decided.
 */

import { z } from "zod";

import {
  camelizeKey,
  OPAQUE_VALUE_KEYS,
  ROOT_OPAQUE_VALUE_KEYS,
  snakeizeKey,
  type KeyFoldCollisionError,
} from "./camelizeKeys.ts";
import {
  fittedPathSegment,
  keyNameForMessage,
} from "@alcove/untrusted-text/describeDecodeError";

/** What a refusal says of a key that holds a colon. */
export const SPACE_AFTER_COLON_STEP =
  "Put a space after the colon, between the setting's name and its value";

/** Whether a key a refusal names was written with no space after its colon
 * ({@link keyNameForMessage}). */
export function lacksSpaceAfterColon(key: string): boolean {
  return key.includes(":");
}

/** An object with keys to compare: an array is walked by element instead. */
function isKeyedObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What an `unrecognized_keys` issue says, in the wording Zod's own strict
 * objects use, so a refusal this module raises and one the schema raises read
 * alike and {@link unrecognizedKeysAsWritten} can reword either.
 */
function unrecognizedKeysMessage(keys: ReadonlyArray<string>): string {
  const named = keys.map((key) => `"${key}"`).join(", ");
  return keys.length === 1
    ? `Unrecognized key: ${named}`
    : `Unrecognized keys: ${named}`;
}

/**
 * The issue one block's dropped keys raise: the block's own path with the keys
 * on `keys`, as a strict object's refusal reports them. The keys are the
 * camelized document's, which {@link unrecognizedKeysAsWritten} puts back into
 * the document's own spelling.
 *
 * It holds no `input`, as a strict object's own refusal holds none: the block a
 * dropped key sits in can hold a credential, and `ZodError.message` renders
 * every field of every issue.
 */
function unreadKeysIssue(
  path: ReadonlyArray<PropertyKey>,
  keys: ReadonlyArray<string>,
): z.core.$ZodIssue {
  return {
    code: "unrecognized_keys",
    keys: [...keys],
    path: [...path],
    message: unrecognizedKeysMessage(keys),
  };
}

/**
 * The issue a document entry dropped by the one-entry-per-column collapse
 * raises: its own path, and a message naming the column and the entry kept in
 * its place. The column NAME is the entry's identity -- the key the collapse
 * compares on -- and is the only part of the entry the message holds; a
 * description or any other value the entry states stays out, as it does
 * everywhere else here.
 */
function collapsedEntryIssue(
  path: ReadonlyArray<PropertyKey>,
  index: number,
  survivorIndex: number,
  name: string,
): z.core.$ZodIssue {
  return {
    code: "custom",
    path: [...path],
    message:
      `Entry ${index} names the column "${name}", which entry ` +
      `${survivorIndex} already names. Only the first entry naming a column ` +
      `is kept, so what entry ${index} states beyond it would be lost. Merge ` +
      `it into entry ${survivorIndex}, or remove it.`,
  };
}

/**
 * The issue two spellings of one key raise, from the camelize pre-pass's
 * refusal of them: the block's own path, both keys as the document writes them
 * on `keys`, and a message naming them. `ZodError.message` renders the path and
 * the keys, so each is cut ({@link keyNameForMessage}).
 *
 * Reported as the same `unrecognized_keys` issue an unread key is, so a reader
 * that names the keys of such an issue names both lines to fix with no code of
 * its own. The message fits each key as the refusal's own message does: a
 * partner's terms reach this through `safeParseLinkageTerms`.
 *
 * @internal not a stable public API.
 */
export function keyFoldCollisionIssue(
  collision: KeyFoldCollisionError,
): z.core.$ZodIssue {
  const keys = collision.keys.map(keyNameForMessage);
  const [first, second] = keys.map(fittedPathSegment);
  return {
    code: "unrecognized_keys",
    keys,
    path: collision.path.map((segment) =>
      typeof segment === "string" ? keyNameForMessage(segment) : segment,
    ),
    message:
      `Keys "${first}" and "${second}" are read as one setting. ` +
      `Write the setting once.`,
  };
}

/**
 * The name the one-entry-per-column collapse (`columnsNamedOnce`) compares an
 * entry on: a payload dictionary entry's `name`. `undefined` for anything else,
 * which is an array this alignment cannot read.
 */
function collapsedEntryName(value: unknown): string | undefined {
  if (isKeyedObject(value) && typeof value.name === "string") return value.name;
  return undefined;
}

/** One document entry's place in a shortened result. */
type AlignedEntry = { counterpart: unknown } | { duplicateOf: number };

/**
 * Line each entry of a document array up with the result's, where the result is
 * shorter than the document because the one-entry-per-column collapse dropped
 * an entry naming a column an earlier entry names.
 *
 * `undefined` where the shortening is not that collapse -- an entry with no name
 * to compare on, or a result that is not the document's distinct names in
 * order -- leaving the caller to fall back on comparing every entry against all
 * of the result's.
 */
function alignCollapsedArray(
  document: ReadonlyArray<unknown>,
  result: ReadonlyArray<unknown>,
): Array<AlignedEntry> | undefined {
  const names: Array<string> = [];
  for (const element of document) {
    const name = collapsedEntryName(element);
    if (name === undefined) return undefined;
    names.push(name);
  }
  const survivorOf = new Map<string, number>();
  names.forEach((name, index) => {
    if (!survivorOf.has(name)) survivorOf.set(name, index);
  });
  if (survivorOf.size !== result.length) return undefined;
  const counterpartOf = new Map<string, unknown>();
  let position = 0;
  for (const name of survivorOf.keys()) {
    if (collapsedEntryName(result[position]) !== name) return undefined;
    counterpartOf.set(name, result[position]);
    position += 1;
  }
  return names.map((name, index) =>
    survivorOf.get(name) === index
      ? { counterpart: counterpartOf.get(name) }
      : { duplicateOf: survivorOf.get(name) as number },
  );
}

/**
 * Whether everything one document entry states the other states too, with the
 * same value: a dropped entry that states nothing beyond the entry kept in its
 * place loses nothing when it is dropped, so it is a line written twice rather
 * than a setting discarded. Both sides come from the same document, so the
 * comparison is between two authored values and no parse transform sits between
 * them.
 */
function statesNothingBeyond(entry: unknown, kept: unknown): boolean {
  if (isKeyedObject(entry))
    return (
      isKeyedObject(kept) &&
      Object.entries(entry).every(
        ([key, value]) =>
          value === undefined ||
          (Object.hasOwn(kept, key) && statesNothingBeyond(value, kept[key])),
      )
    );
  if (Array.isArray(entry))
    return (
      Array.isArray(kept) &&
      entry.length === kept.length &&
      entry.every((element, index) => statesNothingBeyond(element, kept[index]))
    );
  return Object.is(entry, kept);
}

/**
 * Walk one node of the document against the value (or values) the parse result
 * holds at the same place, collecting the keys none of them holds.
 *
 * `parsed` is a list rather than one value because a normalizing schema can
 * shorten an array: the payload dictionary collapses two entries naming one
 * column to the first of them, so element `i` of the document is not element `i`
 * of the result. Where the lengths agree each element is compared with its own
 * counterpart. Where the collapse shortened the array
 * ({@link alignCollapsedArray}), an entry that survived is compared with the
 * entry it became, and one that was dropped is reported as the duplicate it is
 * unless it states nothing beyond the entry kept in its place -- never as keys
 * no block reads, which is what a document entry with no counterpart would
 * otherwise look like. Where neither alignment holds, every element of the
 * document is compared against all of the result's, which reports a key no
 * surviving entry holds and lets one that some entry does hold stand.
 *
 * An opaque subtree ({@link OPAQUE_VALUE_KEYS} at any depth,
 * {@link ROOT_OPAQUE_VALUE_KEYS} at the root) is not entered: its keys are the
 * author's own free-form record, kept verbatim by both the camelize pre-pass and
 * the schema, so there is nothing there to drop.
 */
function collectUnreadKeys(
  document: unknown,
  parsed: ReadonlyArray<unknown>,
  path: ReadonlyArray<PropertyKey>,
  issues: Array<z.core.$ZodIssue>,
): void {
  if (Array.isArray(document)) {
    const arrays = parsed.filter((value): value is unknown[] =>
      Array.isArray(value),
    );
    if (arrays.length === 0) return;
    if (arrays.length === 1) {
      const result = arrays[0];
      if (result.length === document.length) {
        document.forEach((element, index) =>
          collectUnreadKeys(element, [result[index]], [...path, index], issues),
        );
        return;
      }
      const alignment = alignCollapsedArray(document, result);
      if (alignment !== undefined) {
        alignment.forEach((entry, index) => {
          if (!("duplicateOf" in entry)) {
            collectUnreadKeys(
              document[index],
              [entry.counterpart],
              [...path, index],
              issues,
            );
            return;
          }
          if (statesNothingBeyond(document[index], document[entry.duplicateOf]))
            return;
          issues.push(
            collapsedEntryIssue(
              [...path, index],
              index,
              entry.duplicateOf,
              collapsedEntryName(document[index]) as string,
            ),
          );
        });
        return;
      }
    }
    const elements = arrays.flat();
    document.forEach((element, index) =>
      collectUnreadKeys(element, elements, [...path, index], issues),
    );
    return;
  }
  if (!isKeyedObject(document)) return;
  const objects = parsed.filter(isKeyedObject);
  if (objects.length === 0) return;
  const unread: Array<string> = [];
  for (const [key, value] of Object.entries(document)) {
    // A key set to `undefined` states nothing for a writer to lose: the document
    // a file yields never holds one, and a caller passing an object can.
    if (value === undefined) continue;
    const holders = objects.filter((object) => Object.hasOwn(object, key));
    if (holders.length === 0) {
      unread.push(key);
      continue;
    }
    if (
      OPAQUE_VALUE_KEYS.has(key) ||
      (path.length === 0 && ROOT_OPAQUE_VALUE_KEYS.has(key))
    )
      continue;
    collectUnreadKeys(
      value,
      holders.map((object) => object[key]),
      [...path, key],
      issues,
    );
  }
  if (unread.length > 0) issues.push(unreadKeysIssue(path, unread));
}

/**
 * Every key of a camelized document that its parse result does not hold, as
 * Zod `unrecognized_keys` issues, and every document entry the one-entry-per-
 * column collapse dropped that stated something the entry kept did not.
 *
 * Runs on a SUCCESSFUL parse only: a field the schema accepts and then strips
 * for a type it does not declare is refused by that schema's own rule before
 * this ever sees it (the SFTP server block's `certificate` and `known_hosts`).
 *
 * @param camelizedDocument the document as the schema read it, after
 *   `camelizeKeys`, so both sides spell a key one way.
 * @param parsed the schema's parse result.
 * @internal not a stable public API.
 */
export function unreadKeyIssues(
  camelizedDocument: unknown,
  parsed: unknown,
): Array<z.core.$ZodIssue> {
  const issues: Array<z.core.$ZodIssue> = [];
  collectUnreadKeys(camelizedDocument, [parsed], [], issues);
  return issues;
}

/**
 * The key one raw object writes for a camelized name: the sibling that
 * {@link camelizeKey} reads as that name, or the name itself where the object
 * holds no such sibling -- a caller that passed an already-camelized value, and
 * a key the case conversion leaves alone.
 */
function keyAsWritten(node: unknown, camelizedKey: string): string {
  if (!isKeyedObject(node) || Object.hasOwn(node, camelizedKey))
    return camelizedKey;
  return (
    Object.keys(node).find((key) => camelizeKey(key) === camelizedKey) ??
    camelizedKey
  );
}

/** The raw document's node at one issue path, whose segments are camelized. */
export function nodeAtPath(
  document: unknown,
  path: ReadonlyArray<PropertyKey>,
): unknown {
  let node = document;
  for (const segment of path) {
    if (Array.isArray(node)) {
      node = node[Number(segment)];
      continue;
    }
    if (!isKeyedObject(node)) return undefined;
    node = node[keyAsWritten(node, String(segment))];
  }
  return node;
}

/**
 * The setting at `path`, whose segments are camelized, named as a notice names
 * it (docs/spec/EXCHANGE_FILE.md, "How a setting is named"): its block's path
 * in snake_case, then its own key as `document` writes it. `undefined` where
 * the document does not write it.
 */
export function settingAsWritten(
  document: unknown,
  path: ReadonlyArray<string>,
): string | undefined {
  const blockPath = path.slice(0, -1);
  const block = nodeAtPath(document, blockPath);
  const key = keyAsWritten(block, path[path.length - 1]);
  return isKeyedObject(block) && Object.hasOwn(block, key)
    ? [...blockPath.map(snakeizeKey), key].join(".")
    : undefined;
}

/**
 * One `unrecognized_keys` message with each renamed key put back into the
 * spelling the document holds. A message of this kind names the keys the issue
 * holds and nothing else of the document, so substituting them leaves the rest
 * of the wording as its author wrote it -- a block's own guidance for the
 * operator (`connection.ts`) as much as Zod's default.
 *
 * Longest key first, so one key that is the start of another is not rewritten
 * inside it.
 */
function messageNamingWrittenKeys(
  message: string,
  keys: ReadonlyArray<string>,
  written: ReadonlyArray<string>,
): string {
  return keys
    .map((key, index) => [key, written[index]] as const)
    .sort(([left], [right]) => right.length - left.length)
    .reduce((worded, [key, name]) => worded.split(key).join(name), message);
}

/**
 * The refusal of a key a block declares as `z.never()` (a key valid on another
 * channel only), worded the way {@link unrecognizedKeysAsWritten} words an
 * unrecognized one: the key at the end of the issue path put back into the
 * spelling the document holds, in the message too. The path stays as the schema
 * reported it.
 */
function neverKeyAsWritten(
  rawDocument: unknown,
  issue: z.core.$ZodIssue,
): z.core.$ZodIssue {
  const path = issue.path ?? [];
  const key = String(path[path.length - 1]);
  const written = keyAsWritten(nodeAtPath(rawDocument, path.slice(0, -1)), key);
  if (written === key) return issue;
  return {
    ...issue,
    message: messageNamingWrittenKeys(issue.message, [key], [written]),
  };
}

/**
 * Every `unrecognized_keys` issue of a camelize-then-parse refusal, with each
 * key named as the RAW document spells it and the message reworded to match:
 * the schema works on the camelized shape, so a key it reports is the case
 * conversion's output rather than a line the operator's file holds
 * (docs/spec/EXCHANGE_FILE.md, "How a setting is named"). A refused
 * `z.never()` key ({@link neverKeyAsWritten}) has its message reworded the same
 * way, its path left as the schema reported it. Every other issue is returned
 * unchanged.
 *
 * The key is looked up rather than converted back, so a document that writes it
 * in camelCase or outside either convention (`Mystery-Key`) is named the way it
 * wrote it, which no conversion of the camelized name would yield.
 *
 * A key holding a colon is cut after it, on `keys` and in the message, since
 * `ZodError.message` renders both ({@link keyNameForMessage}), and the message
 * says what to correct ({@link SPACE_AFTER_COLON_STEP}).
 *
 * An issue whose keys the document already writes that way is returned
 * untouched: there is nothing to rename, which is the state the collision issue
 * is always in ({@link keyFoldCollisionIssue} names two spellings the document
 * holds side by side).
 *
 * @internal not a stable public API.
 */
export function unrecognizedKeysAsWritten(
  rawDocument: unknown,
  issues: ReadonlyArray<z.core.$ZodIssue>,
): Array<z.core.$ZodIssue> {
  return issues.map((issue) => {
    if (issue.code === "invalid_type" && issue.expected === "never")
      return neverKeyAsWritten(rawDocument, issue);
    if (issue.code !== "unrecognized_keys") return issue;
    const node = nodeAtPath(rawDocument, issue.path ?? []);
    const written = issue.keys.map((key) =>
      keyNameForMessage(keyAsWritten(node, key)),
    );
    if (written.every((key, index) => key === issue.keys[index])) return issue;
    const message = messageNamingWrittenKeys(
      issue.message,
      issue.keys,
      written,
    );
    return {
      ...issue,
      keys: written,
      message: written.some(lacksSpaceAfterColon)
        ? `${message}. ${SPACE_AFTER_COLON_STEP}`
        : message,
    };
  });
}

/**
 * Every setting a document states that its parse result does not hold, as Zod
 * issues naming each key as the document wrote it: a key no block read, and an
 * entry the one-entry-per-column collapse dropped. A setting written under two
 * spellings of one key is refused before the parse, by the camelize pre-pass.
 *
 * The whole of the unread-key rule for a caller holding a successful parse,
 * applied to a whole exchange file (`parseExchangeSpec`) or to one block of it
 * read on its own.
 *
 * @param rawDocument the document as the file writes it.
 * @param camelizedDocument the same document as the schema read it.
 * @param parsed the schema's parse result.
 */
export function droppedSettingIssues(
  rawDocument: unknown,
  camelizedDocument: unknown,
  parsed: unknown,
): Array<z.core.$ZodIssue> {
  return unrecognizedKeysAsWritten(
    rawDocument,
    unreadKeyIssues(camelizedDocument, parsed),
  );
}
