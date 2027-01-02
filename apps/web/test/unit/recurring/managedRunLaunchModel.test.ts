import {
  AuthenticationError,
  ConnectionError,
  LinkageTermsUnsatisfiableError,
  OtherRunFilesAtEntryError,
  UnfinishedHelloAtEntryError,
} from "@alcove/errors/errors";
import {
  NO_DIRECT_CONNECTION_RELAYS,
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
  partnerConnectionClosedError,
} from "@alcove/failure-causes/failureCause";
import {
  SPREADSHEET_OR_ZIP_FILE_STEP,
  SpreadsheetFileError,
} from "@alcove/csv/spreadsheetFile";
import { describe, expect, test, vi } from "vitest";
import { BrowserSftpFileHandlingMismatchError } from "@psi/transport/browserSftpFileHandlingMismatch";
import { ManagedSftpSignInMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { TermsChangeRefusedError } from "@alcove/exchange/protocolSetup";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { sessionLostAgainError } from "@alcove/file-sync/sftpOperationRecovery";
import { z } from "zod";

import {
  REINVITE_STOPS_RUNS_TEXT,
  classifyManagedRunFailure,
  expiredSecretNotice,
  failureBeforeAnswer,
  managedReinviteRecoveryCopy,
  managedRunCausePlacement,
  managedRunFailureFromRecord,
  managedRunReinvites,
  managedRunRetryable,
  managedRunTierFailure,
  recordedRunFailure,
  stoppedRunFailure,
  termsChangeTakenOnFailure,
  withShownCause,
} from "@recurring/managedRunLaunchModel";
import { matchingKeyTurnedOffNotice } from "@psi/matchingKeyModel";

import {
  MANAGED_RECOVERY_INITIAL,
  managedStandingConditionShown,
} from "@recurring/managedRunRecoveryModel";
import { managedStandingConditionView } from "@recurring/managedStandingConditionModel";

import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshConnectionsRefusedError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshRelayClosedError,
  BrowserSshSignInKeyUnusableError,
  BrowserSshSignInUnfinishedError,
  BrowserSshUnreadLimitError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  ManagedInputError,
  ManagedInputFileMissingError,
  ManagedInputFileTooLargeError,
  managedInputLastRun,
} from "@psi/managed/managedInputGuard";
import {
  NO_DIRECT_CONNECTION_TITLE,
  savedRelayStep,
} from "@psi/transport/relayStep";
import {
  RUN_SUCCEEDED_SINCE_SAME_SECRET,
  otherRunFilesCopy,
} from "@psi/managed/managedFailureCopy";
import {
  RotationPersistError,
  missedRun,
  storageFailureRun,
} from "@psi/managed/managedRunRotate";
import {
  recordRelaysLeftOut,
  withPeerRelaysLeftOut,
} from "@psi/transport/iceGathering";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { ManagedExchangeExpiredError } from "@psi/managed/managedExpiry";
import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";
import { ManagedExchangeNotRunnableError } from "@psi/managed/managedExchangeRun";
import { ManagedRelayRegistrationError } from "@psi/managed/managedRelayRegistration";
import { ManagedRunStoppedError } from "@psi/managed/managedWindowRuns";
import { ManagedSignalingEndpointRefusedError } from "@psi/managed/managedRendezvous";
import { NO_STANDING_CONDITION } from "@psi/managed/managedExchangeRecord";
import { PartnerNoShowError } from "@psi/transport/waitForConnection";
import { SftpSessionClosedError } from "@psi/transport/browserSsh/sftp/sftpErrors";
import { applyManagedExchangeLastRun } from "@psi/managed/managedRecordLastRun";
import { applyManagedExchangeReplacedHostKeyPin } from "@psi/managed/managedRecordConnection";
import { changedServerKeyText } from "@psi/managed/managedFailureNotice";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { dateTimeLabel } from "@psi/formatting";
import { fileRejectionMessage } from "@components/csvIntake";
import { rerunFailureLastRun } from "@psi/managed/managedRun";
import { serverRefusalRetry } from "@psi/transport/serverRefusalRetry";

import {
  HandlePermissionError,
  MANAGED_INPUT_FILE_NAME,
  acquireManagedInput,
} from "@psi/managed/managedInputHandle";

import {
  SFTP_RECORD_FIELDS,
  SFTP_RECORD_FINGERPRINT,
  sftpNoShowError,
  sftpSharedNameAtEntryError,
  sftpSharedNameError,
} from "../../utils/sftpNoShow";
import { PRESENTED_FINGERPRINT } from "../../utils/managedFailureTierEvidence";
import { changedHostKeyError } from "../../utils/changedHostKey";
import { managedRecordFixture as record } from "../../utils/managedRecordFixture";
import { relayUnansweredError } from "../../utils/relayUnanswered";

import type {
  HandlePermissionMode,
  HandlePermissionQuery,
} from "@psi/managed/managedInputHandle";
import type {
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type {
  ManagedRunCausePlacement,
  ManagedRunFailure,
} from "@recurring/managedRunLaunchModel";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";
import type { NoDirectConnectionRelay } from "@alcove/failure-causes/failureCause";

// The launch surface's failure classification, tested in Node: the pre-connection
// benign states come from the error; a failed-closed handshake and every other
// recorded failure are TIERED from the record's own bookkeeping, so the surface shows
// the tier's specific copy and recovery. No benign tier is treated as attack framing;
// only the unexplained tier follows the doc's confirmation framing.

const NOW = Date.parse("2026-07-14T12:00:00.000Z");

function failed(
  failureKind: ManagedExchangeLastRun["failureKind"],
): ManagedExchangeLastRun {
  return { at: "2026-07-14T09:00:00.000Z", outcome: "failed", failureKind };
}

/** Classify a launch failure with one record standing for both readings the
 * classification takes -- the shape of a run whose own bookkeeping stamp did not
 * change what the classification reads, and of the host's fallback when the
 * post-failure reload rejects. The tests that turn on the difference between the
 * two readings build them separately. */
function classifyAgainstOneRecord(
  error: unknown,
  recordForBothReadings: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
  dataExchangeStarted: boolean,
): ManagedRunFailure {
  return classifyManagedRunFailure(
    error,
    {
      atLaunch: recordForBothReadings,
      afterRun: recordForBothReadings,
    },
    local,
    now,
    dataExchangeStarted,
  );
}

/** A state read back from a record, asserted to be there. */
function withCopy(failure: ManagedRunFailure | undefined): ManagedRunFailure {
  if (failure === undefined)
    throw new Error("expected a classified state carrying copy");
  return failure;
}

describe("classifyManagedRunFailure: pre-connection benign states from the error", () => {
  test("a relay key registration the registrar did not confirm states the registrar's account", () => {
    const registrar = {
      url: "https://relay.example.org:8443",
      exchangeId: "riverbend-q3",
    };
    const refused = classifyAgainstOneRecord(
      new ManagedRelayRegistrationError(registrar, {
        kind: "refused",
        status: 409,
      }),
      record(),
      undefined,
      Date.now(),
      false,
    );
    expect(refused.kind).toBe("relay-registration");
    expect(refused.recovery).toBe("none");
    expect(refused.message).toContain("relay.example.org:8443");
    expect(refused.message).toContain("relay-owner token");
    const unanswered = classifyAgainstOneRecord(
      new ManagedRelayRegistrationError(registrar, {
        kind: "unavailable",
        reason: "no answer within 15000 ms",
      }),
      record(),
      undefined,
      Date.now(),
      false,
    );
    expect(unanswered.recovery).toBe("retry");
  });

  test("a refused saved signaling address names the exchange, says the address cannot be used, and offers re-invite, not retry", () => {
    const reason =
      "names a host that is not a host name or IP address alone (an IPv6 address in square brackets), so this app does not connect to it";
    const failure = classifyAgainstOneRecord(
      new ManagedSignalingEndpointRefusedError(
        "Riverbend quarterly",
        reason,
        "acceptor",
      ),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    expect(failure).toEqual({
      kind: "saved-address-refused",
      title: "The saved coordination server address cannot be used",
      message:
        'The saved exchange "Riverbend quarterly" cannot run: the coordination ' +
        `server address it saved ${reason}. The run stopped before ` +
        "connecting, so your partner was not contacted and nothing left " +
        "this device. Running it again stops the same way; this exchange " +
        "needs a fresh invitation.",
      recovery: "reinvite",
    });
    expect(managedRunRetryable(failure)).toBe(false);
    expect(failure.message).not.toMatch(/try again/i);

    const unlabelled = classifyAgainstOneRecord(
      new ManagedSignalingEndpointRefusedError(" ", reason, "acceptor"),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(unlabelled.message).toMatch(/^This saved exchange cannot run:/);
  });

  test("an inviter's refused saved signaling address names where to change it, and offers no re-invite", () => {
    const reason = "is not a complete host, port, and path";
    const failure = classifyAgainstOneRecord(
      new ManagedSignalingEndpointRefusedError(
        "Riverbend quarterly",
        reason,
        "inviter",
      ),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    expect(failure).toEqual({
      kind: "saved-address-refused",
      title: "The saved coordination server address cannot be used",
      message:
        'The saved exchange "Riverbend quarterly" cannot run: the coordination ' +
        `server address it saved ${reason}. The run stopped before ` +
        "connecting, so your partner was not contacted and nothing left " +
        "this device. Running it again stops the same way. Change the " +
        "coordination server under Connection settings on this exchange's " +
        "page.",
      recovery: "none",
    });
    expect(managedRunRetryable(failure)).toBe(false);
  });

  test("a plain transport failure stamped the same way keeps the generic retryable state", () => {
    const failure = classifyAgainstOneRecord(
      new Error("the data channel closed"),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("transport");
    expect(failure.title).toBe("The run could not be completed");
    expect(managedRunRetryable(failure)).toBe(true);
    expect(
      managedRunFailureFromRecord(
        record({ lastRun: failed("transport") }),
        undefined,
        NOW,
      ),
    ).toMatchObject({ kind: "transport", recovery: "retry" });
  });

  test("a lapsed secret is the benign expiry state with re-invite copy naming the lapse", () => {
    const failure = classifyAgainstOneRecord(
      new ManagedExchangeExpiredError("2026-07-01T00:00:00.000Z"),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("expired");
    expect(failure.recovery).toBe("reinvite");
    expect(failure.message).toMatch(/re-invite/i);
    expect(failure.message).toMatch(/2026/);
    expect(failure.message).not.toMatch(/attack|tamper|impersonat/i);
  });

  test("an unreadable input is the benign input state", () => {
    const failure = classifyAgainstOneRecord(
      new ManagedInputError({
        reason: "acquire",
        cause: new Error("NotFoundError"),
      }),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("input");
    expect(failure.recovery).toBe("none");
    expect(failure.message).not.toMatch(/NotFound/);
  });

  test("a folder holding no input file names the file expected and the folder looked in", () => {
    const failure = classifyAgainstOneRecord(
      new ManagedInputError({
        reason: "acquire",
        cause: new ManagedInputFileMissingError(
          MANAGED_INPUT_FILE_NAME,
          "Riverbend exchange",
        ),
      }),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("input");
    expect(failure.recovery).toBe("none");
    expect(failure.message).toContain('The folder "Riverbend exchange"');
    expect(failure.message).toContain(
      `no file named ${MANAGED_INPUT_FILE_NAME}`,
    );
    expect(failure.message).toContain("stopped before connecting");
    expect(failure.message).toContain("nothing left this device");
  });

  test("an input over the size limit names the limit the file picker names, in the live alert and the notification's text", () => {
    const rejection = {
      reason: "acquire",
      cause: new ManagedInputFileTooLargeError(MAX_CSV_FILE_BYTES),
    } as const;
    const live = classifyAgainstOneRecord(
      new ManagedInputError(rejection),
      record(),
      undefined,
      NOW,
      false,
    );
    const recorded = managedRunTierFailure(
      "input",
      record({ lastRun: managedInputLastRun(rejection, NOW) }),
      undefined,
    );
    if (!("message" in recorded))
      throw new Error("expected the input alert state");
    const picker = fileRejectionMessage(
      [
        {
          file: Object.assign(new File([], "cohort.csv"), {
            path: "cohort.csv",
            relativePath: "cohort.csv",
          }),
          errors: [{ code: "file-too-large", message: "" }],
        },
      ],
      {
        maxMb: MAX_CSV_FILE_BYTES / 1024 ** 2,
        noun: "csv",
        log: { warn: () => undefined },
      },
    );
    const step =
      "Put a CSV file under 200 MB in place (input.csv in this exchange's " +
      "folder, where it has one). The command-line tool takes larger files.";
    expect(picker).toContain("larger than the 200 MB maximum");
    expect(picker).toContain("The command-line tool takes larger files.");
    expect(recorded.message).toBe(live.message);
    for (const failure of [live, recorded]) {
      expect(failure.kind).toBe("input");
      expect(failure.message).toContain("larger than the 200 MB maximum");
      expect(failure.message).toContain(step);
      expect(failure.message).toContain("nothing left this device");
      expect(failure.message).not.toMatch(/missing|lacks the columns/);
    }
  });

  test.each([
    [
      "a missing file",
      new ManagedInputFileMissingError(MANAGED_INPUT_FILE_NAME, "Riverbend"),
      "There was no input.csv in this exchange's folder.",
    ],
    [
      "a refused permission",
      new HandlePermissionError("denied", "read"),
      "The input file could not be read.",
    ],
    [
      "an unreadable file",
      new Error("Unexpected quote in field"),
      "The input file could not be read.",
    ],
  ])("%s is named in the record's text", (_name, cause, said) => {
    const recorded = managedRunTierFailure(
      "input",
      record({
        lastRun: managedInputLastRun({ reason: "acquire", cause }, NOW),
      }),
      undefined,
    );
    if (!("message" in recorded))
      throw new Error("expected the input alert state");
    expect(recorded.message).toContain(said);
    expect(recorded.message).not.toContain("maximum");
  });

  test("a spreadsheet as the input file says where to put the CSV", () => {
    const cause = "Your input file is a spreadsheet or a zip file, not a CSV.";
    const step = SPREADSHEET_OR_ZIP_FILE_STEP;
    const launched = (saved: ManagedExchangeRecord) =>
      classifyAgainstOneRecord(
        new ManagedInputError({
          reason: "acquire",
          cause: new SpreadsheetFileError(),
        }),
        saved,
        undefined,
        NOW,
        false,
      );
    const chosen = launched(record());
    expect(chosen.kind).toBe("input");
    expect(chosen.message).toContain(cause);
    expect(chosen.message).toContain(`${step} Choose the CSV file again.`);

    vi.stubGlobal("FileSystemDirectoryHandle", class {});
    try {
      const inFolder = launched(
        record({
          workingDirectoryHandle: {
            name: "Riverbend",
          } as FileSystemDirectoryHandle,
        }),
      );
      expect(inFolder.message).toContain(
        `${step} Put the CSV in this exchange's folder as input.csv.`,
      );
      expect(inFolder.message).not.toContain("Choose the CSV file again.");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a refused folder permission says the site was not allowed to edit the folder, and a parse failure keeps the fixed copy", () => {
    // A refused permission leaves the input unread; the fixed copy would send
    // the operator to check a file that was never looked at. A denied state shows no prompt
    // on a re-run, so choosing the folder again is the remedy named first.
    const inputFailureOf = (cause: unknown) =>
      classifyAgainstOneRecord(
        new ManagedInputError({ reason: "acquire", cause }),
        record(),
        undefined,
        NOW,
        false,
      );
    for (const state of ["denied", "prompt"] as const) {
      const refused = inputFailureOf(
        new HandlePermissionError(state, "readwrite"),
      );
      expect(refused.kind).toBe("input");
      expect(refused.recovery).toBe("none");
      expect(refused.message).toContain(
        "This site was not allowed to edit the folder.",
      );
      const chooseAgain = refused.message.indexOf("Choose the folder again");
      const runAgain = refused.message.indexOf("run again and allow access");
      expect(chooseAgain).toBeGreaterThanOrEqual(0);
      expect(runAgain).toBeGreaterThan(chooseAgain);
      expect(refused.message).not.toMatch(
        /missing|does not have the columns|allow editing/,
      );
    }

    const unparsed = inputFailureOf(new Error("Unexpected quote in field"));
    expect(unparsed.kind).toBe("input");
    expect(unparsed.message).toContain("The input file could not be read.");
    expect(unparsed.message).not.toMatch(/allowed to edit|Unexpected quote/);
  });

  test("a lapsed read permission on a scheduled run says the read permission lapsed, with no browser-ask remedy", () => {
    // A scheduled run only ever queries `read` and never prompts, so the
    // attended `readwrite` copy's "allow access if your browser asks" remedy
    // is one that can never appear on this path; the run's own remedies are
    // running attended or choosing the folder again.
    const inputFailureOf = (cause: unknown) =>
      classifyAgainstOneRecord(
        new ManagedInputError({ reason: "acquire", cause }),
        record(),
        undefined,
        NOW,
        false,
      );
    for (const state of ["denied", "prompt"] as const) {
      const lapsed = inputFailureOf(new HandlePermissionError(state, "read"));
      expect(lapsed.kind).toBe("input");
      expect(lapsed.recovery).toBe("none");
      expect(lapsed.message).toContain(
        "This site's permission to read the folder lapsed.",
      );
      expect(lapsed.message).toContain("Run it yourself");
      expect(lapsed.message).toContain("choose the folder again");
      expect(lapsed.message).not.toMatch(
        /allowed to edit|allow access|missing|lacks the columns/,
      );
    }
  });

  test("a declined or rejected readwrite request shows the permission copy after one request, and a failed file read keeps the fixed copy", async () => {
    // A browser that will not show a prompt rejects the request (a SecurityError
    // where the gesture is used up) rather than answering it; the folder was not
    // read either way, so the run shows the permission copy. Neither case asks
    // again in `read`.
    const securityError = () =>
      Promise.reject(
        new DOMException("Must be handling a user gesture", "SecurityError"),
      );
    const folderReading = (getFile: () => Promise<File>) =>
      ({
        name: "Riverbend exchange",
        getFileHandle: () => Promise.resolve({ getFile }),
      }) as unknown as FileSystemDirectoryHandle;
    const inputFile = () =>
      Promise.resolve(new File(["ssn\n"], MANAGED_INPUT_FILE_NAME));
    const failureOf = async (
      request: HandlePermissionQuery["request"],
      getFile: () => Promise<File> = inputFile,
    ) => {
      const requested: Array<HandlePermissionMode> = [];
      const error = await acquireManagedInput(
        {
          kind: "folder",
          directory: folderReading(getFile),
          attendance: "attended",
        },
        {
          query: () => Promise.resolve("prompt"),
          request: (handle, mode) => {
            requested.push(mode);
            return request(handle, mode);
          },
        },
      ).catch((caught: unknown) => caught);
      return {
        requested,
        failure: classifyAgainstOneRecord(
          error,
          record(),
          undefined,
          NOW,
          false,
        ),
      };
    };
    const permissionCopy = "This site was not allowed to edit the folder.";

    const onDeclined = await failureOf(() => Promise.resolve("denied"));
    expect(onDeclined.requested).toEqual(["readwrite"]);
    expect(onDeclined.failure.message).toContain(permissionCopy);

    const onRejected = await failureOf(securityError);
    expect(onRejected.requested).toEqual(["readwrite"]);
    expect(onRejected.failure.message).toContain(permissionCopy);

    const onFileRead = await failureOf(
      () => Promise.resolve("granted"),
      () =>
        Promise.reject(
          new DOMException("The file could not be read", "NotReadableError"),
        ),
    );
    expect(onFileRead.requested).toEqual(["readwrite"]);
    expect(onFileRead.failure.message).toContain(
      "The input file could not be read.",
    );
    expect(onFileRead.failure.message).not.toMatch(/allowed to edit/);
  });

  test("a linkage shortfall is not offered as a retry, and names no agreed key", () => {
    // The same file falls the same way short of the same keys however many times it
    // runs, so the surface must not offer the run again as though it might pass --
    // and the shortfall's detail is partner-authored, so the copy states the
    // condition instead of echoing it.
    for (const error of [
      new ManagedInputError({
        reason: "columns",
        unsatisfied: [{ name: "ssn", type: "ssn" }],
        singleColumn: false,
      }),
      new LinkageTermsUnsatisfiableError("refused at the run boundary"),
    ]) {
      const failure = classifyAgainstOneRecord(
        error,
        record(),
        undefined,
        NOW,
        false,
      );
      expect(failure.kind).toBe("terms-shortfall");
      expect(failure.recovery).toBe("none");
      expect(managedRunRetryable(failure)).toBe(false);
      expect(failure.message).not.toMatch(/ssn/);
      expect(failure.message).toMatch(/every agreed linkage key/);
    }
  });

  test("a one-column input states the delimiter, not the agreed keys", () => {
    // The record reads its input by the delimiter it was set up with, so an extract
    // separated another way arrives as one column and fails every scheduled run.
    // The remedy is the separator, and copy sending the operator to renegotiate
    // terms with their partner would not reach it.
    const failure = classifyAgainstOneRecord(
      new ManagedInputError({
        reason: "columns",
        unsatisfied: [{ name: "ssn", type: "ssn" }],
        singleColumn: true,
      }),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("terms-shortfall");
    expect(failure.recovery).toBe("none");
    expect(failure.message).toMatch(/read as a single column/);
    expect(failure.message).toMatch(/may use a different separator/);
    // The state still attests what this run did not do, as every pre-connection
    // state does.
    expect(failure.message).toMatch(/nothing left this device/);
    // And a shortfall over a wider file keeps the agreed-keys copy.
    const wider = classifyAgainstOneRecord(
      new ManagedInputError({
        reason: "columns",
        unsatisfied: [{ name: "ssn", type: "ssn" }],
        singleColumn: false,
      }),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(wider.message).not.toMatch(/single column/);
  });

  test("a stored one-column reading states the delimiter at the next visit", () => {
    // An unattended run's launch error is gone by the time the operator opens the
    // app, so the summary reads the reading off the entry the run stamped. The
    // same stamp with no reading keeps the agreed-keys copy.
    const stamped = managedRunTierFailure(
      "terms-shortfall",
      record({
        lastRun: { ...failed("terms-shortfall"), singleColumnInput: true },
      }),
      undefined,
    );
    if (!("message" in stamped))
      throw new Error("expected the shortfall alert state");
    expect(stamped.message).toMatch(/read as a single column/);
    expect(stamped.message).toMatch(/may use a different separator/);
    expect(stamped.message).toMatch(/nothing left this device/);

    const plain = managedRunTierFailure(
      "terms-shortfall",
      record({ lastRun: failed("terms-shortfall") }),
      undefined,
    );
    if (!("message" in plain))
      throw new Error("expected the shortfall alert state");
    expect(plain.message).not.toMatch(/single column/);
    expect(plain.message).toMatch(/every agreed linkage key/);
  });

  test("a run in progress elsewhere is the benign already-running state", () => {
    const failure = classifyAgainstOneRecord(
      new ManagedExchangeLockUnavailableError("id"),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("already-running");
    expect(failure.recovery).toBe("none");
  });

  test("a run this window stopped while it waited is the benign stopped state", () => {
    const failure = classifyAgainstOneRecord(
      new ManagedRunStoppedError("id"),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("stopped");
    expect(failure.title).toBe("This run was stopped");
    expect(failure.recovery).toBe("none");
  });

  test("a stop during the key exchange is that state too, and one during the data exchange is told from it by its kind", () => {
    const cause = new Error("the run was aborted");
    expect(stoppedRunFailure(false, cause).kind).toBe("stopped");
    const cut = stoppedRunFailure(true, cause);
    expect(cut.kind).toBe("stopped-while-exchanging");
    expect(cut.recovery).toBe("none");
    expect(cut.message).not.toContain("Run it again");
    expect(cut.message).toContain("columns may have been sent");
  });

  test("a stop while the run asked about changed terms says that no key or column was sent", () => {
    const refused = stoppedRunFailure(
      true,
      new TermsChangeRefusedError("stopped", {
        received: undefined,
        sent: undefined,
        partnerDeduplicate: undefined,
        otherTerms: ["keys"],
      }),
    );
    expect(refused.kind).toBe("stopped-while-exchanging");
    expect(refused.message).toBe(
      "Your partner's run ends too. No linkage key or payload was sent. Your " +
        "partner may have your terms and record count.",
    );
  });

  test("a partner who never arrived is the benign no-show state, not the transport copy", () => {
    // The defect this closes: a no-show used to fall through to the transport
    // state, whose copy sends the operator to check their own connection for a
    // partner who was simply not there.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
    expect(failure.recovery).toBe("none");
    expect(failure.title).toMatch(/partner did not arrive/i);
    // The wait reached the coordination server, so the copy attests to the
    // party's records, not to everything the device sent.
    expect(failure.message).toMatch(
      /^Your partner did not connect, so nothing was exchanged and none of your records left this device\. /,
    );
    expect(failure.message).not.toMatch(/nothing left this device/i);
    expect(failure.message).not.toMatch(/temporary connection problem/);
    expect(failure.message).not.toMatch(/attack|tamper|impersonat/i);
    expect(managedRunRetryable(failure)).toBe(false);
    expect(managedRunReinvites(failure)).toBe(false);
  });

  test("the no-show copy points a repeat no-show at a re-invite", () => {
    // A pair holding different secrets no-shows every time, and this device cannot
    // tell that from an absent partner. The reassuring reading must therefore not
    // be the whole of what the operator is told: the copy names the re-invite for
    // the partner who WAS at their machine at an agreed time, in the same register
    // the storage and imported states use.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
    expect(failure.message).toMatch(/keeps happening/i);
    expect(failure.message).toMatch(/re-invite your partner\./i);
    expect(failure.message).not.toMatch(/only replaces/i);
  });

  test("the no-show copy names the import a copy run elsewhere needs", () => {
    // A run elsewhere rotates the secret the rendezvous derives from, so this
    // copy meets no one: the same no-show, with a remedy of its own.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
    expect(failure.message).toContain(
      "run it again. If you ran this exchange elsewhere, import it again " +
        "here to make it runnable. If this keeps happening",
    );
    expect(failure.message.indexOf("import it again")).toBeLessThan(
      failure.message.indexOf("re-invite"),
    );
    expect(failure.message).not.toMatch(/hand(ed)? off|another device/i);
  });

  test("a recorded no-show read as a launch failure names the import before the re-invite", () => {
    // A scheduled run's "missed" stamp still standing after an attended run whose
    // own bookkeeping did not land: the transport copy, not the no-show's, since
    // that stamp is not this run's.
    const recorded = managedRunTierFailure(
      "missed",
      record({
        lastRun: { at: "2026-07-14T09:00:00.000Z", outcome: "missed" },
      }),
      undefined,
    );
    if (!("message" in recorded))
      throw new Error("expected the transport alert state");
    expect(recorded.kind).toBe("transport");
    expect(recorded.message).toBe(
      "This is usually a temporary connection problem, not a problem with " +
        "your data. If you ran this " +
        "exchange elsewhere, import it again here to make it runnable. " +
        "Otherwise try again. If it keeps failing, re-invite your partner.",
    );
  });

  test.each(["transport", "missed"] as const)(
    "over SFTP, a failed connection beside a recorded %s names the server and relay, which a re-invite would keep",
    (recorded) => {
      const failure = classifyAgainstOneRecord(
        new BrowserSshRelayClosedError(4001, "", false),
        record({
          ...SFTP_RECORD_FIELDS,
          lastRun:
            recorded === "missed"
              ? { at: "2026-07-14T09:00:00.000Z", outcome: "missed" }
              : failed("transport"),
        }),
        undefined,
        NOW,
        false,
      );
      expect(failure.kind).toBe("transport");
      expect(failure.message).toBe(
        "This is usually a temporary connection problem, not a problem with " +
          "your data. Try again. If it keeps failing, check the SFTP server " +
          "and relay under Connection settings on this page.",
      );
    },
  );

  test("a live no-show against a standing missed outcome keeps the no-show state", () => {
    // The repeat case: the run before this one also ended with nobody there, so
    // the record has a missed outcome of its own and the live error agrees
    // with it. Nothing the tiering derives from that displaces the no-show's copy.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({
        lastRun: { at: "2026-07-14T09:00:00.000Z", outcome: "missed" },
      }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
    expect(failure.message).toMatch(/none of your records left this device/i);
  });

  test("an unrelated live failure against a standing missed outcome takes the transport copy", () => {
    // The no-show copy claims nothing was exchanged and none of the party's
    // records left this device.
    // That claim belongs to the failure being classified, not to the record: a
    // failed run's bookkeeping write is best-effort and can be swallowed, so the
    // host classifies against its pre-run record when the post-failure reload
    // rejects, and an earlier run's missed outcome can still be standing while
    // THIS run failed. Both phases are driven here.
    for (const dataExchangeStarted of [false, true]) {
      const failure = classifyAgainstOneRecord(
        new Error("data channel dropped"),
        record({
          lastRun: { at: "2026-07-14T09:00:00.000Z", outcome: "missed" },
        }),
        undefined,
        NOW,
        dataExchangeStarted,
      );
      expect(failure.kind).toBe("transport");
      expect(failure.message).not.toMatch(
        /(nothing|none of your records) left this device/i,
      );
      expect(failure.message).not.toMatch(/did not arrive|never connected/i);
    }
  });

  test("a no-show delivered past the data-exchange boundary takes the transport copy", () => {
    // The rendezvous raises the no-show only from a wait that never opened a
    // channel, and this is the check that holds that rather than a comment
    // asserting it: past the boundary the run cannot attest that nothing left this
    // device, whatever the error's type says, so the neutral copy stands.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record(),
      undefined,
      NOW,
      true,
    );
    expect(failure.kind).toBe("transport");
    expect(failure.message).not.toMatch(/nothing left this device/i);
  });

  test("a run whose stored record is configuration-only names the record", () => {
    const failure = classifyAgainstOneRecord(
      new ManagedExchangeNotRunnableError(
        "abc",
        new Error("holds a configuration only"),
      ),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("custody-unreadable");
    expect(managedRunRetryable(failure)).toBe(false);
    expect(failure.message).toMatch(
      /stored copy was deleted, replaced, or holds only a configuration/,
    );
    expect(failure.message).toMatch(/holds only a configuration/);
    expect(failure.message).toMatch(/reload the list and open it again/i);
    expect(failure.message).toMatch(/nothing left this device/i);
  });

  test("a live run whose stored record is gone names the record", () => {
    const failure = classifyAgainstOneRecord(
      new ManagedExchangeNotRunnableError(
        "abc",
        new Error("no managed exchange with id abc"),
      ),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("custody-unreadable");
    expect(managedRunRetryable(failure)).toBe(false);
    expect(failure.title).toBe("You need to do something before the next run");
    expect(failure.message).toMatch(
      /stored copy was deleted, replaced, or holds only a configuration/,
    );
    expect(failure.message).toMatch(/reload the list and open it again/i);
    expect(failure.message).toMatch(/nothing left this device/i);
  });

  test("a live run whose stored record fails the record schema names the record", () => {
    const failure = classifyAgainstOneRecord(
      new ManagedExchangeNotRunnableError(
        "abc",
        new Error("invalid record: schemaVersion mismatch"),
      ),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("custody-unreadable");
    expect(managedRunRetryable(failure)).toBe(false);
    expect(failure.title).toBe("You need to do something before the next run");
    expect(failure.message).toMatch(
      /stored copy was deleted, replaced, or holds only a configuration/,
    );
    expect(failure.message).toMatch(/reload the list and open it again/i);
    expect(failure.message).toMatch(/nothing left this device/i);
  });

  test("a not-runnable copy shows neither the record id nor the schema issues", () => {
    const RECORD_ID = "rec-7f3a9c2e";
    const parsed = z
      .object({ schemaVersion: z.literal(3) })
      .safeParse({ schemaVersion: 2 });
    if (parsed.success) throw new Error("expected the schema to refuse");
    const issueText = parsed.error.message;
    const failures = [
      new Error(`no managed exchange with id ${RECORD_ID}`),
      parsed.error,
    ].map((cause) =>
      classifyAgainstOneRecord(
        new ManagedExchangeNotRunnableError(RECORD_ID, cause),
        record(),
        undefined,
        NOW,
        false,
      ),
    );
    for (const failure of failures) {
      expect(failure).toEqual(failures[0]);
      expect(failure.reportedCause).toBeUndefined();
      const shown = `${failure.title} ${failure.message}`;
      expect(shown).not.toContain(RECORD_ID);
      expect(shown).not.toContain(issueText);
      expect(shown).not.toContain("schemaVersion");
      expect(shown).not.toMatch(/What went wrong here/);
    }
  });

  test("a stamped unreadable-custody record read back later names the stored copy", () => {
    const failure = managedRunFailureFromRecord(
      record({ lastRun: failed("custody-unreadable") }),
      undefined,
      NOW,
    );
    expect(failure?.kind).toBe("custody-unreadable");
    if (failure === undefined) throw new Error("expected an alert");
    expect(failure.message).toMatch(/stored copy/);
    expect(failure.message).toMatch(/nothing left this device/i);
  });

  test("a linkage shortfall delivered past the data-exchange boundary takes the transport copy", () => {
    // The twin guard: the shortfall state's copy makes the same disclosure claim,
    // and the library raises the refusal inside the pre-connection prepare, so
    // the phase rather than the error's type is what licenses the copy.
    const failure = classifyAgainstOneRecord(
      new LinkageTermsUnsatisfiableError("refused at the run boundary"),
      record(),
      undefined,
      NOW,
      true,
    );
    expect(failure.kind).toBe("transport");
    expect(failure.message).not.toMatch(/nothing left this device/i);
  });
});

describe("classifyManagedRunFailure: a partner who never arrived over SFTP", () => {
  const RESTORED: ManagedLocalState = {
    imported: { importedAt: "2026-07-13T00:00:00.000Z" },
  };
  const NO_SHOW_MESSAGE =
    "Your partner did not connect, so nothing was exchanged and none of your " +
    "records left this device. Agree on a time with your partner and run it " +
    "again.";
  const NO_SHOW: ManagedRunFailure = {
    kind: "missed",
    title: "Your partner did not arrive",
    message:
      `${NO_SHOW_MESSAGE} If your partner was running it too, you may use ` +
      "one folder while your partner uses two, or the reverse: check " +
      "Connection settings on this " +
      "page. This exchange uses the folder /exchange.",
    recovery: "none",
  };

  test("takes the state a WebRTC no-show takes, without its import and re-invite", async () => {
    const shown = (error: unknown, fields: Partial<ManagedExchangeRecord>) =>
      classifyAgainstOneRecord(error, record(fields), undefined, NOW, false);
    expect(shown(await sftpNoShowError(), SFTP_RECORD_FIELDS)).toEqual(NO_SHOW);
    expect(shown(new PartnerNoShowError("nobody arrived"), {})).toEqual({
      ...NO_SHOW,
      message:
        `${NO_SHOW_MESSAGE} If you ran this exchange elsewhere, import it ` +
        "again here to make it runnable. If this keeps happening at agreed " +
        "times, re-invite your partner.",
    });
    expect(shown(relayUnansweredError(), {})).toEqual({
      ...NO_SHOW,
      title: "Your partner did not answer",
      message:
        "Your partner did not answer at the WebSocket relay, so nothing was " +
        "exchanged and none of your records left this device. Agree on a time " +
        "with your partner and run it again. If you ran this exchange " +
        "elsewhere, import it again here to make it runnable. If this keeps " +
        "happening at agreed times, re-invite your partner.",
    });
  });

  test.each<[string, Partial<ManagedExchangeRecord>, ManagedLocalState?]>([
    ["an import", {}, RESTORED],
    [
      "an interrupted key exchange",
      { rotationInFlightSince: "2026-07-13T09:00:00.000Z" },
    ],
  ])(
    "after %s stays the no-show, and the too-old file is stated where there is one",
    async (_name, fields, local) => {
      const shown = (error: unknown) =>
        classifyAgainstOneRecord(
          error,
          record({ ...SFTP_RECORD_FIELDS, ...fields }),
          local,
          NOW,
          false,
        );
      expect(shown(await sftpNoShowError())).toEqual(NO_SHOW);
      expect(
        shown(
          markFailureCause(new Error("the partner did not arrive"), {
            kind: "partner-never-arrived",
            channel: "sftp",
            ignoredHello: { ageMs: 7_200_000, windowMs: 3_600_000 },
          }),
        ).kind,
      ).toBe("partner-file-too-old");
    },
  );

  test.each<[string, Partial<ManagedExchangeRecord>]>([
    ["the last run", { lastRun: failed("auth") }],
    ["a run before other no-shows", { lastRun: missedRun(NOW) }],
  ])(
    "after an import and a handshake that failed in %s, takes the state WebRTC takes",
    async (_name, lastRun) => {
      const fields: Partial<ManagedExchangeRecord> = {
        ...lastRun,
        standingCondition: { since: "2026-07-14T09:00:00.000Z", kind: "auth" },
      };
      const shown = (error: unknown, channel: Partial<ManagedExchangeRecord>) =>
        classifyAgainstOneRecord(
          error,
          record({ ...channel, ...fields }),
          RESTORED,
          NOW,
          false,
        );
      const overWebrtc = shown(new PartnerNoShowError("nobody arrived"), {});
      expect(overWebrtc.kind).toBe("imported");
      expect(shown(await sftpNoShowError(), SFTP_RECORD_FIELDS)).toEqual(
        overWebrtc,
      );
    },
  );

  const RECORDED_NO_SHOW: ManagedRunFailure = {
    kind: "transport",
    title: "Your partner did not arrive",
    message:
      "Your partner did not connect during this exchange's last run. If they " +
      "were running it too, you may use one folder while your partner uses " +
      "two, or the reverse: " +
      "check Connection settings on this page. This exchange uses the folder " +
      "/exchange. Otherwise, agree on a time with your partner and run it " +
      "again.",
    recovery: "retry",
  };

  const SFTP_WITH_FOLDER: Partial<ManagedExchangeRecord> = {
    ...SFTP_RECORD_FIELDS,
    workingDirectoryHandle: {} as FileSystemDirectoryHandle,
  };

  test("recorded, says on a later visit that the folders may differ and names this side's", () => {
    const stored = record({ ...SFTP_WITH_FOLDER, lastRun: missedRun(NOW) });
    expect(recordedRunFailure(stored, undefined, NOW, false)).toEqual(
      RECORDED_NO_SHOW,
    );
    expect(
      recordedRunFailure(
        record({ lastRun: missedRun(NOW) }),
        undefined,
        NOW,
        false,
      ),
    ).toBeUndefined();
  });

  test("recorded for a window this app was closed for, says nothing of folders", () => {
    const stored = record({
      ...SFTP_WITH_FOLDER,
      lastRun: { ...missedRun(NOW), appNotRunning: true },
    });
    expect(recordedRunFailure(stored, undefined, NOW, false)).toBeUndefined();
    expect(
      managedRunTierFailure("missed", stored, undefined, NOW).message,
    ).not.toContain("folder");
  });

  test("recorded where a scheduled exchange has no folder, claims no run", () => {
    const stored = record({
      ...SFTP_RECORD_FIELDS,
      schedule: {
        anchor: "2026-01-06T14:00:00.000Z",
        intervalDays: 7,
        windowSeconds: 3600,
        nextWindow: "2026-07-21T14:00:00.000Z",
        consecutiveMisses: 1,
      },
      lastRun: missedRun(NOW),
    });
    expect(recordedRunFailure(stored, undefined, NOW, false)).toBeUndefined();
    const { message } = managedRunTierFailure("missed", stored, undefined, NOW);
    expect(message).not.toContain("folder");
    expect(message).not.toContain("did not connect");
  });

  test("recorded with no folder and no schedule, is an attended run's", () => {
    const stored = record({ ...SFTP_RECORD_FIELDS, lastRun: missedRun(NOW) });
    expect(recordedRunFailure(stored, undefined, NOW, false)).toEqual(
      RECORDED_NO_SHOW,
    );
  });
});

describe("classifyManagedRunFailure: a run over SFTP that found a file under its own name", () => {
  const shown = (error: unknown) =>
    classifyAgainstOneRecord(
      error,
      record({ ...SFTP_RECORD_FIELDS, lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );

  const SHARED_NAME_CAUSE =
    "The exchange folder holds a file with this side's name, so the run " +
    "stopped without meeting your partner.";

  test("while it waited, asks the partner to change theirs, with the file the library names", async () => {
    const { reportedCause, ...failure } = shown(await sftpSharedNameError());
    expect(failure).toEqual({
      kind: "shared-name",
      title: "You need to settle something with your partner",
      message:
        `${SHARED_NAME_CAUSE} The likely cause is that both sides set the ` +
        "same name: ask your partner to change peer_id in their alcove.yaml " +
        "so the two names differ, then run again.",
      recovery: "none",
    });
    expect(reportedCause).toMatch(
      /a file with this side's name appeared in it\..*The ignored file: site-[0-9a-f]+-hello-\d+\.json$/,
    );
  });

  test("as it started, puts the step for its own leftover first", async () => {
    const { reportedCause, ...failure } = shown(
      await sftpSharedNameAtEntryError(),
    );
    expect(failure).toEqual({
      kind: "shared-name",
      title: "You need to do something before the next run",
      message:
        `${SHARED_NAME_CAUSE} Check that no one is using this folder, then ` +
        "delete the listed files on the server and run again. If this happens " +
        "again, both sides may have set the same name: ask your partner to " +
        "change peer_id in their alcove.yaml so they differ.",
      recovery: "none",
    });
    expect(reportedCause).toContain("site-0123456789abcdef-hello-2.json");
  });

  test("as it started over files an exchange kept, says not to delete them", () => {
    const { message } = shown(
      markFailureCause(new Error("kept files"), {
        kind: "shared-name-at-entry",
        keptFiles: true,
      }),
    );
    expect(message).toBe(
      `${SHARED_NAME_CAUSE} An earlier exchange kept some of these files, and ` +
        "they may be a record of it. Agree with your partner on an empty " +
        "folder that you both change to, or have these files moved on the " +
        "server once you both agree that nobody needs them there. Then try " +
        "again. If you changed from two folders to one, your partner has to " +
        "change too. If this happens again, both sides may have set the same " +
        "name: ask your partner to change peer_id in their alcove.yaml so " +
        "they differ.",
    );
  });

  test("does so beside a partner's file too old for the run too", async () => {
    const shared = failureCauseOf(await sftpSharedNameError());
    if (shared?.kind !== "partner-never-arrived")
      throw new Error("expected the wait's own cause");
    const failure = shown(
      markFailureCause(new Error("both files"), {
        ...shared,
        ignoredHello: { ageMs: 7_200_000, windowMs: 3_600_000 },
      }),
    );
    expect(failure.kind).toBe("shared-name");
    expect(failure.reportedCause).toContain("both files");
  });
});

describe("classifyManagedRunFailure: a run over SFTP whose message write was not confirmed", () => {
  const unconfirmed = (): Error => {
    const cause = {
      kind: "message-write-unconfirmed",
      failure: "write-incomplete",
    } as const;
    return markFailureCause(new Error(failureCauseSentence(cause)), cause);
  };

  test.each([
    [{ failure: "write-incomplete" }, false],
    [{ failure: "rename-unconfirmed" }, true],
    [{ failure: "sequence-spent", seq: 4 }, true],
  ] as const)(
    "%o asks to clear the exchange folder and offers no retry (data exchange started: %s)",
    (found, dataExchangeStarted) => {
      const cause = { kind: "message-write-unconfirmed", ...found } as const;
      const failure = classifyAgainstOneRecord(
        new ConnectionError("send failed", "transport", {
          cause: markFailureCause(
            new Error(failureCauseSentence(cause), {
              cause: new Error("connection reset"),
            }),
            cause,
          ),
        }),
        record({ ...SFTP_RECORD_FIELDS, lastRun: failed("transport") }),
        undefined,
        NOW,
        dataExchangeStarted,
      );
      expect(failure).toEqual({
        kind: "message-write-unconfirmed",
        title: "You need to do something before the next run",
        message:
          "A message may or may not have reached your partner. Remove this " +
          "exchange's files from the exchange folder on the server. Then you " +
          "and your partner both start the exchange again.",
        recovery: "none",
        reportedCause: "connection reset",
      });
      expect(managedRunRetryable(failure)).toBe(false);
    },
  );

  test("shows the server's error beneath the catalog's sentence, escaped", () => {
    const cause = {
      kind: "message-write-unconfirmed",
      failure: "write-incomplete",
    } as const;
    const failure = classifyAgainstOneRecord(
      markFailureCause(
        new Error(failureCauseSentence(cause), {
          cause: new Error("write failed: \u001b[31mdisk full\u202e"),
        }),
        cause,
      ),
      record({ ...SFTP_RECORD_FIELDS, lastRun: failed("transport") }),
      undefined,
      NOW,
      true,
    );
    expect(failure.reportedCause).toBe(
      "write failed: \\x1b[31mdisk full\\u202e",
    );
  });

  test("shows no block where nothing lies beneath the sentence", () => {
    const failure = classifyAgainstOneRecord(
      unconfirmed(),
      record({ ...SFTP_RECORD_FIELDS, lastRun: failed("transport") }),
      undefined,
      NOW,
      true,
    );
    expect(failure.kind).toBe("message-write-unconfirmed");
    expect(failure).not.toHaveProperty("reportedCause");
  });

  test("shows no error of another cause under the unconfirmed-write state", () => {
    const refused = new BrowserSshConnectionsRefusedError({
      cause: new Error("the relay closed the connection"),
    });
    const bare: ManagedRunFailure = {
      kind: "message-write-unconfirmed",
      title: "t",
      message: "m",
      recovery: "none",
    };
    expect(withShownCause(bare, refused, "attributed")).toEqual(bare);
  });

  test.each([
    ["terms-shortfall", "message-write-unconfirmed"],
    ["input", "message-write-unconfirmed"],
    ["auth", "message-write-unconfirmed"],
  ] as const)("over a stored %s failure shows %s", (failureKind, shownKind) => {
    const failure = classifyAgainstOneRecord(
      unconfirmed(),
      record({ ...SFTP_RECORD_FIELDS, lastRun: failed(failureKind) }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe(shownKind);
  });

  test("leaves a failed-closed handshake wrapping one to the handshake", () => {
    const failure = classifyAgainstOneRecord(
      new AuthenticationError("key confirmation mismatch", {
        cause: unconfirmed(),
      }),
      record({ ...SFTP_RECORD_FIELDS, lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("transport");
  });

  test("shows the expiry state once the secret lapsed during the run", () => {
    const failure = classifyAgainstOneRecord(
      unconfirmed(),
      record({
        ...SFTP_RECORD_FIELDS,
        expires: "2026-07-01T00:00:00.000Z",
        lastRun: failed("transport"),
      }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("expired");
  });
});

describe("classifyManagedRunFailure: a coordination server still holding this side's id", () => {
  const cause = { kind: "role-taken", at: "coordination-server" } as const;
  const refusal = () =>
    markFailureCause(
      new ConnectionError(failureCauseSentence(cause), "usage"),
      cause,
    );

  test.each(["inviter", "acceptor"] as const)(
    "tells the %s to close the other window and run again, with no new invitation",
    (side) => {
      const lastRun = rerunFailureLastRun(refusal(), NOW, false, false);
      expect(lastRun).toMatchObject({ failureKind: "transport" });
      const failure = classifyAgainstOneRecord(
        refusal(),
        record({ side, lastRun }),
        undefined,
        NOW,
        false,
      );
      expect(failure).toEqual({
        kind: "role-taken",
        title: "The run could not be completed",
        message:
          "The coordination server already holds a connection in this side's " +
          "role for this exchange. Close any other window running this " +
          "exchange, and check with your partner that one of you created the " +
          "invitation and the other accepted it, then run the exchange again.",
        recovery: "retry",
      });
      expect(failure.message).not.toMatch(/re-invite|new invitation/i);
      expect(managedRunReinvites(failure)).toBe(false);
    },
  );
});

describe("classifyManagedRunFailure: a connection that closed mid-run", () => {
  test.each([
    ["inviter", true],
    ["inviter", false],
    ["acceptor", true],
    ["acceptor", false],
  ] as const)(
    "tells the %s that it closed and that both run again (data exchange started: %s)",
    (side, dataExchangeStarted) => {
      const closed = new ConnectionError("receive failed", "transport", {
        cause: partnerConnectionClosedError(),
      });
      const lastRun = rerunFailureLastRun(
        closed,
        NOW,
        false,
        dataExchangeStarted,
      );
      expect(lastRun).toMatchObject({ failureKind: "transport" });
      expect(
        classifyAgainstOneRecord(
          closed,
          record({ side, lastRun }),
          undefined,
          NOW,
          dataExchangeStarted,
        ),
      ).toEqual({
        kind: "partner-connection-closed",
        title: "The run could not be completed",
        message:
          "The connection to your partner closed before the exchange " +
          "finished. Ask your partner to run the exchange again, then run it " +
          "again yourself.",
        recovery: "retry",
      });
    },
  );
});

describe("classifyManagedRunFailure: a changed SFTP server key", () => {
  const PRESENTED_AND_SAVED =
    `The SFTP server sftp.example.org presented the fingerprint ` +
    `${PRESENTED_FINGERPRINT}, and the one saved with this exchange is ` +
    `${SFTP_RECORD_FINGERPRINT}. `;
  const STEP =
    " Ask the server's administrator for its current fingerprint. If it is " +
    'the one presented, choose "Check the server\'s fingerprint" under ' +
    "Connection settings on this exchange's page. If it is not, the SFTP " +
    "relay may lead to another server: ask whoever runs the relay.";
  const stamped = (
    acceptedBefore: boolean,
    fields: Parameters<typeof record>[0] = SFTP_RECORD_FIELDS,
  ) => {
    const error = changedHostKeyError(acceptedBefore);
    return {
      error,
      after: record({
        ...fields,
        lastRun: rerunFailureLastRun(error, NOW, false, false),
      }),
    };
  };

  test.each([
    [
      "at the run's first connection",
      false,
      "Alcove did not sign in, and nothing was sent.",
    ],
    [
      "at a reconnect",
      true,
      "This happened as the run connected again after its connection " +
        "dropped. Alcove did not sign in again, but the run may already have " +
        "sent data.",
    ],
  ])(
    "shows both fingerprints and the step, %s, live and at a later visit",
    (_name, acceptedBefore, sent) => {
      const { error, after } = stamped(acceptedBefore);
      for (const dataExchangeStarted of [false, acceptedBefore]) {
        const failure = classifyAgainstOneRecord(
          error,
          after,
          undefined,
          NOW,
          dataExchangeStarted,
        );
        expect(failure).toEqual({
          kind: "sftp-server-key-changed",
          title: "The SFTP server's fingerprint has changed",
          message: PRESENTED_AND_SAVED + sent + STEP,
          recovery: "none",
        });
        expect(managedRunReinvites(failure)).toBe(false);
        expect(recordedRunFailure(after, undefined, NOW, false)).toEqual(
          failure,
        );
      }
    },
  );

  test("asks for another run once the saved fingerprint was replaced", () => {
    const { after } = stamped(false);
    const replaced = applyManagedExchangeReplacedHostKeyPin(
      after,
      PRESENTED_FINGERPRINT,
      after,
    );
    if (replaced === undefined) throw new Error("the key was not replaced");
    expect(recordedRunFailure(replaced, undefined, NOW, false)).toEqual({
      kind: "sftp-server-key-changed",
      title: "The run could not be completed",
      message:
        "The SFTP server presented a fingerprint other than the one saved " +
        "with this exchange. Alcove did not sign in, and nothing was sent. " +
        "You have since changed this exchange's saved server or " +
        "fingerprint, so run it again.",
      recovery: "retry",
    });
  });

  test("shows a server name the partner supplied escaped and cut", () => {
    const { connection } = SFTP_RECORD_FIELDS.exchangeFile;
    if (connection.channel !== "sftp") throw new Error("not an SFTP exchange");
    const shown = changedServerKeyText(
      {
        ...stamped(false).after,
        exchangeFile: {
          ...SFTP_RECORD_FIELDS.exchangeFile,
          connection: {
            ...connection,
            server: {
              ...connection.server,
              host: `\u202Emoc.elpmaxe${"a".repeat(2000)}`,
            },
          },
        },
      },
      {
        saved: [SFTP_RECORD_FINGERPRINT],
        presented: PRESENTED_FINGERPRINT,
      },
    ).cause;
    expect(shown).not.toContain("\u202E");
    expect(shown.length).toBeLessThan(1000);
  });

  test("names three of many saved fingerprints", () => {
    const saved = ["A", "E", "I", "M", "Q"].map(
      (last) => `SHA256:${"a".repeat(42)}${last}`,
    );
    const { connection } = SFTP_RECORD_FIELDS.exchangeFile;
    if (connection.channel !== "sftp") throw new Error("not an SFTP exchange");
    const { cause } = changedServerKeyText(
      record({
        ...SFTP_RECORD_FIELDS,
        exchangeFile: {
          ...SFTP_RECORD_FIELDS.exchangeFile,
          connection: {
            ...connection,
            server: { ...connection.server, hostKeyFingerprint: saved },
          },
        },
      }),
      { saved, presented: PRESENTED_FINGERPRINT },
    );
    expect(cause).toContain(
      "and the ones saved with this exchange are " +
        `${saved[0]}, ${saved[1]}, ${saved[2]}, and 2 more. `,
    );
  });
});

describe("classifyManagedRunFailure: an SFTP sign-in that did not succeed", () => {
  test("names an unusable sign-in key, and no server's refusal, live and at a later visit", () => {
    const error = new BrowserSshSignInKeyUnusableError({
      cause: new DOMException("cannot sign", "OperationError"),
    });
    const lastRun = rerunFailureLastRun(error, NOW, false, false);
    expect(lastRun).toStrictEqual({
      at: new Date(NOW).toISOString(),
      outcome: "failed",
      failureKind: "sftp-sign-in-key-unusable",
    });
    const after = record({ ...SFTP_RECORD_FIELDS, lastRun });
    const failure = classifyAgainstOneRecord(
      error,
      after,
      undefined,
      NOW,
      false,
    );
    expect(failure).toMatchObject({
      kind: "sftp-sign-in-key-unusable",
      recovery: "none",
    });
    expect(failure.message).toContain("choose Replace");
    expect(failure.message).not.toMatch(/refused|try again/i);
    expect(failure.reportedCause).toBeUndefined();
    expect(recordedRunFailure(after, undefined, NOW, false)).toEqual(failure);
  });

  test("says what to give where nothing was saved, live and at a later visit", () => {
    const error = new ManagedSftpSignInMissingError();
    const lastRun = rerunFailureLastRun(error, NOW, false, false);
    const after = record({ ...SFTP_RECORD_FIELDS, lastRun });
    const failure = classifyAgainstOneRecord(
      error,
      after,
      undefined,
      NOW,
      false,
    );
    expect(failure).toEqual({
      kind: "sftp-sign-in-missing",
      title: "Could not sign in to the SFTP server",
      message:
        "The run had no private key or password it could use for the " +
        "exchange's SFTP server, so it did not connect. Under SFTP sign-in " +
        "on this page, give your private key file or password. A " +
        "scheduled run needs it saved in this browser.",
      recovery: "none",
    });
    expect(recordedRunFailure(after, undefined, NOW, false)).toEqual(failure);
  });

  test("shows the failed sign-in and its step at a later visit", () => {
    const lastRun = rerunFailureLastRun(
      new BrowserSshAuthenticationRefusedError("ana"),
      NOW,
      false,
      false,
    );
    const after = record({ ...SFTP_RECORD_FIELDS, lastRun });
    expect(recordedRunFailure(after, undefined, NOW, false)).toEqual({
      kind: "sftp-sign-in",
      title: "Could not sign in to the SFTP server",
      message:
        "The SFTP server refused the sign-in, or the connection ended before " +
        "the sign-in finished. Before the next run, check the key or " +
        "password. If it is wrong or this keeps happening, replace it under " +
        "SFTP sign-in on this page, or ask the SFTP server's administrator " +
        "whether the account still accepts it: repeated failed sign-ins can " +
        "lock the account.",
      recovery: "none",
    });
    expect(recordedRunFailure(after, undefined, NOW, true)).toBeUndefined();
  });

  const RUN_AGAIN_FIRST_STEP =
    "Run the exchange again. If this keeps happening, check the key or " +
    "password under SFTP sign-in (choose Replace if one is saved).";

  describe.each([
    ["transport", "whose outcome was not saved"],
    ["sftp-sign-in", "whose outcome was saved"],
  ] as const)("over a %s entry, a run %s", (failureKind, _saved) => {
    const stored = record({
      ...SFTP_RECORD_FIELDS,
      lastRun: failed(failureKind),
    });

    test.each([
      [
        "a refused key",
        new BrowserSshAuthenticationRefusedError("ana"),
        "The SFTP server refused the key for user ana.",
      ],
      [
        "a connection the server closed",
        new BrowserSshSignInUnfinishedError("ana", "key", {
          serverEnded: true,
        }),
        "The SFTP server closed the connection during the sign-in for user ana.",
      ],
      [
        "a connection the relay closed",
        new BrowserSshSignInUnfinishedError("ana", "key", {
          cause: new BrowserSshRelayClosedError(1001, "", true),
        }),
        "The connection to the SFTP server ended during the sign-in for user ana.",
        RUN_AGAIN_FIRST_STEP,
      ],
      [
        "a sign-in that ran out of time",
        new BrowserSshSignInUnfinishedError("ana", "password", {
          timedOutMs: 30_000,
        }),
        "The connection to the SFTP server ended during the sign-in for user ana: " +
          "the sign-in did not finish within 30 seconds.",
        RUN_AGAIN_FIRST_STEP,
      ],
      [
        "a refused key file",
        new BrowserSshAuthenticationRefusedError("ana", "key-file"),
        "The SFTP server refused the key for user ana.",
      ],
      [
        "a refused key file that signed as rsa-sha2-512",
        new BrowserSshAuthenticationRefusedError("ana", "key-file", true),
        "The SFTP server refused the key for user ana.",
        "Before the next run, give the right key or password under SFTP " +
          "sign-in (choose Replace if one is saved), or ask the server's " +
          "administrator to check that the account accepts it and that the " +
          "server accepts RSA signatures with SHA-512 (rsa-sha2-512).",
      ],
      [
        "a refused password",
        new BrowserSshPasswordRefusedError("ana"),
        "The SFTP server refused the password for user ana.",
      ],
      [
        "a server that takes no password",
        new BrowserSshPasswordNotOfferedError("ana"),
        "The SFTP server does not accept a password for user ana.",
        "Before the next run, give a private key file under SFTP sign-in " +
          "(choose Replace if a password is saved). If you have none, ask " +
          "the server's administrator.",
      ],
    ])(
      "states %s with this page's step, and no other",
      (
        _name,
        error,
        statement,
        step = "Before the next run, give the right key or password under " +
          "SFTP sign-in (choose Replace if one is saved), or ask the " +
          "server's administrator whether the account accepts it.",
      ) => {
        const failure = classifyAgainstOneRecord(
          error,
          stored,
          undefined,
          NOW,
          false,
        );
        expect(failure).toMatchObject({
          kind: "sftp-sign-in",
          title: "Could not sign in to the SFTP server",
          recovery: "none",
        });
        expect(failure.message.split("\n")[0]).toBe(
          `${statement} ${step} Repeated failed sign-ins can lock the account.`,
        );
        expect(failure.message).not.toMatch(/try again|temporary|re-invite/i);
        expect(failure.reportedCause).toBeUndefined();
        expect(managedRunReinvites(failure)).toBe(false);
      },
    );
  });
});

describe("classifyManagedRunFailure: an SFTP server that keeps ending the connection", () => {
  const stored = record({
    ...SFTP_RECORD_FIELDS,
    lastRun: failed("transport"),
  });
  const error = sessionLostAgainError(new SftpSessionClosedError());

  test.each([
    ["before the exchange of data", false],
    ["during the exchange of data", true],
  ])(
    "says so and whom to ask, live and at a later visit, %s",
    (_, dataExchangeStarted) => {
      const live = classifyAgainstOneRecord(
        error,
        stored,
        undefined,
        NOW,
        false,
      );
      expect(live).toMatchObject({
        kind: "sftp-sessions-cut-off",
        message:
          "The SFTP server keeps ending the connection: it did so twice in a " +
          "row at one step of this run, such as sending a large file, so the " +
          "run could not finish. Ask whoever runs the server whether it " +
          "limits how long one connection may last, and whether that limit " +
          "can be raised. Then run the exchange again.",
        recovery: "retry",
      });
      const lastRun = rerunFailureLastRun(
        error,
        NOW,
        false,
        dataExchangeStarted,
      );
      expect(lastRun).toMatchObject({ failureKind: "sftp-sessions-cut-off" });
      expect(
        recordedRunFailure(
          record({ ...SFTP_RECORD_FIELDS, lastRun }),
          undefined,
          NOW,
          false,
        ),
      ).toEqual(live);
    },
  );
});

describe("classifyManagedRunFailure: an SFTP server that sent too much", () => {
  test.each([
    ["before the data exchange", false],
    ["once it began", true],
  ])(
    "says so and what to do, live and at a later visit, %s",
    (_, dataExchangeStarted) => {
      const error = new ConnectionError("the send failed", "transport", {
        cause: new BrowserSshUnreadLimitError(1),
      });
      const live = classifyAgainstOneRecord(
        error,
        record({ ...SFTP_RECORD_FIELDS, lastRun: failed("transport") }),
        undefined,
        NOW,
        false,
      );
      expect(live).toMatchObject({
        kind: "sftp-server-sent-too-much",
        message:
          "The SFTP server made this browser hold more data at once than the " +
          "browser allows, so the run was stopped. Run the exchange again. If " +
          "this keeps happening, tell the SFTP server's administrator.",
        recovery: "retry",
      });
      const lastRun = rerunFailureLastRun(
        error,
        NOW,
        false,
        dataExchangeStarted,
      );
      expect(lastRun).toMatchObject({
        failureKind: "sftp-server-sent-too-much",
      });
      expect(
        recordedRunFailure(
          record({ ...SFTP_RECORD_FIELDS, lastRun }),
          undefined,
          NOW,
          false,
        ),
      ).toEqual(live);
    },
  );
});

describe("classifyManagedRunFailure: an SFTP server refusing connections", () => {
  const stored = record({
    ...SFTP_RECORD_FIELDS,
    lastRun: failed("transport"),
  });
  const shown = (error: Error, earlier = stored): ManagedRunFailure =>
    classifyAgainstOneRecord(error, earlier, undefined, NOW, false);

  test("states the refusal as the alert's message, with a retry", () => {
    expect(shown(new BrowserSshConnectionsRefusedError())).toEqual({
      kind: "sftp-connections-refused",
      title: "The run could not be completed",
      message:
        "The SFTP server was refusing connections from the SFTP relay's address for a " +
        "short time, usually after failed sign-ins: it answered " +
        '"Not allowed at this time" where it should have identified ' +
        "itself. Wait a few minutes, then try again. The refused address " +
        "is the SFTP relay's, which this page connects through.",
      recovery: "retry",
    });
  });

  /** The refusal a run ends with after every further try. */
  async function refusalAfterRetries(): Promise<Error> {
    vi.useFakeTimers();
    try {
      const run = serverRefusalRetry({
        signal: new AbortController().signal,
        onWait: () => {},
        expiry: { expires: undefined, expired: () => new Error("expired") },
      })(() => Promise.reject(new BrowserSshConnectionsRefusedError())).catch(
        (error: unknown) => error as Error,
      );
      await vi.runAllTimersAsync();
      return await run;
    } finally {
      vi.useRealTimers();
    }
  }

  test("says the page tried again, where it did", async () => {
    expect(shown(await refusalAfterRetries()).message).toMatch(
      /which this page connects through\. This page tried again 4 times\.$/,
    );
  });

  test("states the same through the wrap of a host key that was not read", () => {
    const wrapped = new Error("could not read the server's host key", {
      cause: new BrowserSshConnectionsRefusedError(),
    });
    expect(shown(wrapped).kind).toBe("sftp-connections-refused");
  });

  test("records its own kind, so a later visit shows the same alert", () => {
    const lastRun = rerunFailureLastRun(
      new BrowserSshConnectionsRefusedError(),
      NOW,
      false,
      false,
    );
    expect(lastRun).toStrictEqual({
      at: new Date(NOW).toISOString(),
      outcome: "failed",
      failureKind: "sftp-connections-refused",
    });
    const after = record({ ...SFTP_RECORD_FIELDS, lastRun });
    expect(recordedRunFailure(after, undefined, NOW, false)).toEqual(
      shown(new BrowserSshConnectionsRefusedError()),
    );
    expect(recordedRunFailure(after, undefined, NOW, true)).toBeUndefined();
  });

  test("shows no alert at a later visit to a record without the kind", () => {
    expect(recordedRunFailure(stored, undefined, NOW, false)).toBeUndefined();
  });

  test("records a transport failure once the data exchange began", () => {
    expect(
      rerunFailureLastRun(
        new BrowserSshConnectionsRefusedError(),
        NOW,
        false,
        true,
      ),
    ).toMatchObject({ failureKind: "transport" });
  });

  test("gives way to an earlier failure this run's outcome was not saved over", () => {
    const earlier = record({
      ...SFTP_RECORD_FIELDS,
      lastRun: failed("auth"),
    });
    expect(shown(new BrowserSshConnectionsRefusedError(), earlier).kind).toBe(
      "unexplained",
    );
  });

  test.each(["auth", "storage", "partner-storage"] as const)(
    "keeps its state beside a standing %s condition",
    (kind) => {
      const beside = record({
        ...SFTP_RECORD_FIELDS,
        lastRun: failed("transport"),
        standingCondition: { since: "2026-07-14T09:00:00.000Z", kind },
      });
      expect(shown(new BrowserSshConnectionsRefusedError(), beside).kind).toBe(
        "sftp-connections-refused",
      );
    },
  );

  test("shows the expiry state once the secret lapsed during the run, without the further tries", async () => {
    const lapsed = record({
      ...SFTP_RECORD_FIELDS,
      expires: "2026-07-01T00:00:00.000Z",
      lastRun: failed("transport"),
    });
    const failure = shown(await refusalAfterRetries(), lapsed);
    expect(failure.kind).toBe("expired");
    expect(failure.message).not.toContain("This page tried again");
  });
});

describe("classifyManagedRunFailure: a partner's file too old for the run", () => {
  const noShow = (ignoredHello?: { ageMs: number; windowMs: number }): Error =>
    markFailureCause(new Error("the partner did not arrive"), {
      kind: "partner-never-arrived",
      channel: "sftp",
      ...(ignoredHello !== undefined && { ignoredHello }),
    });

  test("says so, with a retry and no report block", () => {
    const failure = classifyAgainstOneRecord(
      noShow({ ageMs: 7_200_000, windowMs: 3_600_000 }),
      record({ lastRun: missedRun(NOW) }),
      undefined,
      NOW,
      false,
    );
    expect(failure).toEqual({
      kind: "partner-file-too-old",
      title: "The run could not be completed",
      message:
        "A file from your partner is in the folder, but it is older than " +
        "this run accepts, so it was taken for an earlier exchange's. Ask " +
        "your partner to start their run again, then try again. If they are " +
        "running it now, you may use one folder while your partner uses two, " +
        "or the reverse, so " +
        "check with them.",
      recovery: "retry",
    });
  });

  test("leaves a run that ignored no file the no-show state", () => {
    expect(
      classifyAgainstOneRecord(
        noShow(),
        record({ lastRun: missedRun(NOW) }),
        undefined,
        NOW,
        false,
      ).kind,
    ).toBe("missed");
  });

  test("gives way to a standing condition, as a plain no-show does", () => {
    const standing = record({
      lastRun: missedRun(NOW),
      standingCondition: {
        kind: "storage",
        since: new Date(NOW - 60_000).toISOString(),
      },
    });
    const shown = (error: Error) =>
      classifyAgainstOneRecord(error, standing, undefined, NOW, false).kind;
    expect(shown(noShow({ ageMs: 7_200_000, windowMs: 3_600_000 }))).toBe(
      "storage",
    );
    expect(shown(noShow())).toBe("storage");
  });
});

describe("classifyManagedRunFailure: an unanswered file in the folder this side writes to", () => {
  const refused = (
    ignoredPastAgeMs: number | undefined,
    fileNames: ReadonlyArray<string> = ["a-hello-9.json"],
    ownFileNames: ReadonlyArray<string> = [],
  ): ManagedRunFailure =>
    classifyAgainstOneRecord(
      new UnfinishedHelloAtEntryError("the directory must be empty", {
        folder: "/to-partner",
        fileNames,
        ownFileNames,
        youngestAgeMs: 5_500,
        ignoredPastAgeMs,
      }),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );

  test("names the file and the age, with no report block", () => {
    expect(refused(3_600_000)).toEqual({
      kind: "earlier-attempt-file",
      title: "The run could not be completed",
      message:
        "The folder you write to, /to-partner, already holds a file, 5 " +
        "seconds old: a-hello-9.json. Try again once it is more than 1 hour " +
        "old. It may be your partner's current file: you may use one folder " +
        "while your partner uses two, or the reverse, so check with them. " +
        "Delete it on the " +
        "server only if no other run is using this folder.",
      recovery: "retry",
    });
  });

  test("names no age where none clears the file", () => {
    expect(refused(undefined)).toMatchObject({
      title: "You need to do something before the next run",
      message:
        "The folder you write to, /to-partner, already holds a file, 5 " +
        "seconds old: a-hello-9.json. Wait for any other run in this folder " +
        "to end, then try again. It may be your partner's current file: you " +
        "may use one folder while your partner uses two, or the reverse, so " +
        "check with them. " +
        "Delete it on the server only if no other run is using this folder.",
      recovery: "none",
    });
  });

  test("says a file under this side's own name is its own, to delete and not to wait for", () => {
    const own = ["site-hello-9.json"];
    expect(refused(undefined, own, own)).toMatchObject({
      title: "You need to do something before the next run",
      message:
        "The folder you write to, /to-partner, already holds a file, 5 " +
        "seconds old: site-hello-9.json. It has this side's own name (its " +
        "peer_id), so an earlier run of this side left it. Once no run of " +
        "this side is going, delete it on the server, then try again.",
      recovery: "none",
    });
    expect(
      refused(undefined, ["a-hello-9.json", ...own], own).message,
    ).toContain(
      "5 seconds old: site-hello-9.json and 1 more. 1 of them has this side's " +
        "own name (its peer_id), so an earlier run of this side left it. Once ",
    );
  });

  test("counts the files past the first", () => {
    expect(refused(60_000, ["a-hello-9.json", "b-hello-9.json"]).message).toBe(
      "The folder you write to, /to-partner, already holds 2 files, the " +
        "youngest 5 seconds old: a-hello-9.json and 1 more. Try again once " +
        "they are more than 1 minute old. One may be your partner's current " +
        "file: you may use one folder while your partner uses two, or the " +
        "reverse, so check with " +
        "them. Delete them on the server only if no other run is using this " +
        "folder.",
    );
  });
});

describe("classifyManagedRunFailure: a partner that handles the files differently", () => {
  const sftpFields = (
    retainFiles: boolean,
    twoFolders: boolean,
    path = "/exchange",
  ) => ({
    sftpRelayUrl: SFTP_RECORD_FIELDS.sftpRelayUrl,
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          username: "riverbend",
          hostKeyFingerprint: [SFTP_RECORD_FINGERPRINT],
          ...(twoFolders
            ? { inboundPath: "/in", outboundPath: "/out" }
            : { path }),
        },
        ...(retainFiles && {
          options: {
            retainFiles: true,
            locklessRendezvous: true,
            timestampInFilename: true,
          },
        }),
      },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
  });
  const refusal = (
    setting: "retain-files" | "lockless-rendezvous",
    thisSideOn: boolean,
    folders: { separateFolders?: true },
  ) =>
    new BrowserSftpFileHandlingMismatchError({
      kind: "file-handling-mismatch",
      setting,
      thisSideOn,
      channel: "sftp",
      ...folders,
    });

  test.each([
    [
      "two folders",
      "retain-files",
      true,
      { separateFolders: true },
      "Your partner may use one folder while you use two. This exchange reads from the folder /in and writes to the folder /out. Ask them to use two as well, or choose Use one folder under Connection settings on this page. Then run the exchange again.",
    ],
    [
      "one folder",
      "retain-files",
      false,
      {},
      "Your partner may use two folders while you use one. This exchange uses the folder /exchange. Ask them to change back to one and not keep the files, or choose Use separate folders under Connection settings on this page. Then run the exchange again.",
    ],
    [
      "one folder whose files it keeps",
      "retain-files",
      true,
      {},
      "Ask your partner to keep the exchange files too, then run the exchange again.",
    ],
    [
      "one folder and no lockless rendezvous",
      "lockless-rendezvous",
      false,
      {},
      "Ask your partner to use Alcove's default file handling, then run the exchange again.",
    ],
    [
      "one folder and a lockless rendezvous",
      "lockless-rendezvous",
      true,
      {},
      "Ask your partner to use the same file handling as this side, then run the exchange again.",
    ],
  ] as const)(
    "with %s (%s, this side's: %s), says what differs and the step after the run and on a later visit, and names no temporary problem",
    (_, setting, thisSideOn, folders, step) => {
      const error = refusal(setting, thisSideOn, folders);
      const lastRun = rerunFailureLastRun(error, NOW, false, false);
      expect(lastRun).toEqual({
        at: new Date(NOW).toISOString(),
        outcome: "failed",
        failureKind: "file-handling-mismatch",
        fileHandling: { setting, thisSideOn, ...folders },
      });
      const stored = record({
        ...sftpFields(
          setting === "retain-files" && thisSideOn,
          "separateFolders" in folders,
        ),
        lastRun,
      });
      const shown = {
        kind: "file-handling-mismatch",
        title: "Your partner handles the exchange files differently",
        message: `${error.message} ${step}`,
        recovery: "none",
      };
      expect(
        classifyAgainstOneRecord(error, stored, undefined, NOW, false),
      ).toEqual(shown);
      expect(recordedRunFailure(stored, undefined, NOW, false)).toEqual(shown);
    },
  );

  test("is a general failure once the data exchange began, since the cause says nothing was sent", () => {
    expect(
      rerunFailureLastRun(refusal("retain-files", false, {}), NOW, false, true),
    ).toMatchObject({ failureKind: "transport" });
  });

  test("says to run again where the folders have changed since", () => {
    const error = refusal("retain-files", false, {});
    const lastRun = rerunFailureLastRun(error, NOW, false, false);
    const shown = recordedRunFailure(
      record({ ...sftpFields(true, true), lastRun }),
      undefined,
      NOW,
      false,
    );
    expect(shown).toMatchObject({
      title: "Your partner handles the exchange files differently",
      message:
        `${error.message} You have since changed this exchange's folders, so ` +
        "run it again.",
      recovery: "retry",
    });
  });

  test("escapes a folder's name, which an invitation can set", () => {
    const error = refusal("retain-files", false, {});
    const lastRun = rerunFailureLastRun(error, NOW, false, false);
    const { message } = recordedRunFailure(
      record({ ...sftpFields(false, false, "/ex\u202echange"), lastRun }),
      undefined,
      NOW,
      false,
    ) ?? { message: "" };
    expect(message).toContain(
      "This exchange uses the folder /ex\\u202echange.",
    );
  });
});

describe("classifyManagedRunFailure: another run's files in the folder", () => {
  const refusal = (
    fields: Partial<
      Pick<OtherRunFilesAtEntryError, "fileNames" | "ignoredPastAgeMs">
    > = {},
  ) =>
    new OtherRunFilesAtEntryError(
      "the exchange directory must be empty; rerun with --sweep-exchange-files",
      {
        folders: ["/exchange"],
        fileNames: ["a-000001-9.json"],
        ignoredPastAgeMs: undefined,
        ...fields,
      },
    );
  const shown = (
    error: Error,
    over: Partial<ManagedExchangeRecord> = {},
  ): ManagedRunFailure =>
    classifyAgainstOneRecord(
      error,
      record({
        lastRun: rerunFailureLastRun(error, NOW, false, false),
        ...over,
      }),
      undefined,
      NOW,
      false,
    );

  const KEPT_STEP =
    "An earlier exchange kept some of these files, and they may be a record " +
    "of it. Agree with your partner on an empty folder that you both change " +
    "to, or have these files moved on the server once you both agree that " +
    "nobody needs them there. Then try again. If you changed from two folders " +
    "to one, your partner has to change too.";
  const marked = (keptFiles: boolean): OtherRunFilesAtEntryError => {
    const error = refusal();
    markFailureCause(error, {
      kind: "other-run-files-at-entry",
      ...(keptFiles ? { keptFiles: true as const } : {}),
    });
    return error;
  };

  test("over files an exchange kept, says neither to wait nor to delete", () => {
    const { message } = shown(marked(true));
    expect(message).toBe(
      "A file from another run is still in the folder /exchange on the " +
        `server: a-000001-9.json. ${KEPT_STEP}`,
    );
    expect(otherRunFilesCopy(marked(true))?.message).toBe(message);
  });

  test("over files none of which was kept, says to wait, then to delete", () => {
    const { message } = shown(marked(false));
    expect(message).toContain("so wait a minute, then try again.");
    expect(message).toContain("delete it on the server");
    expect(message).not.toContain("An earlier exchange kept");
  });

  test("states the one-off run's text, with no report block", () => {
    const error = refusal();
    expect(shown(error)).toEqual({
      kind: "other-run-files",
      title: "The run could not be completed",
      message: otherRunFilesCopy(error)?.message,
      recovery: "retry",
    });
  });

  test.each([
    [
      { fileNames: ["a-000001-9.json"] },
      ", and stops the same way if the file is still there.",
    ],
    [
      { fileNames: ["a-000001-9.json", "b-000001-9.json"] },
      ", and stops the same way if the files are still there.",
    ],
    [{ ignoredPastAgeMs: 3_600_000 }, "."],
  ])(
    "on a scheduled exchange, says what the next scheduled run does over %j",
    (fields, ending) => {
      const error = refusal(fields);
      const schedule = {
        anchor: "2026-01-06T14:00:00.000Z",
        intervalDays: 7,
        windowSeconds: 3600,
        nextWindow: "2026-07-21T14:00:00.000Z",
        consecutiveMisses: 0,
      };
      expect(shown(error, { schedule }).message).toBe(
        `${otherRunFilesCopy(error)?.message} The next scheduled run also ` +
          `tries again by itself${ending}`,
      );
    },
  );

  test("offers another run where the refusal states an age", () => {
    expect(shown(refusal({ ignoredPastAgeMs: 3_600_000 }))).toMatchObject({
      title: "The run could not be completed",
      recovery: "retry",
    });
  });

  test.each([
    ["took no stamp", undefined],
    ["holds an earlier run's failure", failed("auth")],
  ])("names the files where the record %s", (_name, lastRun) => {
    const failure = shown(refusal(), { lastRun });
    expect(failure.kind).toBe("other-run-files");
    expect(JSON.stringify(failure)).not.toContain("--sweep-exchange-files");
  });

  test.each([
    [undefined, {}, ""],
    [
      3_600_000,
      { filesIgnoredPastAgeMs: 3_600_000 },
      "A run ignores such files once they are more than 1 hour old. ",
    ],
  ])(
    "the next visit states the cause and the step where the age is %s, and the record names no file",
    (ignoredPastAgeMs, age, wait) => {
      const stored = record({
        lastRun: rerunFailureLastRun(
          refusal({ ignoredPastAgeMs }),
          NOW,
          false,
          false,
        ),
      });
      expect(stored.lastRun).toEqual({
        at: new Date(NOW).toISOString(),
        outcome: "failed",
        failureKind: "other-run-files",
        ...age,
      });
      expect(recordedRunFailure(stored, undefined, NOW, false)).toEqual({
        kind: "other-run-files",
        title: "The run could not be completed",
        message:
          "Files from another run were in the exchange folder on the " +
          `server, so this run stopped. ${wait}Run the exchange again from ` +
          "this page: if the files are still there, the run stops again, " +
          "names them, and says what to do.",
        recovery: "retry",
      });
      expect(recordedRunFailure(stored, undefined, NOW, true)).toBeUndefined();
    },
  );

  test("a stopped run records its cancel only past the entry check", () => {
    const kind = (dataExchangeStarted: boolean) =>
      rerunFailureLastRun(refusal(), NOW, true, dataExchangeStarted)
        ?.failureKind;
    expect([kind(false), kind(true)]).toEqual(["other-run-files", "cancelled"]);
  });
});

describe("classifyManagedRunFailure: a no-show read against standing desync evidence", () => {
  const importMarker: ManagedLocalState = {
    imported: { importedAt: "2026-07-13T00:00:00.000Z" },
  };

  test("a standing import marker frames the no-show as the restored state", () => {
    // The desync case the import marker exists to steer to re-invite: the restored
    // copy holds a secret the partnership moved past, so both rendezvous ids derive
    // from it and the dial answers peer-unavailable to the end of the budget,
    // raising a no-show every time. The marker survives the run (only a rotation
    // consumes it), so the freshest lastRun is itself a no-show, and the tier
    // derivation alone would wrongly answer "missed".
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({
        lastRun: { at: "2026-07-14T09:00:00.000Z", outcome: "missed" },
      }),
      importMarker,
      NOW,
      false,
    );
    expect(failure.kind).toBe("imported");
    expect(failure.recovery).toBe("reinvite");
    expect(managedRunReinvites(failure)).toBe(true);
    expect(failure.title).not.toMatch(/partner did not arrive/i);
  });

  test("a standing persist failure frames the no-show as the storage state", () => {
    // The other one-sided-desync signal, reaching the classification through the
    // record the host holds: this run's own missed stamp is best-effort, and the
    // host classifies against its pre-run record when the post-failure reload
    // rejects, so the storage kind can still be what the record says.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({ lastRun: failed("storage") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("storage");
    expect(failure.recovery).toBe("reinvite");
  });

  test("a standing unreadable custody entry leaves the no-show reading alone", () => {
    // The line the storage tier's outranking does not extend to: a reading that
    // failed rotated nothing, so it is no reason to think this device's secret is
    // no longer the partnership's, and framing an absent partner as a desync on
    // its evidence would point the operator at a re-invite for neither.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({ lastRun: failed("custody-unreadable") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
  });

  test("this run's own missed stamp does not erase the evidence it is read against", () => {
    // The sequence the host actually takes, with the run's own bookkeeping applied
    // through the real monotonic write: a standing persist failure, then this
    // run's no-show stamp, which REPLACES `lastRun` with an entry holding no
    // failureKind at all. Read from the reloaded record alone, the storage tier is
    // gone and the operator is told nothing on this device is at fault -- for the
    // one-sided desync that is precisely what produces a no-show every time.
    const atLaunch = record({ lastRun: failed("storage") });
    const afterRun = applyManagedExchangeLastRun(
      atLaunch,
      missedRun(Date.parse("2026-07-14T11:00:00.000Z")),
      Date.parse("2026-07-14T11:00:00.000Z"),
    );
    expect(afterRun.lastRun?.outcome).toBe("missed");
    expect(afterRun.lastRun?.failureKind).toBeUndefined();

    const failure = withCopy(
      classifyManagedRunFailure(
        new PartnerNoShowError("timed out waiting for the other party"),
        { atLaunch, afterRun },
        undefined,
        NOW,
        false,
      ),
    );
    expect(failure.kind).toBe("storage");
    expect(failure.recovery).toBe("reinvite");
    expect(managedRunReinvites(failure)).toBe(true);
    expect(failure.title).not.toMatch(/partner did not arrive/i);

    // Where the guarantee ends: it is the LIVE classification's. The stored record
    // a later visit reads holds the no-show alone, so the list line and the run
    // history name that rather than the persist failure standing behind it.
    expect(
      managedRunFailureFromRecord(afterRun, undefined, NOW),
    ).toBeUndefined();
  });

  test("a failed save a run has succeeded since leaves a plain no-show and no standing view", () => {
    const failedSaveAt = Date.parse("2026-07-14T09:00:00.000Z");
    const succeededAt = Date.parse("2026-07-14T10:00:00.000Z");
    const missedAt = Date.parse("2026-07-14T11:00:00.000Z");
    const atLaunch = applyManagedExchangeLastRun(
      applyManagedExchangeLastRun(
        record(),
        storageFailureRun(failedSaveAt),
        failedSaveAt,
      ),
      { at: new Date(succeededAt).toISOString(), outcome: "succeeded" },
      succeededAt,
    );
    expect(atLaunch.standingCondition).toEqual(NO_STANDING_CONDITION);
    const afterRun = applyManagedExchangeLastRun(
      atLaunch,
      missedRun(missedAt),
      missedAt,
    );

    const failure = classifyManagedRunFailure(
      new PartnerNoShowError("timed out waiting for the other party"),
      { atLaunch, afterRun },
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
    expect(failure.message).not.toMatch(/different secrets/);
    expect(managedRunReinvites(failure)).toBe(false);
    expect(
      managedStandingConditionView(afterRun, undefined, NOW),
    ).toBeUndefined();
  });

  test("a failed save an earlier version left beside a later success leaves a plain no-show beside the standing view", () => {
    const failedSaveAt = Date.parse("2026-07-14T09:00:00.000Z");
    const succeededAt = Date.parse("2026-07-14T10:00:00.000Z");
    const atLaunch = {
      ...applyManagedExchangeLastRun(
        applyManagedExchangeLastRun(
          record(),
          storageFailureRun(failedSaveAt),
          failedSaveAt,
        ),
        { at: new Date(succeededAt).toISOString(), outcome: "succeeded" },
        succeededAt,
      ),
      standingCondition: {
        since: new Date(failedSaveAt).toISOString(),
        kind: "storage" as const,
      },
    };

    const failure = classifyManagedRunFailure(
      new PartnerNoShowError("timed out waiting for the other party"),
      { atLaunch, afterRun: atLaunch },
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
    expect(managedRunReinvites(failure)).toBe(false);

    const view = managedStandingConditionView(atLaunch, undefined, NOW);
    expect(view?.message).toContain(RUN_SUCCEEDED_SINCE_SAME_SECRET);
    expect(view?.message).not.toMatch(/re-invite/i);
    expect(
      managedStandingConditionShown(MANAGED_RECOVERY_INITIAL, view, failure),
    ).toBe(true);
  });

  test("a handshake that failed closed after the success raises its own condition, confirmed first on a later no-show", () => {
    const failedSaveAt = Date.parse("2026-07-14T09:00:00.000Z");
    const succeededAt = Date.parse("2026-07-14T10:00:00.000Z");
    const authFailedAt = Date.parse("2026-07-14T10:30:00.000Z");
    const missedAt = Date.parse("2026-07-14T11:00:00.000Z");
    const atLaunch = applyManagedExchangeLastRun(
      applyManagedExchangeLastRun(
        applyManagedExchangeLastRun(
          record(),
          storageFailureRun(failedSaveAt),
          failedSaveAt,
        ),
        { at: new Date(succeededAt).toISOString(), outcome: "succeeded" },
        succeededAt,
      ),
      {
        at: new Date(authFailedAt).toISOString(),
        outcome: "failed",
        failureKind: "auth",
      },
      authFailedAt,
    );
    expect(atLaunch.standingCondition).toEqual({
      since: new Date(authFailedAt).toISOString(),
      kind: "auth",
    });
    expect(managedRunFailureFromRecord(atLaunch, undefined, NOW)?.kind).toBe(
      "unexplained",
    );
    const afterRun = applyManagedExchangeLastRun(
      atLaunch,
      missedRun(missedAt),
      missedAt,
    );

    const failure = classifyManagedRunFailure(
      new PartnerNoShowError("timed out waiting for the other party"),
      { atLaunch, afterRun },
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
    expect(managedRunReinvites(failure)).toBe(false);

    const view = managedStandingConditionView(afterRun, undefined, NOW);
    expect(view?.tier).toBe("unexplained");
    expect(view?.clearance).toBe("confirmation");
    expect(view?.message).not.toContain(RUN_SUCCEEDED_SINCE_SAME_SECRET);
  });

  test("a handshake that failed closed before the success keeps the re-invite on a later no-show", () => {
    const failedSaveAt = Date.parse("2026-07-14T09:00:00.000Z");
    const authFailedAt = Date.parse("2026-07-14T09:30:00.000Z");
    const succeededAt = Date.parse("2026-07-14T10:00:00.000Z");
    const missedAt = Date.parse("2026-07-14T11:00:00.000Z");
    const atLaunch = applyManagedExchangeLastRun(
      applyManagedExchangeLastRun(
        applyManagedExchangeLastRun(
          record(),
          storageFailureRun(failedSaveAt),
          failedSaveAt,
        ),
        {
          at: new Date(authFailedAt).toISOString(),
          outcome: "failed",
          failureKind: "auth",
        },
        authFailedAt,
      ),
      { at: new Date(succeededAt).toISOString(), outcome: "succeeded" },
      succeededAt,
    );
    expect(atLaunch.standingCondition.kind).toBe("storage");
    const afterRun = applyManagedExchangeLastRun(
      atLaunch,
      missedRun(missedAt),
      missedAt,
    );

    const failure = classifyManagedRunFailure(
      new PartnerNoShowError("timed out waiting for the other party"),
      { atLaunch, afterRun },
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("storage");
    expect(managedRunReinvites(failure)).toBe(true);

    const view = managedStandingConditionView(afterRun, undefined, NOW);
    expect(view?.message).not.toContain(RUN_SUCCEEDED_SINCE_SAME_SECRET);
    expect(view?.message).toMatch(/Re-invite your partner to reconnect\./);
    expect(view?.reinvite).toBeUndefined();
  });

  describe("a live failed save on a run whose partner saved first", () => {
    const persistFailedAt = Date.parse("2026-07-14T10:00:00.000Z");
    const afterRun = applyManagedExchangeLastRun(
      record({ side: "inviter" }),
      storageFailureRun(persistFailedAt),
      persistFailedAt,
    );
    const classify = (nextRunHeals: boolean) =>
      classifyManagedRunFailure(
        new RotationPersistError(
          persistFailedAt,
          new Error("the write failed"),
          nextRunHeals,
        ),
        { atLaunch: record({ side: "inviter" }), afterRun },
        undefined,
        NOW,
        false,
      );

    test("names the next run where the partner handshook under its previous secret", () => {
      const failure = classify(true);
      expect(failure.kind).toBe("storage");
      expect(failure.message).toBe(
        "A run could not save its new secret on this device. Your " +
          "partner saved the new secret and kept the one that run used, so " +
          "the next run can still reach them. If runs keep missing your " +
          "partner or stopping, re-invite your partner.",
      );
      expect(failure.recovery).toBe("reinvite");
      expect(failure.reinvite).toBe("if-runs-keep-failing");
    });

    test("says the next run may reach the partner otherwise, and at the next visit", () => {
      const failure = classify(false);
      expect(failure.kind).toBe("storage");
      expect(failure.message).toBe(
        "A run could not save its new secret on this device. Your " +
          "partner may still have the secret that run used, so the next run " +
          "may still reach them. If runs keep missing your partner or " +
          "stopping, re-invite your partner.",
      );
      expect(failure.recovery).toBe("reinvite");
      expect(failure.reinvite).toBe("if-runs-keep-failing");
      expect(managedRunFailureFromRecord(afterRun, undefined, NOW)).toEqual(
        failure,
      );
    });

    test.each([
      [undefined, "may still reach them"],
      [true, "can still reach them"],
    ] as const)(
      "tells an acceptor to ask for the re-invite where the entry's mark is %s",
      (nextRunHeals, reaches) => {
        const failure = managedRunFailureFromRecord(
          applyManagedExchangeLastRun(
            record({ side: "acceptor" }),
            storageFailureRun(persistFailedAt, nextRunHeals),
            persistFailedAt,
          ),
          undefined,
          NOW,
        );
        expect(failure?.message).toContain(
          `the next run ${reaches}. If runs keep missing your partner or ` +
            "stopping, ask your partner to re-invite you.",
        );
        expect(failure?.reinvite).toBe("if-runs-keep-failing");
      },
    );

    test("reads the next run off the record where the failed save's entry is marked", () => {
      const markedAfterRun = applyManagedExchangeLastRun(
        record({ side: "inviter" }),
        storageFailureRun(persistFailedAt, true),
        persistFailedAt,
      );
      expect(
        managedRunFailureFromRecord(markedAfterRun, undefined, NOW),
      ).toEqual(classify(true));
    });
  });

  test("a second run in one visit reads the evidence the first run left", () => {
    // Two runs in one mounted visit, each run's bookkeeping applied through the
    // real monotonic write. Nothing stands at the mount, so the first run's own
    // persist failure is the whole of the standing evidence the second run's
    // no-show is read against -- and the second run's stamp erases it as it goes.
    const persistFailedAt = Date.parse("2026-07-14T10:00:00.000Z");
    const atMount = record();
    const afterPersistFailure = applyManagedExchangeLastRun(
      atMount,
      storageFailureRun(persistFailedAt),
      persistFailedAt,
    );
    const afterNoShow = applyManagedExchangeLastRun(
      afterPersistFailure,
      missedRun(Date.parse("2026-07-14T11:00:00.000Z")),
      Date.parse("2026-07-14T11:00:00.000Z"),
    );

    const firstRun = classifyManagedRunFailure(
      new RotationPersistError(persistFailedAt, new Error("the write failed")),
      { atLaunch: atMount, afterRun: afterPersistFailure },
      undefined,
      NOW,
      false,
    );
    expect(firstRun.kind).toBe("storage");

    const secondRun = classifyManagedRunFailure(
      new PartnerNoShowError("timed out waiting for the other party"),
      { atLaunch: afterPersistFailure, afterRun: afterNoShow },
      undefined,
      NOW,
      false,
    );
    expect(secondRun.kind).toBe("storage");
    expect(secondRun.recovery).toBe("reinvite");

    // Which reading the at-launch record has to be: the mount's copy predates the
    // first run's failure, so a no-show read against it tells the operator nothing
    // on this device is at fault.
    const readAgainstTheMount = classifyManagedRunFailure(
      new PartnerNoShowError("timed out waiting for the other party"),
      { atLaunch: atMount, afterRun: afterNoShow },
      undefined,
      NOW,
      false,
    );
    expect(readAgainstTheMount.kind).toBe("missed");
  });

  test("a lapsed bound frames the no-show as the expiry state, naming the lapse", () => {
    // A bound that lapses during the wait: running again cannot succeed, so the
    // no-show's "run it again when they are ready" would be the wrong instruction.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({ expires: "2026-07-01T00:00:00.000Z" }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("expired");
    expect(failure.recovery).toBe("reinvite");
    expect(failure.message).toMatch(/2026/);
  });

  test("a standing auth failure does not escalate a no-show to the attack framing", () => {
    // The exclusion the tiering rests on: no handshake ran, so nothing failed
    // closed, and a no-show is not the evidence the out-of-band confirmation is
    // reserved for. Only the Tier-1 re-invite states outrank the no-show reading.
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({ lastRun: failed("auth") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
    expect(failure.recovery).toBe("none");
    expect(failure.message).not.toMatch(/attack|tamper|impersonat/i);
  });

  test("a no-show with nothing standing keeps the benign state", () => {
    // The evidence has to be the record's own: a clean record is treated as the
    // no-show, so the desync framings above are never the default reading of an
    // absent partner.
    for (const lastRun of [
      undefined,
      { at: "2026-07-14T09:00:00.000Z", outcome: "missed" } as const,
      { at: "2026-07-14T09:00:00.000Z", outcome: "succeeded" } as const,
      failed("transport"),
      failed("cancelled"),
    ]) {
      const failure = classifyAgainstOneRecord(
        new PartnerNoShowError("timed out waiting for the other party"),
        record(lastRun === undefined ? {} : { lastRun }),
        undefined,
        NOW,
        false,
      );
      expect(failure.kind).toBe("missed");
    }
  });
});

describe("classifyManagedRunFailure: the recorded tiers from the record's bookkeeping", () => {
  test("a recorded storage failure is the Tier-1 storage state with re-invite", () => {
    const failure = classifyAgainstOneRecord(
      new Error("handshake failed"),
      record({ lastRun: failed("storage") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("storage");
    expect(failure.recovery).toBe("reinvite");
    expect(failure.message).toMatch(/re-invite your partner/i);
    expect(failure.message).not.toMatch(/attack|tamper|impersonat/i);
  });

  test("a recorded unreadable custody entry is its own state, not the storage one", () => {
    // The attended path: this run's own refusal, classified against the record the
    // critical section stamped for it. What it must NOT reach is the storage
    // tier, whose copy reports a rotation that did not save and whose recovery is
    // a re-invite -- neither true of a run that refused before the handshake.
    const failure = classifyAgainstOneRecord(
      new ManagedExchangeNotRunnableError("abc", new Error("invalid")),
      record({ lastRun: failed("custody-unreadable") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("custody-unreadable");
    expect(failure.recovery).not.toBe("reinvite");
    expect(managedRunReinvites(failure)).toBe(false);
    expect(managedRunRetryable(failure)).toBe(false);
    // The copy is about this browser's own stored copy, and says nothing about a
    // secret that did not save or about re-inviting.
    expect(failure.message).toMatch(/stored copy/i);
    expect(failure.message).toMatch(/nothing left this device/i);
    expect(failure.message).not.toMatch(/re-invite|different secrets|save/i);
    expect(failure.message).not.toMatch(/attack|tamper|desync|impersonat/i);
  });

  test("a recorded auth failure with an import marker is the benign imported state", () => {
    const local: ManagedLocalState = {
      imported: { importedAt: "2026-07-13T00:00:00.000Z" },
    };
    const failure = classifyAgainstOneRecord(
      new Error("handshake failed"),
      record({ lastRun: failed("auth") }),
      local,
      NOW,
      false,
    );
    expect(failure.kind).toBe("imported");
    expect(failure.recovery).toBe("reinvite");
    expect(failure.message).toMatch(/re-invite your partner/i);
    expect(failure.message).not.toMatch(/attack|tamper|impersonat/i);
  });

  test("a recorded auth failure with no explanation is the unexplained confirmation state", () => {
    const failure = classifyAgainstOneRecord(
      new Error("handshake failed"),
      record({ lastRun: failed("auth") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("unexplained");
    expect(failure.recovery).toBe("confirm");
    // The lead directs to the out-of-band confirmation, not a bare re-invite.
    expect(failure.message).toMatch(/confirm with them/i);
    expect(failure.message).toMatch(/before you re-invite/i);
  });

  test("a transport drop is the retryable transport state, never attack framing", () => {
    const failure = classifyAgainstOneRecord(
      new Error("data channel dropped"),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("transport");
    expect(failure.recovery).toBe("retry");
    expect(failure.message).not.toMatch(/attack|tamper|desync/i);
    expect(failure.message).not.toContain(DEFAULT_RELAY_SWITCH_LABEL);
  });

  test("a connection that did not open with this site's relay switched off names the switch in the state's own copy, not the report", () => {
    const peer = {};
    recordRelaysLeftOut(peer, [], true);
    const error = withPeerRelaysLeftOut(
      peer,
      Object.assign(new Error("Negotiation of connection failed."), {
        type: "webrtc",
      }),
    );
    const failure = classifyAgainstOneRecord(
      error,
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("transport");
    const step =
      "A network may have blocked a direct connection. " +
      savedRelayStep("site-relay-off");
    expect(failure.message.endsWith(` ${step}`)).toBe(true);
    expect(failure.message.split(step)).toHaveLength(2);
    expect(failure.reportedCause).toBe("Negotiation of connection failed.");
  });
});

describe("classifyManagedRunFailure: no direct connection between the two networks", () => {
  const unopened = (
    switchedOff: boolean,
    relay?: NoDirectConnectionRelay,
  ): Error => {
    const peer = {};
    recordRelaysLeftOut(peer, [], switchedOff);
    const error = withPeerRelaysLeftOut(
      peer,
      Object.assign(new Error("connection open timed out"), { type: "webrtc" }),
    );
    return relay === undefined
      ? error
      : markFailureCause(error, { kind: "no-direct-connection", relay });
  };
  /** The record as the run of `error` leaves it. */
  const after = (error: Error): ManagedExchangeRecord =>
    record({ lastRun: rerunFailureLastRun(error, NOW, false, false) });
  const shown = (
    error: Error,
    stored = after(error),
    dataExchangeStarted = false,
  ): ManagedRunFailure =>
    classifyAgainstOneRecord(
      error,
      stored,
      undefined,
      NOW,
      dataExchangeStarted,
    );
  const relays = NO_DIRECT_CONNECTION_RELAYS.flatMap((relay) =>
    [true, false].map((switchedOff) => ({ relay, switchedOff })),
  );

  test.each(relays)(
    "states what happened, then this page's step, with relay $relay and this site's switched off $switchedOff",
    ({ relay, switchedOff }) => {
      const cause = { kind: "no-direct-connection", relay } as const;
      const error = unopened(switchedOff, relay);
      const expected: ManagedRunFailure = {
        kind: "no-direct-connection",
        title: NO_DIRECT_CONNECTION_TITLE,
        message:
          `${failureCauseSentence(cause)} ` +
          savedRelayStep(switchedOff ? "site-relay-off" : relay),
        recovery: "retry",
        reportedCause: "connection open timed out",
      };
      expect(shown(error)).toEqual(expected);
      // The stamp of this run was not saved, and an earlier run's stands.
      expect(shown(error, record({ lastRun: failed("transport") }))).toEqual(
        expected,
      );
    },
  );

  test.each([...relays, { relay: undefined, switchedOff: true }])(
    "a later visit shows the run's own alert, with relay $relay and this site's switched off $switchedOff",
    ({ relay, switchedOff }) => {
      const error = unopened(switchedOff, relay);
      const { reportedCause, ...alert } = shown(error);
      expect(reportedCause).toBeDefined();
      const stored = after(error);
      expect(recordedRunFailure(stored, undefined, NOW, false)).toEqual(alert);
      expect(recordedRunFailure(stored, undefined, NOW, true)).toBeUndefined();
    },
  );

  test("a transport failure with no relay left off is left to the history", () => {
    const stored = after(unopened(false));
    expect(stored.lastRun).not.toHaveProperty("defaultRelayOff");
    expect(recordedRunFailure(stored, undefined, NOW, false)).toBeUndefined();
  });

  test("a run that failed another way does not take an earlier run's cause", () => {
    const failure = shown(
      new Error("data channel dropped"),
      after(unopened(true, "none")),
      true,
    );
    expect(failure.kind).toBe("transport");
    expect(failure.message).not.toContain("Connection settings");
  });
});

describe("classifyManagedRunFailure: the derived benign tiers take this run's boundary", () => {
  // Each tier below is derived from a stored kind whose copy attests what THIS run
  // disclosed, licensed only for the run that wrote it -- but a failed run's
  // bookkeeping write is best-effort, and the host classifies against its pre-run
  // record when the post-failure reload rejects, so an earlier stamp can still be
  // standing for a mid-exchange failure. Both directions are driven per tier: before
  // the boundary the tier and its copy stand, past it the generic copy does.

  test("a stored unreadable custody entry gives way past the boundary", () => {
    // The tier whose copy attests non-disclosure most explicitly -- it names the
    // partner as not contacted -- so a stale stamp read past the boundary would
    // have the surface vouch for a run that connected.
    const stamped = record({ lastRun: failed("custody-unreadable") });
    const before = classifyAgainstOneRecord(
      new Error("data channel dropped"),
      stamped,
      undefined,
      NOW,
      false,
    );
    expect(before.kind).toBe("custody-unreadable");
    expect(before.message).toMatch(/nothing left this device/i);

    // Both routes to the tier: this run's own custody refusal, which the error-read
    // guard already declines past the boundary, and the tier derived from the
    // standing stamp under a plain mid-exchange failure.
    for (const error of [
      new ManagedExchangeNotRunnableError("abc", new Error("invalid")),
      new Error("data channel dropped"),
    ]) {
      const failure = classifyAgainstOneRecord(
        error,
        stamped,
        undefined,
        NOW,
        true,
      );
      expect(failure.kind).toBe("transport");
      expect(failure.message).not.toMatch(/nothing left this device/i);
      expect(failure.message).not.toMatch(/partner was not contacted/i);
    }
  });

  test("a stored linkage shortfall gives way past the boundary", () => {
    const stamped = record({ lastRun: failed("terms-shortfall") });
    const before = classifyAgainstOneRecord(
      new Error("data channel dropped"),
      stamped,
      undefined,
      NOW,
      false,
    );
    expect(before.kind).toBe("terms-shortfall");
    expect(before.message).toMatch(/nothing left this device/i);

    for (const error of [
      new LinkageTermsUnsatisfiableError("refused at the run boundary"),
      new Error("data channel dropped"),
    ]) {
      const failure = classifyAgainstOneRecord(
        error,
        stamped,
        undefined,
        NOW,
        true,
      );
      expect(failure.kind).toBe("transport");
      expect(failure.message).not.toMatch(/nothing left this device/i);
    }
  });

  test("the tiers claiming nothing about this run's disclosure keep their reading", () => {
    // The gate is scoped to the attestation rather than applied to every derived
    // tier: a persist failure names a rotation that did not save, a restore names a
    // secret the partnership may have moved past, and both recover by re-invite
    // whichever side of the boundary this run failed on. Gating them would replace
    // that recovery with a retry the desync does not have, and would put the
    // unexplained tier's confirmation out of reach of the failure that needs it.
    const restored: ManagedLocalState = {
      imported: { importedAt: "2026-07-13T00:00:00.000Z" },
    };
    const ungated: Array<
      [
        ManagedExchangeRecord,
        ManagedLocalState | undefined,
        ManagedRunFailure["kind"],
      ]
    > = [
      [record({ lastRun: failed("storage") }), undefined, "storage"],
      [record({ lastRun: failed("auth") }), restored, "imported"],
      [
        record({
          expires: "2026-07-01T00:00:00.000Z",
          lastRun: failed("auth"),
        }),
        undefined,
        "expired",
      ],
      [record({ lastRun: failed("input") }), undefined, "input"],
      [record({ lastRun: failed("auth") }), undefined, "unexplained"],
    ];
    for (const [stamped, sibling, kind] of ungated)
      expect(
        classifyAgainstOneRecord(
          new Error("data channel dropped"),
          stamped,
          sibling,
          NOW,
          true,
        ).kind,
      ).toBe(kind);
  });
});

describe("managedRunFailureFromRecord: the next-visit tier (no live launch)", () => {
  const failedSaveAt = "2026-07-14T09:00:00.000Z";
  const standingSave = {
    standingCondition: { since: failedSaveAt, kind: "storage" as const },
  };
  test.each([
    ["a failed save", record({ lastRun: failed("storage") })],
    [
      "a failed save the next run can heal",
      record({ lastRun: { ...failed("storage"), nextRunHeals: true } }),
    ],
    [
      "a failed handshake beside a failed save with no success between",
      record({
        ...standingSave,
        lastRun: { ...failed("auth"), at: "2026-07-14T10:00:00.000Z" },
      }),
    ],
    [
      "a no-show beside a failed save",
      record({
        ...standingSave,
        lastRun: { at: "2026-07-14T10:00:00.000Z", outcome: "missed" },
      }),
    ],
  ])(
    "%s says the save failed, under the re-invite group's title",
    (_state, stored) => {
      const failure = managedRunFailureFromRecord(stored, undefined, NOW);
      expect(failure?.kind).toBe("storage");
      expect(failure?.title).toBe("This exchange may need a fresh invitation");
      expect(failure?.message).toMatch(/could not save its new secret/);
    },
  );

  test("a stored auth failure shows the unexplained tier at the next visit", () => {
    const failure = managedRunFailureFromRecord(
      record({ lastRun: failed("auth") }),
      undefined,
      NOW,
    );
    expect(failure?.kind).toBe("unexplained");
  });

  test("a stored terms shortfall shows its own tier, not the input re-pick", () => {
    // The case the split exists for: nobody was present when the unattended run
    // was refused, so the record alone decides what the next visit is told. The
    // remedy it names is a conforming file or re-agreed terms -- never a retry,
    // and never the file picker the input tier offers, which refuses identically.
    const failure = withCopy(
      managedRunFailureFromRecord(
        record({ lastRun: failed("terms-shortfall") }),
        undefined,
        NOW,
      ),
    );
    expect(failure.kind).toBe("terms-shortfall");
    expect(failure.recovery).toBe("none");
    expect(managedRunRetryable(failure)).toBe(false);
    expect(managedRunReinvites(failure)).toBe(false);
    expect(failure.message).toMatch(/every agreed linkage key/);
    expect(failure.message).toMatch(/Use a file that can/);
    // Benign, exactly as the consent tier is: no desync or attack framing.
    expect(failure.message).not.toMatch(/attack|tamper|desync|impersonat/i);
  });

  test("a record written before the kind existed is still treated as the input tier", () => {
    // A shortfall an earlier build recorded as "input" keeps loading and reading
    // through the generic input state, whose copy covers the column case too.
    const failure = managedRunFailureFromRecord(
      record({ lastRun: failed("input") }),
      undefined,
      NOW,
    );
    expect(failure?.kind).toBe("input");
    expect(failure?.recovery).toBe("none");
  });

  test("a stored storage failure shows the storage tier at the next visit", () => {
    const failure = withCopy(
      managedRunFailureFromRecord(
        record({ lastRun: failed("storage") }),
        undefined,
        NOW,
      ),
    );
    expect(failure.kind).toBe("storage");
    expect(failure.recovery).toBe("reinvite");
    expect(failure.message).toMatch(/could not save its new secret/);
  });

  test("a stored unreadable custody entry shows its own tier at the next visit", () => {
    // The unattended path: nothing classified a live error, so the record's own
    // stamp is the whole evidence -- and it must be treated as the unreadable-record
    // state rather than as the persist failure whose copy and re-invite recovery
    // fit only a rotation that did not save.
    const failure = withCopy(
      managedRunFailureFromRecord(
        record({ lastRun: failed("custody-unreadable") }),
        undefined,
        NOW,
      ),
    );
    expect(failure.kind).toBe("custody-unreadable");
    expect(failure.recovery).not.toBe("reinvite");
    expect(failure.message).not.toMatch(/could not save its new secret/);
  });

  test("a lapsed record shows the expiry tier naming the real lapsed instant", () => {
    const failure = withCopy(
      managedRunFailureFromRecord(
        record({
          expires: "2026-07-01T00:00:00.000Z",
          lastRun: failed("auth"),
        }),
        undefined,
        NOW,
      ),
    );
    expect(failure.kind).toBe("expired");
    expect(failure.message).toMatch(/2026/);
  });

  test("a never-run or succeeded record shows no failure", () => {
    expect(
      managedRunFailureFromRecord(record(), undefined, NOW),
    ).toBeUndefined();
    expect(
      managedRunFailureFromRecord(
        record({
          lastRun: { at: "2026-07-14T09:00:00.000Z", outcome: "succeeded" },
        }),
        undefined,
        NOW,
      ),
    ).toBeUndefined();
  });

  test("a missed window is informational, not a launch failure", () => {
    // The next-visit read of a recorded no-show is a status line rather than a
    // launch failure state, so it names the no-show without claiming anything
    // about what a later failure disclosed (its wording is pinned in
    // savedExchangesModel.test.ts and managedDetailModel.test.ts).
    expect(
      managedRunFailureFromRecord(
        record({
          lastRun: { at: "2026-07-14T09:00:00.000Z", outcome: "missed" },
        }),
        undefined,
        NOW,
      ),
    ).toBeUndefined();
  });
});

describe("managedRunRetryable and managedRunReinvites", () => {
  test("transport is retryable in place; the re-invite tiers are not", () => {
    expect(
      managedRunRetryable(
        classifyAgainstOneRecord(
          new Error("drop"),
          record({ lastRun: failed("transport") }),
          undefined,
          NOW,
          false,
        ),
      ),
    ).toBe(true);
    expect(
      managedRunRetryable(
        classifyAgainstOneRecord(
          new ManagedExchangeExpiredError("2026-07-01T00:00:00.000Z"),
          record(),
          undefined,
          NOW,
          false,
        ),
      ),
    ).toBe(false);
  });

  test("the storage and imported tiers re-invite; the unexplained tier does not (it gates first)", () => {
    expect(
      managedRunReinvites(
        classifyAgainstOneRecord(
          new Error("x"),
          record({ lastRun: failed("storage") }),
          undefined,
          NOW,
          false,
        ),
      ),
    ).toBe(true);
    expect(
      managedRunReinvites(
        classifyAgainstOneRecord(
          new Error("x"),
          record({ lastRun: failed("auth") }),
          undefined,
          NOW,
          false,
        ),
      ),
    ).toBe(false);
  });
});

describe("managedReinviteRecoveryCopy", () => {
  const prose = (side: ManagedExchangeRecord["side"]) =>
    managedReinviteRecoveryCopy(record({ side })).body.join(" ");

  test("the acceptor is told the opened invitation is offered to this exchange, with nothing to remove", () => {
    const copy = managedReinviteRecoveryCopy(record({ side: "acceptor" }));
    expect(copy.lead).toMatch(/ask your partner/i);
    expect(copy.body.join(" ")).toContain(
      "open its link in this browser. Where its terms match this " +
        "exchange's, the page offers to use it for this exchange",
    );
    expect(copy.body.join(" ")).not.toMatch(/second|remove/i);
  });

  test("the inviter is told the fresh invitation names this exchange's coordination server", () => {
    const body = prose("inviter");
    expect(body).toContain(
      "This keeps your agreed terms and replaces the secret. The fresh " +
        "invitation names this exchange's coordination server.",
    );
    expect(body).not.toMatch(/only replaces/i);
  });

  test("only the party that re-invites is told its runs stop until the partner accepts", () => {
    expect(prose("inviter")).toContain(REINVITE_STOPS_RUNS_TEXT);
    expect(prose("acceptor")).not.toContain(REINVITE_STOPS_RUNS_TEXT);
  });

  test("the inviter's recovery gains no remove instruction", () => {
    // Re-minting rotates the record in place, so the inviter has nothing to clean up
    // and must not be told to remove the exchange it just recovered.
    const copy = managedReinviteRecoveryCopy(record({ side: "inviter" }));
    expect(copy.lead).toMatch(/re-invite your partner/i);
    expect(copy.body.join(" ")).not.toMatch(/delete|remove/i);
    expect(copy.body.join(" ")).not.toMatch(/second/i);
  });

  test.each([
    ["acceptor", "If runs keep failing, ask your partner to re-invite you."],
    ["inviter", "If runs keep failing, re-invite your partner."],
  ] as const)(
    "for an alert naming the next run, the %s's lead names the re-invite for runs that keep failing",
    (side, lead) => {
      const now = managedReinviteRecoveryCopy(record({ side }));
      const later = managedReinviteRecoveryCopy(
        record({ side }),
        "if-runs-keep-failing",
      );
      expect(later.lead).toBe(lead);
      expect(later.body).toEqual(now.body);
    },
  );

  test("the guidance is keyed off the record's own side, not its run history", () => {
    // Same record in every other respect: only `side` decides which recovery reads.
    expect(prose("acceptor")).not.toBe(prose("inviter"));
    expect(
      managedReinviteRecoveryCopy(
        record({ side: "acceptor", lastRun: failed("auth") }),
      ),
    ).toEqual(managedReinviteRecoveryCopy(record({ side: "acceptor" })));
    expect(
      managedReinviteRecoveryCopy(
        record({ side: "inviter", lastRun: failed("storage") }),
      ),
    ).toEqual(managedReinviteRecoveryCopy(record({ side: "inviter" })));
  });

  test("neither side's copy claims a duplicate is handled automatically", () => {
    // Nothing detects, merges, or retires a superseded record: the copy must not
    // imply otherwise, and must not be treated as a block on saving the second one.
    for (const side of ["acceptor", "inviter"] as const)
      expect(prose(side)).not.toMatch(
        /automatic|merge[sd]? (them|the two)|for you\b|cannot save/i,
      );
  });
});

describe("the launch error a classified state shows", () => {
  // What the operator is shown follows from one table, and what it holds is a
  // decision per state: the transport state, whose copy accounts for nothing,
  // shows the error under the label attributing it to the exchange,
  // the partner's terms refusal shows the terms that differ and
  // the refusal of the partner's data shows what was refused under that label,
  // and every other state whose copy states the cause itself shows none of it.

  /** Every state the surface classifies into, and where its launch error
   * reaches the operator. Exhaustive by its type, so a kind added to the model
   * does not typecheck until it is decided here, and a kind whose placement
   * moves without a decision reddens the assertion below. */
  const CAUSE_PLACEMENT: Record<
    ManagedRunFailure["kind"],
    ManagedRunCausePlacement
  > = {
    transport: "attributed",
    "partner-refused-terms": "attributed",
    "partner-protocol-refusal": "attributed",
    "partner-data-unusable": "attributed",
    "custody-unreadable": "withheld",
    expired: "withheld",
    input: "withheld",
    "terms-shortfall": "withheld",
    "matching-column-blank": "withheld",
    "too-large": "withheld",
    "relay-registration": "withheld",
    "saved-address-refused": "withheld",
    "partner-file-too-old": "withheld",
    "earlier-attempt-file": "withheld",
    "file-handling-mismatch": "withheld",
    "other-run-files": "withheld",
    "no-direct-connection": "attributed",
    "sftp-connections-refused": "withheld",
    "sftp-sessions-cut-off": "withheld",
    "sftp-server-sent-too-much": "withheld",
    "sftp-server-key-changed": "withheld",
    "role-taken": "withheld",
    "partner-connection-closed": "withheld",
    "sftp-sign-in": "withheld",
    "sftp-sign-in-key-unusable": "withheld",
    "sftp-sign-in-missing": "withheld",
    "message-write-unconfirmed": "attributed",
    "shared-name": "attributed",
    "partner-set-too-large": "withheld",
    "partner-refused-set": "withheld",
    "partner-refused-certificate": "withheld",
    "partner-channel-not-reliable": "withheld",
    "refused-partner-certificate": "withheld",
    "partner-stopped-signing": "withheld",
    "signing-identity-missing": "withheld",
    "turn-provider-credential": "withheld",
    "partner-storage": "withheld",
    "terms-change": "withheld",
    "already-running": "withheld",
    stopped: "withheld",
    "stopped-while-exchanging": "withheld",
    missed: "withheld",
    storage: "withheld",
    "partial-rotation": "withheld",
    imported: "withheld",
    unexplained: "withheld",
    "partner-stopped-responding": "withheld",
    "partner-stop-at-matching-start": "withheld",
    "shard-stalled": "withheld",
  };

  /** The text a withholding state's error is written with: a phrase no copy
   * holds, so finding it anywhere in the failure is the error having reached a
   * sink. */
  const WITHHELD_TEXT = "the entry lists 4 offending rows";

  test("the model applies each state's own decision", () => {
    const kinds = Object.keys(CAUSE_PLACEMENT) as Array<
      ManagedRunFailure["kind"]
    >;
    for (const kind of kinds)
      expect([kind, managedRunCausePlacement(kind)]).toEqual([
        kind,
        CAUSE_PLACEMENT[kind],
      ]);
  });

  test("the transport state shows the error the run reported", () => {
    const failure = classifyAgainstOneRecord(
      new Error("the data channel closed"),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("transport");
    expect(failure.reportedCause).toContain("the data channel closed");
    // Beside the copy and never inside it: the state's own sentence stays this
    // application's words, which is what the block's label attributes apart.
    expect(failure.message).not.toContain("the data channel closed");
  });

  test("a failed-closed handshake withholds its own message", () => {
    // Non-oracular by design, exactly as the seats withhold the untagged
    // security arm's (docs/notes/reported-failure-cause.md).
    expect(managedRunCausePlacement("unexplained")).toBe("withheld");
    const failure = classifyAgainstOneRecord(
      new Error("key confirmation mismatch at step 3"),
      record({ lastRun: failed("auth") }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("unexplained");
    expect(failure.reportedCause).toBeUndefined();
  });

  test("the states whose own copy states the cause show no error", () => {
    // The states are reached over the classification's own routes rather than
    // asserted one by one off the table: a route attaching a cause of its own,
    // past the single site, fails here. Both sinks are checked, since the
    // placement decides between them and withholding is neither.
    const errors: Array<[unknown, ManagedExchangeRecord]> = [
      [
        new ManagedInputError({
          reason: "acquire",
          cause: new Error(WITHHELD_TEXT),
        }),
        record(),
      ],
      [new PartnerNoShowError(WITHHELD_TEXT), record()],
      [new ManagedExchangeLockUnavailableError(WITHHELD_TEXT), record()],
      [new Error(WITHHELD_TEXT), record({ lastRun: failed("storage") })],
      [new Error(WITHHELD_TEXT), record({ lastRun: failed("auth") })],
    ];
    for (const [error, stored] of errors) {
      const failure = classifyAgainstOneRecord(
        error,
        stored,
        undefined,
        NOW,
        false,
      );
      expect([
        failure.kind,
        failure.reportedCause,
        failure.message.includes(WITHHELD_TEXT),
      ]).toEqual([failure.kind, undefined, false]);
    }
  });

  test("a next-visit read has no launch error to report", () => {
    const failure = withCopy(
      managedRunFailureFromRecord(
        record({ lastRun: failed("transport") }),
        undefined,
        NOW,
      ),
    );
    expect(failure.reportedCause).toBeUndefined();
  });

  test("the error a state shows is escaped for display", () => {
    const attributed = classifyAgainstOneRecord(
      new Error("channel closed \u001b[2J"),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    expect(attributed.reportedCause).toContain("channel closed");
    // Escaped once at this boundary, so the sequence that would drive a
    // terminal reaches the operator as text.
    expect(attributed.reportedCause).not.toContain("\u001b");
  });

  test("an error with nothing to show leaves the copy alone", () => {
    const base = classifyAgainstOneRecord(
      new Error("dropped"),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    const bare = { ...base };
    delete bare.reportedCause;
    // No label promising an account the state has none of.
    expect(withShownCause(bare, new Error("   "), "attributed")).toEqual(bare);
    expect(withShownCause(bare, "not an error", "attributed")).toEqual(bare);
  });

  test.each([
    [
      "inviter",
      "Change the Coordination server under Connection settings and send " +
        "your partner a new invitation.",
    ],
    [
      "acceptor",
      "Ask your partner for a new invitation that uses another " +
        "coordination server.",
    ],
  ] as const)(
    "a refused coordination key names the step of the %s's side",
    (side, step) => {
      const cause = { kind: "coordination-key-refused" } as const;
      const failure = classifyAgainstOneRecord(
        markFailureCause(
          new ConnectionError(failureCauseSentence(cause), "usage"),
          cause,
        ),
        record({ side, lastRun: failed("transport") }),
        undefined,
        NOW,
        false,
      );
      expect(failure.reportedCause).toBe(
        `${failureCauseSentence(cause)} ${step}`,
      );
    },
  );

  test("a kind the table does not hold shows nothing", () => {
    // A placement reaching this function outside the two literals -- an
    // unmapped kind at runtime, past what the type checker can rule out --
    // fails closed rather than falling into the attributed block.
    const base = classifyAgainstOneRecord(
      new Error("dropped"),
      record({ lastRun: failed("transport") }),
      undefined,
      NOW,
      false,
    );
    const bare = { ...base };
    delete bare.reportedCause;
    const unmapped = "nonsense" as ManagedRunCausePlacement;
    expect(withShownCause(bare, new Error("partner text"), unmapped)).toEqual(
      bare,
    );
  });
});

describe("a rotation in flight across a crash", () => {
  const MARKED_AT = "2026-07-13T09:00:00.000Z";

  test("a no-show launched over an interrupted key exchange is the partial-rotation state", () => {
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({ rotationInFlightSince: MARKED_AT }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("partial-rotation");
    expect(failure.title).toBe("This exchange may need a fresh invitation");
    expect(failure.recovery).toBe("reinvite");
    expect(managedRunReinvites(failure)).toBe(true);
    expect(failure.message).toMatch(/re-invite your partner/i);
    expect(failure.message).toMatch(/re-invite your partner/i);
    // Plain re-invite copy, never the confirmation framing.
    expect(failure.message).not.toMatch(/interfer|trusted channel/i);
  });

  test("a no-show launched with no marker stays the no-show state", () => {
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record(),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
  });

  test("a failed-closed handshake beside a marker keeps the unexplained state", () => {
    const failure = classifyAgainstOneRecord(
      new ConnectionError("key exchange authentication failed", "security"),
      record({
        lastRun: failed("auth"),
        rotationInFlightSince: MARKED_AT,
      }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("unexplained");
    expect(failure.recovery).toBe("confirm");
  });

  test("a no-show beside a standing auth condition keeps the confirm-first reading", () => {
    const authFailure = failed("auth");
    const standing = {
      lastRun: authFailure,
      rotationInFlightSince: MARKED_AT,
      standingCondition: { since: authFailure.at, kind: "auth" as const },
    };
    const afterNoShow = record({
      ...standing,
      lastRun: { at: "2026-07-14T11:00:00.000Z", outcome: "missed" },
    });
    const live = withCopy(
      classifyManagedRunFailure(
        new PartnerNoShowError("timed out waiting for the other party"),
        { atLaunch: record(standing), afterRun: afterNoShow },
        undefined,
        NOW,
        false,
      ),
    );
    expect(live.kind).toBe("missed");
    const nextVisit = withCopy(
      managedRunFailureFromRecord(afterNoShow, undefined, NOW),
    );
    expect(nextVisit.kind).toBe("unexplained");
    expect(nextVisit.recovery).toBe("confirm");
  });

  test("a marker older than a recorded outcome that supersedes it is not the partial-rotation state", () => {
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({ lastRun: failed("auth"), rotationInFlightSince: MARKED_AT }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("missed");
  });

  test("a marker older than a dropped connection still reads as the partial-rotation state", () => {
    const failure = classifyAgainstOneRecord(
      new PartnerNoShowError("timed out waiting for the other party"),
      record({
        lastRun: failed("transport"),
        rotationInFlightSince: MARKED_AT,
      }),
      undefined,
      NOW,
      false,
    );
    expect(failure.kind).toBe("partial-rotation");
  });

  test("the next visit reads a recorded no-show after the marker as the partial-rotation state", () => {
    const failure = withCopy(
      managedRunFailureFromRecord(
        record({
          lastRun: { at: "2026-07-14T09:00:00.000Z", outcome: "missed" },
          rotationInFlightSince: MARKED_AT,
        }),
        undefined,
        NOW,
      ),
    );
    expect(failure.kind).toBe("partial-rotation");
    expect(failure.recovery).toBe("reinvite");
  });
});

describe("failureBeforeAnswer: a failure shown while the two-outcome question has no answer", () => {
  const expires = "2026-07-01T00:00:00.000Z";
  const stored = record({ expires });
  const classified = (error: Error, afterRun: ManagedExchangeRecord) =>
    classifyManagedRunFailure(
      error,
      { atLaunch: stored, afterRun },
      undefined,
      Date.parse("2026-06-30T12:00:00.000Z"),
      false,
    );

  test("an expired secret's says what the notice of one says, and no re-invite", () => {
    const failure = classified(
      new ManagedExchangeExpiredError(expires),
      stored,
    );
    expect(failure.message).toContain("Re-invite your partner");
    const shown = failureBeforeAnswer(failure, stored);
    expect(shown).toEqual({ ...failure, ...expiredSecretNotice(stored, true) });
    expect(shown.title).toBe("The shared secret has expired");
    expect(shown.message).toMatch(/^It expired [^.]+\.$/);
  });

  test("the notice of an expired secret names a fresh invitation only once the question is answered", () => {
    const when = dateTimeLabel(new Date(expires));
    expect(expiredSecretNotice(stored, true)).toEqual({
      title: "The shared secret has expired",
      message: `It expired ${when}.`,
    });
    expect(expiredSecretNotice(stored, false)).toEqual({
      title: "This exchange needs a fresh invitation",
      message: `The shared secret expired ${when}.`,
    });
  });

  test("the notice of an expired secret with no date on file says so", () => {
    expect(expiredSecretNotice(record(), true)).toEqual({
      title: "The shared secret has expired",
      message: "Its expiry date is not on file.",
    });
  });

  test("any other failure keeps its text", () => {
    const error = new RotationPersistError(
      Date.parse("2026-06-30T12:00:00.000Z"),
      new Error("the write failed"),
    );
    const failure = classified(
      error,
      record({ expires, lastRun: error.lastRun }),
    );
    expect(failure.kind).toBe("storage");
    expect(failureBeforeAnswer(failure, stored)).toBe(failure);
  });
});

describe("managedRunFailureFromRecord: a partner terms change the run did not take on", () => {
  const terms = record({ lastRun: failed("terms-change") });
  const stored: ManagedLocalState = {
    termsProposal: {
      proposedAt: "2026-07-14T09:00:00.000Z",
      partnerTerms: getDefaultLinkageTerms("Agency A"),
      delta: { received: { added: ["county"], removed: [] }, otherTerms: [] },
    },
  };

  test("with a proposal stored, the alert points at reviewing it and offers no retry", () => {
    const failure = managedRunFailureFromRecord(terms, stored, NOW);
    expect(failure?.message).toMatch(/Review theirs on this exchange's page/);
    expect(failure?.recovery).toBe("none");
  });

  test("with none stored, the alert says to run again, never that they were declined, and names no Apply control", () => {
    const failure = managedRunFailureFromRecord(terms, undefined, NOW);
    expect(failure?.title).toBe("The run could not be completed");
    expect(failure?.message).toMatch(
      /this run did not take theirs on\. .* To apply theirs, run it again and accept them\. To have your partner apply yours, choose Make a terms update/,
    );
    expect(failure?.message).not.toMatch(/Review theirs|declined/);
    expect(failure?.recovery).toBe("retry");
  });
});

describe("termsChangeTakenOnFailure: an accepted change the run could not continue under", () => {
  test("says the matched-key column was turned off, and why, where the saved terms turned it off", () => {
    const failure = termsChangeTakenOnFailure();
    const turnedOff = termsChangeTakenOnFailure("single-pass");
    expect(turnedOff).toEqual({
      ...failure,
      message:
        `${failure.message} The setting to show which matching key made ` +
        "each match was turned off, because the new terms try " +
        "all keys at once, where the party that sends its " +
        "records first is not told which key matched.",
    });
    expect(turnedOff.message).toBe(
      `${failure.message} ${matchingKeyTurnedOffNotice("single-pass", "did")}`,
    );
  });
});
