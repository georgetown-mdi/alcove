// The values a run reads its linkage fields as: which columns each field's
// screens are taken from where the run found some columns by name.

import type { CSVRows } from "@alcove/csv/packedRows";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { ColumnSettings } from "./columnSettings.ts";
import { lastNameColumn, personColumns } from "./personColumns.ts";
import { buildStandardizedDataset } from "./standardization.ts";
import type { PersonColumn, StandardizedDataset } from "./standardization.ts";

/** The columns and cleaning a run reads its input by, defaults filled in. */
export interface RunColumnSettings {
  metadata: Metadata;
  standardization: Standardization;
  found: ColumnSettings["found"];
  everyColumn: Metadata;
}

/** Linkage fields that are read by one set of columns. */
export interface FieldsRead {
  metadata: Metadata;
  standardization: Standardization;
  /** The columns their shared-value screens count people by. */
  people: PersonColumn[];
  /** The column their rule for a listed last name reads. */
  lastName: PersonColumn | undefined;
}

/** How a run reads its linkage fields. */
export interface RunReading {
  served: FieldsRead;
  /** The fields whose columns the run found by name, where there are any. */
  found?: FieldsRead & { fields: ReadonlySet<string> };
}

/**
 * How a run under `terms` reads `rawRows` by `settings`. The configuration's
 * own blocks alone serve every field they give a column, so a name or date of
 * birth column found by name does not change what the screens of those fields
 * drop; the screens of a found field read every column.
 */
export function runReading(
  terms: LinkageTerms,
  { metadata, standardization, found, everyColumn }: RunColumnSettings,
  rawRows: CSVRows,
): RunReading {
  const readBy = (
    cleaning: Standardization,
    columns: Metadata,
    people: Metadata,
  ): FieldsRead => ({
    metadata: columns,
    standardization: cleaning,
    people: personColumns(cleaning, people, terms, rawRows),
    lastName: lastNameColumn(cleaning, people, terms, rawRows),
  });
  if (found.standardization.length === 0)
    return { served: readBy(standardization, metadata, metadata) };
  const fields = new Set(found.standardization.map(({ output }) => output));
  const names = new Set(found.metadata.map(({ name }) => name));
  const stated = metadata.filter(({ name }) => !names.has(name));
  return {
    served: readBy(
      standardization.filter(({ output }) => !fields.has(output)),
      stated,
      stated,
    ),
    found: { ...readBy(standardization, metadata, everyColumn), fields },
  };
}

/** The dataset of a run under `terms` that reads `rawRows` as `reading` says. */
export function runDataset(
  terms: LinkageTerms,
  { served, found }: RunReading,
  rawRows: CSVRows,
): StandardizedDataset {
  const datasetOf = (read: FieldsRead): StandardizedDataset =>
    buildStandardizedDataset(
      read.standardization,
      rawRows,
      read.metadata,
      terms,
      read.people,
      read.lastName,
    );
  return found === undefined
    ? datasetOf(served)
    : datasetOf(served).withFieldsFrom(
        datasetOf(found),
        found.fields,
        terms.linkageKeys,
      );
}
