import type { ExchangeSpec } from "@alcove/core";
import { parseExchangeSpec } from "@alcove/core";

import { isAlias, isMap, isNode, isScalar } from "yaml";
import type { Document } from "yaml";

import { writeFileOwnerOnly } from "../fileUtils";
import { parseSensitiveYaml } from "../sensitiveFile";

import { describeConfigSchemaError, readConfigDocument } from "./loaders";
import {
  configFileLabel,
  configFileRefusal,
  editConfigInPlace,
  normalizeKeyPathSpelling,
} from "./persist";

/** A scalar value one setting takes in `alcove.yaml`. */
export type SettingValue = string | number | boolean;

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
   * Where set, a value the file already states is neither replaced nor
   * removed: the edit is refused with this text after the configuration
   * file's path, unless the file states `value` itself.
   */
  keepStatedValue?: string;
}

/** A setting {@link persistOwnSettings} changed, with its values either side. */
export interface SettingChange {
  keyPath: readonly string[];
  /** `undefined` where the file did not state the setting. */
  before: unknown;
  /** `undefined` where the setting was removed. */
  after: SettingValue | undefined;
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
 * again before anything is written; a document that would not load is
 * refused and the file is left unchanged. Setting
 * `connection.options.retain_files` to true also writes the two options it
 * needs where neither the file nor the edits state them. An edit whose key
 * path meets a YAML anchor, alias, or merge key is refused
 * ({@link anchorLineAlong}): `setIn` changes an anchored scalar in place, so
 * every alias of it would follow. Nothing is written where nothing changed;
 * otherwise the write is {@link writeFileOwnerOnly}'s.
 *
 * @throws {UsageError} for a file that cannot be read or does not load, a
 *   refused edit, or an edited document that would not load.
 */
export function persistOwnSettings(
  configPath: string,
  editsFor: (loaded: ExchangeSpec) => readonly SettingEdit[],
): { changes: SettingChange[]; spec: ExchangeSpec } {
  const loaded = loadOrRefuse(
    configPath,
    readConfigDocument(configPath, { whenMissing: "refuse" }),
    "does not load",
    "Fix it in the file, then run the command again.",
  );
  const edits = editsFor(loaded);
  const changes: SettingChange[] = [];
  const serialized = editConfigInPlace(
    configPath,
    (doc, source) => {
      for (const edit of edits) {
        const change = applyEdit(configPath, doc, source, edit);
        if (change !== undefined) changes.push(change);
      }
      const setsRetain = edits.some(
        (edit) => samePath(edit.keyPath, RETAIN_FILES) && edit.value === true,
      );
      if (setsRetain)
        for (const keyPath of RETAIN_MODE_IMPLIED) {
          normalizeKeyPathSpelling(configPath, doc, keyPath);
          if (doc.getIn(keyPath) !== undefined) continue;
          if (edits.some((edit) => samePath(edit.keyPath, keyPath))) continue;
          const change = applyEdit(configPath, doc, source, {
            keyPath,
            label: keyPath.join("."),
            value: true,
          });
          if (change !== undefined) changes.push(change);
        }
    },
    { write: false },
  );
  if (changes.length === 0) return { changes, spec: loaded };
  const spec = loadOrRefuse(
    configPath,
    parseSensitiveYaml(serialized, configFileLabel(configPath)),
    "was left unchanged: with these settings it would not load",
    "",
  );
  writeFileOwnerOnly(configPath, serialized);
  return { changes, spec };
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

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((segment, i) => segment === b[i]);
}

/**
 * The 1-based line in `source` of the first YAML anchor or alias on
 * `keyPath`, or `undefined` where there is none: on the document, on each
 * mapping the path passes through, on the key, or on its value; an alias used
 * as a key in a mapping on the path; or a merge key (`<<`) there, which the
 * loader honors in a `%YAML 1.1` document. A line is the key's own where the
 * node has one, so an anchored block names the line holding `key: &name`.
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
  let node: unknown = doc.contents;
  const rootAnchor = isNode(node) ? node.anchor : undefined;
  let offset =
    rootAnchor === undefined
      ? startOf(node, 0)
      : Math.max(0, source.lastIndexOf(`&${rootAnchor}`, startOf(node, 0)));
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
  return isAliasOrAnchored(node) ? lineAt(offset) : undefined;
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

function applyEdit(
  configPath: string,
  doc: Document,
  source: string,
  edit: SettingEdit,
): SettingChange | undefined {
  const { keyPath, value } = edit;
  normalizeKeyPathSpelling(configPath, doc, keyPath);
  const anchorLine = anchorLineAlong(doc, source, keyPath);
  if (anchorLine !== undefined)
    throw configFileRefusal(
      configPath,
      `uses a YAML anchor, alias, or merge key for ${edit.label} at line ` +
        `${anchorLine}, so alcove config set does not change it. ` +
        "Edit that line by hand.",
    );
  const before: unknown = doc.getIn(keyPath);
  const stated = before !== undefined && before !== null;
  if (before === value || (value === undefined && !stated)) return undefined;
  if (edit.keepStatedValue !== undefined && stated)
    throw configFileRefusal(configPath, edit.keepStatedValue);
  try {
    if (value === undefined) {
      doc.deleteIn(keyPath);
      removeEmptiedParents(doc, keyPath);
    } else {
      doc.setIn(keyPath, value);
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
