import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import type { CheckOutput } from "@alcove/cli-contract";
import { loadSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { buildCli } from "../../../src/cliParser";
import { loadConfig } from "../../../src/config/exchangeConfig";
import { saveKeyFile } from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

// The files v0.9.0-beta.2 wrote after a signing key was replaced, an
// alcove.yaml holding `signing.partner_predecessor` and a key file holding
// `succession`, read by the commands of this build
// (docs/spec/EXCHANGE_FILE.md, "Removed settings").

const FIXTURES = fileURLToPath(
  new URL(
    "../../../../../packages/core/test/config/fixtures/shipped/v0.9.0-beta.2/",
    import.meta.url,
  ),
);

let dir: string;
let configFile: string;
let keyFile: string;
let identityFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-replaced-entry-"));
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  identityFile = path.join(dir, "identity.json");
  saveKeyFile(keyFile, { sharedSecret: generateSharedSecret() });
  fs.copyFileSync(
    path.join(FIXTURES, "upgraded.signing-key.json"),
    identityFile,
  );
  fs.chmodSync(identityFile, 0o600);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The shipped configuration, its two host paths put in this test's folder and
 * its party named as the key file's is, with `edit` made to the text. */
function writeShipped(edit: (text: string) => string = (text) => text): void {
  const shared = path.join(dir, "shared");
  fs.mkdirSync(shared);
  const document = YAML.parseDocument(
    fs.readFileSync(
      path.join(FIXTURES, "moved-pin-filedrop.alcove.yaml"),
      "utf8",
    ),
  );
  document.setIn(["connection", "path"], shared);
  document.setIn(["signing", "identity_file"], identityFile);
  document.setIn(["linkage_terms", "identity"], "Agency B");
  fs.writeFileSync(configFile, edit(document.toString()));
}

async function alcove(
  args: string[],
): Promise<{ exit: string; stdout: string; stderr: string }> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli(args).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
  };
}

const AS_WRITTEN =
  /  partner_predecessor:\n    fingerprint: .*\n    replaced_on: .*\n/;

describe.each([
  ["as that release wrote it", undefined],
  ["null", "  partner_predecessor:\n"],
  ["a word", "  partner_predecessor: garbage\n"],
  [
    "a fingerprint that is not one",
    "  partner_predecessor:\n    fingerprint: too-short\n    note: kept\n",
  ],
])("signing.partner_predecessor, %s", (_case, entry) => {
  beforeEach(() => {
    writeShipped((text) => {
      expect(text).toMatch(AS_WRITTEN);
      return entry === undefined ? text : text.replace(AS_WRITTEN, entry);
    });
  });

  test("the configuration loads without it", () => {
    const { signing } = loadConfig({ configFile, keyFile });
    expect(signing).toEqual({
      mode: "certificate",
      identityFile,
      partnerFingerprint: "qrtGOX_zlSFjlyM6-pB5iSagw8B7L-YTbCZB4qCjbDk",
    });
  });

  test("alcove check finds no problem and does not mention it", async () => {
    const { exit, stdout, stderr } = await alcove([
      "check",
      `--config-file=${configFile}`,
      `--key-file=${keyFile}`,
      "--json",
    ]);
    expect(exit).toBe("");
    expect((JSON.parse(stdout) as CheckOutput).problems).toEqual([]);
    expect(stdout + stderr).not.toContain("redecessor");
  });

  test("alcove config set changes another setting and leaves the entry in place", async () => {
    const before = fs.readFileSync(configFile, "utf8");
    const { exit, stderr } = await alcove([
      "config",
      "set",
      `--config-file=${configFile}`,
      "connection.options.peer_timeout_ms=600500",
    ]);
    expect(exit).toBe("");
    expect(stderr).not.toContain("redecessor");
    const after = fs.readFileSync(configFile, "utf8");
    expect(after).not.toBe(before);
    expect(after).toContain(entry ?? before.match(AS_WRITTEN)![0]);
    expect(
      loadConfig({ configFile, keyFile }).connection.options,
    ).toMatchObject({ peerTimeoutMs: 600500 });
  });
});

test("alcove signing fingerprint reads a key file holding succession, and leaves it as it was", async () => {
  const before = fs.readFileSync(identityFile);
  const logged: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    logged.push(line);
  });
  const { exit } = await alcove([
    "signing",
    "fingerprint",
    `--identity-file=${identityFile}`,
  ]);
  expect(exit).toBe("");
  expect(logged).toEqual(["qrtGOX_zlSFjlyM6-pB5iSagw8B7L-YTbCZB4qCjbDk"]);
  expect(fs.readFileSync(identityFile)).toEqual(before);
  expect(await loadSigningIdentity(identityFile)).not.toHaveProperty(
    "succession",
  );
});
