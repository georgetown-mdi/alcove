// Classifying a caught error into a process exit code, and the two boundaries
// that apply it: the classification a boundary reads when its errors vary.
// The named codes are declared in @alcove/cli-contract.

import {
  AUTHENTICATION_FAILED_EXIT_CODE,
  INPUT_NOT_FOUND_EXIT_CODE,
  INTERNAL_FAULT_EXIT_CODE,
  PARTNER_REFUSED_EXIT_CODE,
  PERSISTENCE_LOSS_EXIT_CODE,
  RECEIPT_VERIFICATION_FAILED_EXIT_CODE,
  RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE,
  STALE_KEY_FILE_EXIT_CODE,
  UNAVAILABLE_EXIT_CODE,
  UNCAUGHT_ERROR_EXIT_CODE,
  USAGE_EXIT_CODE,
} from "@alcove/cli-contract";
import {
  LocalCopyBehindError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import { commandsToCopyBeneath } from "@alcove/errors/commandsToCopy";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { proxyFailureSteps } from "@alcove/connection-settings/environmentProxy";
import {
  classifyFailure,
  firstLinkBehindTransportWraps,
  olderVersionOf,
} from "@alcove/connection/failureClass";
import { ISSUES_URL } from "@alcove/errors/projectLinks";
import { partnerCertificateCondition } from "@alcove/signing/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  markOwnValues,
  messageWithOperatorText,
  operatorSuppliedText,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shownPath } from "@alcove/party-files/commandLine";
import type { OlderVersionSide } from "@alcove/errors/errors";
import type { FailureClass } from "@alcove/connection/failureClass";

import {
  configLeftWithoutKeyOf,
  configLeftWithoutKeyStep,
  isExchangeCompleted,
  keyFileSavedConfigNotWrittenOf,
  keyFileSavedConfigNotWrittenRemedy,
  markedFailureRemedy,
  PARTNER_SIGNS_NO_CONFIGURATION_STEP,
  remedyAboveSetupStep,
} from "../failureRemedy";
import { termsRefusalNextStep } from "../termsRefusalRemedy";

/**
 * The next step shown beneath an `internal-fault` failure
 * ({@link classifyFailure}) whose message states none of its own: the same
 * step for every internal fault, since no input the operator controls moves
 * one and a retry reaches the same refusal.
 */
export const INTERNAL_FAULT_NEXT_STEP =
  `This is a fault in Alcove itself: report it at ${ISSUES_URL} with this ` +
  "message and the version from 'alcove --version'. Retrying will not help.";

/**
 * {@link INTERNAL_FAULT_NEXT_STEP} when the library classifies `err` as an
 * `internal-fault` ({@link classifyFailure}) and nothing in its cause chain
 * states its own next step (the library's `statesItsOwnNextStep`); otherwise
 * `undefined`. Such a fault's message already states its step, so adding
 * this one would give the operator two.
 */
function internalFaultNextStep(err: unknown): string | undefined {
  if (classifyFailure(err) !== "internal-fault") return undefined;
  return statesItsOwnNextStep(err) ? undefined : INTERNAL_FAULT_NEXT_STEP;
}

/**
 * The next step shown beneath a partner or terms refusal whose message states
 * none of its own: the same step for every such refusal, since a retry meets
 * the same partner and the same terms.
 */
export const PARTNER_REFUSED_NEXT_STEP =
  "Contact your partner before running again: the partner or the agreed " +
  "terms refused this exchange, and retrying unchanged will fail the same way.";

/**
 * The next step beneath a refusal of a run whose exchange had completed, in
 * place of {@link PARTNER_REFUSED_NEXT_STEP}: the one such refusal is of a
 * partner payload the result table cannot be built from, after this party's
 * records were sent.
 */
export const UNUSABLE_PARTNER_DATA_NEXT_STEP =
  "The exchange completed, but your partner's data could not be used, so " +
  "there is no result. Contact your partner before running again: a new run " +
  "sends your records again.";

/** How a party in a browser and a party on the command line or a console each
 * update Alcove: this party cannot tell which its partner runs. */
const HOW_EACH_PARTY_UPDATES =
  "In a browser, reloading the page updates it; on the command line, " +
  "updating to the latest version does (in a container, by pulling the " +
  "latest image or moving a pinned version to it), and a console also " +
  "needs a restart.";

/**
 * The next step beneath a refusal over a version mismatch, in place of
 * {@link PARTNER_REFUSED_NEXT_STEP}, by which party runs the older version.
 */
export const VERSION_MISMATCH_NEXT_STEP: Readonly<
  Record<OlderVersionSide, string>
> = {
  "this-party":
    "You run the older version of Alcove: update it to the latest version " +
    "(in a container, pull the latest image, or move a pinned version to " +
    "it), then run the exchange again.",
  partner:
    "Your partner runs the older version of Alcove: ask them to update it, " +
    `then run the exchange again. ${HOW_EACH_PARTY_UPDATES}`,
  unknown:
    "Check with your partner which version of Alcove each of you runs: " +
    "whoever runs the older one updates it, then run the exchange again. " +
    HOW_EACH_PARTY_UPDATES,
};

/**
 * {@link PARTNER_REFUSED_NEXT_STEP} when the library's class for `err`
 * ({@link classifyFailure}) is `partner-refused` or `receipt-not-verified`
 * and nothing in its cause chain states its own next step, or in its place
 * {@link UNUSABLE_PARTNER_DATA_NEXT_STEP} once the exchange had completed
 * ({@link isExchangeCompleted}) and {@link VERSION_MISMATCH_NEXT_STEP} for a
 * refusal over a version mismatch ({@link olderVersionOf}); otherwise
 * `undefined`, for the reason {@link internalFaultNextStep} gives.
 */
function partnerRefusalNextStep(err: unknown): string | undefined {
  const failureClass = classifyFailure(err);
  if (
    failureClass !== "partner-refused" &&
    failureClass !== "receipt-not-verified"
  )
    return undefined;
  if (statesItsOwnNextStep(err)) return undefined;
  if (isExchangeCompleted(err)) return UNUSABLE_PARTNER_DATA_NEXT_STEP;
  const olderVersion = olderVersionOf(err);
  return olderVersion === undefined
    ? PARTNER_REFUSED_NEXT_STEP
    : VERSION_MISMATCH_NEXT_STEP[olderVersion];
}

/**
 * The fixed next step the CLI adds beneath `err`:
 * {@link internalFaultNextStep} for an exit-70 fault, the step that settles
 * the terms for a refusal over a difference in them
 * ({@link termsRefusalNextStep}), {@link partnerRefusalNextStep} for any other
 * exit-76 refusal, otherwise `undefined`.
 */
export function fixedNextStep(err: unknown): string | undefined {
  return markedFixedNextStep(err)?.text;
}

function markedFixedNextStep(
  err: unknown,
): MessageWithOperatorText | undefined {
  const internalFault = internalFaultNextStep(err);
  if (internalFault !== undefined)
    return messageWithOperatorText`${internalFault}`;
  const termsRefusal = termsRefusalNextStep(err);
  if (termsRefusal !== undefined) return termsRefusal;
  const partnerRefusal = partnerRefusalNextStep(err);
  return partnerRefusal === undefined
    ? undefined
    : messageWithOperatorText`${partnerRefusal}`;
}

/** `steps`, each on lines of its own. */
function onLinesOfTheirOwn(
  steps: ReadonlyArray<string | MessageWithOperatorText>,
): MessageWithOperatorText {
  return steps
    .slice(1)
    .reduce<MessageWithOperatorText>(
      (above, step) => messageWithOperatorText`${above}\n${step}`,
      messageWithOperatorText`${steps[0] ?? ""}`,
    );
}

/**
 * `message`, a line a command shows for `err` on its own rather than through
 * {@link renderFailureForOperator}, followed by the command lines
 * {@link withCommandsToCopy} attached to `err`, each on a line of its own as
 * {@link nextStepBeneathFailure} shows them; `message` as given when `err`
 * holds none.
 */
export function withCommandsToCopyBeneath(
  message: string,
  err: unknown,
): string {
  const commands = commandsToCopyBeneath(err);
  return commands === undefined ? message : `${message}\n${commands}`;
}

/**
 * What to check about the network's proxy ({@link proxyFailureSteps}), escaped,
 * where `err` can be a connection that failed: none for a run the partner
 * refused, a fault in Alcove, or an exchange that completed.
 */
export function proxySteps(err: unknown): string[] {
  const failureClass = classifyFailure(err);
  if (
    (failureClass !== "unavailable" && failureClass !== "usage-error") ||
    isExchangeCompleted(err)
  )
    return [];
  return proxyFailureSteps().map((step) => redactAndSanitizeForDisplay(step));
}

/**
 * The next step shown beneath `err`: the command lines
 * {@link withCommandsToCopy} attached, one per line, then
 * {@link fixedNextStep} when that applies,
 * else the CLI's remedy for a catalog cause the chain holds
 * ({@link failureRemedy}). On an online setup that saved its key file and
 * stopped before its configuration ({@link keyFileSavedConfigNotWrittenOf}),
 * the step for that state follows a fixed step, or takes the catalog remedy's
 * place, since that remedy's "run again" is refused on the key file, except
 * for the kinds {@link remedyAboveSetupStep} names, whose remedy it follows;
 * on a setup that kept no configuration, a partner that stopped the run
 * because it signs and this party does not puts
 * {@link PARTNER_SIGNS_NO_CONFIGURATION_STEP} above the setup step. An
 * acceptance into a kept configuration that stopped because the partner does
 * not sign takes the setup step with its `partnerUnsigned` option. A
 * configuration a failed key write left on disk
 * ({@link configLeftWithoutKeyOf}) adds its step, and a connection that
 * failed through the network's proxy adds {@link proxySteps} last.
 */
export function nextStepBeneathFailure(err: unknown): string | undefined {
  return markedNextStepBeneathFailure(err)?.text;
}

/**
 * {@link nextStepBeneathFailure} with this party's own paths, and the command
 * lines that name one, marked, for the event stream's `nextStepSpans`. Each
 * part is display-safe as given.
 */
export function markedNextStepBeneathFailure(
  err: unknown,
): MessageWithOperatorText | undefined {
  const leftConfig = configLeftWithoutKeyOf(err);
  const commands = commandsToCopyBeneath(err);
  const steps = [
    commands === undefined
      ? undefined
      : onLinesOfTheirOwn(
          commands
            .split("\n")
            .map(
              (line) => messageWithOperatorText`${operatorSuppliedText(line)}`,
            ),
        ),
    nextStepForRun(err),
    leftConfig === undefined
      ? undefined
      : markOwnValues(configLeftWithoutKeyStep(leftConfig), [
          shownPath(leftConfig),
        ]),
    ...proxySteps(err),
  ].filter((step) => step !== undefined);
  return steps.length === 0 ? undefined : onLinesOfTheirOwn(steps);
}

function nextStepForRun(err: unknown): MessageWithOperatorText | undefined {
  const fixed = markedFixedNextStep(err);
  const setup = keyFileSavedConfigNotWrittenOf(err);
  if (setup === undefined) return fixed ?? markedFailureRemedy(err);
  const markedSetupStep = (step: string): MessageWithOperatorText =>
    markOwnValues(step, [
      shownPath(setup.keyPath),
      shownPath(setup.configPath),
    ]);
  const kept = setup.state === "configuration-kept";
  // Exit 73 is a result lost after the exchange completed.
  const exchangeComplete =
    isExchangeCompleted(err) ||
    annotatedExitCode(err) === PERSISTENCE_LOSS_EXIT_CODE;
  if (kept && partnerCertificateCondition(err) === "absent")
    return markedSetupStep(
      keyFileSavedConfigNotWrittenRemedy(
        setup,
        { kind: "failed", errorStatesItsStep: false, exchangeComplete },
        { partnerUnsigned: true },
      ),
    );
  const cause = failureCauseOf(err);
  const signingChoices =
    !kept &&
    cause?.kind === "partner-refused-certificate" &&
    cause.certificate === "absent";
  // The partner's abort states no step of its own here: the setup step names
  // the new invitation beneath the signing choices.
  const setupStep = markedSetupStep(
    keyFileSavedConfigNotWrittenRemedy(setup, {
      kind: "failed",
      errorStatesItsStep:
        fixed !== undefined || (!signingChoices && statesItsOwnNextStep(err)),
      exchangeComplete,
    }),
  );
  const before =
    fixed ??
    (signingChoices
      ? PARTNER_SIGNS_NO_CONFIGURATION_STEP
      : remedyAboveSetupStep(err));
  return before === undefined
    ? setupStep
    : onLinesOfTheirOwn([before, setupStep]);
}

/**
 * The display-safe text a command boundary shows for a failure: the
 * sanitized error chain, followed on its own line by
 * {@link nextStepBeneathFailure} where there is one. The terminal event's
 * `message` is this same text, so stderr and the event stream state the same
 * step, and its `nextStep` is that step alone.
 */
export function renderFailureForOperator(err: unknown): string {
  const text = sanitizeErrorForDisplay(err);
  const nextStep = nextStepBeneathFailure(err);
  return nextStep === undefined ? text : `${text}\n${nextStep}`;
}

/**
 * An input file named on the command line or in the configuration that does
 * not exist. {@link exitCodeForError} maps it to
 * {@link INPUT_NOT_FOUND_EXIT_CODE}.
 */
export class InputNotFoundError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InputNotFoundError";
  }
}

/**
 * The exit code for two record verify verdicts one run reports: a failure
 * outranks an incomplete verdict, which outranks a verified one. Not a
 * numeric maximum, since the incomplete code is the larger number.
 */
export function worseReceiptVerdictExitCode(a: number, b: number): number {
  const rank = (code: number): number =>
    code === RECEIPT_VERIFICATION_FAILED_EXIT_CODE
      ? 2
      : code === RECEIPT_VERIFICATION_INCOMPLETE_EXIT_CODE
        ? 1
        : 0;
  return rank(a) >= rank(b) ? a : b;
}

const EXIT_CODE = annotationKey<number>("exit code");

/**
 * `err`, annotated with the exit code {@link exitCodeForError} reports for it
 * when the library's class for it has no code of its own.
 */
export function withExitCode<E extends object>(err: E, exitCode: number): E {
  return annotate(err, EXIT_CODE, exitCode);
}

/**
 * The code {@link withExitCode} annotated on `err` or on the nearest link of
 * its cause chain holding one, so a wrap keeps the code; `options.ownOnly`
 * reads `err` itself only.
 */
export function annotatedExitCode(
  err: unknown,
  options: { readonly ownOnly?: boolean } = {},
): number | undefined {
  return annotationOf(err, EXIT_CODE, options);
}

/**
 * `err`, annotated with `PERSISTENCE_LOSS_EXIT_CODE` (73) unless it holds a
 * code itself: a code inherited from a cause does not outrank the loss of a
 * result an exchange that completed was owed.
 */
export function withPersistenceLossExitCode(err: unknown): unknown {
  if (
    typeof err === "object" &&
    err !== null &&
    annotatedExitCode(err, { ownOnly: true }) === undefined
  )
    withExitCode(err, PERSISTENCE_LOSS_EXIT_CODE);
  return err;
}

/**
 * The exit code each library {@link FailureClass} reports, or `undefined` for a
 * class with no code of its own, which {@link exitCodeForError} resolves from
 * {@link annotatedExitCode} or EX_UNAVAILABLE (69).
 */
function exitCodeForFailureClass(
  failureClass: FailureClass,
): number | undefined {
  switch (failureClass) {
    case "usage-error":
      return USAGE_EXIT_CODE;
    case "internal-fault":
      return INTERNAL_FAULT_EXIT_CODE;
    case "partner-refused":
    case "receipt-not-verified":
      return PARTNER_REFUSED_EXIT_CODE;
    case "authentication-failed":
      return AUTHENTICATION_FAILED_EXIT_CODE;
    case "trust-check-failed":
    case "cancelled":
    case "unavailable":
      return undefined;
  }
}

/**
 * The process exit code a caught command error reports:
 * {@link INPUT_NOT_FOUND_EXIT_CODE} (66) for an {@link InputNotFoundError}
 * and {@link STALE_KEY_FILE_EXIT_CODE} (65) for the library's
 * `LocalCopyBehindError`, each bare or behind `transport`-kind wraps
 * ({@link firstLinkBehindTransportWraps}); else the code of the library's class
 * for it ({@link classifyFailure}): EX_USAGE (64) for `usage-error`,
 * {@link INTERNAL_FAULT_EXIT_CODE} (70) for
 * `internal-fault`, {@link PARTNER_REFUSED_EXIT_CODE} (76) for
 * `partner-refused` and `receipt-not-verified`, and
 * {@link AUTHENTICATION_FAILED_EXIT_CODE} (77) for `authentication-failed`;
 * otherwise {@link annotatedExitCode}, else EX_UNAVAILABLE (69). A usage
 * failure (a `UsageError` or an `OperatorConfigError`) is classified
 * `usage-error` and so maps to 64.
 *
 * The annotated rung is what gives a run whose exchange completed while its
 * result file did not reach disk `PERSISTENCE_LOSS_EXIT_CODE` (73).
 */
export function exitCodeForError(err: unknown): number {
  const firstLink = firstLinkBehindTransportWraps(err);
  if (firstLink instanceof InputNotFoundError) return INPUT_NOT_FOUND_EXIT_CODE;
  if (firstLink instanceof LocalCopyBehindError)
    return STALE_KEY_FILE_EXIT_CODE;
  const classCode = exitCodeForFailureClass(classifyFailure(err));
  if (classCode !== undefined) return classCode;
  return annotatedExitCode(err) ?? UNAVAILABLE_EXIT_CODE;
}

/**
 * Log a caught error ({@link renderFailureForOperator}) at error level and end
 * the run with `code` ({@link endRun}). The single log-and-exit step
 * {@link runOrExit} routes a caught error through, so the error-level routing
 * and the sanitized formatting cannot drift between call sites. The caller
 * passes `code`, usually the result of {@link exitCodeForError}, which
 * classifies the error and maps it to its code. Typed `never`, since it
 * always throws.
 */
export function exitWithError(
  log: { error: (message: string) => void },
  err: unknown,
  code: number,
): never {
  log.error(renderFailureForOperator(err));
  return exitOnFailure(err, code);
}

/**
 * Thrown by {@link endRun} once the run's exit code is set. Its message is
 * the `exit:<code>` form the CLI's tests match an exit by.
 */
class RunEnded extends Error {
  constructor(readonly exitCode: number) {
    super(`exit:${exitCode}`);
    this.name = "RunEnded";
  }
}

/**
 * End the run with `code`: set `process.exitCode` and throw an error that
 * unwinds the command to the entry point (`index.ts`), which recognizes it
 * with {@link isRunEnded} and lets the process exit on its own. Not
 * `process.exit`: on Node 26 it can hang for good when a V8 background thread
 * is waiting for the main thread to collect garbage, which a natural exit
 * does not.
 */
export function endRun(code: number): never {
  process.exitCode = code;
  runEndObserver?.(code);
  throw new RunEnded(code);
}

let runEndObserver: ((code: number) => void) | undefined;

/** @internal */
export function observeRunEnd(
  observer: ((code: number) => void) | undefined,
): void {
  runEndObserver = observer;
}

/**
 * Whether `err` is the error {@link endRun} throws, which every catch between
 * an exit boundary and the entry point passes on unchanged.
 */
export function isRunEnded(err: unknown): boolean {
  return err instanceof RunEnded;
}

/**
 * Where the exit boundary reports the failure it ends the process on, with
 * the exit code it ends it with. Installed by the machine-interface stream
 * once its fd-3 preflight has passed ({@link installTerminalFailureReporter}),
 * so every failure reaching a boundary after that point is reported on the
 * stream; `undefined` while no stream is open.
 */
let terminalFailureReporter:
  ((err: unknown, exitCode: number) => void) | undefined;

/**
 * Install the function {@link exitOnFailure} hands each failure to before
 * the run ends, replacing any installed before it; `undefined` removes it.
 * Called by the machine-interface stream when it opens.
 */
export function installTerminalFailureReporter(
  reporter: ((err: unknown, exitCode: number) => void) | undefined,
): void {
  terminalFailureReporter = reporter;
}

/**
 * Report `err` to the installed terminal-failure reporter, when one is
 * installed. A reporter that throws has its failure written to stderr on one
 * line.
 */
function reportTerminalFailure(err: unknown, code: number): void {
  try {
    terminalFailureReporter?.(err, code);
  } catch (reportErr) {
    process.stderr.write(
      `Could not write the failure to the event stream: ${sanitizeErrorForDisplay(reportErr).replace(/\s+/g, " ")}\n`,
    );
  }
}

/**
 * {@link reportTerminalFailure}, then {@link endRun} with `code` even if the
 * report itself throws.
 */
function exitOnFailure(err: unknown, code: number): never {
  try {
    reportTerminalFailure(err, code);
  } finally {
    endRun(code);
  }
}

/**
 * The last resort for an error that escaped every command handler: shown
 * through {@link renderFailureForOperator} on stderr, reported as
 * {@link exitWithError} reports a failure, and exit code 1 set. It returns:
 * its one caller is the entry point, where the process then exits on its own.
 */
export function reportUncaughtError(err: unknown): void {
  try {
    console.error(renderFailureForOperator(err));
    reportTerminalFailure(err, UNCAUGHT_ERROR_EXIT_CODE);
  } finally {
    process.exitCode = UNCAUGHT_ERROR_EXIT_CODE;
  }
}

/**
 * Run a command body, mapping any thrown error to the run's exit through
 * {@link exitCodeForError}. This is the single error->exit boundary for the
 * commands that conduct or set up an exchange: routing the whole handler body
 * through it means a thrown or rejected step exits with its classified code
 * rather than crashing with an unhandled rejection or exiting 1. The error
 * {@link endRun} throws passes through unchanged.
 *
 * `logger` is the logger the failure is shown on, or the name of one. A name
 * is resolved lazily in the catch, so it picks up whatever sink and level the
 * body installed rather than binding to the defaults before the command has
 * parsed its flags; a command that configures its logging before the body
 * passes that logger itself.
 */
export async function runOrExit(
  logger: string | { error: (message: string) => void },
  body: () => Promise<void>,
): Promise<void> {
  try {
    await body();
  } catch (err) {
    if (isRunEnded(err)) throw err;
    const log = typeof logger === "string" ? getLogger(logger) : logger;
    exitWithError(log, err, exitCodeForError(err));
  }
}
