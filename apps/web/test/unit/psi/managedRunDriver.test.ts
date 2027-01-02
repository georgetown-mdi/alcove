import { readFileSync } from "node:fs";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  ConnectionError,
  HostKeyRefusedError,
  InternalConsistencyError,
  PartnerProtocolRefusalError,
  PeerAbortError,
  ReceiptVerificationError,
  RoundSetLimitError,
} from "@alcove/errors/errors";
import {
  bothOutput,
  firstNameTerms,
} from "@alcove/linkage-terms/testing/minimalTerms";
import {
  exchangeRecordFromFailure,
  exchangeRecordOwedButUnbuilt,
} from "@alcove/exchange/failureRecords";
import {
  markFailureCause,
  partnerConnectionClosedError,
} from "@alcove/failure-causes/failureCause";
import { prepareForExchange, runExchange } from "@alcove/exchange/exchange";
import { PARTNER_CERTIFICATE_REFUSAL_MESSAGES } from "@alcove/exchange/signingChecks";

import { assertFirstRoundWithinSetMaximum } from "@alcove/exchange/firstRoundCapacity";
import { deriveRelayKey } from "@alcove/relay/relayCredential";
import { describeResolvedRunShape } from "@alcove/exchange/pairTableProjection";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getLogger } from "@alcove/untrusted-text/logger";
import { loadPsiBackend } from "@alcove/psi/psiBackend";

import {
  AEAD_ENVELOPE_VERSION,
  EncryptedMessageConnection,
} from "@alcove/session/encryptedMessageConnection";
import {
  minimalExchangeResult,
  minimalPreparedExchange,
} from "@alcove/exchange/testing/minimalExchange";
import { SEND_WINDOW_BYTES } from "@alcove/webrtc/framedTransport";
import { linkedRelaySockets } from "@alcove/relay/testing/fakeRelaySocket";

import {
  DISCLOSURE_NOT_FILED_WARNING,
  DISCLOSURE_RECORD_UNBUILT_WARNING,
  STOPPED_DISCLOSURE_NOT_FILED_WARNING,
  STOPPED_DISCLOSURE_RECORD_UNBUILT_WARNING,
  matchedRecordsOf,
  runManagedExchangeInBrowser,
} from "../../../src/psi/managed/managedRunDriver.js";
import {
  FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING,
  FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING,
} from "../../../src/psi/exchangeLifecycle.js";
import {
  HELD_ID_RUN_NOTICE,
  PARTNER_CERTIFICATE_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
  PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
  SAVED_UNDECLARED_COLUMNS_REMEDY,
  SAVED_WITHOUT_COLUMN_CHOICE_REMEDY,
  partnerCertificatePinnedRunNotice,
  payloadReceiveTakenRunNotice,
  runMayHaveSentNotice,
  undeclaredColumnsRunNotice,
} from "../../../src/psi/runWarnings.js";
import {
  ManagedExchangeNotStoredError,
  persistManagedRunPartnerSigningPin,
  persistManagedRunPayloadReceiveFill,
} from "../../../src/psi/managed/managedExchangeStore.js";
import {
  ManagedPartnerDataUnusableError,
  runManagedRerun,
} from "../../../src/psi/managed/managedRun.js";
import {
  PartnerNoShowError,
  waitForIncomingConnection,
} from "../../../src/psi/transport/waitForConnection.js";
import {
  assertManagedRendezvousPossible,
  beginManagedRendezvous,
  managedRunRelayPlan,
} from "../../../src/psi/managed/managedRendezvous.js";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "../../../src/psi/managed/managedRecordBuild.js";
import {
  classifyManagedRunFailure,
  managedRunRetryable,
} from "../../../src/recurring/managedRunLaunchModel.js";
import {
  dropMayHaveSentRun,
  noteMayHaveSentRun,
  noteUnfiledDisclosureRun,
  readUnfiledDisclosures,
} from "../../../src/psi/unfiledDisclosureStore.js";
import {
  enterManagedWindowRun,
  managedWindowRunStartedWith,
} from "../../../src/psi/managed/managedWindowRuns.js";
import {
  managedRelayRegistrarForRun,
  registerRotatedManagedRelayKey,
  retryPendingManagedRelayRegistration,
} from "../../../src/psi/managed/managedRelayRegistration.js";
import {
  openWebSocketRelayConnection,
  parkWebSocketRelayConnection,
} from "../../../src/psi/transport/websocketRelayConnection.js";
import {
  parseManagedExchangeRecord,
  runnableManagedExchangeOrRefuse,
} from "../../../src/psi/managed/managedExchangeRecord.js";
import { ManagedSigningIdentityMissingError } from "../../../src/psi/managed/managedSigningIdentity.js";
import { PREVIOUS_SECRET_KEPT_RUN_NOTICE } from "../../../src/psi/managed/managedHealNote.js";
import { ProviderTurnMintError } from "../../../src/psi/transport/providerTurn.js";
import { appendDisclosureRecordToStore } from "../../../src/psi/disclosureAccountingStore.js";
import { applyManagedExchangeLocalEdits } from "../../../src/psi/managed/managedRecordLocalEdits.js";
import { applyManagedExchangeTrustedPartnerCertificate } from "../../../src/psi/managed/managedRecordPartnerCertificate.js";
import { authenticateExchange } from "../../../src/psi/authenticateExchange.js";
import { buildRunOutputs } from "../../../src/psi/runOutputs.js";
import { defaultRelayNotEnrolledNotice } from "../../../src/psi/transport/defaultRelayRefusal.js";
import { disclosureRecord } from "../../utils/disclosureFixtures.js";
import { getSigningIdentity } from "../../../src/psi/signingIdentityStore.js";
import { hostKeyRefusedAtCloseNotice } from "../../../src/psi/transport/sftpRefusedHostKeyNotice.js";
import { openManagedSftpRunConnection } from "../../../src/psi/managed/managedSftpRun.js";
import { openPeerMessageConnection } from "../../../src/psi/transport/peerMessageConnection.js";
import { partnerChannelRefusal } from "../../../src/psi/transport/partnerChannel.js";
import { prepareManagedRerunExchange } from "../../../src/psi/managed/managedPreparedExchange.js";
import { signedRunReceipt } from "../../../src/psi/signedRunReceipt.js";
import { webFailureMessage } from "../../../src/exchange/webFailureRemedy.js";

import {
  MOCKED_NEXT_SECRET,
  MOCKED_NEXT_SECRET_INPUTS,
  inputsReadAtStore,
  storeRotationFirst,
} from "../../utils/rotationStoringRunExchange.js";
import { aeadWrappedPipe } from "../../utils/aeadWrappedPipe.js";

import type { ManagedInputSource } from "../../../src/psi/managed/managedInputHandle.js";
import type { RunnableManagedExchangeRecord } from "../../../src/psi/managed/managedExchangeRecord.js";

import type { DataConnection } from "peerjs";
import type Peer from "peerjs";

import type * as BuiltInLinkageTermsModule from "@alcove/standardization/builtInLinkageTerms";
import type * as ExchangeModule from "@alcove/exchange/exchange";
import type * as FailureRecordsModule from "@alcove/exchange/failureRecords";
import type * as FirstRoundCapacityModule from "@alcove/exchange/firstRoundCapacity";
import type * as ManagedRelayRegistration from "../../../src/psi/managed/managedRelayRegistration.js";
import type * as PsiBackendModule from "@alcove/psi/psiBackend";
import type * as WebSocketRelayTransport from "../../../src/psi/transport/websocketRelayConnection.js";
import type { BuiltExchangeRecord } from "@alcove/records/exchangeRecord";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PsiBackendSelection } from "@alcove/psi/psiBackend";
import type { ReleasableTermsRotation } from "@alcove/exchange/protocolSetup";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type { SigningKeyHandle } from "@alcove/signing/signingIdentity";

import type {
  PreparedExchange,
  RunExchangeOptions,
} from "@alcove/exchange/exchange";
import type { ResolvedRunShape } from "@alcove/exchange/pairTableProjection";

import type { PackedEngine } from "@openmined/psi.js/packed";
import type { PeerCloseOutcome } from "../../../src/psi/transport/waitForPeerClose.js";
import type { RunOutputs } from "@psi/runOutputs";
import type { SignedRunReceipt } from "../../../src/psi/signedRunReceipt.js";

const log = getLogger("managedRunDriver");

/**
 * The browser wiring of a managed re-run, every platform boundary mocked
 * (rendezvous, message connection, handshake, PSI exchange, outputs builder):
 * only the wiring's own decisions are under test -- the handshake role per
 * stored side, checked against the cross-application interop vectors, and its
 * two teardowns, where neither the outputs nor a failed handshake's error
 * waits on the clean close's peer-controlled drain.
 */

/** The outputs the mocked builder returns; identity is all the assertions need.
 * Hoisted so the mock factory below (lifted above the imports) can close over
 * it. */
const OUTPUTS: RunOutputs = vi.hoisted(() => ({
  kind: "matched" as const,
  resultsUrl: "blob:results",
}));

/** The start of the key exchange the mocked orchestration hands the
 * handshake, so a case can place it among the wiring's other calls. */
const beginKeyExchange = vi.hoisted(() => vi.fn(() => Promise.resolve()));
/** The durable rotation write the mocked orchestration hands the data
 * exchange, which the run passes the library's terms exchange as its store. */
const persistNextSecret = vi.hoisted(() =>
  vi.fn(
    (
      nextSecret: string,
      _secretUsed?: unknown,
    ): Promise<{ sharedSecret: string; tokenMaxAgeDays?: number }> =>
      Promise.resolve({ sharedSecret: nextSecret }),
  ),
);
/** The drop of the previous secret the mocked orchestration hands the data
 * exchange, which an initiator's run passes the library's terms exchange. */
const partnerStored = vi.hoisted(() => vi.fn(() => Promise.resolve()));
/** The report of whether the partner may hold a next secret this side has
 * not stored, which the mocked orchestration hands the data exchange. */
const partnerMayHoldNextSecret = vi.hoisted(() =>
  vi.fn((_mayHold: boolean) => undefined),
);
// The record the stubbed orchestration hands the phases as its in-lock read;
// unset, it hands back the record the driver was given. `carried` is the value
// the handshake phase last handed the data exchange.
const lockedRead = vi.hoisted((): { record: unknown; carried: unknown } => ({
  record: undefined,
  carried: undefined,
}));

// The rest of the module stays real: the launch surface's classification reads
// its benign-outcome check.
vi.mock("../../../src/psi/managed/managedRun.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runManagedRerun: vi.fn(
    async (
      record: unknown,
      seams: {
        acquireInput: (current: unknown) => Promise<unknown>;
        handshake: (
          input: unknown,
          beginKeyExchange: () => Promise<void>,
          current: unknown,
        ) => Promise<unknown>;
        dataExchange: (
          carried: unknown,
          persistNextSecret: (
            nextSecret: string,
            secretUsed?: unknown,
          ) => Promise<unknown>,
          partnerMayHoldNextSecret: (mayHold: boolean) => void,
          partnerStored: () => Promise<void>,
        ) => Promise<unknown>;
      },
    ) => {
      const current = lockedRead.record ?? record;
      const input = await seams.acquireInput(current);
      const handshake = await seams.handshake(input, beginKeyExchange, current);
      lockedRead.carried = handshake;
      const exchange = await seams.dataExchange(
        handshake,
        persistNextSecret,
        partnerMayHoldNextSecret,
        partnerStored,
      );
      return { exchange, lastRun: { at: 0, outcome: "succeeded" } };
    },
  ),
}));
vi.mock(
  "../../../src/psi/managed/managedRendezvous.js",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      managedRendezvousPreviousSecret: actual.managedRendezvousPreviousSecret,
      assertManagedProviderTurnTokenSaved:
        actual.assertManagedProviderTurnTokenSaved,
      assertManagedRendezvousPossible: vi.fn(),
      beginManagedRendezvous: vi.fn(),
      managedRunRelayPlan: vi.fn(() =>
        Promise.resolve({ relaysLeftOut: [], websocketRelays: [] }),
      ),
    };
  },
);
// No provider TURN token is saved for any record.
vi.mock("../../../src/psi/managed/managedTurnProviderToken.js", () => ({
  getManagedTurnProviderToken: vi.fn(() => Promise.resolve(undefined)),
}));
// Real, and watched, so a case can show what a run registers and when.
vi.mock(
  "../../../src/psi/managed/managedRelayRegistration.js",
  async (importOriginal) => {
    const actual = await importOriginal<typeof ManagedRelayRegistration>();
    return {
      ...actual,
      managedRelayRegistrarForRun: vi.fn(actual.managedRelayRegistrarForRun),
      retryPendingManagedRelayRegistration: vi.fn(
        actual.retryPendingManagedRelayRegistration,
      ),
      registerRotatedManagedRelayKey: vi.fn(
        actual.registerRotatedManagedRelayKey,
      ),
    };
  },
);
vi.mock("../../../src/psi/managed/managedSftpRun.js", () => ({
  openManagedSftpRunConnection: vi.fn(),
}));
vi.mock("../../../src/psi/transport/peerMessageConnection.js", () => ({
  openPeerMessageConnection: vi.fn(),
}));
vi.mock(
  "../../../src/psi/transport/websocketRelayConnection.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    parkWebSocketRelayConnection: vi.fn(() => {
      throw new Error("a run parked a WebSocket relay the test did not list");
    }),
  }),
);
// Only the inbound wait is faked; PartnerNoShowError stays the real class, because
// the classification downstream of this wiring is an instanceof check on it.
vi.mock(
  "../../../src/psi/transport/waitForConnection.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    waitForIncomingConnection: vi.fn(),
  }),
);
vi.mock(
  "../../../src/psi/managed/managedInputHandle.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    acquireValidatedManagedInput: vi.fn(() =>
      Promise.resolve({ rows: [], columns: [] }),
    ),
  }),
);
vi.mock("../../../src/psi/disclosureAccountingStore.js", () => ({
  appendDisclosureRecordToStore: vi.fn(() => Promise.resolve("written")),
}));
vi.mock("../../../src/psi/unfiledDisclosureStore.js", () => ({
  dropMayHaveSentRun: vi.fn(() => Promise.resolve()),
  noteMayHaveSentRun: vi.fn(() => Promise.resolve()),
  noteUnfiledDisclosureRun: vi.fn(() => Promise.resolve("noted")),
  readUnfiledDisclosures: vi.fn(() => Promise.resolve({ kind: "none" })),
}));
vi.mock(
  "../../../src/psi/managed/managedExchangeStore.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    persistManagedRunPayloadReceiveFill: vi.fn(() => Promise.resolve()),
    persistManagedRunPartnerSigningPin: vi.fn(() => Promise.resolve()),
  }),
);
vi.mock("../../../src/psi/signingIdentityStore.js", () => ({
  getSigningIdentity: vi.fn(() => Promise.resolve(undefined)),
}));
vi.mock("../../../src/psi/signedRunReceipt.js", () => ({
  signedRunReceipt: vi.fn(),
}));
vi.mock("../../../src/psi/managed/managedPreparedExchange.js", () => ({
  prepareManagedRerunExchange: vi.fn(() =>
    minimalPreparedExchange({
      linkageTerms: getDefaultLinkageTerms("Managed re-run fixture"),
    }),
  ),
}));
// The handshake hands back the opened connection as the one the exchange runs
// on, so the teardown tests observe its close; the wrap tests return a
// distinct one.
vi.mock("../../../src/psi/authenticateExchange.js", () => ({
  authenticateExchange: vi.fn((connection: MessageConnection) =>
    Promise.resolve({
      sessionKey: new Uint8Array(32),
      nextSecretInputs: MOCKED_NEXT_SECRET_INPUTS,
      applyEncryption: true,
      secretUsed: { local: "current", partner: "current" },
      negotiated: { kex: 3, protocol: 1, envelope: 1 },
      kexSuite: 3,
      connection,
    }),
  ),
}));
vi.mock("@psi/runOutputs", () => ({
  buildRunOutputs: vi.fn(() => OUTPUTS),
}));
// The WASM library the driver loads for the exchange: mocked at both ends (the
// engine module and `@alcove/psi`'s backend selection) so no WASM is loaded for
// a run whose exchange is itself mocked.
vi.mock("@openmined/psi.js/psi_wasm_web", () => ({
  default: () => Promise.resolve({}),
}));
vi.mock("@alcove/exchange/firstRoundCapacity", async (importOriginal) => {
  const actual = await importOriginal<typeof FirstRoundCapacityModule>();
  return {
    ...actual,
    assertFirstRoundWithinSetMaximum: vi.fn(
      actual.assertFirstRoundWithinSetMaximum,
    ),
  };
});

vi.mock("@alcove/psi/psiBackend", async (importOriginal) => {
  const actual = await importOriginal<typeof PsiBackendModule>();
  return {
    ...actual,
    loadPsiBackend: vi.fn(() =>
      Promise.resolve({
        library: {} as PackedEngine,
        backend: "wasm",
      } satisfies PsiBackendSelection),
    ),
  };
});

vi.mock("@alcove/exchange/exchange", async (importOriginal) => {
  const actual = await importOriginal<typeof ExchangeModule>();
  const { getDefaultLinkageTerms: actualDefaultLinkageTerms } =
    await vi.importActual<typeof BuiltInLinkageTermsModule>(
      "@alcove/standardization/builtInLinkageTerms",
    );
  const stubPartnerTerms = actualDefaultLinkageTerms(
    "Managed re-run partner fixture",
  );
  return {
    ...actual,
    runExchange: vi.fn(() =>
      Promise.resolve(
        minimalExchangeResult({ partnerTerms: stubPartnerTerms }),
      ),
    ),
  };
});

vi.mock("@alcove/exchange/failureRecords", async (importOriginal) => {
  const actual = await importOriginal<typeof FailureRecordsModule>();
  return {
    ...actual,
    // The library marks a record-bearing failure through a module-private
    // WeakMap, so a suite that never runs the real exchange cannot produce one;
    // the accessor is mocked here and each test states which side of the
    // payload send its failure fell on, as the CLI's own protocol suite does.
    // Its sibling, which answers whether a record was owed for a failure with
    // none, is marked the same way and mocked for the same reason.
    exchangeRecordFromFailure: vi.fn(() => undefined),
    exchangeRecordOwedButUnbuilt: vi.fn(() => false),
  };
});

const mockedAuthenticate = vi.mocked(authenticateExchange);
const mockedAppendDisclosure = vi.mocked(appendDisclosureRecordToStore);
const mockedNoteUnfiled = vi.mocked(noteUnfiledDisclosureRun);
const mockedNoteMayHaveSent = vi.mocked(noteMayHaveSentRun);
const mockedDropMayHaveSent = vi.mocked(dropMayHaveSentRun);
const mockedReadUnfiled = vi.mocked(readUnfiledDisclosures);
const mockedBuildRunOutputs = vi.mocked(buildRunOutputs);
const mockedRendezvous = vi.mocked(beginManagedRendezvous);
const mockedRecordFromFailure = vi.mocked(exchangeRecordFromFailure);
const mockedRecordOwedButUnbuilt = vi.mocked(exchangeRecordOwedButUnbuilt);
const mockedRunExchange = vi.mocked(runExchange);
const mockedGetSigningIdentity = vi.mocked(getSigningIdentity);
const mockedPersistPin = vi.mocked(persistManagedRunPartnerSigningPin);
const mockedSignedRunReceipt = vi.mocked(signedRunReceipt);
storeRotationFirst(mockedRunExchange);
const mockedOpen = vi.mocked(openPeerMessageConnection);
const mockedWaitForIncoming = vi.mocked(waitForIncomingConnection);

const RELAY_FULL_NOTICE = defaultRelayNotEnrolledNotice({
  cause: "relay-full",
  retryAfterSeconds: 600,
});

/** The side-to-handshake-role pairing both applications are held to, read from
 * the shared cross-application fixture. */
const SIDE_VECTORS = (
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../packages/testkit/vectors/webrtc-interop-vectors.json",
        import.meta.url,
      ),
      { encoding: "utf8" },
    ),
  ) as {
    rendezvous: {
      sides: Array<{ side: RendezvousRole; handshakeRole: HandshakeRole }>;
    };
  }
).rendezvous.sides;

/** Only the fields the driver itself reads: the side that picks the handshake
 * role, the secret/terms/expiry it hands to boundaries that are mocked here,
 * and the signing identity it loads before connecting. */
const RECORD = {
  id: "record-under-test",
  side: "acceptor",
  sharedSecret: "stored-secret",
  exchangeFile: { connection: { channel: "webrtc" } },
  signingIdentity: { kind: "none" },
} as unknown as RunnableManagedExchangeRecord;

/** The same record stored for the other rendezvous side. */
const recordForSide = (
  side: RendezvousRole,
): RunnableManagedExchangeRecord => ({
  ...RECORD,
  side,
});

/** `runExchange` on an initiator whose store cannot remove the previous
 * secret: a throw from `partnerStored` would end the run, as the library's
 * does, and otherwise the exchange goes on to `outcome`. */
const runExchangeWithFailedRemoval =
  (
    outcome: () => ReturnType<typeof minimalExchangeResult>,
    failure: Error = new Error("the write failed"),
  ) =>
  async (
    ...args: Parameters<typeof runExchange>
  ): Promise<ReturnType<typeof minimalExchangeResult>> => {
    partnerStored.mockRejectedValueOnce(failure);
    await args[3].rotation?.partnerStored?.();
    return outcome();
  };

/** What the library raises where the two parties' terms state different dates
 * (`validateCompatibility`). */
const DATE_MISMATCH =
  "The dates of the two parties' linkage terms differ: yours is 2027-01-02, " +
  "your partner's is 2026-12-01. One of you may have an older copy of the terms.";

/** The per-run input source; its contents never reach anything unmocked. */
const SOURCE = {} as unknown as ManagedInputSource;

const URLS = { create: () => "blob:artifact", revoke: () => {} };

/** Flush pending microtasks (and any queued macrotask), so a promise that has
 * not settled after this one is parked. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A message connection whose clean close parks until `release` (the peer takes
 * the final frame) or `failDrain` (the wait ends badly) is called -- the peer
 * that keeps the link up without ever reading the close sentinel. */
function makeParkedCloseMc() {
  let settle:
    { resolve: () => void; reject: (error: Error) => void } | undefined;
  const close = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        settle = { resolve, reject };
      }),
  );
  return {
    mc: {
      close,
      receive: vi.fn(),
      send: vi.fn(),
    } as unknown as MessageConnection,
    close,
    release: () => settle?.resolve(),
    failDrain: (error: Error) => settle?.reject(error),
  };
}

/** A message connection standing in for a partner that stopped sending, in the
 * authentication or mid-payload: a call parked on it never settles until the
 * connection is closed, which rejects it with the `closed` error the library's
 * own close raises for a parked receive. `stalled` is what the parked call
 * returns while that stands. */
function makeStalledExchangeMc() {
  let cutExchange: ((error: Error) => void) | undefined;
  const stalled = new Promise<never>((_resolve, reject) => {
    cutExchange = reject;
  });
  // Marked handled here, so the rejection the close raises is not reported
  // before the run's own await reaches it.
  void stalled.catch(() => undefined);
  const close = vi.fn(() => {
    cutExchange?.(new ConnectionError("connection closed", "closed"));
    return Promise.resolve();
  });
  return {
    mc: {
      close,
      receive: vi.fn(),
      send: vi.fn(),
    } as unknown as MessageConnection,
    close,
    stalled,
  };
}

/** A completed handshake whose exchange runs on `connection`. */
function wrappedHandshake(connection: MessageConnection) {
  return {
    sessionKey: new Uint8Array(32),
    nextSecretInputs: MOCKED_NEXT_SECRET_INPUTS,
    applyEncryption: true,
    secretUsed: { local: "current", partner: "current" } as const,
    negotiated: { kex: 3, protocol: 1, envelope: 1 },
    kexSuite: 3 as const,
    connection,
  };
}

function acquireResources(side: RendezvousRole = "acceptor") {
  const peer = { disconnect: vi.fn(), destroy: vi.fn() };
  const conn = { close: vi.fn(), once: vi.fn(), off: vi.fn() };
  mockedRendezvous.mockResolvedValue(
    side === "inviter"
      ? { side: "inviter", peer: peer as unknown as Peer }
      : {
          side: "acceptor",
          peer: peer as unknown as Peer,
          conn: conn as unknown as DataConnection,
        },
  );
  // The inviter listens, so its channel arrives through the inbound wait rather
  // than out of the acquisition.
  mockedWaitForIncoming.mockResolvedValue(conn as unknown as DataConnection);
  return { peer, conn };
}

function runDriver(
  signal: AbortSignal,
  onWarning?: (message: string) => void,
  record: RunnableManagedExchangeRecord = RECORD,
  peerWaitTimeoutMs?: number,
  onNotice?: (message: string) => void,
) {
  return runManagedExchangeInBrowser({
    record,
    source: SOURCE,
    signal,
    urls: URLS,
    ...(onWarning !== undefined ? { onWarning } : {}),
    ...(peerWaitTimeoutMs !== undefined ? { peerWaitTimeoutMs } : {}),
    ...(onNotice !== undefined ? { onNotice } : {}),
  });
}

/** Report how the clean close's wait for the peer ended, the way the transport
 * does: through the `onCloseOutcome` the driver handed `openPeerMessageConnection`
 * when it opened this run's connection. */
function reportCloseOutcome(outcome: PeerCloseOutcome) {
  mockedOpen.mock.calls[0][1]?.onCloseOutcome?.(outcome);
}

afterEach(() => {
  vi.clearAllMocks();
  // Clearing keeps a queued once-implementation, which a responder never takes.
  partnerStored.mockReset();
  lockedRead.record = undefined;
  lockedRead.carried = undefined;
});

describe("runManagedExchangeInBrowser", () => {
  test("gives the run a controller of its own, known by the caller's signal", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const { signal } = new AbortController();

    await runDriver(signal);

    const stop = vi.mocked(runManagedRerun).mock.calls[0][2]?.stop;
    const listed = enterManagedWindowRun(RECORD.id, stop!);
    expect(managedWindowRunStartedWith(RECORD.id, signal)).toBe(true);
    expect(
      managedWindowRunStartedWith(RECORD.id, new AbortController().signal),
    ).toBe(false);
    listed.release();
  });

  test.each(SIDE_VECTORS)(
    "authenticates a stored $side in the vector's $handshakeRole role",
    async ({ side, handshakeRole }) => {
      // The role this flow reads out of the side-to-role table, taken from the
      // handshake's own arguments: a re-run that authenticated in the role its
      // partner also took never completes a handshake, and no web-to-web test
      // would notice, since both ends would have moved together.
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources(side);

      await runDriver(
        new AbortController().signal,
        undefined,
        recordForSide(side),
      );

      expect(mockedAuthenticate).toHaveBeenCalledWith(
        mc,
        handshakeRole,
        RECORD.sharedSecret,
        undefined,
        undefined,
        undefined,
      );
    },
  );

  test.each(["inviter", "acceptor"] as const)(
    "the %s's run parks each WebSocket relay its plan lists, under the key the secret derives, and closes it once WebRTC opens",
    async (side) => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources(side);
      const url = "wss://relay.example.org/relay";
      vi.mocked(managedRunRelayPlan).mockResolvedValueOnce({
        relaysLeftOut: [],
        websocketRelays: [{ url, exchangeId: "exchange" }],
      });
      const close = vi.fn();
      vi.mocked(parkWebSocketRelayConnection).mockImplementationOnce(() => ({
        url,
        paired: false,
        partnerStarted: false,
        unanswered: false,
        failure: undefined,
        onChange: () => () => {},
        start: () => new Promise<never>(() => {}),
        close,
      }));
      const sharedSecret = generateSharedSecret();
      const onWarning = vi.fn();
      const onNotice = vi.fn();

      await runManagedExchangeInBrowser({
        record: { ...recordForSide(side), sharedSecret },
        source: SOURCE,
        signal: new AbortController().signal,
        urls: URLS,
        onWarning,
        onNotice,
      });

      expect(onNotice.mock.calls).toEqual([
        ["This exchange runs over the WebRTC connection."],
      ]);
      expect(onWarning).not.toHaveBeenCalled();
      expect(mockedAuthenticate).toHaveBeenCalledTimes(1);
      expect(vi.mocked(parkWebSocketRelayConnection)).toHaveBeenCalledWith(
        expect.objectContaining({
          url,
          exchangeId: "exchange",
          role: side,
          relayKey: await deriveRelayKey(sharedSecret),
        }),
      );
      expect(
        vi.mocked(parkWebSocketRelayConnection).mock.calls[0][0]
          .afterCutRotation,
      ).toBeUndefined();
      expect(close).toHaveBeenCalled();
    },
  );

  test.each([
    [
      "inviter",
      "own",
      "Ask whoever runs the relay if the WebSocket relay url under Connection " +
        "settings is right",
    ],
    [
      "acceptor",
      "invitation",
      "The relay came from your partner's invitation.",
    ],
  ] as const)(
    "the %s's run, refused by a relay of its %s source, asks who can change it",
    async (side, source, remedy) => {
      acquireResources(side);
      const actual = await vi.importActual<typeof WebSocketRelayTransport>(
        "../../../src/psi/transport/websocketRelayConnection.js",
      );
      vi.mocked(managedRunRelayPlan).mockResolvedValueOnce({
        relaysLeftOut: [],
        websocketRelays: [
          {
            url: "wss://relay.example.org/relay",
            exchangeId: "exchange",
            source,
          },
        ],
      });
      let failure: unknown;
      vi.mocked(parkWebSocketRelayConnection).mockImplementationOnce(
        (options) => {
          const socket = new EventTarget();
          const relay = actual.parkWebSocketRelayConnection({
            ...options,
            createSocket: () => {
              // The relay attaches its listeners as this returns.
              setTimeout(() => {
                socket.dispatchEvent(new Event("open"));
                socket.dispatchEvent(new CloseEvent("close", { code: 4001 }));
              }, 0);
              return Object.assign(socket, {
                readyState: 1,
                send: () => {},
                close: () => {},
              }) as unknown as WebSocket;
            },
          });
          relay.onChange(() => {
            failure = relay.failure;
          });
          return relay;
        },
      );
      mockedOpen.mockImplementation(async () => {
        await vi.waitFor(() => expect(failure).toBeDefined(), {
          timeout: 5_000,
        });
        return makeParkedCloseMc().mc;
      });

      await runDriver(new AbortController().signal, undefined, {
        ...recordForSide(side),
        sharedSecret: generateSharedSecret(),
      });

      expect(webFailureMessage(failure)).toContain(remedy);
    },
  );

  test.each([45_000, undefined])(
    "a run's relays look for the partner no longer than the run's own wait for it (%s ms)",
    async (peerWaitTimeoutMs) => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources("inviter");
      const url = "wss://relay.example.org/relay";
      vi.mocked(managedRunRelayPlan).mockResolvedValueOnce({
        relaysLeftOut: [],
        websocketRelays: [{ url, exchangeId: "exchange" }],
      });
      vi.mocked(parkWebSocketRelayConnection).mockImplementationOnce(() => ({
        url,
        paired: false,
        partnerStarted: false,
        unanswered: false,
        failure: undefined,
        onChange: () => () => {},
        start: () => new Promise<never>(() => {}),
        close: vi.fn(),
      }));

      await runDriver(
        new AbortController().signal,
        undefined,
        { ...recordForSide("inviter"), sharedSecret: generateSharedSecret() },
        peerWaitTimeoutMs,
      );

      expect(
        vi.mocked(parkWebSocketRelayConnection).mock.calls[0][0]
          .pairingTimeoutMs,
      ).toBe(peerWaitTimeoutMs);
    },
  );

  test("a run whose record holds a rotation-in-flight marker parks its relays as after a cut rotation", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources("inviter");
    const url = "wss://relay.example.org/relay";
    vi.mocked(managedRunRelayPlan).mockResolvedValueOnce({
      relaysLeftOut: [],
      websocketRelays: [{ url, exchangeId: "exchange" }],
    });
    vi.mocked(parkWebSocketRelayConnection).mockImplementationOnce(() => ({
      url,
      paired: false,
      partnerStarted: false,
      unanswered: false,
      failure: undefined,
      onChange: () => () => {},
      start: () => new Promise<never>(() => {}),
      close: vi.fn(),
    }));

    await runDriver(new AbortController().signal, undefined, {
      ...recordForSide("inviter"),
      sharedSecret: generateSharedSecret(),
      rotationInFlightSince: "2026-07-01T09:00:00.000Z",
    });

    expect(vi.mocked(parkWebSocketRelayConnection)).toHaveBeenCalledWith(
      expect.objectContaining({ afterCutRotation: true }),
    );
  });

  describe("a record holding a previous secret", () => {
    const PREVIOUS_EXPIRES = "2099-01-01T00:00:00.000Z";

    test("an acceptor's run looks for its partner under both secrets, and authenticates offering the previous one", async () => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources("acceptor");
      const url = "wss://relay.example.org/relay";
      vi.mocked(managedRunRelayPlan).mockResolvedValueOnce({
        relaysLeftOut: [],
        websocketRelays: [
          { url, exchangeId: "current-id" },
          { url, exchangeId: "previous-id", underPreviousSecret: true },
        ],
      });
      const parked = () => ({
        url,
        paired: false,
        partnerStarted: false,
        unanswered: false,
        failure: undefined,
        onChange: () => () => {},
        start: () => new Promise<never>(() => {}),
        close: vi.fn(),
      });
      vi.mocked(parkWebSocketRelayConnection)
        .mockImplementationOnce(parked)
        .mockImplementationOnce(parked);
      const sharedSecret = generateSharedSecret();
      const previousSharedSecret = generateSharedSecret();

      await runDriver(new AbortController().signal, undefined, {
        ...recordForSide("acceptor"),
        sharedSecret,
        previousSharedSecret,
        previousExpires: PREVIOUS_EXPIRES,
      });

      expect(vi.mocked(managedRunRelayPlan)).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ previousSharedSecret }),
      );
      expect(mockedRendezvous).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ previousSharedSecret }),
      );
      expect(vi.mocked(parkWebSocketRelayConnection)).toHaveBeenCalledWith(
        expect.objectContaining({
          exchangeId: "current-id",
          relayKey: await deriveRelayKey(sharedSecret),
        }),
      );
      expect(vi.mocked(parkWebSocketRelayConnection)).toHaveBeenCalledWith(
        expect.objectContaining({
          exchangeId: "previous-id",
          relayKey: await deriveRelayKey(previousSharedSecret),
        }),
      );
      for (const [options] of vi.mocked(parkWebSocketRelayConnection).mock
        .calls)
        expect(options.afterCutRotation).toBe(true);
      expect(mockedAuthenticate).toHaveBeenCalledWith(
        mc,
        "initiator",
        sharedSecret,
        undefined,
        undefined,
        { sharedSecret: previousSharedSecret, expires: PREVIOUS_EXPIRES },
      );
    });

    test("an expired previous secret is not looked for under", async () => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources("acceptor");

      await runDriver(new AbortController().signal, undefined, {
        ...recordForSide("acceptor"),
        sharedSecret: generateSharedSecret(),
        previousSharedSecret: generateSharedSecret(),
        previousExpires: "2000-01-01T00:00:00.000Z",
      });

      expect(mockedRendezvous).toHaveBeenCalledWith(
        expect.anything(),
        expect.not.objectContaining({
          previousSharedSecret: expect.anything(),
        }),
      );
    });

    test.each([
      [
        "this side used its previous secret",
        "acceptor",
        { local: "previous", partner: "current" } as const,
        "This run recovered from the last run, cut off before your partner saved the new secret",
        ["stored", "partner stored", "noted"],
      ],
      [
        "the partner used its previous secret",
        "inviter",
        { local: "current", partner: "previous" } as const,
        "This run recovered from a run that stopped partway",
        ["stored", "noted"],
      ],
    ] as const)(
      "a key exchange where %s states the heal note once both sides saved, and hands the store which secrets it used",
      async (_case, side, secretUsed, note, order) => {
        const { mc } = makeParkedCloseMc();
        mockedOpen.mockResolvedValue(mc);
        acquireResources(side);
        mockedAuthenticate.mockResolvedValueOnce({
          ...wrappedHandshake(mc),
          secretUsed,
        });
        const steps: Array<string> = [];
        persistNextSecret.mockImplementationOnce((sharedSecret) => {
          steps.push("stored");
          return Promise.resolve({ sharedSecret });
        });
        partnerStored.mockImplementationOnce(() => {
          steps.push("partner stored");
          return Promise.resolve();
        });
        mockedRunExchange.mockImplementationOnce(async (...args) => {
          await args[3].rotation?.partnerStored?.();
          return minimalExchangeResult({
            partnerTerms: getDefaultLinkageTerms("Managed re-run partner"),
          });
        });
        const onWarning = vi.fn((message: string) => {
          if (message.includes(note)) steps.push("noted");
        });

        await runDriver(new AbortController().signal, onWarning, {
          ...recordForSide(side),
        });

        expect(steps).toEqual(order);
        expect(persistNextSecret).toHaveBeenCalledWith(
          MOCKED_NEXT_SECRET,
          secretUsed,
        );
      },
    );

    test("a run that could not remove the previous secret finishes, states the heal note, then the notice once the exchange completed", async () => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources("acceptor");
      mockedAuthenticate.mockResolvedValueOnce({
        ...wrappedHandshake(mc),
        secretUsed: { local: "previous", partner: "current" },
      });
      const steps: Array<string> = [];
      mockedRunExchange.mockImplementationOnce(
        runExchangeWithFailedRemoval(() => {
          steps.push("exchange completed");
          return minimalExchangeResult({
            partnerTerms: getDefaultLinkageTerms("Managed re-run partner"),
          });
        }),
      );
      const onWarning = vi.fn((message: string) => {
        if (message.includes("This run recovered")) steps.push("heal note");
        if (message === PREVIOUS_SECRET_KEPT_RUN_NOTICE) steps.push("notice");
      });

      await runDriver(new AbortController().signal, onWarning, {
        ...recordForSide("acceptor"),
      });

      expect(steps).toEqual(["heal note", "exchange completed", "notice"]);
    });

    test("a run whose exchange was removed before its partner saved states the heal note and nothing of the previous secret", async () => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources("acceptor");
      mockedAuthenticate.mockResolvedValueOnce({
        ...wrappedHandshake(mc),
        secretUsed: { local: "previous", partner: "current" },
      });
      mockedRunExchange.mockImplementationOnce(
        runExchangeWithFailedRemoval(
          () =>
            minimalExchangeResult({
              partnerTerms: getDefaultLinkageTerms("Managed re-run partner"),
            }),
          new ManagedExchangeNotStoredError("removed-id"),
        ),
      );
      const logged = vi.spyOn(log, "warn").mockImplementation(() => {});
      const onWarning = vi.fn();

      await runDriver(new AbortController().signal, onWarning, {
        ...recordForSide("acceptor"),
      });

      expect(onWarning).toHaveBeenCalledWith(
        expect.stringContaining("This run recovered"),
      );
      expect(onWarning).not.toHaveBeenCalledWith(
        PREVIOUS_SECRET_KEPT_RUN_NOTICE,
      );
      expect(logged).not.toHaveBeenCalledWith(
        expect.stringContaining("previous shared secret"),
      );
      logged.mockRestore();
    });

    test("a run that fails after it could not remove the previous secret does not say it finished", async () => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources("acceptor");
      mockedRunExchange.mockImplementationOnce(
        runExchangeWithFailedRemoval(() => {
          throw new Error("the link dropped");
        }),
      );
      const onWarning = vi.fn();

      await expect(
        runDriver(new AbortController().signal, onWarning, {
          ...recordForSide("acceptor"),
        }),
      ).rejects.toThrow("the link dropped");

      expect(onWarning).not.toHaveBeenCalledWith(
        PREVIOUS_SECRET_KEPT_RUN_NOTICE,
      );
    });

    test("a heal run whose save fails states no heal note", async () => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources("inviter");
      mockedAuthenticate.mockResolvedValueOnce({
        ...wrappedHandshake(mc),
        secretUsed: { local: "current", partner: "previous" },
      });
      persistNextSecret.mockRejectedValueOnce(new Error("the write failed"));
      const onWarning = vi.fn();

      await expect(
        runDriver(new AbortController().signal, onWarning, {
          ...recordForSide("inviter"),
        }),
      ).rejects.toThrow("the write failed");

      expect(onWarning).not.toHaveBeenCalledWith(
        expect.stringContaining("another copy"),
      );
    });

    test("a key exchange both completed under the current secret states no heal note", async () => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      const onWarning = vi.fn();

      await runDriver(new AbortController().signal, onWarning);

      expect(onWarning).not.toHaveBeenCalledWith(
        expect.stringContaining("new secret"),
      );
    });
  });

  test("meets the partner and authenticates with the secret read inside the lock", async () => {
    // The driver is handed the record a surface or a scheduled window loaded
    // earlier; a rotation stored since then is what the run must use.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const staleExchangeFile = {
      csvDelimiter: ",",
    } as RunnableManagedExchangeRecord["exchangeFile"];
    const lockedExchangeFile = {
      csvDelimiter: ";",
    } as RunnableManagedExchangeRecord["exchangeFile"];
    const lockedHistory = [{ verifier: "locked-history-verifier" }];
    lockedRead.record = {
      ...RECORD,
      sharedSecret: "rotated-secret",
      exchangeFile: lockedExchangeFile,
      rotationHistory: lockedHistory,
    };

    await runDriver(new AbortController().signal, undefined, {
      ...RECORD,
      exchangeFile: staleExchangeFile,
    });

    expect(mockedRendezvous).toHaveBeenCalledWith(
      expect.objectContaining({
        side: RECORD.side,
        sharedSecret: "rotated-secret",
        exchangeFile: lockedExchangeFile,
      }),
      expect.anything(),
    );
    expect(mockedAuthenticate).toHaveBeenCalledWith(
      mc,
      "initiator",
      "rotated-secret",
      undefined,
      lockedHistory,
      undefined,
    );
    // The outputs are built with the delimiter read inside the lock, not the
    // one on the record the driver was handed before it.
    expect(mockedBuildRunOutputs).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      ";",
      undefined,
    );
  });

  test.each([
    ["inviter", "responder"],
    ["acceptor", "initiator"],
  ] as const)(
    "as the %s, begins the key exchange once the channel opens and before authenticating as the %s",
    async (side, role) => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources(side);

      await runDriver(
        new AbortController().signal,
        undefined,
        recordForSide(side),
      );

      expect(mockedAuthenticate).toHaveBeenCalledWith(
        mc,
        role,
        expect.anything(),
        undefined,
        undefined,
        undefined,
      );
      expect(beginKeyExchange).toHaveBeenCalledTimes(1);
      const begunAt = beginKeyExchange.mock.invocationCallOrder[0];
      expect(mockedOpen.mock.invocationCallOrder[0]).toBeLessThan(begunAt);
      expect(begunAt).toBeLessThan(
        mockedAuthenticate.mock.invocationCallOrder[0],
      );
    },
  );

  test("hands the library's terms exchange the durable rotation write as its store", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();

    await runDriver(new AbortController().signal);

    const rotation = mockedRunExchange.mock.calls[0][3].rotation;
    if (rotation === undefined) throw new Error("the run handed no rotation");
    expect(inputsReadAtStore(rotation)).toBe(MOCKED_NEXT_SECRET_INPUTS);
    expect(persistNextSecret).toHaveBeenCalledWith(MOCKED_NEXT_SECRET, {
      local: "current",
      partner: "current",
    });
    rotation.partnerMayHoldNextSecret?.(true);
    expect(partnerMayHoldNextSecret).toHaveBeenCalledWith(true);
  });

  test("holds the next secret's inputs nowhere once the store has run", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();

    await runDriver(new AbortController().signal);

    expect(lockedRead.carried).toBeDefined();
    expect(lockedRead.carried).not.toHaveProperty("nextSecretInputs");
    const rotation = mockedRunExchange.mock.calls[0][3].rotation;
    expect((rotation as ReleasableTermsRotation).holdsInputs()).toBe(false);
    expect(() => rotation?.inputs).toThrow(InternalConsistencyError);
  });

  test("a key exchange start that fails, such as a marker that cannot be written, stops the run before the key exchange", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources("inviter");
    beginKeyExchange.mockRejectedValueOnce(new Error("quota exceeded"));

    await expect(
      runDriver(
        new AbortController().signal,
        undefined,
        recordForSide("inviter"),
      ),
    ).rejects.toThrow("quota exceeded");
    expect(mockedAuthenticate).not.toHaveBeenCalled();
  });

  test("a partner who never arrives leaves the key exchange unbegun", async () => {
    acquireResources("inviter");
    mockedWaitForIncoming.mockRejectedValue(
      new PartnerNoShowError("nobody arrived"),
    );

    await runDriver(
      new AbortController().signal,
      undefined,
      recordForSide("inviter"),
    ).catch(() => undefined);

    expect(beginKeyExchange).not.toHaveBeenCalled();
  });

  test("a partner who never arrives reaches the classifier unchanged", async () => {
    // The wiring's rendezvous catch frees the peer and rethrows. Rethrowing the
    // SAME error is what the bookkeeping downstream depends on: it classifies the
    // benign "missed" outcome by instanceof, so a wrap here would file an absent
    // partner as a transport fault again.
    const { peer } = acquireResources("inviter");
    const noShow = new PartnerNoShowError("nobody arrived");
    mockedWaitForIncoming.mockRejectedValue(noShow);

    const rejection = await runDriver(
      new AbortController().signal,
      undefined,
      recordForSide("inviter"),
    ).catch((error: unknown) => error);

    expect(rejection).toBe(noShow);
    expect(peer.destroy).toHaveBeenCalledTimes(1);
  });

  test("an inviter's run has its partner's channel read, and the refusal reaches the classifier as its own state, not a retry", async () => {
    acquireResources("inviter");
    const refusal = partnerChannelRefusal({
      dataChannel: { ordered: false, maxRetransmits: null },
    } as unknown as DataConnection);
    mockedOpen.mockRejectedValue(refusal);

    const rejection = await runDriver(
      new AbortController().signal,
      undefined,
      recordForSide("inviter"),
    ).catch((error: unknown) => error);

    expect(mockedOpen.mock.calls[0][1]).toMatchObject({
      partnerOpenedChannel: true,
    });
    expect(rejection).toBe(refusal);
    const failure = classifyManagedRunFailure(
      rejection,
      { atLaunch: RECORD, afterRun: RECORD },
      undefined,
      Date.parse("2026-07-14T12:00:00.000Z"),
      false,
    );
    expect(failure.kind).toBe("partner-channel-not-reliable");
    expect(managedRunRetryable(failure)).toBe(false);
  });

  test("an acceptor's run opened the channel itself, so none of its settings are read", async () => {
    acquireResources("acceptor");
    mockedOpen.mockRejectedValue(new Error("the data channel did not open"));

    await runDriver(
      new AbortController().signal,
      undefined,
      recordForSide("acceptor"),
    ).catch(() => undefined);

    expect(mockedOpen.mock.calls[0][1]).not.toHaveProperty(
      "partnerOpenedChannel",
    );
  });

  test.each(["inviter", "acceptor"] as const)(
    "the %s's notice that the default relay could not be set up is shown once, and a later connection failure adds nothing",
    async (side) => {
      acquireResources(side);
      vi.mocked(managedRunRelayPlan).mockImplementationOnce(
        (_record, options) => {
          options?.onRunNotice?.(RELAY_FULL_NOTICE);
          return Promise.resolve({ relaysLeftOut: [], websocketRelays: [] });
        },
      );
      const failure = new Error("the data channel did not open");
      mockedOpen.mockRejectedValue(failure);
      const onWarning = vi.fn();

      const rejection = await runDriver(
        new AbortController().signal,
        onWarning,
        recordForSide(side),
      ).catch((error: unknown) => error);

      expect(rejection).toBe(failure);
      expect(onWarning.mock.calls).toEqual([[RELAY_FULL_NOTICE]]);
    },
  );

  test("hands the relay plan the caller's sink for what the default relay's enrollment came to", async () => {
    acquireResources("acceptor");
    vi.mocked(managedRunRelayPlan).mockImplementationOnce(
      (_record, options) => {
        options?.onDefaultRelayEnrollment?.({
          cause: "relay-full",
          retryAfterSeconds: 600,
        });
        return Promise.resolve({ relaysLeftOut: [], websocketRelays: [] });
      },
    );
    mockedOpen.mockRejectedValue(new Error("the data channel did not open"));
    const onDefaultRelayEnrollment = vi.fn();

    await runManagedExchangeInBrowser({
      record: recordForSide("acceptor"),
      source: SOURCE,
      signal: new AbortController().signal,
      urls: URLS,
      onDefaultRelayEnrollment,
    }).catch(() => undefined);

    expect(onDefaultRelayEnrollment).toHaveBeenCalledExactlyOnceWith({
      cause: "relay-full",
      retryAfterSeconds: 600,
    });
  });

  test("records a receive list the terms exchange fills, then says which columns were taken", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const order: Array<string> = [];
    vi.mocked(persistManagedRunPayloadReceiveFill).mockImplementationOnce(
      () => {
        order.push("recorded");
        return Promise.resolve(RECORD);
      },
    );
    mockedRunExchange.mockImplementationOnce(async (...args) => {
      await args[3].onPayloadReceiveFilled?.(["program", "back\\slash"]);
      return minimalExchangeResult({
        partnerTerms: getDefaultLinkageTerms("Managed re-run partner"),
      });
    });
    const notices: Array<string> = [];
    const onWarning = vi.fn();

    await runDriver(
      new AbortController().signal,
      onWarning,
      undefined,
      undefined,
      (message) => {
        order.push("noticed");
        notices.push(message);
      },
    );

    expect(vi.mocked(persistManagedRunPayloadReceiveFill)).toHaveBeenCalledWith(
      { id: RECORD.id, linkageTerms: RECORD.exchangeFile.linkageTerms },
      ["program", "back\\slash"],
    );
    expect(order).toEqual(["recorded", "noticed"]);
    // Raw: the seat's sink escapes the line once.
    expect(notices).toEqual([
      payloadReceiveTakenRunNotice(["program", "back\\slash"], "finished"),
    ]);
    expect(notices[0]).toContain('"back\\slash"');
    expect(onWarning).not.toHaveBeenCalled();
  });

  test("terms with different dates are told once, as information", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockImplementationOnce((...args) => {
      args[3].onWarning?.(DATE_MISMATCH);
      return Promise.resolve(
        minimalExchangeResult({
          partnerTerms: getDefaultLinkageTerms("Managed re-run partner"),
        }),
      );
    });
    const onWarning = vi.fn();
    const onNotice = vi.fn();

    await runDriver(
      new AbortController().signal,
      onWarning,
      undefined,
      undefined,
      onNotice,
    );

    expect(onNotice.mock.calls).toEqual([[DATE_MISMATCH]]);
    expect(onWarning).not.toHaveBeenCalled();
  });

  test("a run that stops after filling its receive list says what the partner declares, never that it was sent", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    vi.mocked(persistManagedRunPayloadReceiveFill).mockResolvedValueOnce(
      RECORD,
    );
    mockedRunExchange.mockImplementationOnce(async (...args) => {
      await args[3].onPayloadReceiveFilled?.(["program"]);
      throw partnerConnectionClosedError();
    });
    const onWarning = vi.fn();
    const onNotice = vi.fn();

    await expect(
      runDriver(
        new AbortController().signal,
        onWarning,
        undefined,
        undefined,
        onNotice,
      ),
    ).rejects.toThrow("The connection to your partner closed");

    expect(onNotice.mock.calls).toEqual([
      [payloadReceiveTakenRunNotice(["program"], "declared")],
    ]);
    expect(onWarning).not.toHaveBeenCalled();
  });

  test("a receive list the store keeps the operator's terms over is not noticed, and the run completes", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    vi.mocked(persistManagedRunPayloadReceiveFill).mockResolvedValueOnce(
      undefined,
    );
    mockedRunExchange.mockImplementationOnce(async (...args) => {
      await args[3].onPayloadReceiveFilled?.(["program"]);
      return minimalExchangeResult({
        partnerTerms: getDefaultLinkageTerms("Managed re-run partner"),
      });
    });
    const onWarning = vi.fn();
    const onNotice = vi.fn();

    const result = await runDriver(
      new AbortController().signal,
      onWarning,
      undefined,
      undefined,
      onNotice,
    );

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 3 });
    expect(onWarning).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
  });

  test("the outputs name the key-exchange suite the handshake completed on", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedAuthenticate.mockImplementationOnce((connection) =>
      Promise.resolve({
        ...wrappedHandshake(connection),
        negotiated: { kex: 4, protocol: 1, envelope: 1 },
        kexSuite: 4,
      }),
    );

    const result = await runDriver(new AbortController().signal);

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 4 });
  });

  test("yields its outputs while the close is still draining", async () => {
    // The defect this pins: a peer that answers ICE but never reads the close
    // sentinel holds the drain to its ceiling, and awaiting the drain would hold
    // this run's outputs -- and the success bookkeeping behind them -- with it.
    const { mc, close } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    const { peer } = acquireResources();

    const result = await runDriver(new AbortController().signal);

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 3 });
    // The drain did start, and is still in flight: the outputs came out from in
    // front of it rather than after it. The broker id is already freed, since
    // the teardown frees it ahead of the drain it does not wait on.
    expect(close).toHaveBeenCalledTimes(1);
    expect(peer.disconnect).toHaveBeenCalledTimes(1);
  });

  test("completes the teardown once the drain ends", async () => {
    // Not awaiting the drain must not mean abandoning it: the close the run left
    // parked is still the teardown's to finish, and the id freed ahead of it is
    // not disturbed when it ends.
    const { mc, close, release } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    const { peer } = acquireResources();

    await runDriver(new AbortController().signal);
    release();
    await tick();

    expect(close).toHaveBeenCalledTimes(1);
    expect(peer.disconnect).toHaveBeenCalledTimes(1);
  });

  test("a failing teardown does not fail a completed run", async () => {
    // What makes starting the teardown without awaiting it safe: it swallows its
    // own faults, so a rejecting close neither replaces the run's outputs nor
    // shows as an unhandled rejection.
    const close = vi.fn(() => Promise.reject(new Error("close failed")));
    const failing = {
      close,
      receive: vi.fn(),
      send: vi.fn(),
    } as unknown as MessageConnection;
    mockedOpen.mockResolvedValue(failing);
    acquireResources();
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});

    const result = await runDriver(new AbortController().signal);
    await tick();

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 3 });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  test("hands the run's signal to the transport, so a cancel cuts the drain", async () => {
    // The signal is the only route by which a cancel reaches the close's wait for
    // the peer (@alcove/connection's MessageConnection.close() takes no arguments), and it
    // covers both closes this driver drives: the failed handshake's and the data
    // exchange's.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    const { conn } = acquireResources();
    const controller = new AbortController();

    await runDriver(controller.signal);

    expect(mockedOpen).toHaveBeenCalledWith(conn, {
      onCloseOutcome: expect.any(Function),
      signal: expect.any(AbortSignal),
    });
    // The run's own signal, which the owner's abort reaches after the run
    // yielded, while the close still drains.
    const passed = mockedOpen.mock.calls[0]?.[1]?.signal;
    expect(passed?.aborted).toBe(false);
    controller.abort();
    expect(passed?.aborted).toBe(true);
  });

  test("gives the run its own stop, whose signal is the one the transport waits on", async () => {
    // A re-invite or enrollment in this window stops the run by aborting
    // this controller, so the stop cuts the same waits a cancel does.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();

    await runDriver(new AbortController().signal);

    const stop = vi.mocked(runManagedRerun).mock.calls[0]?.[2]?.stop;
    expect(stop).toBeInstanceOf(AbortController);
    expect(mockedOpen.mock.calls[0]?.[1]?.signal).toBe(stop?.signal);
  });

  test("a cancel cuts an exchange the partner has stalled mid-payload", async () => {
    // The recovery a stalled partner would otherwise leave nowhere but closing
    // the tab. The exchange is parked on a receive whose duration the partner
    // picks, and the run holds the record's single-writer lock across it; the
    // library's exchange takes no signal, so closing the connection is what
    // ends it.
    const { mc, close, stalled } = makeStalledExchangeMc();
    mockedOpen.mockResolvedValue(mc);
    const { peer } = acquireResources();
    mockedRunExchange.mockReturnValueOnce(stalled);
    const controller = new AbortController();

    const running = runDriver(controller.signal);
    await tick();
    // The run is in its exchange with nothing torn down: the cancel below is
    // what reaches it.
    expect(mockedRunExchange).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    controller.abort();

    await expect(running).rejects.toThrow("connection closed");
    expect(close).toHaveBeenCalled();
    expect(peer.disconnect).toHaveBeenCalled();
  });

  test("a cancel cuts a run the partner has stalled in the authentication", async () => {
    // The same recovery one phase earlier: the connection is published to the
    // cancel path as soon as the channel opens, so a partner who answers ICE and
    // then never completes the handshake is cut the same way a mid-payload stall
    // is, rather than parking until the inactivity budget expires.
    const { mc, close, stalled } = makeStalledExchangeMc();
    mockedOpen.mockResolvedValue(mc);
    const { peer } = acquireResources();
    mockedAuthenticate.mockReturnValueOnce(stalled);
    const controller = new AbortController();

    const running = runDriver(controller.signal);
    await tick();
    // The stall stands and nothing is torn down: the cancel below is what
    // reaches it.
    expect(mockedAuthenticate).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    controller.abort();

    await expect(running).rejects.toThrow("connection closed");
    expect(close).toHaveBeenCalled();
    expect(peer.disconnect).toHaveBeenCalled();
    // Nothing stamped this run a success: the cut landed ahead of the exchange.
    expect(mockedRunExchange).not.toHaveBeenCalled();
    expect(mockedAppendDisclosure).not.toHaveBeenCalled();
  });

  test("a cancel that arrived while the channel was opening cuts the exchange too", async () => {
    // An aborted signal never fires its listener again, so a cancel arriving
    // before there was a connection to close has to be read once more when one
    // exists -- otherwise this run exchanges with the partner and holds the
    // record's lock across it, having already been cancelled.
    const { mc, close, stalled } = makeStalledExchangeMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockReturnValueOnce(stalled);
    const controller = new AbortController();
    controller.abort();

    await expect(runDriver(controller.signal)).rejects.toThrow(
      "connection closed",
    );

    expect(close).toHaveBeenCalled();
  });

  test("runs the exchange on the AEAD-wrapped connection: its frames cross as envelopes, and teardown closes it", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const { secure, partnerRaw, open } = await aeadWrappedPipe();
    mockedAuthenticate.mockResolvedValueOnce(wrappedHandshake(secure));
    const outbound = { probe: "cleartext-marker" };
    const wire: Array<unknown> = [];
    mockedRunExchange.mockImplementationOnce(async (connection) => {
      await connection.send(outbound);
      wire.push(await partnerRaw.receive());
      return minimalExchangeResult({
        partnerTerms: getDefaultLinkageTerms("Managed re-run partner fixture"),
      });
    });

    await expect(
      runDriver(new AbortController().signal),
    ).resolves.toMatchObject({ exchange: OUTPUTS });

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

  test("a tampered envelope ends the run with the security failure and nothing after it is processed", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const { secure, partnerRaw, seal } = await aeadWrappedPipe();
    mockedAuthenticate.mockResolvedValueOnce(wrappedHandshake(secure));
    const processed: Array<unknown> = [];
    mockedRunExchange.mockImplementationOnce(async (connection) => {
      for (;;) processed.push(await connection.receive());
    });
    const [first, second] = await seal([{ round: 1 }, { round: 2 }]);
    const tampered = first.slice();
    tampered[tampered.length - 1] ^= 0x01;
    await partnerRaw.send(tampered);
    await partnerRaw.send(second);

    const rejection = await runDriver(new AbortController().signal).catch(
      (error: unknown) => error,
    );

    expect(rejection).toBeInstanceOf(ConnectionError);
    expect((rejection as ConnectionError).kind).toBe("security");
    expect(processed).toEqual([]);
    expect(mockedBuildRunOutputs).not.toHaveBeenCalled();
    // The wrapper stays failed, so the intact frame queued behind the
    // tampered one is never delivered.
    await expect(secure.receive()).rejects.toBe(rejection);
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
    "$name ends the run with the security failure and nothing after it is processed",
    async ({ frames, delivered }) => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      const { secure, partnerRaw, seal } = await aeadWrappedPipe();
      mockedAuthenticate.mockResolvedValueOnce(wrappedHandshake(secure));
      const processed: Array<unknown> = [];
      mockedRunExchange.mockImplementationOnce(async (connection) => {
        for (;;) processed.push(await connection.receive());
      });
      const [first, second] = await seal([{ round: 1 }, { round: 2 }]);
      for (const frame of frames(first, second)) await partnerRaw.send(frame);

      const rejection = await runDriver(new AbortController().signal).catch(
        (error: unknown) => error,
      );

      expect(rejection).toBeInstanceOf(ConnectionError);
      expect((rejection as ConnectionError).kind).toBe("security");
      expect(processed).toEqual(delivered);
      expect(mockedBuildRunOutputs).not.toHaveBeenCalled();
      await expect(secure.receive()).rejects.toBe(rejection);
    },
  );

  test("a cancel during the exchange closes the AEAD-wrapped connection", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const { secure } = await aeadWrappedPipe();
    mockedAuthenticate.mockResolvedValueOnce(wrappedHandshake(secure));
    mockedRunExchange.mockImplementationOnce(async (connection) => {
      await connection.receive();
      throw new Error("the exchange went on past the cancel");
    });
    const controller = new AbortController();

    const running = runDriver(controller.signal);
    await vi.waitFor(() => expect(mockedRunExchange).toHaveBeenCalled());
    controller.abort();

    await expect(running).rejects.toMatchObject({ kind: "closed" });
    await expect(secure.send({})).rejects.toMatchObject({ kind: "usage" });
  });

  test("yields its outputs on a run cancelled during the drain", async () => {
    // The cancel case of the same rule: the drain is cut by the signal rather
    // than run to the ceiling, and either way the outputs are already out.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const controller = new AbortController();

    const running = runDriver(controller.signal);
    controller.abort();

    await expect(running).resolves.toMatchObject({ exchange: OUTPUTS });
  });

  test("a PSI library that fails to load stops the run before it connects", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    vi.mocked(loadPsiBackend).mockRejectedValueOnce(
      new Error("the PSI library did not load"),
    );

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "the PSI library did not load",
    );

    expect(beginManagedRendezvous).not.toHaveBeenCalled();
    expect(mockedOpen).not.toHaveBeenCalled();
    expect(mockedAuthenticate).not.toHaveBeenCalled();
  });

  test("frees the broker id before a handshake failure reaches the caller", async () => {
    // The two halves the teardown's order buys, in the one moment they are both
    // visible: the lock is released (the failure is out) with the record's
    // rendezvous id already free, so the retry that derives the same id from the
    // unrotated secret is not refused as taken -- and the drain that the id
    // would otherwise have waited on is still in flight.
    const { mc, close } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    const { peer } = acquireResources();
    mockedAuthenticate.mockRejectedValueOnce(new Error("handshake refused"));

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "handshake refused",
    );

    expect(peer.disconnect).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test("finishes a failed handshake's drain after the failure reaches the caller", async () => {
    // Freeing the id first must not mean abandoning the drain behind it: the
    // parked close is still the teardown's to finish, so a fault it raises once
    // the failure is already out lands in the teardown's own handler rather than
    // escaping as an unhandled rejection.
    const { mc, failDrain } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedAuthenticate.mockRejectedValueOnce(new Error("handshake refused"));
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "handshake refused",
    );
    failDrain(new Error("close failed"));
    await tick();

    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  test("tears a never-opened channel down before the failure propagates", async () => {
    // The already-broken connection: no wrapper materialized, so the teardown
    // hard-closes the raw channel and frees the broker id with no drain to wait
    // on -- both settled by the time the failure reaches the caller, since
    // nothing on that path suspends.
    mockedOpen.mockRejectedValueOnce(new Error("channel never opened"));
    const { peer, conn } = acquireResources();

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "channel never opened",
    );

    expect(conn.close).toHaveBeenCalledTimes(1);
    expect(peer.disconnect).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["ceiling", FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_WARNING],
    ["peer-gone", FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING],
    ["channel-not-open", FINAL_FRAME_UNCONFIRMED_LINK_LOST_WARNING],
  ] as const)(
    "tells the operator when the close ends on %s",
    async (outcome, expected) => {
      // The gap this pins: a recurring run's close outcome reached nobody, so the
      // one population that cannot watch the exchange happen was never told its
      // partner may not have taken the final frame. The wording is the run
      // vocabulary's, unchanged from the one-shot path -- an exit that ran the
      // wait out and one that lost the link say different things about the
      // partner's copy.
      const { mc, release } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      const onWarning = vi.fn();

      await runDriver(new AbortController().signal, onWarning);
      reportCloseOutcome(outcome);
      release();
      await tick();

      expect(onWarning.mock.calls).toEqual([[expected]]);
    },
  );

  test("says nothing when the peer's own close ends the wait", async () => {
    // The peer's close IS the delivery signal, so the run that got it has nothing
    // to report: a notice here would put a doubt on the one exit that resolves it.
    const { mc, release } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const onWarning = vi.fn();

    await runDriver(new AbortController().signal, onWarning);
    reportCloseOutcome("peer-closed");
    release();
    await tick();

    expect(onWarning).not.toHaveBeenCalled();
  });

  test.each(["ceiling", "peer-gone", "channel-not-open"] as const)(
    "withholds a %s notice from a failed handshake's close",
    async (outcome) => {
      // The failed handshake's teardown drains a close of its own, whose wait ends
      // exactly the way a completed run's does. Both notices speak for a run that
      // succeeded here ("Your own results are complete"), so this one drains that
      // close and says nothing -- the failure has told the operator something
      // stronger already.
      const { mc, release } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      mockedAuthenticate.mockRejectedValueOnce(new Error("handshake refused"));
      const onWarning = vi.fn();

      await expect(
        runDriver(new AbortController().signal, onWarning),
      ).rejects.toThrow("handshake refused");
      reportCloseOutcome(outcome);
      release();
      await tick();

      expect(onWarning).not.toHaveBeenCalled();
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
      // A cancel cuts the close's wait rather than letting it run out, and the
      // teardown behind the cancel ends the same close without a delivery signal
      // either way -- a partner notice on a run the operator stopped is noise.
      const { mc, release } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      const controller = new AbortController();
      const onWarning = vi.fn();

      await runDriver(controller.signal, onWarning);
      controller.abort();
      reportCloseOutcome(outcome);
      release();
      await tick();

      expect(onWarning).not.toHaveBeenCalled();
    },
  );
});

describe("a run of an exchange saved over SFTP", () => {
  const SFTP_RECORD = {
    ...RECORD,
    side: "inviter",
    sftpRelayUrl: "wss://relay.example.org/sftp",
    exchangeFile: { connection: { channel: "sftp" } },
  } as unknown as RunnableManagedExchangeRecord;

  function sftpConnection(
    handshakeRole: HandshakeRole | undefined,
    refusal?: HostKeyRefusedError,
  ) {
    const { mc, close } = makeParkedCloseMc();
    const abortMarker = {
      arm: vi.fn(() => Promise.resolve()),
      write: vi.fn(() => Promise.resolve()),
      seal: vi.fn(),
    };
    const release = vi.fn();
    vi.mocked(openManagedSftpRunConnection).mockResolvedValueOnce({
      connection: mc,
      release,
      ...(handshakeRole !== undefined && { handshakeRole }),
      channel: "sftp",
      abortMarker,
      refusedHostKey: () => Promise.resolve(refusal),
    });
    return { mc, close, release, abortMarker };
  }

  test.each(["initiator", "responder"] as const)(
    "begins the key exchange and authenticates in the %s role the shared directory assigned, with no rendezvous",
    async (handshakeRole) => {
      const { mc, abortMarker } = sftpConnection(handshakeRole);
      const confirmPresentedKey = vi.fn(() => Promise.resolve(true));
      const onServerRefusalWait = vi.fn();

      await runManagedExchangeInBrowser({
        record: SFTP_RECORD,
        source: SOURCE,
        signal: new AbortController().signal,
        urls: URLS,
        confirmPresentedKey,
        onServerRefusalWait,
      });

      expect(openManagedSftpRunConnection).toHaveBeenCalledWith(
        SFTP_RECORD,
        expect.objectContaining({ confirmPresentedKey, onServerRefusalWait }),
      );
      expect(beginKeyExchange).toHaveBeenCalledWith(handshakeRole);
      expect(mockedAuthenticate).toHaveBeenCalledWith(
        mc,
        handshakeRole,
        RECORD.sharedSecret,
        undefined,
        undefined,
        undefined,
      );
      expect(abortMarker.arm).toHaveBeenCalledWith(
        expect.any(Uint8Array),
        handshakeRole,
      );
      expect(abortMarker.write).not.toHaveBeenCalled();
      expect(mockedRendezvous).not.toHaveBeenCalled();
      expect(managedRunRelayPlan).not.toHaveBeenCalled();
      expect(managedRelayRegistrarForRun).not.toHaveBeenCalled();
    },
  );

  test.each([
    ["initiator", { local: "previous", partner: "current" }],
    ["responder", { local: "current", partner: "previous" }],
  ] as const)(
    "a heal in the %s role states the SFTP note, which names no party",
    async (handshakeRole, secretUsed) => {
      const { mc } = sftpConnection(handshakeRole);
      mockedAuthenticate.mockResolvedValueOnce({
        ...wrappedHandshake(mc),
        secretUsed,
      });
      mockedRunExchange.mockImplementationOnce(async (...args) => {
        await args[3].rotation?.partnerStored?.();
        return minimalExchangeResult({
          partnerTerms: getDefaultLinkageTerms("Managed re-run partner"),
        });
      });
      const onWarning = vi.fn();

      await runDriver(new AbortController().signal, onWarning, SFTP_RECORD);

      const notes = onWarning.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.includes("another copy"));
      expect(notes).toEqual([
        expect.stringContaining(
          "re-invite your partner, or ask them to re-invite you",
        ),
      ]);
      expect(notes[0]).not.toMatch(/one-off|cut off before/);
    },
  );

  test("an initiator that could not remove the previous secret finishes with the notice and leaves the partner no abort marker", async () => {
    const { abortMarker } = sftpConnection("initiator");
    mockedRunExchange.mockImplementationOnce(
      runExchangeWithFailedRemoval(() =>
        minimalExchangeResult({
          partnerTerms: getDefaultLinkageTerms("Managed re-run partner"),
        }),
      ),
    );
    const onWarning = vi.fn();

    await runDriver(new AbortController().signal, onWarning, SFTP_RECORD);

    expect(
      onWarning.mock.calls.filter(
        ([message]) => message === PREVIOUS_SECRET_KEPT_RUN_NOTICE,
      ),
    ).toHaveLength(1);
    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  describe("a host key refused as the run closes", () => {
    const REFUSAL = markFailureCause(new HostKeyRefusedError("refused"), {
      kind: "sftp-host-key-changed",
      presented: `SHA256:${"k".repeat(43)}`,
    });
    const NOTICE = hostKeyRefusedAtCloseNotice(REFUSAL, undefined);

    const stated = async (run: (onWarning: () => void) => Promise<unknown>) => {
      const onWarning = vi.fn();
      const error = await run(onWarning).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      return {
        error,
        times: onWarning.mock.calls.filter(([message]) => message === NOTICE)
          .length,
      };
    };
    const running = (onWarning: () => void) =>
      runDriver(new AbortController().signal, onWarning, SFTP_RECORD);

    test("is a warning on a completed run", async () => {
      sftpConnection("initiator", REFUSAL);
      expect(await stated(running)).toEqual({ error: undefined, times: 1 });
    });

    test("is a warning on a run that failed for another reason, in the exchange or before it", async () => {
      const fault = new Error("the link dropped");
      sftpConnection("initiator", REFUSAL);
      mockedRunExchange.mockRejectedValueOnce(fault);
      expect(await stated(running)).toEqual({ error: fault, times: 1 });
      sftpConnection("initiator", REFUSAL);
      mockedAuthenticate.mockRejectedValueOnce(fault);
      expect(await stated(running)).toEqual({ error: fault, times: 1 });
    });

    test("adds nothing to a run that ended on it", async () => {
      sftpConnection("initiator", REFUSAL);
      mockedRunExchange.mockRejectedValueOnce(REFUSAL);
      expect(await stated(running)).toEqual({ error: REFUSAL, times: 0 });
      sftpConnection("initiator", REFUSAL);
      mockedAuthenticate.mockRejectedValueOnce(REFUSAL);
      expect(await stated(running)).toEqual({ error: REFUSAL, times: 0 });
    });
  });

  test("a fault in the exchange writes the abort marker for the waiting partner", async () => {
    const { abortMarker } = sftpConnection("initiator");
    mockedRunExchange.mockRejectedValueOnce(new Error("the link dropped"));

    await expect(
      runDriver(new AbortController().signal, undefined, SFTP_RECORD),
    ).rejects.toThrow("the link dropped");

    expect(abortMarker.write).toHaveBeenCalledTimes(1);
  });

  test("a cancel during the exchange writes the abort marker once, before the session closes", async () => {
    const { abortMarker, release } = sftpConnection("initiator");
    const controller = new AbortController();
    mockedRunExchange.mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new Error("the connection closed"));
    });

    await expect(
      runDriver(controller.signal, undefined, SFTP_RECORD),
    ).rejects.toThrow();

    expect(abortMarker.write).toHaveBeenCalledTimes(1);
    expect(abortMarker.write.mock.invocationCallOrder[0]).toBeLessThan(
      release.mock.invocationCallOrder[0],
    );
    expect(abortMarker.write.mock.invocationCallOrder[0]).toBeLessThan(
      abortMarker.seal.mock.invocationCallOrder[0],
    );
  });

  test("a cancel after the exchange completed writes no abort marker", async () => {
    const { abortMarker } = sftpConnection("initiator");
    const controller = new AbortController();
    mockedBuildRunOutputs.mockImplementationOnce(() => {
      controller.abort();
      throw new Error("the outputs could not be built");
    });

    await expect(
      runDriver(controller.signal, undefined, SFTP_RECORD),
    ).rejects.toThrow();

    expect(controller.signal.aborted).toBe(true);
    expect(abortMarker.seal).toHaveBeenCalled();
    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  test("the partner's own abort is not answered with one", async () => {
    const { abortMarker } = sftpConnection("initiator");
    mockedRunExchange.mockRejectedValueOnce(
      new Error("the round stopped", { cause: new PeerAbortError() }),
    );

    await expect(
      runDriver(new AbortController().signal, undefined, SFTP_RECORD),
    ).rejects.toThrow("the round stopped");

    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  test("a fault after the exchange completed writes no abort marker", async () => {
    const { abortMarker } = sftpConnection("initiator");
    mockedBuildRunOutputs.mockImplementationOnce(() => {
      throw new Error("the outputs could not be built");
    });

    await expect(
      runDriver(new AbortController().signal, undefined, SFTP_RECORD),
    ).rejects.toThrow("the outputs could not be built");

    expect(mockedRunExchange).toHaveBeenCalledTimes(1);
    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  test("the partner's data refused after the exchange completed is raised as unusable, with no abort marker", async () => {
    const { abortMarker } = sftpConnection("initiator");
    const refusal = new PartnerProtocolRefusalError("a missing row");
    mockedBuildRunOutputs.mockImplementationOnce(() => {
      throw refusal;
    });

    const error: unknown = await runDriver(
      new AbortController().signal,
      undefined,
      SFTP_RECORD,
    ).catch((raised: unknown) => raised);

    expect(error).toBeInstanceOf(ManagedPartnerDataUnusableError);
    expect((error as Error).cause).toBe(refusal);
    expect(abortMarker.write).not.toHaveBeenCalled();
  });

  test("the partner's data refused before the exchange completed is raised unchanged", async () => {
    const { abortMarker } = sftpConnection("initiator");
    const refusal = new PartnerProtocolRefusalError("a missing row");
    mockedRunExchange.mockRejectedValueOnce(refusal);

    await expect(
      runDriver(new AbortController().signal, undefined, SFTP_RECORD),
    ).rejects.toBe(refusal);

    expect(abortMarker.write).toHaveBeenCalledTimes(1);
  });

  test("a connection that assigned no role stops the run before the key exchange, without taking one from the side", async () => {
    const { close, release } = sftpConnection(undefined);

    await expect(
      runDriver(new AbortController().signal, undefined, SFTP_RECORD),
    ).rejects.toThrow(InternalConsistencyError);

    expect(beginKeyExchange).not.toHaveBeenCalled();
    expect(mockedAuthenticate).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("a first round over the per-set maximum", () => {
  // A scheduled run meets this refusal with nobody watching, so it reaches the
  // classifier as the same error, and the state it lands on names splitting
  // the input rather than a retry that sends the same set again.
  const FIRST_ROUND_REFUSAL = new RoundSetLimitError(
    "Too large to send: the first linkage key gives you at least " +
      "17000000 values to send, over the 16777216 one PSI set can hold. " +
      "Nothing was sent.",
    "over-set-maximum",
  );

  /** The state the run surface shows for `rejection`, classified the way the
   * launch surface does against a record this run stamped. */
  function shownFor(rejection: unknown, dataExchangeStarted: boolean) {
    const stamped = {
      ...RECORD,
      lastRun: {
        at: "2026-07-14T09:00:00.000Z",
        outcome: "failed" as const,
        failureKind: "too-large" as const,
      },
    };
    return classifyManagedRunFailure(
      rejection,
      { atLaunch: RECORD, afterRun: stamped },
      undefined,
      Date.parse("2026-07-14T12:00:00.000Z"),
      dataExchangeStarted,
    );
  }

  test("the first-round refusal stops the run before any connection", async () => {
    vi.mocked(assertFirstRoundWithinSetMaximum).mockImplementationOnce(() => {
      throw FIRST_ROUND_REFUSAL;
    });
    acquireResources();

    const rejection = await runDriver(new AbortController().signal).catch(
      (error: unknown) => error,
    );

    expect(rejection).toBe(FIRST_ROUND_REFUSAL);
    expect(mockedRendezvous).not.toHaveBeenCalled();
    const shown = shownFor(rejection, false);
    expect([shown.kind, shown.message]).toEqual([
      "too-large",
      FIRST_ROUND_REFUSAL.message,
    ]);
    expect(managedRunRetryable(shown)).toBe(false);
  });
});

describe("the peer-wait bound", () => {
  /** The options each half of the inviter's rendezvous was called with: the
   * acquisition that registers the peer, and the inbound wait that follows it. */
  function rendezvousOptions() {
    return {
      acquisition: mockedRendezvous.mock.calls[0][1],
      inboundWait: mockedWaitForIncoming.mock.calls[0][1],
    };
  }

  test("is left to the flows' own default when the caller supplies none", async () => {
    // The confinement this pins: the ONE producer of a bound is the scheduled
    // runner's window policy, and every other caller -- the attended surface
    // included -- leaves both waits on the shared human-timescale budget. The
    // options are matched exactly rather than by value, because a driver that
    // filled the bound in from a default of its own would produce the same
    // numbers here while taking the choice away from the policy that owns it.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources("inviter");
    const controller = new AbortController();

    await runDriver(controller.signal, undefined, recordForSide("inviter"));

    expect(rendezvousOptions().acquisition).toEqual({
      signal: expect.any(AbortSignal),
      relayPlan: { relaysLeftOut: [], websocketRelays: [] },
      onIdHeld: expect.any(Function),
      onIdFreed: expect.any(Function),
      onPartnerReached: expect.any(Function),
    });
    expect(rendezvousOptions().inboundWait).toEqual({
      signal: expect.any(AbortSignal),
      onPartnerReached: expect.any(Function),
    });
  });

  test("reaches both halves of the rendezvous when the caller supplies one", async () => {
    // A run that bounded only one half would keep waiting past the window's
    // close on the other, which is the wait a scheduled run's whole no-show
    // bookkeeping is read off.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources("inviter");
    const controller = new AbortController();

    await runDriver(
      controller.signal,
      undefined,
      recordForSide("inviter"),
      90_000,
    );

    expect(rendezvousOptions().acquisition).toEqual({
      signal: expect.any(AbortSignal),
      relayPlan: { relaysLeftOut: [], websocketRelays: [] },
      onIdHeld: expect.any(Function),
      onIdFreed: expect.any(Function),
      onPartnerReached: expect.any(Function),
      peerWaitTimeoutMs: 90_000,
    });
    expect(rendezvousOptions().inboundWait).toEqual({
      signal: expect.any(AbortSignal),
      onPartnerReached: expect.any(Function),
      timeoutMs: 90_000,
    });
  });

  test("a held id is stated as a run notice, and its retry is taken from the inviter's wait", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources("inviter");
    const acquired = await mockedRendezvous(
      recordForSide("inviter"),
      {} as never,
    );
    mockedRendezvous.mockClear();
    const heldMs = 40_000;
    let clock: { mockRestore: () => void } | undefined;
    mockedRendezvous.mockImplementationOnce((_record, options) => {
      const refusedAt = Date.now();
      clock = vi.spyOn(Date, "now").mockReturnValue(refusedAt);
      options.onIdHeld?.();
      clock.mockRestore();
      clock = vi.spyOn(Date, "now").mockReturnValue(refusedAt + heldMs);
      return Promise.resolve(acquired);
    });
    const notices: Array<string> = [];

    try {
      await runDriver(
        new AbortController().signal,
        (message) => notices.push(message),
        recordForSide("inviter"),
        90_000,
      );
    } finally {
      clock?.mockRestore();
    }

    expect(notices).toEqual([HELD_ID_RUN_NOTICE]);
    expect(rendezvousOptions().inboundWait?.timeoutMs).toBe(90_000 - heldMs);
  });
});

describe("a partner that is reached", () => {
  test.each([
    { run: "live", cancelled: false, calls: 1 },
    { run: "cancelled", cancelled: true, calls: 0 },
  ])(
    "by the inviter's wait is reported $calls times to the caller of a $run run",
    async ({ cancelled, calls }) => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources("inviter");
      const controller = new AbortController();
      const onPartnerReached = vi.fn();
      mockedWaitForIncoming.mockImplementationOnce((_peer, options) => {
        if (cancelled) controller.abort();
        options?.onPartnerReached?.();
        return Promise.reject(new Error("stopped there"));
      });

      await runManagedExchangeInBrowser({
        record: recordForSide("inviter"),
        source: SOURCE,
        signal: controller.signal,
        urls: URLS,
        onPartnerReached,
      }).catch(() => undefined);

      expect(onPartnerReached).toHaveBeenCalledTimes(calls);
    },
  );
});

describe("naming the input columns a saved run does not send", () => {
  /** The notices of a run over a stored exchange whose terms are `terms`,
   * whose input file holds an undeclared `region`. */
  async function noticesUnder(terms: LinkageTerms): Promise<Array<string>> {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    vi.mocked(prepareManagedRerunExchange).mockReturnValueOnce({
      ...minimalPreparedExchange({ linkageTerms: terms }),
      undeclaredColumns: ["region"],
    });
    const notices: Array<string> = [];
    await runDriver(
      new AbortController().signal,
      (message) => notices.push(message),
      {
        ...RECORD,
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: terms,
          metadata: [],
        }),
      },
    );
    return notices;
  }

  test("points at the page's column choice where the page offers it, and at a new exchange where it does not", async () => {
    const terms = getDefaultLinkageTerms("Managed re-run fixture");
    expect(await noticesUnder(terms)).toEqual([
      undeclaredColumnsRunNotice(
        { linkageTerms: terms, undeclaredColumns: ["region"] },
        SAVED_UNDECLARED_COLUMNS_REMEDY,
      ),
    ]);
    expect(
      await noticesUnder({
        ...terms,
        output: { expectsOutput: true, shareWithPartner: false },
      }),
    ).toEqual([
      undeclaredColumnsRunNotice(
        { linkageTerms: terms, undeclaredColumns: ["region"] },
        SAVED_WITHOUT_COLUMN_CHOICE_REMEDY,
      ),
    ]);
  });
});

describe("naming what the agreed terms resolved to", () => {
  /** Drive the library's pre-round call site with one resolved shape, then
   * finish the run. `runExchange` is mocked here, so this is the call site a
   * real run fires after the terms exchange completes. */
  function exchangeConfirming(runShape: ResolvedRunShape) {
    const partnerTerms = getDefaultLinkageTerms(
      "Confirmed-terms partner fixture",
    );
    mockedRunExchange.mockImplementationOnce(
      (
        _conn: unknown,
        _role: unknown,
        _prepared: unknown,
        options: {
          onProtocolConfirmed?: RunExchangeOptions["onProtocolConfirmed"];
        },
      ) => {
        options.onProtocolConfirmed?.(partnerTerms, "receiver", runShape);
        return Promise.resolve(minimalExchangeResult({ partnerTerms }));
      },
    );
  }

  /** Run the driver capturing both slots the protocol-confirmation callback
   * reports through: the notice slot, and the status slot the resolved pair
   * takes. */
  async function runCapturingBothSlots(signal: AbortSignal) {
    const onWarning = vi.fn();
    const onResolvedMatching = vi.fn();
    const onPairTableFactors = vi.fn();
    await runManagedExchangeInBrowser({
      record: RECORD,
      source: SOURCE,
      signal,
      urls: URLS,
      onWarning,
      onResolvedMatching,
      onPairTableFactors,
    });
    return { onWarning, onResolvedMatching, onPairTableFactors };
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
    partnerRecordCount: 3164,
    localExpectsOutput: true,
    partnerAssociationTableWithheld: false,
  };

  test("raises both notices to the caller's notice slot", async () => {
    // The seat this covers has nobody watching, so the notice is the whole
    // signal: a standing set of terms resolving to a deduplicating cardinality --
    // or projecting a pair table past the advisory bound -- would otherwise widen
    // the run with nothing said. Composed by the library, so this seat and the
    // attended one cannot drift into two wordings of the one fact.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    exchangeConfirming(OVER_BOUND_SHAPE);
    const { cardinalityNotice, pairTableAdvisory } =
      describeResolvedRunShape(OVER_BOUND_SHAPE);

    const { onWarning, onResolvedMatching } = await runCapturingBothSlots(
      new AbortController().signal,
    );

    expect(onWarning.mock.calls).toEqual([
      [cardinalityNotice],
      [pairTableAdvisory],
    ]);
    expect(onResolvedMatching.mock.calls).toEqual([
      [matchingOf(OVER_BOUND_SHAPE)],
    ]);
  });

  test("reports the two declared counts where their product is the pair table", async () => {
    // What an unattended run keeps beside its results, so the next visit can
    // project the size of the result a further run on these terms produces. The
    // counts are the DECLARED ones, which both parties hold for each other.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    exchangeConfirming(OVER_BOUND_SHAPE);

    const { onPairTableFactors } = await runCapturingBothSlots(
      new AbortController().signal,
    );

    expect(onPairTableFactors.mock.calls).toEqual([
      [{ local: 3163, partner: 3164 }],
    ]);
  });

  test("states the resolved matching alone on a one-to-one run within the bound", async () => {
    // The cardinality notice and the projection advisory both stay off this
    // shape, so an ordinary re-run raises no notice at all and the pair the two
    // parties presented is the whole of what this callback reports.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const shape: ResolvedRunShape = {
      cardinality: "one-to-one",
      localDeduplicate: false,
      partnerDeduplicate: false,
      localRecordCount: 3163,
      localDeclaredRecordCount: 3163,
      partnerRecordCount: 3164,
      localExpectsOutput: true,
      partnerAssociationTableWithheld: false,
    };
    exchangeConfirming(shape);

    const { onWarning, onResolvedMatching } = await runCapturingBothSlots(
      new AbortController().signal,
    );

    expect(onWarning).not.toHaveBeenCalled();
    expect(onResolvedMatching.mock.calls).toEqual([[matchingOf(shape)]]);
  });

  test("reports no counts under a cardinality one record count bounds", async () => {
    // Only many-to-many makes the table the two counts' product; under the rest
    // there is nothing to project, and a product reported anyway would warn
    // about a result the run cannot produce.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    exchangeConfirming({
      ...OVER_BOUND_SHAPE,
      cardinality: "many-to-one",
      partnerDeduplicate: false,
    });

    const { onPairTableFactors } = await runCapturingBothSlots(
      new AbortController().signal,
    );

    expect(onPairTableFactors).not.toHaveBeenCalled();
  });

  test("drops the notices on a run the operator already stopped", async () => {
    // The live gate every call site of this wiring takes: a cancelled run's notices
    // are noise, and the caller's surface may be gone. The resolved pair takes the
    // same gate -- the surface that would state it is gone with the rest.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    exchangeConfirming(OVER_BOUND_SHAPE);
    const controller = new AbortController();
    controller.abort();

    const { onWarning, onResolvedMatching, onPairTableFactors } =
      await runCapturingBothSlots(controller.signal);

    expect(onWarning).not.toHaveBeenCalled();
    expect(onResolvedMatching).not.toHaveBeenCalled();
    expect(onPairTableFactors).not.toHaveBeenCalled();
  });
});

test.each<[string, RunOutputs, ReturnType<typeof matchedRecordsOf>]>([
  [
    "a result table gives its rows",
    { kind: "matched", resultsUrl: "blob:results", matchedRecordCount: 0 },
    { count: 0 },
  ],
  [
    "a count this browser computed",
    { kind: "counted", intersectionCount: 41 } as RunOutputs,
    { count: 41 },
  ],
  [
    "a count the partner reported",
    {
      kind: "counted",
      intersectionCount: 41,
      countReportedByPartner: true,
    },
    { count: 41, reportedByPartner: true },
  ],
  [
    "a result only the partner receives gives none",
    { kind: "withheld" },
    undefined,
  ],
])("the matched records kept of a run: %s", (_name, outputs, kept) => {
  expect(matchedRecordsOf(outputs)).toEqual(kept);
});

describe("filing the run's disclosure", () => {
  /** Make this run's exchange produce a real self-attested record, the way a
   * completed exchange does. Only the audit fields the assertions read are
   * overridden: the rest is the mocked outputs builder's business, not
   * this run's. */
  async function exchangeYieldsRecord() {
    const record = await disclosureRecord();
    mockedRunExchange.mockResolvedValueOnce(
      minimalExchangeResult({
        partnerTerms: getDefaultLinkageTerms(
          "Disclosure-record partner fixture",
        ),
        audit: {
          record,
          keys: {
            version: "alcove-exchange-keys/v1",
            salts: {
              localPayloadSent: "local-payload-salt",
              partnerPayloadReceived: "partner-payload-salt",
            },
          },
        },
      }),
    );
    return record;
  }

  test.each([true, false])(
    "hands the caller the record with its keys, once, and whether it was filed (%s)",
    async (filed) => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      const record = await exchangeYieldsRecord();
      if (!filed)
        mockedAppendDisclosure.mockRejectedValueOnce(
          new Error("quota exceeded"),
        );
      const logged = vi.spyOn(log, "error").mockImplementation(() => {});
      const onDisclosureRecord = vi.fn();

      await runManagedExchangeInBrowser({
        record: RECORD,
        source: SOURCE,
        signal: new AbortController().signal,
        urls: URLS,
        onDisclosureRecord,
      });

      expect(onDisclosureRecord).toHaveBeenCalledExactlyOnceWith(
        {
          record,
          keys: expect.objectContaining({
            version: "alcove-exchange-keys/v1",
          }) as unknown,
        },
        filed,
      );
      logged.mockRestore();
    },
  );

  test("files this run's record against this exchange, once", async () => {
    // The gap this closes: a run that completes with nobody present had nowhere to
    // leave a record of what it disclosed, the completion download being an
    // attended affordance.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const record = await exchangeYieldsRecord();
    const onWarning = vi.fn();

    await runDriver(new AbortController().signal, onWarning);

    expect(mockedAppendDisclosure.mock.calls).toEqual([[RECORD.id, record]]);
    // The entry is in the accounting, so there is no loss to state -- and
    // nothing for the next visit to read, which a note would assert.
    expect(onWarning).not.toHaveBeenCalled();
    expect(mockedNoteUnfiled).not.toHaveBeenCalled();
  });

  test("files the record of a completed run whose partner's data could not be used", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const record = await exchangeYieldsRecord();
    mockedBuildRunOutputs.mockImplementationOnce(() => {
      throw new PartnerProtocolRefusalError("a missing row");
    });

    await expect(
      runDriver(new AbortController().signal),
    ).rejects.toBeInstanceOf(ManagedPartnerDataUnusableError);

    expect(mockedAppendDisclosure.mock.calls).toEqual([[RECORD.id, record]]);
  });

  test("files the disclosure before the run yields its outputs", async () => {
    // A tab closed on the completion screen must not be what decides whether the
    // disclosure was recorded, so the entry is written before the outputs are yielded.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    await exchangeYieldsRecord();
    let fileEntry: (() => void) | undefined;
    mockedAppendDisclosure.mockReturnValueOnce(
      new Promise((resolve) => {
        fileEntry = () => resolve("written");
      }),
    );
    let settled = false;

    const running = runDriver(new AbortController().signal).then((result) => {
      settled = true;
      return result;
    });
    await tick();
    expect(settled).toBe(false);

    fileEntry?.();
    await expect(running).resolves.toMatchObject({ exchange: OUTPUTS });
  });

  test("files the completed run's record when building its outputs throws", async () => {
    // The exchange completed, so the disclosure happened and the entry is owed;
    // a local step failing after it does not decide whether the entry exists.
    // That failure is not one the library raised, so the stopped-run path
    // recovers no record from it and files no second entry.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const record = await exchangeYieldsRecord();
    mockedBuildRunOutputs.mockImplementationOnce(() => {
      throw new Error("results blob failed");
    });

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "results blob failed",
    );

    expect(mockedAppendDisclosure.mock.calls).toEqual([[RECORD.id, record]]);
    expect(record.outcome).toBe("completed");
  });

  test("files nothing and raises nothing when the run reports no record and no loss", async () => {
    // There is nothing to file, and inventing an entry would attest a record that
    // does not exist. The library reports no unbuilt record either, so the
    // notice stays unraised rather than asserting a disclosure this run cannot
    // show happened.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const onWarning = vi.fn();

    await runDriver(new AbortController().signal, onWarning);

    expect(mockedAppendDisclosure).not.toHaveBeenCalled();
    expect(onWarning).not.toHaveBeenCalled();
  });

  test("raises its own notice when the completed run's record could not be built", async () => {
    // The disclosure happened and the library could not produce the record for
    // it, so there is nothing to file and the accounting stays short an entry.
    // The library states the cause on the operator log, which an unattended run
    // discards, so the consequence is raised where the run's other notices go.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockResolvedValueOnce(
      minimalExchangeResult({ recordOwedButUnbuilt: true }),
    );
    const onWarning = vi.fn();

    const result = await runDriver(new AbortController().signal, onWarning);

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 3 });
    expect(mockedAppendDisclosure).not.toHaveBeenCalled();
    expect(onWarning.mock.calls).toEqual([[DISCLOSURE_RECORD_UNBUILT_WARNING]]);
    // Not the failed-filing notice: nothing reached the accounting to be saved,
    // so a notice pointing at a record download would name a file that was never
    // built.
    expect(DISCLOSURE_RECORD_UNBUILT_WARNING).not.toBe(
      DISCLOSURE_NOT_FILED_WARNING,
    );
  });

  test("raises the unbuilt-record notice when the run's outputs also fail to build", async () => {
    // The completion surface is where a run's results and their record download
    // are offered, and this run reaches neither: the notice is raised before the
    // outputs are built, so it does not depend on a surface that never renders.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockResolvedValueOnce(
      minimalExchangeResult({ recordOwedButUnbuilt: true }),
    );
    mockedBuildRunOutputs.mockImplementationOnce(() => {
      throw new Error("results blob failed");
    });
    const onWarning = vi.fn();

    await expect(
      runDriver(new AbortController().signal, onWarning),
    ).rejects.toThrow("results blob failed");

    expect(onWarning.mock.calls).toEqual([[DISCLOSURE_RECORD_UNBUILT_WARNING]]);
  });

  test("a failed filing is noted for the next visit, with the run's record", async () => {
    // The notice below needs somebody present. A scheduled run has nobody, so the
    // shortfall is left where the exchange's own page reads it, holding the
    // record the next visit can file.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const record = await exchangeYieldsRecord();
    mockedAppendDisclosure.mockRejectedValueOnce(new Error("quota exceeded"));
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});

    await runDriver(new AbortController().signal);

    expect(mockedNoteUnfiled.mock.calls).toEqual([
      [RECORD.id, record, expect.any(String), undefined],
    ]);
    logged.mockRestore();
  });

  test("a run with nobody watching still notes the shortfall", async () => {
    // The whole point of the note: this run raises its notice into no sink at
    // all, and the next visit still learns the accounting is short an entry.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    await exchangeYieldsRecord();
    mockedAppendDisclosure.mockRejectedValueOnce(new Error("quota exceeded"));
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});

    await runDriver(new AbortController().signal);

    expect(mockedNoteUnfiled).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  test("a completed run whose record could not be built is noted with no record", async () => {
    // There is no record to retain, so the note keeps the fact alone and the next
    // visit is told the entry cannot be recovered rather than offered a retry.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockResolvedValueOnce(
      minimalExchangeResult({ recordOwedButUnbuilt: true }),
    );

    await runDriver(new AbortController().signal);

    expect(mockedNoteUnfiled.mock.calls).toEqual([
      [RECORD.id, undefined, expect.any(String), undefined],
    ]);
  });

  test("a failed filing warns the operator and leaves the run's results standing", async () => {
    // The exchange has already happened, so a failed filing can neither undo it nor
    // make the run a failure: it points the operator at the completion download,
    // which is the only remaining route to a record of this disclosure.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    await exchangeYieldsRecord();
    mockedAppendDisclosure.mockRejectedValueOnce(new Error("quota exceeded"));
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});
    const onWarning = vi.fn();

    const result = await runDriver(new AbortController().signal, onWarning);

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 3 });
    expect(onWarning.mock.calls).toEqual([[DISCLOSURE_NOT_FILED_WARNING]]);
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  test("a run whose exchange was removed files nothing, and says nothing of a failed store", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    await exchangeYieldsRecord();
    mockedAppendDisclosure.mockResolvedValueOnce("removed");
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});
    const onWarning = vi.fn();
    const onDisclosureRecord = vi.fn();

    const result = await runManagedExchangeInBrowser({
      record: RECORD,
      source: SOURCE,
      signal: new AbortController().signal,
      urls: URLS,
      onWarning,
      onDisclosureRecord,
    });

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 3 });
    expect(onDisclosureRecord).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      false,
    );
    expect(onWarning).not.toHaveBeenCalled();
    expect(mockedNoteUnfiled).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe("filing a stopped run's disclosure", () => {
  /** The record the library hands back on a failure raised past this party's
   * payload send: a real record, built with the outcome such a run writes, so
   * the entry under test is the artifact rather than a stand-in for one. */
  async function terminatedAudit(): Promise<BuiltExchangeRecord> {
    return {
      record: await disclosureRecord({ outcome: "receipt-swap-terminated" }),
      keys: {
        version: "alcove-exchange-keys/v1",
        salts: {
          localPayloadSent: "local-payload-salt",
          partnerPayloadReceived: "partner-payload-salt",
        },
      },
    };
  }

  test.each([true, false])(
    "hands the caller the stopped run's record, and whether it was filed (%s), before the failure propagates",
    async (filed) => {
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      mockedRunExchange.mockRejectedValueOnce(new Error("data channel closed"));
      const audit = await terminatedAudit();
      mockedRecordFromFailure.mockReturnValueOnce(audit);
      if (!filed)
        mockedAppendDisclosure.mockRejectedValueOnce(
          new Error("quota exceeded"),
        );
      const logged = vi.spyOn(log, "error").mockImplementation(() => {});
      const onDisclosureRecord = vi.fn();

      await expect(
        runManagedExchangeInBrowser({
          record: RECORD,
          source: SOURCE,
          signal: new AbortController().signal,
          urls: URLS,
          onDisclosureRecord,
        }),
      ).rejects.toThrow("data channel closed");

      expect(onDisclosureRecord).toHaveBeenCalledExactlyOnceWith(audit, filed);
      logged.mockRestore();
    },
  );

  test("files the disclosure when a cancel cuts the payload exchange", async () => {
    // Cancelling does not call back the payload frames the transport already
    // holds, so the disclosure is accounted for even though the run failed.
    const { mc, stalled } = makeStalledExchangeMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockReturnValueOnce(stalled);
    const audit = await terminatedAudit();
    mockedRecordFromFailure.mockReturnValueOnce(audit);
    const controller = new AbortController();

    const running = runDriver(controller.signal);
    await tick();
    controller.abort();

    await expect(running).rejects.toThrow("connection closed");
    expect(mockedAppendDisclosure.mock.calls).toEqual([
      [RECORD.id, audit.record],
    ]);
    expect(audit.record.outcome).toBe("receipt-swap-terminated");
  });

  test("files the disclosure when a transport drop cuts the payload exchange", async () => {
    // The same window, reached without an operator: the scope is the record-owed
    // region, not how the run ended.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockRejectedValueOnce(new Error("data channel closed"));
    const audit = await terminatedAudit();
    mockedRecordFromFailure.mockReturnValueOnce(audit);

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "data channel closed",
    );

    expect(mockedAppendDisclosure.mock.calls).toEqual([
      [RECORD.id, audit.record],
    ]);
  });

  test("files one entry when the partner's payload arrived and the run refused it", async () => {
    // The third input into the record-owed region, past the two the cancel and the
    // drop reach: the partner's payload arrived and this party's consent check
    // refused it (@alcove/exchange's assertNoPayloadReceived, a protocol ConnectionError).
    // The record commits to what arrived before the refusal, so the entry is written
    // exactly once and holds those column names.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockRejectedValueOnce(
      new ConnectionError(
        "payload disclosure mismatch: the partner transmitted columns [ward] " +
          "but this party expected to receive no payload at all.",
        "protocol",
      ),
    );
    const audit = {
      record: await disclosureRecord({
        outcome: "receipt-swap-terminated",
        partnerPayloadColumn: "ward",
      }),
      keys: {
        version: "alcove-exchange-keys/v1",
        salts: {
          localPayloadSent: "local-payload-salt",
          partnerPayloadReceived: "partner-payload-salt",
        },
      },
    } satisfies BuiltExchangeRecord;
    mockedRecordFromFailure.mockReturnValueOnce(audit);
    let fileEntry: (() => void) | undefined;
    mockedAppendDisclosure.mockReturnValueOnce(
      new Promise((resolve) => {
        fileEntry = () => resolve("written");
      }),
    );
    let settled = false;

    const running = runDriver(new AbortController().signal).then(
      () => undefined,
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    await tick();
    // The failure waits on the entry: a caller reacting to it must not race the
    // filing of a disclosure the refused payload does not undo.
    expect(settled).toBe(false);

    fileEntry?.();

    await expect(running).resolves.toMatchObject({
      message: expect.stringContaining("payload disclosure mismatch"),
    });
    expect(mockedAppendDisclosure.mock.calls).toEqual([
      [RECORD.id, audit.record],
    ]);
    expect(
      audit.record.governance.payloadReceived.map((column) => column.name),
    ).toEqual(["ward"]);
  });

  test("files nothing and raises nothing when the run stopped before its payload was sent", async () => {
    // The library opens the record-owed region at the send and hands nothing
    // back for a failure before it. Inventing an entry there would attest a
    // disclosure that did not happen, and so would a notice about a missing
    // one.
    const { mc, stalled } = makeStalledExchangeMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockReturnValueOnce(stalled);
    const controller = new AbortController();
    const onWarning = vi.fn();

    const running = runDriver(controller.signal, onWarning);
    await tick();
    controller.abort();

    await expect(running).rejects.toThrow("connection closed");
    expect(mockedRecordFromFailure).toHaveBeenCalled();
    expect(mockedRecordOwedButUnbuilt).toHaveBeenCalled();
    expect(mockedAppendDisclosure).not.toHaveBeenCalled();
    expect(onWarning).not.toHaveBeenCalled();
  });

  test("raises its own notice when the owed record could not be built", async () => {
    // The disclosure happened and the library could not produce the record for
    // it, so there is nothing to file and the accounting stays short an entry.
    // The library states the cause on the operator log, which an unattended run
    // discards, so the consequence is raised where the run's other notices go.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockRejectedValueOnce(new Error("data channel closed"));
    mockedRecordOwedButUnbuilt.mockReturnValueOnce(true);
    const onWarning = vi.fn();

    await expect(
      runDriver(new AbortController().signal, onWarning),
    ).rejects.toThrow("data channel closed");

    expect(mockedAppendDisclosure).not.toHaveBeenCalled();
    expect(onWarning.mock.calls).toEqual([
      [STOPPED_DISCLOSURE_RECORD_UNBUILT_WARNING],
    ]);
    // Not the failed-filing notice: nothing reached the accounting to be saved,
    // so a notice saying the record could not be saved would name a write that
    // was never attempted.
    expect(STOPPED_DISCLOSURE_RECORD_UNBUILT_WARNING).not.toBe(
      STOPPED_DISCLOSURE_NOT_FILED_WARNING,
    );
  });

  test("files the disclosure before the failure propagates", async () => {
    // A caller that reacts to the failure -- the surface reloading the record, the
    // scheduler settling the window -- must not race the entry.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockRejectedValueOnce(new Error("data channel closed"));
    mockedRecordFromFailure.mockReturnValueOnce(await terminatedAudit());
    let fileEntry: (() => void) | undefined;
    mockedAppendDisclosure.mockReturnValueOnce(
      new Promise((resolve) => {
        fileEntry = () => resolve("written");
      }),
    );
    let settled = false;

    const running = runDriver(new AbortController().signal).then(
      () => undefined,
      () => {
        settled = true;
      },
    );
    await tick();
    expect(settled).toBe(false);

    fileEntry?.();
    await running;
    expect(settled).toBe(true);
  });

  test("a failed filing raises its own notice and leaves the run's failure standing", async () => {
    // The disclosure happened and this browser now holds no record of it, on the
    // path an unattended run reaches with nobody watching the store, so the loss
    // is raised rather than left in the log. It does not become the run's
    // outcome: the run still fails with the failure it had.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockRejectedValueOnce(new Error("data channel closed"));
    mockedRecordFromFailure.mockReturnValueOnce(await terminatedAudit());
    mockedAppendDisclosure.mockRejectedValueOnce(new Error("quota exceeded"));
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});
    const onWarning = vi.fn();

    await expect(
      runDriver(new AbortController().signal, onWarning),
    ).rejects.toThrow("data channel closed");

    expect(logged).toHaveBeenCalled();
    expect(onWarning.mock.calls).toEqual([
      [STOPPED_DISCLOSURE_NOT_FILED_WARNING],
    ]);
    // The stopped run's notice, not the completed run's: that one points at a
    // record download this run has no surface to offer.
    expect(STOPPED_DISCLOSURE_NOT_FILED_WARNING).not.toBe(
      DISCLOSURE_NOT_FILED_WARNING,
    );
    logged.mockRestore();
  });

  test("a stopped run's failed filing is noted with the record it disclosed under", async () => {
    // A stopped run has no results surface at all, so the note is the only thing
    // that reaches a later visit -- and it holds the record the library handed
    // back, so that visit can still file the entry.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const audit = await terminatedAudit();
    mockedRunExchange.mockRejectedValueOnce(new Error("data channel closed"));
    mockedRecordFromFailure.mockReturnValueOnce(audit);
    mockedAppendDisclosure.mockRejectedValueOnce(new Error("quota exceeded"));
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "data channel closed",
    );

    expect(mockedNoteUnfiled.mock.calls).toEqual([
      [RECORD.id, audit.record, expect.any(String), undefined],
    ]);
    logged.mockRestore();
  });

  test("a stopped run whose exchange was removed files nothing, and says nothing of a failed store", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockRejectedValueOnce(new Error("data channel closed"));
    mockedRecordFromFailure.mockReturnValueOnce(await terminatedAudit());
    mockedAppendDisclosure.mockResolvedValueOnce("removed");
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});
    const onWarning = vi.fn();

    await expect(
      runDriver(new AbortController().signal, onWarning),
    ).rejects.toThrow("data channel closed");

    expect(onWarning).not.toHaveBeenCalled();
    expect(mockedNoteUnfiled).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  test("a stopped run whose record could not be built is noted with no record", async () => {
    // Nothing was built to retain, so the note keeps the fact alone: the
    // accounting is short an entry for a disclosure that happened, and no later
    // filing can add it.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockRejectedValueOnce(new Error("data channel closed"));
    mockedRecordOwedButUnbuilt.mockReturnValueOnce(true);

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "data channel closed",
    );

    expect(mockedNoteUnfiled.mock.calls).toEqual([
      [RECORD.id, undefined, expect.any(String), undefined],
    ]);
  });

  test("a record accessor that throws is logged, and neither replaces the run's failure nor claims a lost entry", async () => {
    // The accessor walks the failure's `cause` chain, so an error whose chain
    // raises on the way makes it throw. What that leaves unknown is whether a
    // record was owed at all, which is why it takes the log and no notice.
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const failure = new Error("data channel closed");
    Object.defineProperty(failure, "cause", {
      get() {
        throw new Error("the cause chain refused to be read");
      },
    });
    mockedRunExchange.mockRejectedValueOnce(failure);
    const { exchangeRecordFromFailure: realRecordFromFailure } =
      await vi.importActual<typeof FailureRecordsModule>(
        "@alcove/exchange/failureRecords",
      );
    mockedRecordFromFailure.mockImplementationOnce(realRecordFromFailure);
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});
    const onWarning = vi.fn();

    await expect(
      runDriver(new AbortController().signal, onWarning),
    ).rejects.toThrow("data channel closed");

    expect(logged).toHaveBeenCalled();
    expect(onWarning).not.toHaveBeenCalled();
    expect(mockedAppendDisclosure).not.toHaveBeenCalled();
    // And nothing is noted for the next visit either: a note asserts that a
    // disclosure went unfiled, which this run cannot show happened.
    expect(mockedNoteUnfiled).not.toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe("the note a run leaves before it sends", () => {
  /** A `runExchange` that reaches the payload send, then ends as `outcome`. */
  const sendingThen =
    (outcome: () => Promise<ReturnType<typeof minimalExchangeResult>>) =>
    async (
      ...args: Parameters<typeof runExchange>
    ): Promise<ReturnType<typeof minimalExchangeResult>> => {
      await args[3].beforePayloadSend?.();
      return outcome();
    };

  async function auditOf(outcome: "completed" | "receipt-swap-terminated") {
    return {
      record: await disclosureRecord({ outcome }),
      keys: {
        version: "alcove-exchange-keys/v1",
        salts: {
          localPayloadSent: "local-payload-salt",
          partnerPayloadReceived: "partner-payload-salt",
        },
      },
    } as BuiltExchangeRecord;
  }

  function openConnection() {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
  }

  /** The instant the run noted, checked to be this exchange's one note. */
  function notedAt(): string {
    expect(mockedNoteMayHaveSent.mock.calls).toEqual([
      [RECORD.id, expect.any(String)],
    ]);
    return mockedNoteMayHaveSent.mock.calls[0][1];
  }

  test("is stored before the payload send goes ahead", async () => {
    openConnection();
    let stored: (() => void) | undefined;
    mockedNoteMayHaveSent.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        stored = resolve;
      }),
    );
    let sent = false;
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => {
        sent = true;
        return Promise.resolve(minimalExchangeResult({}));
      }),
    );

    const running = runDriver(new AbortController().signal);
    await vi.waitFor(() => expect(mockedNoteMayHaveSent).toHaveBeenCalled());
    await tick();
    expect(sent).toBe(false);

    stored?.();
    await running;
    expect(sent).toBe(true);
  });

  test("is replaced by the completed run's record", async () => {
    openConnection();
    const audit = await auditOf("completed");
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => Promise.resolve(minimalExchangeResult({ audit }))),
    );

    await runDriver(new AbortController().signal);

    expect(mockedAppendDisclosure.mock.calls).toEqual([
      [RECORD.id, audit.record],
    ]);
    expect(mockedDropMayHaveSent.mock.calls).toEqual([[RECORD.id, notedAt()]]);
    expect(mockedAppendDisclosure.mock.invocationCallOrder[0]).toBeLessThan(
      mockedDropMayHaveSent.mock.invocationCallOrder[0],
    );
  });

  test("is replaced by the stopped run's record", async () => {
    openConnection();
    const audit = await auditOf("receipt-swap-terminated");
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => Promise.reject(new Error("data channel closed"))),
    );
    mockedRecordFromFailure.mockReturnValueOnce(audit);

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "data channel closed",
    );

    expect(mockedAppendDisclosure.mock.calls).toEqual([
      [RECORD.id, audit.record],
    ]);
    expect(mockedDropMayHaveSent.mock.calls).toEqual([[RECORD.id, notedAt()]]);
    expect(mockedAppendDisclosure.mock.invocationCallOrder[0]).toBeLessThan(
      mockedDropMayHaveSent.mock.invocationCallOrder[0],
    );
  });

  test("that cannot be removed leaves a completed run's record filed, with no not-filed notice", async () => {
    openConnection();
    const audit = await auditOf("completed");
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => Promise.resolve(minimalExchangeResult({ audit }))),
    );
    mockedDropMayHaveSent.mockRejectedValueOnce(new Error("quota exceeded"));
    const warned = vi.spyOn(log, "warn").mockImplementation(() => {});
    const onWarning = vi.fn();

    const result = await runDriver(new AbortController().signal, onWarning);

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 3 });
    expect(mockedAppendDisclosure.mock.calls).toEqual([
      [RECORD.id, audit.record],
    ]);
    expect(onWarning).not.toHaveBeenCalledWith(DISCLOSURE_NOT_FILED_WARNING);
    expect(mockedNoteUnfiled).not.toHaveBeenCalled();
    expect(warned.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining("could not be removed"),
    ]);
    warned.mockRestore();
  });

  test("that cannot be removed leaves a stopped run's record filed, with no not-filed notice", async () => {
    openConnection();
    const audit = await auditOf("receipt-swap-terminated");
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => Promise.reject(new Error("data channel closed"))),
    );
    mockedRecordFromFailure.mockReturnValueOnce(audit);
    mockedDropMayHaveSent.mockRejectedValueOnce(new Error("quota exceeded"));
    const warned = vi.spyOn(log, "warn").mockImplementation(() => {});
    const onWarning = vi.fn();

    await expect(
      runDriver(new AbortController().signal, onWarning),
    ).rejects.toThrow("data channel closed");

    expect(mockedAppendDisclosure.mock.calls).toEqual([
      [RECORD.id, audit.record],
    ]);
    expect(onWarning).not.toHaveBeenCalledWith(
      STOPPED_DISCLOSURE_NOT_FILED_WARNING,
    );
    expect(mockedNoteUnfiled).not.toHaveBeenCalled();
    warned.mockRestore();
  });

  test("is replaced by the unfiled entry where the record cannot be filed", async () => {
    openConnection();
    const audit = await auditOf("completed");
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => Promise.resolve(minimalExchangeResult({ audit }))),
    );
    mockedAppendDisclosure.mockRejectedValueOnce(new Error("quota exceeded"));
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});

    await runDriver(new AbortController().signal);

    expect(mockedNoteUnfiled.mock.calls).toEqual([
      [RECORD.id, audit.record, expect.any(String), notedAt()],
    ]);
    logged.mockRestore();
  });

  test("is replaced by the record where a notice callback throws after the exchange", async () => {
    openConnection();
    const audit = await auditOf("completed");
    const withFailedRemoval = runExchangeWithFailedRemoval(() =>
      minimalExchangeResult({ audit }),
    );
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => withFailedRemoval(...mockedRunExchange.mock.calls[0])),
    );
    const onWarning = (message: string) => {
      if (message === PREVIOUS_SECRET_KEPT_RUN_NOTICE)
        throw new Error("the notice surface failed");
    };

    await expect(
      runDriver(new AbortController().signal, onWarning),
    ).rejects.toThrow("the notice surface failed");

    expect(mockedAppendDisclosure.mock.calls).toEqual([
      [RECORD.id, audit.record],
    ]);
    expect(mockedDropMayHaveSent.mock.calls).toEqual([[RECORD.id, notedAt()]]);
  });

  test("is dropped where the run ends owing no record", async () => {
    openConnection();
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => Promise.reject(new Error("the send was refused"))),
    );

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "the send was refused",
    );

    expect(mockedDropMayHaveSent.mock.calls).toEqual([[RECORD.id, notedAt()]]);
  });

  describe("over the WebSocket relay, with a real exchange", () => {
    const NOTE_BYTES = SEND_WINDOW_BYTES;

    function partyOf(identity: string): PreparedExchange {
      return prepareForExchange(
        {
          metadata: [
            {
              name: "first_name",
              type: "first_name",
              role: "linkage",
              isPayload: false,
            },
            { name: "note", type: "other", role: "payload", isPayload: true },
          ],
          linkageTerms: { ...firstNameTerms, identity, output: bothOutput },
        },
        identity,
        ["Carol", "Elizabeth", "Henry"].map((first_name) => ({
          first_name,
          note: first_name.padEnd(NOTE_BYTES, "x"),
        })),
        ["first_name", "note"],
      );
    }

    /** Runs the driver over a relay whose partner goes away at this side's
     * payload send, with the send window full from the start where `full`. */
    async function runCutAtTheSend(full: boolean): Promise<void> {
      const { default: PSI } = await vi.importActual<{
        default: () => Promise<PackedEngine>;
      }>("@openmined/psi.js");
      const psiLibrary = await PSI();
      const exchange = await vi.importActual<typeof ExchangeModule>(
        "@alcove/exchange/exchange",
      );
      const records = await vi.importActual<typeof FailureRecordsModule>(
        "@alcove/exchange/failureRecords",
      );
      const relayKey = await deriveRelayKey(generateSharedSecret());
      const [own, other] = linkedRelaySockets();
      const open = (createSocket: () => WebSocket, role: RendezvousRole) =>
        openWebSocketRelayConnection({
          url: "wss://relay.example.org/relay",
          relaySource: "own",
          exchangeId: "exchange",
          relayKey,
          role,
          createSocket,
        });
      const [mc, partnerMc] = await Promise.all([
        open(own.createSocket, "acceptor"),
        open(other.createSocket, "inviter"),
      ]);
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      const sessionKey = new Uint8Array(32);
      let partnerRun: Promise<unknown> = Promise.resolve();
      mockedAuthenticate.mockImplementationOnce(async (connection, role) => {
        const partnerRole: HandshakeRole =
          role === "initiator" ? "responder" : "initiator";
        const partner = await EncryptedMessageConnection.create(
          partnerMc,
          sessionKey,
          partnerRole,
        );
        partnerRun = exchange
          .runExchange(partner, partnerRole, partyOf("Partner"), {
            psiLibrary,
          })
          .catch((reason: unknown) => reason);
        return wrappedHandshake(
          await EncryptedMessageConnection.create(connection, sessionKey, role),
        );
      });
      mockedRecordFromFailure.mockImplementationOnce(
        records.exchangeRecordFromFailure,
      );
      let pieces = -1;
      mockedRunExchange.mockImplementationOnce(
        (connection, role, _prepared, options) =>
          exchange.runExchange(connection, role, partyOf("Own"), {
            psiLibrary,
            beforePayloadSend: async () => {
              await options.beforePayloadSend?.();
              const before = own.socket.binarySent().length;
              const handedOver = () => own.socket.binarySent().length - before;
              own.socket.buffers = true;
              if (full) own.socket.bufferedAmount = SEND_WINDOW_BYTES;
              const atTheWindow = full
                ? new Promise((resolve) => setTimeout(resolve, 50))
                : vi.waitFor(() => expect(handedOver()).toBeGreaterThan(1));
              void atTheWindow.finally(() => {
                pieces = handedOver();
                own.socket.closedByRelay(4000);
              });
            },
          }),
      );

      await expect(runDriver(new AbortController().signal)).rejects.toThrow(
        ConnectionError,
      );
      expect(pieces > 0).toBe(!full);
      other.socket.closedByRelay(4000);
      await partnerRun;
    }

    test("is replaced by the record of a run cut once some of its data was handed over", async () => {
      await runCutAtTheSend(false);

      expect(mockedAppendDisclosure.mock.calls).toEqual([
        [
          RECORD.id,
          expect.objectContaining({
            outcome: "receipt-swap-terminated",
            governance: expect.objectContaining({
              payloadSent: [{ name: "note" }],
            }),
          }),
        ],
      ]);
      expect(mockedDropMayHaveSent.mock.calls).toEqual([
        [RECORD.id, notedAt()],
      ]);
      expect(mockedAppendDisclosure.mock.invocationCallOrder[0]).toBeLessThan(
        mockedDropMayHaveSent.mock.invocationCallOrder[0],
      );
    });

    test("is dropped where the run is cut with none of its data handed over", async () => {
      await runCutAtTheSend(true);

      expect(mockedAppendDisclosure).not.toHaveBeenCalled();
      expect(mockedDropMayHaveSent.mock.calls).toEqual([
        [RECORD.id, notedAt()],
      ]);
    });
  });

  test("is settled once where a step after the filing fails", async () => {
    openConnection();
    const audit = await auditOf("completed");
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => Promise.resolve(minimalExchangeResult({ audit }))),
    );
    mockedAppendDisclosure.mockRejectedValueOnce(new Error("quota exceeded"));
    mockedNoteUnfiled.mockResolvedValueOnce("nowhere");
    mockedBuildRunOutputs.mockImplementationOnce(() => {
      throw new Error("results blob failed");
    });
    const logged = vi.spyOn(log, "error").mockImplementation(() => {});

    await expect(runDriver(new AbortController().signal)).rejects.toThrow(
      "results blob failed",
    );

    // The record is stored nowhere, so the entry is all that stands for it.
    expect(mockedDropMayHaveSent).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  test("that cannot be stored or dropped is logged, and the run keeps its outcome", async () => {
    openConnection();
    mockedNoteMayHaveSent.mockRejectedValueOnce(new Error("quota exceeded"));
    mockedDropMayHaveSent.mockRejectedValueOnce(new Error("quota exceeded"));
    mockedRunExchange.mockImplementationOnce(
      sendingThen(() => Promise.resolve(minimalExchangeResult({}))),
    );
    const warned = vi.spyOn(log, "warn").mockImplementation(() => {});

    const result = await runDriver(new AbortController().signal);

    expect(result.exchange).toEqual({ ...OUTPUTS, keyExchangeSuite: 3 });
    expect(warned.mock.calls.map(([message]) => String(message))).toEqual([
      expect.stringContaining("could not be saved"),
      expect.stringContaining("could not be removed"),
    ]);
    warned.mockRestore();
  });
});

describe("an earlier run that may have sent", () => {
  const AT = "2026-07-01T09:00:01.000Z";
  const NOTED = {
    kind: "unfiled",
    disclosures: [
      { at: "2026-06-01T09:00:00.000Z" },
      { at: AT, mayHaveSent: true },
    ],
  } as const;

  async function noticesOf(
    lastRun: RunnableManagedExchangeRecord["lastRun"],
  ): Promise<Array<string>> {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedReadUnfiled.mockResolvedValueOnce(NOTED);
    const onWarning = vi.fn();
    const record = {
      ...RECORD,
      ...(lastRun !== undefined && { lastRun }),
    };
    await runDriver(new AbortController().signal, onWarning, record);
    return onWarning.mock.calls.map(([message]) => String(message));
  }

  test("is reported by the next run, with its time", async () => {
    expect(await noticesOf(undefined)).toEqual([runMayHaveSentNotice(AT)]);
  });

  test("is still reported after a window stamped as missed", async () => {
    expect(
      await noticesOf({ at: "2026-07-02T09:00:00.000Z", outcome: "missed" }),
    ).toEqual([runMayHaveSentNotice(AT)]);
  });

  test("is not repeated once a later run is recorded", async () => {
    expect(
      await noticesOf({ at: "2026-07-02T09:00:00.000Z", outcome: "succeeded" }),
    ).toEqual([]);
  });
});

describe("a saved signaling address the rendezvous refuses", () => {
  test("stops the run before the relay registrar, the rendezvous and the PSI library load", async () => {
    const refusal = new Error("the saved signaling address was refused");
    vi.mocked(assertManagedRendezvousPossible).mockImplementationOnce(() => {
      throw refusal;
    });
    acquireResources();

    const rejection = await runDriver(new AbortController().signal).catch(
      (error: unknown) => error,
    );

    expect(rejection).toBe(refusal);
    expect(managedRelayRegistrarForRun).not.toHaveBeenCalled();
    expect(retryPendingManagedRelayRegistration).not.toHaveBeenCalled();
    expect(mockedRendezvous).not.toHaveBeenCalled();
    expect(loadPsiBackend).not.toHaveBeenCalled();
  });
});

describe("a run of an exchange naming a provider TURN key with no token saved", () => {
  test("stops before its pending relay key registration is retried, and before the relay plan", async () => {
    const NO_TOKEN = {
      ...RECORD,
      exchangeFile: {
        connection: {
          channel: "webrtc",
          server: { host: "signaling.example.org" },
        },
      },
      relayRegistrar: {
        url: "https://own.example.org:8443",
        exchangeId: "riverbend-q3",
      },
      relayRegistrationPendingSince: "2026-09-29T12:00:00.000Z",
      ownRelay: {
        turn: ["turns:own.example.org:443?transport=tcp"],
        stun: [],
        provider: {
          provider: "cloudflare",
          keyId: "0123456789abcdef0123456789abcdef",
        },
      },
    } as unknown as RunnableManagedExchangeRecord;
    acquireResources();

    const rejection = await runDriver(
      new AbortController().signal,
      undefined,
      NO_TOKEN,
    ).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(ProviderTurnMintError);
    expect((rejection as ProviderTurnMintError).failure).toBe("no-token");
    expect(retryPendingManagedRelayRegistration).not.toHaveBeenCalled();
    expect(managedRunRelayPlan).not.toHaveBeenCalled();
    expect(mockedRendezvous).not.toHaveBeenCalled();
  });
});

describe("the relay registrations of a run whose allowed relays leave its own relay out", () => {
  const OWN_URL = "turns:own.example.org:443?transport=tcp";
  const REGISTRAR = {
    url: "https://own.example.org:8443",
    exchangeId: "riverbend-q3",
  };
  /** An enrolled record whose own allowed relays are `allowedRelays`. */
  function enrolled(allowedRelays: Array<string>) {
    return {
      ...RECORD,
      exchangeFile: {
        connection: {
          channel: "webrtc",
          server: { host: "signaling.example.org" },
          allowedRelays,
        },
      },
      relayRegistrar: REGISTRAR,
      relayRegistrationPendingSince: "2026-09-29T12:00:00.000Z",
      ownRelay: { turn: [OWN_URL], stun: [] },
    } as unknown as RunnableManagedExchangeRecord;
  }

  test.each([
    ["the age limit stored with the new secret", 7, 7],
    ["no limit, where none was stored with it", undefined, null],
  ])(
    "the rotated key's registration states %s, not the one the run began under",
    async (_name, tokenMaxAgeDays, maxAgeDays) => {
      vi.mocked(retryPendingManagedRelayRegistration).mockResolvedValueOnce();
      vi.mocked(registerRotatedManagedRelayKey).mockResolvedValueOnce({
        kind: "registered",
      });
      persistNextSecret.mockImplementationOnce((sharedSecret) =>
        Promise.resolve({ sharedSecret, tokenMaxAgeDays }),
      );
      mockedOpen.mockResolvedValue(makeParkedCloseMc().mc);
      acquireResources();

      await runDriver(new AbortController().signal, undefined, {
        ...enrolled(["own.example.org"]),
        tokenMaxAgeDays: 365,
      });

      expect(registerRotatedManagedRelayKey).toHaveBeenCalledWith(
        {
          id: RECORD.id,
          registrar: REGISTRAR,
          preRotationSecret: RECORD.sharedSecret,
          rotatedSecret: MOCKED_NEXT_SECRET,
          maxAgeDays,
        },
        expect.anything(),
      );
    },
  );

  test("an own relay the record's allowed relays leave out still gets the pending retry and the rotated key's registration", async () => {
    const ENROLLED = enrolled(["elsewhere.example.org"]);
    vi.mocked(retryPendingManagedRelayRegistration).mockResolvedValueOnce();
    vi.mocked(registerRotatedManagedRelayKey).mockResolvedValueOnce({
      kind: "registered",
    });
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();

    await runDriver(new AbortController().signal, undefined, ENROLLED);

    expect(mockedRendezvous).toHaveBeenCalledWith(
      expect.objectContaining({ exchangeFile: ENROLLED.exchangeFile }),
      expect.anything(),
    );
    expect(retryPendingManagedRelayRegistration).toHaveBeenCalledWith(
      ENROLLED,
      REGISTRAR,
      expect.anything(),
    );
    expect(registerRotatedManagedRelayKey).toHaveBeenCalledWith(
      expect.objectContaining({
        registrar: REGISTRAR,
        preRotationSecret: RECORD.sharedSecret,
        rotatedSecret: MOCKED_NEXT_SECRET,
      }),
      expect.anything(),
    );
  });
});

describe("a run of an exchange that signs its receipts", () => {
  const OWN = `${"S".repeat(42)}A`;
  const PARTNER = `${"P".repeat(42)}A`;
  const SIGNER = { certificate: {} } as unknown as SigningKeyHandle;

  /** {@link RECORD} signing with this browser's identity, pinning `pin` where
   * one is given. */
  function signingRecord(pin?: string): RunnableManagedExchangeRecord {
    return {
      ...RECORD,
      exchangeFile: {
        signing: {
          mode: "certificate",
          ...(pin !== undefined ? { partnerFingerprint: pin } : {}),
        },
      },
      signingIdentity: { kind: "browser", fingerprint: OWN },
    } as unknown as RunnableManagedExchangeRecord;
  }

  function runOptions(): RunExchangeOptions {
    const [, , , options] = mockedRunExchange.mock.calls[0];
    return options;
  }

  test.each([
    ["holds no identity under its fingerprint", undefined],
    ["holds one whose fingerprint is not the stored one", PARTNER],
  ])(
    "a browser that %s stops the run before connecting, with nothing sent",
    async (_name, storedFingerprint) => {
      mockedGetSigningIdentity.mockResolvedValueOnce(
        storedFingerprint === undefined
          ? undefined
          : { fingerprint: storedFingerprint, name: "County", handle: SIGNER },
      );
      acquireResources();

      const run = runDriver(
        new AbortController().signal,
        undefined,
        signingRecord(PARTNER),
      );

      await expect(run).rejects.toThrow(ManagedSigningIdentityMissingError);
      await expect(run).rejects.toMatchObject({ fingerprint: OWN });
      expect(mockedGetSigningIdentity).toHaveBeenCalledWith(OWN);
      expect(mockedRendezvous).not.toHaveBeenCalled();
      expect(mockedOpen).not.toHaveBeenCalled();
      expect(mockedAuthenticate).not.toHaveBeenCalled();
      expect(mockedRunExchange).not.toHaveBeenCalled();
    },
  );

  test.each([
    ["an attended", { confirmPresentedKey: () => Promise.resolve(true) }],
    [
      "a scheduled",
      { peerWaitTimeoutMs: 60_000, options: { lock: { ifAvailable: true } } },
    ],
  ])(
    "%s run over SFTP whose key this browser does not hold stops before the SFTP connection opens",
    async (_name, launch) => {
      mockedGetSigningIdentity.mockResolvedValueOnce(undefined);
      const signing = signingRecord(PARTNER);
      const record = {
        ...signing,
        sftpRelayUrl: "wss://relay.example.org/sftp",
        exchangeFile: {
          ...signing.exchangeFile,
          connection: { channel: "sftp" },
        },
      } as unknown as RunnableManagedExchangeRecord;

      await expect(
        runManagedExchangeInBrowser({
          record,
          source: SOURCE,
          signal: new AbortController().signal,
          urls: URLS,
          ...launch,
        }),
      ).rejects.toThrow(ManagedSigningIdentityMissingError);

      expect(mockedGetSigningIdentity).toHaveBeenCalledWith(OWN);
      expect(openManagedSftpRunConnection).not.toHaveBeenCalled();
    },
  );

  test("a stored identity that fails its check stops the run the same way", async () => {
    mockedGetSigningIdentity.mockRejectedValueOnce(
      new Error("the stored signing key must not be extractable"),
    );
    acquireResources();

    await expect(
      runDriver(new AbortController().signal, undefined, signingRecord()),
    ).rejects.toThrow(ManagedSigningIdentityMissingError);
    expect(mockedRendezvous).not.toHaveBeenCalled();
  });

  test("signs with the stored identity and checks the partner against the pin on file", async () => {
    mockedGetSigningIdentity.mockResolvedValueOnce({
      fingerprint: OWN,
      name: "County",
      handle: SIGNER,
    });
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();

    await runDriver(
      new AbortController().signal,
      undefined,
      signingRecord(PARTNER),
    );

    const options = runOptions();
    expect(options.signer).toBe(SIGNER);
    expect(options.sessionKey).toEqual(new Uint8Array(32));
    expect(options.partnerFingerprint).toBe(PARTNER);
    expect(mockedPersistPin).not.toHaveBeenCalled();
  });

  test("a saved exchange v0.9.0-beta.2 moved a pin on runs on that pin alone", async () => {
    const saved = runnableManagedExchangeOrRefuse(
      parseManagedExchangeRecord(
        JSON.parse(
          readFileSync(
            new URL(
              "../../../../../packages/testkit/shipped/v0.9.0-beta.2/moved-pin.saved-exchange.json",
              import.meta.url,
            ),
            "utf8",
          ),
        ),
      ),
    );
    const pin = "qrtGOX_zlSFjlyM6-pB5iSagw8B7L-YTbCZB4qCjbDk";
    mockedGetSigningIdentity.mockResolvedValueOnce({
      fingerprint: `${"F".repeat(42)}A`,
      name: "County",
      handle: SIGNER,
    });
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();

    await runDriver(new AbortController().signal, undefined, saved);

    const options = runOptions();
    expect(options.partnerFingerprint).toBe(pin);
    expect(saved.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: pin,
    });
    expect(mockedPersistPin).not.toHaveBeenCalled();
  });

  test("a first contact stores the adopted pin before the run goes on", async () => {
    mockedGetSigningIdentity.mockResolvedValueOnce({
      fingerprint: OWN,
      name: "County",
      handle: SIGNER,
    });
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedRunExchange.mockImplementationOnce(
      async (_mc, _role, _p, options) => {
        await options.onPartnerCertificatePinned?.(PARTNER, "verified");
        return minimalExchangeResult({
          partnerTerms: getDefaultLinkageTerms(
            "Managed re-run partner fixture",
          ),
        });
      },
    );

    await runDriver(new AbortController().signal, undefined, signingRecord());

    expect(runOptions().partnerFingerprint).toBeUndefined();
    expect(mockedPersistPin).toHaveBeenCalledWith(RECORD.id, PARTNER);
  });

  test("a pin that could not be stored stops the run", async () => {
    mockedGetSigningIdentity.mockResolvedValueOnce({
      fingerprint: OWN,
      name: "County",
      handle: SIGNER,
    });
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    mockedPersistPin.mockRejectedValueOnce(new Error("quota exceeded"));
    mockedRunExchange.mockImplementationOnce(
      async (_mc, _role, _p, options) => {
        await options.onPartnerCertificatePinned?.(PARTNER, "verified");
        return minimalExchangeResult({
          partnerTerms: getDefaultLinkageTerms(
            "Managed re-run partner fixture",
          ),
        });
      },
    );

    await expect(
      runDriver(new AbortController().signal, undefined, signingRecord()),
    ).rejects.toThrow("quota exceeded");
    expect(mockedBuildRunOutputs).not.toHaveBeenCalled();
  });

  test.each([
    [
      "a first contact is told as information once its pin is stored",
      "verified",
    ],
    [
      "a first contact with an unchecked ML-DSA-87 signature also warns of it",
      "ml-dsa-87-not-checked",
    ],
    ["a run with a pin on file tells no first contact", undefined],
  ] as const)("%s", async (_case, selfSignature) => {
    mockedGetSigningIdentity.mockResolvedValueOnce({
      fingerprint: OWN,
      name: "County",
      handle: SIGNER,
    });
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const stored: Array<unknown> = [];
    mockedPersistPin.mockImplementationOnce((_id, fingerprint) => {
      stored.push(fingerprint);
      return Promise.resolve(signingRecord(fingerprint));
    });
    const onWarning = vi.fn();
    const onNotice = vi.fn(() => {
      expect(stored).toEqual([PARTNER]);
    });
    mockedRunExchange.mockImplementationOnce(
      async (_mc, _role, _p, options) => {
        if (selfSignature !== undefined)
          await options.onPartnerCertificatePinned?.(PARTNER, selfSignature);
        return minimalExchangeResult({
          partnerTerms: getDefaultLinkageTerms(
            "Managed re-run partner fixture",
          ),
        });
      },
    );

    await runDriver(
      new AbortController().signal,
      onWarning,
      signingRecord(selfSignature === undefined ? PARTNER : undefined),
      undefined,
      onNotice,
    );

    expect(onNotice.mock.calls).toEqual(
      selfSignature === undefined
        ? []
        : [[partnerCertificatePinnedRunNotice(PARTNER)]],
    );
    expect(onWarning.mock.calls).toEqual(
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
      mockedGetSigningIdentity.mockResolvedValueOnce({
        fingerprint: OWN,
        name: "County",
        handle: SIGNER,
      });
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      mockedRunExchange.mockImplementationOnce((_mc, _role, _p, options) => {
        if (notChecked) options.onPartnerMlDsa87NotChecked?.();
        return Promise.resolve(
          minimalExchangeResult({
            partnerTerms: getDefaultLinkageTerms(
              "Managed re-run partner fixture",
            ),
          }),
        );
      });
      const onWarning = vi.fn();

      await runDriver(
        new AbortController().signal,
        onWarning,
        signingRecord(PARTNER),
      );

      expect(
        onWarning.mock.calls.filter(
          ([message]) => message === PARTNER_ML_DSA_87_NOT_CHECKED_RUN_NOTICE,
        ),
      ).toHaveLength(notChecked ? 1 : 0);
    },
  );

  test("offers the receipt the run signed, with both fingerprints", async () => {
    mockedGetSigningIdentity.mockResolvedValueOnce({
      fingerprint: OWN,
      name: "County",
      handle: SIGNER,
    });
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const signedReceipt = { initiator: {}, responder: {} };
    mockedRunExchange.mockResolvedValueOnce({
      ...minimalExchangeResult({
        partnerTerms: getDefaultLinkageTerms("Managed re-run partner fixture"),
      }),
      signedReceipt,
    } as unknown as Awaited<ReturnType<typeof runExchange>>);
    const receipt = {
      record: signedReceipt,
      ownFingerprint: OWN,
      partnerFingerprint: PARTNER,
    };
    mockedSignedRunReceipt.mockResolvedValueOnce(
      receipt as unknown as SignedRunReceipt,
    );

    await runDriver(
      new AbortController().signal,
      undefined,
      signingRecord(PARTNER),
    );

    expect(mockedSignedRunReceipt).toHaveBeenCalledWith(
      signedReceipt,
      "initiator",
    );
    expect(mockedBuildRunOutputs).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      undefined,
      receipt,
    );
  });

  test("signing turned off and on again checks the partner against the kept pin, refusing a different certificate", async () => {
    const saved = buildManagedExchangeRecord({
      label: "",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms: getDefaultLinkageTerms("County"),
        signing: { mode: "certificate", partnerFingerprint: PARTNER },
      }),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
      signingIdentity: { kind: "browser", fingerprint: OWN },
    });
    const off = applyManagedExchangeLocalEdits(saved, {
      signingIdentity: null,
    });
    const on = applyManagedExchangeLocalEdits(off, { signingIdentity: OWN });
    mockedGetSigningIdentity.mockResolvedValueOnce({
      fingerprint: OWN,
      name: "County",
      handle: SIGNER,
    });
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();
    const presented = `${"Q".repeat(42)}A`;
    // The library's terms-exchange outcome for the pin it is handed: a
    // certificate other than the pin is refused, and only an unpinned run
    // adopts.
    mockedRunExchange.mockImplementationOnce(
      async (_mc, _role, _p, options) => {
        if (options.partnerFingerprint !== undefined)
          throw new ReceiptVerificationError(
            PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
          );
        await options.onPartnerCertificatePinned?.(presented, "verified");
        return minimalExchangeResult({
          partnerTerms: getDefaultLinkageTerms(
            "Managed re-run partner fixture",
          ),
        });
      },
    );

    const run = runDriver(new AbortController().signal, undefined, {
      ...RECORD,
      exchangeFile: on.exchangeFile,
      signingIdentity: on.signingIdentity,
    });

    await expect(run).rejects.toThrow(
      PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
    );
    const options = runOptions();
    expect(options.signer).toBe(SIGNER);
    expect(options.partnerFingerprint).toBe(PARTNER);
    expect(mockedPersistPin).not.toHaveBeenCalled();
  });

  test("a refused certificate the operator trusted is the pin the next run checks, and that run goes on", async () => {
    const presented = `${"Q".repeat(42)}A`;
    const saved = runnableManagedExchangeOrRefuse(
      buildManagedExchangeRecord({
        label: "",
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: getDefaultLinkageTerms("County"),
          signing: { mode: "certificate", partnerFingerprint: PARTNER },
        }),
        side: "acceptor",
        sharedSecret: generateSharedSecret(),
        signingIdentity: { kind: "browser", fingerprint: OWN },
      }),
    );
    // The library's terms-exchange outcome: only a pin equal to the certificate
    // the partner presents goes on.
    const presents = (
      _mc: unknown,
      _role: unknown,
      _p: unknown,
      options: RunExchangeOptions,
    ) =>
      options.partnerFingerprint === presented
        ? Promise.resolve(
            minimalExchangeResult({
              partnerTerms: getDefaultLinkageTerms(
                "Managed re-run partner fixture",
              ),
            }),
          )
        : Promise.reject(
            new ReceiptVerificationError(
              PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
            ),
          );
    const runOnce = async (record: RunnableManagedExchangeRecord) => {
      mockedGetSigningIdentity.mockResolvedValueOnce({
        fingerprint: OWN,
        name: "County",
        handle: SIGNER,
      });
      const { mc } = makeParkedCloseMc();
      mockedOpen.mockResolvedValue(mc);
      acquireResources();
      mockedRunExchange.mockImplementationOnce(presents);
      return runDriver(new AbortController().signal, undefined, record);
    };

    await expect(runOnce(saved)).rejects.toThrow(
      PARTNER_CERTIFICATE_REFUSAL_MESSAGES.divergent,
    );

    const trusted = applyManagedExchangeTrustedPartnerCertificate(
      runnableManagedExchangeOrRefuse({
        ...saved,
        lastRun: {
          at: "2026-01-06T14:30:00.000Z",
          outcome: "failed",
          failureKind: "refused-partner-certificate",
          partnerCertificate: { pinned: PARTNER, presented },
        },
      }),
      { pinned: PARTNER, presented },
    );
    mockedRunExchange.mockClear();
    await expect(runOnce(trusted)).resolves.toBeDefined();
    expect(runOptions().partnerFingerprint).toBe(presented);
    expect(mockedPersistPin).not.toHaveBeenCalled();
  });

  test("an exchange that signs nothing reads no identity and passes no signer", async () => {
    const { mc } = makeParkedCloseMc();
    mockedOpen.mockResolvedValue(mc);
    acquireResources();

    await runDriver(new AbortController().signal);

    expect(mockedGetSigningIdentity).not.toHaveBeenCalled();
    const options = runOptions();
    expect(options.signer).toBeUndefined();
    expect(options.sessionKey).toBeUndefined();
    expect(options.onPartnerCertificatePinned).toBeUndefined();
  });
});
