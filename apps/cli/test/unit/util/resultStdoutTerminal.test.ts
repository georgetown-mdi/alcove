import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { writeOutput } from "../../../src/util/dataIo";

const OSC_CELL = '"x\x1b]0;title\x07y"';
const ROWS = [["id-1", OSC_CELL, "plain"]];
const HEADERS = ["id", "name", "note"];

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0)
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

async function stdoutBytes(
  isTTY: boolean | undefined,
  delimiter?: string,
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
      HEADERS,
      ROWS,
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

test("a result shown on a terminal is escaped", async () => {
  const shown = await stdoutBytes(true);
  expect(shown).toBe('id,name,note\nid-1,"x\\x1b]0;title\\x07y",plain\n');
  expect(/[^\n\x20-\x7e]/.test(shown)).toBe(false);
});

test("a terminal result keeps its delimiter when it is a tab", async () => {
  const shown = await stdoutBytes(true, "\t");
  expect(shown).toBe('id\tname\tnote\nid-1\t"x\\x1b]0;title\\x07y"\tplain\n');
});

test.each([false, undefined])(
  "a result on a pipe is written byte for byte (isTTY %s)",
  async (isTTY) => {
    expect(await stdoutBytes(isTTY)).toBe(
      `id,name,note\nid-1,${OSC_CELL},plain\n`,
    );
  },
);

test("a result in an output folder is written byte for byte", async () => {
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
});
