import fs from "node:fs";

import type { Argv, Arguments } from "yargs";

import { APPLY_DRY_RUN_OUTPUT_VERSION } from "@alcove/cli-contract";
import type { ApplyDryRunOutput } from "@alcove/cli-contract";
import { namesSameFile } from "@alcove/cli-contract/config-paths";

import { stripInvitationWhitespace } from "@alcove/exchange-file/invitation";
import { disclosedColumnNames } from "@alcove/linkage-terms/metadata";
import {
  decodeTermsUpdate,
  TermsUpdateRefusedError,
} from "@alcove/exchange-file/termsUpdate";
import { UsageError } from "@alcove/errors/errors";
import { assertTermsRunnable } from "@alcove/exchange/exchange";
import {
  changedPartnerBoundTerms,
  compareTerms,
  termsDeltaIsEmpty,
} from "@alcove/exchange/linkageTermsNegotiation";
import { partnerTermsUpdateCommands } from "@alcove/failure-causes/partnerCommands";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  keepFirstPartyLineBreaks,
  redactAndSanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { TermsUpdate } from "@alcove/exchange-file/termsUpdate";
import type {
  PartnerBoundTerms,
  TermsDelta,
} from "@alcove/exchange/linkageTermsNegotiation";
import { expandTilde } from "@alcove/party-files/fileUtils";
import { shownPath, shownWholePath } from "@alcove/party-files/commandLine";
import { withCommandBlockToCopy } from "@alcove/errors/commandsToCopy";

import {
  deriveAcceptedInvitationTerms,
  termsUpdateWrite,
  type AcceptedInvitationTerms,
} from "../acceptedTermsRecords";
import { DEFAULT_CONFIG_PATH, persistTermsUpdate } from "../config";
import { configuredCleaningChange } from "../configuredCleaning";
import { termsDeltaStreamFields } from "../eventStream";
import {
  consentSurfaceSink,
  displayInvitation,
  type ConsentSurfaceSink,
} from "../invitationDisplay";
import {
  addLoggingOptions,
  configFileFlag,
  keyFileFlag,
  UNCHANGED_KEY_FILE_DESCRIPTION,
} from "../optionDefinitions";
import { exchangeKeyStore } from "../config/exchangeConfig";
import { keyFilePathOf, type KeyStore } from "../keyStore";
import { keyStoreWords } from "../keyStoreWords";
import { partnerCommandBlock } from "../partnerCommandLines";
import { resolveTermsUpdateIdentity } from "../partyIdentity";
import { ownTermsRefusedWarning } from "../refusedRuns";
import {
  readPartnershipConfig,
  readStoredPartnershipKey,
} from "../termsUpdateFiles";
import { applyCommand, termsProposalPath } from "../termsChange";
import {
  termsFieldWarnings,
  type TermsFieldWarnings,
} from "../termsFieldWarnings";
import {
  configuredTermsSummary,
  displayTermsSummary,
  type ConfiguredTermsSummary,
} from "../termsSummary";
import { resolveAtSignRefs } from "../util/atSignRefs";
import { runOrExit } from "../util/exit";
import { assertNoUnknownOptions, singleValue } from "../util/flags";
import { asciiSafeJsonText } from "../util/jsonLine";
import {
  declarePositionals,
  positionalsBeforeDoubleDash,
  refuseSurplusPositionals,
} from "../util/positionals";
import { configureLogging, logLevelFlag } from "../util/logging";
import { promptConfirmOrClosed } from "../util/prompt";

const APPLY_USAGE = "[options] UPDATE";

/**
 * The refusal an apply gets when it would ask for consent to an update's
 * terms and standard input is not a terminal to ask at.
 */
const APPLY_CONSENT_REMEDY =
  "Run it at a terminal (with docker, add -it) to review the terms and " +
  "answer, or pass --consent-to-terms to consent to them in advance for an " +
  "unattended run.";

const APPLY_NEEDS_TERMINAL =
  "apply asks you to confirm the update's terms, and standard input is not " +
  `a terminal to ask at, so nothing was changed. ${APPLY_CONSENT_REMEDY}`;

const DRY_RUN_WITH_CONSENT =
  "--dry-run shows what the update would change and applies nothing, so " +
  "there is nothing to consent to. Run it without --consent-to-terms.";

export function builder(cmd: Argv): Argv {
  return addLoggingOptions(
    declarePositionals(
      cmd,
      { command: "terms apply", usage: APPLY_USAGE, optional: ["args"] },
      {
        // A terms update is base64url and may begin with `-`, so an unknown
        // `-`-leading token is taken as the positional, as accept takes an
        // invitation; a mistyped `--flag` is then refused by the handler.
        "unknown-options-as-args": true,
      },
    )
      .positional("args", {
        type: "string",
        array: true,
        describe: "UPDATE: the terms update, or an @path to a file holding it",
      })
      .usage(
        "Usage: $0 terms apply [options] UPDATE\n\n" +
          "Apply a terms update to this party's\n" +
          "configuration. The update is checked against the shared secret in\n" +
          "the key file, its terms are shown, and nothing is written unless\n" +
          "you confirm or pass --consent-to-terms. The key file and the\n" +
          "connection block are not changed. With --dry-run, it prints what\n" +
          "the update would change as one JSON line and writes nothing.\n" +
          "Your partner makes the update.\n" +
          partnerCommandBlock(partnerTermsUpdateCommands()),
      )
      .option("config-file", {
        type: "string",
        describe: `this partnership's configuration, whose linkage terms the update replaces (default: ${DEFAULT_CONFIG_PATH})`,
      })
      .option("key-file", {
        type: "string",
        describe: UNCHANGED_KEY_FILE_DESCRIPTION,
      })
      // No short form, as on accept: skipping the confirmation takes an
      // explicit token, and `unknown-options-as-args` would make a
      // single-letter flag ambiguous with a `-`-leading update.
      .option("consent-to-terms", {
        type: "boolean",
        default: false,
        describe:
          "consent in advance to the update's terms, skipping the interactive " +
          "confirmation, so apply can run unattended or in a script. The " +
          "update's checks against the key file still run; review its terms " +
          "before using this.",
      })
      .option("dry-run", {
        type: "boolean",
        default: false,
        describe:
          "check the update as apply does, then print what it would change " +
          "in the configuration as one JSON line on stdout and exit, " +
          "writing nothing and asking nothing. Not with --consent-to-terms.",
      }),
  );
}

/** The update argument, read from an `@path` where it names one. */
function readUpdateArgument(raw: string): string {
  let resolved: unknown;
  try {
    resolved = resolveAtSignRefs(raw);
  } catch (err) {
    throw new UsageError(
      `could not read the terms update from ${raw}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
  if (typeof resolved !== "string")
    throw new UsageError("the terms update must be a string");
  return stripInvitationWhitespace(resolved);
}

/** Whether `updateArgument` is an `@path` naming the file at `filePath`. */
function namesFile(updateArgument: string, filePath: string): boolean {
  return (
    updateArgument.startsWith("@") &&
    namesSameFile(expandTilde(updateArgument.slice(1)), filePath)
  );
}

/**
 * The refusal an update the decode refused is reported as. A partnership
 * refusal names the terms proposal beside the configuration where there is
 * one: the exchange that wrote it rotated the shared secret, so an update
 * made before it no longer verifies. An update a newer Alcove made is reported
 * by its own message, which states its own remedy.
 */
function refusalOf(
  err: TermsUpdateRefusedError,
  paths: { configPath: string; keyStore: KeyStore; updateArgument: string },
): UsageError {
  const unchanged = " Nothing was changed.";
  const updateCommandLines = partnerCommandBlock(
    partnerTermsUpdateCommands(),
  ).split("\n");
  switch (err.check) {
    case "format": {
      if (err.madeByNewerAlcove)
        return new UsageError(`${err.message}${unchanged}`);
      // Marked so a control character in the decoder's reason shows as a
      // marker.
      const message =
        `the terms update could not be read: ${err.message}.${unchanged} ` +
        "Ask your partner to make the update again and send you its " +
        "whole output.";
      return withCommandBlockToCopy(
        keepFirstPartyLineBreaks(new UsageError(message), [message]),
        updateCommandLines,
      );
    }
    case "partnership": {
      const refused = messageWithOperatorText`the terms update was refused by the partnership check: it was made under a shared secret other than the one in ${operatorSuppliedText(
        paths.keyStore.location,
      )}, so it is for a different partnership, or an exchange between you has replaced the secret since it was made.${unchanged}`;
      const askAgain =
        "your partner to make the update again from the configuration and " +
        "key file they use with you.";
      const proposalPath = termsProposalPath(paths.configPath);
      if (
        !namesFile(paths.updateArgument, proposalPath) &&
        fs.existsSync(proposalPath)
      )
        return withCommandBlockToCopy(operatorUsageError(refused), [
          "To fix, apply the terms your last exchange with your partner " +
            `wrote to ${shownWholePath(proposalPath)}:`,
          `  ${applyCommand({
            configPath: paths.configPath,
            keyPath: keyFilePathOf(paths.keyStore),
            proposalPath,
          })}`,
          `If those are not the terms you expect, ask ${askAgain}`,
          ...updateCommandLines,
        ]);
      return withCommandBlockToCopy(operatorUsageError(refused), [
        `Ask ${askAgain}`,
        ...updateCommandLines,
      ]);
    }
    case "authentication":
      return new UsageError(
        "the terms update was refused by the MAC check: it names this " +
          "partnership, but its content was changed after your partner " +
          `made it.${unchanged} Ask your partner to send it again.`,
      );
  }
}

/** A column list as the change summary states it, one escaped name a line,
 * relative to the summary's own indent. */
function columnLines(
  label: string,
  columns: ReadonlyArray<string> | undefined,
  notStated: string,
): string[] {
  if (columns === undefined) return [`  ${label}: not stated - ${notStated}`];
  if (columns.length === 0) return [`  ${label}: (none)`];
  return [
    `  ${label}:`,
    ...columns.map((column) => `    ${redactAndSanitizeForDisplay(column)}`),
  ];
}

function sameColumns(
  a: ReadonlyArray<string> | undefined,
  b: ReadonlyArray<string> | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((column, i) => column === b[i]);
}

const RECEIVE_NOT_STATED =
  "the next exchange takes whatever columns your partner sends";
const SEND_NOT_STATED =
  "the next exchange sends the columns your metadata marks as payload";

function snakeCase(field: string): string {
  return field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

type TermsDifferenceKind = ReturnType<
  typeof compareTerms
>["otherTermDifferences"][number]["kind"];

/** The configuration term each kind of terms difference is over. */
const TERM_OF_DIFFERENCE: Readonly<
  Record<TermsDifferenceKind, keyof PartnerBoundTerms>
> = {
  algorithm: "algorithm",
  "linkage-strategy": "linkageStrategy",
  output: "output",
  "linkage-fields": "linkageFields",
  "linkage-keys": "linkageKeys",
  "legal-agreement": "legalAgreement",
  payload: "payload",
  deduplicate: "deduplicate",
};

/** What applying an update changes in the configuration. */
interface UpdateChanges {
  delta: TermsDelta;
  before: LinkageTerms;
  after: LinkageTerms;
  /**
   * The partner-bound terms the write changes, a payload column's
   * description aside, including the ones the comparison skips.
   */
  changedTerms: Array<keyof PartnerBoundTerms>;
  /** The terms `delta.otherTerms` holds a diagnostic for. */
  comparedTerms: ReadonlySet<keyof PartnerBoundTerms>;
  /**
   * The partner's `deduplicate` the update records where the configuration
   * records none, which the comparison does not hold the partner to.
   */
  firstPartnerDeduplicate: boolean | undefined;
  /** Whether nothing the operator consents to changes. */
  none: boolean;
  /** The changes in the sentences every front end shows. */
  summary: ConfiguredTermsSummary;
  /** What the next run does with a field that its person may want to change. */
  fieldWarnings: TermsFieldWarnings;
}

/**
 * The update's changes to the configuration: the terms as the library compares
 * them against the partner's, the partner-bound terms the write changes, and
 * the partner's `deduplicate` this party records. A payload column's
 * description changes none of them.
 */
function updateChanges(
  existing: ExchangeSpec,
  update: TermsUpdate,
  accepted: AcceptedInvitationTerms,
): UpdateChanges {
  // `partnerDeduplicateOn` is left out: `stated` has a line for it, whichever
  // value the update records.
  const {
    delta: { partnerDeduplicateOn: _statedOnItsOwnLine, ...delta },
    otherTermDifferences,
  } = compareTerms(existing.linkageTerms, update.linkageTerms, {
    partnerDeduplicate: existing.expectedPartnerDeduplicate,
    wording: "names-and-values",
  });
  const changedTerms = changedPartnerBoundTerms(
    existing.linkageTerms,
    accepted.linkageTerms,
  );
  const firstPartnerDeduplicate =
    existing.expectedPartnerDeduplicate === undefined
      ? accepted.expectedPartnerDeduplicate
      : undefined;
  return {
    delta,
    before: existing.linkageTerms,
    after: accepted.linkageTerms,
    changedTerms,
    comparedTerms: new Set(
      otherTermDifferences.map(({ kind }) => TERM_OF_DIFFERENCE[kind]),
    ),
    firstPartnerDeduplicate,
    none:
      termsDeltaIsEmpty(delta) &&
      changedTerms.length === 0 &&
      firstPartnerDeduplicate === undefined,
    summary: configuredTermsSummary(existing, accepted),
    fieldWarnings: termsFieldWarnings(
      existing,
      existing.linkageTerms,
      accepted.linkageTerms,
    ),
  };
}

const columnNames = (
  columns: ReadonlyArray<{ name: string }> | undefined,
): string[] | undefined => columns?.map(({ name }) => name);

/**
 * What `--dry-run` states of the update's changes beside its summary: `delta`,
 * the comparison an `error` event's `termsChange` states, and `stated`, lines
 * for what that leaves out. A change the comparison does not show -- the
 * columns this party sends where the partner states none it receives, the
 * columns it receives where the configuration lists none -- is stated on its
 * own lines, and any other changed term the comparison does not show by
 * name. A received-column list the update leaves unstated is stated as
 * before and after lines, not as columns removed, since the next exchange
 * then takes whatever is sent. Every partner-chosen name in `stated` is
 * escaped; `delta` is raw.
 */
function changeList(changes: UpdateChanges): {
  delta: TermsDelta;
  stated: string[];
} {
  const {
    before,
    after,
    changedTerms,
    comparedTerms,
    firstPartnerDeduplicate,
  } = changes;
  const sendBefore = columnNames(before.payload?.send);
  const sendAfter = columnNames(after.payload?.send);
  const receiveBefore = columnNames(before.payload?.receive);
  const receiveAfter = columnNames(after.payload?.receive);
  const receiveBecomesUnstated =
    receiveBefore !== undefined && receiveAfter === undefined;
  const delta: TermsDelta = receiveBecomesUnstated
    ? { ...changes.delta, received: undefined }
    : changes.delta;
  const showSend =
    delta.sent === undefined && !sameColumns(sendBefore, sendAfter);
  const showReceive =
    delta.received === undefined && !sameColumns(receiveBefore, receiveAfter);
  const payloadShown =
    delta.sent !== undefined ||
    delta.received !== undefined ||
    showSend ||
    showReceive;
  const unnamed = changedTerms.filter(
    (field) =>
      !comparedTerms.has(field) && !(field === "payload" && payloadShown),
  );

  const stated: string[] = [];
  if (termsDeltaIsEmpty(delta) && !showSend && unnamed.length === 0)
    stated.push("linkage terms: no change");
  if (unnamed.length > 0)
    stated.push(
      `other terms that change: ${unnamed.map(snakeCase).join(", ")}`,
    );
  if (firstPartnerDeduplicate !== undefined)
    stated.push(
      `your partner's deduplicate: recorded as ${String(firstPartnerDeduplicate)}`,
    );
  if (showSend)
    stated.push(
      "columns you send: change",
      ...columnLines("before", sendBefore, SEND_NOT_STATED),
      ...columnLines("after", sendAfter, SEND_NOT_STATED),
    );
  if (showReceive)
    stated.push(
      "columns you will receive: change",
      ...columnLines("before", receiveBefore, RECEIVE_NOT_STATED),
      ...columnLines("after", receiveAfter, RECEIVE_NOT_STATED),
    );
  return { delta, stated };
}

/**
 * State what the update changes in the configuration, ahead of the terms it
 * adopts.
 */
function displayChanges(
  emit: ConsentSurfaceSink,
  configPath: string,
  changes: UpdateChanges,
): void {
  displayTermsSummary(
    emit,
    `Changes this update makes to ${shownPath(configPath)}:`,
    changes.summary.shown,
  );
}

/**
 * The line `--dry-run` prints on stdout: one {@link ApplyDryRunOutput}
 * holding the summary {@link displayChanges} shows, the field warnings, and
 * the {@link changeList}, its `delta` in the fields the event stream states a
 * terms change in (`termsDeltaStreamFields`).
 */
function dryRunLine(changes: UpdateChanges): string {
  const { delta, stated } = changeList(changes);
  const fields: ApplyDryRunOutput = {
    version: APPLY_DRY_RUN_OUTPUT_VERSION,
    ...termsDeltaStreamFields(delta),
    stated,
    summary: changes.summary.output,
    fieldWarnings: changes.fieldWarnings.output,
  };
  return asciiSafeJsonText(JSON.stringify(fields));
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("terms-apply", async () => {
      const logFile = singleValue(argv, "log-file") as string | undefined;
      const { log, close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile,
        name: "terms-apply",
      });
      closeLogging = close;
      const positionals = (
        (argv["args"] as Array<unknown> | undefined) ?? []
      ).map(String);
      assertNoUnknownOptions(positionalsBeforeDoubleDash(argv, positionals));
      if (positionals.length === 0)
        throw new UsageError(
          `a terms update is required; usage: alcove terms apply ${APPLY_USAGE}`,
        );
      refuseSurplusPositionals(
        positionals.length,
        1,
        "terms apply",
        APPLY_USAGE,
      );
      const configPath = configFileFlag(argv);
      const keyPath = keyFileFlag(argv);
      const consentToTerms = argv["consent-to-terms"] === true;
      const dryRun = argv["dry-run"] === true;
      if (dryRun && consentToTerms) throw new UsageError(DRY_RUN_WITH_CONSENT);

      const existing = readPartnershipConfig(configPath, log);
      const identity = resolveTermsUpdateIdentity(
        existing.linkageTerms.identity,
        configPath,
      );
      const keyStore = exchangeKeyStore({
        configFile: configPath,
        keyFile: keyPath,
      });
      const key = await readStoredPartnershipKey(keyStore);
      const encoded = readUpdateArgument(positionals[0] as string);

      // Verified before anything the update holds is shown or acted on.
      let update: TermsUpdate;
      try {
        update = await decodeTermsUpdate(encoded, key.sharedSecret);
      } catch (err) {
        if (err instanceof TermsUpdateRefusedError)
          throw refusalOf(err, {
            configPath,
            keyStore,
            updateArgument: positionals[0] as string,
          });
        throw err;
      }
      if (update.linkageTerms.identity === identity)
        throw new UsageError(
          "this terms update names your own identity as the party that " +
            `made it ("${identity}"), so it was made from your own ` +
            "configuration and applying it would swap your side of the " +
            "terms for your partner's. Nothing was changed. Send it to " +
            "your partner to apply instead.",
        );

      // This party's own side of the cardinality is kept: the update states
      // the sending party's side, recorded as expected_partner_deduplicate.
      const accepted = deriveAcceptedInvitationTerms(
        update,
        identity,
        existing.linkageTerms.deduplicate,
      );
      const cleaning = configuredCleaningChange(
        existing,
        existing.linkageTerms,
        accepted.linkageTerms,
      );
      assertTermsRunnable(
        accepted.linkageTerms,
        cleaning === undefined
          ? existing
          : { ...existing, standardization: cleaning.standardization },
      );
      const write = termsUpdateWrite(accepted, cleaning);

      const changes = updateChanges(existing, update, accepted);
      const refused = ownTermsRefusedWarning(
        accepted.linkageTerms,
        `the terms update can be applied to ${shownPath(configPath)}`,
      );
      // On the prompt stream where a question follows, so neither --log-file nor
      // --log-level takes a warning off the terminal it is answered at.
      const warn = consentSurfaceSink({
        log,
        toPromptStream: !dryRun && !changes.none && !consentToTerms,
        level: "warn",
      });
      const warnOfFields = () => {
        if (changes.fieldWarnings.shown.length > 0)
          warn(changes.fieldWarnings.shown.join("\n"));
      };
      if (refused !== undefined) warn(refused);
      if (dryRun) {
        warnOfFields();
        process.stdout.write(`${dryRunLine(changes)}\n`);
        return;
      }
      if (changes.none) {
        persistTermsUpdate(configPath, write);
        log.info(
          "the terms update changes no linkage term other than the date or " +
            "a payload column description, and states the deduplicate " +
            "already recorded for your partner, so it was applied to " +
            `${shownPath(configPath)} without asking.` +
            (refused === undefined
              ? " Your next 'alcove exchange' with this partner runs on " +
                "the same terms."
              : ""),
        );
        return;
      }

      if (!consentToTerms && process.stdin.isTTY !== true)
        throw new UsageError(APPLY_NEEDS_TERMINAL);

      const consentSurface = consentSurfaceSink({
        log,
        toPromptStream: !consentToTerms,
      });
      displayChanges(consentSurface, configPath, changes);
      displayInvitation({
        token: update,
        // A run with no `metadata` sends no column.
        ownOutboundSend: disclosedColumnNames(existing.metadata ?? []),
        emit: consentSurface,
        promptFollows: !consentToTerms,
        surface: "update",
      });
      // Last, next to the question: the terms take more than a screen.
      warnOfFields();
      if (consentToTerms) {
        log.info(
          "--consent-to-terms given: applying the update on advance consent " +
            "without the confirmation prompt.",
        );
      } else {
        const answer = await promptConfirmOrClosed(
          `Apply this update to ${shownPath(configPath)}?`,
        );
        if (answer === "closed")
          throw new UsageError(
            "standard input ended at the question above, so it was not " +
              "answered and the configuration was not changed. " +
              APPLY_CONSENT_REMEDY,
          );
        if (answer === "no") {
          consentSurface("update declined; the configuration was not changed");
          return;
        }
      }

      persistTermsUpdate(configPath, write);
      log.info(
        `applied the terms update to ${shownPath(configPath)}: its linkage terms and the records that follow from them were ` +
          "rewritten, " +
          (cleaning === undefined
            ? ""
            : "its standardization block was changed as shown above, ") +
          "and its connection block and the " +
          `${keyStoreWords(keyStore.kind).noun} were not changed.` +
          (refused === undefined
            ? " Your next 'alcove exchange' with this partner runs on the " +
              "new terms."
            : ""),
      );
    });
  } finally {
    closeLogging?.();
  }
}
