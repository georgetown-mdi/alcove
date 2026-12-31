import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { describeConfigSchemaError } from "@alcove/party-files/configDocument";
import {
  configFileRefusal,
  editConfigInPlace,
  writeConfigInPlace,
} from "@alcove/party-files/configInPlaceEdit";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";

import { removeInferredSectionsHint } from "../configTemplate";
import { editedConfigLoadError } from "./editedConfigLoad";

const ANCHOR_REFUSAL =
  "alcove does not add it. Remove the anchor, alias, or merge key on that " +
  "line so each value is written out in full, and a later run tries again.";

/**
 * Add each block `add` holds, `metadata` or `standardization`, to an existing
 * `alcove.yaml`, after what the file states, and remove the commented example
 * of the two that `alcove init` writes ({@link removeInferredSectionsHint}).
 * Every other line stays as it is ({@link editConfigInPlace}).
 *
 * @throws {UsageError} where the file cannot be written, states a block
 *   already, or would not load with the blocks added; it is left unchanged.
 */
export function persistColumnSettings(
  configPath: string,
  add: StatedColumnSettings,
): void {
  const blocks = (["metadata", "standardization"] as const).filter(
    (block) => add[block] !== undefined,
  );
  const serialized = editConfigInPlace(
    configPath,
    (doc) => {
      for (const block of blocks) {
        if (doc.has(block))
          throw configFileRefusal(
            configPath,
            `already states ${block}; it was left unchanged.`,
          );
        doc.set(block, doc.createNode(snakeizeKeys(add[block])));
      }
      removeInferredSectionsHint(doc);
    },
    {
      writes: blocks.map((block) => [block]),
      write: false,
      anchorRefusal: ANCHOR_REFUSAL,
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
