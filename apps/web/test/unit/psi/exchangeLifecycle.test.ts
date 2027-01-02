import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { default as EventEmitter } from "eventemitter3";

import {
  AuthenticationError,
  ConnectionError,
  HostKeyRefusedError,
  LinkageTermsUnsatisfiableError,
  OperatorConfigError,
  PeerAbortError,
  StandardizationTermsError,
  UsageError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";
import {
  failureCauseSentence,
  markFailureCause,
  partnerConnectionClosedError,
} from "@alcove/failure-causes/failureCause";
import { NEXT_SECRET_STORE_FAILED_ABORT_REASON } from "@alcove/connection/partnerAbortFrame";
import { describeResolvedRunShape } from "@alcove/exchange/pairTableProjection";
import { exchangeRecordFromFailure } from "@alcove/exchange/failureRecords";
import { fakeRelaySockets } from "@alcove/relay/testing/fakeRelaySocket";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { packCloseSentinel } from "@alcove/webrtc/peerjsWire";
import { runExchange } from "@alcove/exchange/exchange";

import { AEAD_ENVELOPE_VERSION } from "@alcove/session/encryptedMessageConnection";
import { StandardizedDataset } from "@alcove/standardization/standardization";

import {
  CLOSE_OUTCOME_WARNINGS,
  FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING,
  FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING,
  openOneShotPeerConnection,
  runExchangeLifecycle,
} from "../../../src/psi/exchangeLifecycle.js";
import {
  PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
  PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
  partnerCertificateFirstContactRunNotice,
} from "../../../src/psi/runWarnings.js";
import {
  WEBRTC_ENDPOINT_HOST_REFUSED,
  WEBRTC_ENDPOINT_PATH_REFUSED,
  dialAsAcceptor,
} from "../../../src/psi/transport/rendezvous.js";
import { PartnerSecretNotSavedError } from "../../../src/psi/partnerSecretNotSaved.js";
import { authenticateExchange } from "../../../src/psi/authenticateExchange.js";
import { hostKeyRefusedAtCloseNotice } from "../../../src/psi/transport/sftpRefusedHostKeyNotice.js";
import { openPeerMessageConnection } from "../../../src/psi/transport/peerMessageConnection.js";
import { openWebSocketRelayConnection } from "../../../src/psi/transport/websocketRelayConnection.js";
import { webRemedyForCause } from "../../../src/exchange/webFailureRemedy.js";

import {
  MOCKED_NEXT_SECRET_INPUTS,
  storeRotationFirst,
} from "../../utils/rotationStoringRunExchange.js";
import { aeadWrappedPipe } from "../../utils/aeadWrappedPipe.js";

import type {
  Acquire,
  AcquiredExchange,
  ExchangeOutputs,
} from "../../../src/psi/exchangeLifecycle.js";
import type { AuthenticatedExchange } from "../../../src/psi/authenticateExchange.js";
import type { RunAbortMarker } from "../../../src/psi/transport/runConnection.js";

import type { DataConnection } from "peerjs";
import type Peer from "peerjs";

import type {
  ExchangeResult,
  PreparedExchange,
  RunExchangeOptions,
} from "@alcove/exchange/exchange";
import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { DualSignedRecord } from "@alcove/records/signedReceipt";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PackedEngine } from "@openmined/psi.js/packed";
import type { PsiProgress } from "@alcove/psi/participant";
import type { ResolvedRunShape } from "@alcove/exchange/pairTableProjection";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

// runExchange, the open-handshake, and the authenticated key exchange are the
// heavy operations the owner runs uniformly; mock them so the contract
// (teardown, abort, error classification, first-frame disconnect, the handshake
// gating runExchange) is observable without a real peer, WASM library, or
// crypto round-trip.
vi.mock("../../../src/psi/transport/peerMessageConnection.js", () => ({
  openPeerMessageConnection: vi.fn(),
}));
vi.mock("../../../src/psi/authenticateExchange.js", () => ({
  authenticateExchange: vi.fn(),
}));
// Captured log output from the mock getLogger handed to exchangeLifecycle.
// Hoisted so the vi.mock factory (lifted above imports) can close over it.
const logCapture = vi.hoisted(() => ({
  errors: [] as Array<string>,
  warnings: [] as Array<string>,
}));

// The records a test attaches to a run failure, standing in for the one the
// library attaches past this party's payload send: that attachment is internal
// to runExchange, which is mocked here.
const attachedRecords = vi.hoisted(() => new WeakMap<object, unknown>());

vi.mock("@alcove/exchange/exchange", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    runExchange: vi.fn(),
  };
});

vi.mock("@alcove/exchange/failureRecords", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    exchangeRecordFromFailure: vi.fn((error: unknown) =>
      typeof error === "object" && error !== null
        ? attachedRecords.get(error)
        : undefined,
    ),
  };
});

vi.mock("@alcove/untrusted-text/logger", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // The module-level `log = getLogger("exchangeLifecycle")` is created at
    // import time, so withCapturedLogs cannot reach it; replace getLogger
    // instead. This routes the lifecycle's teardown / early-disconnect ERROR
    // lines into logCapture (asserted by the negative-path tests below) rather
    // than letting them leak to stderr. The logger is informational only --
    // replacing it does not affect the lifecycle's control flow.
    getLogger: () => ({
      info: () => {},
      warn: (msg: string, ...args: Array<unknown>) =>
        logCapture.warnings.push([msg, ...args.map(String)].join(" ")),
      error: (msg: string, ...args: Array<unknown>) =>
        logCapture.errors.push([msg, ...args.map(String)].join(" ")),
      debug: () => {},
      trace: () => {},
    }),
  };
});

const mockedOpen = vi.mocked(openPeerMessageConnection);
const mockedAuthenticate = vi.mocked(authenticateExchange);
const mockedRunExchange = vi.mocked(runExchange);
storeRotationFirst(mockedRunExchange);
const mockedRecordFromFailure = vi.mocked(exchangeRecordFromFailure);

/** A record pair the lifecycle forwards without reading. */
const STUB_RECORD = {
  record: { outcome: "completed" },
  keys: {},
} as unknown as BuiltExchangeRecord;

/** A placeholder invitation secret; the handshake is mocked, so its value is
 * never validated -- only that it is threaded through to authenticateExchange. */
const SHARED_SECRET = "test-shared-secret";

/** A placeholder invitation `expires`; like the secret, the mocked handshake
 * never parses it -- the lifecycle's contract is only that it forwards the value
 * to authenticateExchange alongside the secret. */
const EXPIRES = "2999-01-01T00:00:00.000Z";

/** The agreed terms every stand-in below holds. The lifecycle forwards terms
 * without reading them. */
const STUB_LINKAGE_TERMS = getDefaultLinkageTerms("Stand-in Party");

/** The prepared exchange `acquire` hands the lifecycle. runExchange is mocked,
 * so it is threaded through unread. */
const STUB_PREPARED = {
  metadata: [],
  linkageTerms: STUB_LINKAGE_TERMS,
  dataset: new StandardizedDataset([], []),
  rawRows: [],
  rowCount: 0,
} satisfies PreparedExchange;

/** What the library raises where the two parties' terms state different dates
 * (`validateCompatibility`). */
const DATE_MISMATCH =
  "The dates of the two parties' linkage terms differ: yours is 2027-01-02, " +
  "your partner's is 2026-12-01. One of you may have an older copy of the terms.";

/** What a mocked runExchange resolves with. The withheld-table shape (no
 * association table, no count) is the inert one: the lifecycle hands the result
 * to `generateOutput`, which every test here replaces. */
const STUB_EXCHANGE_RESULT = {
  associationTable: undefined,
  intersectionCount: undefined,
  partnerTerms: STUB_LINKAGE_TERMS,
  matching: {
    localDeduplicate: false,
    partnerDeduplicate: false,
    cardinality: "one-to-one",
  },
  resolvedRole: "receiver",
  partnerPayload: { columns: [], rowIndices: [], rows: [] },
  recordOwedButUnbuilt: false,
} satisfies ExchangeResult;

/** Flush pending microtasks (and any queued macrotask) so the owner advances. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class FakeConn extends EventEmitter {
  close = vi.fn();
}

class FakePeer extends EventEmitter {
  disconnect = vi.fn();
  destroy = vi.fn();
}

/** A MessageConnection whose parked `receive` is rejected with a `closed`
 * ConnectionError by `close`, mirroring how a deliberate teardown unwinds an
 * in-flight `runExchange`. */
function makeFakeMc() {
  let rejectParked: ((reason: unknown) => void) | undefined;
  const close = vi.fn((): Promise<void> => {
    rejectParked?.(new ConnectionError("connection closed", "closed"));
    return Promise.resolve();
  });
  const receive = vi.fn(
    () =>
      new Promise((_resolve, reject) => {
        rejectParked = reject;
      }),
  );
  const send = vi.fn((): Promise<void> => Promise.resolve());
  return {
    mc: { close, receive, send } as unknown as MessageConnection,
    close,
  };
}

/** A completed handshake whose exchange runs on `connection`. */
function authenticatedOver(
  connection: MessageConnection,
): AuthenticatedExchange {
  return {
    sessionKey: new Uint8Array(32),
    nextSecretInputs: MOCKED_NEXT_SECRET_INPUTS,
    applyEncryption: true,
    secretUsed: { local: "current", partner: "current" },
    negotiated: { kex: 3, protocol: 1, envelope: 1 },
    kexSuite: 3,
    connection,
  };
}

/** An acquire that hands the owner the one-shot connection over a fake peer
 * and channel, as the inviter and acceptor acquisitions do. */
function makeResources(overrides?: { peer?: FakePeer; conn?: FakeConn }) {
  const peer = overrides?.peer ?? new FakePeer();
  const conn = overrides?.conn ?? new FakeConn();
  const acquire: Acquire = async (context) => ({
    ...(await openOneShotPeerConnection(
      peer as unknown as Peer,
      conn as unknown as DataConnection,
      context,
    )),
    psi: Promise.resolve({} as PackedEngine),
    prepared: STUB_PREPARED,
  });
  return { acquire, peer, conn };
}

// The per-test option bundle that does not vary: the React callbacks plus the
// invitation secret and its expiry. Spread into every runExchangeLifecycle call
// alongside the per-test acquire/exchangeRole/signal.
function seams() {
  return {
    sharedSecret: SHARED_SECRET,
    expires: EXPIRES,
    onStages: vi.fn(),
    onStage: vi.fn(),
    onResult: vi.fn(),
    onError: vi.fn(),
    onWarning: vi.fn(),
    onResolvedMatching: vi.fn(),
    generateOutput: vi.fn(() => OUTPUTS),
  };
}

const OUTPUTS = {
  kind: "matched",
  resultsUrl: "blob:results",
  record: {
    recordUrl: "blob:record",
    recordFileName: "alcove-record.json",
    keysUrl: "blob:keys",
    keysFileName: "alcove-record.keys.json",
  },
} satisfies ExchangeOutputs;

afterEach(() => {
  vi.clearAllMocks();
  logCapture.errors.length = 0;
  logCapture.warnings.length = 0;
});

describe("runExchangeLifecycle", () => {
  beforeEach(() => {
    // Default happy mocks; individual tests override as needed. The handshake
    // resolves (its rotated secret reaches the completion), so the owner
    // advances to runExchange. Its returned connection is the opened one here,
    // so the teardown and abort tests observe the opened connection's close;
    // the wrap tests below return a distinct one.
    mockedAuthenticate.mockImplementation((connection) =>
      Promise.resolve(authenticatedOver(connection)),
    );
    mockedRunExchange.mockResolvedValue(STUB_EXCHANGE_RESULT);
  });

  test("success: reports the result with the next secret the terms exchange stored, then tears down", async () => {
    const { mc, close } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire, peer } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.generateOutput).toHaveBeenCalledTimes(1);
    expect(s.onResult).toHaveBeenCalledWith(
      { ...OUTPUTS, keyExchangeSuite: 3 },
      { rotatedSecret: "rotated" },
    );
    expect(s.onError).not.toHaveBeenCalled();
    // Teardown ran: the flushing close (teardown-exclusive) once, and the peer
    // was disconnected.
    expect(close).toHaveBeenCalledTimes(1);
    expect(peer.disconnect).toHaveBeenCalled();
  });

  test("the outputs name the key-exchange suite the handshake completed on", async () => {
    mockedAuthenticate.mockImplementation((connection) =>
      Promise.resolve({
        ...authenticatedOver(connection),
        negotiated: { kex: 4, protocol: 1, envelope: 1 },
        kexSuite: 4,
      }),
    );
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onResult).toHaveBeenCalledWith(
      { ...OUTPUTS, keyExchangeSuite: 4 },
      { rotatedSecret: "rotated" },
    );
  });

  test("runs in the role the connection's rendezvous assigned, breaks a role tie on identity as the CLI does on SFTP, and advertises its observed host key", async () => {
    const { mc } = makeFakeMc();
    const observedHostKey = {
      fingerprint: `SHA256:${"A".repeat(43)}`,
      keyType: "ssh-ed25519",
    };
    const acquire: Acquire = () =>
      Promise.resolve({
        connection: mc,
        release: () => {},
        handshakeRole: "responder",
        channel: "sftp",
        observedHostKey,
        psi: Promise.resolve({} as PackedEngine),
        prepared: STUB_PREPARED,
      });
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      signal: new AbortController().signal,
      ...s,
    });

    expect(mockedAuthenticate).toHaveBeenCalledWith(
      mc,
      "responder",
      SHARED_SECRET,
      EXPIRES,
    );
    const [, role, , options] = mockedRunExchange.mock.calls[0];
    expect(role).toBe("responder");
    expect(options.breakRoleTieOnIdentity).toBe(true);
    expect(options.observedHostKey).toEqual(observedHostKey);
    options.onHostKeyDivergence?.("the two parties saw different keys");
    expect(s.onWarning).toHaveBeenCalledWith(
      "the two parties saw different keys",
    );
    expect(s.onResult).toHaveBeenCalledTimes(1);
  });

  test("a connection's assigned role wins over the role fixed at construction", async () => {
    const { mc } = makeFakeMc();
    const acquire: Acquire = () =>
      Promise.resolve({
        connection: mc,
        release: () => {},
        handshakeRole: "initiator",
        psi: Promise.resolve({} as PackedEngine),
        prepared: STUB_PREPARED,
      });

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: new AbortController().signal,
      ...seams(),
    });

    expect(mockedRunExchange.mock.calls[0][1]).toBe("initiator");
    expect(mockedRunExchange.mock.calls[0][3]).not.toHaveProperty(
      "observedHostKey",
    );
  });

  test("a connection that names no channel is WebRTC, whose role tie goes to the initiator", async () => {
    const { mc } = makeFakeMc();
    const acquire: Acquire = () =>
      Promise.resolve({
        connection: mc,
        release: () => {},
        psi: Promise.resolve({} as PackedEngine),
        prepared: STUB_PREPARED,
      });

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...seams(),
    });

    expect(mockedRunExchange.mock.calls[0][3].breakRoleTieOnIdentity).toBe(
      false,
    );
  });

  test("a run with no role from its connection or its owner fails before the key exchange and tears down", async () => {
    const { mc, close } = makeFakeMc();
    const release = vi.fn();
    const acquire: Acquire = () =>
      Promise.resolve({
        connection: mc,
        release,
        psi: Promise.resolve({} as PackedEngine),
        prepared: STUB_PREPARED,
      });
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      signal: new AbortController().signal,
      ...s,
    });

    expect(mockedAuthenticate).not.toHaveBeenCalled();
    expect(s.onError).toHaveBeenCalledWith({
      category: "exchange",
      error: expect.objectContaining({ name: "InternalConsistencyError" }),
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["peer-closed", undefined],
    ["ceiling", FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING],
    ["peer-gone", FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING],
    ["channel-not-open", FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING],
  ] as const)(
    "words a close that ended on %s for the operator",
    async (outcome, expected) => {
      // The peer's own close is the delivery signal, so it alone raises no
      // notice; the other two describe different states of the partner's copy
      // and must not share one sentence.
      const { mc } = makeFakeMc();
      mockedOpen.mockResolvedValue(mc);
      const { acquire, conn } = makeResources();
      const s = seams();
      const controller = new AbortController();

      await runExchangeLifecycle({
        acquire,
        exchangeRole: "initiator",
        signal: controller.signal,
        ...s,
      });

      // The run's own signal travels alongside the outcome callback: it is the
      // only route by which a cancel can cut the close's wait for the peer short
      // (@alcove/connection's MessageConnection.close() takes no arguments).
      expect(mockedOpen).toHaveBeenCalledWith(conn, {
        onCloseOutcome: expect.any(Function),
        signal: controller.signal,
      });
      expect(s.onWarning).not.toHaveBeenCalled();
      mockedOpen.mock.calls[0][1]?.onCloseOutcome?.(outcome);
      expect(s.onWarning.mock.calls).toEqual(
        expected === undefined ? [] : [[expected]],
      );
    },
  );

  test("a cancelled wait is worded as a lost link, never as the peer's close", () => {
    // A cancel cuts the wait rather than letting it run out, so the wait-expired
    // sentence would name the one thing that did not happen; what the partner got
    // is as unknowable as it is when the link dies, which is that sentence's whole
    // point. The silent entry is the delivery signal and must not be reused here.
    expect(CLOSE_OUTCOME_WARNINGS["run-aborted"]).toBe(
      FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING,
    );
  });

  test("each unconfirmed notice is the catalog's sentence with this app's remedy", () => {
    expect(FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING).toBe(
      "Your partner did not confirm receiving your last message " +
        "before the wait for them ran out, so their exchange may have ended " +
        "without it. Your own results are complete. Check with your partner " +
        "that their exchange finished before either of you relies on their " +
        "copy.",
    );
    expect(FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING).toBe(
      "The connection closed before your partner confirmed receiving your " +
        "last message, so they may or may not have received it. Your " +
        "own results are complete. Check with your partner that their " +
        "exchange finished before either of you relies on their copy.",
    );
    for (const ending of ["wait-expired", "link-lost"] as const) {
      const cause = { kind: "final-message-unconfirmed", ending } as const;
      expect(
        ending === "wait-expired"
          ? FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING
          : FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING,
      ).toBe(`${failureCauseSentence(cause)} ${webRemedyForCause(cause)}`);
    }
  });

  test("the two unconfirmed notices do not reuse one sentence", () => {
    // A partner who never confirmed within the wait and a link that died before
    // they could are different states of the partner's copy, so an operator who
    // reads one must not be reading the other's wording.
    expect(FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING).not.toEqual(
      FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING,
    );
  });

  test.each(["ceiling", "peer-gone", "channel-not-open"] as const)(
    "a failed run whose close then ends on %s raises no notice",
    async (outcome) => {
      // The handshake fails closed without the connection ever reaching a
      // terminal state, so teardown's close is still the real flushing one and
      // its wait can end without a delivery signal after onError has fired. Both
      // notices speak for a run that succeeded ("Your own results are
      // complete"), so this one must drain that close and say nothing.
      const { mc, close } = makeFakeMc();
      close.mockImplementation(() => {
        mockedOpen.mock.calls[0][1]?.onCloseOutcome?.(outcome);
        return Promise.resolve();
      });
      mockedOpen.mockResolvedValue(mc);
      mockedAuthenticate.mockRejectedValue(
        new ConnectionError("key exchange authentication failed", "security"),
      );
      const { acquire } = makeResources();
      const s = seams();

      await runExchangeLifecycle({
        acquire,
        exchangeRole: "initiator",
        signal: new AbortController().signal,
        ...s,
      });

      expect(s.onError).toHaveBeenCalledWith({
        category: "security",
        error: expect.any(ConnectionError),
      });
      // The drain still ran, exactly as it does on the success path; only the
      // operator notice is withheld.
      expect(close).toHaveBeenCalledTimes(1);
      expect(s.onWarning).not.toHaveBeenCalled();
    },
  );

  test.each([
    "ceiling",
    "peer-gone",
    "channel-not-open",
    "run-aborted",
  ] as const)(
    "drops a %s notice raised once the run has aborted",
    async (outcome) => {
      // The close's wait can end long after an unmount aborts the run, and the
      // callback it would set state through is gone by then -- the same live
      // gate every other callback takes.
      const { mc } = makeFakeMc();
      mockedOpen.mockResolvedValue(mc);
      const { acquire } = makeResources();
      const s = seams();
      const controller = new AbortController();

      await runExchangeLifecycle({
        acquire,
        exchangeRole: "initiator",
        signal: controller.signal,
        ...s,
      });
      controller.abort();
      mockedOpen.mock.calls[0][1]?.onCloseOutcome?.(outcome);

      expect(s.onWarning).not.toHaveBeenCalled();
    },
  );

  test("a notice acquire raises reaches onWarning even when the run then fails", async () => {
    const acquire: Acquire = ({ onRunNotice }) => {
      onRunNotice("2 input columns are not sent");
      return Promise.reject(new Error("dial failed"));
    };
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onWarning).toHaveBeenCalledWith("2 input columns are not sent");
    expect(s.onError).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["onNotice alone, for an owner that offers it", true],
    ["onWarning, for an owner that offers no onNotice", false],
  ])("the exchange path reaches %s", async (_case, offersNotice) => {
    const acquire: Acquire = ({ onExchangePath }) => {
      onExchangePath("the path");
      return Promise.reject(new Error("dial failed"));
    };
    const s = seams();
    const onNotice = vi.fn();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
      ...(offersNotice && { onNotice }),
    });

    expect(onNotice.mock.calls).toEqual(offersNotice ? [["the path"]] : []);
    expect(s.onWarning.mock.calls).toEqual(offersNotice ? [] : [["the path"]]);
  });

  test("terms with different dates are told once, as information", async () => {
    mockedRunExchange.mockImplementation((_mc, _role, _p, options) => {
      options.onWarning?.(DATE_MISMATCH);
      return Promise.resolve(STUB_EXCHANGE_RESULT);
    });
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const s = seams();
    const onNotice = vi.fn();

    await runExchangeLifecycle({
      acquire: makeResources().acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
      onNotice,
    });

    expect(s.onResult).toHaveBeenCalledTimes(1);
    expect(onNotice.mock.calls).toEqual([[DATE_MISMATCH]]);
    expect(s.onWarning).not.toHaveBeenCalled();
  });

  test("a notice acquire raises after the run is cancelled is dropped", async () => {
    const controller = new AbortController();
    const acquire: Acquire = ({ onRunNotice }) => {
      controller.abort();
      onRunNotice("2 input columns are not sent");
      return Promise.reject(new Error("aborted"));
    };
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: controller.signal,
      ...s,
    });

    expect(s.onWarning).not.toHaveBeenCalled();
  });

  test.each([
    { run: "live", cancelled: false, calls: 1 },
    { run: "cancelled", cancelled: true, calls: 0 },
  ])(
    "a partner acquire reaches is reported $calls times to the owner of a $run run",
    async ({ cancelled, calls }) => {
      const controller = new AbortController();
      const acquire: Acquire = ({ onPartnerReached }) => {
        if (cancelled) controller.abort();
        onPartnerReached();
        return Promise.reject(new Error("dial failed"));
      };
      const onPartnerReached = vi.fn();

      await runExchangeLifecycle({
        acquire,
        exchangeRole: "initiator",
        signal: controller.signal,
        ...seams(),
        onPartnerReached,
      });

      expect(onPartnerReached).toHaveBeenCalledTimes(calls);
    },
  );

  test("an acquire failure is category 'exchange' and needs no owner teardown", async () => {
    const acquire: Acquire = () => Promise.reject(new Error("CSV load failed"));
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "exchange",
      error: expect.any(Error),
    });
    expect(s.onResult).not.toHaveBeenCalled();
    expect(mockedOpen).not.toHaveBeenCalled();
  });

  test("a prepare-time StandardizationTermsError is category 'config', not 'exchange'", async () => {
    // prepareForExchange fails closed with a StandardizationTermsError inside
    // acquire, before any peer connection: an authored standardization that
    // contradicts the terms. It must show up as an actionable config problem, not
    // the generic retryable transport failure.
    const acquire: Acquire = () =>
      Promise.reject(
        new StandardizationTermsError("standardization contradicts its terms"),
      );
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "config",
      error: expect.any(StandardizationTermsError),
    });
    expect(s.onResult).not.toHaveBeenCalled();
    expect(mockedOpen).not.toHaveBeenCalled();
  });

  test("'config' is keyed on the OperatorConfigError base, not one subclass", async () => {
    // The category is the base type, so any future local-config check (e.g. the
    // disclosure-commitment drift a recurring web exchange reaches) is exposed by
    // extending OperatorConfigError at its throw site -- no change to this
    // classifier. Pin that contract directly with the base type, not a subclass.
    const acquire: Acquire = () =>
      Promise.reject(new OperatorConfigError("a local config fault"));
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "config",
      error: expect.any(OperatorConfigError),
    });
    expect(s.onResult).not.toHaveBeenCalled();
    expect(mockedOpen).not.toHaveBeenCalled();
  });

  test("a prepare-time terms-fitness refusal is 'config', for the affordance", async () => {
    // prepareForExchange refuses, before any peer connection, a file that cannot
    // supply every linkage key the agreed terms declare. The same file refuses
    // identically on every attempt, so it must not land in the retryable generic
    // alert; it joins `config` for that affordance, and the alert builder gives it
    // fixed copy of its own rather than showing its message (its names are the
    // agreed terms', partner-authored on every accept path).
    const acquire: Acquire = () =>
      Promise.reject(
        new LinkageTermsUnsatisfiableError(
          "this input cannot satisfy every linkage key the agreed terms declare",
        ),
      );
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "config",
      error: expect.any(LinkageTermsUnsatisfiableError),
    });
    expect(s.onResult).not.toHaveBeenCalled();
    expect(mockedOpen).not.toHaveBeenCalled();
  });

  test("a prepare-time non-config UsageError is NOT 'config' (type-scoped)", async () => {
    // The config category is scoped to OperatorConfigError, not to any prepare-phase
    // UsageError. The payload-send disclosure guard also throws a plain UsageError
    // during prepare, but on the accept side its column names are adopted from the
    // partner's invitation, so it must stay in the generic (message-swallowing)
    // 'exchange' alert rather than have its text shown by the actionable 'config'
    // one.
    const acquire: Acquire = () =>
      Promise.reject(new UsageError("payload.send does not match metadata"));
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "exchange",
      error: expect.any(UsageError),
    });
    expect(s.onResult).not.toHaveBeenCalled();
    expect(mockedOpen).not.toHaveBeenCalled();
  });

  test.each([
    ["host", "inviter.example.org@evil.example.org", "/api/"],
    ["path", "inviter.example.org", "/api/?x"],
  ] as const)(
    "a dial-time %s refusal is category 'security', not the retryable one",
    async (field, host, path) => {
      // The acceptor's dial refuses an invitation endpoint whose host or path
      // could move the connection somewhere the endpoint does not name. The
      // endpoint alone decides that, so a retry refuses identically: it must
      // reach the alert that states the refusal and offers a fresh invitation,
      // not the generic retryable one. Raised here by the real dial rather than
      // rebuilt, so the pair the alert reads is asserted as it is thrown.
      const endpoint: WebRTCEndpoint = {
        channel: "webrtc",
        host,
        port: 3000,
        path,
      };
      const acquire: Acquire = async () => {
        await dialAsAcceptor(generateSharedSecret(), endpoint, {
          peerFactory: () => {
            throw new Error("a Peer was constructed for a refused endpoint");
          },
        });
        throw new Error("the dial resolved a refused endpoint");
      };
      const s = seams();

      await runExchangeLifecycle({
        acquire,
        exchangeRole: "responder",
        signal: new AbortController().signal,
        ...s,
      });

      expect(s.onError).toHaveBeenCalledWith({
        category: "security",
        error: expect.objectContaining({
          kind: "security",
          message:
            field === "host"
              ? WEBRTC_ENDPOINT_HOST_REFUSED
              : WEBRTC_ENDPOINT_PATH_REFUSED,
        }),
      });
      const [{ error }] = s.onError.mock.calls[0] as [{ error: unknown }];
      expect(statesItsOwnNextStep(error, { ownOnly: true })).toBe(true);
      expect(mockedOpen).not.toHaveBeenCalled();
    },
  );

  test("a runExchange failure is classified as category 'exchange'", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    mockedRunExchange.mockRejectedValue(new Error("protocol blew up"));
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "exchange",
      error: expect.any(Error),
    });
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test("a run failure past the payload send reports the record the library attached", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const failure = new ConnectionError("peer closed the channel", "closed");
    attachedRecords.set(failure, STUB_RECORD);
    mockedRunExchange.mockRejectedValue(failure);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledExactlyOnceWith({
      category: "exchange",
      error: failure,
      record: STUB_RECORD,
    });
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test("an initiator whose partner could not save the next secret reports that it kept none, keeping the record the library attached", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const abort = new PeerAbortError(
      undefined,
      NEXT_SECRET_STORE_FAILED_ABORT_REASON,
    );
    attachedRecords.set(abort, STUB_RECORD);
    mockedRunExchange.mockRejectedValue(abort);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledTimes(1);
    const reported = s.onError.mock.calls[0]?.[0] as {
      error: unknown;
      record: unknown;
    };
    if (!(reported.error instanceof PartnerSecretNotSavedError))
      throw new Error("expected the partner's failed save");
    expect(reported.error.cause).toBe(abort);
    expect(reported.error.keptNextSecret).toBe(false);
    expect(reported.record).toBe(STUB_RECORD);
  });

  test("an initiator that never stored the next secret reads the same abort as any partner abort", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const abort = new PeerAbortError(
      undefined,
      NEXT_SECRET_STORE_FAILED_ABORT_REASON,
    );
    // Every mocked runExchange stores first, so the abort is raised ahead of
    // it, where no store has run.
    mockedAuthenticate.mockRejectedValueOnce(abort);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(mockedRunExchange).not.toHaveBeenCalled();
    expect(s.onError).toHaveBeenCalledExactlyOnceWith({
      category: "exchange",
      error: abort,
    });
  });

  test("a responder reading the same abort reports the abort itself", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const abort = new PeerAbortError(
      undefined,
      NEXT_SECRET_STORE_FAILED_ABORT_REASON,
    );
    mockedRunExchange.mockRejectedValue(abort);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledExactlyOnceWith({
      category: "exchange",
      error: abort,
    });
  });

  test("a run failure with no record attached reports none", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    mockedRunExchange.mockRejectedValue(new Error("failed before the send"));
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledTimes(1);
    expect(s.onError.mock.calls[0][0]).not.toHaveProperty("record");
  });

  test("a throwing record lookup keeps the run's own failure", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const failure = new Error("data channel closed");
    mockedRunExchange.mockRejectedValue(failure);
    mockedRecordFromFailure.mockImplementationOnce(() => {
      throw new Error("the cause chain refused to be read");
    });
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledExactlyOnceWith({
      category: "exchange",
      error: failure,
    });
    expect(logCapture.errors.join("\n")).toContain("exchange record");
  });

  test("a mid-run StandardizationTermsError is NOT classified 'config' (phase-scoped)", async () => {
    // The config category is scoped to the prepare phase. Even the config-typed
    // StandardizationTermsError, were it to show up from the run half (none does
    // today), must stay the generic 'exchange', never the actionable 'config'
    // meant for a pre-connection data problem -- a structural guarantee, so a
    // future library change that threw one mid-run cannot silently mislabel it.
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    mockedRunExchange.mockRejectedValue(
      new StandardizationTermsError("mid-run standardization error"),
    );
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "exchange",
      error: expect.any(StandardizationTermsError),
    });
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test("authenticates the peer over mc before runExchange", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: new AbortController().signal,
      ...s,
    });

    // The handshake ran with the exchange role, the invitation secret, and its
    // expiry, over the opened connection, and strictly before the PSI exchange.
    expect(mockedAuthenticate).toHaveBeenCalledWith(
      mc,
      "responder",
      SHARED_SECRET,
      EXPIRES,
    );
    expect(mockedAuthenticate.mock.invocationCallOrder[0]).toBeLessThan(
      mockedRunExchange.mock.invocationCallOrder[0],
    );
  });

  test("a handshake trust failure is category 'security' and never runs the exchange", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    // The kex fails closed on a wrong secret/tamper: authenticateExchange re-tags
    // it as a security-kind ConnectionError.
    const trustFailure = new ConnectionError(
      "key exchange authentication failed",
      "security",
    );
    mockedAuthenticate.mockRejectedValue(trustFailure);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "security",
      error: trustFailure,
    });
    // The trust boundary holds: no PSI frame is sent after a failed handshake.
    expect(mockedRunExchange).not.toHaveBeenCalled();
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test.each([
    {
      name: "an authentication failure behind a transport wrap is category 'security'",
      cause: new AuthenticationError("key exchange authentication failed"),
      category: "security",
    },
    {
      name: "a usage failure behind a transport wrap stays category 'exchange'",
      cause: new UsageError("the frame limit was exceeded"),
      category: "exchange",
    },
  ])("$name", async ({ cause, category }) => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const wrapped = new ConnectionError(
      "the message send failed",
      "transport",
      {
        cause,
      },
    );
    mockedAuthenticate.mockRejectedValue(wrapped);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({ category, error: wrapped });
  });

  test("a handshake transport drop stays the retryable category 'exchange'", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    // A transport-kind failure (peer unreachable / timeout) is passed through by
    // authenticateExchange unchanged, so it is the generic retryable category, not
    // the non-retryable security one.
    mockedAuthenticate.mockRejectedValue(partnerConnectionClosedError());
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "exchange",
      error: expect.any(ConnectionError),
    });
    expect(mockedRunExchange).not.toHaveBeenCalled();
  });

  test("runs the exchange on the AEAD-wrapped connection: its frames cross as envelopes, and teardown closes it", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { secure, partnerRaw, open } = await aeadWrappedPipe();
    mockedAuthenticate.mockResolvedValue(authenticatedOver(secure));
    const outbound = { probe: "cleartext-marker" };
    const wire: Array<unknown> = [];
    mockedRunExchange.mockImplementation(async (connection) => {
      await connection.send(outbound);
      wire.push(await partnerRaw.receive());
      return STUB_EXCHANGE_RESULT;
    });
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onResult).toHaveBeenCalledTimes(1);
    expect(mockedRunExchange.mock.calls[0][0]).toBe(secure);
    const [frame] = wire;
    expect(frame).toBeInstanceOf(Uint8Array);
    const bytes = frame as Uint8Array;
    expect(bytes[0]).toBe(AEAD_ENVELOPE_VERSION);
    expect(new TextDecoder().decode(bytes)).not.toContain("cleartext-marker");
    expect(await open(frame)).toEqual(outbound);
    await expect(secure.send(outbound)).rejects.toMatchObject({
      kind: "usage",
    });
  });

  test("a tampered envelope ends the run as category 'security' and nothing after it is processed", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { secure, partnerRaw, seal } = await aeadWrappedPipe();
    mockedAuthenticate.mockResolvedValue(authenticatedOver(secure));
    const processed: Array<unknown> = [];
    mockedRunExchange.mockImplementation(async (connection) => {
      for (;;) processed.push(await connection.receive());
    });
    const [first, second] = await seal([{ round: 1 }, { round: 2 }]);
    const tampered = first.slice();
    tampered[tampered.length - 1] ^= 0x01;
    await partnerRaw.send(tampered);
    await partnerRaw.send(second);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    const securityFailure = expect.objectContaining({
      name: "ConnectionError",
      kind: "security",
    }) as unknown;
    expect(s.onError.mock.calls).toEqual([
      [{ category: "security", error: securityFailure }],
    ]);
    expect(processed).toEqual([]);
    expect(s.generateOutput).not.toHaveBeenCalled();
    expect(s.onResult).not.toHaveBeenCalled();
    // The wrapper stays failed, so the intact frame queued behind the
    // tampered one is never delivered.
    await expect(secure.receive()).rejects.toMatchObject({ kind: "security" });
  });

  test.each([
    {
      name: "a replayed envelope",
      frames: (first: Uint8Array, second: Uint8Array) => [first, first, second],
      delivered: [{ round: 1 }],
    },
    {
      name: "a malformed envelope, too short for its header and tag",
      frames: (first: Uint8Array, second: Uint8Array) => [
        first.slice(0, 28),
        second,
      ],
      delivered: [],
    },
  ])(
    "$name ends the run as category 'security' and nothing after it is processed",
    async ({ frames, delivered }) => {
      const { mc } = makeFakeMc();
      mockedOpen.mockResolvedValue(mc);
      const { secure, partnerRaw, seal } = await aeadWrappedPipe();
      mockedAuthenticate.mockResolvedValue(authenticatedOver(secure));
      const processed: Array<unknown> = [];
      mockedRunExchange.mockImplementation(async (connection) => {
        for (;;) processed.push(await connection.receive());
      });
      const [first, second] = await seal([{ round: 1 }, { round: 2 }]);
      for (const frame of frames(first, second)) await partnerRaw.send(frame);
      const { acquire } = makeResources();
      const s = seams();

      await runExchangeLifecycle({
        acquire,
        exchangeRole: "initiator",
        signal: new AbortController().signal,
        ...s,
      });

      const securityFailure = expect.objectContaining({
        name: "ConnectionError",
        kind: "security",
      }) as unknown;
      expect(s.onError.mock.calls).toEqual([
        [{ category: "security", error: securityFailure }],
      ]);
      expect(processed).toEqual(delivered);
      expect(s.generateOutput).not.toHaveBeenCalled();
      expect(s.onResult).not.toHaveBeenCalled();
      await expect(secure.receive()).rejects.toMatchObject({
        kind: "security",
      });
    },
  );

  test("a generateOutput failure is category 'output' (the exchange succeeded)", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    const s = seams();
    s.generateOutput.mockImplementation(() => {
      throw new Error("could not build CSV");
    });

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledWith({
      category: "output",
      error: expect.any(Error),
    });
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test("a generateOutput failure reports the completed run's own record", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    mockedRunExchange.mockResolvedValue({
      ...STUB_EXCHANGE_RESULT,
      audit: STUB_RECORD,
    });
    const { acquire } = makeResources();
    const s = seams();
    const buildFailure = new Error("partner payload is missing rows");
    s.generateOutput.mockImplementation(() => {
      throw buildFailure;
    });

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledExactlyOnceWith({
      category: "output",
      error: buildFailure,
      record: STUB_RECORD,
    });
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test("a teardown-only failure preserves the result and raises no alert", async () => {
    const { mc, close } = makeFakeMc();
    close.mockImplementation(() => Promise.reject(new Error("close blew up")));
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    // The exchange and output both succeeded; only teardown threw, so the
    // success state survives and neither alert is shown (F2).
    expect(s.onResult).toHaveBeenCalledWith(
      { ...OUTPUTS, keyExchangeSuite: 3 },
      { rotatedSecret: "rotated" },
    );
    expect(s.onError).not.toHaveBeenCalled();
    // The swallowed teardown failure is still logged (capturing it proves the
    // diagnostic fired and keeps it off the test output).
    expect(
      logCapture.errors.some((e) =>
        e.includes("teardown: closing the connection failed"),
      ),
    ).toBe(true);
  });

  test("drops the broker on the first inbound frame, armed before the open await", async () => {
    const { acquire, peer, conn } = makeResources();
    const opened = deferred<MessageConnection>();
    mockedOpen.mockReturnValue(opened.promise);
    const s = seams();

    const run = runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    // Let acquire attach conn.once("data") and park on the (still pending)
    // open await.
    await tick();
    expect(peer.disconnect).not.toHaveBeenCalled();
    conn.emit("data", "first frame");
    expect(peer.disconnect).toHaveBeenCalledTimes(1);

    // Finish opening so the run can complete cleanly.
    opened.resolve(makeFakeMc().mc);
    await run;
    expect(s.onResult).toHaveBeenCalled();
  });

  test("a throw in the first-frame disconnect does not fail the exchange", async () => {
    const peer = new FakePeer();
    peer.disconnect.mockImplementationOnce(() => {
      throw new Error("disconnect boom");
    });
    const { acquire, conn } = makeResources({ peer });
    mockedOpen.mockResolvedValue(makeFakeMc().mc);
    const s = seams();

    const run = runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });
    await tick();
    conn.emit("data", "first frame");
    await run;

    expect(s.onResult).toHaveBeenCalled();
    expect(s.onError).not.toHaveBeenCalled();
    // The run (and its teardown) drains on microtasks during the tick above, so
    // the one-shot throwing disconnect is consumed by teardown's peer.disconnect
    // -- and the swallowed failure is logged rather than leaked to stderr.
    expect(
      logCapture.errors.some((e) =>
        e.includes("teardown: releasing the transport failed"),
      ),
    ).toBe(true);
  });

  test("a throw in the early broker disconnect is swallowed and logged", async () => {
    // Holding the open await pending keeps the run parked with the first-frame
    // data listener attached (teardown has not run), so a throwing peer.disconnect
    // on the first frame exercises the early-broker catch -- the distinct ERROR
    // sink from the teardown-disconnect path above, and the only one no other
    // test reaches. The throw must not fail the exchange, and it must be logged
    // (captured here) rather than leaked.
    const peer = new FakePeer();
    peer.disconnect.mockImplementationOnce(() => {
      throw new Error("disconnect boom");
    });
    const { acquire, conn } = makeResources({ peer });
    const opened = deferred<MessageConnection>();
    mockedOpen.mockReturnValue(opened.promise);
    const s = seams();

    const run = runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });
    // Park on the still-pending open await with the data listener attached, then
    // deliver the first frame so dropBrokerOnFirstFrame runs and throws.
    await tick();
    conn.emit("data", "first frame");

    // Finish opening so the run completes cleanly despite the early throw.
    opened.resolve(makeFakeMc().mc);
    await run;

    expect(s.onResult).toHaveBeenCalled();
    expect(s.onError).not.toHaveBeenCalled();
    expect(
      logCapture.errors.some((e) =>
        e.includes("early broker disconnect failed"),
      ),
    ).toBe(true);
  });

  test("abort mid-run closes the connection, the run rejects, teardown runs once, no alert", async () => {
    const { mc, close } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    // runExchange parks on a receive that the teardown close() will reject.
    mockedRunExchange.mockImplementation(async (c) => {
      await c.receive();
      return STUB_EXCHANGE_RESULT;
    });
    const controller = new AbortController();
    const { acquire, peer } = makeResources();
    const s = seams();

    const run = runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: controller.signal,
      ...s,
    });
    await tick(); // reach the parked receive inside runExchange
    controller.abort();
    await run;

    expect(close).toHaveBeenCalledTimes(1);
    expect(peer.disconnect).toHaveBeenCalled();
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test("abort during the handshake closes the connection, teardown runs once, no alert, no exchange", async () => {
    const { mc, close } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    // The handshake parks on a receive that the teardown close() will reject,
    // mirroring how a deliberate teardown unwinds an in-flight key exchange. This
    // exercises an abort landing in the handshake step (before runExchange), the
    // one interleaving the other abort tests do not cover.
    mockedAuthenticate.mockImplementation(
      async (c) => (await c.receive()) as AuthenticatedExchange,
    );
    const controller = new AbortController();
    const { acquire, peer } = makeResources();
    const s = seams();

    const run = runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: controller.signal,
      ...s,
    });
    await tick(); // reach the parked receive inside the handshake
    controller.abort();
    await run;

    expect(close).toHaveBeenCalledTimes(1);
    expect(peer.disconnect).toHaveBeenCalled();
    expect(mockedRunExchange).not.toHaveBeenCalled();
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test("abort during a wait settles silently and tears down nothing it never held", async () => {
    const controller = new AbortController();
    // acquire models a wait that settles (rejects) when the owner's signal aborts.
    const acquire: Acquire = ({ signal }) =>
      new Promise<AcquiredExchange>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new Error("wait aborted")),
          { once: true },
        );
      });
    const s = seams();

    const run = runExchangeLifecycle({
      acquire,
      exchangeRole: "responder",
      signal: controller.signal,
      ...s,
    });
    await tick();
    controller.abort();
    await run;

    // The aborted wait is a deliberate user-leave, not a failure: no alert.
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.onResult).not.toHaveBeenCalled();
    expect(mockedOpen).not.toHaveBeenCalled();
  });

  test("already-aborted before the run starts tears down the acquired resources", async () => {
    const controller = new AbortController();
    controller.abort();
    const { acquire, peer, conn } = makeResources();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: controller.signal,
      ...s,
    });

    // The signal was already aborted when the channel came to be opened: the
    // open refuses, hard-closes the raw channel and frees the peer, and the
    // run stays silent.
    expect(conn.close).toHaveBeenCalled();
    expect(peer.disconnect).toHaveBeenCalled();
    expect(mockedOpen).not.toHaveBeenCalled();
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.onResult).not.toHaveBeenCalled();
  });

  test("an abort as acquire resolves closes and releases the handed connection, no exchange", async () => {
    const controller = new AbortController();
    const { mc, close } = makeFakeMc();
    const release = vi.fn();
    const acquire: Acquire = () => {
      controller.abort();
      return Promise.resolve({
        connection: mc,
        release,
        psi: Promise.resolve({} as PackedEngine),
        prepared: STUB_PREPARED,
      });
    };
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: controller.signal,
      ...s,
    });

    expect(close).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(
      release.mock.invocationCallOrder[0],
    );
    expect(mockedAuthenticate).not.toHaveBeenCalled();
    expect(mockedRunExchange).not.toHaveBeenCalled();
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.onResult).not.toHaveBeenCalled();
  });

  // --- The resolved run shape, named at the pre-round callback ---------------

  /** Drive the library's pre-round callback with one resolved shape, then end
   * the run the way `outcome` says. The shape is what `runExchange` hands a
   * front end after the terms exchange and before the first round. */
  function runExchangeConfirming(
    runShape: ResolvedRunShape,
    outcome: "resolve" | "reject" = "resolve",
  ) {
    return (
      _conn: unknown,
      _role: unknown,
      _prepared: unknown,
      options: RunExchangeOptions,
    ): Promise<ExchangeResult> => {
      options.onProtocolConfirmed?.(STUB_LINKAGE_TERMS, "receiver", runShape);
      return outcome === "reject"
        ? Promise.reject(new ConnectionError("connection closed", "closed"))
        : Promise.resolve(STUB_EXCHANGE_RESULT);
    };
  }

  /** The three fields of a run shape the status slot is handed: the record
   * counts the shape also holds are the notices' input, not the pair's. */
  const matchingOf = (shape: ResolvedRunShape) => ({
    localDeduplicate: shape.localDeduplicate,
    partnerDeduplicate: shape.partnerDeduplicate,
    cardinality: shape.cardinality,
  });

  const OVER_BOUND_SHAPE: ResolvedRunShape = {
    cardinality: "many-to-many",
    localDeduplicate: true,
    partnerDeduplicate: true,
    localRecordCount: 3163,
    localDeclaredRecordCount: 3163,
    partnerRecordCount: 3163,
    localExpectsOutput: true,
    partnerAssociationTableWithheld: false,
  };

  test("raises the run's resolved-shape notices ahead of its own terminal", async () => {
    // The operator has to be able to read what the terms resolved to while the
    // run is still going, so these arrive at the callback that produced them
    // rather than with the result. The library composes both strings; this seat
    // only routes them to the notice slot its transport warnings already take,
    // and the resolved pair to the status slot ahead of them.
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    const s = seams();
    const { cardinalityNotice, pairTableAdvisory } =
      describeResolvedRunShape(OVER_BOUND_SHAPE);
    const order: Array<string> = [];
    s.onResolvedMatching.mockImplementation(() => order.push("<matching>"));
    s.onWarning.mockImplementation((message: string) => order.push(message));
    s.onResult.mockImplementation(() => order.push("<result>"));
    mockedRunExchange.mockImplementation(
      runExchangeConfirming(OVER_BOUND_SHAPE),
    );

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(order).toEqual([
      "<matching>",
      cardinalityNotice,
      pairTableAdvisory,
      "<result>",
    ]);
  });

  test("raises the pre-round notices on a run that then fails", async () => {
    // The success gate on the teardown notice must not reach these: a run whose
    // shape the operator has to read is exactly as likely to be the one that
    // fails, and the callback fired long before the failure.
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    const s = seams();
    const { cardinalityNotice, pairTableAdvisory } =
      describeResolvedRunShape(OVER_BOUND_SHAPE);
    mockedRunExchange.mockImplementation(
      runExchangeConfirming(OVER_BOUND_SHAPE, "reject"),
    );

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onWarning.mock.calls).toEqual([
      [cardinalityNotice],
      [pairTableAdvisory],
    ]);
    expect(s.onResolvedMatching.mock.calls).toEqual([
      [matchingOf(OVER_BOUND_SHAPE)],
    ]);
    expect(s.onError).toHaveBeenCalledTimes(1);
  });

  test("states the resolved matching alone on a one-to-one run within the bound", async () => {
    // The run shape raises neither the cardinality notice nor the projection
    // advisory here, so an ordinary run shows no warning at all -- and the
    // pair, which the operator would otherwise read nothing about until the
    // exchange had finished, goes to the status slot on its own.
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    const s = seams();
    const shape: ResolvedRunShape = {
      cardinality: "one-to-one",
      localDeduplicate: false,
      partnerDeduplicate: false,
      localRecordCount: 3163,
      localDeclaredRecordCount: 3163,
      partnerRecordCount: 3163,
      localExpectsOutput: true,
      partnerAssociationTableWithheld: false,
    };
    mockedRunExchange.mockImplementation(runExchangeConfirming(shape));

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onResult).toHaveBeenCalledTimes(1);
    expect(s.onWarning).not.toHaveBeenCalled();
    expect(s.onResolvedMatching.mock.calls).toEqual([[matchingOf(shape)]]);
  });

  test("raises the cardinality alone when the projection is within the bound", async () => {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    const s = seams();
    const shape: ResolvedRunShape = {
      cardinality: "one-to-many",
      localDeduplicate: false,
      partnerDeduplicate: true,
      localRecordCount: 3163,
      localDeclaredRecordCount: 3163,
      partnerRecordCount: 3163,
      localExpectsOutput: true,
      partnerAssociationTableWithheld: false,
    };
    mockedRunExchange.mockImplementation(runExchangeConfirming(shape));

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onWarning.mock.calls).toEqual([
      [describeResolvedRunShape(shape).cardinalityNotice],
    ]);
    expect(s.onResolvedMatching.mock.calls).toEqual([[matchingOf(shape)]]);
  });
});

describe("a run with a signing identity", () => {
  beforeEach(() => {
    mockedAuthenticate.mockImplementation((connection) =>
      Promise.resolve(authenticatedOver(connection)),
    );
  });

  function acquireStub(): Acquire {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    return makeResources().acquire;
  }

  test("passes the signer and the handshake's session key to runExchange, and no partner pin unless given one", async () => {
    mockedRunExchange.mockResolvedValue(STUB_EXCHANGE_RESULT);
    const ours = await generateSigningIdentity("Stand-in Party");
    const signer = await signingKeyHandleFromIdentity(ours);

    await runExchangeLifecycle({
      acquire: acquireStub(),
      exchangeRole: "initiator",
      signer,
      signal: new AbortController().signal,
      ...seams(),
    });

    const options = mockedRunExchange.mock.calls[0]?.[3];
    expect(options.signer).toBe(signer);
    expect(options.sessionKey).toEqual(new Uint8Array(32));
    expect(options).not.toHaveProperty("partnerFingerprint");
  });

  test("passes the invitation's partner pin beside the signer", async () => {
    mockedRunExchange.mockResolvedValue(STUB_EXCHANGE_RESULT);
    const ours = await generateSigningIdentity("Stand-in Party");
    const signer = await signingKeyHandleFromIdentity(ours);
    const pin = "p".repeat(43);

    await runExchangeLifecycle({
      acquire: acquireStub(),
      exchangeRole: "responder",
      signer,
      partnerFingerprint: pin,
      signal: new AbortController().signal,
      ...seams(),
    });

    const options = mockedRunExchange.mock.calls[0]?.[3];
    expect(options.signer).toBe(signer);
    expect(options.partnerFingerprint).toBe(pin);
  });

  test.each([
    [
      "is told as information, with a warning for the unchecked signature",
      "ml-dsa-87-not-checked",
    ],
    ["is told as information, with no warning", "verified"],
    ["is not told where the library reports none", undefined],
  ] as const)("a first contact %s", async (_case, selfSignature) => {
    const presented = "f".repeat(43);
    mockedRunExchange.mockImplementation(async (_mc, _role, _p, options) => {
      if (selfSignature !== undefined)
        await options.onPartnerCertificatePinned?.(presented, selfSignature);
      return STUB_EXCHANGE_RESULT;
    });
    const ours = await generateSigningIdentity("Stand-in Party");
    const s = seams();
    const onNotice = vi.fn();

    await runExchangeLifecycle({
      acquire: acquireStub(),
      exchangeRole: "initiator",
      signer: await signingKeyHandleFromIdentity(ours),
      signal: new AbortController().signal,
      ...s,
      onNotice,
    });

    expect(onNotice.mock.calls).toEqual(
      selfSignature === undefined
        ? []
        : [[partnerCertificateFirstContactRunNotice(presented)]],
    );
    expect(s.onWarning.mock.calls).toEqual(
      selfSignature === "ml-dsa-87-not-checked"
        ? [[PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE]]
        : [],
    );
  });

  test.each([
    ["is told", true],
    ["is not told where the library reports nothing", false],
  ])(
    "a partner's unchecked ML-DSA-87 signatures %s",
    async (_case, notChecked) => {
      mockedRunExchange.mockImplementation((_mc, _role, _p, options) => {
        if (notChecked) options.onPartnerMlDsa87NotChecked?.();
        return Promise.resolve(STUB_EXCHANGE_RESULT);
      });
      const ours = await generateSigningIdentity("Stand-in Party");
      const s = seams();

      await runExchangeLifecycle({
        acquire: acquireStub(),
        exchangeRole: "responder",
        signer: await signingKeyHandleFromIdentity(ours),
        signal: new AbortController().signal,
        ...s,
      });

      expect(
        s.onWarning.mock.calls.filter(
          ([message]) => message === PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
        ),
      ).toHaveLength(notChecked ? 1 : 0);
    },
  );

  test("a run that signs nothing passes no partner pin", async () => {
    mockedRunExchange.mockResolvedValue(STUB_EXCHANGE_RESULT);

    await runExchangeLifecycle({
      acquire: acquireStub(),
      exchangeRole: "responder",
      partnerFingerprint: "p".repeat(43),
      signal: new AbortController().signal,
      ...seams(),
    });

    const options = mockedRunExchange.mock.calls[0]?.[3];
    expect(options).not.toHaveProperty("signer");
    expect(options).not.toHaveProperty("partnerFingerprint");
  });

  test("a run with none passes neither", async () => {
    mockedRunExchange.mockResolvedValue(STUB_EXCHANGE_RESULT);
    const s = seams();

    await runExchangeLifecycle({
      acquire: acquireStub(),
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });

    const options = mockedRunExchange.mock.calls[0]?.[3];
    expect(options).not.toHaveProperty("signer");
    expect(options).not.toHaveProperty("sessionKey");
    expect(s.generateOutput).toHaveBeenCalledWith(
      STUB_EXCHANGE_RESULT,
      STUB_PREPARED,
      undefined,
    );
  });

  test("hands the signed receipt to generateOutput with this role's fingerprint and the partner's", async () => {
    const initiator = await generateSigningIdentity("Stand-in Party");
    const responder = await generateSigningIdentity("Partner Party");
    const signedReceipt = {
      initiator: { certificate: initiator.certificate, signature: "x" },
      responder: { certificate: responder.certificate, signature: "y" },
    } as unknown as DualSignedRecord;
    mockedRunExchange.mockResolvedValue({
      ...STUB_EXCHANGE_RESULT,
      signedReceipt,
    });
    const s = seams();

    await runExchangeLifecycle({
      acquire: acquireStub(),
      exchangeRole: "responder",
      signer: await signingKeyHandleFromIdentity(responder),
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.generateOutput).toHaveBeenCalledWith(
      expect.objectContaining({ signedReceipt }),
      STUB_PREPARED,
      {
        record: signedReceipt,
        ownFingerprint: await computeCertificateFingerprint(
          responder.certificate,
        ),
        partnerFingerprint: await computeCertificateFingerprint(
          initiator.certificate,
        ),
      },
    );
    expect(s.onResult).toHaveBeenCalledTimes(1);
  });
});

describe("the PSI progress reporter", () => {
  function acquireStub(): Acquire {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    return acquire;
  }

  test("reaches runExchange and reports through the owner's sink", async () => {
    const acquire = acquireStub();
    const s = seams();
    const onPsiProgress = vi.fn();
    const report: PsiProgress = {
      operation: "createServerSetup",
      elements: 1204,
      state: "started",
    };
    mockedRunExchange.mockImplementation((_mc, _role, _prepared, options) => {
      options.onPsiProgress?.(report);
      return Promise.resolve(STUB_EXCHANGE_RESULT);
    });

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
      onPsiProgress,
    });

    expect(onPsiProgress.mock.calls).toEqual([[report]]);
  });

  test("is left off the call for an owner that shows no progress", async () => {
    // An owner with nothing to show is given no reporter.
    const acquire = acquireStub();

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...seams(),
    });

    expect(mockedRunExchange.mock.calls[0][3]).not.toHaveProperty(
      "onPsiProgress",
    );
  });

  test("drops a report that arrives after the run was aborted", async () => {
    // Every owner-driven callback no-ops once the signal aborts, so a report
    // arriving from a settling operation cannot set state on an unmounted
    // screen.
    const acquire = acquireStub();
    const controller = new AbortController();
    const onPsiProgress = vi.fn();
    mockedRunExchange.mockImplementation((_mc, _role, _prepared, options) => {
      controller.abort();
      options.onPsiProgress?.({
        operation: "createServerSetup",
        elements: 1204,
        state: "failed",
        durationMs: 12,
      });
      return Promise.resolve(STUB_EXCHANGE_RESULT);
    });

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: controller.signal,
      ...seams(),
      onPsiProgress,
    });

    expect(onPsiProgress).not.toHaveBeenCalled();
  });
});

describe("the partner's progress figure", () => {
  function acquireStub(): Acquire {
    const { mc } = makeFakeMc();
    mockedOpen.mockResolvedValue(mc);
    const { acquire } = makeResources();
    return acquire;
  }

  test("reaches runExchange and reports through the owner's sink until the run is aborted", async () => {
    const acquire = acquireStub();
    const controller = new AbortController();
    const onPartnerProgress = vi.fn();
    mockedRunExchange.mockImplementation((_mc, _role, _prepared, options) => {
      options.onPartnerProgress?.(40);
      options.onPartnerProgress?.(undefined);
      controller.abort();
      options.onPartnerProgress?.(50);
      return Promise.resolve(STUB_EXCHANGE_RESULT);
    });

    await runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: controller.signal,
      ...seams(),
      onPartnerProgress,
    });

    expect(onPartnerProgress.mock.calls).toEqual([[40], [undefined]]);
  });

  test("a partner wait is cleared as this party's own step starts and as the run ends, leaving no timer", async () => {
    vi.useFakeTimers();
    try {
      const onPartnerWait = vi.fn();
      mockedRunExchange.mockImplementation(
        async (_mc, _role, _prepared, options) => {
          options.onPartnerWait?.(true);
          await vi.advanceTimersByTimeAsync(1000);
          options.onPsiProgress?.({
            operation: "createServerSetup",
            elements: 10,
            state: "started",
          });
          expect(onPartnerWait.mock.calls).toEqual([[true], [false]]);
          options.onPartnerWait?.(false);
          options.onPartnerWait?.(true);
          await vi.advanceTimersByTimeAsync(1000);
          options.onPartnerWait?.(false);
          return STUB_EXCHANGE_RESULT;
        },
      );

      await runExchangeLifecycle({
        acquire: acquireStub(),
        exchangeRole: "initiator",
        signal: new AbortController().signal,
        ...seams(),
        onPsiProgress: vi.fn(),
        onPartnerWait,
      });

      expect(onPartnerWait.mock.calls).toEqual([
        [true],
        [false],
        [true],
        [false],
      ]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("is left off the call for an owner that shows no figure", async () => {
    await runExchangeLifecycle({
      acquire: acquireStub(),
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...seams(),
    });

    expect(mockedRunExchange.mock.calls[0][3]).not.toHaveProperty(
      "onPartnerProgress",
    );
  });
});

describe("runExchangeLifecycle over a WebSocket relay connection", () => {
  test("a relay-carried acquisition reaches the key exchange and closes through the relay", async () => {
    mockedAuthenticate.mockImplementation((connection) =>
      Promise.resolve(authenticatedOver(connection)),
    );
    mockedRunExchange.mockResolvedValue(STUB_EXCHANGE_RESULT);
    const { createSocket, dialed } = fakeRelaySockets();
    const release = vi.fn();
    let relayConnection: MessageConnection | undefined;
    const acquire: Acquire = async ({ signal, onCloseOutcome }) => {
      relayConnection = await openWebSocketRelayConnection({
        url: "wss://relay.example/relay",
        exchangeId: "exchange-1",
        role: "acceptor",
        relayKey:
          "1d970dcfd9f445a4c83c4ee3b03845209f891b2931e8b7bb2b41a17dd2249a9e",
        signal,
        onCloseOutcome,
        createSocket,
      });
      return {
        connection: relayConnection,
        release,
        psi: Promise.resolve({} as PackedEngine),
        prepared: STUB_PREPARED,
      };
    };
    const s = seams();

    const run = runExchangeLifecycle({
      acquire,
      exchangeRole: "initiator",
      signal: new AbortController().signal,
      ...s,
    });
    const socket = await dialed(1);
    socket.open();
    socket.control("paired");
    socket.control("start");
    await vi.waitFor(() =>
      expect(socket.sent.at(-1)).toEqual(new Uint8Array(packCloseSentinel())),
    );
    socket.fromRelay(packCloseSentinel());
    await run;

    expect(relayConnection).toBeDefined();
    expect(mockedOpen).not.toHaveBeenCalled();
    expect(mockedAuthenticate).toHaveBeenCalledWith(
      relayConnection,
      "initiator",
      SHARED_SECRET,
      EXPIRES,
    );
    expect(mockedRunExchange.mock.calls[0][0]).toBe(relayConnection);
    expect(s.onResult).toHaveBeenCalledTimes(1);
    expect(s.onError).not.toHaveBeenCalled();
    expect(s.onWarning).not.toHaveBeenCalled();
    expect(socket.closeCalls).toEqual([1000]);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("a host key refused as the run closes", () => {
  const REFUSAL = markFailureCause(new HostKeyRefusedError("refused"), {
    kind: "sftp-host-key-changed",
    presented: `SHA256:${"k".repeat(43)}`,
  });

  beforeEach(() => {
    mockedAuthenticate.mockImplementation((connection) =>
      Promise.resolve(authenticatedOver(connection)),
    );
    mockedRunExchange.mockResolvedValue(STUB_EXCHANGE_RESULT);
  });

  async function warningsOf(
    refusal: HostKeyRefusedError | undefined,
    controller = new AbortController(),
  ) {
    const s = seams();
    await runExchangeLifecycle({
      acquire: () =>
        Promise.resolve({
          connection: makeFakeMc().mc,
          release: () => {},
          handshakeRole: "responder",
          refusedHostKey: () => Promise.resolve(refusal),
          psi: Promise.resolve({} as PackedEngine),
          prepared: STUB_PREPARED,
        }),
      signal: controller.signal,
      ...s,
    });
    await tick();
    return { ...s, warnings: s.onWarning.mock.calls.flat() };
  }

  const NOTICE = hostKeyRefusedAtCloseNotice(REFUSAL, undefined);

  test("is a warning on a completed run", async () => {
    const { onResult, warnings } = await warningsOf(REFUSAL);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(warnings).toEqual([NOTICE]);
  });

  test("is a warning on a run that failed for another reason", async () => {
    mockedRunExchange.mockRejectedValue(new Error("the PSI round failed"));
    const { onError, warnings } = await warningsOf(REFUSAL);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(warnings).toEqual([NOTICE]);
  });

  test("adds nothing to a run that ended on it", async () => {
    mockedRunExchange.mockRejectedValue(
      new ConnectionError("ended", "transport", { cause: REFUSAL }),
    );
    const { onError, warnings } = await warningsOf(REFUSAL);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(warnings).toEqual([]);
  });

  test("is not stated on a run the person cancelled, nor where no key was refused", async () => {
    const controller = new AbortController();
    mockedRunExchange.mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new Error("the connection closed"));
    });
    expect((await warningsOf(REFUSAL, controller)).warnings).toEqual([]);
    expect((await warningsOf(undefined)).warnings).toEqual([]);
  });
});

describe("the authenticated abort marker", () => {
  beforeEach(() => {
    mockedAuthenticate.mockImplementation((connection) =>
      Promise.resolve(authenticatedOver(connection)),
    );
    mockedRunExchange.mockResolvedValue(STUB_EXCHANGE_RESULT);
  });

  function markerRun() {
    const { mc } = makeFakeMc();
    const abortMarker = {
      arm: vi.fn((): Promise<void> => Promise.resolve()),
      write: vi.fn((): Promise<void> => Promise.resolve()),
      seal: vi.fn(),
    } satisfies RunAbortMarker;
    const acquire: Acquire = () =>
      Promise.resolve({
        connection: mc,
        release: () => {},
        handshakeRole: "responder",
        abortMarker,
        psi: Promise.resolve({} as PackedEngine),
        prepared: STUB_PREPARED,
      });
    return { acquire, abortMarker };
  }

  test("is armed with the session key once authenticated and sealed after a completed run, never written", async () => {
    const { acquire, abortMarker } = markerRun();
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onResult).toHaveBeenCalledTimes(1);
    expect(abortMarker.arm).toHaveBeenCalledWith(
      authenticatedOver({} as MessageConnection).sessionKey,
      "responder",
    );
    expect(abortMarker.write).not.toHaveBeenCalled();
    expect(abortMarker.seal).toHaveBeenCalledTimes(1);
  });

  test("is written when the exchange fails after authentication, before the session closes", async () => {
    const { acquire, abortMarker } = markerRun();
    mockedRunExchange.mockRejectedValue(new Error("the PSI round failed"));
    const s = seams();

    await runExchangeLifecycle({
      acquire,
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledTimes(1);
    expect(abortMarker.write).toHaveBeenCalledTimes(1);
    expect(abortMarker.seal).toHaveBeenCalledTimes(1);
    expect(abortMarker.write.mock.invocationCallOrder[0]).toBeLessThan(
      abortMarker.seal.mock.invocationCallOrder[0],
    );
  });

  test("is not armed or written when authentication fails", async () => {
    const { acquire, abortMarker } = markerRun();
    mockedAuthenticate.mockRejectedValue(
      new AuthenticationError("the key exchange failed"),
    );

    await runExchangeLifecycle({
      acquire,
      signal: new AbortController().signal,
      ...seams(),
    });

    expect(abortMarker.arm).not.toHaveBeenCalled();
    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  test("is written once when the operator cancels the run, before the session closes", async () => {
    const { acquire, abortMarker } = markerRun();
    const controller = new AbortController();
    mockedRunExchange.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new ConnectionError("connection closed", "closed"));
    });

    await runExchangeLifecycle({
      acquire,
      signal: controller.signal,
      ...seams(),
    });

    expect(abortMarker.write).toHaveBeenCalledTimes(1);
    expect(abortMarker.write.mock.invocationCallOrder[0]).toBeLessThan(
      abortMarker.seal.mock.invocationCallOrder[0],
    );
  });

  test("a write that does not finish leaves the cancel closing the session at once", async () => {
    const { acquire, abortMarker } = markerRun();
    abortMarker.write.mockImplementation(() => new Promise<void>(() => {}));
    const controller = new AbortController();
    mockedRunExchange.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new ConnectionError("connection closed", "closed"));
    });

    await runExchangeLifecycle({
      acquire,
      signal: controller.signal,
      ...seams(),
    });

    expect(abortMarker.write).toHaveBeenCalledTimes(1);
    expect(abortMarker.seal).toHaveBeenCalledTimes(1);
  });

  test("is not written when the operator cancels before the key exchange completes", async () => {
    const { acquire, abortMarker } = markerRun();
    const controller = new AbortController();
    mockedAuthenticate.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new ConnectionError("connection closed", "closed"));
    });

    await runExchangeLifecycle({
      acquire,
      signal: controller.signal,
      ...seams(),
    });

    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  test("is not written when the operator cancels while the results are built", async () => {
    const { acquire, abortMarker } = markerRun();
    const controller = new AbortController();
    const s = seams();
    s.generateOutput.mockImplementation(() => {
      controller.abort();
      throw new Error("the results file could not be built");
    });

    await runExchangeLifecycle({ acquire, signal: controller.signal, ...s });

    expect(controller.signal.aborted).toBe(true);
    expect(abortMarker.seal).toHaveBeenCalled();
    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  test("is not written in answer to the partner's own abort", async () => {
    const { acquire, abortMarker } = markerRun();
    mockedRunExchange.mockRejectedValue(
      new Error("the round stopped", { cause: new PeerAbortError() }),
    );

    await runExchangeLifecycle({
      acquire,
      signal: new AbortController().signal,
      ...seams(),
    });

    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  test("is not written when only the local results file fails", async () => {
    const { acquire, abortMarker } = markerRun();
    const s = seams();
    s.generateOutput.mockImplementation(() => {
      throw new Error("the results file could not be built");
    });

    await runExchangeLifecycle({
      acquire,
      signal: new AbortController().signal,
      ...s,
    });

    expect(s.onError).toHaveBeenCalledTimes(1);
    expect(abortMarker.write).not.toHaveBeenCalled();
  });
});
