import { isDeepStrictEqual } from "node:util";

import { isSeq } from "yaml";
import { partnerBoundTerms } from "@alcove/exchange/linkageTermsNegotiation";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { UsageError } from "@alcove/errors/errors";
import { describeConfigSchemaError } from "@alcove/party-files/configDocument";
import {
  configFileRefusal,
  editConfigInPlace,
  writeConfigInPlace,
} from "@alcove/party-files/configInPlaceEdit";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { withAdded } from "@alcove/standardization/columnSettingsToSave";
import type { Document } from "yaml";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ColumnSettingsAdded } from "@alcove/standardization/columnSettingsToSave";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";

import { removeInferredSectionsHint } from "../configTemplate";
import { loadEditedConfig } from "./editedConfigLoad";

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
 * is ({@link editConfigInPlace}).
 *
 * `stated` is what the file stated of the two when the run read it, and
 * `statedTerms` its `linkage_terms` then: `added` was chosen for those columns,
 * that cleaning, and those linkage fields and keys.
 *
 * @throws {ConfigChangedError} where the file states a block to be added,
 *   other linkage fields or keys than `statedTerms`, or other columns or
 *   cleaning than `stated`; it is left unchanged.
 * @throws {UsageError} where the file cannot be written or would not load with
 *   the additions; it is left unchanged.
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
  const serialized = editConfigInPlace(
    configPath,
    (doc) => {
      for (const block of adds) {
        if (doc.has(block))
          throw changedRefusal(
            configPath,
            `already states ${block}; it was left unchanged.`,
          );
        doc.set(block, doc.createNode(snakeizeKeys(add[block])));
      }
      for (const block of gains)
        if (!appendEntries(doc, block, entries[block] ?? []))
          throw changedSinceRead(configPath);
      if (adds.length > 0) removeInferredSectionsHint(doc);
    },
    {
      writes: [...adds, ...gains].map((block) => [block]),
      write: false,
      anchorRefusal: ANCHOR_REFUSAL,
    },
  );
  let edited: ExchangeSpec;
  try {
    edited = loadEditedConfig(configPath, serialized);
  } catch (err) {
    throw configFileRefusal(
      configPath,
      "was left unchanged: with the settings added it would not load " +
        `(${describeConfigSchemaError(err)}).`,
    );
  }
  const expected = withAdded(stated, added);
  if (
    !isDeepStrictEqual(
      fieldsAndKeys(edited.linkageTerms),
      fieldsAndKeys(statedTerms),
    ) ||
    !BLOCKS.every((block) =>
      isDeepStrictEqual(asWritten(edited[block]), asWritten(expected[block])),
    )
  )
    throw changedSinceRead(configPath);
  writeConfigInPlace(configPath, serialized, "a later run tries again");
}

/** Add `entries` after the ones in the list at `block` of `doc`; false where
 * there is no list. */
function appendEntries(
  doc: Document,
  block: (typeof BLOCKS)[number],
  entries: ReadonlyArray<object>,
): boolean {
  const list = doc.get(block, true);
  if (!isSeq(list)) return false;
  // An empty list is written `[]`, which would hold every entry on one line.
  if (list.items.length === 0) list.flow = false;
  for (const entry of entries) list.add(doc.createNode(snakeizeKeys(entry)));
  return true;
}

const changedSinceRead = (configPath: string) =>
  changedRefusal(
    configPath,
    "has other terms, columns, or cleaning than when this run read it; it was " +
      "left unchanged.",
  );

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
