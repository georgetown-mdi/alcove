import { VERIFY_FILE_FLAGS } from "@jobContract/verifyReceipt";

import { cliMessageSentence } from "./consoleInvitationModel";

import type { ConsoleVerifyOutcome } from "@psi/jobClient/verifyReceiptClient";
import type { StatusColour } from "@theme";
import type { VerifyFileField } from "@jobContract/verifyReceipt";

const VERIFY_SLOT_TEXT: Readonly<
  Record<VerifyFileField, { name: string; hint: string }>
> = {
  record: {
    name: "Exchange record or signed receipt",
    hint: "The run's alcove-record-<time>.json, or its alcove-receipt-<time>.json when you have no record.",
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
  partnerTerms: {
    name: "Your partner's linkage terms",
    hint: "Optional. Defaults to the terms file beside the record.",
  },
  identityFile: {
    name: "Your signing identity",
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
  "partnerTerms",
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

/** What the console verify page shows for a check's outcome: an alert, and
 * the report `alcove verify-receipt` printed when it gave a verdict. */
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

/**
 * The view of `outcome`. The report is shown as the CLI printed it, escaped
 * there; the CLI's stderr message is escaped here, its one sink.
 */
export function consoleVerifyView(
  outcome: ConsoleVerifyOutcome,
): ConsoleVerifyView {
  switch (outcome.status) {
    case "verdict":
      return {
        ...VERDICT_VIEWS[outcome.verdict],
        message:
          outcome.cliMessage === null
            ? "The report from alcove verify-receipt follows."
            : `The report from alcove verify-receipt follows. It also noted: ${cliMessageSentence(outcome.cliMessage)}`,
        report: outcome.report,
      };
    case "refused":
      return {
        color: "error",
        title: "alcove verify-receipt refused these inputs",
        message: `alcove verify-receipt gave no verdict. ${cliMessageSentence(outcome.cliMessage)} Check the files you chose, then verify again.`,
      };
    case "file-not-in-folder":
      return {
        color: "error",
        title: "A file is no longer in your folder",
        message: `The file chosen for ${verifySlotLabel(outcome.field)} is not in your working folder. Choose it again, then verify again.`,
      };
    case "busy":
      return {
        color: "warn",
        title: "Another check is running",
        message: "Wait for it to finish, then verify again.",
      };
    case "failed":
      return {
        color: "error",
        title: "The check did not finish",
        message:
          "alcove verify-receipt stopped before it gave a verdict. Verify again.",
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
