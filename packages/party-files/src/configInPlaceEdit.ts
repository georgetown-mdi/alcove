import fs from "node:fs";

import { UsageError } from "@alcove/errors/errors";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { editSensitiveYamlDocument } from "@alcove/document-schema/sensitiveFile";
import {
  keepOperatorSuppliedText,
  messageOfError,
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { SensitiveFileLabel } from "@alcove/document-schema/sensitiveFile";

import { isAlias, isCollection, isMap, isNode, isScalar, visit } from "yaml";
import type { Document, Node, Pair, Scalar } from "yaml";

import { writeFileInPlace } from "./fileUtils.ts";
import {
  errnoClause,
  isSystemCallError,
  namesOwnPath,
} from "./ownPathError.ts";
import { resolvedPath, systemRealPath } from "./realPath.ts";

// Reading a party's configuration file as a YAML document and writing it back
// in place, so the lines an edit does not change keep their bytes.

/**
 * The label the sensitive-parse chokepoint names the operator's own
 * configuration file by. Composed rather than concatenated so the path inside
 * it stays marked as the operator's: a failure the chokepoint reports shows it
 * as they typed it, separators and all.
 */
export function configFileLabel(configPath: string): SensitiveFileLabel {
  return messageWithOperatorText`config file ${operatorSuppliedText(configPath)}`;
}

/**
 * A refusal about the operator's own configuration file, reading
 * "config file <path> <rest>".
 *
 * `rest` is first-party copy and whatever the refusal quotes out of the
 * document -- a channel or mode the operator wrote -- which takes the escape
 * every unmarked fragment takes. Only the path is marked.
 */
export function configFileRefusal(
  configPath: string,
  rest: string,
): UsageError {
  const message = configFileMessage(configPath, rest);
  return operatorUsageError(message);
}

function configFileMessage(configPath: string, rest: string) {
  return messageWithOperatorText`config file ${operatorSuppliedText(configPath)} ${rest}`;
}

/**
 * The refusal for a configuration file that cannot be read, keeping the errno
 * `code` alone since the fs message repeats the path unmarked. A
 * {@link UsageError} that a caller wrapping its own class around other
 * failures can tell from the document refusals.
 */
export class ConfigReadError extends UsageError {
  readonly code: string | undefined;

  constructor(message: string, code: string | undefined) {
    super(message);
    this.code = code;
  }
}

/** Read the configuration file at `configPath`, or throw {@link ConfigReadError}. */
function readConfigText(configPath: string): string {
  try {
    return fs.readFileSync(configPath, "utf8");
  } catch (err: unknown) {
    const message = configFileMessage(
      configPath,
      `could not be read${errnoClause(err)}`,
    );
    throw keepOperatorSuppliedText(
      new ConfigReadError(message.text, (err as NodeJS.ErrnoException).code),
      message,
    );
  }
}

/**
 * The refusal for a configuration file that cannot be rewritten in place
 * ({@link writeConfigInPlace}), keeping the errno `code` of a failed file
 * system call alone, as {@link ConfigReadError} does, and `fault`, which names
 * the file once and says what went wrong, without a closing period. With a
 * `code` the message adds a remedy to `fault`, for a caller that states its
 * own to leave out; without one the message is `fault`. `fault` marks the
 * path and the link target as the operator's, as `named` does: the path,
 * followed by the file it links to where it is a link.
 */
export class ConfigWriteError extends UsageError {
  readonly code: string | undefined;
  readonly fault: MessageWithOperatorText;
  readonly named: MessageWithOperatorText;

  constructor(
    message: string,
    code: string | undefined,
    fault: MessageWithOperatorText,
    named: MessageWithOperatorText,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.code = code;
    this.fault = fault;
    this.named = named;
  }
}

/** The step that repeats a refused edit, as the end of a sentence. */
const RUN_AGAIN = "run the command again";

/**
 * Rewrite the existing configuration file at `configPath` with `text`, the
 * one write every command editing the file makes ({@link writeFileInPlace}):
 * through a symlink to the file it names, leaving the link in place, keeping
 * the file's permission bits and adding none. A file the write would create is
 * owner-only. `again` is the step the refusal of a failed file system call
 * ends on, once the file is writable.
 *
 * @throws {ConfigWriteError} for every failure, naming the file, and the file
 *   a link names; an access-list refusal, which names the file it resolves to,
 *   is stated in its own words. The file is left as it was, except where
 *   flushing its folder fails after the rename, when it already holds the new
 *   content.
 */
export function writeConfigInPlace(
  configPath: string,
  text: string,
  again: string = RUN_AGAIN,
): void {
  try {
    writeFileInPlace(configPath, text);
  } catch (err) {
    const target = linkTarget(configPath);
    const named =
      target === undefined
        ? messageWithOperatorText`${operatorSuppliedText(configPath)}`
        : messageWithOperatorText`${operatorSuppliedText(configPath)}, a link to ${operatorSuppliedText(target)}`;
    const unwritten = messageWithOperatorText`config file ${named}${target === undefined ? "" : ","} could not be written`;
    if (!isSystemCallError(err)) {
      const reason =
        err instanceof Error
          ? messageOfError(err)
          : messageWithOperatorText`${String(err)}`;
      const fault = namesOwnPath(reason, resolvedPath(configPath))
        ? reason
        : messageWithOperatorText`${unwritten}: ${reason}`;
      throw keepOperatorSuppliedText(
        new ConfigWriteError(
          fault.text,
          undefined,
          fault,
          named,
          err instanceof Error && err.cause !== undefined
            ? { cause: err.cause }
            : undefined,
        ),
        fault,
      );
    }
    const { code } = err;
    const fault = messageWithOperatorText`${unwritten}${errnoClause(err)}`;
    const message = messageWithOperatorText`${fault}. Make that file and its folder writable by this user, then ${again}.`;
    throw keepOperatorSuppliedText(
      new ConfigWriteError(message.text, code, fault, named),
      message,
    );
  }
}

/** The file the link at `configPath` names, or undefined where it is no link
 * or names nothing. */
function linkTarget(configPath: string): string | undefined {
  try {
    if (!fs.lstatSync(configPath).isSymbolicLink()) return undefined;
    return systemRealPath(configPath);
  } catch {
    return undefined;
  }
}

/** The values of `doc` the file leaves empty, as in `key:`. The parser holds
 * the comment lines below such a value as the value's own. */
function emptyValues(doc: Document): Scalar[] {
  const empty: Scalar[] = [];
  visit(doc, {
    Scalar(key, node) {
      if (
        key !== "key" &&
        node.value === null &&
        node.range?.[0] === node.range?.[1]
      )
        empty.push(node);
    },
  });
  return empty;
}

/**
 * Read the configuration file at `configPath`, apply `edit` to its YAML
 * document, and write the result back in place: the operator's comments, key
 * order and formatting survive, and the parse, edit and serialization go
 * through the sensitive-file chokepoint ({@link editSensitiveYamlDocument}).
 * `edit` is also given the text the document was parsed from, which its
 * nodes' `range` offsets index. Returns the edited text.
 *
 * The write is {@link writeConfigInPlace}'s: an atomic rename through any
 * symlink, keeping the file's permission bits. With `write: false` nothing is
 * written, for a caller that checks or conditions the write itself and then
 * writes the returned text through {@link writeConfigInPlace}.
 *
 * `writes` names every key path `edit` may set or remove. Ahead of `edit`, each
 * has its spelling normalized ({@link normalizeKeyPathSpelling}) and is
 * refused where it meets a YAML anchor, alias, or merge key
 * ({@link anchorLineAlong}): `setIn` changes an anchored node in place, so
 * every alias of it elsewhere in the file would change with it, and replacing
 * a value that defines an anchor an alias outside it uses leaves that alias
 * with nothing to name. The refusal names the line and ends with
 * `anchorRefusal`, the consequence and the remedy,
 * {@link WRITER_ANCHOR_REFUSAL} unless given. A path in `writes` is checked
 * before any read of the document decides whether it is written, so a value
 * read to decide is read resolved ({@link requireScalarAt}). An edit that
 * leaves a path out of `writes` checks it with {@link refuseAnchoredWrite}
 * once its own read has decided a write happens.
 *
 * With `keepBelowEmpty`, comment lines below an empty value that `edit` fills
 * or removes are kept, as they are below any other value. `edit` then runs
 * twice where there is such a value, the second time on the file's text with
 * `null` written for it, so it must start afresh each time.
 *
 * Throws if the file cannot be read ({@link ConfigReadError}) or parsed, or a
 * write is refused: every caller edits a file it has just loaded, and a silent
 * failure would leave the operator believing the change was recorded.
 */
export function editConfigInPlace(
  configPath: string,
  edit: (doc: Document, source: string) => void,
  options: {
    writes: readonly ConfigWrite[];
    write?: boolean;
    anchorRefusal?: string;
    keepBelowEmpty?: boolean;
  },
): string {
  let changedEmpty: number[] = [];
  const edited = (source: string): string =>
    editSensitiveYamlDocument(source, configFileLabel(configPath), (doc) => {
      const empty = emptyValues(doc);
      for (const write of options.writes)
        refuseAnchoredWrite(
          configPath,
          doc,
          source,
          write,
          options.anchorRefusal,
        );
      edit(doc, source);
      const left = new Set(emptyValues(doc));
      changedEmpty = empty.flatMap((node) =>
        left.has(node) || node.range == null ? [] : [node.range[0]],
      );
    });
  const source = readConfigText(configPath);
  let serialized = edited(source);
  if (options.keepBelowEmpty === true && changedEmpty.length > 0)
    serialized = edited(
      changedEmpty
        .sort((a, b) => b - a)
        .reduce(
          (text, at) => `${text.slice(0, at)} null ${text.slice(at)}`,
          source,
        ),
    );
  if (options.write !== false) writeConfigInPlace(configPath, serialized);
  return serialized;
}

/**
 * A key path an in-place edit writes, as the file spells it in snake_case, or
 * that path with the name a refusal gives it, which is otherwise the dotted
 * path.
 */
export type ConfigWrite =
  readonly string[] | { keyPath: readonly string[]; label: string };

/** The next step a refused write outside `alcove config set` states. */
export const ANCHOR_REMEDY =
  "Remove the anchor, alias, or merge key on that line so each value is " +
  "written out in full, then run the command again.";

/** What a refused write by a command other than `alcove config set` states. */
const WRITER_ANCHOR_REFUSAL = `alcove does not change it. ${ANCHOR_REMEDY}`;

/**
 * Normalize the spelling of `write`'s key path in `doc`, then refuse it where
 * the path meets a YAML anchor, alias, or merge key, naming the line and
 * ending with `refusal`. Returns what the normalizing removed.
 *
 * @throws {UsageError} for a refused write.
 */
export function refuseAnchoredWrite(
  configPath: string,
  doc: Document,
  source: string,
  write: ConfigWrite,
  refusal: string = WRITER_ANCHOR_REFUSAL,
): RemovedSpelling[] {
  const { keyPath, label } =
    "keyPath" in write ? write : { keyPath: write, label: write.join(".") };
  const removed = normalizeKeyPathSpelling(
    configPath,
    doc,
    source,
    keyPath,
    refusal,
  );
  const line = anchorLineAlong(doc, source, keyPath);
  if (line !== undefined)
    throw anchorRefusalAt(configPath, label, line, refusal);
  return removed;
}

function anchorRefusalAt(
  configPath: string,
  label: string,
  line: number,
  refusal: string,
): UsageError {
  return configFileRefusal(
    configPath,
    `uses a YAML anchor, alias, or merge key for ${label} at line ${line}, ` +
      `so ${refusal}`,
  );
}

/**
 * Refuse a write into `value`, one entry of the list at `label`, where any
 * part of it is a YAML anchor, alias, or merge key, as
 * {@link refuseAnchoredWrite} refuses one on a key path.
 *
 * @throws {UsageError} for a refused write.
 */
export function refuseAnchorsWithin(
  configPath: string,
  source: string,
  value: unknown,
  label: string,
  refusal: string,
): void {
  if (!isNode(value)) return;
  let found: Node | undefined;
  visit(value, (_key, node) => {
    if (!isAliasOrAnchored(node) && !isMergeKey(node)) return undefined;
    found = node as Node;
    return visit.BREAK;
  });
  if (found === undefined) return;
  const content = (found.range ?? value.range)?.[0] ?? 0;
  const start =
    !isAlias(found) && found.anchor !== undefined
      ? anchorStart(source, found.anchor, content)
      : content;
  throw anchorRefusalAt(configPath, label, lineAt(source, start), refusal);
}

/**
 * The 1-based line in `source` of the first YAML anchor or alias on
 * `keyPath`, or `undefined` where there is none: on the document, on each
 * mapping the path passes through, on the key, or on its value; an alias used
 * as a key in a mapping on the path; or a merge key (`<<`) there, which the
 * loader honors in a `%YAML 1.1` document. A line is the key's own where the
 * node has one, so an anchored block names the line holding `key: &name`.
 * Past those, the line of an anchor defined inside the value that an alias
 * outside the value uses, since a write replacing or removing the value
 * would leave that alias naming nothing.
 */
function anchorLineAlong(
  doc: Document,
  source: string,
  keyPath: readonly string[],
): number | undefined {
  const startOf = (node: unknown, fallback: number): number =>
    (isNode(node) ? node.range?.[0] : undefined) ?? fallback;
  let node: unknown = doc.contents;
  let offset =
    isNode(node) && node.anchor !== undefined
      ? anchorStart(source, node.anchor, startOf(node, 0))
      : startOf(node, 0);
  for (const segment of keyPath) {
    if (isAliasOrAnchored(node)) return lineAt(source, offset);
    if (!isMap(node)) return undefined;
    const marked = node.items.find(
      (pair) => isAlias(pair.key) || isMergeKey(pair.key),
    );
    if (marked !== undefined)
      return lineAt(source, startOf(marked.key, offset));
    const pair = node.items.find(
      (item) => isScalar(item.key) && item.key.value === segment,
    );
    if (pair === undefined) return undefined;
    offset = startOf(pair.key, startOf(pair.value, offset));
    if (isAliasOrAnchored(pair.key)) return lineAt(source, offset);
    node = pair.value;
  }
  if (isAliasOrAnchored(node)) return lineAt(source, offset);
  return isCollection(node)
    ? lineOfAnchorUsedOutside(doc, source, node)
    : undefined;
}

/** The 1-based line in `source` of the first anchor defined in `part` of
 * `doc` that an alias outside `part` uses, or `undefined`. */
function lineOfAnchorUsedOutside(
  doc: Document,
  source: string,
  part: Node | Pair,
): number | undefined {
  const defined = new Set<Node>();
  // `visit` takes a pair at run time, which its type leaves out.
  visit(part as Node, (_key, inner) => {
    if (isNode(inner) && inner.anchor !== undefined) defined.add(inner);
  });
  if (defined.size === 0) return undefined;
  let used: (Node & { anchor: string }) | undefined;
  visit(doc, (_key, outer) => {
    if (outer === part) return visit.SKIP;
    if (!isAlias(outer)) return undefined;
    const target = outer.resolve(doc);
    if (target === undefined || !defined.has(target)) return undefined;
    used = target as Node & { anchor: string };
    return visit.BREAK;
  });
  return (
    used &&
    lineAt(source, anchorStart(source, used.anchor, used.range?.[0] ?? 0))
  );
}

/** The 1-based line of `source` that `offset` is on. */
function lineAt(source: string, offset: number): number {
  return source.slice(0, offset).split("\n").length;
}

/** Where in `source` the `&anchor` of a node whose content starts at `content`
 * is: a node's range starts after it. */
function anchorStart(source: string, anchor: string, content: number): number {
  return Math.max(0, source.lastIndexOf(`&${anchor}`, content));
}

function isAliasOrAnchored(node: unknown): boolean {
  return isAlias(node) || (isNode(node) && node.anchor !== undefined);
}

function isMergeKey(key: unknown): boolean {
  return (
    isScalar(key) &&
    typeof key.value === "symbol" &&
    key.value.description === "<<"
  );
}

/**
 * Refuse the edit unless the value at `keyPath`, read as the loaded
 * configuration reads it ({@link resolvedValueAt}), is `expected`, with
 * `refusal` given what was found there: the value in quotes, or "absent or
 * non-scalar".
 */
export function requireScalarAt(
  configPath: string,
  doc: Document,
  keyPath: readonly string[],
  expected: string,
  refusal: (found: string) => string,
): void {
  const value = resolvedValueAt(doc, keyPath);
  if (value === expected) return;
  const found =
    typeof value === "string" ? `"${value}"` : "absent or non-scalar";
  throw configFileRefusal(configPath, refusal(found));
}

/**
 * The value at `keyPath` in `doc` as the loaded configuration sees it: an
 * alias followed and a merge key applied, as `YAML.parse` resolves them, and
 * each key matched by its snake_case spelling. For a value an edit only reads
 * to decide whether to write, where `getIn` would stop at an alias. Undefined
 * where the path is absent. A document that does not resolve, such as one
 * holding an alias with no anchor, is read as written, and its serialization
 * refuses it.
 */
export function resolvedValueAt(
  doc: Document,
  keyPath: readonly string[],
): unknown {
  let value: unknown;
  try {
    value = doc.toJS();
  } catch {
    return doc.getIn(keyPath);
  }
  for (const segment of keyPath) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      return undefined;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    const key = keys.includes(segment)
      ? segment
      : keys.find((candidate) => snakeizeKey(candidate) === segment);
    if (key === undefined) return undefined;
    value = record[key];
  }
  return value;
}

/** A key {@link normalizeKeyPathSpelling} removed beside the setting it also
 * names. */
export interface RemovedSpelling {
  /** The key's path, its last segment as the file wrote it. */
  written: readonly string[];
  /** The setting's path in snake_case, which the file keeps. */
  setting: readonly string[];
  value: unknown;
}

/**
 * Rewrite, along `keyPath`, every mapping key the exchange schema reads as the
 * path's snake_case segment -- a camelCase or mixed spelling -- to that
 * segment, so a following `setIn`/`deleteIn` on the snake_case path edits the
 * key the file holds instead of missing it or writing a second spelling the
 * next load refuses. Where the file already holds the snake_case spelling, the
 * other spellings are removed and returned; where it holds two others and no snake_case
 * one, it is refused, since renaming both would write one key twice. A
 * spelling that defines an anchor an alias outside it uses is not removed but
 * refused, naming the anchor's line and ending with `refusal`. Stops at the
 * first segment that is not a mapping.
 */
export function normalizeKeyPathSpelling(
  configPath: string,
  doc: Document,
  source: string,
  keyPath: readonly string[],
  refusal: string = WRITER_ANCHOR_REFUSAL,
): RemovedSpelling[] {
  const removed: RemovedSpelling[] = [];
  let node: unknown = doc.contents;
  for (const [depth, segment] of keyPath.entries()) {
    if (!isMap(node)) return removed;
    const spellingOf = (key: unknown): string | undefined => {
      const text = isScalar(key) ? key.value : key;
      return typeof text === "string" && snakeizeKey(text) === segment
        ? text
        : undefined;
    };
    const spellings = node.items.flatMap((pair) => {
      const spelling = spellingOf(pair.key);
      return spelling === undefined ? [] : [spelling];
    });
    const holdsSnakeCase = spellings.includes(segment);
    if (!holdsSnakeCase && spellings.length > 1) {
      const quoted = spellings.map((key) => `"${key}"`);
      const block =
        depth === 0 ? "" : ` under ${keyPath.slice(0, depth).join(".")}`;
      throw configFileRefusal(
        configPath,
        `has keys ${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}${block}, ` +
          "which are read as one setting, so only one of them is kept. " +
          "Write the setting once.",
      );
    }
    node.items = node.items.filter((pair) => {
      const spelling = spellingOf(pair.key);
      if (spelling === undefined || spelling === segment) return true;
      if (holdsSnakeCase) {
        const written = [...keyPath.slice(0, depth), spelling];
        const line = lineOfAnchorUsedOutside(doc, source, pair);
        if (line !== undefined)
          throw anchorRefusalAt(configPath, written.join("."), line, refusal);
        removed.push({
          written,
          setting: keyPath.slice(0, depth + 1),
          value: isNode(pair.value) ? pair.value.toJS(doc) : pair.value,
        });
        return false;
      }
      if (isScalar(pair.key)) pair.key.value = segment;
      else pair.key = doc.createNode(segment);
      return true;
    });
    node = node.get(segment, true);
  }
  return removed;
}
