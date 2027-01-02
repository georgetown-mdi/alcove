import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { partnerBoundTerms } from "@alcove/exchange/linkageTermsNegotiation";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { UsageError } from "@alcove/errors/errors";
import { describeConfigSchemaError } from "@alcove/party-files/configDocument";
import {
  configFileLabel,
  configFileRefusal,
  errnoClause,
  refuseAnchoredWrite,
  writeConfigInPlace,
} from "@alcove/party-files/configInPlaceEdit";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { Document, YAMLSeq } from "yaml";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ColumnSettingsAdded } from "@alcove/standardization/columnSettingsToSave";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";

import { removeInferredSectionsHint } from "../configTemplate";
import {
  describeYamlSyntaxPosition,
  editSensitiveYamlDocument,
  SensitiveYamlParseError,
} from "../sensitiveFile";
import { editedConfigLoadError, loadEditedConfig } from "./editedConfigLoad";

const BLOCKS = ["metadata", "standardization"] as const;

const ANCHOR_REFUSAL =
  "alcove does not add it. Remove the anchor, alias, or merge key on that " +
  "line so each value is written out in full, and a later run tries again.";

/** A configuration that is no longer the one the run read, so that what was
 * chosen to be added to it may not apply. */
export class ConfigChangedError extends UsageError {}

/**
 * Add to an existing `alcove.yaml`, in one write, each block `added.add`
 * holds, `metadata` or `standardization`, after what the file states, and each
 * entry of `added.entries` at the end of the block the file has. Where a block
 * is added, the commented example of the two that `alcove init` writes is
 * removed ({@link removeInferredSectionsHint}). Every other line stays as it
 * is ({@link editSensitiveYamlDocument}).
 *
 * `stated` is what the file stated of the two when the run read it, and
 * `statedTerms` its `linkage_terms` then: `added` was chosen for those columns,
 * that cleaning, and those linkage fields and keys. The file is read once, so
 * what is compared with them is what is added to.
 *
 * @throws {ConfigChangedError} where the file cannot be read or no longer
 *   loads, or states other linkage fields or keys than `statedTerms` or other
 *   columns or cleaning than `stated`; it is left unchanged.
 * @throws {UsageError} where the file cannot be written, has an anchor where
 *   the additions go, or would not load with them; it is left unchanged.
 */
export function persistColumnSettings(
  configPath: string,
  added: ColumnSettingsAdded,
  stated: StatedColumnSettings,
  statedTerms: LinkageTerms | undefined,
): void {
  const { add, entries } = added;
  const adds = BLOCKS.filter((block) => add[block] !== undefined);
  const gains = BLOCKS.filter((block) => entries[block] !== undefined);
  const source = unchangedSource(configPath, stated, statedTerms);
  const serialized = editSensitiveYamlDocument(
    source,
    configFileLabel(configPath),
    (doc) => {
      for (const block of [...adds, ...gains])
        refuseAnchoredWrite(configPath, doc, source, [block], ANCHOR_REFUSAL);
      for (const block of adds)
        doc.set(block, doc.createNode(snakeizeKeys(add[block])));
      for (const block of gains)
        appendEntries(doc, block, entries[block] ?? []);
      if (adds.length > 0) removeInferredSectionsHint(doc);
    },
  );
  const loadError = editedConfigLoadError(configPath, serialized);
  if (loadError !== undefined)
    throw configFileRefusal(
      configPath,
      "was left unchanged: with the settings added it would not load " +
        `(${describeConfigSchemaError(loadError)}).`,
    );
  writeConfigInPlace(configPath, serialized, "a later run tries again");
}

/** The text of the configuration, where it still loads and states what the run
 * read. */
function unchangedSource(
  configPath: string,
  stated: StatedColumnSettings,
  statedTerms: LinkageTerms | undefined,
): string {
  let source: string;
  try {
    source = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    throw changedRefusal(
      configPath,
      `could not be read${errnoClause(code)}. Make sure it is there and can ` +
        "be read before the next run.",
    );
  }
  let current: ExchangeSpec;
  try {
    current = loadEditedConfig(configPath, source);
  } catch (err) {
    const why =
      err instanceof SensitiveYamlParseError && err.position !== undefined
        ? describeYamlSyntaxPosition(err.position)
        : describeConfigSchemaError(err);
    throw changedRefusal(
      configPath,
      `no longer loads (${why}); it was left unchanged. Correct it before ` +
        "the next run.",
    );
  }
  if (
    !isDeepStrictEqual(
      fieldsAndKeys(current.linkageTerms),
      fieldsAndKeys(statedTerms),
    ) ||
    !BLOCKS.every((block) =>
      isDeepStrictEqual(asWritten(current[block]), asWritten(stated[block])),
    )
  )
    throw changedRefusal(
      configPath,
      "has other terms, columns, or cleaning than when this run read it; it " +
        "was left unchanged. The next run tries again.",
    );
  return source;
}

/** Add `entries` after the ones in the list `doc` has at `block`. */
function appendEntries(
  doc: Document,
  block: (typeof BLOCKS)[number],
  entries: ReadonlyArray<object>,
): void {
  const list = doc.get(block, true) as YAMLSeq;
  // An empty list is written `[]`, which would hold every entry on one line.
  if (list.items.length === 0) list.flow = false;
  for (const entry of entries) list.add(doc.createNode(snakeizeKeys(entry)));
}

/** {@link configFileRefusal} as a {@link ConfigChangedError}. */
function changedRefusal(configPath: string, rest: string): ConfigChangedError {
  const message = messageWithOperatorText`config file ${operatorSuppliedText(configPath)} ${rest}`;
  return keepOperatorSuppliedText(
    new ConfigChangedError(message.text),
    message,
  );
}

/** The linkage fields and keys of `terms`, the fields sorted by name since
 * their order means nothing ({@link partnerBoundTerms}). A run writes other
 * parts of `linkage_terms` itself. */
function fieldsAndKeys(terms: LinkageTerms | undefined): unknown {
  if (terms === undefined) return undefined;
  const { linkageFields, linkageKeys } = partnerBoundTerms(terms);
  return asWritten({ linkageFields, linkageKeys });
}

/** `block` without the keys that hold `undefined`, which no file states. */
const asWritten = (block: object | undefined): unknown =>
  // eslint-disable-next-line no-restricted-properties -- column settings, not a credential file
  block === undefined ? undefined : JSON.parse(JSON.stringify(block));
