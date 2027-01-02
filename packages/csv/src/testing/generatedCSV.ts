/** A CSV file written from known cells. */
export interface GeneratedCSV {
  text: string;
  columns: Array<string>;
  /** The cells of each row that is not blank. */
  rows: Array<Array<string>>;
}

/** The row ends a generated file mixes, or the one it uses throughout. */
export type GeneratedRowEnds = "mixed" | "\n" | "\r\n" | "\r";

/** Numbers from 0 up to 1, the same for the same `seed` (mulberry32). */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Values written without quotes. A CR alone is text only beside other ends. */
const PLAIN = ["", "7", "value", " padded ", "S\u00f8ren", "\u{1f400}", 'a"b'];
const PLAIN_WITH_CR = ["a\rb", "\rlead", '\r"x"', "two\r\rtail"];

/** Values written in quotes. */
const QUOTED = [
  "",
  "plain",
  "a,b",
  'say ""',
  '"',
  "one\ntwo",
  "one\r\ntwo",
  "one\rtwo",
  "ends in CR\r",
  "ends in LF\n",
  "ends in CRLF\r\n",
  '\r"\r',
  ",\r\n,",
  "\u{1f400}\r",
];

/**
 * A CSV file of `columnCount` columns and at most eight rows, the same for the
 * same arguments: quotes, doubled quotes, delimiters and line breaks inside
 * quotes, blank lines, and a last row with or without a row end, or with
 * `lastEnd` after it.
 */
export function generatedCSV(
  seed: number,
  rowEnds: GeneratedRowEnds,
  columnCount: number,
  lastEnd?: string,
): GeneratedCSV {
  const rowCount = 8;
  const random = seededRandom(seed);
  const oneOf = <T>(choices: ReadonlyArray<T>): T =>
    choices[Math.floor(random() * choices.length)];
  const nextEnd = (): string =>
    rowEnds === "mixed" ? oneOf(["\n", "\r\n"]) : rowEnds;
  const plain = rowEnds === "\r" ? PLAIN : [...PLAIN, ...PLAIN_WITH_CR];

  const columns = Array.from({ length: columnCount }, (_, i) => `column ${i}`);
  let text = columns.join(",") + nextEnd();
  const rows: Array<Array<string>> = [];
  for (let i = 0; i < rowCount; i++) {
    if (random() < 0.15) text += nextEnd();
    const cells: Array<string> = [];
    const written: Array<string> = [];
    for (let column = 0; column < columnCount; column++) {
      const quoted = random() < 0.5;
      const cell = oneOf(quoted ? QUOTED : plain);
      cells.push(cell);
      // PapaParse refuses a space between the last closing quote and the end
      // of the file.
      const isLastCell = i === rowCount - 1 && column === columnCount - 1;
      const space = quoted && !isLastCell && random() < 0.2 ? " " : "";
      written.push(quoted ? `"${cell.replaceAll('"', '""')}"${space}` : cell);
    }
    text += written.join(",");
    if (i === rowCount - 1 && lastEnd !== undefined) text += lastEnd;
    else if (i < rowCount - 1 || random() < 0.5) text += nextEnd();
    if (columnCount > 1 || cells[0] !== "") rows.push(cells);
  }
  return { text, columns, rows };
}
