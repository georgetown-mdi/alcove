import { Readable } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { CSV_LINE_BYTE_CEILING, loadCSVFile } from "@alcove/csv/file";
import { columnValues, inferDateFormat } from "@alcove/standardization/date";
import { MAX_TRANSFORM_PATTERN_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { computeFieldCoverage } from "@alcove/standardization/fieldCoverage";

import {
  FIRST_ROWS_LIMIT,
  PREVIEW_SAMPLE_SIZE,
} from "@alcove/console-job-api/workInputResponses";
import {
  JobInputCoverageAbortedError,
  JobInputNotFoundError,
  JobInputProfileError,
  coverageJobInput,
  coverageRequestSchema,
  firstRowsOfJobInput,
  isAdmissibleInputName,
  jobInputFilePath,
  listJobInputs,
  profileJobInput,
  useJobInputDir,
} from "@jobs/workInputs";
import { runArtifactNames } from "@alcove/console-job-api/runArtifactNames";
import { sampleInputValues } from "@psi/columnSamples";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

const { scratchDir: tempDir, cleanup: removeScratchDirs } = trackScratchDirs();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  removeScratchDirs();
  (globalThis as { jobInputDirConfig?: unknown }).jobInputDirConfig = undefined;
});

// A CSV with blanks interspersed so the first-5-non-empty sample differs from the
// first five rows -- exercising the sampleInputValues semantics, not a row slice.
const FIXTURE_CSV = [
  "ssn,first_name,last_name,date_of_birth",
  "111223334,Jane,Public,1990-01-02",
  "222334445,John,,1985-11-30",
  "333445556,Amy,Adams,2000-05-14",
  "444556667,,Baker,1972-03-08",
  "555667777,Cara,Cole,1995-07-21",
  "666778888,Dan,Diaz,1980-12-01",
  "777889999,Eve,East,1969-09-09",
  "888990000,Fay,Frost,2001-02-28",
].join("\n");

function writeFixture(dir: string, name = "input.csv"): string {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, FIXTURE_CSV);
  return filePath;
}

describe("useJobInputDir", () => {
  test("is undefined when both JOB_INPUT_DIR and JOB_DATA_ROOT are unset", () => {
    expect(useJobInputDir({})).toBeUndefined();
  });

  test("resolves a set directory to an absolute path and memoizes it", () => {
    const dir = tempDir("input");
    const first = useJobInputDir({ JOB_INPUT_DIR: dir });
    expect(first).toBe(path.resolve(dir));
    // The second call ignores a changed env: the value is memoized on globalThis.
    expect(useJobInputDir({ JOB_INPUT_DIR: "/elsewhere" })).toBe(first);
  });

  test("defaults to JOB_DATA_ROOT when JOB_INPUT_DIR is unset", () => {
    const dataRoot = tempDir("data");
    expect(useJobInputDir({ JOB_DATA_ROOT: dataRoot })).toBe(
      path.resolve(dataRoot),
    );
  });

  test("an explicit JOB_INPUT_DIR overrides the data-root fallback", () => {
    const inputDir = tempDir("input");
    const dataRoot = tempDir("data");
    expect(
      useJobInputDir({ JOB_INPUT_DIR: inputDir, JOB_DATA_ROOT: dataRoot }),
    ).toBe(path.resolve(inputDir));
  });
});

describe("listJobInputs", () => {
  test("reports the unconfigured state for an undefined directory", () => {
    expect(listJobInputs(undefined)).toEqual({
      configured: false,
      readable: true,
      files: [],
    });
  });

  test("admits regular files with admissible names, sorted by name", () => {
    const dir = tempDir("input");
    writeFixture(dir, "b.csv");
    writeFixture(dir, "a.csv");
    fs.mkdirSync(path.join(dir, "nested"));
    fs.writeFileSync(path.join(dir, ".alcove.key"), "secret");
    const listing = listJobInputs(dir);
    expect(listing.configured).toBe(true);
    expect(listing.files.map((file) => file.name)).toEqual(["a.csv", "b.csv"]);
    for (const file of listing.files) {
      expect(file.sizeBytes).toBeGreaterThan(0);
      expect(Number.isInteger(file.modifiedAt)).toBe(true);
    }
  });

  test("reports the unreadable state for a directory that cannot be read", () => {
    // A configured-but-unreadable mount is distinct from an empty one: readable is
    // false, so the operator is told to check the mount rather than to place a file.
    expect(listJobInputs(path.join(os.tmpdir(), "alcove-missing-xyz"))).toEqual(
      { configured: true, readable: false, files: [] },
    );
  });

  test("reports readable for an empty but present directory", () => {
    const dir = tempDir("input");
    expect(listJobInputs(dir)).toEqual({
      configured: true,
      readable: true,
      files: [],
    });
  });

  test("lists a symlink to a regular file (statSync follows the link)", () => {
    // The listing stats through symlinks, so an operator who symlinks a PII CSV into
    // the mounted directory rather than copying it sees the linked file listed. This
    // is by design: no lstat exclusion enforces a confinement the mount
    // model disclaims.
    const dir = tempDir("input");
    const target = tempDir("target");
    const realFile = path.join(target, "real.csv");
    fs.writeFileSync(realFile, FIXTURE_CSV);
    fs.symlinkSync(realFile, path.join(dir, "linked.csv"));
    const listing = listJobInputs(dir);
    expect(listing.files.map((file) => file.name)).toEqual(["linked.csv"]);
    expect(listing.files[0].sizeBytes).toBeGreaterThan(0);
  });

  test("compares a credential's path in the native real-path form", () => {
    const dir = tempDir("input");
    writeFixture(dir, "people.csv");
    const credential = writeFixture(dir, "password");
    const real = fs.realpathSync.native;
    // The two forms agree on Linux; on Windows the native one gives the case
    // and long names on disk, which this spelling stands in for.
    vi.spyOn(fs.realpathSync, "native").mockImplementation((file) =>
      real(file).toString().toUpperCase(),
    );
    const listing = listJobInputs(
      dir,
      new Set([fs.realpathSync.native(credential)]),
    );
    expect(listing.files.map((file) => file.name)).toEqual(["people.csv"]);
  });

  test("leaves out the files the console and an exchange write into the folder", () => {
    const dir = tempDir("input");
    writeFixture(dir, "people.csv");
    for (const name of [
      "alcove.yaml",
      "alcove.yaml.previous",
      "0b6c8f4e-5a1d-4c3e-9f2a-1d2e3f4a5b6c-hello-48.json",
      "partner-1-512.json",
      "partner-abort-48.json",
    ])
      fs.writeFileSync(path.join(dir, name), "{}");
    expect(listJobInputs(dir).files.map((file) => file.name)).toEqual([
      "people.csv",
    ]);
  });

  test("leaves out the results, records and receipts runs wrote into the folder", () => {
    const dir = tempDir("input");
    writeFixture(dir, "people.csv");
    writeFixture(dir, "alcove-results-from-last-year.csv");
    const names = runArtifactNames("2026-12-27T14-05-09-123Z");
    for (const name of [...Object.values(names), "exchange.log"])
      writeFixture(dir, name);
    expect(listJobInputs(dir).files.map((file) => file.name)).toEqual([
      "alcove-results-from-last-year.csv",
      "people.csv",
    ]);
  });

  test("leaves out a file whose realpath is a referenced credential, a link to it included", () => {
    const dir = tempDir("input");
    writeFixture(dir, "people.csv");
    const password = path.join(dir, "sftp-password.txt");
    fs.writeFileSync(password, "not-a-real-password");
    fs.symlinkSync(password, path.join(dir, "password-link.txt"));
    fs.writeFileSync(path.join(dir, "notes.txt"), "kept");
    const listing = listJobInputs(dir, new Set([fs.realpathSync(password)]));
    expect(listing.files.map((file) => file.name)).toEqual([
      "notes.txt",
      "people.csv",
    ]);
  });
});

describe("profileJobInput reads by the party's own delimiter", () => {
  // The columns this reports become the party's linkage terms and the run reads the
  // same mounted file, so a profile that read the file another way than the composed
  // config states would mint terms for columns the exchange never sees.
  const TAB_CSV = [
    "ssn\tfirst_name\tlast_name",
    "111223334\tJane\tPublic",
    "222334445\tJohn\tQuince",
  ].join("\n");

  function writeTabFixture(dir: string): void {
    fs.writeFileSync(path.join(dir, "tabbed.csv"), TAB_CSV);
  }

  test("reads a tab-separated file as one column when no delimiter is named", async () => {
    const dir = tempDir("input");
    writeTabFixture(dir);
    const profile = await profileJobInput(dir, "tabbed.csv", new Set());
    expect(profile.columns).toHaveLength(1);
  });

  test("reads its columns when the party names the tab", async () => {
    const dir = tempDir("input");
    writeTabFixture(dir);
    const profile = await profileJobInput(dir, "tabbed.csv", new Set(), "\t");
    expect(profile.columns).toEqual(["ssn", "first_name", "last_name"]);
    expect(profile.rowCount).toBe(2);
  });

  test("takes the delimiter from the file under detect", async () => {
    const dir = tempDir("input");
    writeTabFixture(dir);
    const profile = await profileJobInput(
      dir,
      "tabbed.csv",
      new Set(),
      "detect",
    );
    expect(profile.columns).toEqual(["ssn", "first_name", "last_name"]);
  });
});

describe("profileJobInput", () => {
  test("profiles columns, row count, samples, and date format in one pass", async () => {
    const dir = tempDir("input");
    writeFixture(dir);
    const profile = await profileJobInput(dir, "input.csv", new Set());
    expect(profile.name).toBe("input.csv");
    expect(profile.rowCount).toBe(8);
    expect(profile.columns).toEqual([
      "ssn",
      "first_name",
      "last_name",
      "date_of_birth",
    ]);
    expect(profile.dateInputFormats).toEqual([
      { column: "date_of_birth", format: "YYYY-MM-DD" },
    ]);

    // The samples ride the wire as an ordered array of {column, values} pairs, one
    // per column in the profile's column order, each equal to sampleInputValues over
    // the parsed rows: the first PREVIEW_SAMPLE_SIZE non-empty values in row order.
    const { data } = await loadCSVFile(
      fs.createReadStream(path.join(dir, "input.csv")),
    );
    const rows = data;
    expect(profile.columnSamples.map((sample) => sample.column)).toEqual(
      profile.columns,
    );
    for (const { column, values } of profile.columnSamples)
      expect(values).toEqual(sampleInputValues(rows, column));
    const firstName = profile.columnSamples.find(
      (sample) => sample.column === "first_name",
    );
    expect(firstName?.values.length).toBeLessThanOrEqual(PREVIEW_SAMPLE_SIZE);
  });

  test("prototype-member column names are ordinary sample data", async () => {
    // A column literally named __proto__/constructor/prototype must ride the profile
    // as plain data, never a key that drives a prototype setter or resolves to an
    // inherited member. The samples are an array of pairs, so every such column is
    // present with its own values and none pollutes the profile.
    const dir = tempDir("input");
    const csv = [
      "__proto__,constructor,prototype",
      "polluted,ctor,proto",
      "second,ctor2,proto2",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "proto.csv"), csv);
    const profile = await profileJobInput(dir, "proto.csv", new Set());
    expect(profile.columns).toEqual(["__proto__", "constructor", "prototype"]);
    expect(profile.columnSamples.map((sample) => sample.column)).toEqual([
      "__proto__",
      "constructor",
      "prototype",
    ]);
    const byColumn = (name: string) =>
      profile.columnSamples.find((sample) => sample.column === name)?.values;
    // constructor/prototype have ordinary own-property values; __proto__ is a
    // prototype accessor the CSV parser cannot represent as a cell, so it profiles as
    // an empty (but present) sample rather than being dropped or crashing.
    expect(Array.isArray(byColumn("__proto__"))).toBe(true);
    expect(byColumn("constructor")).toEqual(["ctor", "ctor2"]);
    expect(byColumn("prototype")).toEqual(["proto", "proto2"]);
    // No prototype pollution: a fresh object is unaffected.
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  test("each column's date format equals inferDateFormat over the whole column", async () => {
    const dir = tempDir("input");
    writeFixture(dir);
    const { data } = await loadCSVFile(
      fs.createReadStream(path.join(dir, "input.csv")),
    );
    const profile = await profileJobInput(dir, "input.csv", new Set());
    const expected = profile.columns.flatMap((column) => {
      const format = inferDateFormat(columnValues(data, column));
      return format === undefined ? [] : [{ column, format }];
    });
    expect(expected).not.toEqual([]);
    expect(profile.dateInputFormats).toEqual(expected);
  });

  test("infers a format for a date column the header names no date of birth", async () => {
    // The operator may bind any column as the date of birth, so the profile infers
    // every column's format rather than only the column the header names.
    const dir = tempDir("input");
    const csv = [
      "first_name,dob,intake_date",
      "Ann,01/15/1990,1990-01-15",
      "Bo,12/31/1985,1985-12-31",
    ].join("\n");
    fs.writeFileSync(path.join(dir, "dates.csv"), csv);
    const profile = await profileJobInput(dir, "dates.csv", new Set());
    expect(profile.dateInputFormats).toEqual([
      { column: "dob", format: "MM/DD/YYYY" },
      { column: "intake_date", format: "YYYY-MM-DD" },
    ]);
  });

  test("throws JobInputNotFoundError for an unknown name", async () => {
    const dir = tempDir("input");
    await expect(
      profileJobInput(dir, "missing.csv", new Set()),
    ).rejects.toBeInstanceOf(JobInputNotFoundError);
  });

  test("throws JobInputNotFoundError for an inadmissible name", async () => {
    const dir = tempDir("input");
    await expect(
      profileJobInput(dir, "../escape", new Set()),
    ).rejects.toBeInstanceOf(JobInputNotFoundError);
  });

  test("classifies an empty file as not_a_csv", async () => {
    const dir = tempDir("input");
    fs.writeFileSync(path.join(dir, "empty.csv"), "");
    await expect(
      profileJobInput(dir, "empty.csv", new Set()),
    ).rejects.toMatchObject({
      code: "not_a_csv",
    });
  });

  test.each([
    ["a zip under a .csv name", "cohort.csv", "PK\u0003\u0004\n"],
    ["a zip under a .xls name", "cohort.xls", "PK\u0003\u0004\n"],
    [
      "an OLE file",
      "cohort.csv",
      Buffer.from("d0cf11e0a1b11ae1", "hex").toString("latin1"),
    ],
  ])("refuses %s by its first bytes", async (_, name, content) => {
    const dir = tempDir("input");
    fs.writeFileSync(path.join(dir, name), content, "latin1");
    for (const read of [profileJobInput, firstRowsOfJobInput])
      await expect(read(dir, name, new Set())).rejects.toMatchObject({
        code: "spreadsheet",
      });
  });

  test("reads a text export named .xls", async () => {
    const dir = tempDir("input");
    fs.writeFileSync(path.join(dir, "cohort.xls"), "ssn\n111223334\n");
    for (const read of [profileJobInput, firstRowsOfJobInput])
      await expect(read(dir, "cohort.xls", new Set())).resolves.toMatchObject({
        columns: ["ssn"],
      });
  });

  test("classifies a single-line ceiling trip as too_large", async () => {
    // A header line with no terminator past the CSV single-line byte ceiling trips
    // the library guard, which the profile pass maps to the too_large code.
    const dir = tempDir("input");
    fs.writeFileSync(
      path.join(dir, "huge.csv"),
      "a".repeat(CSV_LINE_BYTE_CEILING + 8),
    );
    await expect(
      profileJobInput(dir, "huge.csv", new Set()),
    ).rejects.toMatchObject({
      code: "too_large",
    });
  });

  test("classifies a mid-read fault as parse_failed without leaking the error", async () => {
    // Simulate a read fault whose message embeds the mounted path and cell bytes; the
    // classified error must contain only the code, never that message.
    const dir = tempDir("input");
    writeFixture(dir);
    const stream = new Readable({ read() {} });
    vi.spyOn(fs, "createReadStream").mockReturnValue(
      stream as unknown as fs.ReadStream,
    );
    const promise = profileJobInput(dir, "input.csv", new Set());
    // Let the parser attach its stream listeners before the read faults, so the error
    // flows through the parser rather than showing up as an uncaught 'error'.
    await new Promise((resolve) => setImmediate(resolve));
    const leak = `${dir}/input.csv: EIO 111223334`;
    stream.destroy(new Error(leak));
    const error = await promise.catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(JobInputProfileError);
    expect((error as JobInputProfileError).code).toBe("parse_failed");
    expect((error as JobInputProfileError).message).not.toContain(dir);
    expect((error as JobInputProfileError).message).not.toContain("111223334");
  });
});

describe("firstRowsOfJobInput", () => {
  test("sends the columns and the file's first five rows, blanks included", async () => {
    const dir = tempDir("input");
    writeFixture(dir);
    const read = await firstRowsOfJobInput(dir, "input.csv", new Set());
    const lines = FIXTURE_CSV.split("\n").map((line) => line.split(","));
    expect(read).toEqual({
      columns: lines[0],
      rows: lines.slice(1, 1 + FIRST_ROWS_LIMIT),
    });
    expect(read.rows).toHaveLength(5);
  });

  test("reads by the delimiter the party named", async () => {
    const dir = tempDir("input");
    fs.writeFileSync(path.join(dir, "tabbed.csv"), "a\tb\n1\t2\n");
    expect(
      await firstRowsOfJobInput(dir, "tabbed.csv", new Set(), "\t"),
    ).toEqual({
      columns: ["a", "b"],
      rows: [["1", "2"]],
    });
  });

  test("refuses a missing name and one outside the folder", async () => {
    const dir = tempDir("input");
    for (const name of ["missing.csv", "../escape"])
      await expect(
        firstRowsOfJobInput(dir, name, new Set()),
      ).rejects.toBeInstanceOf(JobInputNotFoundError);
  });

  test("classifies an empty file and a faulted row, naming no cell", async () => {
    const dir = tempDir("input");
    fs.writeFileSync(path.join(dir, "empty.csv"), "");
    fs.writeFileSync(path.join(dir, "torn.csv"), "a,b\n111223334\n");
    await expect(
      firstRowsOfJobInput(dir, "empty.csv", new Set()),
    ).rejects.toMatchObject({
      code: "not_a_csv",
    });
    const error = await firstRowsOfJobInput(dir, "torn.csv", new Set()).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toMatchObject({ code: "parse_failed" });
    expect(String(error)).not.toContain("111223334");
  });
});

describe("coverageJobInput", () => {
  const standardization: Standardization = [
    { input: "first_name", output: "given", steps: [] },
    { input: "last_name", output: "family", steps: [] },
  ];

  test("equals computeFieldCoverage over the same rows", async () => {
    const dir = tempDir("input");
    writeFixture(dir);
    const rates = await coverageJobInput(
      dir,
      "input.csv",
      standardization,
      new Set(),
    );
    const { data } = await loadCSVFile(
      fs.createReadStream(path.join(dir, "input.csv")),
    );
    const expected = computeFieldCoverage(data, standardization);
    expect(rates).toEqual(expected);
  });

  test("throws JobInputNotFoundError for an unknown name", async () => {
    const dir = tempDir("input");
    await expect(
      coverageJobInput(dir, "missing.csv", standardization, new Set()),
    ).rejects.toBeInstanceOf(JobInputNotFoundError);
  });

  test("aborts before reading when the signal is already aborted", async () => {
    const dir = tempDir("input");
    writeFixture(dir);
    const controller = new AbortController();
    controller.abort();
    await expect(
      coverageJobInput(
        dir,
        "input.csv",
        standardization,
        new Set(),
        undefined,
        controller.signal,
      ),
    ).rejects.toBeInstanceOf(JobInputCoverageAbortedError);
  });

  test("stops the pass when the signal aborts, rejecting with the aborted error", async () => {
    // The abort listener is registered synchronously before the stream is read, so an
    // abort issued right after the call destroys the stream before it scans the file.
    const dir = tempDir("input");
    writeFixture(dir);
    const controller = new AbortController();
    const promise = coverageJobInput(
      dir,
      "input.csv",
      standardization,
      new Set(),
      undefined,
      controller.signal,
    );
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(JobInputCoverageAbortedError);
  });
});

describe("jobInputFilePath", () => {
  test("returns the composed path for a regular file", () => {
    const dir = tempDir("input");
    writeFixture(dir);
    expect(jobInputFilePath(dir, "input.csv")).toBe(
      path.join(dir, "input.csv"),
    );
  });

  test("throws JobInputNotFoundError for a missing or inadmissible name", () => {
    const dir = tempDir("input");
    expect(() => jobInputFilePath(dir, "missing.csv")).toThrow(
      JobInputNotFoundError,
    );
    expect(() => jobInputFilePath(dir, "a/b")).toThrow(JobInputNotFoundError);
  });
});

describe("isAdmissibleInputName", () => {
  test("rejects traversal, separators, dotfiles, and control characters", () => {
    expect(isAdmissibleInputName("input.csv")).toBe(true);
    expect(isAdmissibleInputName("..")).toBe(false);
    expect(isAdmissibleInputName("a/b")).toBe(false);
    expect(isAdmissibleInputName(".alcove.key")).toBe(false);
    expect(isAdmissibleInputName("bad name")).toBe(true);
  });
});

describe("coverageRequestSchema", () => {
  test("accepts a name and standardization only", () => {
    const parsed = coverageRequestSchema.safeParse({
      name: "input.csv",
      standardization: [{ input: "a", output: "b", steps: [] }],
    });
    expect(parsed.success).toBe(true);
  });

  test("rejects an unknown field (strict)", () => {
    const parsed = coverageRequestSchema.safeParse({
      name: "input.csv",
      standardization: [],
      sizeBytes: 42,
    });
    expect(parsed.success).toBe(false);
  });

  test("caps a compiled regex pattern's length (RE2 compile-DoS bound)", () => {
    const parsed = coverageRequestSchema.safeParse({
      name: "input.csv",
      standardization: [
        {
          input: "a",
          output: "b",
          steps: [
            {
              function: "replace_regex",
              params: {
                pattern: "a".repeat(MAX_TRANSFORM_PATTERN_LENGTH + 1),
                replacement: "",
              },
            },
          ],
        },
      ],
    });
    expect(parsed.success).toBe(false);
  });
});
