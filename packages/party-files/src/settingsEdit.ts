import { isDeepStrictEqual } from "node:util";

import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import { parseExchangeSpec } from "@alcove/core/config/exchangeSpec";
import {
  unusableSettings,
  unusableSettingsError,
} from "@alcove/core/config/unusableSettings";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";

import { isCollection, isMap } from "yaml";
import type { Document } from "yaml";

import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import {
  warnOfNonPortableSavedPaths,
  type NonPortableSavedPath,
  type SavedPathWarningOptions,
  type SavedPathProblem,
} from "./configFilePaths.ts";
import {
  describeConfigSchemaError,
  readConfigDocument,
} from "./configDocument.ts";
import {
  configFileLabel,
  configFileRefusal,
  editConfigInPlace,
  normalizeKeyPathSpelling,
  refuseAnchoredWrite,
  resolvedValueAt,
  writeConfigInPlace,
} from "./configInPlaceEdit.ts";
import { CONFIG_SET_WORDS } from "./editWords.ts";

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
  /** `undefined` where the file did not state the setting. */
  before: unknown;
  /** `undefined` where the setting was removed. */
  after: SettingValue | undefined;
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

/** What {@link persistOwnSettings} changed, and the file either side of it. */
export interface OwnSettingsWrite {
  changes: SettingChange[];
  blockChanges: TermsBlockChange[];
  before: ExchangeSpec;
  spec: ExchangeSpec;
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
 * The file is read and loaded through the schema `alcove exchange` loads it
 * with first, and `editsFor` is given what it loaded, so a caller can refuse a
 * setting the file's channel does not take. The edited document is loaded
 * again before anything is written; a document that would not load, or that
 * holds a setting no run can use (core's `unusableSettings`), is
 * refused and the file is left unchanged. The file is taken with such a
 * setting in it, so the edit that corrects it goes through. Setting
 * `connection.options.retain_files` to true also sets the two options it
 * needs to true where the file leaves them absent or false (as `alcove init`
 * writes them) and the edits do not name them. An edit whose key
 * path meets a YAML anchor, alias, or merge key is refused
 * ({@link refuseAnchoredWrite}): `setIn` changes an anchored scalar in place,
 * so every alias of it would follow. Each of `blocks` replaces the file's
 * block whole, or removes it where `null`, only where the two differ once
 * loaded ({@link changedTermsBlocks}). Nothing is written where nothing
 * changed; otherwise the write is {@link writeConfigInPlace}'s. A saved path
 * that is not portable is warned of through `options.log`, the `config` logger
 * unless given. With `options.write` false, every check runs and what would
 * change is returned, and nothing is written.
 *
 * @throws {UsageError} for a file that cannot be read or does not load, a
 *   refused edit, or an edited document that would not load.
 */
export function persistOwnSettings(
  configPath: string,
  editsFor: (loaded: ExchangeSpec) => readonly SettingEdit[],
  blocks: TermsBlocks = {},
  options: SavedPathWarningOptions & { write?: boolean } = {},
): OwnSettingsWrite {
  const words = options.words ?? CONFIG_SET_WORDS;
  const anchorRefusal = `${words.editor} does not change it. Edit that line by hand.`;
  const raw = readConfigDocument(configPath, { whenMissing: "refuse" });
  const loaded = loadOrRefuse(
    configPath,
    raw,
    "does not load",
    `Fix it in the file, then ${words.again}.`,
  );
  const edits = editsFor(loaded);
  const changedBlocks = changedTermsBlocks(raw, loaded, blocks);
  const changes: SettingChange[] = [];
  const blockChanges: TermsBlockChange[] = [];
  const nonPortable: NonPortableSavedPath[] = [];
  const serialized = editConfigInPlace(
    configPath,
    (doc, source) => {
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
        const change = applyEdit(configPath, doc, source, edit, anchorRefusal);
        if (change === undefined) continue;
        changes.push(change);
        if (edit.savedPathProblem !== undefined && edit.value !== undefined)
          nonPortable.push({
            setting: edit.keyPath.join("."),
            saved: [edit.value].flat().join(", "),
            problem: edit.savedPathProblem,
          });
      }
      const setsRetain = edits.some(
        (edit) => samePath(edit.keyPath, RETAIN_FILES) && edit.value === true,
      );
      if (setsRetain)
        for (const keyPath of RETAIN_MODE_IMPLIED) {
          normalizeKeyPathSpelling(configPath, doc, keyPath);
          const stated = resolvedValueAt(doc, keyPath);
          if (stated !== undefined && stated !== false) continue;
          if (edits.some((edit) => samePath(edit.keyPath, keyPath))) continue;
          const change = applyEdit(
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
    { writes: [], write: false },
  );
  if (changes.length === 0 && blockChanges.length === 0) {
    refuseUnusable(configPath, loaded, loaded, words.again);
    return { changes, blockChanges, before: loaded, spec: loaded };
  }
  const spec = loadOrRefuse(
    configPath,
    parseSensitiveYaml(serialized, configFileLabel(configPath)),
    "was left unchanged: with these settings it would not load",
    "",
  );
  refuseUnusable(configPath, loaded, spec, words.again);
  if (options.write !== false) {
    writeConfigInPlace(configPath, serialized, words.again);
    warnOfNonPortableSavedPaths(configPath, nonPortable, options);
  }
  return { changes, blockChanges, before: loaded, spec };
}

function loadOrRefuse(
  configPath: string,
  raw: unknown,
  what: string,
  remedy: string,
): ExchangeSpec {
  try {
    return parseExchangeSpec(raw);
  } catch (err) {
    throw configFileRefusal(
      configPath,
      `${what} (${describeConfigSchemaError(err)}).` +
        (remedy === "" ? "" : ` ${remedy}`),
    );
  }
}

/**
 * Refuse the edited configuration `spec` where it holds a setting no run can
 * use, saying whether the edits put it there or the file `loaded` already held
 * it.
 */
function refuseUnusable(
  configPath: string,
  loaded: ExchangeSpec,
  spec: ExchangeSpec,
  again: string,
): void {
  const unusable = unusableSettings(spec);
  if (unusable.length === 0) return;
  const held = unusableSettings(loaded);
  const added = unusable.filter(
    (setting) => !held.some((other) => isDeepStrictEqual(other, setting)),
  );
  const described = describeConfigSchemaError(
    unusableSettingsError(added.length > 0 ? added : unusable),
  );
  throw configFileRefusal(
    configPath,
    added.length > 0
      ? `was left unchanged: no run could use it with these settings: ${described}`
      : `was left unchanged: no run can use it as it is: ${described} Fix it in the file, then ${again}.`,
  );
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((segment, i) => segment === b[i]);
}

function applyEdit(
  configPath: string,
  doc: Document,
  source: string,
  edit: SettingEdit,
  anchorRefusal: string,
): SettingChange | undefined {
  const { keyPath, value } = edit;
  refuseAnchoredWrite(configPath, doc, source, edit, anchorRefusal);
  const node: unknown = doc.getIn(keyPath);
  const before: unknown = isCollection(node) ? node.toJSON() : node;
  const stated = before !== undefined && before !== null;
  if (isDeepStrictEqual(before, value) || (value === undefined && !stated))
    return undefined;
  if (stated && edit.namesStatedValue?.(before) === true) return undefined;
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
  return { keyPath, before: stated ? before : undefined, after: value };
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
