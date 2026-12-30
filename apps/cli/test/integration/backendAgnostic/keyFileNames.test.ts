import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { startCli } from "../../cliProcess";
import type { FinishedCli } from "../../cliProcess";
import { saveConfig } from "../../../src/config";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";

// Which key file an exchange reads and saves its next secret to where no
// --key-file is given, and what it says of one other users can read. Filedrop
// only, since nothing here depends on the channel.

const CSV_FIELDS = ["ssn", "last_name", "first_name", "date_of_birth"];
const CSV = `${CSV_FIELDS.join(",")}\n531247869,SMITH,JOHN,19900115\n`;
const PROVISION_ROWS = [
  {
    ssn: "223456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
  },
];

let work: string;
let sharedSecret: string;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "key-file-names-"));
  fs.mkdirSync(path.join(work, "drop"));
  sharedSecret = generateSharedSecret();
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function partyFolder(name: string, keyFiles: Record<string, string>): string {
  const folder = path.join(work, name);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "in.csv"), CSV);
  const prepared = prepareForExchange({}, "config", PROVISION_ROWS, CSV_FIELDS);
  saveConfig(path.join(folder, "alcove.yaml"), {
    connection: {
      channel: "filedrop",
      path: path.join(work, "drop"),
      options: { pollIntervalMs: 10 },
    },
    linkageTerms: prepared.linkageTerms,
    metadata: prepared.metadata,
  });
  for (const [file, secret] of Object.entries(keyFiles))
    saveKeyFile(path.join(folder, file), { sharedSecret: secret });
  return folder;
}

async function runBoth(folders: readonly string[]): Promise<FinishedCli[]> {
  const runs = await Promise.all(
    folders.map(
      (cwd) =>
        startCli({
          cwd,
          args: [
            "exchange",
            "in.csv",
            "out",
            "--no-record",
            "--identity",
            path.basename(cwd),
            "--peer-timeout=60s",
          ],
          timeoutMs: 80_000,
        }).finished,
    ),
  );
  for (const { exitCode, stderr } of runs)
    expect({ exitCode, stderr }).toMatchObject({ exitCode: 0 });
  return runs;
}

const permissionLines = (stderr: string): string[] =>
  stderr.split("\n").filter((line) => line.includes("has permissions 0644"));

const secretIn = (folder: string, file: string): string | undefined =>
  loadKeyFile(path.join(folder, file), { warnOnPermissive: false })
    ?.sharedSecret;

test("an alcove.key alone is used, and the next secret is saved to it, owner-only", async () => {
  const exported = partyFolder("exported", { "alcove.key": sharedSecret });
  const partner = partyFolder("partner", { ".alcove.key": sharedSecret });
  const keyFile = path.join(exported, "alcove.key");
  fs.chmodSync(keyFile, 0o644);

  const [run] = await runBoth([exported, partner]);

  const next = secretIn(exported, "alcove.key");
  expect(next).not.toBe(sharedSecret);
  expect(next).toBe(secretIn(partner, ".alcove.key"));
  expect(fs.existsSync(path.join(exported, ".alcove.key"))).toBe(false);
  if (process.platform !== "win32") {
    expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(permissionLines(run.stderr)).toEqual([
      expect.stringContaining("[INFO]"),
    ]);
  }
}, 90_000);

describe.skipIf(process.platform === "win32")(
  "a run that ends before it saves over a key file other users can read",
  () => {
    async function endedEarly(
      input: string,
      interrupt = false,
    ): Promise<{ run: FinishedCli; folder: string }> {
      const folder = partyFolder("alone", { ".alcove.key": sharedSecret });
      fs.chmodSync(path.join(folder, ".alcove.key"), 0o644);
      const cli = startCli({
        cwd: folder,
        args: [
          "exchange",
          input,
          "out",
          "--no-record",
          "--log-level=warn",
          `--peer-timeout=${interrupt ? "60s" : "2s"}`,
          "--event-stream",
        ],
        timeoutMs: 80_000,
        eventStream: true,
      });
      if (interrupt) {
        await vi.waitFor(
          () =>
            expect(fs.readdirSync(path.join(work, "drop"))).toContainEqual(
              expect.stringMatching(/-hello-/),
            ),
          { timeout: 60_000, interval: 20 },
        );
        cli.signal("SIGTERM");
      }
      return { run: await cli.finished, folder };
    }

    test.each([
      ["a refused input", "absent.csv", 66],
      ["a partner that never arrives", "in.csv", 69],
    ])(
      "warns of it ahead of the failure on %s",
      async (_label, input, exitCode) => {
        const { run, folder } = await endedEarly(input);

        expect(run.exitCode, run.stderr).toBe(exitCode);
        expect(permissionLines(run.stderr)).toEqual([
          expect.stringMatching(/\[WARN\].*restrict to 0600/),
        ]);
        expect(run.stderr.indexOf("has permissions 0644")).toBeLessThan(
          run.stderr.indexOf("[ERROR]"),
        );
        expect(secretIn(folder, ".alcove.key")).toBe(sharedSecret);
      },
      90_000,
    );

    test("warns of it on an interrupt", async () => {
      const { run } = await endedEarly("in.csv", true);

      expect(run.exitCode, run.stderr).toBe(143);
      expect(permissionLines(run.stderr)).toEqual([
        expect.stringMatching(/\[WARN\].*restrict to 0600/),
      ]);
    }, 90_000);
  },
);

test("with both present, .alcove.key is used and saved to, and alcove.key is left as it was", async () => {
  const other = generateSharedSecret();
  const both = partyFolder("both", {
    ".alcove.key": sharedSecret,
    "alcove.key": other,
  });
  const partner = partyFolder("partner", { ".alcove.key": sharedSecret });
  const passedOver = fs.readFileSync(path.join(both, "alcove.key"), "utf8");

  await runBoth([both, partner]);

  const next = secretIn(both, ".alcove.key");
  expect(next).not.toBe(sharedSecret);
  expect(next).toBe(secretIn(partner, ".alcove.key"));
  expect(fs.readFileSync(path.join(both, "alcove.key"), "utf8")).toBe(
    passedOver,
  );
}, 90_000);
