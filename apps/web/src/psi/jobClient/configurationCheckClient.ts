import { CHECK_OUTPUT_VERSION } from "@alcove/cli-contract";
import { LOCAL_CHECK_CAUSE_SENTENCES } from "@alcove/failure-causes/checkProblem";

import {
  MAX_CLI_MESSAGE_RESPONSE_BYTES,
  MAX_JOB_LISTING_RESPONSE_BYTES,
  isRecord,
  readBoundedJson,
  readJsonOrNull,
} from "./jobApiBody";

import type {
  CheckSigning,
  CheckUnfinishedRun,
  CheckWarning,
} from "@alcove/cli-contract";
import type { LocalCheckCauseKind } from "@alcove/failure-causes/checkProblem";

/**
 * The browser's read of `GET /api/jobs/config/check`: what `alcove check
 * --json` found in the working folder's `alcove.yaml`
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, "Checking the working folder's
 * configuration"). The problems are the CLI's; this only narrows the body.
 */

/** What a problem's remedy asks, of the kinds this page has words for. */
export type ConfigurationRemedy =
  | { kind: "changeSetting"; setting: string }
  | { kind: "mountFolder"; folder: string; mountPoint?: string }
  | { kind: "grantAccess" | "signInToShare"; path: string }
  | { kind: "updateAlcove" | "runCommand" | "nameIdentity" | "newInvitation" };

/** One problem, by the setting it is in. `found` holds its cause, the path or
 * reason the cause is stated with, and its remedy; it is absent where either
 * is of a kind this page has no words for, and the setting alone is shown. */
export interface ConfigurationProblem {
  setting: string;
  found?: {
    cause: LocalCheckCauseKind;
    subject: string;
    remedy: ConfigurationRemedy;
  };
}

/** How the check of the opened configuration ended. `signing` is what the file
 * it checked asks for of signed receipts, `unfinishedRun` the note an earlier
 * run left, and `warnings` the settings a run does not use; each is absent
 * where the answer states nothing this can read. */
export type ConfigurationCheck =
  | {
      status: "checked";
      problems: ReadonlyArray<ConfigurationProblem>;
      signing?: CheckSigning;
      unfinishedRun?: CheckUnfinishedRun;
      warnings?: ReadonlyArray<CheckWarning>;
    }
  /** It did not run, or answered with nothing this can read. `cliMessage` is
   * the CLI's own reason where it refused, null where it gave none. */
  | { status: "not-run"; cliMessage?: string | null };

function causeOf(
  value: unknown,
): { cause: LocalCheckCauseKind; subject: string } | undefined {
  if (!isRecord(value) || typeof value.kind !== "string") return undefined;
  if (!Object.hasOwn(LOCAL_CHECK_CAUSE_SENTENCES, value.kind)) return undefined;
  const cause = value.kind as LocalCheckCauseKind;
  if (cause === "connectionRoleMissing") return { cause, subject: "" };
  const subject =
    cause === "settingUnusable" || cause === "termsRefused"
      ? value.reason
      : value.path;
  return typeof subject === "string" ? { cause, subject } : undefined;
}

function remedyOf(value: unknown): ConfigurationRemedy | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, setting, folder, mountPoint, path } = value;
  switch (kind) {
    case "changeSetting":
      return typeof setting === "string" ? { kind, setting } : undefined;
    case "mountFolder":
      if (typeof folder !== "string") return undefined;
      return typeof mountPoint === "string"
        ? { kind, folder, mountPoint }
        : { kind, folder };
    case "grantAccess":
    case "signInToShare":
      return typeof path === "string" ? { kind, path } : undefined;
    case "updateAlcove":
    case "runCommand":
    case "nameIdentity":
    case "newInvitation":
      return { kind };
    default:
      return undefined;
  }
}

function problemOf(value: unknown): ConfigurationProblem | undefined {
  if (!isRecord(value) || typeof value.setting !== "string") return undefined;
  const { setting } = value;
  const cause = causeOf(value.cause);
  const remedy = remedyOf(value.remedy);
  return cause === undefined || remedy === undefined
    ? { setting }
    : { setting, found: { ...cause, remedy } };
}

function signingOf(value: unknown): CheckSigning | undefined {
  if (!isRecord(value)) return undefined;
  const { mode, identityFile } = value;
  if (mode !== "none" && mode !== "certificate") return undefined;
  return typeof identityFile === "string" ? { mode, identityFile } : { mode };
}

function unfinishedRunOf(value: unknown): CheckUnfinishedRun | undefined {
  if (!isRecord(value) || typeof value.path !== "string") return undefined;
  const { path, startedAt } = value;
  return typeof startedAt === "string" ? { path, startedAt } : { path };
}

/** The warnings where every one can be read, and none otherwise. */
function warningsOf(value: unknown): Array<CheckWarning> | undefined {
  if (!Array.isArray(value)) return undefined;
  const warnings: Array<CheckWarning> = [];
  for (const warning of value as Array<unknown>) {
    if (!isRecord(warning)) return undefined;
    const { setting, message } = warning;
    if (typeof setting !== "string" || typeof message !== "string")
      return undefined;
    warnings.push({ setting, message });
  }
  return warnings;
}

/** Check the working folder's `alcove.yaml`. Every answer but a check line
 * is `not-run`; aborting `signal` stops the check. */
export async function fetchConfigurationCheck(
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<ConfigurationCheck> {
  try {
    const response = await fetchImpl("/api/jobs/config/check", {
      method: "GET",
      signal,
    });
    if (response.status === 400) {
      const body: unknown = await readJsonOrNull(
        response,
        MAX_CLI_MESSAGE_RESPONSE_BYTES,
      );
      const cliMessage = isRecord(body) ? body.cliMessage : undefined;
      return {
        status: "not-run",
        cliMessage: typeof cliMessage === "string" ? cliMessage : null,
      };
    }
    if (!response.ok) return { status: "not-run" };
    const body: unknown = await readBoundedJson(
      response,
      MAX_JOB_LISTING_RESPONSE_BYTES,
    );
    if (
      !isRecord(body) ||
      body.present !== true ||
      body.version !== CHECK_OUTPUT_VERSION ||
      !Array.isArray(body.problems)
    )
      return { status: "not-run" };
    const problems = body.problems.map(problemOf);
    const signing = signingOf(body.signing);
    const unfinishedRun = unfinishedRunOf(body.unfinishedRun);
    const warnings = warningsOf(body.warnings);
    return problems.some((problem) => problem === undefined)
      ? { status: "not-run" }
      : {
          status: "checked",
          problems: problems as Array<ConfigurationProblem>,
          ...(signing !== undefined ? { signing } : {}),
          ...(unfinishedRun !== undefined ? { unfinishedRun } : {}),
          ...(warnings !== undefined ? { warnings } : {}),
        };
  } catch {
    return { status: "not-run" };
  }
}
