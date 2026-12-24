import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { writeOutput } from "../../../src/util/dataIo";

const OSC_CELL = '"x\x1b]0;title\x07y"';
const ROWS = [["id-1", OSC_CELL, "plain"]];
const HEADERS = ["id", "name", "note"];

const tempDirs: string[] = [];
const stderrErrorListeners = process.stderr.listeners("error");

afterEach(() => {
  vi.restoreAllMocks();
  for (const listener of process.stderr.listeners("error"))
    if (!stderrErrorListeners.includes(listener))
      process.stderr.off("error", listener as (err: Error) => void);
  while (tempDirs.length > 0)
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const EXACT_VALUES =
  "For the exact values, pipe or redirect the output, or name an OUTPUT_FOLDER.";

function captureStderr(): string[] {
  const lines: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ): boolean => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);
  return lines;
}

async function stdoutBytes(
  isTTY: boolean | undefined,
  delimiter?: string,
  headers: ReadonlyArray<string> = HEADERS,
  rows: ReadonlyArray<ReadonlyArray<string>> = ROWS,
): Promise<string> {
  const chunks: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(((
    chunk: string | Uint8Array,
    flushed?: () => void,
  ): boolean => {
    chunks.push(
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
    );
    flushed?.();
    return true;
  }) as typeof process.stdout.write);
  const descriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", {
    value: isTTY,
    configurable: true,
  });
  try {
    await writeOutput(
      undefined,
      headers,
      rows,
      { error: () => {} },
      undefined,
      delimiter,
    );
  } finally {
    if (descriptor === undefined)
      Reflect.deleteProperty(process.stdout, "isTTY");
    else Object.defineProperty(process.stdout, "isTTY", descriptor);
  }
  return chunks.join("");
}

test("a terminal shows the controls in a cell as codes", async () => {
  const stderr = captureStderr();
  expect(await stdoutBytes(true)).toBe(
    'id,name,note\nid-1,"x<1b>]0;title<07>y",plain\n',
  );
  expect(stderr).toEqual([
    `1 result cell has characters shown as codes such as <0a>. ${EXACT_VALUES}\n`,
  ]);
});

test("a stderr error after the changed-cells line does not throw", async () => {
  captureStderr();
  await stdoutBytes(true);
  expect(() =>
    process.stderr.emit("error", new Error("write EPIPE")),
  ).not.toThrow();
});

test("the stderr line counts each changed header and cell once", async () => {
  const stderr = captureStderr();
  const shown = await stdoutBytes(
    true,
    undefined,
    ["id", "na\u202eme"],
    [
      ["a\u2066b\u2069", "Zoë"],
      ["C:\\data", '"line one\nline two"'],
    ],
  );
  expect(shown).toBe(
    'id,na<202e>me\na<2066>b<2069>,Zoë\nC:\\data,"line one<0a>line two"\n',
  );
  expect(stderr).toEqual([
    `3 result cells have characters shown as codes such as <0a>. ${EXACT_VALUES}\n`,
  ]);
});

test("a terminal result with nothing to replace prints no stderr line", async () => {
  const stderr = captureStderr();
  const rows = [["id-1", "Zoë", "C:\\data"]];
  expect(await stdoutBytes(true, undefined, HEADERS, rows)).toBe(
    "id,name,note\nid-1,Zoë,C:\\data\n",
  );
  expect(stderr).toEqual([]);
});

test.each(["<", ">", "0", "a"])(
  "a bare cell whose code contains the delimiter %s is quoted",
  async (delimiter) => {
    captureStderr();
    expect(
      await stdoutBytes(true, delimiter, ["x", "y"], [["\u009a\u0000", "z"]]),
    ).toBe(`x${delimiter}y\n"<9a><00>"${delimiter}z\n`);
  },
);

test("a tab delimiter stays a tab and a tab in a cell is a code", async () => {
  captureStderr();
  const rows = [["id-1", '"a\tb"', "plain"]];
  expect(await stdoutBytes(true, "\t", HEADERS, rows)).toBe(
    'id\tname\tnote\nid-1\t"a<09>b"\tplain\n',
  );
});

test.each([false, undefined])(
  "a result on a pipe is written byte for byte (isTTY %s)",
  async (isTTY) => {
    const stderr = captureStderr();
    expect(await stdoutBytes(isTTY)).toBe(
      `id,name,note\nid-1,${OSC_CELL},plain\n`,
    );
    expect(stderr).toEqual([]);
  },
);

test("a result in an output folder is written byte for byte", async () => {
  const stderr = captureStderr();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-result-tty-"));
  tempDirs.push(dir);
  const file = path.join(dir, "result.csv");
  const descriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", {
    value: true,
    configurable: true,
  });
  try {
    await writeOutput(file, HEADERS, ROWS, { error: () => {} });
  } finally {
    if (descriptor === undefined)
      Reflect.deleteProperty(process.stdout, "isTTY");
    else Object.defineProperty(process.stdout, "isTTY", descriptor);
  }
  expect(fs.readFileSync(file, "utf8")).toBe(
    `id,name,note\nid-1,${OSC_CELL},plain\n`,
  );
  expect(stderr).toEqual([]);
});
