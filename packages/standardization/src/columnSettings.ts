// The columns and cleaning a run reads an input by: the ones its configuration
// states, and a column found by name for each field those cannot serve.

import type { CSVRows } from "@alcove/csv/packedRows";
import {
  inferMetadata,
  linkageDateOfBirthColumn,
} from "@alcove/linkage-terms/metadata";
import { linkageKeyFieldNames } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import { getDefaultStandardization } from "./builtInStandardization.ts";
import { columnValues, inferDateFormat } from "./date.ts";
import { resolveFieldColumns } from "./standardization.ts";

/** The column and cleaning blocks a configuration states. */
export interface StatedColumnSettings {
  metadata?: Metadata;
  standardization?: Standardization;
}

/** The blocks a run reads its input by ({@link columnSettingsForInput}). */
export interface ColumnSettings extends StatedColumnSettings {
  /**
   * The entries that are not the configuration's own. `standardization` has
   * one for each field a column was found for. `metadata` has one for each
   * such column, and none where the configuration states no `metadata`, since
   * a run then infers every column.
   */
  found: { metadata: Metadata; standardization: Standardization };
  /**
   * The `metadata` with every other column a run with no stated blocks would
   * match on. The people and last names the default cleaning of a found field
   * counts and compares are read from these, matched on or not.
   */
  everyColumn: Metadata;
}

/**
 * The blocks a run under `terms` reads its input by: the `stated` ones, with a
 * column of the input for each field a linkage key reads that they serve with
 * no column. Such a column is chosen by its name, as a run with no stated
 * blocks chooses it, among the ones the stated `metadata` does not name. It is
 * matched on and not sent, and the field gets the default cleaning of its type
 * (docs/spec/DEFAULT_STANDARDIZATION.md, A field no stated column serves).
 *
 * A field a stated `standardization` entry names is left to that entry. Where
 * the type does not say which of several columns a `common_id` field reads,
 * none is found, and the returned `metadata` lists the columns, so that a
 * refusal names the field as undecided.
 */
export function columnSettingsForInput(
  terms: LinkageTerms,
  stated: StatedColumnSettings,
  columnNames: ReadonlyArray<string>,
  rawRows: CSVRows,
): ColumnSettings {
  const { metadata, standardization } = stated;
  // Inference refuses an empty name, which a run with stated columns admits.
  const inferred = inferMetadata(
    columnNames.filter((name) => name.length > 0),
    [],
  );
  const declared = metadata ?? inferred;
  const asStated: ColumnSettings = {
    ...(metadata !== undefined && { metadata }),
    ...(standardization !== undefined && { standardization }),
    found: { metadata: [], standardization: [] },
    everyColumn: declared,
  };
  if (metadata === undefined && standardization === undefined) return asStated;

  const read = new Set(terms.linkageKeys.flatMap(linkageKeyFieldNames));
  const cleaned = new Set(standardization?.map(({ output }) => output));
  const statedColumns = resolveFieldColumns(terms, standardization, declared);
  const unserved = terms.linkageFields.filter(
    ({ name }) =>
      read.has(name) &&
      !cleaned.has(name) &&
      statedColumns.get(name)?.column === undefined,
  );
  if (unserved.length === 0) return asStated;

  const named = new Set(metadata?.map(({ name }) => name));
  const unnamed =
    metadata === undefined
      ? []
      : inferred.filter(
          ({ name, role }) => role === "linkage" && !named.has(name),
        );
  const everyColumn = [...declared, ...unnamed];
  const byName = resolveFieldColumns(terms, undefined, everyColumn);
  const columnOf = (field: string): string | undefined => {
    const column = byName.get(field)?.column;
    return column === undefined || named.has(column) ? undefined : column;
  };
  const fields = unserved.filter(({ name }) => columnOf(name) !== undefined);
  const undecided = unserved.some(({ name }) => byName.get(name)?.undecided);
  const columnsFound = new Set(fields.map(({ name }) => columnOf(name)));
  const foundMetadata = unnamed.filter(({ name }) => columnsFound.has(name));
  const dateOfBirth = linkageDateOfBirthColumn(foundMetadata);
  const foundStandardization = getDefaultStandardization(
    everyColumn,
    { ...terms, linkageFields: fields },
    {
      dateInputFormat:
        dateOfBirth === undefined
          ? undefined
          : inferDateFormat(columnValues(rawRows, dateOfBirth.name)),
    },
  );
  return {
    ...(metadata !== undefined && {
      metadata: [
        ...metadata,
        ...unnamed.filter(
          ({ name, type }) =>
            columnsFound.has(name) || (undecided && type === "common_id"),
        ),
      ],
    }),
    ...(standardization !== undefined && {
      standardization: [...standardization, ...foundStandardization],
    }),
    found: { metadata: foundMetadata, standardization: foundStandardization },
    everyColumn,
  };
}
