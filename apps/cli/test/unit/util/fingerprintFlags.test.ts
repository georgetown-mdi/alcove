import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";

import { FINGERPRINT_REGEX } from "@alcove/core/config/signing";

import { buildCli } from "../../../src/cliParser";
import {
  FINGERPRINT_FLAGS,
  joinFingerprintFlagValues,
} from "../../../src/util/fingerprintFlags";
import { captureProcessExit } from "../../exitCapture";

const verifyReceiptRuns = vi.hoisted(() => [] as Arguments[]);

vi.mock("../../../src/commands/verifyReceipt", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../src/commands/verifyReceipt")
  >()),
  handler: (argv: Arguments) => {
    verifyReceiptRuns.push(argv);
  },
}));

afterEach(() => {
  verifyReceiptRuns.length = 0;
  vi.restoreAllMocks();
});

// Fingerprints whose first character is "-". The first contains "h" and "V",
// which yargs parses as --help and --version in a short-flag cluster.
const DASH_FINGERPRINT = "-ADw5TVY6zGhyd6UZHI9U0bhlXf3VO84i5Sq0X-Q3G8";
const SECOND_DASH_FINGERPRINT = "--bc_DEFGijklMNOPqrstUVWXyz0123456789abcdeA";
// A mistyped dash-leading fingerprint (42 characters) containing "h" and "V".
const TRUNCATED_DASH_FINGERPRINT = "-ADw5TVY6zGhyd6UZHI9U0bhlXf3VO84i5Sq0X-Q3G";
const PLAIN_FINGERPRINT = "kcUS6LKZ7A3k-fhBcoKhnrYWiF3qonQ6Rh9sAexI01Q";

test("the fixed fingerprints are fingerprints", () => {
  for (const value of [
    DASH_FINGERPRINT,
    SECOND_DASH_FINGERPRINT,
    PLAIN_FINGERPRINT,
  ])
    expect(FINGERPRINT_REGEX.test(value)).toBe(true);
});

describe("joinFingerprintFlagValues", () => {
  test("joins a flag and a dash-leading fingerprint into one token", () => {
    expect(
      joinFingerprintFlagValues([
        "receipt",
        "verify",
        "r.json",
        "--partner-fingerprint",
        DASH_FINGERPRINT,
        "--partner-fingerprint",
        SECOND_DASH_FINGERPRINT,
      ]),
    ).toEqual([
      "receipt",
      "verify",
      "r.json",
      `--partner-fingerprint=${DASH_FINGERPRINT}`,
      `--partner-fingerprint=${SECOND_DASH_FINGERPRINT}`,
    ]);
  });

  test.each([
    ["an = form", [`--partner-fingerprint=${DASH_FINGERPRINT}`]],
    [
      "a value with no leading dash",
      ["--partner-fingerprint", PLAIN_FINGERPRINT],
    ],
    ["a following flag", ["--partner-fingerprint", "--config-file", "c.yaml"]],
    ["a single short flag", ["--partner-fingerprint", "-h"]],
    [
      "a token after --",
      ["r.json", "--", "--partner-fingerprint", DASH_FINGERPRINT],
    ],
    ["another flag before a fingerprint", ["--keys", DASH_FINGERPRINT]],
  ])("leaves %s unchanged", (_, args) => {
    expect(joinFingerprintFlagValues(args)).toEqual(args);
  });

  test("joins a truncated dash-leading value so the handler can refuse it", () => {
    expect(
      joinFingerprintFlagValues([
        "--partner-fingerprint",
        TRUNCATED_DASH_FINGERPRINT,
      ]),
    ).toEqual([`--partner-fingerprint=${TRUNCATED_DASH_FINGERPRINT}`]);
  });
});

async function parse(args: string[]): Promise<{
  exit: string;
  stderr: string;
  runs: Arguments[];
}> {
  const stderr: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    stderr.push(parts.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process.stdout, "write").mockImplementation((() => true) as never);
  captureProcessExit();
  let exit = "";
  try {
    await buildCli(args).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  }
  return { exit, stderr: stderr.join("\n"), runs: [...verifyReceiptRuns] };
}

describe("receipt verify --partner-fingerprint with a dash-leading value", () => {
  test.each([
    ["the space form", ["--partner-fingerprint", DASH_FINGERPRINT]],
    ["the = form", [`--partner-fingerprint=${DASH_FINGERPRINT}`]],
  ])("%s reaches the command as the flag's value", async (_, flag) => {
    const { exit, stderr, runs } = await parse([
      "receipt",
      "verify",
      "alcove-receipt-x.json",
      ...flag,
    ]);
    expect(exit).toBe("");
    expect(stderr).toBe("");
    expect(runs).toHaveLength(1);
    expect(runs[0]["partner-fingerprint"]).toBe(DASH_FINGERPRINT);
    expect(runs[0].record).toBe("alcove-receipt-x.json");
  });

  test("a truncated value containing h reaches the command, not help", async () => {
    const { exit, stderr, runs } = await parse([
      "receipt",
      "verify",
      "alcove-receipt-x.json",
      "--partner-fingerprint",
      TRUNCATED_DASH_FINGERPRINT,
    ]);
    expect(exit).toBe("");
    expect(stderr).toBe("");
    expect(runs).toHaveLength(1);
    expect(runs[0]["partner-fingerprint"]).toBe(TRUNCATED_DASH_FINGERPRINT);
  });

  test("a repeated flag keeps both values in order", async () => {
    const { exit, runs } = await parse([
      "receipt",
      "verify",
      "alcove-receipt-x.json",
      "--partner-fingerprint",
      SECOND_DASH_FINGERPRINT,
      "--partner-fingerprint",
      DASH_FINGERPRINT,
    ]);
    expect(exit).toBe("");
    expect(runs[0]["partner-fingerprint"]).toEqual([
      SECOND_DASH_FINGERPRINT,
      DASH_FINGERPRINT,
    ]);
  });
});

// The join is unambiguous only while no option this CLI declares is spelled
// like a fingerprint, so a declared option is never taken for one.
test("no declared option is shaped like a fingerprint", () => {
  const sourceRoot = path.join(__dirname, "../../../src");
  const names = new Set<string>();
  for (const entry of readdirSync(sourceRoot, { recursive: true })) {
    const file = String(entry);
    if (!file.endsWith(".ts")) continue;
    const text = readFileSync(path.join(sourceRoot, file), "utf8");
    for (const match of text.matchAll(/\.(?:option|alias)\(\s*"([^"]+)"/g))
      names.add(match[1]);
  }
  expect(names).toContain("partner-fingerprint");
  for (const name of names)
    for (const token of [`--${name}`, `--no-${name}`, `-${name}`])
      expect(FINGERPRINT_REGEX.test(token), token).toBe(false);
  for (const flag of FINGERPRINT_FLAGS)
    expect(names).toContain(flag.replace(/^--/, ""));
});
