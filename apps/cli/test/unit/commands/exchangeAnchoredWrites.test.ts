import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";

import { generateSigningIdentity } from "@alcove/core/records/signingIdentity";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { handler } from "../../../src/commands/exchange";
import { establishHostKeyTrust } from "../../../src/hostKeyTrust";
import { saveKeyFile } from "../../../src/keyFile";
import { runProtocol } from "../../../src/protocol";
import { captureFd3 } from "../../eventStreamTestSupport";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// A run that would write into its configuration after making contact -- here
// the certificate pin a first authenticated contact records -- is refused
// before it connects where the file reaches that value through a YAML anchor,
// since the write itself would refuse it only once the partner was reached.

// These tests write configurations and URLs naming folders this machine does
// not have; missingFolders.test.ts drives the check itself.
vi.mock("../../../src/connection/missingFolders", () => ({
  refuseMissingFolders: vi.fn(),
  refuseMissingUrlFolders: vi.fn(),
}));

vi.mock("../../../src/protocol", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/protocol")>()),
  runProtocol: vi.fn(),
}));

vi.mock("../../../src/hostKeyTrust", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/hostKeyTrust")>()),
  establishHostKeyTrust: vi.fn(),
}));

const SHARED_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-anchored-run-"));
  vi.mocked(runProtocol).mockReset();
  vi.mocked(establishHostKeyTrust).mockReset();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A filedrop configuration whose linkage terms state `linkageTermsLine`
 * as their key line, followed by `rest`, with its key file and input. */
function writeRun(
  linkageTermsLine: string,
  rest: string,
): { text: string; configFile: string; drop: string; argv: Arguments } {
  const configFile = path.join(dir, "alcove.yaml");
  const keyFile = path.join(dir, ".alcove.key");
  const input = path.join(dir, "in.csv");
  const drop = path.join(dir, "drop");
  fs.writeFileSync(input, "ssn\n223456789\n");
  const text =
    `connection:\n  channel: filedrop\n  path: '${drop}'\n` +
    `${linkageTermsLine}\n  version: 1.0.0\n  identity: Test Party\n` +
    '  date: "2025-01-01"\n  algorithm: psi\n' +
    "  output:\n    expects_output: true\n    share_with_partner: false\n" +
    "  deduplicate: false\n  linkage_fields:\n    - name: ssn\n      type: ssn\n" +
    "  linkage_keys:\n    - name: SSN\n      elements:\n        - field: ssn\n" +
    `  payload:\n    receive: []\n${rest}`;
  fs.writeFileSync(configFile, text);
  saveKeyFile(keyFile, {
    sharedSecret: SHARED_SECRET,
    expires: new Date(Date.now() + 365 * 86_400_000).toISOString(),
  });
  const argv = {
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
    "event-stream": true,
  } as unknown as Arguments;
  return { text, configFile, drop, argv };
}

test("a pin the run would record through an anchored signing block stops the run before it connects", async () => {
  const identityFile = path.join(dir, "signing-identity.json");
  saveSigningIdentity(
    identityFile,
    await generateSigningIdentity("Test Party"),
    { exclusive: true },
  );
  // Certificate mode with no partner_fingerprint: the run would pin the
  // certificate its partner presents into this block, which `about.copy`
  // aliases.
  const { text, configFile, drop, argv } = writeRun(
    "linkage_terms:",
    `signing: &s\n  mode: certificate\n  identity_file: '${identityFile}'\n` +
      "about:\n  copy: *s\n",
  );
  const exitSpy = captureProcessExit();
  try {
    const { lines } = await captureFd3(async () => {
      await expect(handler(argv)).rejects.toThrow("exit:64");
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ type: "error", exitCode: 64 });
    const line =
      text.split("\n").findIndex((l) => l.startsWith("signing: &s")) + 1;
    expect(String(lines[0].message)).toContain(
      "uses a YAML anchor, alias, or merge key for " +
        `signing.partner_fingerprint at line ${line}, so this run, which ` +
        "may write it, stopped before connecting. Remove the anchor, alias, " +
        "or merge key on that line so each value is written out in full, " +
        "then run the command again.",
    );
  } finally {
    exitSpy.mockRestore();
  }
  expect(establishHostKeyTrust).not.toHaveBeenCalled();
  expect(runProtocol).not.toHaveBeenCalled();
  expect(fs.existsSync(drop)).toBe(false);
  expect(fs.readFileSync(configFile, "utf8")).toBe(text);
});

test.each<[string, boolean]>([
  ["connects where its terms fill no receive list", false],
  ["stops before connecting where its terms fill one", true],
])(
  "a run whose linkage_terms another key aliases, with no receive list, %s",
  async (_name, expectsOutput) => {
    const { configFile, argv } = writeRun(
      "linkage_terms: &t",
      "about:\n  copy: *t\n",
    );
    const text = fs
      .readFileSync(configFile, "utf8")
      .replace("  payload:\n    receive: []\n", "")
      .replace("expects_output: true", `expects_output: ${expectsOutput}`)
      .replace(
        "share_with_partner: false",
        `share_with_partner: ${!expectsOutput}`,
      );
    fs.writeFileSync(configFile, text);
    vi.mocked(runProtocol).mockRejectedValue(new Error("connected"));
    const exitSpy = captureProcessExit();
    const stdio = captureStdio();
    let lines: Array<Record<string, unknown>>;
    try {
      ({ lines } = await captureFd3(async () => {
        await expect(handler(argv)).rejects.toThrow(/^exit:/);
      }));
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
    }
    if (expectsOutput) {
      expect(runProtocol).not.toHaveBeenCalled();
      expect(lines[0]).toMatchObject({ type: "error", exitCode: 64 });
      expect(String(lines[0].message)).toContain(
        "uses a YAML anchor, alias, or merge key for " +
          "linkage_terms.payload.receive at line 4, " +
          "so this run, which may write it, stopped before connecting.",
      );
    } else expect(runProtocol).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(configFile, "utf8")).toBe(text);
  },
);

test("an attended run whose linkage_terms another key aliases connects, leaving a terms change to its own write", async () => {
  const { text, configFile, argv } = writeRun(
    "linkage_terms: &t",
    "about:\n  copy: *t\n",
  );
  vi.mocked(runProtocol).mockRejectedValue(new Error("connected"));
  const stdinIsTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: true,
    configurable: true,
  });
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  try {
    await captureFd3(async () => {
      await expect(handler(argv)).rejects.toThrow(/^exit:/);
    });
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
    if (stdinIsTTY !== undefined)
      Object.defineProperty(process.stdin, "isTTY", stdinIsTTY);
    else delete (process.stdin as { isTTY?: boolean }).isTTY;
  }
  expect(runProtocol).toHaveBeenCalledTimes(1);
  expect(fs.readFileSync(configFile, "utf8")).toBe(text);
});
