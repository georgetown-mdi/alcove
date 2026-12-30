import { Readable } from "node:stream";

import { expect, test, vi } from "vitest";

import {
  assertLeadingLineWithinByteCeiling,
  CSV_LINE_BYTE_CEILING,
  CsvLineByteCeilingError,
  CsvRowParseError,
  guardStreamLineByteCeiling,
  firstRowsOf,
  loadCSVColumnSample,
  loadCSVFile,
  loadCSVFirstRows,
  streamCSVRows,
} from "../src/file.ts";
import { UsageError } from "@alcove/errors/errors";

import type { CSVRow } from "../src/file.ts";

/** A readable emitting `content` then EOF, standing in for a CSV file/stream. */
function streamOf(content: string): Readable {
  const s = new Readable({ read() {} });
  if (content.length > 0) s.push(Buffer.from(content, "utf8"));
  s.push(null);
  return s;
}

/**
 * A readable emitting `content` in fixed-size pieces, so PapaParse sees multiple
 * data events and a header longer than `pieceSize` lands split across chunks --
 * the way `fs.createReadStream` (64 KB reads) delivers a large header, which a
 * single-push {@link streamOf} cannot reproduce.
 */
function chunkedStreamOf(content: string, pieceSize: number): Readable {
  const buf = Buffer.from(content, "utf8");
  let off = 0;
  return new Readable({
    read() {
      if (off >= buf.length) {
        this.push(null);
        return;
      }
      const end = Math.min(off + pieceSize, buf.length);
      this.push(buf.subarray(off, end));
      off = end;
    },
  });
}

/** Pick the `dob` column when present, the selector init uses in spirit. */
const pickDob = (columns: string[]): string | undefined =>
  columns.find((c) => c === "dob");

test("loadCSVColumnSample: returns the header, the sampled column, and its values", async () => {
  const csv =
    "first_name,dob,ssn\n" + "Alice,1990-01-02,111\n" + "Bob,1985-12-31,222\n";
  const { columns, sampledColumn, sample } = await loadCSVColumnSample(
    streamOf(csv),
    pickDob,
    1000,
  );
  expect(columns).toEqual(["first_name", "dob", "ssn"]);
  expect(sampledColumn).toBe("dob");
  expect(sample).toEqual(["1990-01-02", "1985-12-31"]);
});

test("loadCSVColumnSample: a header-only file yields the columns and an empty sample", async () => {
  const { columns, sampledColumn, sample } = await loadCSVColumnSample(
    streamOf("first_name,dob,ssn\n"),
    pickDob,
    1000,
  );
  expect(columns).toEqual(["first_name", "dob", "ssn"]);
  // The column was selected even though there were no rows to sample from it.
  expect(sampledColumn).toBe("dob");
  expect(sample).toEqual([]);
});

test("loadCSVColumnSample: no selected column reads only the header", async () => {
  // The selector returns undefined (no DOB column), so nothing is sampled even
  // though the rows have values -- the header alone is the result.
  const csv = "first_name,ssn\nAlice,111\nBob,222\n";
  const { columns, sampledColumn, sample } = await loadCSVColumnSample(
    streamOf(csv),
    pickDob,
    1000,
  );
  expect(columns).toEqual(["first_name", "ssn"]);
  expect(sampledColumn).toBeUndefined();
  expect(sample).toEqual([]);
});

test("loadCSVColumnSample: destroys the source stream once the read stops early", async () => {
  // The early parser.abort() must release the underlying stream rather than leak
  // its descriptor until GC -- the bounded read's whole point. Both early-stop
  // paths (sample cap reached, and no column to sample) end through completion.
  const capStream = streamOf(
    "name,dob\nA,1990-01-01\nB,1990-01-02\nC,1990-01-03\n",
  );
  const capDestroy = vi.spyOn(capStream, "destroy");
  await loadCSVColumnSample(capStream, pickDob, 1);
  expect(capDestroy).toHaveBeenCalled();

  const noColStream = streamOf("name,ssn\nA,111\nB,222\n");
  const noColDestroy = vi.spyOn(noColStream, "destroy");
  await loadCSVColumnSample(noColStream, pickDob, 1000);
  expect(noColDestroy).toHaveBeenCalled();
});

test("loadCSVColumnSample: a source error releases the stream and rejects", async () => {
  // A read error settles through PapaParse's error path, which never reaches
  // completion, so the stream must still be released there -- otherwise an
  // fs.createReadStream descriptor would leak past the failure until GC.
  const stream = new Readable({ read() {} });
  const destroySpy = vi.spyOn(stream, "destroy");
  // Emit after PapaParse has attached its listeners (it parses on the microtask
  // queue, so a queued error fires once the error listener is in place).
  queueMicrotask(() => stream.emit("error", new Error("read failed")));
  await expect(loadCSVColumnSample(stream, pickDob, 1000)).rejects.toThrow(
    "read failed",
  );
  expect(destroySpy).toHaveBeenCalled();
});

test("loadCSVColumnSample: empty (after-trim) values are skipped, not sampled", async () => {
  const csv =
    "name,dob\n" +
    "Alice,1990-01-02\n" +
    "Blank,\n" +
    "Spaces,   \n" +
    "Bob,1985-12-31\n";
  const { sample } = await loadCSVColumnSample(streamOf(csv), pickDob, 1000);
  expect(sample).toEqual(["1990-01-02", "1985-12-31"]);
});

test("loadCSVColumnSample: caps the sample at sampleLimit non-empty values", async () => {
  // 50 rows but a cap of 3 -- the read stops once three non-empty DOB values are
  // collected, demonstrating the bounded (non-full-file) read.
  const rows = Array.from(
    { length: 50 },
    (_v, i) => `Person${i},1990-01-0${(i % 9) + 1}`,
  ).join("\n");
  const csv = `name,dob\n${rows}\n`;
  const { sample } = await loadCSVColumnSample(streamOf(csv), pickDob, 3);
  expect(sample).toHaveLength(3);
  expect(sample).toEqual(["1990-01-01", "1990-01-02", "1990-01-03"]);
});

test("loadCSVColumnSample: an empty input yields an empty header and sample", async () => {
  const { columns, sample } = await loadCSVColumnSample(
    streamOf(""),
    pickDob,
    1000,
  );
  expect(columns).toEqual([]);
  expect(sample).toEqual([]);
});

// The byte-ceiling guard lives in guardStreamLineByteCeiling, which both
// loadCSVColumnSample and loadCSVFile wrap, so every "fails fast" shape below
// must reject identically through either entry point. Each scenario builds the
// tripping stream once; the wrapper table drives it through both loaders.
const ceilingTripScenarios: Array<{
  label: string;
  makeStream: (ceiling: number) => Readable;
}> = [
  {
    // One logical line with no terminator anywhere: PapaParse can never yield a
    // row or determine the header, so the read would buffer the whole span. The
    // guard destroys the stream with an operator-readable error once the run
    // since the last terminator crosses the limit. Delivered in small chunks, as
    // fs.createReadStream / stdin would deliver a large file.
    label: "a no-newline span over the byte ceiling fails fast",
    makeStream: (ceiling) => chunkedStreamOf("x".repeat(ceiling * 4), 64),
  },
  {
    // The header terminates normally, then one data field grows without a row
    // terminator. The guard's run resets at the header's newline, then the
    // unbounded field drives the run past the ceiling, so the read fails fast
    // rather than buffering the whole field.
    label: "a single field over the byte ceiling fails fast",
    makeStream: (ceiling) =>
      chunkedStreamOf(`name,dob\nAlice,${"y".repeat(ceiling * 4)}`, 64),
  },
  {
    // A header of very many columns with its terminator beyond the ceiling: the
    // run grows from the first byte with no terminator to reset it, so it crosses
    // the limit before the header is determined -- the giant-header shape.
    label: "a header over the byte ceiling fails fast",
    makeStream: (ceiling) => {
      const cols = Array.from({ length: 400 }, (_v, i) => `col_${i}`);
      const header = cols.join(",");
      expect(Buffer.byteLength(header)).toBeGreaterThan(ceiling);
      const row = cols.map(() => "v").join(",");
      return chunkedStreamOf(`${header}\n${row}\n`, 64);
    },
  },
  {
    // Delivery-shape independence: the header and an unterminated giant field
    // arrive in a SINGLE data event (a lone push, or any source with a read
    // buffer larger than the span). The guard scans within that one chunk --
    // resetting the run at the header's newline, then accumulating the field past
    // the ceiling -- so a chunk holding both a terminator and an over-ceiling
    // tail still trips. streamOf pushes the entire content as one event.
    label: "a giant field arriving in one data event fails fast",
    makeStream: (ceiling) =>
      streamOf(`name,dob\nAlice,${"y".repeat(ceiling * 4)}`),
  },
];

const ceilingGuardWrappers: Array<{
  label: string;
  run: (stream: Readable, ceiling: number) => Promise<unknown>;
}> = [
  {
    label: "loadCSVColumnSample",
    run: (stream, ceiling) =>
      loadCSVColumnSample(stream, pickDob, 1000, ceiling),
  },
  {
    label: "loadCSVFile",
    run: (stream, ceiling) => loadCSVFile(stream, ceiling),
  },
];

for (const wrapper of ceilingGuardWrappers) {
  test.each(ceilingTripScenarios)(
    `${wrapper.label}: $label`,
    async ({ makeStream }) => {
      const ceiling = 512;
      await expect(wrapper.run(makeStream(ceiling), ceiling)).rejects.toThrow(
        /single-line limit/,
      );
    },
  );
}

test("loadCSVColumnSample: a well-formed input under the ceiling reads unchanged", async () => {
  // The ceiling leaves a normal input untouched: the same header, sampled column,
  // and bounded sample as without it, even delivered in tiny chunks (lines split
  // mid-field across reads) so the per-line span reset is exercised.
  const csv =
    "first_name,dob,ssn\n" + "Alice,1990-01-02,111\n" + "Bob,1985-12-31,222\n";
  const { columns, sampledColumn, sample } = await loadCSVColumnSample(
    chunkedStreamOf(csv, 8),
    pickDob,
    1000,
    256,
  );
  expect(columns).toEqual(["first_name", "dob", "ssn"]);
  expect(sampledColumn).toBe("dob");
  expect(sample).toEqual(["1990-01-02", "1985-12-31"]);
});

test("loadCSVColumnSample: the default ceiling is well above a realistic header", () => {
  // A guard on the constant itself: 8 MiB must clear any realistic operator CSV
  // (a wide header here is tens of KiB) so a well-formed input never trips.
  const header = Array.from({ length: 2000 }, (_v, i) => `column_${i}`).join(
    ",",
  );
  expect(Buffer.byteLength(header)).toBeLessThan(CSV_LINE_BYTE_CEILING);
});

test("loadCSVColumnSample: a header split across stream chunks is read whole", async () => {
  // A header longer than one stream read arrives split across chunks, so the
  // first chunk has no fields yet. The loader must wait for the complete
  // header rather than committing to the first chunk's empty field list -- else
  // it returns an empty header and init's inference silently diverges from the
  // full read. The header here (~8000 columns) far exceeds the 16 KiB piece size.
  const cols = Array.from({ length: 8000 }, (_v, i) =>
    i === 4000 ? "dob" : `column_${i}`,
  );
  const header = cols.join(",");
  expect(Buffer.byteLength(header)).toBeGreaterThan(16384);
  const row = cols.map((c) => (c === "dob" ? "1990-01-02" : "x")).join(",");
  const csv = `${header}\n${row}\n${row}\n`;

  const { columns, sampledColumn, sample } = await loadCSVColumnSample(
    chunkedStreamOf(csv, 16384),
    pickDob,
    1000,
  );
  expect(columns).toHaveLength(8000);
  expect(columns).toContain("dob");
  expect(sampledColumn).toBe("dob");
  expect(sample).toEqual(["1990-01-02", "1990-01-02"]);
});

test("loadCSVFile: destroys the source stream once the ceiling aborts the read", async () => {
  // On a ceiling trip the guard destroys the source itself (raising the error
  // through PapaParse), and the error path releases it again; either way the stream
  // is destroyed rather than leaked until GC. The spy fires on the guard's destroy.
  const ceiling = 512;
  const stream = chunkedStreamOf("x".repeat(ceiling * 4), 64);
  const destroySpy = vi.spyOn(stream, "destroy");
  await expect(loadCSVFile(stream, ceiling)).rejects.toThrow(
    /single-line limit/,
  );
  expect(destroySpy).toHaveBeenCalled();
});

test("loadCSVFile: a well-formed input under the ceiling reads unchanged", async () => {
  // The ceiling leaves a normal input untouched: the same header and every parsed
  // row as without it, even delivered in tiny chunks (lines split mid-field across
  // reads) so the per-line span reset is exercised. Pins both data and meta.fields
  // against the pre-ceiling behavior.
  const csv =
    "first_name,dob,ssn\n" + "Alice,1990-01-02,111\n" + "Bob,1985-12-31,222\n";
  const result = await loadCSVFile(chunkedStreamOf(csv, 8), 256);
  expect(result.meta.fields).toEqual(["first_name", "dob", "ssn"]);
  expect(result.data).toEqual([
    { first_name: "Alice", dob: "1990-01-02", ssn: "111" },
    { first_name: "Bob", dob: "1985-12-31", ssn: "222" },
  ]);
});

// The row-level fault gate. Every shape below is driven through the REAL parser
// rather than a synthesized error list: the whole finding was that PapaParse
// reports these on `results.errors` and parses on, so what matters is what the
// parser itself does with the bytes. Each is run through both drivers over the
// shared runner, since a caller of either would otherwise read a dataset that
// differs from its file.
const rowFaultScenarios: Array<{ label: string; csv: string }> = [
  {
    // One unterminated quote swallows the rest of the file into a single field:
    // PapaParse reports MissingQuotes + TooFewFields and yields ONE row for a
    // three-row file -- the stray-quote export that collapses a nightly CSV.
    label: "an unterminated quote",
    csv: 'name,dob\n"Alice,1990-01-02\nBob,1985-12-31\nCarol,1979-05-06\n',
  },
  {
    // A row with more fields than the header: PapaParse reports TooManyFields and
    // parks the surplus in __parsed_extra, which normalization then drops -- the
    // values disappear with no other trace.
    label: "a row with more fields than the header",
    csv: "name,dob\nAlice,1990-01-02\nBob,1985-12-31,extra\n",
  },
  {
    // A row missing its last column: PapaParse reports TooFewFields and returns a
    // row whose trailing column is simply absent, so a by-name read of it is
    // undefined and a positional consumer reads the row's own index in its place.
    label: "a row missing its last column",
    csv: "name,dob,ssn\nAlice,1990-01-02,111\nBob,1985-12-31\n",
  },
];

test("a row fault in a file read by the wrong delimiter names the file's separator", async () => {
  await expect(
    loadCSVFile(Readable.from(["name;city\nAnn;Lee, MA\n"])),
  ).rejects.toThrow(
    'CSV parse failed: the file\'s fields are separated by ";", and it was ' +
      'read with another delimiter. Set the CSV delimiter to ";", or to ' +
      "`detect`, and try again.",
  );
});

const faultGateDrivers: Array<{
  label: string;
  run: (stream: Readable) => Promise<unknown>;
}> = [
  { label: "loadCSVFile", run: (stream) => loadCSVFile(stream, 4096) },
  {
    label: "streamCSVRows",
    run: (stream) => streamCSVRows(stream, () => undefined, 4096),
  },
];

for (const driver of faultGateDrivers) {
  test.each(rowFaultScenarios)(
    `${driver.label}: $label rejects rather than yielding altered rows`,
    async ({ csv }) => {
      await expect(driver.run(streamOf(csv))).rejects.toBeInstanceOf(
        CsvRowParseError,
      );
    },
  );
}

test("loadCSVFile: the fault refusal names the data row and the parser's reason", async () => {
  // The operator reading an unattended run's log needs the row and the reason; the
  // row is PapaParse's 0-based data-row index reported 1-based, so the second data
  // row of the file is reported as row 2.
  const csv = "name,dob,ssn\nAlice,1990-01-02,111\nBob,1985-12-31\n";
  await expect(loadCSVFile(streamOf(csv), 4096)).rejects.toThrow(
    /data row 2: Too few fields: expected 3 fields but parsed 2 \(TooFewFields\)/,
  );
});

test("loadCSVFile: a fault refusal is a UsageError, so the CLI exits 64", async () => {
  // The 64-vs-69 split is by class: a malformed input file is bad input, not a
  // transport failure.
  const csv = 'name,dob\n"Alice,1990-01-02\nBob,1985-12-31\n';
  await expect(loadCSVFile(streamOf(csv), 4096)).rejects.toBeInstanceOf(
    UsageError,
  );
});

test("loadCSVFile: a fault in a later chunk still refuses the read", async () => {
  // The gate runs per chunk, so a fault beyond the first chunk must refuse just as
  // one in it does -- the realistic shape, since a nightly export's stray quote is
  // nowhere near the head of the file. Delivered in tiny pieces so the faulting row
  // lands in a later chunk.
  const rows = Array.from(
    { length: 200 },
    (_v, i) => `Person${i},1990-01-0${(i % 9) + 1}`,
  ).join("\n");
  const csv = `name,dob\n${rows}\nTrailing,1990-01-01,surplus\n`;
  await expect(
    loadCSVFile(chunkedStreamOf(csv, 32), 4096),
  ).rejects.toBeInstanceOf(CsvRowParseError);
});

test("streamCSVRows: the faulting chunk's rows never reach the consumer", async () => {
  // A streaming consumer accumulates as it goes, so the gate must refuse BEFORE
  // handing over the chunk that holds the fault; the rows it would have added are
  // exactly the altered ones.
  const csv = "name,dob\nAlice,1990-01-02\nBob,1985-12-31,surplus\n";
  const seen: Array<CSVRow> = [];
  await expect(
    streamCSVRows(streamOf(csv), (rows) => seen.push(...rows), 4096),
  ).rejects.toBeInstanceOf(CsvRowParseError);
  expect(seen).toEqual([]);
});

test("loadCSVFile: destroys the source stream once a row fault aborts the read", async () => {
  // The fault path aborts the parse mid-file, so it owns releasing the source: an
  // fs.createReadStream descriptor would otherwise linger until GC.
  const stream = streamOf("name,dob\nAlice,1990-01-02,surplus\n");
  const destroySpy = vi.spyOn(stream, "destroy");
  await expect(loadCSVFile(stream, 4096)).rejects.toBeInstanceOf(
    CsvRowParseError,
  );
  expect(destroySpy).toHaveBeenCalled();
});

test("loadCSVFile: a single-column file reads despite PapaParse's delimiter warning", async () => {
  // PapaParse cannot auto-detect a delimiter in a one-column file and reports
  // UndetectableDelimiter having defaulted to a comma -- a warning about the
  // detection, not about the rows, and a single identifier column is an ordinary
  // operator input. The gate's benign-code allowlist is what keeps it readable.
  const result = await loadCSVFile(streamOf("id\n1\n2\n"), 4096);
  expect(result.meta.fields).toEqual(["id"]);
  expect(result.data).toEqual([{ id: "1" }, { id: "2" }]);
});

test("loadCSVFile: a header-only file parses to zero rows rather than refusing", async () => {
  // Emptiness is not a parse fault: PapaParse reports nothing and the file is
  // well-formed, so the loader returns the header and no rows. Refusing to RUN on
  // an empty dataset is the CLI input loader's gate, not this one's.
  const result = await loadCSVFile(streamOf("name,dob\n"), 4096);
  expect(result.meta.fields).toEqual(["name", "dob"]);
  expect(result.data).toEqual([]);
});

// The non-stream (browser File) bound. loadCSVFile's data-event counter is inert
// for a File, which exposes no data events, so the leading-line pre-read enforces
// the ceiling there instead. These exercise the pre-read directly; the end-to-end
// parse of a real File is pinned in apps/web's browser suite.

test("assertLeadingLineWithinByteCeiling: a File whose leading line exceeds the ceiling rejects", async () => {
  // No terminator anywhere and a body past the ceiling: the header (here, the whole
  // file) is one over-ceiling line, so the pre-read rejects before any parse.
  const ceiling = 512;
  const file = new File(["x".repeat(ceiling * 2)], "huge.csv");
  await expect(
    assertLeadingLineWithinByteCeiling(file, ceiling),
  ).rejects.toThrow(/single-line limit/);
});

test("assertLeadingLineWithinByteCeiling: an oversized header preceding a terminator rejects", async () => {
  // The first terminator exists but sits past the ceiling: the leading line (the
  // header) alone exceeds it, so the pre-read still rejects.
  const ceiling = 512;
  const file = new File([`${"h".repeat(ceiling * 2)}\nrow\n`], "wide.csv");
  await expect(
    assertLeadingLineWithinByteCeiling(file, ceiling),
  ).rejects.toThrow(/single-line limit/);
});

test("assertLeadingLineWithinByteCeiling: a terminator within the ceiling resolves despite a huge body", async () => {
  // Only the LEADING line is gated: a short header terminates early, so a body far
  // past the ceiling (a later-row span, left to the intake cap) reads through.
  const ceiling = 512;
  const file = new File([`name,dob\n${"y".repeat(ceiling * 8)}`], "ok.csv");
  await expect(
    assertLeadingLineWithinByteCeiling(file, ceiling),
  ).resolves.toBeUndefined();
});

test("assertLeadingLineWithinByteCeiling: a File no larger than the ceiling is not read", async () => {
  // A file that cannot hold an over-ceiling line is passed through without a read,
  // so the common case pays nothing -- pinned by spying on slice().
  const ceiling = 512;
  const file = new File(["x".repeat(ceiling)], "small.csv");
  const sliceSpy = vi.spyOn(file, "slice");
  await expect(
    assertLeadingLineWithinByteCeiling(file, ceiling),
  ).resolves.toBeUndefined();
  expect(sliceSpy).not.toHaveBeenCalled();
});

test("assertLeadingLineWithinByteCeiling: a non-sliceable input (a stream) is inert", async () => {
  // A Node stream has no Blob read surface; it is bounded by the data-event counter
  // instead, so the pre-read returns at once rather than mis-handling it.
  await expect(
    assertLeadingLineWithinByteCeiling(streamOf("a,b\n1,2\n"), 512),
  ).resolves.toBeUndefined();
});

// The cases above use a tiny ceiling, so `limit` stays under the helper's
// 256 KiB head window and only the head read runs. These two reach the tail
// read (the `limit > window` branch) with a ceiling above that window,
// which the small-ceiling cases never exercise -- the path where a
// head/tail boundary off-by-one could wrongly reject a valid file, the one
// false-positive direction this check must avoid.
const HEAD_WINDOW = 256 * 1024;

test("assertLeadingLineWithinByteCeiling: a terminator past the first read window is still found", async () => {
  // A header that terminates only after the head window but within the ceiling must
  // resolve: the head/tail split must drop no bytes at the boundary, so a
  // legitimate large header is never wrongly rejected.
  const ceiling = 2 * HEAD_WINDOW;
  const headerLen = HEAD_WINDOW + 4096; // past the head window, well under the ceiling
  const file = new File(
    [`${"h".repeat(headerLen)}\n${"v".repeat(HEAD_WINDOW)}`],
    "wide-header.csv",
  );
  expect(file.size).toBeGreaterThan(ceiling);
  await expect(
    assertLeadingLineWithinByteCeiling(file, ceiling),
  ).resolves.toBeUndefined();
});

test("assertLeadingLineWithinByteCeiling: a no-terminator file over a ceiling above the window rejects via the tail read", async () => {
  // The reject path through the tail read: with the ceiling above the head window
  // and no terminator anywhere, head and tail are both scanned and then it rejects.
  const ceiling = 2 * HEAD_WINDOW;
  const file = new File(["x".repeat(ceiling * 2)], "huge.csv");
  await expect(
    assertLeadingLineWithinByteCeiling(file, ceiling),
  ).rejects.toThrow(/single-line limit/);
});

test("loadCSVFile: a browser File with a no-newline leading line over the ceiling fails fast", async () => {
  // Wires the pre-read into loadCSVFile end to end: the File the web caller passes
  // rejects before parsing, so openCSVSource never opens a decode source. This
  // bounds the web path, which exposes no `data` events for the stream guard.
  const ceiling = 512;
  const file = new File(["x".repeat(ceiling * 2)], "data.csv", {
    type: "text/csv",
  });
  await expect(loadCSVFile(file, ceiling)).rejects.toThrow(/single-line limit/);
});

// The stream guard's run accounting, exercised directly against a fake stream
// source so the cases PapaParse's row splitting cannot reach -- CR-only endings,
// and an over-ceiling run terminated LATER in the same chunk (the inner-overflow
// path, which must trip rather than be forgiven by that later terminator) -- are
// pinned. A false positive (tripping a valid stream) is the dangerous direction;
// these confirm well-formed input never trips.

/**
 * A stand-in for the Node stream the guard attaches to: it captures the guard's
 * `data` listener so the test can feed chunks, and records destroy() calls (the
 * trip). Mirrors only the public surface the guard touches (on/removeListener/
 * destroy), no real stream.
 */
function fakeGuardSource() {
  let listener: ((chunk: Buffer | string) => void) | undefined;
  const destroyedWith: Array<Error | undefined> = [];
  const source = {
    on(_event: "data", l: (chunk: Buffer | string) => void) {
      listener = l;
    },
    removeListener() {
      listener = undefined;
    },
    destroy(error?: Error) {
      destroyedWith.push(error);
    },
  };
  return {
    source,
    push: (chunk: Buffer | string) => listener?.(chunk),
    tripped: () => destroyedWith.length > 0,
    trippedMessage: () => destroyedWith[0]?.message,
  };
}

test("guardStreamLineByteCeiling: well-formed CRLF lines under the ceiling do not trip", () => {
  const g = fakeGuardSource();
  guardStreamLineByteCeiling(g.source, 16);
  g.push(Buffer.from("a,b\r\n"));
  g.push(Buffer.from("c,d\r\n"));
  g.push(Buffer.from("ee,ff\r\n"));
  expect(g.tripped()).toBe(false);
});

test("guardStreamLineByteCeiling: CR-only line endings reset the run like LF/CRLF", () => {
  // Lines separated only by CR (0x0d), each well under the ceiling, total far over.
  // PapaParse's row splitting never exercises a lone CR, so the guard owns this.
  const g = fakeGuardSource();
  guardStreamLineByteCeiling(g.source, 8);
  g.push(Buffer.from("ab\rcd\ref\rgh\r"));
  expect(g.tripped()).toBe(false);
});

test("guardStreamLineByteCeiling: LF and CR mixed in one chunk each reset the run, and a long run between them trips", () => {
  const passes = fakeGuardSource();
  guardStreamLineByteCeiling(passes.source, 8);
  passes.push(Buffer.from("aa\nbbbbbbbb\rcc\r\ndddddddd\nee"));
  expect(passes.tripped()).toBe(false);

  const trips = fakeGuardSource();
  guardStreamLineByteCeiling(trips.source, 8);
  trips.push(Buffer.from("aa\rbb\nccccccccc\r\ndd"));
  expect(trips.tripped()).toBe(true);
});

test("guardStreamLineByteCeiling: a chunk of LF lines is searched for CR once, not once a line", () => {
  const g = fakeGuardSource();
  guardStreamLineByteCeiling(g.source, 16);
  const lines = 1000;
  const chunk = Buffer.from("a,b\n".repeat(lines));
  const searches = new Map<number, number>();
  const indexOf = chunk.indexOf.bind(chunk);
  chunk.indexOf = ((value: number, from?: number) => {
    searches.set(value, (searches.get(value) ?? 0) + 1);
    return indexOf(value, from);
  }) as typeof chunk.indexOf;
  g.push(chunk);
  expect(g.tripped()).toBe(false);
  expect(searches.get(0x0d)).toBe(1);
  expect(searches.get(0x0a)).toBe(lines);
});

test("guardStreamLineByteCeiling: an over-ceiling run terminated later in the same chunk still trips", () => {
  // The inner-overflow path: the over-ceiling segment must trip BEFORE the
  // terminator that follows it in the same chunk resets the run -- otherwise an
  // oversized-but-terminated leading line would be silently forgiven.
  const g = fakeGuardSource();
  const ceiling = 10;
  guardStreamLineByteCeiling(g.source, ceiling);
  g.push(Buffer.from(`${"x".repeat(ceiling + 2)}\nshort\n`));
  expect(g.tripped()).toBe(true);
  expect(g.trippedMessage()).toMatch(/single-line limit/);
});

test("guardStreamLineByteCeiling: an over-ceiling run accumulated across chunks trips before a later terminator", () => {
  // The same inner overflow, but the run continues across `data` events: the bytes
  // that cross the ceiling arrive in a later chunk, ahead of that chunk's terminator.
  const g = fakeGuardSource();
  guardStreamLineByteCeiling(g.source, 10);
  g.push(Buffer.from("xxxxxxx")); // run = 7, no terminator
  expect(g.tripped()).toBe(false);
  g.push(Buffer.from("xxxx\ny")); // 4 more before the \n -> run = 11 > 10
  expect(g.tripped()).toBe(true);
  expect(g.trippedMessage()).toMatch(/single-line limit/);
});

test("guardStreamLineByteCeiling: a line of exactly the ceiling passes, one byte over trips", () => {
  // The terminator byte is not counted, so content == ceiling is accepted and
  // content == ceiling + 1 trips -- the same boundary the pre-read uses.
  const atCeiling = fakeGuardSource();
  guardStreamLineByteCeiling(atCeiling.source, 10);
  atCeiling.push(Buffer.from(`${"x".repeat(10)}\n`));
  expect(atCeiling.tripped()).toBe(false);

  const overCeiling = fakeGuardSource();
  guardStreamLineByteCeiling(overCeiling.source, 10);
  overCeiling.push(Buffer.from(`${"x".repeat(11)}\n`));
  expect(overCeiling.tripped()).toBe(true);
});

test("guardStreamLineByteCeiling: many short lines whose total exceeds the ceiling do not trip", () => {
  // The run resets at every terminator, so cumulative bytes far over the ceiling are
  // fine. Pushes strings to exercise the Buffer.from(chunk) path.
  const g = fakeGuardSource();
  guardStreamLineByteCeiling(g.source, 8);
  for (let i = 0; i < 100; i++) g.push("ab,cd\n");
  expect(g.tripped()).toBe(false);
});

test("guardStreamLineByteCeiling: the detach function stops further scanning", () => {
  const g = fakeGuardSource();
  const detach = guardStreamLineByteCeiling(g.source, 8);
  detach();
  g.push(Buffer.from("x".repeat(100))); // would trip if still attached
  expect(g.tripped()).toBe(false);
});

test("guardStreamLineByteCeiling: a non-stream source (no `on`) is inert", () => {
  // A browser File has no `on`; the guard returns a no-op detach and never touches
  // it (that path is bounded by assertLeadingLineWithinByteCeiling instead).
  let destroyed = false;
  const detach = guardStreamLineByteCeiling(
    {
      destroy: () => {
        destroyed = true;
      },
    },
    8,
  );
  detach();
  expect(destroyed).toBe(false);
});

// Characters the header transform removes, written as escapes so the source of
// a test about invisible characters is readable: three bidi controls, and a tab
// and an escape from the C0 half of the class.
const RLO = "\u202e";
const PDI = "\u2069";
const LRI = "\u2066";
const TAB = "\u0009";
const ESC = "\u001b";

test("the header transform removes bidi controls and reports their positions", async () => {
  const result = await loadCSVFile(
    streamOf(`id,na${RLO}me,${LRI}dob${PDI}\n1,alice,1990-01-02\n`),
  );
  expect(result.meta.fields).toEqual(["id", "name", "dob"]);
  expect(result.meta.sanitizedColumnPositions).toEqual([2, 3]);
});

test("the header transform removes the C0 controls too", async () => {
  // The class the terms name shape refuses, not the bidi half alone: a tab
  // inside a name is what an operator's own export produces, and it reaches the
  // schema as a name only if this read leaves it there.
  const result = await loadCSVFile(
    streamOf(`id,date${TAB}of${TAB}birth,ci${ESC}ty\n1,1990-01-02,Rome\n`),
  );
  expect(result.meta.fields).toEqual(["id", "dateofbirth", "city"]);
  expect(result.meta.sanitizedColumnPositions).toEqual([2, 3]);
  expect(result.data).toEqual([
    { id: "1", dateofbirth: "1990-01-02", city: "Rome" },
  ]);
});

test("a name of C0 controls alone reaches the unnamed-column refusal", async () => {
  // The empty-name consequence holds for the widened class as it does for the
  // bidi half: the column comes back unnamed, reported at its position.
  const result = await loadCSVFile(streamOf(`id,${TAB}${ESC}\n1,2\n`));
  expect(result.meta.fields).toEqual(["id", ""]);
  expect(result.meta.sanitizedColumnPositions).toEqual([2]);
});

test("a header holding none of the class reports no stripped position", async () => {
  const result = await loadCSVFile(streamOf("id,prénom,姓名\n1,alice,x\n"));
  expect(result.meta.fields).toEqual(["id", "prénom", "姓名"]);
  expect(result.meta.sanitizedColumnPositions).toEqual([]);
});

test("the rows are keyed by the stripped name, so no values are lost", async () => {
  // PapaParse keys each row object by the header string the transform returns, so
  // the strip at the parse boundary needs no re-keying pass; a strip applied after
  // the parse would leave every value under the raw key.
  const result = await loadCSVFile(
    streamOf(`na${RLO}me,dob\nalice,1990-01-02\nbob,1985-12-31\n`),
  );
  expect(result.data).toEqual([
    { name: "alice", dob: "1990-01-02" },
    { name: "bob", dob: "1985-12-31" },
  ]);
});

test("a name stripped to nothing reaches the unnamed-column refusal", async () => {
  // Not special-cased by the transform: an all-control header becomes the empty
  // name every intake already refuses.
  const result = await loadCSVFile(streamOf(`id,${RLO}${PDI}\n1,2\n`));
  expect(result.meta.fields).toEqual(["id", ""]);
  expect(result.meta.sanitizedColumnPositions).toEqual([2]);
});

test("a name stripped onto another column keeps both columns' values", async () => {
  // Not special-cased by the transform either: the collision meets PapaParse's
  // own duplicate-header renaming, so the second column's values stay reachable
  // under the renamed name rather than overwriting the first column's. `name_1`
  // is the pinned PapaParse's own rename, measured by driving it, and a header
  // holding two identical names to begin with reaches the same one.
  const collided = await loadCSVFile(streamOf(`na${RLO}me,name\nalice,bob\n`));
  expect(collided.meta.fields).toEqual(["name", "name_1"]);
  expect(collided.data).toEqual([{ name: "alice", name_1: "bob" }]);
  expect(collided.meta.sanitizedColumnPositions).toEqual([1]);

  const alreadyDuplicate = await loadCSVFile(
    streamOf("name,name\nalice,bob\n"),
  );
  expect(alreadyDuplicate.meta.fields).toEqual(collided.meta.fields);
  expect(alreadyDuplicate.data).toEqual(collided.data);
});

test("both drivers strip the same header and report the same positions", async () => {
  const csv = `id,na${RLO}me,dob\n1,alice,1990-01-02\n`;
  const full = await loadCSVFile(streamOf(csv));
  const streamed = await streamCSVRows(streamOf(csv), () => undefined);
  expect(streamed.columns).toEqual(full.meta.fields);
  expect(streamed.sanitizedColumnPositions).toEqual(
    full.meta.sanitizedColumnPositions,
  );
});

test("loadCSVColumnSample reads the stripped header the exchange keys on", async () => {
  const sampled = await loadCSVColumnSample(
    streamOf(`id,d${RLO}ob\n1,1990-01-02\n2,1985-12-31\n`),
    (columns) => columns[1],
    10,
  );
  expect(sampled.columns).toEqual(["id", "dob"]);
  expect(sampled.sampledColumn).toBe("dob");
  expect(sampled.sample).toEqual(["1990-01-02", "1985-12-31"]);
});

/** A header and `count` numbered rows. */
function numberedRows(count: number): string {
  const rows = Array.from({ length: count }, (_unused, i) => `${i},row ${i}\n`);
  return `id,name\n${rows.join("")}`;
}

test("loadCSVFirstRows: the header and the first rows, equal to a whole read's", async () => {
  const read = await loadCSVFirstRows(streamOf(numberedRows(20)), 5);
  const whole = await loadCSVFile(streamOf(numberedRows(20)));
  expect(read.columns).toEqual(["id", "name"]);
  expect(read.rows).toHaveLength(5);
  expect(read).toEqual(firstRowsOf(whole.meta.fields ?? [], whole.data, 5));
});

test("loadCSVFirstRows: the limit holds where the rows arrive in small chunks", async () => {
  const read = await loadCSVFirstRows(chunkedStreamOf(numberedRows(20), 7), 5);
  expect(read.rows).toEqual(
    [0, 1, 2, 3, 4].map((i) => [String(i), `row ${i}`]),
  );
});

test("loadCSVFirstRows: stops and closes the source rather than reading to its end", async () => {
  const endless = new Readable({
    read() {
      this.push(Buffer.from("1,again\n".repeat(1000)));
    },
  });
  endless.unshift(Buffer.from("id,name\n"));
  const read = await loadCSVFirstRows(endless, 5);
  expect(read.rows).toHaveLength(5);
  expect(endless.destroyed).toBe(true);
});

test("loadCSVFirstRows: a browser File is read the same way", async () => {
  const file = new File([numberedRows(20)], "people.csv");
  const read = await loadCSVFirstRows(
    file as unknown as Parameters<typeof loadCSVFirstRows>[0],
    5,
  );
  expect(read.rows).toHaveLength(5);
});

test("loadCSVFirstRows: fewer rows than the limit, none, and an empty file", async () => {
  expect((await loadCSVFirstRows(streamOf("a,b\n1,2\n"), 5)).rows).toEqual([
    ["1", "2"],
  ]);
  expect(await loadCSVFirstRows(streamOf("a,b\n"), 5)).toEqual({
    columns: ["a", "b"],
    rows: [],
  });
  expect((await loadCSVFirstRows(streamOf(""), 5)).columns).toEqual([]);
});

test("loadCSVFirstRows: takes the delimiter named, and refuses a faulted row", async () => {
  expect(
    (await loadCSVFirstRows(streamOf("a\tb\n1\t2\n"), 5, "\t")).rows,
  ).toEqual([["1", "2"]]);
  await expect(
    loadCSVFirstRows(streamOf("a,b\n1,2,3\n"), 5),
  ).rejects.toBeInstanceOf(CsvRowParseError);
});

type FirstRowsSource = Parameters<typeof loadCSVFirstRows>[0];

const firstRowsSources: Array<[string, (content: string) => FirstRowsSource]> =
  [
    ["a Node stream", (content) => streamOf(content)],
    [
      "a File",
      (content) =>
        new File([content], "input.csv") as unknown as FirstRowsSource,
    ],
  ];

/** Data rows `from` to `to`, one line each. */
function idRows(from: number, to: number): string {
  let rows = "";
  for (let i = from; i <= to; i += 1) rows += `${i},row ${i}\n`;
  return rows;
}

const firstFive = {
  columns: ["id", "name"],
  rows: [1, 2, 3, 4, 5].map((i) => [String(i), `row ${i}`]),
};

test.each(firstRowsSources)(
  "loadCSVFirstRows: blank lines among the first rows are not rows, from %s",
  async (_name, sourceOf) => {
    for (const content of [
      `id,name\n${idRows(1, 2)}\n${idRows(3, 8)}`,
      `id,name\n${"\n".repeat(12)}${idRows(1, 5)}`,
      `\n\nid,name\n${idRows(1, 1)}\n\n${idRows(2, 7)}`,
    ]) {
      expect(await loadCSVFirstRows(sourceOf(content), 5)).toEqual(firstFive);
    }
  },
);

test.each(firstRowsSources)(
  "loadCSVFirstRows: a fault after the rows is not reported, from %s",
  async (_name, sourceOf) => {
    for (const faulted of [
      "6,row 6,extra\n",
      "6\n",
      '6,"row"6\n',
      '6,"unterminated\n',
    ]) {
      const content = `id,name\n\n${idRows(1, 5)}${faulted}${idRows(7, 8)}`;
      await expect(loadCSVFile(sourceOf(content))).rejects.toBeInstanceOf(
        CsvRowParseError,
      );
      expect(await loadCSVFirstRows(sourceOf(content), 5)).toEqual(firstFive);
    }
  },
);

test.each(firstRowsSources)(
  "loadCSVFirstRows: a fault within the rows fails the read, from %s",
  async (_name, sourceOf) => {
    for (const content of [
      `id,name\n\n\n${idRows(1, 4)}5,row 5,extra\n${idRows(6, 8)}`,
      `id,name\n${idRows(1, 4)}5,"row"5\n${idRows(6, 8)}`,
      `id,name\n${idRows(1, 2)}3,"unterminated\n${idRows(4, 8)}`,
      `id,"name"x\n${idRows(1, 8)}`,
      `id,"name\n${idRows(1, 8)}`,
    ]) {
      await expect(
        loadCSVFirstRows(sourceOf(content), 5),
      ).rejects.toBeInstanceOf(CsvRowParseError);
    }
  },
);

test.each(firstRowsSources)(
  "loadCSVFirstRows: splits rows at the newline the whole read uses, from %s",
  async (_name, sourceOf) => {
    // Five rows with bare CRs outnumber the CRLFs among the first six lines,
    // so a newline guessed from those lines alone differs from the file's.
    for (const [header, lead, cells] of [
      ["note", "", ["a\rb\rc"]],
      ["id,note", "1,", ["1", "a\rb\rc"]],
    ] as const) {
      const content = `${header}\r\n${`${lead}a\rb\rc\r\n`.repeat(5)}${`${lead}plain\r\n`.repeat(100)}`;
      const whole = await loadCSVFile(sourceOf(content));
      const expected = firstRowsOf(whole.meta.fields ?? [], whole.data, 5);
      expect(expected.rows).toEqual(Array.from({ length: 5 }, () => cells));
      expect(await loadCSVFirstRows(sourceOf(content), 5)).toEqual(expected);
    }
  },
);

test("loadCSVFirstRows: equals a whole read's however the text is split", async () => {
  const content =
    'id;id;note\r\n\r\n1;a;"two\r\nlines"\r\n2;b;"a ""b"""\r\n\r\n' +
    "3;c;x\r\n4;d;y\r\n5;e;z\r\n6;f;w";
  const whole = await loadCSVFile(
    streamOf(content),
    CSV_LINE_BYTE_CEILING,
    "detect",
  );
  const expected = firstRowsOf(whole.meta.fields ?? [], whole.data, 5);
  expect(expected.rows).toHaveLength(5);
  for (const pieceSize of [1, 7, content.length]) {
    expect(
      await loadCSVFirstRows(chunkedStreamOf(content, pieceSize), 5, "detect"),
    ).toEqual(expected);
  }
});

test("loadCSVFirstRows: stops reading a large File once it holds the rows", async () => {
  let pulls = 0;
  let cancelled = false;
  const encoder = new TextEncoder();
  const file = new File(["id,name\n"], "large.csv");
  Object.defineProperty(file, "stream", {
    value: () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`id,name\n\n${idRows(1, 3)}`));
        },
        pull(controller) {
          pulls += 1;
          controller.enqueue(encoder.encode(idRows(4, 1000)));
        },
        cancel() {
          cancelled = true;
        },
      }),
  });
  expect(await loadCSVFirstRows(file as unknown as FirstRowsSource, 5)).toEqual(
    firstFive,
  );
  expect(cancelled).toBe(true);
  expect(pulls).toBeLessThan(5);
});

test.each(firstRowsSources)(
  "loadCSVFirstRows: holds the single-line byte ceiling, from %s",
  async (_name, sourceOf) => {
    await expect(
      loadCSVFirstRows(sourceOf("a".repeat(100)), 5, undefined, 16),
    ).rejects.toBeInstanceOf(CsvLineByteCeilingError);
  },
);
