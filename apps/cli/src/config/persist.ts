import fs from "node:fs";
import path from "node:path";

import type {
  ConnectionConfig,
  LinkageTerms,
  MessageWithOperatorText,
  Payload,
  RelayLocator,
  SigningConfig,
} from "@alcove/core";
import {
  FINGERPRINT_REGEX,
  keepOperatorSuppliedText,
  messageWithOperatorText,
  OperatorConfigError,
  operatorSuppliedText,
  partnerPinIsPresent,
  payloadReceiveFillsOnFirstRun,
  redactAndRenderOperatorSuppliedText,
  removeUnsetPayloadReceiveNote,
  snakeizeKey,
  snakeizeKeys,
  UsageError,
} from "@alcove/core";

import { isAlias, isCollection, isMap, isNode, isScalar, visit } from "yaml";
import type { Document, Node } from "yaml";

import { detectFileConflicts, writeFileInPlace } from "../fileUtils";
import { editSensitiveYamlDocument } from "../sensitiveFile";
import type { SensitiveFileLabel } from "../sensitiveFile";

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
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

function configFileMessage(configPath: string, rest: string) {
  return messageWithOperatorText`config file ${operatorSuppliedText(configPath)} ${rest}`;
}

/** An errno code as a read-failure message states it: " (EACCES)", or nothing. */
export function errnoClause(code: string | undefined): string {
  return code === undefined ? "" : ` (${code})`;
}

/**
 * The refusal for a configuration file that cannot be read, keeping the errno
 * `code` alone since the fs message repeats the path unmarked. A
 * {@link UsageError} that a caller wrapping its own class around other
 * failures can tell from the document refusals.
 */
export class ConfigReadError extends UsageError {
  constructor(
    message: string,
    readonly code: string | undefined,
  ) {
    super(message);
  }
}

/** Read the configuration file at `configPath`, or throw {@link ConfigReadError}. */
function readConfigText(configPath: string): string {
  try {
    return fs.readFileSync(configPath, "utf8");
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    const message = configFileMessage(
      configPath,
      `could not be read${errnoClause(code)}`,
    );
    throw keepOperatorSuppliedText(
      new ConfigReadError(message.text, code),
      message,
    );
  }
}

/**
 * The refusal for a configuration file that cannot be rewritten in place
 * ({@link writeConfigInPlace}), keeping the errno `code` alone as
 * {@link ConfigReadError} does, and `fault`, the message's first sentence
 * without its remedy and closing period, for a caller that states its own.
 * `fault` marks the path and the link target as the operator's.
 */
export class ConfigWriteError extends UsageError {
  constructor(
    message: string,
    readonly code: string,
    readonly fault: MessageWithOperatorText,
  ) {
    super(message);
  }
}

/** What {@link ConfigWriteError} states behind its fault. */
const CONFIG_WRITE_REMEDY =
  " Make that file and its folder writable by this user, then run the " +
  "command again.";

/**
 * Rewrite the existing configuration file at `configPath` with `text`, the
 * one write every command editing the file makes ({@link writeFileInPlace}):
 * through a symlink to the file it names, leaving the link in place, keeping
 * the file's permission bits and adding none. A file the write would create is
 * owner-only.
 *
 * @throws {ConfigWriteError} naming the file, and the file a link names, where
 *   the file or its directory cannot be written; the file is left as it was,
 *   except where flushing its folder fails after the rename, when it already
 *   holds the new content.
 */
export function writeConfigInPlace(configPath: string, text: string): void {
  try {
    writeFileInPlace(configPath, text);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // An access-list refusal from the temp-file create already names the file
    // and states it unchanged.
    if (typeof code !== "string") throw err;
    const target = linkTarget(configPath);
    const fault =
      target === undefined
        ? messageWithOperatorText`config file ${operatorSuppliedText(configPath)} could not be written (${code})`
        : messageWithOperatorText`config file ${operatorSuppliedText(configPath)}, a link to ${operatorSuppliedText(target)}, could not be written (${code})`;
    const message = messageWithOperatorText`${fault}.${CONFIG_WRITE_REMEDY}`;
    throw keepOperatorSuppliedText(
      new ConfigWriteError(message.text, code, fault),
      message,
    );
  }
}

/** The file the link at `configPath` names, or undefined where it is no link
 * or names nothing. */
function linkTarget(configPath: string): string | undefined {
  try {
    if (!fs.lstatSync(configPath).isSymbolicLink()) return undefined;
    return fs.realpathSync(configPath);
  } catch {
    return undefined;
  }
}

/**
 * What a caller that wraps its own error around a failure of
 * {@link editConfigInPlace} quotes of it, for the failures whose message the
 * path the wrapper already names would repeat: the errno code alone for a
 * read failure.
 */
function failureText(err: unknown): string {
  if (err instanceof ConfigReadError) return err.code ?? "read failed";
  return err instanceof Error ? err.message : String(err);
}

/**
 * Where a wrapper reports a failure of {@link editConfigInPlace} on the file
 * at `configPath`: the path with {@link failureText} after it, or, for a
 * write failure, the path then the fault, which names the file a link names
 * as well.
 */
function failedAt(configPath: string, err: unknown) {
  return err instanceof ConfigWriteError
    ? messageWithOperatorText`${operatorSuppliedText(configPath)}: ${err.fault}`
    : messageWithOperatorText`${operatorSuppliedText(configPath)} (${failureText(err)})`;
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
  },
): string {
  const source = readConfigText(configPath);
  const serialized = editSensitiveYamlDocument(
    source,
    configFileLabel(configPath),
    (doc) => {
      for (const write of options.writes)
        refuseAnchoredWrite(
          configPath,
          doc,
          source,
          write,
          options.anchorRefusal,
        );
      edit(doc, source);
    },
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
const ANCHOR_REMEDY =
  "Remove the anchor, alias, or merge key on that line so each value is " +
  "written out in full, then run the command again.";

/** What a refused write by a command other than `alcove config set` states. */
const WRITER_ANCHOR_REFUSAL = `alcove does not change it. ${ANCHOR_REMEDY}`;

/**
 * Normalize the spelling of `write`'s key path in `doc`, then refuse it where
 * the path meets a YAML anchor, alias, or merge key, naming the line and
 * ending with `refusal`.
 *
 * @throws {UsageError} for a refused write.
 */
export function refuseAnchoredWrite(
  configPath: string,
  doc: Document,
  source: string,
  write: ConfigWrite,
  refusal: string = WRITER_ANCHOR_REFUSAL,
): void {
  const { keyPath, label } =
    "keyPath" in write ? write : { keyPath: write, label: write.join(".") };
  normalizeKeyPathSpelling(configPath, doc, keyPath);
  const line = anchorLineAlong(doc, source, keyPath);
  if (line !== undefined)
    throw configFileRefusal(
      configPath,
      `uses a YAML anchor, alias, or merge key for ${label} at line ${line}, ` +
        `so ${refusal}`,
    );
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
  const lineAt = (offset: number): number =>
    source.slice(0, offset).split("\n").length;
  const startOf = (node: unknown, fallback: number): number =>
    (isNode(node) ? node.range?.[0] : undefined) ?? fallback;
  // A node's range starts at its content, after its `&name`.
  const anchorStart = (node: Node & { anchor: string }): number =>
    Math.max(0, source.lastIndexOf(`&${node.anchor}`, startOf(node, 0)));
  let node: unknown = doc.contents;
  let offset =
    isNode(node) && node.anchor !== undefined
      ? anchorStart(node as Node & { anchor: string })
      : startOf(node, 0);
  for (const segment of keyPath) {
    if (isAliasOrAnchored(node)) return lineAt(offset);
    if (!isMap(node)) return undefined;
    const marked = node.items.find(
      (pair) => isAlias(pair.key) || isMergeKey(pair.key),
    );
    if (marked !== undefined) return lineAt(startOf(marked.key, offset));
    const pair = node.items.find(
      (item) => isScalar(item.key) && item.key.value === segment,
    );
    if (pair === undefined) return undefined;
    offset = startOf(pair.key, startOf(pair.value, offset));
    if (isAliasOrAnchored(pair.key)) return lineAt(offset);
    node = pair.value;
  }
  if (isAliasOrAnchored(node)) return lineAt(offset);
  if (!isCollection(node)) return undefined;
  const defined = new Set<Node>();
  visit(node, (_key, inner) => {
    if (isNode(inner) && inner.anchor !== undefined) defined.add(inner);
  });
  if (defined.size === 0) return undefined;
  const value = node;
  let used: (Node & { anchor: string }) | undefined;
  visit(doc, (_key, outer) => {
    if (outer === value) return visit.SKIP;
    if (!isAlias(outer)) return undefined;
    const target = outer.resolve(doc);
    if (target === undefined || !defined.has(target)) return undefined;
    used = target as Node & { anchor: string };
    return visit.BREAK;
  });
  return used === undefined ? undefined : lineAt(anchorStart(used));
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
 * Refuse a run, before it opens a connection or creates a server, whose
 * configuration file at `configPath` puts a YAML anchor, alias, or merge key
 * on a key path the run may write once it has made contact
 * ({@link exchangeRunConfigWrites}) or created the server: the check
 * {@link editConfigInPlace} makes at that write, made where stopping costs
 * the partner nothing. Nothing is written. `stoppedBefore` names the
 * step the refusal comes ahead of, `connecting` unless given.
 *
 * @throws {UsageError} naming the first such path and its line.
 */
export function assertRunConfigWritesUnanchored(
  configPath: string,
  writes: readonly ConfigWrite[],
  stoppedBefore = "connecting",
): void {
  if (writes.length === 0) return;
  editConfigInPlace(configPath, () => undefined, {
    writes,
    write: false,
    anchorRefusal: `this run, which may write it, stopped before ${stoppedBefore}. ${ANCHOR_REMEDY}`,
  });
}

/**
 * The key paths of the configuration file a run writes once it has made
 * contact, from what the run loaded: a first-use SFTP host-key pin, a
 * certificate pin adopted at first authenticated contact, a receive list
 * filled from the partner's terms where the terms fill one
 * ({@link payloadReceiveFillsOnFirstRun}, whatever the partner sends), and an
 * acceptance's `expected_partner_deduplicate` record. A partner's changed
 * terms taken on at a terminal are left out: they are checked when the change
 * arrives, inside the terms exchange and before any linkage key or data
 * moves, while checking here would stop every run the partner changes nothing
 * in.
 */
export function exchangeRunConfigWrites(run: {
  connection: ConnectionConfig;
  signing?: SigningConfig | undefined;
  linkageTerms: LinkageTerms | undefined;
  acceptanceRecordWritten: boolean;
}): string[][] {
  const writes: string[][] = [];
  if (
    run.connection.channel === "sftp" &&
    run.connection.server.hostKeyFingerprint === undefined
  )
    writes.push(["connection", "server", "host_key_fingerprint"]);
  if (
    run.signing?.mode === "certificate" &&
    !partnerPinIsPresent(run.signing.partnerFingerprint)
  )
    writes.push(["signing", "partner_fingerprint"]);
  if (
    run.linkageTerms !== undefined &&
    payloadReceiveFillsOnFirstRun(run.linkageTerms)
  )
    writes.push(["linkage_terms", "payload", "receive"]);
  if (run.acceptanceRecordWritten)
    writes.push(["expected_partner_deduplicate"]);
  return writes;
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

/**
 * Rewrite, along `keyPath`, every mapping key the exchange schema reads as the
 * path's snake_case segment -- a camelCase or mixed spelling -- to that
 * segment, so a following `setIn`/`deleteIn` on the snake_case path edits the
 * key the file holds instead of missing it or writing a second spelling the
 * next load refuses. Where the file already holds the snake_case spelling, the
 * other spellings are dropped; where it holds two others and no snake_case
 * one, it is refused, since renaming both would write one key twice. Stops at
 * the first segment that is not a mapping.
 */
export function normalizeKeyPathSpelling(
  configPath: string,
  doc: Document,
  keyPath: readonly string[],
): void {
  let node: unknown = doc.contents;
  for (const [depth, segment] of keyPath.entries()) {
    if (!isMap(node)) return;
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
      if (holdsSnakeCase) return false;
      if (isScalar(pair.key)) pair.key.value = segment;
      else pair.key = doc.createNode(segment);
      return true;
    });
    node = node.get(segment, true);
  }
}

/**
 * Write (or overwrite) `connection.server.host_key_fingerprint` in an
 * existing `alcove.yaml`, used to persist a host-key pin established
 * interactively on first use, through {@link editConfigInPlace}.
 *
 * Fails closed on a non-sftp config: a host-key fingerprint is an sftp-only
 * pin, so any other `connection.channel` is rejected with a
 * {@link UsageError} before anything is written (config.test.ts).
 */
export function persistHostKeyFingerprint(
  configPath: string,
  fingerprint: string,
): void {
  const field = ["connection", "server", "host_key_fingerprint"];
  editConfigInPlace(
    configPath,
    (doc) => {
      normalizeKeyPathSpelling(configPath, doc, ["connection", "channel"]);
      // Read off the parsed document, not a schema-loaded spec.
      requireScalarAt(
        configPath,
        doc,
        ["connection", "channel"],
        "sftp",
        (found) =>
          `has a non-sftp connection.channel (${found}); a host-key ` +
          "fingerprint is an sftp-only pin and must not be written to a " +
          "non-sftp config.",
      );
      // setIn creates the connection/server path nodes if absent; for an
      // sftp config loaded by the exchange command they already exist. A
      // `connection`/`server` that is a scalar or sequence, not a mapping,
      // makes setIn throw a YAML error, reported here as a UsageError rather
      // than an opaque library stack trace.
      try {
        doc.setIn(field, fingerprint);
      } catch (err) {
        throw configFileRefusal(
          configPath,
          "could not be updated to persist the host-key fingerprint " +
            `(${err instanceof Error ? err.message : String(err)}); ` +
            "connection.server must be a mapping.",
        );
      }
    },
    { writes: [field] },
  );
}

/**
 * The two remedies an operator has when the partner fingerprint a first
 * authenticated contact adopts cannot be written into their configuration
 * file. Shared by {@link assertPartnerFingerprintRecordable}, which refuses
 * before the run connects, and by the write itself, so one instruction reaches
 * the operator wherever the failure is caught.
 */
const PARTNER_FINGERPRINT_REMEDIES =
  "mount the configuration writable for the run that records the pin, or " +
  "set signing.partner_fingerprint in that file by hand";

/**
 * Refuse a `certificate`-mode exchange that pins no partner fingerprint and
 * cannot record the one its first authenticated contact will adopt, before the
 * run opens a connection. The deployment shape this exists for is the
 * read-only configuration mount (see docs/DEPLOYMENT.md): without the refusal
 * the run connects, spends the SFTP credential, presents its terms and
 * certificate, and then dies at the adoption write with nothing recorded.
 *
 * The pin is recorded by writing a new file beside the configuration file,
 * the file a link names where it is one, and renaming it over that file
 * ({@link writeConfigInPlace}), which declines a file this user may not write,
 * so the run needs `W_OK` on both the file and its directory. A run already
 * holding a pin writes nothing and is not held to this.
 *
 * `invitationFingerprint` is the partner's fingerprint the invitation an
 * `exchange --invitation` run provisions from states, which that run records
 * in place of one adopted at first contact; the refusal then states it and
 * the `alcove config set` command that sets it.
 *
 * An {@link OperatorConfigError} (exit 64): the configuration and its
 * permissions are the operator's own. With `invitationFingerprint`, a
 * {@link UsageError} (exit 64), since the message quotes invitation content.
 */
export function assertPartnerFingerprintRecordable(
  signing: SigningConfig | undefined,
  configPath: string,
  invitationFingerprint?: string,
): void {
  if (signing?.mode !== "certificate") return;
  if (partnerPinIsPresent(signing.partnerFingerprint)) return;
  if (configFileWritable(configPath)) return;
  if (invitationFingerprint !== undefined) {
    const message = messageWithOperatorText`${UNRECORDABLE_INVITATION_PIN_PREAMBLE}${operatorSuppliedText(
      configPath,
    )}${UNRECORDABLE_PIN_REMEDY} Your partner's invitation states their fingerprint, ${invitationFingerprint}. 'alcove config set --partner-fingerprint=${invitationFingerprint}' sets it in a writable copy of that file, named with --config-file.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  const message = messageWithOperatorText`${UNRECORDABLE_PIN_PREAMBLE}${operatorSuppliedText(
    configPath,
  )}${UNRECORDABLE_PIN_REMEDY}`;
  throw keepOperatorSuppliedText(
    new OperatorConfigError(message.text),
    message,
  );
}

/**
 * Whether a pin can be recorded in the configuration at `configPath`: the
 * file, the one a link names where it is one, and the directory holding it
 * are writable by this run, as {@link writeConfigInPlace} needs
 * ({@link assertPartnerFingerprintRecordable}). A file not there yet needs
 * only the directory.
 */
export function configFileWritable(configPath: string): boolean {
  try {
    const target = fs.realpathSync(configPath);
    fs.accessSync(path.dirname(target), fs.constants.W_OK);
    fs.accessSync(target, fs.constants.W_OK);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  // Nothing resolves: a link naming nothing is refused, as the write refuses
  // it, and a file not there yet needs only its directory.
  if (detectFileConflicts([configPath]).length > 0) return false;
  try {
    fs.accessSync(path.dirname(configPath), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** What {@link assertPartnerFingerprintRecordable} states ahead of the path. */
const UNRECORDABLE_PIN_PREAMBLE =
  "this exchange signs receipts (signing.mode: certificate) and pins no " +
  "partner fingerprint, so its first authenticated contact records the " +
  "certificate the partner presents into ";

/** What {@link assertPartnerFingerprintRecordable} states ahead of the path
 * for a run that records the fingerprint its invitation states. */
const UNRECORDABLE_INVITATION_PIN_PREAMBLE =
  "this exchange signs receipts (signing.mode: certificate) and pins no " +
  "partner fingerprint, so this run records the one your partner's " +
  "invitation states into ";

/** What {@link assertPartnerFingerprintRecordable} states behind the path. */
const UNRECORDABLE_PIN_REMEDY =
  ". That file cannot be written: it, or the folder holding it, is not " +
  "writable by the user this run is (where the file is a link, the file it " +
  "names and that file's folder). The run " +
  `stopped before connecting. Either ${PARTNER_FINGERPRINT_REMEDIES}.`;

/**
 * Write `signing.partner_fingerprint` into an existing `alcove.yaml`, used to
 * record the pin an exchange adopted on its first authenticated contact with a
 * partner, through {@link editConfigInPlace}.
 *
 * Two refusals stand ahead of the write, both raised as a {@link UsageError}
 * before anything reaches disk. A document whose `signing.mode` is not
 * `certificate` is not one this pin belongs in. And a document that already
 * pins a partner fingerprint is never rewritten here: changing a pin is a
 * deliberate act, as changing a host-key pin is, so a value already on file is
 * left unchanged. A succession verified against the pin on file is the one
 * exception, written by {@link persistPartnerCertificateMove}.
 *
 * A read or replace this party's own filesystem refuses -- a mount that turned
 * read-only after {@link assertPartnerFingerprintRecordable} passed -- becomes
 * an {@link OperatorConfigError} naming the adopted fingerprint and the same
 * two remedies, since the run stops here and the value has to be on file
 * before the next one.
 */
export function persistPartnerFingerprint(
  configPath: string,
  fingerprint: string,
): void {
  try {
    editConfigInPlace(
      configPath,
      (doc) => recordPartnerFingerprint(configPath, doc, fingerprint),
      {
        writes: [
          ["signing", "partner_fingerprint"],
          PARTNER_PIN_CONFIRMED_WRITE,
        ],
      },
    );
  } catch (err) {
    // A UsageError (OperatorConfigError included) is already an operator-facing
    // refusal the document edit composed; anything else is the read or the
    // atomic replace, which reaches the operator only here.
    if (
      err instanceof UsageError &&
      !(err instanceof ConfigReadError) &&
      !(err instanceof ConfigWriteError)
    )
      throw err;
    const message = messageWithOperatorText`${PARTNER_PIN_UNRECORDED_PREAMBLE}${failedAt(
      configPath,
      err,
    )}, so the run stops here. The partner's fingerprint is ${fingerprint}; before the next run, either ${PARTNER_FINGERPRINT_REMEDIES}.`;
    throw keepOperatorSuppliedText(
      new OperatorConfigError(message.text),
      message,
    );
  }
}

/** What {@link persistPartnerFingerprint} states ahead of the path. */
const PARTNER_PIN_UNRECORDED_PREAMBLE =
  "the partner's signing certificate was pinned on this first contact, but " +
  "the fingerprint could not be recorded in ";

/** The edit {@link persistPartnerFingerprint} makes: `signing.partner_fingerprint`
 * set to `fingerprint`, behind its two refusals. */
function recordPartnerFingerprint(
  configPath: string,
  doc: Document,
  fingerprint: string,
): void {
  normalizeKeyPathSpelling(configPath, doc, ["signing", "mode"]);
  // Read off the parsed document, not a schema-loaded spec.
  requireScalarAt(
    configPath,
    doc,
    ["signing", "mode"],
    "certificate",
    (found) =>
      `does not sign receipts with a certificate (signing.mode is ` +
      `${found}); a partner certificate fingerprint must not be ` +
      "written to it.",
  );
  const existing = doc.getIn(["signing", "partner_fingerprint"]);
  if (existing !== undefined && existing !== null)
    throw configFileRefusal(
      configPath,
      "already pins a partner fingerprint; it was left unchanged. " +
        "To change it, accept a new invitation that states your partner's " +
        "fingerprint, or edit signing.partner_fingerprint by hand.",
    );
  // setIn creates the signing path node if absent; for a certificate-mode
  // config loaded by the exchange command it already exists. A `signing`
  // that is a scalar or sequence, not a mapping, makes setIn throw a YAML
  // error, reported here as a UsageError rather than an opaque library
  // stack trace.
  try {
    doc.setIn(["signing", "partner_fingerprint"], fingerprint);
    markPartnerPinConfirmed(configPath, doc);
  } catch (err) {
    throw configFileRefusal(
      configPath,
      "could not be updated to record the partner certificate " +
        `fingerprint (${err instanceof Error ? err.message : String(err)}); ` +
        "signing must be a mapping.",
    );
  }
}

const PARTNER_PIN_WRITE: readonly string[] = ["signing", "partner_fingerprint"];
const PARTNER_PREDECESSOR_WRITE: readonly string[] = [
  "signing",
  "partner_predecessor",
];

/** `signing.partner_fingerprint_confirmed`, which only an acceptance adds to
 * a file and which marks the file as the accepting side's whatever its value
 * (`runsAcceptingSide`, invitationProvisioning.ts). */
export const PARTNER_PIN_CONFIRMED_WRITE: readonly string[] = [
  "signing",
  "partner_fingerprint_confirmed",
];

/** Set {@link PARTNER_PIN_CONFIRMED_WRITE} in `doc` to `true` where the file
 * holds it, in any spelling, and add it nowhere. */
function markPartnerPinConfirmed(configPath: string, doc: Document): void {
  normalizeKeyPathSpelling(configPath, doc, PARTNER_PIN_CONFIRMED_WRITE);
  if (doc.hasIn(PARTNER_PIN_CONFIRMED_WRITE))
    doc.setIn(PARTNER_PIN_CONFIRMED_WRITE, true);
}

/**
 * Record that a run's certificate check passed against the pin on file,
 * `fingerprint`, which no run had confirmed: `signing.partner_fingerprint_confirmed`
 * is set to `true`. A compare-and-set, as
 * {@link persistPartnerCertificateMove} is: the write is made only where the
 * file, read at the write, still pins `fingerprint` under `signing.mode:
 * certificate` and marks it unconfirmed. Nothing throws: a file that cannot be
 * written keeps the pin unconfirmed, and the run goes on.
 *
 * @returns whether it wrote.
 */
export function persistPartnerPinConfirmed(
  configPath: string,
  fingerprint: string,
): boolean {
  let confirms = false;
  try {
    const serialized = editConfigInPlace(
      configPath,
      (doc) => {
        normalizeKeyPathSpelling(configPath, doc, ["signing", "mode"]);
        confirms =
          resolvedValueAt(doc, ["signing", "mode"]) === "certificate" &&
          resolvedValueAt(doc, PARTNER_PIN_WRITE) === fingerprint &&
          resolvedValueAt(doc, PARTNER_PIN_CONFIRMED_WRITE) === false;
        if (confirms) markPartnerPinConfirmed(configPath, doc);
      },
      { writes: [PARTNER_PIN_CONFIRMED_WRITE], write: false },
    );
    if (confirms) writeConfigInPlace(configPath, serialized);
  } catch {
    return false;
  }
  return confirms;
}

/**
 * What {@link persistPartnerCertificateMove} did: recorded the move, with the
 * replaced fingerprint its write dropped where the file kept a different one,
 * or recorded nothing, because the file no longer pinned the predecessor or
 * could not be read or written.
 */
export type PartnerCertificateMoveWrite =
  | { recorded: true; dropped?: string }
  | { recorded: false; reason: "pinChanged" | "writeFailed" };

/** Thrown inside the edit where the file no longer pins the predecessor. */
class PinNoLongerPredecessor extends Error {}

/**
 * Record a pin a verified succession moved (docs/spec/SIGNED_RECEIPT.md,
 * "Where the moved pin is recorded"): `signing.partner_fingerprint` set to
 * `move.successor` and `signing.partner_predecessor` to `move.predecessor`
 * with `replacedOn`, in one write through {@link editConfigInPlace}.
 *
 * A compare-and-set: the write is made only where the file, read at the
 * write, pins `move.predecessor` under `signing.mode: certificate`, so a pin
 * changed during the run is not overwritten. Nothing throws: every failure
 * writes nothing and is answered, since the statement has authenticated the
 * successor and the run goes on with it.
 */
export function persistPartnerCertificateMove(
  configPath: string,
  move: { predecessor: string; successor: string },
  replacedOn: string,
): PartnerCertificateMoveWrite {
  let dropped: string | undefined;
  try {
    editConfigInPlace(
      configPath,
      (doc) => {
        normalizeKeyPathSpelling(configPath, doc, ["signing", "mode"]);
        if (
          resolvedValueAt(doc, ["signing", "mode"]) !== "certificate" ||
          resolvedValueAt(doc, PARTNER_PIN_WRITE) !== move.predecessor
        )
          throw new PinNoLongerPredecessor();
        const kept = resolvedValueAt(doc, [
          ...PARTNER_PREDECESSOR_WRITE,
          "fingerprint",
        ]);
        if (
          typeof kept === "string" &&
          FINGERPRINT_REGEX.test(kept) &&
          kept !== move.predecessor
        )
          dropped = kept;
        doc.setIn(PARTNER_PIN_WRITE, move.successor);
        markPartnerPinConfirmed(configPath, doc);
        doc.setIn(
          PARTNER_PREDECESSOR_WRITE,
          doc.createNode({
            fingerprint: move.predecessor,
            replaced_on: replacedOn,
          }),
        );
      },
      {
        writes: [
          PARTNER_PIN_WRITE,
          PARTNER_PREDECESSOR_WRITE,
          PARTNER_PIN_CONFIRMED_WRITE,
        ],
      },
    );
  } catch (err) {
    return {
      recorded: false,
      reason:
        err instanceof PinNoLongerPredecessor ? "pinChanged" : "writeFailed",
    };
  }
  return dropped === undefined
    ? { recorded: true }
    : { recorded: true, dropped };
}

/**
 * Write `linkage_terms.payload.receive` into an existing `alcove.yaml`: the
 * payload columns a run whose terms left the list unset took from the
 * partner's declared send set, which the next run holds the partner to, through
 * {@link editConfigInPlace}, removing the note that stated the list unset.
 *
 * A document that already states the list, or holds no `linkage_terms`
 * mapping, is refused and left unchanged. Any failure stops the run before a
 * linkage key or payload row moves, so the refusal says so and how to state
 * the list by hand.
 *
 * @throws {OperatorConfigError} when the list cannot be written.
 */
export function persistFilledPayloadReceive(
  configPath: string,
  columns: readonly string[],
): void {
  const field = ["linkage_terms", "payload", "receive"];
  try {
    editConfigInPlace(
      configPath,
      (doc) => {
        if (!isMap(doc.get("linkage_terms", true)))
          throw configFileRefusal(
            configPath,
            "holds no linkage_terms mapping.",
          );
        const existing = doc.getIn(field);
        if (existing !== undefined && existing !== null)
          throw configFileRefusal(
            configPath,
            "already states linkage_terms.payload.receive; it was left " +
              "unchanged.",
          );
        doc.setIn(field, doc.createNode(columns.map((name) => ({ name }))));
        removeUnsetPayloadReceiveNote(doc);
      },
      { writes: [field] },
    );
  } catch (err) {
    const message = messageWithOperatorText`the payload columns your partner declares it sends could not be recorded as linkage_terms.payload.receive in ${failedAt(
      configPath,
      err,
    )}, so the run stopped before any data moved. Make the file writable and run again, or list the columns you expect under linkage_terms.payload.receive yourself.`;
    throw keepOperatorSuppliedText(
      new OperatorConfigError(message.text),
      message,
    );
  }
}

/**
 * What `alcove update` states when {@link persistStatedPayloadSend} refuses
 * its write for a YAML anchor, alias, or merge key: the write is part of
 * making the update.
 */
export const TERMS_UPDATE_PAYLOAD_SEND_ANCHOR_REFUSAL =
  "the terms update, which writes the columns your metadata discloses " +
  `there, was not made. ${ANCHOR_REMEDY}`;

/**
 * Write `linkage_terms.payload.send` into an existing `alcove.yaml`: the
 * columns an invitation or terms update minted from the configuration states
 * this party sends, from its `metadata`, where the terms left the list unset
 * or named other columns, through {@link editConfigInPlace}. A write refused
 * for a YAML anchor, alias, or merge key ends with `anchorRefusal`.
 *
 * @throws when the file cannot be read, parsed, or written, or holds no
 *   `linkage_terms` mapping.
 */
export function persistStatedPayloadSend(
  configPath: string,
  send: NonNullable<Payload["send"]>,
  anchorRefusal?: string,
): void {
  const field = ["linkage_terms", "payload", "send"];
  editConfigInPlace(
    configPath,
    (doc) => {
      if (!isMap(doc.get("linkage_terms", true)))
        throw configFileRefusal(configPath, "holds no linkage_terms mapping.");
      doc.setIn(
        field,
        doc.createNode(send.map((column) => snakeizeKeys(column))),
      );
    },
    { writes: [field], ...(anchorRefusal !== undefined && { anchorRefusal }) },
  );
}

/**
 * The warning an invitation or terms update minted from the configuration at
 * `configPath` logs before {@link persistStatedPayloadSend} replaces a present
 * `linkage_terms.payload.send` that named other columns than the metadata
 * sends.
 */
export function replacedPayloadSendWarning(
  configPath: string,
  document: "invitation" | "terms update",
): string {
  const shownConfig = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(configPath),
  );
  return (
    `linkage_terms.payload.send in ${shownConfig} named other columns than ` +
    `its metadata sends. The ${document} states the columns the metadata ` +
    `sends, and payload.send in ${shownConfig} is rewritten to match. To ` +
    `send other columns, change is_payload or role in the metadata block of ` +
    `${shownConfig} and generate the ${document} again.`
  );
}

/**
 * Write or overwrite the top-level `expected_partner_deduplicate` in an
 * existing `alcove.yaml`: the consent commitment to the `deduplicate` the
 * accepted invitation declared for the inviting party's own side, which a
 * later `alcove exchange` holds the partner's presented value to
 * ({@link assertPresentedDeduplicateMatchesInvitation} in core), refusing a
 * contradiction before any key or payload moves.
 *
 * Written by both accept-reuse paths (offline, and the online hook's reuse
 * branch), through {@link editConfigInPlace}.
 *
 * Takes a plain `boolean`: `deduplicate` is mandatory on the linkage-terms
 * schema, so an acceptance always has a declaration to record and there is
 * no removal to express.
 */
export function persistExpectedPartnerDeduplicate(
  configPath: string,
  declared: boolean,
): void {
  const field = ["expected_partner_deduplicate"];
  editConfigInPlace(configPath, (doc) => doc.setIn(field, declared), {
    writes: [field],
  });
}

/**
 * What {@link persistInvitationRelay} did to a kept configuration's
 * `connection.invitation_relay`.
 */
export type InvitationRelayRefresh = "set" | "removed" | "absent" | "notWebrtc";

/** The key path {@link persistInvitationRelay} writes. */
const INVITATION_RELAY_WRITE: readonly string[] = [
  "connection",
  "invitation_relay",
];

/**
 * Write, overwrite, or remove `connection.invitation_relay` in an existing
 * `alcove.yaml` from the invitation an acceptance has just consented to,
 * leaving every other key of the connection block untouched. The field is
 * invitation-derived rather than the operator's own, so an acceptance that
 * keeps the configuration refreshes it: a relay a prior invitation named must
 * not stay in force after the operator was shown this invitation's.
 *
 * `relay === undefined` removes the field. A connection block whose channel
 * is not webrtc holds no relay and is left as it is, whatever anchors the file
 * uses, and so is one with no relay in the file when `relay` is undefined,
 * since nothing is written. Where a write happens, on a webrtc channel read
 * resolved, a YAML anchor, alias, or merge key on the field's path is refused
 * ({@link refuseAnchoredWrite}). Edited through {@link editConfigInPlace}, and
 * written only when the field changed.
 */
export function persistInvitationRelay(
  configPath: string,
  relay: RelayLocator | undefined,
): InvitationRelayRefresh {
  // Widened by the assertion: the edit callback assigns it, which control-flow
  // narrowing does not follow.
  let outcome = "notWebrtc" as InvitationRelayRefresh;
  const field = INVITATION_RELAY_WRITE;
  const serialized = editConfigInPlace(
    configPath,
    (doc, source) => {
      normalizeKeyPathSpelling(configPath, doc, ["connection", "channel"]);
      if (resolvedValueAt(doc, ["connection", "channel"]) !== "webrtc") return;
      if (relay === undefined && resolvedValueAt(doc, field) === undefined) {
        outcome = "absent";
        return;
      }
      refuseAnchoredWrite(configPath, doc, source, field);
      if (relay === undefined) {
        outcome = doc.hasIn(field) ? "removed" : "absent";
        doc.deleteIn(field);
        return;
      }
      outcome = "set";
      doc.setIn(
        field,
        doc.createNode({
          ...(relay.turn !== undefined ? { turn: relay.turn } : {}),
          ...(relay.stun !== undefined ? { stun: relay.stun } : {}),
          ...(relay.websocket !== undefined
            ? { websocket: relay.websocket }
            : {}),
          ...(relay.websocketExchangeId !== undefined
            ? { websocket_exchange_id: relay.websocketExchangeId }
            : {}),
          ...(relay.registrar !== undefined
            ? { registrar: relay.registrar }
            : {}),
        }),
      );
    },
    { writes: [], write: false },
  );
  if (outcome === "set" || outcome === "removed")
    writeConfigInPlace(configPath, serialized);
  return outcome;
}

/**
 * The key paths {@link persistInvitationRelay} will write in the file at
 * `configPath` for `relay`: the relay's where the connection's channel, read
 * resolved, is webrtc and either `relay` is defined or the file holds a relay
 * to remove, and none otherwise, for an acceptance that checks every write it
 * makes before the first.
 */
export function invitationRelayWrites(
  configPath: string,
  relay: RelayLocator | undefined,
): string[][] {
  let writesRelay = false as boolean;
  editConfigInPlace(
    configPath,
    (doc) => {
      normalizeKeyPathSpelling(configPath, doc, ["connection", "channel"]);
      writesRelay =
        resolvedValueAt(doc, ["connection", "channel"]) === "webrtc" &&
        (relay !== undefined ||
          resolvedValueAt(doc, INVITATION_RELAY_WRITE) !== undefined);
    },
    { writes: [], write: false },
  );
  return writesRelay ? [[...INVITATION_RELAY_WRITE]] : [];
}
