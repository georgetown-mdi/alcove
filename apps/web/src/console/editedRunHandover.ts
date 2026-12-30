import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";

/** What a stopped accept leaves to the create screen, which alone edits and
 * runs an `alcove.yaml` as it is: the console's read of the file, and the input
 * file with the delimiter it was read by. */
export interface EditedRun {
  answer: Extract<MountedConfigurationAnswer, { kind: "opened" }>;
  file: ProfiledJobInput;
  delimiter: CsvDelimiterChoice;
}

let handedOver: EditedRun | undefined;

/** Leave `run` to the create screen the page goes to next. */
export function handOverEditedRun(run: EditedRun): void {
  handedOver = run;
}

/** The run left to the create screen, which stays until
 * {@link dropHandedOverRun}, so a repeated first render reads the same. */
export function handedOverRun(): EditedRun | undefined {
  return handedOver;
}

/** Drop the run left once the create screen shows it, so a later visit starts
 * empty. */
export function dropHandedOverRun(): void {
  handedOver = undefined;
}
