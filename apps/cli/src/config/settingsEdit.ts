import type { ExchangeSpec } from "@alcove/core";
import { parseExchangeSpec } from "@alcove/core";

import { isMap } from "yaml";
import type { Document } from "yaml";

import { writeFileOwnerOnly } from "../fileUtils";
import { parseSensitiveYaml } from "../sensitiveFile";

import { describeConfigSchemaError, readConfigDocument } from "./loaders";
import {
  configFileLabel,
  configFileRefusal,
  editConfigInPlace,
  refuseAnchoredWrite,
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
 * ({@link refuseAnchoredWrite}): `setIn` changes an anchored scalar in place,
 * so every alias of it would follow. Nothing is written where nothing changed;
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
          const implied = { keyPath, label: keyPath.join(".") };
          refuseAnchoredWrite(
            configPath,
            doc,
            source,
            implied,
            SETTING_ANCHOR_REFUSAL,
          );
          if (doc.getIn(keyPath) !== undefined) continue;
          if (edits.some((edit) => samePath(edit.keyPath, keyPath))) continue;
          const change = applyEdit(configPath, doc, source, {
            ...implied,
            value: true,
          });
          if (change !== undefined) changes.push(change);
        }
    },
    // Each edit is checked where applyEdit makes it, in the order given.
    { writes: [], write: false },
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

/** What a refused `alcove config set` edit states after the line. */
const SETTING_ANCHOR_REFUSAL =
  "alcove config set does not change it. Edit that line by hand.";

function applyEdit(
  configPath: string,
  doc: Document,
  source: string,
  edit: SettingEdit,
): SettingChange | undefined {
  const { keyPath, value } = edit;
  refuseAnchoredWrite(configPath, doc, source, edit, SETTING_ANCHOR_REFUSAL);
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
