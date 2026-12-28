import { useState } from "react";

import type { BlankMatchingColumn } from "@alcove/failure-causes/failureCause";
import type { RunFailure } from "./runFailure";

const NONE: ReadonlyArray<BlankMatchingColumn> = [];

/**
 * The blank columns the last run over `file` stopped on, kept once its failure
 * is dismissed. A columns step whose own sweep of the file failed lists these,
 * so the person can still allow them.
 */
export function useRunBlankColumns(
  failure: Pick<RunFailure, "blankColumns"> | undefined,
  file: object | undefined,
): ReadonlyArray<BlankMatchingColumn> {
  const [found, setFound] = useState<{
    file: object | undefined;
    columns: ReadonlyArray<BlankMatchingColumn>;
  }>();
  const columns = failure?.blankColumns;
  if (columns !== undefined && found?.columns !== columns)
    setFound({ file, columns });
  return found !== undefined && found.file === file ? found.columns : NONE;
}
