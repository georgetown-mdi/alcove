import { CHECK_OUTPUT_VERSION } from "@alcove/cli-contract";

import type {
  CheckPathCauseKind,
  CheckProblem,
  CheckSigning,
} from "@alcove/cli-contract";
import type { ConfigurationCheck } from "@psi/jobClient/configurationCheckClient";
import type { KeyFileFault } from "@console/mountedConfiguration";

const KEY_FILE_PATH = "/work/.alcove.key";

const FAULT_CAUSES: Record<KeyFileFault, CheckPathCauseKind> = {
  absent: "fileMissing",
  invalid: "keyMalformed",
  newer: "keyFormatNewer",
};

/** The problem `alcove check --json` prints for a key file with `fault`. */
export function keyFileProblem(fault: KeyFileFault): CheckProblem {
  return {
    setting: "key_store",
    cause: { kind: FAULT_CAUSES[fault], path: KEY_FILE_PATH },
    remedy: { kind: fault === "newer" ? "updateAlcove" : "newInvitation" },
  };
}

/** The body `GET /api/jobs/config/check` answers for `problems`, of a file
 * that asks for `signing`. */
export function checkBody(
  problems: ReadonlyArray<CheckProblem> = [],
  signing: CheckSigning = { mode: "none" },
) {
  return { present: true, version: CHECK_OUTPUT_VERSION, problems, signing };
}

/** The check of an opened configuration whose key file has `fault`. */
export function keyFileFaultCheck(fault: KeyFileFault): ConfigurationCheck {
  return {
    status: "checked",
    problems: [
      {
        setting: "key_store",
        found: {
          cause: FAULT_CAUSES[fault],
          subject: KEY_FILE_PATH,
          remedy: {
            kind: fault === "newer" ? "updateAlcove" : "newInvitation",
          },
        },
      },
    ],
  };
}
