import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  resolveVerifyFiles,
  runVerifyChild,
  verifyReceiptArgv,
} from "@jobs/verifyChild";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { STUB_CLI_PATH } from "../../utils/jobFixtures";

// The console verifies an exchange record through an `alcove receipt verify`
// child: a fixed template whose client-derived values are each one
// `--flag=value` token or a `./`-prefixed positional, over files resolved
// inside the working folder only.

const { scratchDir, cleanup } = trackScratchDirs();

afterEach(() => {
  cleanup();
});

describe("the alcove receipt verify argv", () => {
  test("names a record alone after the fixed head", () => {
    expect(
      verifyReceiptArgv({
        binaryPath: "/app/cli.js",
        files: { record: "./run/alcove-record-1.json" },
        partnerFingerprints: [],
      }),
    ).toEqual([
      "/app/cli.js",
      "receipt",
      "verify",
      "--log-level=warn",
      "./run/alcove-record-1.json",
    ]);
  });

  test("gives every file its own token, and the input and result as positionals after the record", () => {
    expect(
      verifyReceiptArgv({
        binaryPath: "/app/cli.js",
        files: {
          record: "./run/alcove-record-1.json",
          keys: "./run/k.json",
          input: "./clients.csv",
          result: "./run/alcove-results-1.csv",
          signedRecord: "./run/alcove-receipt-1.json",
          configFile: "./alcove.yaml",
          partnerTerms: "./partner.json",
          identityFile: "./alcove-signing-identity.json",
        },
        partnerFingerprints: ["A".repeat(43)],
        csvDelimiter: "\t",
      }),
    ).toEqual([
      "/app/cli.js",
      "receipt",
      "verify",
      "--log-level=warn",
      "--keys=./run/k.json",
      "--signed-record=./run/alcove-receipt-1.json",
      "--config-file=./alcove.yaml",
      "--partner-terms=./partner.json",
      "--identity-file=./alcove-signing-identity.json",
      `--partner-fingerprint=${"A".repeat(43)}`,
      "--csv-delimiter=\t",
      "./run/alcove-record-1.json",
      "./clients.csv",
      "./run/alcove-results-1.csv",
    ]);
  });

  test.each(["-abc", "--help", "-x --config-file=/etc/passwd"])(
    "keeps a fingerprint of %j whole inside its own token",
    (fingerprint) => {
      const argv = verifyReceiptArgv({
        binaryPath: "/app/cli.js",
        files: { record: "./r.json" },
        partnerFingerprints: [fingerprint, "-second"],
      });
      expect(argv).toEqual([
        "/app/cli.js",
        "receipt",
        "verify",
        "--log-level=warn",
        `--partner-fingerprint=${fingerprint}`,
        "--partner-fingerprint=-second",
        "./r.json",
      ]);
    },
  );
});

describe("resolveVerifyFiles", () => {
  function workingFolder(): string {
    const root = scratchDir("verify-files");
    fs.mkdirSync(path.join(root, "run"));
    fs.writeFileSync(path.join(root, "run", "-record.json"), "{}");
    fs.writeFileSync(path.join(root, "alcove.yaml"), "");
    return root;
  }

  test("names each file by a ./ path relative to the working folder", () => {
    const root = workingFolder();
    expect(
      resolveVerifyFiles(root, {
        record: ["run", "-record.json"],
        configFile: ["alcove.yaml"],
      }),
    ).toEqual({
      kind: "resolved",
      files: { record: "./run/-record.json", configFile: "./alcove.yaml" },
    });
  });

  const RECORD_NOT_IN_FOLDER = { kind: "file-not-in-folder", field: "record" };

  test("refuses a path outside the working folder, naming its field", () => {
    const root = workingFolder();
    const outside = scratchDir("verify-outside");
    fs.writeFileSync(path.join(outside, "record.json"), "{}");
    fs.symlinkSync(path.join(outside, "record.json"), path.join(root, "link"));

    expect(resolveVerifyFiles(root, { record: ["..", "record.json"] })).toEqual(
      RECORD_NOT_IN_FOLDER,
    );
    expect(resolveVerifyFiles(root, { record: ["link"] })).toEqual(
      RECORD_NOT_IN_FOLDER,
    );
    expect(
      resolveVerifyFiles(root, {
        record: ["run", "-record.json"],
        partnerTerms: [path.basename(outside), "record.json"],
      }),
    ).toEqual({ kind: "file-not-in-folder", field: "partnerTerms" });
  });

  test("refuses a path naming a folder or nothing", () => {
    const root = workingFolder();
    expect(resolveVerifyFiles(root, { record: ["run"] })).toEqual(
      RECORD_NOT_IN_FOLDER,
    );
    expect(resolveVerifyFiles(root, { record: ["absent.json"] })).toEqual(
      RECORD_NOT_IN_FOLDER,
    );
  });

  test("reports a working folder that does not resolve, not the record", () => {
    const missing = path.join(scratchDir("verify-gone"), "absent");
    expect(
      resolveVerifyFiles(missing, { record: ["run", "-record.json"] }),
    ).toEqual({ kind: "folder-unreadable" });
  });
});

describe("runVerifyChild", () => {
  function run(childEnv: Record<string, string>) {
    const cwd = scratchDir("verify-child");
    return runVerifyChild({
      binaryPath: STUB_CLI_PATH,
      files: { record: "./r.json" },
      partnerFingerprints: [],
      cwd,
      childEnv,
    });
  }

  test.each([
    ["0", "verified"],
    ["65", "failed"],
    ["66", "incomplete"],
  ])(
    "exit %s is the %s verdict, with the report it printed",
    async (code, verdict) => {
      expect(
        await run({
          STUB_EXIT_CODE: code,
          STUB_VERIFY_STDOUT: "HEADLINE\n  commitment: opened and matches\n",
        }),
      ).toEqual({
        kind: "verdict",
        verdict,
        report: "HEADLINE\n  commitment: opened and matches",
        stderrTail: null,
      });
    },
  );

  test("keeps what the CLI wrote on stderr beside a verdict", async () => {
    const result = await run({
      STUB_EXIT_CODE: "66",
      STUB_STDERR: "warning: the terms file could not be read\n",
    });
    expect(
      result.kind === "verdict" ? String(result.stderrTail) : "",
    ).toContain("the terms file could not be read");
  });

  test("is refused on any other exit, with what it last wrote on stderr", async () => {
    const result = await run({
      STUB_EXIT_CODE: "64",
      STUB_VERIFY_STDOUT: "",
      STUB_STDERR: "error: record file ./r.json could not be read\n",
    });
    expect(result.kind).toBe("refused");
    expect(
      result.kind === "refused" ? String(result.stderrTail) : "",
    ).toContain("could not be read");
  });

  test("is refused when a verdict's exit printed no report", async () => {
    expect(await run({ STUB_EXIT_CODE: "66", STUB_VERIFY_STDOUT: "" })).toEqual(
      { kind: "refused", stderrTail: null },
    );
  });
});
