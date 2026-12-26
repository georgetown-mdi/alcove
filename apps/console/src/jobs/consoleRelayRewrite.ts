import {
  INTERNAL_FAULT_EXIT_CODE,
  WARNING_EVENT_ML_DSA_87_NOT_CHECKED,
  isWarningEventPartnerCertificateMove,
} from "@alcove/cli-contract";
import {
  joinRawErrorCauseChain,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { MAX_ERROR_CAUSE_DEPTH } from "@alcove/errors/failureAnnotation";
import { errorWithPartnerCauseLinks } from "@alcove/untrusted-text/partnerOriginText";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  ERROR_MESSAGE_CHAIN_FIELD,
  ERROR_NEXT_STEP_FIELD,
} from "@alcove/console-job-api/relayErrorChain";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";

import {
  PARTNER_CERTIFICATE_MOVED_SOURCE,
  PARTNER_CERTIFICATE_MOVE_UNRECORDED_SOURCE,
  PARTNER_CERTIFICATE_PINNED_SOURCE,
  PARTNER_PIN_UNRECORDABLE_FAILURE,
  partnerCertificateMoveNotice,
  partnerCertificatePinnedNotice,
  recordedPartnerFingerprint,
} from "./partnerPinNotice";
import { withConsolePayloadReceiveTakenNotice } from "./payloadReceiveTakenNotice";
import { workdirArtifactPath } from "./workdir";

import type { JobRecord } from "./jobManager";
import type { PartnerOriginText } from "@alcove/untrusted-text/partnerOriginText";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";

/** How the cause link naming the child's stderr introduces it. */
const STDERR_CAUSE_LABEL = "the CLI wrote on stderr: ";

/** What a refused child wrote on stderr, from its beginning, as the cause link
 * {@link InvitationRefusedError.cliMessage} describes, or null where it wrote
 * nothing. */
export function refusalCliMessage(
  message: string,
  stderrTail: PartnerOriginText | null,
): string | null {
  return stderrTail === null
    ? null
    : (rawChainLinks(
        errorWithPartnerCauseLinks(message, STDERR_CAUSE_LABEL, stderrTail, {
          processOutput: true,
        }),
      )[1] ?? null);
}

/**
 * A synthesized terminal naming what the CLI printed on stderr, so an operator
 * whose run emitted no terminal event reads the cause rather than only that the
 * stream broke.
 *
 * The tail rides a LABELLED CAUSE LINK of its own rather than being
 * interpolated into the first-party message, and it is the branded type that
 * holds that apart rather than this site's own care: the tail arrives as a
 * {@link PartnerOriginText}, which no `+`, template or `join` accepts, so
 * `errorWithPartnerCauseLinks` is the only way to put it in front of an
 * operator and the labelling, redacting and control-replacing are its
 * obligation. What that buys the reader of this console: a chooser's bytes
 * composed into the first-party sentence could spell whatever delimiter closed
 * them and read on as console copy, which on the persistence-loss terminal is a
 * do-not-repeat instruction the operator must not misread.
 *
 * The flat `message` field stays this console's own text at every width of
 * tail, and a run whose child wrote nothing carries no chain at all, which the
 * seat reads as the flat field.
 *
 * The tail's own line breaks stay line breaks, so a `caused by: ` line of the
 * CLI's chain opens a link of its own where the seat splits the chain, and the
 * seat's cap on each link keeps that link's beginning.
 *
 * The return type bars a `cause`: these links are composed raw, and a terminal
 * carrying a cause would reach the seat as a failure cause whose report text
 * is read as already escaped.
 */
export function diagnosedTerminal(
  category: "output" | "exchange",
  message: string,
  stderrTail: PartnerOriginText | null,
): RelayEvent & { cause?: never } {
  const chain =
    stderrTail === null
      ? null
      : rawChainLinks(
          errorWithPartnerCauseLinks(message, STDERR_CAUSE_LABEL, stderrTail, {
            processOutput: true,
          }),
        );
  return {
    v: 1,
    type: "error",
    category,
    message,
    ...(chain === null ? {} : { [ERROR_MESSAGE_CHAIN_FIELD]: chain }),
  };
}

/**
 * The message of the terminal synthesized for a run that exited
 * {@link INTERNAL_FAULT_EXIT_CODE} with no terminal event: what stopped it, and
 * what to report it with -- the run log where this run captured one, else the
 * stderr link beside the message, else the message itself.
 */
export function internalFaultStopMessage(
  logCaptured: boolean,
  stderrLinked: boolean,
): string {
  const reportWith = logCaptured
    ? "the run log this page offers to download"
    : stderrLinked
      ? "what the CLI wrote on stderr, below"
      : "this message";
  return (
    "the exchange process stopped on a fault in Alcove itself before " +
    `reporting it (exit ${INTERNAL_FAULT_EXIT_CODE}); report the fault with ` +
    reportWith
  );
}

/**
 * An error's own message and each of its causes' messages, in order, as the
 * relay's chain field holds them -- RAW, since the seat rendering the chain
 * escapes each link once ({@link CliRunDiagnostics}).
 *
 * It reads a plain `Error`, so it is no second way out of the branded type: the
 * links it returns are whatever built the error, and for a synthesized terminal
 * that is the one elimination, which has already labelled, redacted,
 * control-replaced and fitted every partner byte on them.
 *
 * Walked to `MAX_ERROR_CAUSE_DEPTH`, the depth the relay's own derivation of
 * this field stops at (`sanitizeErrorChainLinks` in {@link CliRunDiagnostics}'s
 * module), so the field holds the same shape whichever route filled it and no
 * chain can walk without end.
 */
export function rawChainLinks(error: Error): Array<string> {
  const links: Array<string> = [];
  let link: unknown = error;
  while (link instanceof Error && links.length < MAX_ERROR_CAUSE_DEPTH) {
    links.push(link.message);
    link = (link as { cause?: unknown }).cause;
  }
  return links;
}

/** Why `error`, raised by the code the console shares with the CLI, refused
 * `alcove.yaml` or an edit of it: raw apart from redacted key material, so the
 * screen showing it escapes it. Its only line breaks that are not the file's
 * own text are the ones between an error and its cause. */
export function sharedCodeRefusalDetail(error: unknown): string {
  return redactPrivateKeyMaterial(
    joinRawErrorCauseChain(
      rawChainLinks(error instanceof Error ? error : new Error(String(error))),
    ),
  );
}

/**
 * The event the browser is served in place of the one the child emitted: the
 * first-contact pin messages and the notice of payload columns taken without
 * asking, whose CLI wording names the configuration file written, a path
 * inside this container. Every other event passes through untouched.
 */
export function relayedForConsole(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (event.type === "warning")
    return withConsolePayloadReceiveTakenNotice(
      rewrittenPartnerCertificateMoveNotice(
        record,
        rewrittenPartnerPinNotice(record, event),
      ),
      {
        mode: record.handoff.mode,
        runsInWorkingFolder: record.runsInWorkingFolder,
      },
    );
  if (event.type === "error")
    return rewrittenTermsProposalRefusal(
      record,
      rewrittenPartnerPinFailure(record, event),
    );
  return event;
}

/**
 * Whether a relayed `error` event states that its run wrote the partner's
 * changed terms beside its configuration (`termsChange` in
 * docs/spec/CLI_EVENTS.md).
 */
export function statesWrittenTermsProposal(event: RelayEvent): boolean {
  const termsChange = event.termsChange;
  return (
    event.category === "config" &&
    termsChange !== null &&
    typeof termsChange === "object" &&
    (termsChange as { proposalWritten?: unknown }).proposalWritten === true
  );
}

/** The console's account of a run of the opened configuration that stopped on
 * a partner terms change and wrote it as a proposal. */
export const TERMS_PROPOSAL_REFUSAL =
  "Your partner's linkage terms changed since your last exchange, so this " +
  "run stopped before any linkage key or payload was sent and your configuration " +
  "was not changed. Review the change below. Apply it to the alcove.yaml in " +
  "your working folder and run the exchange again, or start over to leave " +
  "the configuration as it is.";

/** The console's account of any other run that stopped on a partner terms
 * change and wrote it as a proposal: its configuration is composed per run,
 * so there is nothing on the mount to apply the change to. */
export const TERMS_CHANGE_REFUSAL =
  "Your partner's linkage terms differ from the terms this run was given, " +
  "so it stopped before any linkage key or payload was sent. Review the change " +
  "below, agree on the terms with your partner, and start over.";

/**
 * Replace the CLI's refusal of a partner terms change it wrote as a proposal,
 * whose wording names the container paths of the job's composed configuration
 * and an `alcove terms apply` command for them, with the console's own account.
 * Every other event passes through untouched.
 */
function rewrittenTermsProposalRefusal(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (!statesWrittenTermsProposal(event)) return event;
  const message =
    record.termsProposalBasis !== null
      ? TERMS_PROPOSAL_REFUSAL
      : TERMS_CHANGE_REFUSAL;
  return withConsoleErrorMessage(event, message);
}

/**
 * `event` with `message` as the console's own account in place of the CLI's:
 * the flat field and the chain both, and no CLI next step beneath it.
 */
function withConsoleErrorMessage(
  event: RelayEvent,
  message: string,
): RelayEvent {
  const { [ERROR_NEXT_STEP_FIELD]: _nextStep, ...rest } = event;
  return { ...rest, message, [ERROR_MESSAGE_CHAIN_FIELD]: [message] };
}

/**
 * Replace the CLI's first-contact pin notice with the console's own, which
 * states the recorded fingerprint and names no file.
 *
 * The CLI's wording names the configuration file it wrote the pin into, a path
 * inside this container: every other console surface holds paths back, and a
 * relayed warning is no exception. The value is read out of the configuration
 * the CLI was started with rather than out of the sentence
 * ({@link recordedPartnerFingerprint}); for a webrtc run that is the working
 * folder's `alcove.yaml`, where the pin stays for the next exchange.
 *
 * A run whose composed configuration already named a partner fingerprint had no
 * first contact to report, so its warning relays in the CLI's own words rather
 * than taking console copy stating a pin was adopted
 * ({@link JobRecord.partnerFingerprintPinnedAtCreation}).
 *
 * Gated on the run signing receipts as well, the gate the failure rebuild below
 * holds: only a signing run pins anything, so console copy about a pin this run
 * adopted is composed only where this server launched a run that could adopt one
 * ({@link JobRecord.receiptRequested}).
 */
function rewrittenPartnerPinNotice(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (
    event.source !== PARTNER_CERTIFICATE_PINNED_SOURCE ||
    !record.receiptRequested ||
    record.partnerFingerprintPinnedAtCreation
  )
    return event;
  return {
    ...event,
    message: partnerCertificatePinnedNotice(
      recordedPartnerFingerprint(runConfigurationPath(record)),
      record.runsInWorkingFolder,
      statesMlDsa87NotChecked(event),
    ),
  };
}

/** Whether a relayed pin or move warning states that the certificate the run
 * now trusts had its ML-DSA-87 self-signature unchecked. */
function statesMlDsa87NotChecked(event: RelayEvent): boolean {
  return event.mlDsa87SelfSignature === WARNING_EVENT_ML_DSA_87_NOT_CHECKED;
}

/**
 * Replace the CLI's notice of a moved pin, which names a path inside this
 * container, with the console's own ({@link partnerCertificateMoveNotice}).
 * The move is saved only where the CLI recorded it in the working folder's
 * `alcove.yaml`; a run composed into its own folder recorded it in a file no
 * later run reads. Gated on the run signing receipts, as the first-contact
 * rebuild is.
 */
function rewrittenPartnerCertificateMoveNotice(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (
    (event.source !== PARTNER_CERTIFICATE_MOVED_SOURCE &&
      event.source !== PARTNER_CERTIFICATE_MOVE_UNRECORDED_SOURCE) ||
    !record.receiptRequested
  )
    return event;
  const move = event.partnerCertificateMove;
  return {
    ...event,
    message: partnerCertificateMoveNotice(
      isWarningEventPartnerCertificateMove(move) ? move : undefined,
      !record.runsInWorkingFolder
        ? "composed"
        : event.source === PARTNER_CERTIFICATE_MOVED_SOURCE
          ? "saved"
          : "unsaved",
      new Date().toISOString().slice(0, 10),
      statesMlDsa87NotChecked(event),
    ),
  };
}

/** The configuration the CLI was started with: the working folder's for a
 * webrtc run, the one composed into the workdir for any other exchange. */
function runConfigurationPath(record: JobRecord): string {
  return (
    record.exchangeFiles?.configPath ??
    workdirArtifactPath(record.workdir, JOB_FILE_NAMES.config)
  );
}

/**
 * Replace the terminal failure of a first contact whose pin could not be
 * recorded with the console's own, which names no file and asks the partner for
 * the value -- the CLI's remedies are an edit of that file and a writable
 * mount of it, neither of which a console operator can act on.
 *
 * The failure is identified from what this server knows rather than from the
 * child's wording: the run signs receipts, its composed configuration holds no
 * pin, so no first contact has been recorded, and the message states the path
 * of that configuration, which is the whole of what must not cross. Both the
 * flat field and the derived chain are read, since the path may sit in either,
 * and both are replaced together so the seat shows the console's sentence
 * whichever it reads ({@link ERROR_MESSAGE_CHAIN_FIELD}).
 *
 * Both sides of that search are display text: a data root holding a backslash or
 * any character outside printable ASCII reaches the event as its escape, and a
 * raw spelling would not be found there -- leaving the path to cross. The path
 * is escaped to the same form rather than the event's text unescaped, since the
 * escaped text is what would reach the operator
 * ({@link configPathAsRelayed}). Matching one spelling of one path is a stopgap:
 * the general close is a partner-origin type that makes a path-bearing message
 * unrenderable at this boundary rather than searched for here.
 */
function rewrittenPartnerPinFailure(
  record: JobRecord,
  event: RelayEvent,
): RelayEvent {
  if (event.category !== "config" || !record.receiptRequested) return event;
  const configPath = runConfigurationPath(record);
  const searchedPath = configPathAsRelayed(configPath);
  if (
    !errorDisplayStrings(event).some((text) => text.includes(searchedPath)) ||
    recordedPartnerFingerprint(configPath) !== undefined
  )
    return event;
  return withConsoleErrorMessage(event, PARTNER_PIN_UNRECORDABLE_FAILURE);
}

/**
 * A container path as it reads on a relayed `error` event, which is the form
 * {@link rewrittenPartnerPinFailure} has to search for.
 *
 * TWO display escapes stand between the path and that search, not one. The CLI
 * escapes its whole terminal message where it builds the event (`buildErrorEvent`
 * in `apps/cli/src/eventStream.ts`), and the relay escapes every string field it
 * validates again at the trust boundary (`validateAndSanitizeEvent` in
 * `./cliDriver.ts`, whose derivation of the chain field escapes per link). The
 * second pass doubles the first pass's backslashes, so a data root spelled
 * `root-\xfc` after the CLI's escape reads `root-\\xfc` on the event and a
 * once-escaped needle does not occur in it. A path of printable ASCII with no
 * backslash is unchanged by either pass, so this is the one spelling that
 * matches whatever the path holds.
 *
 * `Infinity` on both passes: what is wanted here is the escape and not the cap,
 * whose truncation is the callers' own and would cut the needle short.
 */
function configPathAsRelayed(configPath: string): string {
  return sanitizeForDisplay(
    sanitizeForDisplay(configPath, { maxLength: Infinity }),
    { maxLength: Infinity },
  );
}

/** Every string a relayed `error` event puts in front of the operator: the flat
 * message field, the links of the chain the relay derived from it, which is
 * what the seat renders when it holds any text, and the next step. */
function errorDisplayStrings(event: RelayEvent): Array<string> {
  const chain = event[ERROR_MESSAGE_CHAIN_FIELD];
  return [
    event.message,
    ...(Array.isArray(chain) ? chain : []),
    event[ERROR_NEXT_STEP_FIELD],
  ].filter((text): text is string => typeof text === "string");
}
