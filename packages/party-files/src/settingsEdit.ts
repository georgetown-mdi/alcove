import { isDeepStrictEqual } from "node:util";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  parseExchangeSpec,
  safeParseExchangeSpec,
} from "@alcove/exchange-file/exchangeSpec";
import {
  keyStoreLocation,
  safeParseKeyStoreConfig,
} from "@alcove/exchange-file/keyStore";
import { settingForms } from "@alcove/exchange-file/settingKinds";
import type { KeyStoreConfig } from "@alcove/exchange-file/keyStore";
import {
  type UnusableSetting,
  unusableSettings,
  unusableSettingsError,
} from "@alcove/exchange-file/unusableSettings";
import { camelizeKey, snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import {
  messageWithoutValue,
  repeatsValue,
} from "@alcove/document-schema/quotedValue";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";

import { isCollection, isMap } from "yaml";
import type { Document } from "yaml";

import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import {
  warnOfNonPortableSavedPaths,
  type NonPortableSavedPath,
  type SavedPathWarningOptions,
  type SavedPathProblem,
} from "./configFilePaths.ts";
import { takeInjectedAuth } from "./configAsWritten.ts";
import {
  describeConfigSchemaError,
  readConfigDocument,
  schemaIssueLocation,
  type SchemaIssue,
} from "./configDocument.ts";
import {
  configFileLabel,
  configFileRefusal,
  editConfigInPlace,
  normalizeKeyPathSpelling,
  refuseAnchoredWrite,
  resolvedValueAt,
  writeConfigInPlace,
  type RemovedSpelling,
} from "./configInPlaceEdit.ts";
import { CONFIG_SET_WORDS } from "./editWords.ts";
import { foldersNotSet } from "./sharedFolderSettings.ts";
import { applyTurnEntriesEdit } from "./turnEntriesEdit.ts";
import type { TurnEntriesEdit } from "./turnEntriesEdit.ts";

/** A value one setting takes in `alcove.yaml`: a scalar, or a list of strings. */
export type SettingValue = string | number | boolean | readonly string[];

/**
 * One setting {@link persistOwnSettings} writes: `value` at `keyPath`, the
 * path as the file spells it in snake_case, or the key removed where `value`
 * is `undefined`.
 */
export interface SettingEdit {
  keyPath: readonly string[];
  /** The name a refusal of this edit gives the setting: the flag or key asked for. */
  label: string;
  value: SettingValue | undefined;
  /**
   * Whether a value the file states names what `value` names, in another
   * spelling: such a value is kept as written, and the edit changes nothing.
   */
  namesStatedValue?: (stated: unknown) => boolean;
  /**
   * Why `value`, a local path, is not found once the configuration's folder
   * moves, which is warned of once the file is written.
   */
  savedPathProblem?: SavedPathProblem;
}

/** A setting {@link persistOwnSettings} changed, with its values either side. */
export interface SettingChange {
  keyPath: readonly string[];
  /** `undefined` where the file did not state the setting, and `null` where
   * the key removed had no value. */
  before: unknown;
  /** `undefined` where the setting was removed. */
  after: SettingValue | undefined;
  /** Where `keyPath` was removed as a second spelling of a setting the file
   * keeps, that setting's path. */
  spellingOf?: readonly string[];
}

/** The terms blocks an edit replaces whole, as `alcove.yaml` spells them, and
 * the key each loads as. */
const TERMS_BLOCK_SPEC_KEYS = {
  linkage_terms: "linkageTerms",
  metadata: "metadata",
  standardization: "standardization",
} as const satisfies Record<string, keyof ExchangeSpec>;

/** A terms block an edit replaces whole. */
export type TermsBlockName = keyof typeof TERMS_BLOCK_SPEC_KEYS;

const TERMS_BLOCK_NAMES = Object.keys(
  TERMS_BLOCK_SPEC_KEYS,
) as ReadonlyArray<TermsBlockName>;

/**
 * The terms blocks an edit gives, as `alcove.yaml` spells them: a value
 * replaces the file's block, and `null` removes it.
 */
export type TermsBlocks = Partial<Record<TermsBlockName, unknown>>;

/** A block {@link persistOwnSettings} replaced or removed. */
export interface TermsBlockChange {
  name: TermsBlockName;
  removed: boolean;
}

/**
 * The blocks of `blocks` that differ from what `loaded` holds once loaded as
 * `alcove exchange` loads them, so a block stating what the file already
 * does is left with its own lines and comments. Where the file with every
 * block written would not load, each block counts as changed and the load
 * after the edit refuses the write.
 */
function changedTermsBlocks(
  raw: unknown,
  loaded: ExchangeSpec,
  blocks: TermsBlocks,
): ReadonlyArray<TermsBlockName> {
  const given = TERMS_BLOCK_NAMES.filter((name) => Object.hasOwn(blocks, name));
  const merged: Record<string, unknown> = { ...(raw as object) };
  for (const name of given) {
    for (const key of Object.keys(merged))
      if (snakeizeKey(key) === name) delete merged[key];
    if (blocks[name] !== null) merged[name] = blocks[name];
  }
  let candidate: ExchangeSpec;
  try {
    candidate = parseExchangeSpec(merged);
  } catch {
    return given;
  }
  return given.filter(
    (name) =>
      !isDeepStrictEqual(
        candidate[TERMS_BLOCK_SPEC_KEYS[name]],
        loaded[TERMS_BLOCK_SPEC_KEYS[name]],
      ),
  );
}

/**
 * What a file stated before an edit of the settings that the edit's checks and
 * warnings compare, each read from its own block, so that no other fault in the
 * file makes it look absent.
 */
export interface SettingsBefore {
  /** The channel as the file wrote it, which may be none Alcove has. */
  channel?: string;
  /** Each `signing.identity_file` stated: two where the file states it in two
   * spellings. */
  identityFiles: readonly string[];
  /** Where each `key_store` block stated keeps the secret, by
   * {@link keyStoreLocation}, and `undefined` for one that does not say. */
  keyStores: ReadonlyArray<string | undefined>;
}

/** What {@link persistOwnSettings} changed, and the file either side of it. */
export interface OwnSettingsWrite {
  changes: SettingChange[];
  blockChanges: TermsBlockChange[];
  before: SettingsBefore;
  spec: ExchangeSpec;
  /** Each setting no run can use that the file still holds, by
   * {@link settingsLeftUnusable}: its name, what is wrong and the form it takes.
   * Unescaped. */
  unusable: string[];
  /** The `authentication` settings the file states and a run ignores, as
   * {@link takeInjectedAuth} names them. Their values are left out: one may be
   * the shared secret. */
  ignoredAuthentication: Array<{ key: string; written: string }>;
}

const RETAIN_FILES = ["connection", "options", "retain_files"];
const RETAIN_MODE_IMPLIED = [
  ["connection", "options", "lockless_rendezvous"],
  ["connection", "options", "timestamp_in_filename"],
] as const;

/**
 * Change settings in the existing configuration at `configPath` in place,
 * through {@link editConfigInPlace}: lines it does not change keep their
 * bytes and comments, and a value equal to the file's is left as written.
 *
 * The file is read first, and `editsFor` is given what it stated, so a caller
 * can refuse a setting the file's channel does not take. A shared secret or
 * expiry a run ignores is left as written, whatever its form. The edited
 * document is loaded through the schema `alcove exchange` loads it with before
 * anything is written; a document that would not load is refused
 * ({@link editedFileRefusal}) and the file is left unchanged. With
 * `options.refuseUnusable`, so is one that {@link settingsLeftUnusable} refuses;
 * an acceptance leaves the option out, having judged the file under its flags.
 * So an edit of settings can repair a file that does not load; `blocks` and
 * `options.turn` need one that does. Setting
 * `connection.options.retain_files` to true also sets the two options it
 * needs to true where the file leaves them absent or false (as `alcove init`
 * writes them) and the edits do not name them. An edit whose key
 * path meets a YAML anchor, alias, or merge key is refused
 * ({@link refuseAnchoredWrite}): `setIn` changes an anchored scalar in place,
 * so every alias of it would follow. Each of `blocks` replaces the file's
 * block whole, or removes it where `null`, only where the two differ once
 * loaded ({@link changedTermsBlocks}). A second spelling of a key along an
 * edit's path is removed, which is a change. `options.turn` changes the entries of
 * `connection.turn` one by one ({@link applyTurnEntriesEdit}). Nothing is written where nothing
 * changed; otherwise the write is {@link writeConfigInPlace}'s. A saved path
 * that is not portable is warned of through `options.log`, the `config` logger
 * unless given. With `options.write` false, every check runs and what would
 * change is returned, and nothing is written.
 *
 * @throws {UsageError} for a file that cannot be read, a refused edit, or an
 *   edited document that would not load.
 */
export function persistOwnSettings(
  configPath: string,
  editsFor: (before: SettingsBefore) => readonly SettingEdit[],
  blocks: TermsBlocks = {},
  options: SavedPathWarningOptions & {
    write?: boolean;
    refuseUnusable?: boolean;
    turn?: TurnEntriesEdit;
  } = {},
): OwnSettingsWrite {
  const words = options.words ?? CONFIG_SET_WORDS;
  const anchorRefusal = `${words.editor} does not change it. Edit that line by hand.`;
  const raw = readConfigDocument(configPath, { whenMissing: "refuse" });
  const ignoredAuthentication = takeInjectedAuth(raw).map(
    ({ key, written }) => ({ key, written }),
  );
  const read = safeParseExchangeSpec(raw);
  const loaded = read.success ? read.data : undefined;
  if (
    !read.success &&
    (!isMapping(raw) ||
      Object.keys(blocks).length > 0 ||
      options.turn !== undefined)
  )
    throw configFileRefusal(
      configPath,
      `does not load (${describeConfigSchemaError(read.error)}). Fix it in ` +
        `the file, then ${words.again}.`,
    );
  const before = settingsBefore(raw);
  const edits = editsFor(before);
  const changedBlocks =
    loaded === undefined ? [] : changedTermsBlocks(raw, loaded, blocks);
  let changes: SettingChange[] = [];
  let blockChanges: TermsBlockChange[] = [];
  let nonPortable: NonPortableSavedPath[] = [];
  const serialized = editConfigInPlace(
    configPath,
    (doc, source) => {
      changes = [];
      blockChanges = [];
      nonPortable = [];
      for (const name of changedBlocks) {
        const value = blocks[name];
        refuseAnchoredWrite(configPath, doc, source, [name], anchorRefusal);
        if (value === null) {
          if (!doc.has(name)) continue;
          doc.delete(name);
        } else {
          doc.set(
            name,
            doc.createNode(value, { aliasDuplicateObjects: false }),
          );
        }
        blockChanges.push({ name, removed: value === null });
      }
      for (const edit of edits) {
        const made = applyEdit(configPath, doc, source, edit, anchorRefusal);
        changes.push(...made.removed);
        if (made.change === undefined) continue;
        changes.push(made.change);
        if (edit.savedPathProblem !== undefined && edit.value !== undefined)
          nonPortable.push({
            setting: edit.keyPath.join("."),
            saved: [edit.value].flat().join(", "),
            problem: edit.savedPathProblem,
          });
      }
      if (options.turn !== undefined) {
        const connection = loaded?.connection;
        const change = applyTurnEntriesEdit(
          configPath,
          doc,
          source,
          connection?.channel === "webrtc" ? (connection.turn ?? []) : [],
          options.turn,
          anchorRefusal,
        );
        if (change !== undefined) changes.push(change);
      }
      const setsRetain = edits.some(
        (edit) => samePath(edit.keyPath, RETAIN_FILES) && edit.value === true,
      );
      if (setsRetain)
        for (const keyPath of RETAIN_MODE_IMPLIED) {
          changes.push(
            ...normalizeKeyPathSpelling(
              configPath,
              doc,
              source,
              keyPath,
              anchorRefusal,
            ).map(removedSpellingChange),
          );
          const stated = resolvedValueAt(doc, keyPath);
          if (stated !== undefined && stated !== false) continue;
          if (edits.some((edit) => samePath(edit.keyPath, keyPath))) continue;
          const { change } = applyEdit(
            configPath,
            doc,
            source,
            { keyPath, label: keyPath.join("."), value: true },
            anchorRefusal,
          );
          if (change !== undefined) changes.push(change);
        }
    },
    // Each edit is checked where applyEdit makes it, in the order given.
    { writes: [], write: false, keepBelowEmpty: true },
  );
  const unusableIn = (after: ExchangeSpec, document: unknown): string[] =>
    options.refuseUnusable === true
      ? settingsLeftUnusable({
          configPath,
          before:
            loaded &&
            unusableSettings(loaded, {
              document: raw,
              usernameMayBeAbsent: true,
            }),
          left: unusableSettings(after, {
            document,
            usernameMayBeAbsent: true,
          }),
          edited: edits.map(({ keyPath }) => keyPath),
          again: words.again,
        })
      : [];
  const changed = changes.length > 0 || blockChanges.length > 0;
  if (loaded !== undefined && !changed)
    return {
      changes,
      blockChanges,
      before,
      spec: loaded,
      unusable: unusableIn(loaded, raw),
      ignoredAuthentication,
    };
  const document = parseSensitiveYaml(serialized, configFileLabel(configPath));
  takeInjectedAuth(document);
  const edited = safeParseExchangeSpec(document);
  if (!edited.success)
    throw editedFileRefusal({
      configPath,
      before: raw,
      document,
      issues: edited.error.issues,
      edits,
      loadedBefore: loaded !== undefined,
      again: words.again,
    });
  const spec = edited.data;
  const unusable = unusableIn(spec, document);
  if (changed && options.write !== false) {
    writeConfigInPlace(configPath, serialized, words.again);
    warnOfNonPortableSavedPaths(configPath, nonPortable, options);
  }
  return {
    changes,
    blockChanges,
    before,
    spec,
    unusable,
    ignoredAuthentication,
  };
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Each value `block` states at `key`, its camelCase name: two where the file
 * spells the key in two ways. */
function valuesStated(block: unknown, key: string): unknown[] {
  if (!isMapping(block)) return [];
  return Object.entries(block).flatMap(([written, value]) =>
    camelizeKey(written) === key && value !== null ? [value] : [],
  );
}

/** Where the `key_store` block `block` keeps the secret, whatever else in it is
 * wrong; `undefined` where it does not say. */
function keyStoreNamedBy(block: unknown): string | undefined {
  if (!isMapping(block)) return undefined;
  const { backend, address, path, mount } = block;
  const named = safeParseKeyStoreConfig({
    backend,
    address,
    path,
    mount,
    // Stands in for the block's own, which does not name the secret.
    auth: { method: "kubernetes", role: "unread" },
  });
  return named.success ? keyStoreLocation(named.data) : undefined;
}

/** The {@link SettingsBefore} of the document `raw`. */
function settingsBefore(raw: unknown): SettingsBefore {
  const statedIn = (block: string, key: string): unknown[] =>
    valuesStated(raw, block).flatMap((each) => valuesStated(each, key));
  const channel = statedIn("connection", "channel").at(0);
  return {
    channel: typeof channel === "string" ? channel : undefined,
    identityFiles: statedIn("signing", "identityFile").map((file) =>
      typeof file === "string" ? file : JSON.stringify(file),
    ),
    keyStores: valuesStated(raw, "keyStore").map(keyStoreNamedBy),
  };
}

/** Each place of `before` other than the one `after` names. A block that did not
 * say its place is left out: no run read from it. */
export function keyStoresLeft(
  before: SettingsBefore["keyStores"],
  after: KeyStoreConfig | undefined,
): string[] {
  const inUse = after && keyStoreLocation(after);
  return [...new Set(before)].filter(
    (location) => location !== undefined && location !== inUse,
  ) as string[];
}

/** Whether an edit leaves the secret in no place that `after` does not name,
 * and gives no key store to a file that stated none. */
export function keepsKeyStore(
  before: SettingsBefore["keyStores"],
  after: KeyStoreConfig | undefined,
): boolean {
  return (
    keyStoresLeft(before, after).length === 0 &&
    (after === undefined || before.length > 0)
  );
}

/** Whether `edit` gives one of the fixed words its setting takes, such as a
 * channel, which is no secret and no person's text. */
function givesFixedChoice({ keyPath, value }: SettingEdit): boolean {
  return (
    typeof value === "string" &&
    settingForms(keyPath).some(({ values }) => values?.includes(value))
  );
}

/** Whether `text` repeats a value `edits` give, other than a fixed choice of
 * its setting. */
function repeatsGivenValue(
  text: string,
  edits: readonly SettingEdit[],
): boolean {
  return edits.some(
    (each) => repeatsValue(text, each.value) && !givesFixedChoice(each),
  );
}

/** The path of `issue` as the file spells it in snake_case. */
function issuePathWritten({ path = [] }: SchemaIssue): string[] {
  return path.map((key) => snakeizeKey(String(key)));
}

/**
 * `issue`, worded without a value `edits` give, which may be a secret pasted by
 * mistake. A schema message that says it holds a value gives its other form; any
 * other that repeats one is replaced, wherever its path is, unless the value is
 * a fixed choice of its setting. A mapping in a given list can be named by its
 * own keys, so an issue there is replaced whole.
 */
function withoutGivenValue(
  issue: SchemaIssue,
  edits: readonly SettingEdit[],
): SchemaIssue {
  const at = issuePathWritten(issue);
  const edit = edits.find(
    ({ keyPath, value }) =>
      value !== undefined && samePath(keyPath, at.slice(0, keyPath.length)),
  );
  if (
    Array.isArray(edit?.value) &&
    edit.value.some((entry) => typeof entry === "object")
  )
    return {
      path: edit.keyPath,
      message: "every entry of this list must be text",
    };
  const message = messageWithoutValue(issue);
  const worded = message === undefined ? issue : { ...issue, message };
  const { reason } = schemaIssueLocation(worded, "camelized");
  if (!repeatsGivenValue(reason, edits)) return worded;
  return {
    path: issue.path,
    message:
      edit === undefined
        ? "the reason repeats a value you gave, so it is not shown"
        : "the value you gave is not one this setting takes",
  };
}

/**
 * The refusal of an edit whose `document` would not load, for `issues`. A
 * shared folder the file had not set (`before`) and the edit leaves so is
 * refused as a run refuses it ({@link foldersNotSet}). Otherwise, where the
 * file loaded before the edit, the edit made every issue. Where it did not, the
 * edit made those at the settings it gives or removes, which come first, and
 * the rest are stated without saying what made them: a problem the schema
 * reports only once another is corrected was in the file all along.
 */
function editedFileRefusal(params: {
  configPath: string;
  before: unknown;
  document: unknown;
  issues: readonly SchemaIssue[];
  edits: readonly SettingEdit[];
  loadedBefore: boolean;
  again: string;
}): Error {
  const { configPath, before, document, issues, edits, loadedBefore, again } =
    params;
  const atAnEdit = (issue: SchemaIssue): boolean => {
    const at = issuePathWritten(issue);
    return edits.some(({ keyPath }) =>
      samePath(keyPath, at.slice(0, keyPath.length)),
    );
  };
  const inWords = (found: readonly SchemaIssue[]): string =>
    describeConfigSchemaError({
      issues: found.map((issue) => withoutGivenValue(issue, edits)),
    });
  const unchanged = "was left unchanged: with these settings it";
  const folders = foldersNotSet(configPath, document, issues, {
    before,
    gave: (setting, value) =>
      edits.some(
        (edit) =>
          edit.value !== undefined && edit.keyPath.join(".") === setting,
      ) || repeatsGivenValue(String(value), edits),
  });
  if (folders !== undefined) {
    const { fault, others, commands } = folders;
    const other =
      others.length === 0
        ? ""
        : ` There is another problem (${inWords(others)}). Correct that too, ` +
          `then ${again}.`;
    return withCommandsToCopy(
      configFileRefusal(configPath, `${unchanged} ${fault}${other}`),
      commands,
    );
  }
  const made = loadedBefore ? issues : issues.filter(atAnEdit);
  const rest = issues.filter((issue) => !made.includes(issue));
  if (rest.length === 0)
    return configFileRefusal(
      configPath,
      `${unchanged} would not load (${inWords(made)}).`,
    );
  if (made.length === 0)
    return configFileRefusal(
      configPath,
      `${unchanged} still would not load (${inWords(rest)}). Correct that in ` +
        `the same change or in the file, then ${again}.`,
    );
  return configFileRefusal(
    configPath,
    `${unchanged} would not load (${inWords(made)}). There is another ` +
      `problem (${inWords(rest)}). Correct both, then ${again}.`,
  );
}

/** Whether `alcove config set` cannot change the setting at `path`: a cleaning
 * step or output, one entry of the relay list, or a provider option. */
function configSetCannotChange({ path }: UnusableSetting): boolean {
  return (
    path[0] === "standardization" ||
    path[1] === "turn" ||
    path[1] === "providerOptions"
  );
}

/** The path of `setting` as the file spells it in snake_case. */
function writtenPath({ path }: UnusableSetting): string[] {
  return path.map((key) => snakeizeKey(String(key)));
}

/** Whether one of two paths is the other, or a setting under it. */
function pathsOverlap(a: readonly string[], b: readonly string[]): boolean {
  const shared = Math.min(a.length, b.length);
  return samePath(a.slice(0, shared), b.slice(0, shared));
}

/**
 * The settings no run can use that an edit leaves in the file, `left`, each in
 * words. The edit is refused, naming each of them that `alcove config set` can
 * change and that is either at a path of `edited`, even where the file held the
 * same value, or not among those unusable `before` the edit. So each of several
 * is corrected in an edit of its own. `before` is `undefined` for a file that
 * did not load, where only the settings at a path of `edited` are refused.
 */
function settingsLeftUnusable(params: {
  configPath: string;
  before: readonly UnusableSetting[] | undefined;
  left: readonly UnusableSetting[];
  edited: ReadonlyArray<readonly string[]>;
  again: string;
}): string[] {
  const { configPath, before, left, edited, again } = params;
  const inWords = (setting: UnusableSetting) =>
    `${describeConfigSchemaError(unusableSettingsError([setting]))}.`;
  const refused = left.filter((setting) => {
    if (configSetCannotChange(setting)) return false;
    const at = writtenPath(setting);
    return (
      edited.some((keyPath) => pathsOverlap(keyPath, at)) ||
      (before !== undefined &&
        !before.some((held) => samePath(writtenPath(held), at)))
    );
  });
  if (refused.length === 0) return left.map(inWords);
  // The names come first: a long refusal is cut at its end when shown.
  // An entry's place is left out: `alcove config set` takes the list whole.
  const names = new Set(
    refused.map(({ path }) =>
      path
        .filter((key) => typeof key !== "number")
        .map((key) => snakeizeKey(String(key)))
        .join("."),
    ),
  );
  throw configFileRefusal(
    configPath,
    "was left unchanged: no run could use it with these settings. Correct " +
      `${[...names].join(", ")}${names.size > 1 ? " together" : ""}` +
      `, then ${again}. ${refused.map(inWords).join(" ")}`,
  );
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((segment, i) => segment === b[i]);
}

function removedSpellingChange({
  written,
  setting,
  value,
}: RemovedSpelling): SettingChange {
  return {
    keyPath: written,
    before: value,
    after: undefined,
    spellingOf: setting,
  };
}

/** Make `edit`, returning what it changed and each second spelling removed on
 * the way to its setting. */
function applyEdit(
  configPath: string,
  doc: Document,
  source: string,
  edit: SettingEdit,
  anchorRefusal: string,
): { change?: SettingChange; removed: SettingChange[] } {
  const { keyPath, value } = edit;
  const removed = refuseAnchoredWrite(
    configPath,
    doc,
    source,
    edit,
    anchorRefusal,
  ).map(removedSpellingChange);
  const node: unknown = doc.getIn(keyPath);
  const before: unknown = isCollection(node) ? node.toJSON() : node;
  const stated = before !== undefined && before !== null;
  const unchanged =
    value === undefined
      ? !doc.hasIn(keyPath)
      : isDeepStrictEqual(before, value);
  if (unchanged) return { removed };
  if (stated && edit.namesStatedValue?.(before) === true) return { removed };
  try {
    if (value === undefined) {
      doc.deleteIn(keyPath);
      removeEmptiedParents(doc, keyPath);
    } else {
      doc.setIn(
        keyPath,
        Array.isArray(value) ? doc.createNode([...value]) : value,
      );
    }
  } catch (err) {
    throw configFileRefusal(
      configPath,
      `could not be changed at ${keyPath.join(".")} ` +
        `(${err instanceof Error ? err.message : String(err)}); ` +
        `${keyPath.slice(0, -1).join(".")} must be a mapping.`,
    );
  }
  const withoutValue = value === undefined ? null : undefined;
  return {
    change: { keyPath, before: stated ? before : withoutValue, after: value },
    removed,
  };
}

/**
 * Remove each mapping along `keyPath` that a removal left empty, so removing
 * a block's last setting does not leave an empty `options: {}` behind.
 */
function removeEmptiedParents(doc: Document, keyPath: readonly string[]): void {
  for (let depth = keyPath.length - 1; depth >= 1; depth--) {
    const parent = keyPath.slice(0, depth);
    const node = doc.getIn(parent, true);
    if (!isMap(node) || node.items.length > 0) return;
    doc.deleteIn(parent);
  }
}
