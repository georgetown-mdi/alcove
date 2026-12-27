import { VERIFY_FILE_FLAGS } from "@alcove/console-job-api/verifyReceipt";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";

import { cliMessageSentence } from "./consoleInvitationModel";

import type {
  CsvDelimiterChoice,
  CsvDelimiterResolution,
} from "@components/csvDelimiterChoice";
import type {
  JobVerifyRequest,
  VerifyFileField,
} from "@alcove/console-job-api/verifyReceipt";
import type { ConsoleVerifyOutcome } from "@psi/jobClient/verifyReceiptClient";
import type { StatusColour } from "@theme";

const VERIFY_SLOT_TEXT: Readonly<
  Record<VerifyFileField, { name: string; hint: string }>
> = {
  record: {
    name: "Exchange record or signed receipt",
    hint: "The run's alcove-record-<time>.json, or its alcove-receipt-<time>.json when you have no record. The agreed-terms file is read from beside the record.",
  },
  signedRecord: {
    name: "Signed receipt",
    hint: "Optional, with a record: the run's alcove-receipt-<time>.json.",
  },
  keys: {
    name: "Verification keys",
    hint: "Optional. Defaults to the keys file beside the record.",
  },
  input: {
    name: "Your input CSV",
    hint: "Optional, with your result. Opens the commitments.",
  },
  result: {
    name: "Your result CSV",
    hint: "Optional, with your input. The run's result file.",
  },
  configFile: {
    name: "Your configuration",
    hint: "Optional. Your alcove.yaml, for your terms and signing.",
  },
  identityFile: {
    name: "Your signing key",
    hint: "Optional. Confirms your own signature.",
  },
};

/** The order the page offers each file in: the signed receipt sits beside
 * the record it pairs with. */
export const VERIFY_SLOT_ORDER: ReadonlyArray<VerifyFileField> = [
  "record",
  "signedRecord",
  "keys",
  "input",
  "result",
  "configFile",
  "identityFile",
];

/** A slot's label: its name, then the flag the CLI's messages call it by
 * when the child is given the file under one. */
export function verifySlotLabel(field: VerifyFileField): string {
  const flag = (VERIFY_FILE_FLAGS as Partial<Record<VerifyFileField, string>>)[
    field
  ];
  const { name } = VERIFY_SLOT_TEXT[field];
  return flag === undefined ? name : `${name} (${flag})`;
}

/** The line under a slot's label. */
export function verifySlotHint(field: VerifyFileField): string {
  return VERIFY_SLOT_TEXT[field].hint;
}

/** The delimiter option the page starts on, which sends no `--csv-delimiter`:
 * the CLI then takes the configuration's `csv_delimiter`, then the comma. */
export const CONFIGURED_CSV_DELIMITER_OPTION = {
  value: "configured",
  label: "As the configuration you choose sets it (comma if none)",
};

/** The choice the page starts on. */
export const INITIAL_VERIFY_DELIMITER_CHOICE: CsvDelimiterChoice = {
  option: CONFIGURED_CSV_DELIMITER_OPTION.value,
  other: "",
};

/** The `--csv-delimiter` value `choice` sends: none for
 * {@link CONFIGURED_CSV_DELIMITER_OPTION}, else the resolved delimiter. */
export function verifyCsvDelimiter(
  choice: CsvDelimiterChoice,
): { ok: true; delimiter: string | undefined } | CsvDelimiterResolution {
  return choice.option === CONFIGURED_CSV_DELIMITER_OPTION.value
    ? { ok: true, delimiter: undefined }
    : resolveCsvDelimiter(choice);
}

/** What the console verify page shows for a check's outcome: an alert, and
 * the report `alcove record verify` printed when it gave a verdict. */
export interface ConsoleVerifyView {
  color: StatusColour;
  title: string;
  message: string;
  report?: string;
}

const VERDICT_VIEWS = {
  verified: { color: "success", title: "Verified" },
  failed: { color: "error", title: "Verification failed" },
  incomplete: { color: "warn", title: "Some checks could not run" },
} as const;

/** What the page holds for one check: the working-folder files by path, the
 * input-folder file by name when the input was chosen there, the fingerprint
 * typed for each party, and the delimiter choice resolved. */
export interface ConsoleVerifySelection {
  files: Partial<Record<VerifyFileField, Array<string>>> & {
    record: Array<string>;
  };
  inputFolderFile: string | undefined;
  ownFingerprint: string;
  partnerFingerprint: string;
  delimiter: ReturnType<typeof verifyCsvDelimiter>;
}

/** The request body for `selection`: an input-folder file is sent as
 * `inputFile` by name, never as a path, and the delimiter only with an input.
 * `alcove record verify` takes either party's fingerprint from the one flag. */
export function consoleVerifyRequest(
  selection: ConsoleVerifySelection,
): JobVerifyRequest {
  const { files, inputFolderFile, delimiter } = selection;
  const fingerprints = [selection.ownFingerprint, selection.partnerFingerprint]
    .map((fingerprint) => fingerprint.trim())
    .filter((fingerprint) => fingerprint !== "");
  const inputChosen =
    files.input !== undefined || inputFolderFile !== undefined;
  return {
    files,
    ...(inputFolderFile !== undefined
      ? { inputFile: { name: inputFolderFile } }
      : {}),
    ...(fingerprints.length > 0 ? { partnerFingerprints: fingerprints } : {}),
    ...(inputChosen && delimiter.ok && delimiter.delimiter !== undefined
      ? { csvDelimiter: delimiter.delimiter }
      : {}),
  };
}

/**
 * The view of `outcome`. The report is shown as the CLI printed it, escaped
 * there; the CLI's stderr message is escaped here, its one sink.
 * `inputFromInputFolder` says the input was chosen from the input folder, so
 * a missing input names that folder.
 */
export function consoleVerifyView(
  outcome: ConsoleVerifyOutcome,
  inputFromInputFolder = false,
): ConsoleVerifyView {
  switch (outcome.status) {
    case "verdict":
      return {
        ...VERDICT_VIEWS[outcome.verdict],
        message:
          outcome.cliMessage === null
            ? "The report from alcove record verify follows."
            : `The report from alcove record verify follows. It also noted: ${cliMessageSentence(outcome.cliMessage)}`,
        report: outcome.report,
      };
    case "refused":
      return {
        color: "error",
        title: "alcove record verify refused these inputs",
        message: `alcove record verify gave no verdict. ${cliMessageSentence(outcome.cliMessage)} Check the files you chose, then verify again.`,
      };
    case "file-not-in-folder": {
      const folder =
        outcome.field === "input" && inputFromInputFolder
          ? "input folder"
          : "working folder";
      return {
        color: "error",
        title: "A file is no longer in your folder",
        message: `The file chosen for "${VERIFY_SLOT_TEXT[outcome.field].name}" is not in your ${folder}. Choose it again, then verify again.`,
      };
    }
    case "folder-unreadable":
      return {
        color: "error",
        title: "Could not read your working folder",
        message:
          "Check that it is there and that the console has permission to read it, " +
          "then verify again.",
      };
    case "busy":
      return {
        color: "info",
        title: "Another check is running",
        message: "Wait for it to finish, then verify again.",
      };
    case "failed":
      return {
        color: "error",
        title: "The check did not finish",
        message:
          "alcove record verify stopped before it gave a verdict. Verify again.",
      };
    case "error":
      return {
        color: "error",
        title: "The check could not run",
        message:
          "The console did not answer the check. Check that it is still running, then verify again.",
      };
  }
}
