// The verdict `alcove doctor` produces, in both of its renderings: the
// machine-readable JSON a script consumes and the human-readable check lines
// an operator reads. The two are built from one record set so a check cannot be
// reported one way to a script and another way to a person.

import {
  DOCTOR_FINDINGS_EXIT_CODE,
  UNAVAILABLE_EXIT_CODE,
} from "@alcove/cli-contract";
import type { CheckRemedy } from "@alcove/cli-contract";
import { partnerCommandLead } from "@alcove/failure-causes/partnerCommands";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { PartnerCommandStep } from "@alcove/failure-causes/partnerCommands";
import type {
  RelayTransport,
  WebSocketRelayCheckOutcome,
} from "@alcove/relay/relayCheck";

import { MOVED_COMMANDS } from "../movedCommands";
import { partnerCommandRows } from "../partnerCommandLines";
import { CLI_COMMAND_PATHS } from "../usageHints";
import { asciiSafeJsonLine } from "../util/jsonLine";

export type { RelayTransport };

/**
 * Schema version of the `--json` verdict. A consumer reads this field first and
 * refuses a version it does not know; every additive field is compatible within
 * a version, and a removed or re-meaned field takes a new one.
 */
export const DOCTOR_VERDICT_VERSION = 1;

/** Which check set produced a verdict. */
export type DoctorMode = "probe" | "mount" | "relay" | "key-store";

/**
 * The outcome of a single check. `warn` is a check that ran and does not block
 * an exchange, but has a meaning and an action the operator should read.
 * `skipped` covers both "an earlier check failed so this one never ran" and
 * "this check does not apply to the inputs given", which the check's `meaning`
 * distinguishes.
 */
export type DoctorCheckStatus = "ok" | "warn" | "fail" | "skipped";

/**
 * The roll-up a caller keys on: `ok` (nothing blocks an exchange here),
 * `fix_and_retry` (a check returned an actionable verdict; change something and
 * run again), `fatal` (the checks could not be run at all, so nothing was
 * established either way).
 */
export type DoctorOverall = "ok" | "fix_and_retry" | "fatal";

// Type aliases, not interfaces, for the emitted-document shapes: an object type
// alias has the implicit index signature asciiSafeJsonLine's JsonLineObject
// parameter needs, an interface does not. verdictOf's explicit field picking
// withholds a check record's human-only fields, pinned at compile time by the
// inner `satisfies DoctorCheck`; the emitted-document equality test covers
// what a `checks: report.checks` passthrough would miss.

/** One check as it appears in the `--json` verdict. */
export type DoctorCheck = {
  /** Stable identifier; the id set per mode is fixed and ordered. */
  id: string;
  status: DoctorCheckStatus;
  /** What the outcome means, when there is something to say about it. */
  meaning?: string;
  /** What to do about it. */
  action?: string;
  /** The TURN url a `relay` check asked, as the configuration lists it. */
  url?: string;
  /** The transport that url names. */
  transport?: RelayTransport;
  /**
   * The registrar of a `relay` run's enrollment check, as the configuration's
   * `invitation_relay` names it: enrolled at, or not contacted when `skipped`.
   */
  registrar?: string;
  /** When that enrollment lapses, as the registrar stated it. */
  lapses_at?: string;
  /**
   * What a `relay` run's check of a WebSocket relay found there, or why its
   * TURN relay check failed where the relay's answer says.
   */
  outcome?: WebSocketRelayCheckOutcome;
  /** The close the WebSocket relay refused the proof with, where it did. */
  close_code?: number;
  /**
   * The remedy of a `relay` run's `fail` check, the one
   * `alcove check --relay` reports for the same answer.
   */
  remedy?: CheckRemedy;
  /**
   * Beside each `remedy`: whether the partner's invitation names the relay or
   * registrar, so the partner is the one to ask where the action asks anyone.
   */
  partner_runs_relay?: boolean;
};

/**
 * A check plus the fields that exist only for the human rendering. `summary` is
 * the headline line; `detail` is the tool output behind a failure, which is
 * server-controlled text and so, by design, is absent from the JSON verdict --
 * a script gets the classified `meaning`/`action`, not raw bytes to re-render.
 */
export interface DoctorCheckRecord extends DoctorCheck {
  summary: string;
  detail?: string;
  /**
   * Set where `action` asks the partner to run a command: the human rendering
   * lists the commands on lines of their own, and `action` keeps them in its
   * sentence.
   */
  partnerStep?: PartnerCommandStep;
  /**
   * Set on a check this run was not asked for, which the human rendering
   * leaves out: the JSON verdict has it as `skipped`, since its ids are fixed.
   */
  notAskedFor?: boolean;
  /**
   * Set on a failure that stopped the run rather than one it ran and returned a
   * verdict on; it is what makes the overall `fatal`.
   */
  blocksRun?: boolean;
}

/** The full result of one run, before rendering. */
export interface DoctorReport {
  mode: DoctorMode;
  checks: DoctorCheckRecord[];
}

/** The `--json` document. */
export type DoctorVerdict = {
  version: number;
  mode: DoctorMode;
  overall: DoctorOverall;
  checks: DoctorCheck[];
};

// Record builders shared by both check sets.

/**
 * A check that passed and asks nothing of the operator. It cannot have an
 * `action`: a passing check that has one is a `warn`, which is what both
 * renderings key on.
 */
export function ok(
  id: string,
  summary: string,
  extra: Omit<Partial<DoctorCheckRecord>, "action" | "status"> = {},
): DoctorCheckRecord {
  return { id, status: "ok", summary, ...extra };
}

/** A check that passed and still has something for the operator to do. */
export function warn(
  id: string,
  summary: string,
  meaning: string,
  action: string,
  extra: Partial<DoctorCheckRecord> = {},
): DoctorCheckRecord {
  return { id, status: "warn", summary, meaning, action, ...extra };
}

export function fail(
  id: string,
  summary: string,
  meaning: string,
  action: string,
  extra: Partial<DoctorCheckRecord> = {},
): DoctorCheckRecord {
  return { id, status: "fail", summary, meaning, action, ...extra };
}

export function skipped(
  id: string,
  summary: string,
  extra: Partial<DoctorCheckRecord> = {},
): DoctorCheckRecord {
  return { id, status: "skipped", summary, ...extra };
}

/**
 * The reason every check a failure stopped the run before reaching carries.
 * One string for all of them: each record keeps a `meaning` of its own in the
 * JSON verdict, while the human rendering prints the shared one once.
 */
export const SKIPPED_BY_FAILURE_MEANING =
  "an earlier check failed and stopped the run.";

/**
 * Append a `skipped` record for every one of `ids` the run never reached, so
 * the reported check list is the full ordered set whatever stopped it. Each
 * names the check it stands for from `names`; the reason they share is stated
 * once where they are rendered.
 */
export function padSkipped<Id extends string>(
  checks: DoctorCheckRecord[],
  ids: readonly Id[],
  names: Record<Id, string>,
): DoctorCheckRecord[] {
  const seen = new Set(checks.map((check) => check.id));
  return [
    ...checks,
    ...ids
      .filter((id) => !seen.has(id))
      .map((id) =>
        skipped(id, `${names[id]} - not run.`, {
          meaning: SKIPPED_BY_FAILURE_MEANING,
        }),
      ),
  ];
}

/**
 * `checks` with the marker cross-check marked as not asked for where the run
 * was given no marker to leave or look for.
 */
export function withMarkerAsAskedFor(
  checks: DoctorCheckRecord[],
  marker: string,
): DoctorCheckRecord[] {
  if (marker !== "") return checks;
  return checks.map((check) =>
    check.id === "marker" ? { ...check, notAskedFor: true } : check,
  );
}

/**
 * Exit code per overall verdict, the closed set a caller may see from a run
 * that produced a verdict. Below 125 -- Docker's own reserved range -- and
 * following BSD `sysexits` for the two nonzero values. A usage error is not
 * in this set: it exits 64 and prints no verdict, because the checks never
 * ran. See docs/spec/CLI_DOCTOR.md, "Exit codes".
 */
export const DOCTOR_EXIT_CODE: Record<DoctorOverall, number> = {
  ok: 0,
  fix_and_retry: DOCTOR_FINDINGS_EXIT_CODE,
  fatal: UNAVAILABLE_EXIT_CODE,
};

/**
 * Roll the individual checks up. A failure that stopped the run (`blocksRun`)
 * outranks one it ran and returned a verdict on, because the two ask different
 * things of the caller: the first says the share could not be tested, the
 * second names a change to make.
 */
export function overallOf(report: DoctorReport): DoctorOverall {
  const failures = report.checks.filter((check) => check.status === "fail");
  if (failures.some((check) => check.blocksRun === true)) return "fatal";
  return failures.length > 0 ? "fix_and_retry" : "ok";
}

/** Build the `--json` document from a report, dropping the human-only fields. */
export function verdictOf(report: DoctorReport): DoctorVerdict {
  return {
    version: DOCTOR_VERDICT_VERSION,
    mode: report.mode,
    overall: overallOf(report),
    checks: report.checks.map(
      (check) =>
        ({
          id: check.id,
          status: check.status,
          ...(check.meaning !== undefined ? { meaning: check.meaning } : {}),
          ...(check.action !== undefined ? { action: check.action } : {}),
          ...(check.url !== undefined ? { url: check.url } : {}),
          ...(check.transport !== undefined
            ? { transport: check.transport }
            : {}),
          ...(check.registrar !== undefined
            ? { registrar: check.registrar }
            : {}),
          ...(check.lapses_at !== undefined
            ? { lapses_at: check.lapses_at }
            : {}),
          ...(check.outcome !== undefined ? { outcome: check.outcome } : {}),
          ...(check.close_code !== undefined
            ? { close_code: check.close_code }
            : {}),
          ...(check.remedy !== undefined ? { remedy: check.remedy } : {}),
          ...(check.partner_runs_relay !== undefined
            ? { partner_runs_relay: check.partner_runs_relay }
            : {}),
        }) satisfies DoctorCheck,
    ),
  } satisfies DoctorVerdict;
}

/**
 * The single stdout line the `--json` form emits, kept printable ASCII by
 * {@link asciiSafeJsonLine} despite operator-supplied `SMB_*` values and the
 * smbclient NT_STATUS token reaching it unescaped. See docs/spec/CLI_DOCTOR.md,
 * "The line is printable ASCII", and CONTRIBUTING.md, "Operator-facing
 * escaping".
 */
export function verdictJson(report: DoctorReport): string {
  return asciiSafeJsonLine(verdictOf(report));
}

/**
 * Bounds on the tool output held behind a failing check. smbclient can answer
 * with a whole share listing, and an operator is asked to send this output on to
 * whoever is helping them, so the excerpt is capped rather than sprayed.
 */
const MAX_DETAIL_LINES = 24;
const MAX_DETAIL_CHARS = 2000;

/**
 * Redaction runs HERE, over the whole detail, rather than over the lines this
 * returns: splitting first would leave a multi-line private-key block's
 * `BEGIN` marker on its own line and the body would render verbatim. See
 * docs/spec/CLI_DOCTOR.md, "What the verdict withholds", for the bounds and
 * the redact-before-slice ordering.
 *
 * @internal exported for testing
 */
export function clampDetail(detail: string): string[] {
  const redacted = redactPrivateKeyMaterial(detail);
  const truncated = redacted.slice(0, MAX_DETAIL_CHARS);
  const lines = truncated.split("\n").filter((line) => line.trim().length > 0);
  const kept = lines.slice(0, MAX_DETAIL_LINES);
  // Against the REDACTED length, not the raw one: the replacement is shorter
  // than the shortest marker it stands in for, so measuring the raw input would
  // report a cut whenever a block was replaced and nothing was dropped.
  if (kept.length < lines.length || truncated.length < redacted.length)
    kept.push("... (output truncated)");
  return kept;
}

const WRAP_COLUMNS = 76;

// The commands a check's text names, kept on one line by the wrap: a command
// split across two lines cannot be copied whole. Built from the CLI's own
// command paths and the old names it refuses, longest first so `doctor probe`
// is matched whole rather than as `doctor`. A command keeps the flags after it,
// each with its upper-case placeholder (`--invitation INVITATION`).
const COMMAND_IN_TEXT = new RegExp(
  `\\balcove (?:${[
    ...CLI_COMMAND_PATHS,
    ...MOVED_COMMANDS.map(({ from }) => from),
  ]
    .sort((a, b) => b.length - a.length)
    .map((path) => path.replaceAll(/[\\^$.*+?()[\]{}|-]/g, String.raw`\$&`))
    .join("|")})(?![\\w-])` +
    "(?: --[a-z][a-z-]*(?: [A-Z][A-Z0-9_]+(?![\\w-]))?)*",
  "g",
);
const COMMAND_SPACE = "\u0001";

// Wrap `text` under a fixed-width label so the continuation lines align beneath
// the first word rather than under the label, the shape the setup script's
// MEANING/ACTION blocks have and operators are asked to read back.
//
// Redaction runs HERE, over the whitespace-normalized text, ahead of the re-flow
// -- normalizing before redacting matters, not the reverse, or a marker whose
// separators are non-ASCII whitespace would be re-formed post-redaction. See
// docs/spec/DISPLAY_REDACTION.md, "Private-key redaction".
function wrapLabelled(label: string, text: string): string[] {
  const indent = " ".repeat(label.length);
  const lines: string[] = [];
  let current = label;
  const flowed = text
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .join(" ");
  const glued = redactPrivateKeyMaterial(flowed).replace(
    COMMAND_IN_TEXT,
    (command) => command.replaceAll(" ", COMMAND_SPACE),
  );
  for (const word of glued.split(" ").filter((w) => w.length > 0)) {
    if (
      current.length > label.length &&
      current.length + 1 + word.length > WRAP_COLUMNS
    ) {
      lines.push(current);
      current = indent;
    }
    current =
      current === label || current === indent
        ? current + word
        : `${current} ${word}`;
  }
  if (current.trim().length > 0) lines.push(current);
  return lines.map((line) => line.replaceAll(COMMAND_SPACE, " "));
}

const PARTNER_COMMAND_INDENT = 4;

// The action of a check that asks the partner to run a command: the ask, then
// each command on a line of its own, this version's first and each earlier
// release's marked with the release that uses it, then the step after.
function partnerStepLines(label: string, step: PartnerCommandStep): string[] {
  const indent = " ".repeat(label.length);
  const commandIndent = indent + " ".repeat(PARTNER_COMMAND_INDENT);
  return [
    ...wrapLabelled(label, `${step.ask}. ${partnerCommandLead(step.commands)}`),
    ...partnerCommandRows(step.commands, commandIndent),
    ...wrapLabelled(indent, `Then ${step.then}`),
  ];
}

/**
 * The label a check's headline has, one per status. A check that passed but
 * still asks something of the operator -- a share that works for an exchange
 * only with `--lockless-rendezvous`, a share nearly out of space -- is a `warn`
 * and is labelled WARN, keeping the setup script's distinction between "this
 * stops you" and "this is worth knowing" in both renderings.
 */
function labelOf(check: DoctorCheckRecord): string {
  if (check.status === "fail") return "FAIL";
  if (check.status === "warn") return "WARN";
  if (check.status === "skipped") return "SKIP";
  return "OK";
}

/**
 * Whether the check after this one is skipped for the same stated reason. One
 * failure leaves every check after it skipped, and each of them carries that
 * reason in the JSON verdict; printing it under every one of them buries the
 * check names between repetitions of a single sentence. The human rendering
 * prints it once, under the last check of the run that shares it, and an
 * action they also share with it.
 */
function sharesMeaningWithNext(
  checks: DoctorCheckRecord[],
  index: number,
): boolean {
  const check = checks[index];
  const next = checks[index + 1];
  if (check === undefined || next === undefined) return false;
  if (check.status !== "skipped" || next.status !== "skipped") return false;
  return check.meaning === next.meaning;
}

/**
 * Render the human-readable check lines, in check order, less each check the
 * run was not asked for.
 */
export function verdictLines(report: DoctorReport): string[] {
  const lines: string[] = [];
  const shown = report.checks.filter((check) => check.notAskedFor !== true);
  for (const [index, check] of shown.entries()) {
    lines.push(`${labelOf(check)}: ${check.summary}`);
    if (check.detail !== undefined)
      for (const line of clampDetail(check.detail)) lines.push(`      ${line}`);
    const sharesMeaning = sharesMeaningWithNext(shown, index);
    if (check.meaning !== undefined && !sharesMeaning)
      lines.push(...wrapLabelled("MEANING: ", check.meaning));
    if (
      check.action !== undefined &&
      !(sharesMeaning && check.action === shown[index + 1]?.action)
    )
      lines.push(
        ...(check.partnerStep === undefined
          ? wrapLabelled("ACTION:  ", check.action)
          : partnerStepLines("ACTION:  ", check.partnerStep)),
      );
  }
  const overall = overallOf(report);
  lines.push("");
  lines.push(
    overall === "ok"
      ? "ALL CHECKS PASSED"
      : overall === "fix_and_retry"
        ? "NOT READY YET - follow the ACTION lines above and run this again."
        : "COULD NOT RUN THE CHECKS - fix the failure above and run this again.",
  );
  return lines;
}
