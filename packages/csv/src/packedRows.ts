import {
  characterBytes,
  PackedStrings,
} from "@alcove/large-collections/packedStrings";
import { readRowColumn, setRowColumn } from "./file.ts";
import type { CSVRow } from "./file.ts";

/**
 * Parsed CSV rows as an exchange reads them: a list of rows, or packed.
 * {@link rowCell} and {@link columnCells} read one column of either.
 */
export type CSVRows = ReadonlyArray<CSVRow> | PackedCSVRows;

/**
 * Parsed CSV rows held as bytes, one {@link PackedStrings} a column, so a cell
 * costs its characters and about five bytes. A cell a row does not hold stays
 * apart from an empty one.
 */
export class PackedCSVRows implements Iterable<CSVRow> {
  private rowCount = 0;
  private readonly columns = new Map<string, PackedStrings>();

  /** The number of rows held. */
  get length(): number {
    return this.rowCount;
  }

  /** Add the cells `rows` hold in `columns`, at the end. A name given twice is
   * read once: a parsed header can repeat one, and a row holds one cell for it. */
  append(rows: ReadonlyArray<CSVRow>, columns: ReadonlyArray<string>): void {
    for (const name of new Set(columns)) {
      let cells = this.columns.get(name);
      if (cells === undefined) {
        cells = new PackedStrings();
        this.columns.set(name, cells);
      }
      for (let i = 0; i < rows.length; i++) {
        const cell = readRowColumn(rows[i], name);
        if (cell !== undefined) cells.set(this.rowCount + i, cell);
      }
    }
    this.rowCount += rows.length;
  }

  /** The cell of row `index` in `column`, or `undefined` where the row, the
   * column, or the cell is not held. */
  cell(index: number, column: string): string | undefined {
    return this.columns.get(column)?.get(index);
  }

  /** The bytes the characters of the cells in `column` take. */
  characterBytes(column: string): number {
    return this.columns.get(column)?.characterBytes ?? 0;
  }

  /** Each row in turn, as an object made for the read. */
  *[Symbol.iterator](): Generator<CSVRow> {
    for (let index = 0; index < this.rowCount; index++) {
      const row: CSVRow = {};
      for (const [name, cells] of this.columns) {
        const cell = cells.get(index);
        if (cell !== undefined) setRowColumn(row, name, cell);
      }
      yield row;
    }
  }
}

/** The cell of row `index` in `column`, or `undefined` where the row or the
 * cell is not held. */
export function rowCell(
  rows: CSVRows,
  index: number,
  column: string,
): string | undefined {
  if (rows instanceof PackedCSVRows) return rows.cell(index, column);
  const row: CSVRow | undefined = rows[index];
  return row && readRowColumn(row, column);
}

/** Each row's cell in `column`, in row order, `undefined` where the row does
 * not hold it. */
export function* columnCells(
  rows: CSVRows,
  column: string,
): Generator<string | undefined> {
  for (let index = 0; index < rows.length; index++)
    yield rowCell(rows, index, column);
}

/** The bytes the characters of the cells in `column` take, by
 * {@link characterBytes}. Rows held packed are not read for it. */
export function columnCharacterBytes(rows: CSVRows, column: string): number {
  if (rows instanceof PackedCSVRows) return rows.characterBytes(column);
  let bytes = 0;
  for (const cell of columnCells(rows, column))
    if (cell !== undefined) bytes += characterBytes(cell);
  return bytes;
}
