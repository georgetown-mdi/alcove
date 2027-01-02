// The `cause` field of the fd-3 `error` event: one row per kind in the
// failure-cause catalog, from which both the kinds the stream can state and
// the field the CLI emits for a cause derive.

import {
  FAILURE_CAUSE_PATH_MAX_LENGTH,
  INVALID_TERM_MAX_LENGTH,
} from "@alcove/failure-causes/failureCause";
import {
  redactAndRenderOperatorSuppliedText,
  redactAndSanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { toStreamCount } from "@alcove/failure-causes/streamCount";
import type {
  FailureCause,
  FailureCauseKind,
  FailureCauseOfKind,
  MatchesOverLimitFailure,
  MemoryShortfallFailure,
  RelayRegistrarUnreachableFailure,
  SetOverLimitFailure,
  SftpServerUnreachableFailure,
  SinglePassOverLimitFailure,
  TurnCredentialNotMintedFailure,
} from "@alcove/failure-causes/failureCause";

type SinglePassPartySizeField = Extract<
  SinglePassOverLimitFailure,
  { limit: "value-slots" }
>["local"];

export { toStreamCount };

/**
 * A value only this party chooses, a path or its SFTP username, as it was
 * typed: a program can open the path, and a page shows a Windows one with
 * single backslashes. Control characters and line separators are replaced, and a
 * second pass changes nothing more in a value within the cap.
 */
export function ownValueField(value: string): string {
  return redactAndRenderOperatorSuppliedText(operatorSuppliedText(value), {
    maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
  });
}

function relayRegistrarFailureFields(
  cause: RelayRegistrarUnreachableFailure,
): RelayRegistrarUnreachableFailure {
  switch (cause.failure) {
    case "no-connection":
      return { failure: cause.failure, code: cause.code };
    case "name-not-resolved":
      return { failure: cause.failure, code: cause.code };
    case "no-answer":
      return "timedOutMs" in cause
        ? {
            failure: cause.failure,
            timedOutMs: toStreamCount(cause.timedOutMs),
          }
        : { failure: cause.failure, code: cause.code };
  }
}

function sftpServerFailureFields(
  cause: SftpServerUnreachableFailure,
): SftpServerUnreachableFailure {
  switch (cause.failure) {
    case "no-connection":
      return { failure: cause.failure, code: cause.code };
    case "name-not-resolved":
      return { failure: cause.failure, code: cause.code };
    case "no-answer":
      return {
        failure: cause.failure,
        timedOutMs: toStreamCount(cause.timedOutMs),
      };
  }
}

function turnCredentialFailureFields(
  cause: TurnCredentialNotMintedFailure,
): TurnCredentialNotMintedFailure {
  switch (cause.failure) {
    case "refused":
      return { failure: cause.failure, status: toStreamCount(cause.status) };
    case "no-answer":
      return {
        failure: cause.failure,
        timedOutMs: toStreamCount(cause.timedOutMs),
      };
    default:
      return { failure: cause.failure };
  }
}

/**
 * The `--max-old-space-size` value, in MiB, the container entrypoint starts
 * node with, which a unit test holds equal. It limits the main thread's heap
 * as well as the PSI worker's, so it is at least the worker's heap ceiling and
 * at least what a run over an input of the protocol's largest set needs.
 */
export const IMAGE_HEAP_LIMIT_MIB = 19_075;

/**
 * Main-thread heap an input record takes over a whole run, in bytes
 * (docs/spec/FILE_SYNC_MEMORY.md, "The main thread's heap").
 */
export const MAIN_THREAD_HEAP_BYTES_PER_RECORD = 309;

/**
 * The `--max-old-space-size` value, in MiB, to tell an operator whose heap
 * limit is under `needBytes`: {@link IMAGE_HEAP_LIMIT_MIB}, or more when the
 * need is more.
 */
export function suggestedHeapMiB(needBytes: number): number {
  return Math.max(IMAGE_HEAP_LIMIT_MIB, Math.ceil(needBytes / 2 ** 20));
}

function memoryShortfallFields(
  cause: MemoryShortfallFailure,
): MemoryShortfallFailure {
  switch (cause.check) {
    case "own-input":
      return {
        check: cause.check,
        records: toStreamCount(cause.records),
        needBytes: toStreamCount(cause.needBytes),
        heapLimitBytes: toStreamCount(cause.heapLimitBytes),
        suggestedHeapMiB: toStreamCount(cause.suggestedHeapMiB),
      };
    case "partner-message":
      return {
        check: cause.check,
        messageBytes: toStreamCount(cause.messageBytes),
        needBytes: toStreamCount(cause.needBytes),
        availableBytes: toStreamCount(cause.availableBytes),
      };
  }
}

function setOverLimitFailureFields(
  cause: SetOverLimitFailure,
): SetOverLimitFailure {
  if (cause.limit === "uncounted") return { limit: cause.limit };
  return {
    limit: cause.limit,
    valueCount: toStreamCount(cause.valueCount),
    limitValues: toStreamCount(cause.limitValues),
    ...(cause.scope !== undefined ? { scope: cause.scope } : {}),
  };
}

const partySizeFields = ({
  effectiveKeyCount,
  recordCount,
}: SinglePassPartySizeField): SinglePassPartySizeField => ({
  effectiveKeyCount: toStreamCount(effectiveKeyCount),
  recordCount: toStreamCount(recordCount),
});

function singlePassFailureFields(
  cause: SinglePassOverLimitFailure,
): SinglePassOverLimitFailure {
  switch (cause.limit) {
    case "browser-dataset":
      return {
        limit: cause.limit,
        recordCount: toStreamCount(cause.recordCount),
        linkageKeyCount: toStreamCount(cause.linkageKeyCount),
        ...(cause.fansOut === true ? { fansOut: true } : {}),
        ...(cause.cascadeFits === true ? { cascadeFits: true } : {}),
      };
    case "value-slots":
      return {
        limit: cause.limit,
        local: partySizeFields(cause.local),
        partner: partySizeFields(cause.partner),
        limitSlots: toStreamCount(cause.limitSlots),
        ...(cause.localFansOut === true ? { localFansOut: true } : {}),
        ...(cause.partnerFansOut === true ? { partnerFansOut: true } : {}),
        ...(cause.cascadeFits === true ? { cascadeFits: true } : {}),
      };
    case "frame":
      return {
        limit: cause.limit,
        frame: cause.frame,
        frameBytes: toStreamCount(cause.frameBytes),
        limitBytes: toStreamCount(cause.limitBytes),
      };
    case "distinct-values":
      return {
        limit: cause.limit,
        limitValues: toStreamCount(cause.limitValues),
      };
  }
}

function matchesFailureFields(
  cause: MatchesOverLimitFailure,
): MatchesOverLimitFailure {
  return cause.list === "grouping"
    ? { list: cause.list }
    : {
        list: cause.list,
        matchCount: toStreamCount(cause.matchCount),
        limitMatches: toStreamCount(cause.limitMatches),
      };
}

/**
 * The stream field for each cause kind: the kind's facts copied one by one, so
 * nothing beyond them widens the line, a path or host a partner can choose
 * escaped as the stream's other free text is, a path or username only this party
 * chooses as typed, and a wait or age floored to a whole count. Total over
 * `FailureCauseKind`, so a cause the catalog adds fails to compile here until
 * it has a row.
 */
export const FAILURE_CAUSE_STREAM_FIELDS: {
  readonly [K in FailureCauseKind]: (
    cause: FailureCauseOfKind<K>,
  ) => FailureCauseOfKind<K>;
} = {
  "partner-never-arrived": ({
    channel,
    waitedMs,
    sharedName,
    ignoredHello,
  }) => ({
    kind: "partner-never-arrived",
    ...(channel !== undefined ? { channel } : {}),
    ...(waitedMs !== undefined ? { waitedMs: toStreamCount(waitedMs) } : {}),
    ...(sharedName === true ? { sharedName } : {}),
    ...(ignoredHello !== undefined
      ? {
          ignoredHello: {
            ageMs: toStreamCount(ignoredHello.ageMs),
            windowMs: toStreamCount(ignoredHello.windowMs),
          },
        }
      : {}),
  }),
  "folder-missing": ({ path, code }) => ({
    kind: "folder-missing",
    path: redactAndSanitizeForDisplay(path, {
      maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
    }),
    code,
  }),
  "relay-registrar-unreachable": (cause) => ({
    kind: "relay-registrar-unreachable",
    host: redactAndSanitizeForDisplay(cause.host, {
      maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
    }),
    port: cause.port,
    ...relayRegistrarFailureFields(cause),
  }),
  "relay-key-not-registered": (cause) => ({
    kind: "relay-key-not-registered",
    ...(cause.failure === "not-confirmed"
      ? {
          failure: cause.failure,
          ...(cause.nextRunRetries === true ? { nextRunRetries: true } : {}),
        }
      : { failure: cause.failure }),
  }),
  "partner-stopped-responding": ({ silentMs }) => ({
    kind: "partner-stopped-responding",
    silentMs: toStreamCount(silentMs),
  }),
  "set-over-limit": (cause) => ({
    kind: "set-over-limit",
    stage: cause.stage,
    ...setOverLimitFailureFields(cause),
  }),
  "single-pass-over-limit": (cause) => ({
    kind: "single-pass-over-limit",
    ...singlePassFailureFields(cause),
  }),
  "matches-over-limit": (cause) => ({
    kind: "matches-over-limit",
    ...matchesFailureFields(cause),
  }),
  "shared-secret-unusable": (cause) =>
    cause.problem === "malformed"
      ? { kind: "shared-secret-unusable", problem: cause.problem }
      : {
          kind: "shared-secret-unusable",
          problem: cause.problem,
          expires: redactAndSanitizeForDisplay(cause.expires),
          stage: cause.stage,
        },
  "key-file-unusable": (cause) => {
    const path = ownValueField(cause.path);
    return cause.problem === "unreadable"
      ? {
          kind: "key-file-unusable",
          path,
          problem: cause.problem,
          ...(cause.accessRefused === true ? { accessRefused: true } : {}),
        }
      : { kind: "key-file-unusable", path, problem: cause.problem };
  },
  "partner-not-verified": () => ({ kind: "partner-not-verified" }),
  "partner-stopped-at-matching": () => ({
    kind: "partner-stopped-at-matching",
  }),
  "partner-refused-certificate": ({ certificate }) => ({
    kind: "partner-refused-certificate",
    certificate,
  }),
  "message-write-unconfirmed": (cause) =>
    cause.failure === "sequence-spent"
      ? {
          kind: "message-write-unconfirmed",
          failure: cause.failure,
          seq: toStreamCount(cause.seq),
        }
      : { kind: "message-write-unconfirmed", failure: cause.failure },
  "shared-name-at-entry": ({ keptFiles }) => ({
    kind: "shared-name-at-entry",
    ...(keptFiles === true ? { keptFiles } : {}),
  }),
  "other-run-files-at-entry": ({ severalPartnerHellos, keptFiles }) => ({
    kind: "other-run-files-at-entry",
    ...(severalPartnerHellos === true ? { severalPartnerHellos } : {}),
    ...(keptFiles === true ? { keptFiles } : {}),
  }),
  "key-exchange-timed-out": ({ atInactivityLimit, unconfirmedHello }) => ({
    kind: "key-exchange-timed-out",
    ...(atInactivityLimit === true ? { atInactivityLimit } : {}),
    ...(unconfirmedHello === true ? { unconfirmedHello } : {}),
  }),
  "inactivity-limit-reached": ({
    wait,
    waitedMs,
    limit,
    replacesMatchingWait,
    unconfirmedHello,
  }) => ({
    kind: "inactivity-limit-reached",
    wait,
    waitedMs: toStreamCount(waitedMs),
    ...(limit !== undefined ? { limit } : {}),
    ...(replacesMatchingWait === true ? { replacesMatchingWait } : {}),
    ...(unconfirmedHello === true ? { unconfirmedHello } : {}),
  }),
  "rename-refused": () => ({ kind: "rename-refused" }),
  "unread-messages-over-limit": (cause) =>
    cause.limit === "bytes"
      ? {
          kind: "unread-messages-over-limit",
          limit: cause.limit,
          limitBytes: toStreamCount(cause.limitBytes),
        }
      : {
          kind: "unread-messages-over-limit",
          limit: cause.limit,
          limitMessages: toStreamCount(cause.limitMessages),
        },
  "coordination-server-connection-failed": (cause) =>
    cause.failure === "no-confirmation"
      ? {
          kind: "coordination-server-connection-failed",
          failure: cause.failure,
          timedOutMs: toStreamCount(cause.timedOutMs),
        }
      : {
          kind: "coordination-server-connection-failed",
          failure: cause.failure,
          ...(cause.waiting === true ? { waiting: true } : {}),
        },
  "role-taken": ({ at, heldMs }) => ({
    kind: "role-taken",
    at,
    ...(heldMs !== undefined ? { heldMs: toStreamCount(heldMs) } : {}),
  }),
  "coordination-key-refused": () => ({ kind: "coordination-key-refused" }),
  "coordination-certificate-unverified": ({ check }) => ({
    kind: "coordination-certificate-unverified",
    check,
  }),
  "partner-left-before-start": ({ at }) => ({
    kind: "partner-left-before-start",
    at,
  }),
  "partner-connection-closed": () => ({ kind: "partner-connection-closed" }),
  "no-direct-connection": ({ relay }) => ({
    kind: "no-direct-connection",
    relay,
  }),
  "turn-key-refused": ({ provider, status }) => ({
    kind: "turn-key-refused",
    provider,
    status,
  }),
  "turn-credential-not-minted": (cause) => ({
    kind: "turn-credential-not-minted",
    provider: cause.provider,
    ...turnCredentialFailureFields(cause),
  }),
  "relay-key-refused": ({ state, relaySource }) => ({
    kind: "relay-key-refused",
    state,
    ...(relaySource !== undefined ? { relaySource } : {}),
  }),
  "relay-proof-expired": ({ relayClock }) => ({
    kind: "relay-proof-expired",
    ...(relayClock !== undefined ? { relayClock } : {}),
  }),
  "relay-connection-failed": (cause) => ({
    kind: "relay-connection-failed",
    ...(cause.relaySource !== undefined
      ? { relaySource: cause.relaySource }
      : {}),
    ...(cause.failure === "lost"
      ? { failure: cause.failure, closeCode: toStreamCount(cause.closeCode) }
      : { failure: cause.failure }),
  }),
  "partner-channel-not-reliable": () => ({
    kind: "partner-channel-not-reliable",
  }),
  "sftp-host-key-not-pinned": () => ({ kind: "sftp-host-key-not-pinned" }),
  "sftp-host-key-not-trusted": () => ({ kind: "sftp-host-key-not-trusted" }),
  "sftp-host-key-not-read": () => ({ kind: "sftp-host-key-not-read" }),
  "sftp-host-key-changed": ({ presented }) => ({
    kind: "sftp-host-key-changed",
    presented: redactAndSanitizeForDisplay(presented),
  }),
  "sftp-server-not-ssh": (cause) =>
    cause.answer === "closed-unanswered"
      ? { kind: "sftp-server-not-ssh", answer: cause.answer }
      : {
          kind: "sftp-server-not-ssh",
          answer: cause.answer,
          shape: cause.shape,
        },
  "sftp-connections-refused": () => ({ kind: "sftp-connections-refused" }),
  "sftp-sessions-cut-off": () => ({ kind: "sftp-sessions-cut-off" }),
  "sftp-server-unreachable": (cause) => ({
    kind: "sftp-server-unreachable",
    host: redactAndSanitizeForDisplay(cause.host, {
      maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
    }),
    port: cause.port,
    ...sftpServerFailureFields(cause),
  }),
  "sftp-sign-in-refused": ({ username, credential }) => ({
    kind: "sftp-sign-in-refused",
    username: ownValueField(username),
    ...(credential === undefined ? {} : { credential }),
  }),
  "sftp-sign-in-unfinished": ({ username, credential, timedOutMs }) => ({
    kind: "sftp-sign-in-unfinished",
    username: ownValueField(username),
    ...(credential === undefined ? {} : { credential }),
    ...(timedOutMs === undefined
      ? {}
      : { timedOutMs: toStreamCount(timedOutMs) }),
  }),
  "sftp-folder-missing": ({ path }) => ({
    kind: "sftp-folder-missing",
    path: redactAndSanitizeForDisplay(path, {
      maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
    }),
  }),
  "sftp-key-exchange-unsupported": ({ missing }) => ({
    kind: "sftp-key-exchange-unsupported",
    missing: [...missing],
  }),
  "sftp-connect-timed-out": ({ phase, timedOutMs }) => ({
    kind: "sftp-connect-timed-out",
    phase,
    timedOutMs: toStreamCount(timedOutMs),
  }),
  "sftp-lock-file-not-created": () => ({ kind: "sftp-lock-file-not-created" }),
  "exchange-file-not-regular": ({ path }) => ({
    kind: "exchange-file-not-regular",
    path: redactAndSanitizeForDisplay(path, {
      maxLength: FAILURE_CAUSE_PATH_MAX_LENGTH,
    }),
  }),
  "file-handling-mismatch": ({
    setting,
    thisSideOn,
    channel,
    separateFolders,
  }) => ({
    kind: "file-handling-mismatch",
    setting,
    thisSideOn,
    ...(channel !== undefined ? { channel } : {}),
    ...(separateFolders === true ? { separateFolders } : {}),
  }),
  "result-not-delivered": (cause) =>
    cause.failure === "stalled"
      ? {
          kind: "result-not-delivered",
          failure: cause.failure,
          timedOutMs: toStreamCount(cause.timedOutMs),
        }
      : { kind: "result-not-delivered", failure: cause.failure },
  "result-file-not-written": ({ path }) => ({
    kind: "result-file-not-written",
    path: ownValueField(path),
  }),
  // The term is a configuration key the CLI read off its own schema; a value
  // outside the validator's pattern still reaches the stream escaped and cut.
  "terms-change-not-taken": (cause) =>
    cause.reason === "would-not-load"
      ? {
          kind: "terms-change-not-taken",
          reason: cause.reason,
          invalidTerm: redactAndSanitizeForDisplay(cause.invalidTerm, {
            maxLength: INVALID_TERM_MAX_LENGTH,
          }),
        }
      : { kind: "terms-change-not-taken", reason: cause.reason },
  "payload-columns-declined": ({ configuration }) => ({
    kind: "payload-columns-declined",
    configuration,
  }),
  "payload-columns-not-recorded": () => ({
    kind: "payload-columns-not-recorded",
  }),
  "memory-shortfall": (cause) => ({
    kind: "memory-shortfall",
    ...memoryShortfallFields(cause),
  }),
  "matching-column-blank": ({ columns }) => ({
    kind: "matching-column-blank",
    columns: columns.map(({ name, type, lastFourOnly }) => ({
      name: redactAndSanitizeForDisplay(name),
      type,
      ...(lastFourOnly === true ? { lastFourOnly } : {}),
    })),
  }),
  "final-message-unconfirmed": ({ ending }) => ({
    kind: "final-message-unconfirmed",
    ending,
  }),
};

/** Every cause kind the stream states: the keys of {@link FAILURE_CAUSE_STREAM_FIELDS}. */
export const FAILURE_CAUSE_STREAM_KINDS = Object.freeze(
  Object.keys(FAILURE_CAUSE_STREAM_FIELDS) as FailureCauseKind[],
);

/** Whether `kind` is one of {@link FAILURE_CAUSE_STREAM_KINDS}. */
export function isFailureCauseStreamKind(
  kind: unknown,
): kind is FailureCauseKind {
  return (
    typeof kind === "string" && Object.hasOwn(FAILURE_CAUSE_STREAM_FIELDS, kind)
  );
}

/**
 * The `error` event's `cause` field for `cause`, or `undefined` -- the field
 * dropped -- when its kind has no row in {@link FAILURE_CAUSE_STREAM_FIELDS}.
 * A cause read off an error's tag is typed rather than checked, so a kind this
 * build does not know reaches here and must not be called as a row.
 */
export function failureCauseStreamField(
  cause: FailureCause,
): FailureCause | undefined {
  const kind: unknown = cause.kind;
  if (!isFailureCauseStreamKind(kind)) return undefined;
  return (
    FAILURE_CAUSE_STREAM_FIELDS[kind] as (cause: FailureCause) => FailureCause
  )(cause);
}
