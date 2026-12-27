import { describe, expect, test } from "vitest";

import {
  CONFIGURED_CSV_DELIMITER_OPTION,
  INITIAL_VERIFY_DELIMITER_CHOICE,
  VERIFY_SLOT_ORDER,
  consoleVerifyRequest,
  consoleVerifyView,
  verifyCsvDelimiter,
  verifySlotLabel,
} from "@console/consoleVerifyModel";
import { VERIFY_FILE_FIELDS } from "@alcove/console-job-api/verifyReceipt";
import { verifyReceiptArgv } from "@jobs/verifyChild";

// What the console verify page shows for each answer of its server's
// `alcove record verify` child: the verdict with the CLI's report, and on a
// run with no verdict, the CLI's message and what to do.

describe("consoleVerifyView", () => {
  test.each([
    ["verified", "success", "Verified"],
    ["failed", "error", "Verification failed"],
    ["incomplete", "warn", "Some checks could not run"],
  ] as const)(
    "shows the %s verdict with the report",
    (verdict, color, title) => {
      const view = consoleVerifyView({
        status: "verdict",
        verdict,
        report: "HEADLINE\n  a check line",
        cliMessage: null,
      });
      expect(view).toEqual({
        color,
        title,
        message: "The report from alcove record verify follows.",
        report: "HEADLINE\n  a check line",
      });
    },
  );

  test("adds what the CLI noted on stderr beside a verdict", () => {
    const view = consoleVerifyView({
      status: "verdict",
      verdict: "incomplete",
      report: "INCOMPLETE",
      cliMessage: "the CLI wrote on stderr: the terms file is invalid",
    });
    expect(view.message).toContain("It also noted:");
    expect(view.message).toContain("the terms file is invalid");
  });

  test("shows the CLI's message and what to do when it gave no verdict", () => {
    const view = consoleVerifyView({
      status: "refused",
      cliMessage: "the CLI wrote on stderr: record file is not valid",
    });
    expect(view.color).toBe("error");
    expect(view.report).toBeUndefined();
    expect(view.message).toContain("record file is not valid");
    expect(view.message).toMatch(
      /Check the files you chose, then verify again\.$/,
    );
  });

  test("escapes the CLI's message where it shows it", () => {
    const view = consoleVerifyView({
      status: "refused",
      cliMessage: "bad \u202efile",
    });
    expect(view.message).not.toContain("\u202e");
  });

  test("titles a refusal as the CLI refusing the inputs", () => {
    expect(
      consoleVerifyView({ status: "refused", cliMessage: null }).title,
    ).toBe("alcove record verify refused these inputs");
  });

  test("names the slot whose file is no longer in the folder", () => {
    expect(
      consoleVerifyView({ status: "file-not-in-folder", field: "identityFile" })
        .message,
    ).toBe(
      'The file chosen for "Your signing key" is not in your working folder. Choose it again, then verify again.',
    );
  });

  test("names the input folder for an input chosen there", () => {
    const outcome = { status: "file-not-in-folder", field: "input" } as const;
    expect(consoleVerifyView(outcome, true).message).toBe(
      'The file chosen for "Your input CSV" is not in your input folder. Choose it again, then verify again.',
    );
    expect(consoleVerifyView(outcome).message).toContain(
      "is not in your working folder.",
    );
  });

  test("says the working folder could not be read, naming no file", () => {
    expect(consoleVerifyView({ status: "folder-unreadable" })).toEqual({
      color: "error",
      title: "Could not read your working folder",
      message:
        "Check that it is there and that the console has permission to read it, " +
        "then verify again.",
    });
  });

  test("shows another running check as information", () => {
    expect(consoleVerifyView({ status: "busy" })).toEqual({
      color: "info",
      title: "Another check is running",
      message: "Wait for it to finish, then verify again.",
    });
  });

  test.each(["busy", "failed", "error"] as const)(
    "names what to do after %s",
    (status) => {
      expect(consoleVerifyView({ status }).message).toMatch(/verify again/i);
    },
  );
});

describe("verifyCsvDelimiter", () => {
  test("starts on the configuration option, which sends no delimiter", () => {
    expect(INITIAL_VERIFY_DELIMITER_CHOICE.option).toBe(
      CONFIGURED_CSV_DELIMITER_OPTION.value,
    );
    expect(verifyCsvDelimiter(INITIAL_VERIFY_DELIMITER_CHOICE)).toEqual({
      ok: true,
      delimiter: undefined,
    });
  });

  test("sends a named or typed delimiter, and refuses one the CLI would", () => {
    expect(verifyCsvDelimiter({ option: ";", other: "" })).toEqual({
      ok: true,
      delimiter: ";",
    });
    expect(verifyCsvDelimiter({ option: "other", other: "tab" })).toEqual({
      ok: true,
      delimiter: "\t",
    });
    expect(verifyCsvDelimiter({ option: "other", other: "ab" }).ok).toBe(false);
  });
});

describe("the verify page's file slots", () => {
  test("offers every file the request takes once, the signed receipt after the record", () => {
    expect([...VERIFY_SLOT_ORDER].sort()).toEqual(
      [...VERIFY_FILE_FIELDS].sort(),
    );
    expect(VERIFY_SLOT_ORDER.slice(0, 2)).toEqual(["record", "signedRecord"]);
  });

  test("labels a flag-read file with the flag the child's argv names it by", () => {
    for (const field of VERIFY_SLOT_ORDER) {
      const flagged = verifyReceiptArgv({
        binaryPath: "/app/cli.js",
        files: { record: "./r.json", [field]: "./f" },
        partnerFingerprints: [],
      }).find((arg) => arg.endsWith("=./f"));
      const label = verifySlotLabel(field);
      if (flagged === undefined) expect(label).not.toMatch(/\(--/);
      else expect(label).toMatch(new RegExp(`\\(${flagged.split("=")[0]}\\)$`));
    }
    expect(verifySlotLabel("identityFile")).toBe(
      "Your signing key (--identity-file)",
    );
  });
});

describe("consoleVerifyRequest", () => {
  const record = ["run", "alcove-record-1.json"];
  const result = ["run", "alcove-results-1.csv"];

  test("sends an input-folder input by name, with the delimiter", () => {
    expect(
      consoleVerifyRequest({
        files: { record, result },
        inputFolderFile: "clients.csv",
        ownFingerprint: "",
        partnerFingerprint: " fp ",
        delimiter: { ok: true, delimiter: ";" },
      }),
    ).toEqual({
      files: { record, result },
      inputFile: { name: "clients.csv" },
      partnerFingerprints: ["fp"],
      csvDelimiter: ";",
    });
  });

  test.each([
    [" own ", "partner", ["own", "partner"]],
    ["own", " ", ["own"]],
    ["", "partner", ["partner"]],
  ])(
    "sends each fingerprint entered to the child as its own flag (%j, %j)",
    (ownFingerprint, partnerFingerprint, sent) => {
      const request = consoleVerifyRequest({
        files: { record },
        inputFolderFile: undefined,
        ownFingerprint,
        partnerFingerprint,
        delimiter: { ok: true, delimiter: undefined },
      });
      expect(request.partnerFingerprints).toEqual(sent);
      expect(
        verifyReceiptArgv({
          binaryPath: "/app/cli.js",
          files: { record: "./r.json" },
          partnerFingerprints: request.partnerFingerprints ?? [],
        }).filter((arg) => arg.startsWith("--partner-fingerprint=")),
      ).toEqual(sent.map((value) => `--partner-fingerprint=${value}`));
    },
  );

  test("sends a working-folder input by path, and no delimiter without an input", () => {
    expect(
      consoleVerifyRequest({
        files: { record, input: ["clients.csv"], result },
        inputFolderFile: undefined,
        ownFingerprint: "",
        partnerFingerprint: "",
        delimiter: { ok: true, delimiter: undefined },
      }),
    ).toEqual({ files: { record, input: ["clients.csv"], result } });
    expect(
      consoleVerifyRequest({
        files: { record },
        inputFolderFile: undefined,
        ownFingerprint: "",
        partnerFingerprint: "",
        delimiter: { ok: true, delimiter: ";" },
      }),
    ).toEqual({ files: { record } });
  });
});
