import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  vi,
  describe,
  test,
  expect,
  beforeEach,
  afterEach,
  onTestFinished,
} from "vitest";
import YAML from "yaml";
import type { PackedEngine } from "@openmined/psi.js/packed";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type {
  ReleasableTermsRotation,
  TermsRotation,
} from "@alcove/exchange/protocolSetup";
import type {
  BuiltExchangeRecord,
  ExchangeRecord,
  VerificationKeys,
} from "@alcove/records/exchangeRecord";
import type { DualSignedRecord } from "@alcove/records/signedReceipt";

import {
  denyDirectoryWrites,
  restoreDirectoryWrites,
} from "../directoryWriteAccess";
import { pathAsDisplayed, sharedFolderAsOpened } from "../platformPaths";
import { setPlatform } from "../stubPlatform";
import { loadCliPsiBackend } from "../../src/psiBackend";

// Shared state readable inside the vi.mock factory despite ESM hoisting.
const mockState = vi.hoisted(() => ({
  dropDir: "",
  // Captured log output from the mock getLogger returned to runProtocol.
  infos: [] as string[],
  warnings: [] as string[],
  errors: [] as string[],
  debugs: [] as string[],
  // Two-party barrier counter for the abort-marker echo tests: each party
  // increments on entering the (mocked) runExchange, and the mock waits for both
  // before injecting its fault, so the first party to fail cannot tear down files
  // the second still needs to finish its own handshake.
  runExchangeEntries: 0,
  // Constructor options the mock SFTP adapter last received, so a test can assert
  // runProtocol threads connection_per_poll into the adapter's ephemeralSessions.
  lastSftpAdapterOptions: undefined as Record<string, unknown> | undefined,
  // The key-file path whose post-handshake save must fail, for the case that
  // drives the refusal naming it. Every other save runs for real.
  unwritableKeyFilePath: undefined as string | undefined,
  // The key-file path whose rotation-in-flight marker write must fail, for the
  // case that drives the run stopping before its key exchange.
  unmarkableKeyFilePath: undefined as string | undefined,
  // Called with each key-file path whose rotation-in-flight marker was written.
  onRotationMarked: undefined as ((keyFilePath: string) => void) | undefined,
  // Awaited before every transport close, for the case whose partner must
  // keep its rendezvous files on disk until this side reaches its key exchange.
  teardownGate: undefined as Promise<void> | undefined,
  // What each key file held just before its rotated-token save replaced it, so
  // a case can read the marker the save cleared.
  keyFileBeforeRotation: {} as Record<string, unknown>,
  // The terms exchange's rotation step for a case that drives one other than
  // a proceeding exchange, in place of the mocked runExchange's default; a
  // throw from it ends that party's run there.
  termsRotation: undefined as
    | ((
        role: HandshakeRole,
        rotation: TermsRotation,
        nextSecret: string,
      ) => Promise<void>)
    | undefined,
  // Whether the transport close reports the ceiling as reached, for the case
  // that reads the notice a run states about its own files. Every other test
  // gets the real close and its real outcome.
  expireTeardown: false,
  // The memory figures the run's budget check reads, for the cases that drive
  // a shortfall; every other test reads this process's own.
  memoryReadings: undefined as
    | {
        engineHeapLimitBytes: number;
        engineInWorker: boolean;
        mainThreadHeapLimitBytes: number;
        hostBytes: number;
        containerLimitBytes: number | undefined;
      }
    | undefined,
}));

// Keep FileSyncConnection and authenticateConnection real so the key exchange runs over a
// real file-drop connection. Mock only the PSI exchange layer, which would
// otherwise require the full WASM stack and a prepared dataset.
vi.mock("@openmined/psi.js", () => ({
  default: vi.fn().mockResolvedValue({}),
}));

// What the agreed deduplicate pair resolved to, on every mocked outcome: the
// run reads it off the exchange result to state it on the log and on the
// terminal event, so an outcome without it is not one runExchange can return.
const STUB_MATCHING = {
  localDeduplicate: false,
  partnerDeduplicate: false,
  cardinality: "one-to-one",
} as const;

// Default runExchange mock implementation. Polls the drop directory until it
// is empty, since the receiver deletes each message file after consuming it -
// an empty directory means the peer consumed the final key-exchange message.
// .hello and -lock.json files from synchronize() are ignored: they are
// harmless residue the message poller never consumes. The wait shares the
// peer-wait safety check the two-party cases run under.
async function defaultRunExchange(): Promise<unknown> {
  const { readdir } = await import("node:fs/promises");
  const deadline = Date.now() + PEER_WAIT_HANG_BACKSTOP_MS;
  while (mockState.dropDir) {
    let jsonFiles: string[];
    try {
      const all = await readdir(mockState.dropDir);
      jsonFiles = all.filter((f) => f.endsWith(".json"));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") break;
      throw err;
    }
    if (jsonFiles.length === 0) break;
    if (Date.now() > deadline)
      throw new Error(
        "runExchange mock timed out waiting for .json files to clear",
      );
    await new Promise<void>((r) => setTimeout(r, 1));
  }
  return {
    associationTable: [[], []],
    partnerPayload: {},
    matching: STUB_MATCHING,
  };
}

// Block a mocked runExchange until BOTH key files hold a rotated (non-original)
// token. The recovery-path tests throw from runExchange to land a synthetic
// fault in runProtocol's catch; waiting for both rotations first guarantees
// the key exchange finished on both sides before either party's doCleanup
// runs. Bounded so a lone arrival cannot hang, on the same peer-wait safety
// check the two-party cases run under.
async function waitForBothKeysRotated(
  keyFileA: string,
  keyFileB: string,
): Promise<void> {
  const { readFileSync } = await import("node:fs");
  const deadline = Date.now() + PEER_WAIT_HANG_BACKSTOP_MS;
  for (;;) {
    try {
      const a = JSON.parse(readFileSync(keyFileA, "utf8")).sharedSecret;
      const b = JSON.parse(readFileSync(keyFileB, "utf8")).sharedSecret;
      if (a !== TOKEN_A && b !== TOKEN_A) break;
    } catch {
      // file may not exist yet; retry
    }
    if (Date.now() > deadline)
      throw new Error("timed out waiting for both key files to rotate");
    await new Promise((r) => setTimeout(r, 1));
  }
}

// Assert none of runProtocol's rotation lines was logged: a marked
// (markStatesItsOwnNextStep) error must suppress each, since each would
// contradict the error's own specific hint, and a run that rotated nobody has
// none to state.
function expectNoGenericRecoveryAdvisory(errors: readonly string[]): void {
  for (const line of ROTATION_LINE_PHRASES)
    expect(errors.filter((m) => m.includes(line))).toEqual([]);
}

/** The configuration a fresh online setup passes with its hook. */
const FRESH_ONLINE_SETUP = {
  configPath: "alcove.yaml",
  kept: false,
  accepting: false,
} as const;

/** An online setup writing no configuration of its own, whose step is `writeConfig`. */
const freshOnlineSetup = (writeConfig: () => void | Promise<void>) => ({
  ...FRESH_ONLINE_SETUP,
  writeConfig,
});

/** A phrase of each rotation line runProtocol can state. */
const ROTATION_LINE_PHRASES = [
  "had not saved the next shared secret",
  "already rotated and saved",
  "rotated and saved, but a post-handshake",
] as const;

// A party's rendezvous hello, `<id>-hello-<byteCount>.json`. The party writes
// it as a `temp-hello-<uuid>.tmp` first and renames it into place, so the temp
// is not yet a hello the other party can read.
const RENDEZVOUS_HELLO_NAME = /-hello-\d+\.json$/;

// Poll dropDir until the first party's hello is in place, so the party started
// next finds it on its entry scan and joins as the initiator. Starting the
// second party any earlier lets both write a hello, and the hello filenames,
// which hold random ids, then decide the roles. The wait shares the peer-wait
// safety check.
async function waitForFirstPartyHello(dropDir: string): Promise<void> {
  const deadline = Date.now() + PEER_WAIT_HANG_BACKSTOP_MS;
  for (;;) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dropDir);
    } catch (e) {
      throw new Error(
        `dropDir became unavailable while polling for the first party's hello: ` +
          (e as Error).message,
      );
    }
    if (entries.some((name) => RENDEZVOUS_HELLO_NAME.test(name))) return;
    if (Date.now() > deadline)
      throw new Error("timed out waiting for the first party's hello");
    await new Promise<void>((r) => setTimeout(r, 1));
  }
}

vi.mock("../../src/psiBackend", async (importActual) => {
  const actual = await importActual<typeof import("../../src/psiBackend")>();
  return {
    ...actual,
    loadCliPsiBackend: vi.fn(actual.loadCliPsiBackend),
  };
});

vi.mock("../../src/psiMemoryBudget", async (importActual) => {
  const actual =
    await importActual<typeof import("../../src/psiMemoryBudget")>();
  return {
    ...actual,
    readMemory: (engineInWorker: boolean) =>
      mockState.memoryReadings ?? actual.readMemory(engineInWorker),
  };
});

// The rotated token's save, real except at one path a test names: the refusal
// composed there follows a successful handshake, a moment no fault reachable
// from the transport or the filesystem reproduces once the pre-flight has made
// the parent writable.
vi.mock("../../src/keyFile", async (importActual) => {
  const actual = await importActual<typeof import("../../src/keyFile")>();
  return {
    ...actual,
    saveKeyFile: (
      keyFilePath: string,
      file: Parameters<typeof actual.saveKeyFile>[1],
      options?: Parameters<typeof actual.saveKeyFile>[2],
    ) => {
      mockState.keyFileBeforeRotation[keyFilePath] = actual.loadKeyFile(
        keyFilePath,
        { warnOnPermissive: false },
      );
      if (keyFilePath === mockState.unwritableKeyFilePath)
        throw new Error("EACCES: permission denied");
      actual.saveKeyFile(keyFilePath, file, options);
    },
    markRotationInFlight: (
      ...args: Parameters<typeof actual.markRotationInFlight>
    ) => {
      if (args[0] === mockState.unmarkableKeyFilePath)
        throw new Error("EROFS: read-only file system");
      actual.markRotationInFlight(...args);
      mockState.onRotationMarked?.(args[0]);
    },
  };
});

// The close's own outcome, real unless a test asks for the ceiling. An expiry
// is injected rather than provoked: the real close still runs, so the poller
// stops and the drop directory is left as any other run leaves it, and what
// `closeWithinCeiling` does with a close that never returns is
// test/unit/transportTeardown.test.ts.
vi.mock("../../src/transportTeardown", async (importActual) => {
  const actual =
    await importActual<typeof import("../../src/transportTeardown")>();
  return {
    ...actual,
    closeWithinCeiling: async (
      ceilingMs: number,
      close: () => Promise<void>,
    ) => {
      if (mockState.teardownGate) await mockState.teardownGate;
      if (!mockState.expireTeardown)
        return actual.closeWithinCeiling(ceilingMs, close);
      await close();
      return { finished: false, elapsedMs: 180_000, heldBy: ["TCPSocketWrap"] };
    },
  };
});

vi.mock("@alcove/untrusted-text/logger", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/untrusted-text/logger")>();
  return {
    ...actual,
    // Replace getLogger so that runProtocol's log.warn / log.error calls are
    // captured in mockState and can be asserted by individual tests. The
    // logger is only used for informational output; replacing it does not
    // affect key-exchange or PSI correctness.
    getLogger: (_name: string) => ({
      info: (msg: string, ...args: unknown[]) => {
        mockState.infos.push([msg, ...args.map(String)].join(" "));
      },
      warn: (msg: string, ...args: unknown[]) => {
        mockState.warnings.push([msg, ...args.map(String)].join(" "));
      },
      error: (msg: string, ...args: unknown[]) => {
        mockState.errors.push([msg, ...args.map(String)].join(" "));
      },
      debug: (msg: string, ...args: unknown[]) => {
        mockState.debugs.push([msg, ...args.map(String)].join(" "));
      },
      trace: () => {},
    }),
  };
});

vi.mock("@alcove/exchange/exchange", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/exchange")>();
  const { deriveNextSecret } = await import("@alcove/session/nextSecret");
  // The real runExchange stores the next secret inside its terms exchange
  // through `options.rotation`; every implementation this mock takes makes that
  // store first, as a proceeding terms exchange does -- the responder reports
  // that the initiator may hold the next secret, then each side stores -- with
  // a fixed responder value so both parties store the same secret. A case that
  // drives another terms exchange sets `mockState.termsRotation`.
  const storeRotation = async (
    role: unknown,
    options: unknown,
  ): Promise<void> => {
    const rotation = (options as { rotation?: TermsRotation } | undefined)
      ?.rotation;
    if (rotation === undefined) return;
    const { keyAgreementOutput, initiatorValue } = rotation.inputs;
    const nextSecret = await deriveNextSecret(
      keyAgreementOutput,
      initiatorValue,
      new Uint8Array(32),
    );
    if (mockState.termsRotation !== undefined) {
      await mockState.termsRotation(
        role as HandshakeRole,
        rotation,
        nextSecret,
      );
      return;
    }
    if (role === "responder") rotation.partnerMayHoldNextSecret?.(true);
    await rotation.store(nextSecret);
  };
  // The terms exchange then completes, and the real runExchange calls
  // `options.onTermsExchanged` after the checks that follow it, before any
  // data moves.
  const storingFirst =
    (impl: (...args: unknown[]) => unknown) =>
    async (...args: unknown[]): Promise<unknown> => {
      await storeRotation(args[1], args[3]);
      await (
        args[3] as { onTermsExchanged?: () => Promise<void> } | undefined
      )?.onTermsExchanged?.();
      return impl(...args);
    };
  const runExchangeMock = vi.fn();
  const setImplementation =
    runExchangeMock.mockImplementation.bind(runExchangeMock);
  const setImplementationOnce =
    runExchangeMock.mockImplementationOnce.bind(runExchangeMock);
  runExchangeMock.mockImplementation = (impl) =>
    setImplementation(storingFirst(impl as (...args: unknown[]) => unknown));
  runExchangeMock.mockImplementationOnce = (impl) =>
    setImplementationOnce(
      storingFirst(impl as (...args: unknown[]) => unknown),
    );
  runExchangeMock.mockImplementation(defaultRunExchange);
  return {
    ...actual,
    runExchange: runExchangeMock,
    describeExchangeStages: vi.fn().mockReturnValue([]),
  };
});

vi.mock("@alcove/session/auth", async (importActual) => {
  const actual = await importActual<typeof import("@alcove/session/auth")>();
  return {
    ...actual,
    authenticateConnection: vi.fn(actual.authenticateConnection),
  };
});

vi.mock("@alcove/exchange/failureRecords", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/failureRecords")>();
  return {
    ...actual,
    exchangeRecordFromFailure: vi.fn().mockReturnValue(undefined),
    exchangeRecordOwedButUnbuilt: vi.fn().mockReturnValue(false),
  };
});

vi.mock("@alcove/exchange/payloadExchange", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/payloadExchange")>();
  return {
    ...actual,
    buildOutputTableRows: vi
      .fn()
      .mockReturnValue({ headers: [], rowCount: 0, rows: [] }),
  };
});

vi.mock("@alcove/exchange/firstRoundCapacity", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/firstRoundCapacity")>();
  return {
    ...actual,
    assertFirstRoundWithinSetMaximum: vi.fn(
      actual.assertFirstRoundWithinSetMaximum,
    ),
  };
});

// Replace the SFTP adapter with a transport mock whose connect() drives the
// configured hostVerifier with a fixed ssh-ed25519 key blob (as ssh2 would)
// and rejects with ssh2's host-denied message when the verifier refuses, the
// same harness the fileSyncConnection host-key tests use. This exercises
// the real host-key verification wrap with no live SSH connection;
// only the sftp-channel test below constructs this class.
vi.mock("../../src/connection/ssh2SftpAdapter", () => {
  // A raw OpenSSH ssh-ed25519 host-key blob: uint32 len + "ssh-ed25519" +
  // uint32 len + 32 key bytes, matching what ssh2 hands hostVerifier.
  const keyTypeBytes = Buffer.from("ssh-ed25519");
  const keyBytes = Buffer.alloc(32, 7);
  const blob = Buffer.alloc(4 + keyTypeBytes.length + 4 + keyBytes.length);
  blob.writeUInt32BE(keyTypeBytes.length, 0);
  keyTypeBytes.copy(blob, 4);
  blob.writeUInt32BE(keyBytes.length, 4 + keyTypeBytes.length);
  keyBytes.copy(blob, 4 + keyTypeBytes.length + 4);

  const notImplemented = (op: string) => () =>
    Promise.reject(new Error(`mock sftp adapter: ${op} not implemented`));

  class MockHostKeySftpAdapter {
    constructor(options: Record<string, unknown> = {}) {
      mockState.lastSftpAdapterOptions = options;
    }
    connect(options: Record<string, unknown>): Promise<void> {
      const verifier = options["hostVerifier"] as
        | ((keyBlob: Buffer, verify: (permitted: boolean) => void) => void)
        | undefined;
      return new Promise<void>((resolve, reject) => {
        if (verifier === undefined) {
          resolve();
          return;
        }
        verifier(blob, (permitted: boolean) => {
          if (permitted) resolve();
          else reject(new Error("Host denied (verification failed)"));
        });
      });
    }
    end(): Promise<void> {
      return Promise.resolve();
    }
    safeDelete(): Promise<void> {
      return Promise.resolve();
    }
    list = notImplemented("list");
    get = notImplemented("get");
    put = notImplemented("put");
    delete = notImplemented("delete");
    rename = notImplemented("rename");
    createExclusive = notImplemented("createExclusive");
    exists = notImplemented("exists");
  }
  return { SSH2SFTPClientAdapter: MockHostKeySftpAdapter };
});

import {
  NEW_INVITATION_REMEDY,
  authenticateConnection,
} from "@alcove/session/auth";
import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import {
  createMessagePipe,
  fromEventConnection,
} from "@alcove/connection/messageConnection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { describeEntityClusters } from "@alcove/psi/entityClusterReport";
import {
  AuthenticationError,
  PeerAbortError,
  ConnectionError,
  causeChainSome,
  FrameSizeExceededError,
  HostKeyRefusedError,
  InternalConsistencyError,
  OperatorConfigError,
  isPeerWaitTimeout,
  RoundSetLimitError,
  markStatesItsOwnNextStep,
  statesItsOwnNextStep,
  InvitationTermDivergenceError,
  LocalCopyBehindError,
  PartnerCopyBehindError,
  PartnerProtocolRefusalError,
  ProtocolRefusalError,
  ReceiptVerificationError,
} from "@alcove/errors/errors";
import {
  runExchange,
  describeExchangeStages,
  prepareForExchange,
} from "@alcove/exchange/exchange";
import {
  exchangeRecordFromFailure,
  exchangeRecordOwedButUnbuilt,
} from "@alcove/exchange/failureRecords";
import { assertFirstRoundWithinSetMaximum } from "@alcove/exchange/firstRoundCapacity";
import {
  failureCauseError,
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import {
  KEX_HANDSHAKE_TIMEOUT_MESSAGE,
  supportedVersions,
} from "@alcove/session/kex";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import {
  describeResolvedMatching,
  describeResolvedRunShape,
} from "@alcove/exchange/pairTableProjection";
import {
  connectionLayer,
  isPartnerAbortFrame,
  receiveAfterTerms,
  sendAbort,
  NEXT_SECRET_STORE_FAILED_ABORT_REASON,
  PSI_SET_REFUSED_ABORT_REASON,
  LOCAL_FAULT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import {
  TERMS_CHANGE_NOT_ACCEPTED_REASON,
  exchangeTerms,
} from "@alcove/exchange/protocolSetup";
import { buildOutputTableRows } from "@alcove/exchange/payloadExchange";
import {
  parseExchangeRecord,
  parseVerificationKeys,
} from "@alcove/records/exchangeRecord";

import {
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
  withPartnerCertificateCondition,
} from "@alcove/signing/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  sanitizeForDisplay,
  DEFAULT_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { AEAD_ENVELOPE_VERSION } from "@alcove/session/encryptedMessageConnection";
import {
  MESSAGE_HEADER_BYTES,
  MESSAGE_TYPE_BINARY,
} from "@alcove/connection/fileSyncFraming";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";
import {
  operatorSuppliedSpans,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { PROTOCOL_VERSION } from "@alcove/connection/versionHello";
import { shellWord } from "@alcove/party-files/commandLine";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { ResolvedRunShape } from "@alcove/exchange/pairTableProjection";
import type { PartnerPayload } from "@alcove/exchange/payloadExchange";
import type { AssociationTable } from "@alcove/linkage-terms/associationTable";
import {
  isNoHealSaveFailure,
  markNoHealSaveFailure,
  runProtocol,
  type AuthPersist,
  type RunProtocolOptions,
  type RunProtocolResult,
  type SigningPersist,
} from "../../src/protocol";
import {
  preflightRun,
  fileSyncInactivityTimeoutMs,
} from "../../src/run/prepare";
import {
  PARTNER_ML_DSA_87_NOT_CHECKED_WARNING,
  SIGNING_WITHOUT_RECORD_WARNING,
  TERMINATED_RECORD_UNBUILT_WARNING,
  UNNAMED_PARTNER_ACCOUNTING_NOTE,
  WRITE_WITHOUT_RENAMING_NOTICE,
  undeclaredColumnsNotice,
  payloadSendBeyondConfigurationNotice,
} from "../../src/run/notices";
import {
  buildErrorEvent,
  reportPersistenceLoss,
  type EventStreamEmitter,
} from "../../src/eventStream";
import {
  agreedTermsPathFor,
  keysPathFor,
  recordFilePathIn,
} from "../../src/recordFile";
import { receiptFilePathIn } from "../../src/receiptFile";
import { resultFilePath } from "../../src/resultFile";
import { resetStdoutErrorGuard } from "../../src/util/dataIo";
import { configureLogFile, normalizeLogFilePath } from "../../src/util/logging";
import { openEventStreamWithFdWired } from "../eventStreamTestSupport";
import {
  annotatedExitCode,
  exitCodeForError,
  fixedNextStep,
  INTERNAL_FAULT_NEXT_STEP,
  PARTNER_REFUSED_NEXT_STEP,
  UNUSABLE_PARTNER_DATA_NEXT_STEP,
  renderFailureForOperator,
  runOrExit,
  withExitCode,
} from "../../src/util/exit";
import { loadKeyFile, saveKeyFile } from "../../src/keyFile";
import type { KeyStore } from "../../src/keyStore";
import { serializeKeyFile } from "@alcove/session/keyFile";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import { vaultKeyStore } from "../../src/vaultKeyStore";
import { fakeVault, type FakeVault } from "../fakeVault";
import {
  describeExchangeOutcome,
  zeroMatchWarning,
} from "../../src/exchangeOutcome";
import { CONFIGURED_TERMS_PLAN } from "../../src/termsRefusalRemedy";
import { termsChangeHandler } from "../../src/termsChange";
import { LocalFSClient } from "../../src/connection/localFSClient";
import {
  BOTH_SWEPT_GUIDANCE,
  configAppearedLateRefusal,
  configAppearedLateStep,
  failureRemedy,
  markTermsApplyCommand,
  remedyForCause,
} from "../../src/failureRemedy";
import { runOnlineBootstrap } from "../../src/onlineBootstrap";
import { captureProcessExit, recordProcessExit } from "../exitCapture";
import { fileKeyStore } from "../../src/keyStore";

// 32 zero bytes in base64url (43 chars, no padding).
const TOKEN_A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
// 32 0x01 bytes in base64url: a second valid token for the mismatched-secret case.
const TOKEN_B = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";

// A fixed signing identity for the runProtocol-level warn-gate tests below. Its
// content is never verified in these tests (runExchange is mocked), so any valid
// identity will do.
const signingIdentityFixture = await generateSigningIdentity("test-party", {
  privateKey: {
    kty: "EC",
    crv: "P-256",
    x: "JHWxrL6MWMbpKlF5G-EULYpHJ5M6PnEdleg66V0RCvo",
    y: "ZQuEikGWXN5_AKJYN-xh_HjLnqrQG4QpVkzPocFYbJg",
    d: "AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw",
  },
});
const signerFixture = await signingKeyHandleFromIdentity(
  signingIdentityFixture,
);

// Values unused because runExchange and buildOutputTableRows are mocked.
const minimalPrepared = minimalPreparedExchange();

// PEER_WAIT_HANG_BACKSTOP_MS bounds every peer wait a two-party case makes,
// including teardown; it is not a timing assertion since the mocked
// runExchange resolves for both parties in milliseconds. Each case sets its
// own vitest timeout five seconds above this budget so an exhausted budget
// still shows the diagnosable timeout instead of a generic vitest kill. A
// second group needs the same 20 s because a filedrop connection pointed at a
// nonexistent path spends about three seconds in its ENOENT retry schedule.
const PEER_WAIT_HANG_BACKSTOP_MS = 15_000;

// Both parties of every two-party case: a 1 ms poll so the rendezvous and key
// exchange settle without waiting on the polling cadence, and the budget above
// in place of the one-hour default.
const TWO_PARTY_OPTIONS = {
  pollIntervalMs: 1,
  peerTimeoutMs: PEER_WAIT_HANG_BACKSTOP_MS,
  inactivityTimeoutMs: PEER_WAIT_HANG_BACKSTOP_MS,
};

// LONE_PARTY_PEER_BUDGET_MS is the peer-wait budget for lone-party cases that
// wait for a partner who never arrives; each spends it in full, and file-sync
// also races every transport op against a copy of it. It must stay well above
// the cost of one transport op, or a slow op reports a stalled-transport error
// instead of the peer-silence timeout the case is testing. A case whose party
// reaches teardown holding an unconsumed frame spends this budget a second
// time, in the terminal-frame drain.
const LONE_PARTY_PEER_BUDGET_MS = 2_000;

let tmpDir: string;
let dropDir: string;

// fd-3 sentinel and capture: wrap writeSync so a write to the machine-interface
// descriptor (EVENT_STREAM_FD = 3) is captured into a buffer instead of
// reaching the real descriptor, which the test process does not own; every
// other fd passes through unchanged. A test run under --event-stream drains
// the capture with takeFd3Lines() and asserts on the parsed events; afterEach
// then asserts the capture is EMPTY, pinning that a flag-off run writes
// nothing to fd 3 and a flag-on test accounts for every line it caused.
const EVENT_STREAM_FD = 3;
let fd3Chunks: Buffer[];
let realWriteSync: typeof fs.writeSync;

// A persistence loss on a completed run moves the REAL process.exitCode (that is
// the contract: an unattended supervisor reads it), so every test here is fenced
// -- the value is snapshotted before each test and put back after, and a test
// that expects a loss asserts the code inside its own body, before this fires.
// Without the fence one such test would hand its 73 to the whole worker.
let exitCodeBeforeTest: typeof process.exitCode;

/** Drain the captured fd-3 bytes and return them parsed, one event per line. */
function takeFd3Lines(): Array<Record<string, unknown>> {
  const text = Buffer.concat(fd3Chunks).toString("utf8");
  fd3Chunks.length = 0;
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

beforeEach(() => {
  exitCodeBeforeTest = process.exitCode;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-proto-integ-"));
  dropDir = path.join(tmpDir, "drop");
  mockState.dropDir = dropDir;
  mockState.infos.length = 0;
  mockState.warnings.length = 0;
  mockState.errors.length = 0;
  mockState.debugs.length = 0;
  mockState.runExchangeEntries = 0;
  mockState.lastSftpAdapterOptions = undefined;
  mockState.unwritableKeyFilePath = undefined;
  mockState.unmarkableKeyFilePath = undefined;
  mockState.onRotationMarked = undefined;
  mockState.teardownGate = undefined;
  mockState.keyFileBeforeRotation = {};
  mockState.termsRotation = undefined;
  mockState.expireTeardown = false;
  mockState.memoryReadings = undefined;
  fs.mkdirSync(dropDir);

  fd3Chunks = [];
  realWriteSync = fs.writeSync;
  vi.spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    ...args: unknown[]
  ) => {
    if (fd === EVENT_STREAM_FD) {
      const [buffer, offset, length] = args as [Buffer, number, number];
      fd3Chunks.push(Buffer.from(buffer.subarray(offset, offset + length)));
      return length;
    }
    return (realWriteSync as (...a: unknown[]) => number)(fd, ...args);
  }) as typeof fs.writeSync);
});

afterEach(async () => {
  process.exitCode = exitCodeBeforeTest;
  // Empty on a flag-off run (nothing may reach fd 3 without --event-stream);
  // empty after a flag-on test too, because the test must have drained and
  // asserted every line it caused via takeFd3Lines().
  expect(fd3Chunks).toHaveLength(0);
  vi.mocked(fs.writeSync).mockRestore();
  // Clear any unconsumed mockImplementationOnce entries. When a test times out
  // before runExchange is called, the pending entry remains in the queue and
  // the next test receives a stale blocking promise instead of the default
  // polling implementation, causing it to hang indefinitely. mockReset() drains
  // the queue; mockImplementation() then restores the default polling behavior
  // for the next test.
  vi.mocked(runExchange).mockReset();
  vi.mocked(runExchange).mockImplementation(defaultRunExchange as never);
  vi.mocked(exchangeRecordFromFailure).mockReset();
  vi.mocked(exchangeRecordFromFailure).mockReturnValue(undefined);
  vi.mocked(exchangeRecordOwedButUnbuilt).mockReset();
  vi.mocked(exchangeRecordOwedButUnbuilt).mockReturnValue(false);
  vi.mocked(authenticateConnection).mockReset();
  vi.mocked(authenticateConnection).mockImplementation(
    (
      await vi.importActual<typeof import("@alcove/session/auth")>(
        "@alcove/session/auth",
      )
    ).authenticateConnection,
  );
  mockState.dropDir = "";
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test.each([
  { channel: "sftp" as const, server: { host: "sftp.example.org" } },
  { channel: "filedrop" as const, path: "/drop" },
])(
  "a $channel run's receive deadline is inactivity_timeout_ms, never peer_timeout_ms",
  (block) => {
    expect(
      fileSyncInactivityTimeoutMs({
        ...block,
        options: { peerTimeoutMs: 5_000, inactivityTimeoutMs: 90_000 },
      }),
    ).toBe(90_000);
    expect(
      fileSyncInactivityTimeoutMs({
        ...block,
        options: { peerTimeoutMs: 5_000 },
      }),
    ).toBe(DEFAULT_PEER_INACTIVITY_TIMEOUT_MS);
  },
);

// --- Pre-flight validation ---------------------------------------------------

test("rejects before opening a connection when keyFilePath is whitespace-only", async () => {
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore("   ") },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
    }),
  ).rejects.toThrow("key file path is empty");
});

test("a first round over the per-set maximum is refused before any file is written", async () => {
  // 301 values held once each, checked against a maximum of 300, stand in for
  // one past the real maximum: the check's bound is the library's to pin, and
  // what the dispatch decides is that the refusal comes before the transport is
  // built and exits 64.
  const names = Array.from(
    { length: 301 },
    (_unused, i) =>
      `zq${String.fromCharCode(97 + Math.floor(i / 26))}` +
      String.fromCharCode(97 + (i % 26)),
  );
  const prepared = prepareForExchange(
    {
      linkageTerms: {
        ...getDefaultLinkageTerms("Inviter"),
        linkageFields: [{ name: "firstName", type: "first_name" }],
        linkageKeys: [
          { name: "firstName", elements: [{ field: "firstName" }] },
        ],
      },
    },
    "Inviter",
    names.map((name) => ({ first_name: name })),
    ["first_name"],
  );
  const check = vi.mocked(assertFirstRoundWithinSetMaximum);
  const actual = check.getMockImplementation()!;
  check.mockImplementationOnce((checked) =>
    actual(checked, { maxValues: 300 }),
  );
  const error = await runProtocol({
    connection: { channel: "filedrop", path: dropDir },
    auth: null,
    prepared,
    output: path.join(tmpDir, "out.csv"),
    verbosity: -1,
    loggerName: "test",
  }).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(check).toHaveBeenCalledWith(prepared, expect.anything());
  expect(error).toBeInstanceOf(RoundSetLimitError);
  expect((error as Error).message).toMatch(
    /at least 301 values to send, over the 300 one PSI set can hold/,
  );
  expect(exitCodeForError(error)).toBe(64);
  expect(fs.readdirSync(dropDir)).toEqual([]);
  expect(vi.mocked(runExchange)).not.toHaveBeenCalled();
});

test("rejects before opening a connection when saveIntent is passed on an authenticated exchange", async () => {
  // saveIntent drives the zero-setup `--save` bootstrap, which is meaningful
  // only on the unauthenticated path. Passing it alongside authentication is a
  // misuse: the guard must reject it up front, before any connection is opened
  // (and before the keyFilePath pre-flight), so a stray save field never rides
  // the authenticated channel.
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(path.join(tmpDir, "k.key")),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
      saveIntent: true,
    }),
  ).rejects.toThrow("only valid on an unauthenticated");
});

test("rejects before opening a connection when onlineSetup is passed on an unauthenticated exchange", async () => {
  // The configuration step runs after the terms exchange of an authenticated
  // run only. Passing it with `authentication: null` is a misuse: the guard
  // must reject it up front rather than silently dropping the step so the
  // write never runs.
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
      onlineSetup: freshOnlineSetup(() => {
        /* never invoked: the guard rejects before the step would run */
      }),
    }),
  ).rejects.toThrow("only valid on an authenticated exchange");
});

test.skipIf(process.getuid?.() === 0)(
  "rejects before opening a connection when keyFilePath parent is not writable",
  async () => {
    // The current user cannot create a file in the directory, so saveKeyFile
    // would fail after the key exchange. The pre-flight should catch this.
    // Root bypasses mode bits, so the probe would succeed there instead.
    const readOnlyDir = path.join(tmpDir, "readonly");
    fs.mkdirSync(readOnlyDir);
    denyDirectoryWrites(readOnlyDir);
    try {
      await expect(
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
          },
          auth: {
            sharedSecret: TOKEN_A,
            keyStore: fileKeyStore(path.join(readOnlyDir, "key.json")),
          },
          prepared: minimalPrepared,
          output: undefined,
          verbosity: -1,
          loggerName: "test",
        }),
      ).rejects.toThrow("not writable");
    } finally {
      // Restore write access so afterEach can remove the tmp dir.
      restoreDirectoryWrites(readOnlyDir);
    }
  },
);

test("rejects before opening a connection when keyFilePath parent exists but is a regular file", async () => {
  // statSync resolves the parent successfully but isDirectory() returns false.
  // Without the dedicated branch in runProtocol the failure would not show
  // until saveKeyFile attempted fs.mkdirSync on a non-directory path.
  const fileParent = path.join(tmpDir, "not-a-dir");
  fs.writeFileSync(fileParent, "");
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(path.join(fileParent, "key.json")),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
    }),
  ).rejects.toThrow("exists but is not a directory");
});

test("creates the keyFilePath parent directory when it does not yet exist", async () => {
  // saveKeyFile calls mkdirSync({ recursive: true }), so a keyFilePath whose
  // parent does not exist is a valid configuration that the pre-flight must
  // accept. The pre-flight mirrors that behavior by creating the directory.
  const createdParent = path.join(tmpDir, "newly-created", "nested");
  expect(fs.existsSync(createdParent)).toBe(false);
  // authentication: null skips runProtocol's authentication branch, but the keyFilePath
  // probe runs only when authentication is set. To exercise the probe and
  // still abort before the full exchange, point dropDir at a path that
  // localFSClient cannot open so runProtocol throws after the probe runs.
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: "/nonexistent-path-that-cannot-exist-alcove-test",
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(path.join(createdParent, "key.json")),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
    }),
  ).rejects.toThrow();
  // The probe succeeded only if the parent was created.
  expect(fs.existsSync(createdParent)).toBe(true);
}, 20_000);

test("rejects before opening a connection when keyFilePath itself is a directory", async () => {
  // Pre-flight must reject when keyFilePath points at an existing directory:
  // saveKeyFile's renameSync would fail post-handshake (after the partner
  // may have already rotated), forcing an unnecessary re-invitation.
  const keyDirAsFile = path.join(tmpDir, "key-as-directory");
  fs.mkdirSync(keyDirAsFile);
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(keyDirAsFile),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
    }),
  ).rejects.toThrow("not a regular file");
});

test("does not mutate the caller-supplied auth object when trimming whitespace from keyFilePath", async () => {
  // A keyFilePath of "  ./key  " is almost certainly a user typo and must
  // not produce a file with literal whitespace in its name. The pre-flight
  // uses the trimmed value internally without mutating the caller's auth
  // object, so the supplied reference is observable as the caller passed it.
  const realKey = path.join(tmpDir, "real-key.json");
  const originalPath = `  ${realKey}  `;
  const auth = {
    sharedSecret: TOKEN_A,
    keyStore: fileKeyStore(originalPath),
  };
  // Force the run to fail after the pre-flight runs by pointing dropDir at
  // a non-existent path; the pre-flight write probe must succeed (which
  // requires the trimmed path to be usable) for the test to be meaningful.
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: "/nonexistent-path-that-cannot-exist-alcove-test",
      },
      auth,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
    }),
  ).rejects.toThrow();
  expect(auth.keyStore.location).toBe(originalPath);
}, 20_000);

test.skipIf(process.platform === "win32")(
  "rejects before opening a connection when keyFilePath parent is a dangling symlink",
  async () => {
    // statSync follows symlinks, so a dangling-symlink parent shows as
    // ENOENT. The lstat probe distinguishes "dangling symlink" from "missing
    // path" and the message must include the dangling-symlink hint.
    // symlink semantics differ on Win
    const target = path.join(tmpDir, "missing-target");
    const link = path.join(tmpDir, "dangling-link");
    fs.symlinkSync(target, link);
    await expect(
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
        },
        auth: {
          sharedSecret: TOKEN_A,
          keyStore: fileKeyStore(path.join(link, "key.json")),
        },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test",
      }),
    ).rejects.toThrow("dangling");
  },
);

test.skipIf(process.platform === "win32")(
  "a key file that is a symlink naming nothing is refused before any contact, naming the link",
  async () => {
    const link = path.join(tmpDir, ".alcove.key");
    fs.symlinkSync(path.join(tmpDir, "moved", "real.key"), link);
    const error = await runProtocol({
      connection: { channel: "filedrop", path: dropDir },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(link) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
    }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((error as Error).message).toContain(
      `key file ${link} is a symbolic link that names no file.`,
    );
    expect(exitCodeForError(error)).toBe(64);
    expect(fs.existsSync(path.join(tmpDir, "moved"))).toBe(false);
    expect(fs.readdirSync(dropDir)).toEqual([]);
    expect(vi.mocked(runExchange)).not.toHaveBeenCalled();
  },
);

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a symlinked key file whose own folder is not writable is refused before any contact",
  async () => {
    const lockedDir = path.join(tmpDir, "locked");
    fs.mkdirSync(lockedDir);
    const real = path.join(lockedDir, "real.key");
    fs.writeFileSync(real, "{}", { mode: 0o600 });
    const link = path.join(tmpDir, ".alcove.key");
    fs.symlinkSync(real, link);
    denyDirectoryWrites(lockedDir);
    try {
      const error = await runProtocol({
        connection: { channel: "filedrop", path: dropDir },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(link) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test",
      }).then(
        () => undefined,
        (err: unknown) => err,
      );
      expect((error as Error).message).toContain(
        `key file parent directory ${fs.realpathSync(lockedDir)} is not writable`,
      );
      expect(exitCodeForError(error)).toBe(64);
      expect(fs.readdirSync(dropDir)).toEqual([]);
      expect(vi.mocked(runExchange)).not.toHaveBeenCalled();
    } finally {
      restoreDirectoryWrites(lockedDir);
    }
  },
);

test("rejects and cleans up when conn.open() itself throws (opened=false cleanup path)", async () => {
  // Uses a path that does not exist so that LocalFSClient.connect() ->
  // fs.access() throws ENOENT. open() rejects before opened=true, exercising
  // the doCleanup branch where close() runs idempotently on a connection that
  // was never opened (no teardown to perform).
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: "/nonexistent-path-that-cannot-exist-alcove-test",
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
    }),
  ).rejects.toThrow();
}, 20_000);

// --- Unauthenticated exchange paths ------------------------------------------

test("authentication=null runs the exchange without authentication and without error", async () => {
  // Zero-setup path: authentication: null tells runProtocol to skip authentication and
  // emit no warning. Output is left undefined so writeOutput writes to stdout
  // rather than a temp file whose parent may be deleted before the stream
  // flushes.
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);
  // No assertion on key files: no rotation occurs when auth is null.
}, 20_000);

test("the local own-columns selection reaches the result formatter", async () => {
  // The config key changes only what this party writes for itself, so the one
  // thing the CLI owes it is the hand-off: the selection prepareForExchange
  // returned must reach buildOutputTableRows, which composes the file.
  vi.mocked(buildOutputTableRows).mockClear();
  const carrying = minimalPreparedExchange({ includeOwnColumns: "all" });
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: carrying,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);
  const selections = vi
    .mocked(buildOutputTableRows)
    .mock.calls.map((call) => call[4]);
  // One party set the key and the other did not, and neither answer is the
  // other's: an absent key composes the result the partner's values alone make.
  expect(selections).toContain("all");
  expect(selections).toContain(undefined);
  expect(selections).toHaveLength(2);
}, 20_000);

// --- The resolved run shape, named at the pre-round boundary ---------------------

// A runExchange that fires the pre-round boundary with one resolved shape and then
// finishes like the default, or with `settled` where the configuration under test
// ends somewhere else. Both parties get it -- runProtocol's rendering is
// per-party -- so each renders the shape handed to it, and only the party under
// --event-stream puts its lines on fd 3.
function runExchangeConfirming(
  runShape: ResolvedRunShape,
  settled?: Record<string, unknown>,
  partnerTerms: { identity?: string } = { identity: "Party B" },
) {
  return async (
    _conn: unknown,
    _role: unknown,
    _prepared: unknown,
    options: {
      onProtocolConfirmed?: (
        partnerTerms: unknown,
        resolvedRole: unknown,
        shape: ResolvedRunShape,
      ) => void;
    },
  ): Promise<unknown> => {
    options.onProtocolConfirmed?.(partnerTerms, "receiver", runShape);
    const byDefault = await defaultRunExchange();
    return settled ?? byDefault;
  };
}

test("names a deduplicating cardinality and warns on an over-bound projection", async () => {
  // 3,163 records a side projects 10,004,569 pairs, past the advisory bound. The
  // run continues -- nothing refuses on a projection -- so both notices must
  // reach the operator while the run is still going: on stderr, and on the
  // machine-interface stream a supervisor or a console seat reads instead of it.
  const runShape: ResolvedRunShape = {
    cardinality: "many-to-many",
    localDeduplicate: true,
    partnerDeduplicate: true,
    localRecordCount: 3163,
    localDeclaredRecordCount: 3163,
    partnerRecordCount: 3163,
    localExpectsOutput: true,
    partnerAssociationTableWithheld: false,
  };
  const { cardinalityNotice, pairTableAdvisory } =
    describeResolvedRunShape(runShape);
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming(runShape) as never,
  );
  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // Composed by the library and rendered here unchanged, so the CLI and the
  // browser seats cannot drift into two wordings of the one fact.
  expect(mockState.infos).toContain(cardinalityNotice);
  expect(mockState.infos).toContain(pairTableAdvisory);
  expect(mockState.warnings).not.toContain(cardinalityNotice);
  expect(mockState.warnings).not.toContain(pairTableAdvisory);
  expect(pairTableAdvisory).toContain("10,004,569");

  // Both ride the warning event, ahead of the terminal one, and in the order
  // they were raised.
  const lines = takeFd3Lines();
  expect(lines.map((l) => l.type)).toEqual([
    "waitingForPartner",
    "stages",
    "warning",
    "warning",
    "metrics",
    "result",
  ]);
  expect(lines[2].message).toBe(cardinalityNotice);
  expect(lines[3].message).toBe(pairTableAdvisory);
  // Two notices raised at the same boundary, under two sources: a supervisor
  // alerting on the projection alone reads the second without the first.
  expect(lines[2].source).toBe("resolvedCardinality");
  expect(lines[3].source).toBe("pairTableAdvisory");
}, 20_000);

describe("a run whose native matching engine does not load", () => {
  afterEach(() => {
    vi.mocked(loadCliPsiBackend).mockReset();
  });

  /** One exchange in which each party's native load ends in `info`; party a
   * writes the event stream, whose warning lines are returned. */
  async function runWithout(info: {
    error?: unknown;
  }): Promise<Array<Record<string, unknown>>> {
    vi.mocked(loadCliPsiBackend).mockImplementation((options) => {
      options?.onNativeUnavailable?.(info);
      return Promise.resolve({ library: {} as PackedEngine, backend: "wasm" });
    });
    vi.mocked(runExchange).mockImplementation(runExchangeWithAudit as never);
    mockFd3Open();
    const party = (loggerName: string, eventStream: boolean) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName,
        fileSyncRuntime: { eventStream },
      });
    try {
      await Promise.all([party("test-a", true), party("test-b", false)]);
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }
    return takeFd3Lines().filter((line) => line.type === "warning");
  }

  const WORDS =
    "Matching will be slower in this run, because Alcove's faster matching " +
    "engine did not load. The slower engine gives the same result. See " +
    "https://alcoveproject.org/docs/CLI" +
    "#when-the-faster-matching-engine-does-not-load for what to do. Reason: ";

  test("says so once for each run as information, with the reason on one line, and on the event stream", async () => {
    const events = await runWithout({
      error: Object.assign(
        new Error(
          "The specified module could not be found.\r\nC:\\a\\node.napi.node",
        ),
        { code: "ERR_DLOPEN_FAILED" },
      ),
    });
    const slower = mockState.infos.filter((line) =>
      line.startsWith("Matching will be slower"),
    );
    expect(mockState.warnings.join("\n")).not.toContain("slower");
    expect(slower).toEqual(
      Array(2).fill(
        `${WORDS}The specified module could not be found. C:\\\\a\\\\node.napi.node`,
      ),
    );
    expect(events).toEqual([
      expect.objectContaining({
        source: "slowerMatching",
        message: slower[0],
        unescapedMessage: `${WORDS}The specified module could not be found. C:\\a\\node.napi.node`,
      }),
    ]);
  }, 20_000);

  test("says nothing on a platform with no prebuilt engine", async () => {
    expect(await runWithout({})).toEqual([]);
    expect(
      [...mockState.warnings, ...mockState.infos].join("\n"),
    ).not.toContain("slower");
    expect(mockState.debugs).toContain(
      "native PSI addon unavailable (no prebuild for this platform), using WASM",
    );
  }, 20_000);
});

/** Both parties' warning for the stubbed empty result table. */
const ZERO_MATCH_WARNINGS = [
  zeroMatchWarning({ kind: "stdout", matchedRows: 0 }),
  zeroMatchWarning({ kind: "stdout", matchedRows: 0 }),
];

test("leaves the pre-round boundary silent on a one-to-one run", async () => {
  // The cardinality that adds no multiplicity is the one every consent surface
  // already describes, so naming it here would be noise on the ordinary run.
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming({
      cardinality: "one-to-one",
      localDeduplicate: false,
      partnerDeduplicate: false,
      localRecordCount: 3163,
      localDeclaredRecordCount: 3163,
      partnerRecordCount: 3163,
      localExpectsOutput: true,
      partnerAssociationTableWithheld: false,
    }) as never,
  );
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  // The stubbed result table is empty, so each party's zero-match warning is
  // the one warning expected here.
  expect(mockState.warnings).toStrictEqual([]);
  expect(
    mockState.infos.filter((line) => ZERO_MATCH_WARNINGS.includes(line)),
  ).toStrictEqual(ZERO_MATCH_WARNINGS);
}, 20_000);

test("an unnamed partner on a record-filing run takes its own warning class", async () => {
  // Two warnings of one run, raised for unrelated reasons: the partner named
  // nobody, and the record could not be built. A supervisor that alerts on the
  // second reads them apart by source alone.
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming(
      {
        cardinality: "one-to-one",
        localDeduplicate: false,
        partnerDeduplicate: false,
        localRecordCount: 3,
        localDeclaredRecordCount: 3,
        partnerRecordCount: 3,
        localExpectsOutput: true,
        partnerAssociationTableWithheld: false,
      },
      undefined,
      {},
    ) as never,
  );
  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: path.join(tmpDir, "out-a"),
        verbosity: -1,
        loggerName: "test-a",
        writeRecord: true,
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const warnings = takeFd3Lines().filter((l) => l.type === "warning");
  expect(warnings.map((l) => l.source)).toEqual([
    "unnamedPartnerRecord",
    "persistenceLoss",
  ]);
  expect(warnings[0].message).toBe(UNNAMED_PARTNER_ACCOUNTING_NOTE);
}, 20_000);

// --- the post-run entity-cluster diagnostic ------------------------------------

const CLUSTER_SUMMARY = {
  clusterCount: 2,
  localRows: 3,
  partnerRows: 3,
  shapes: [
    { localRows: 2, partnerRows: 2, distinctValues: 2, clusters: 1 },
    { localRows: 1, partnerRows: 1, distinctValues: 1, clusters: 1 },
  ],
};

const MANY_TO_MANY_SHAPE: ResolvedRunShape = {
  cardinality: "many-to-many",
  localDeduplicate: true,
  partnerDeduplicate: true,
  localRecordCount: 3,
  localDeclaredRecordCount: 3,
  partnerRecordCount: 3,
  localExpectsOutput: true,
  partnerAssociationTableWithheld: false,
};

async function runBothParties(): Promise<void> {
  await Promise.all(
    ["test-a", "test-b"].map((loggerName) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName,
      }),
    ),
  );
}

test("states how the closure grouped the result a many-to-many run wrote", async () => {
  // The figures are the run's own; what this pins is that the seat states them
  // where the operator reads its result, in `@alcove/psi`'s composition rather
  // than one the CLI writes itself.
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming(MANY_TO_MANY_SHAPE, {
      associationTable: [[], []],
      partnerPayload: {},
      matching: STUB_MATCHING,
      entityClusters: CLUSTER_SUMMARY,
    }) as never,
  );
  await runBothParties();

  expect(mockState.infos).toContain(describeEntityClusters(CLUSTER_SUMMARY));
}, 20_000);

test("says nothing about clusters on a run that reported none", async () => {
  // Every cardinality but the both-sided one leaves `@alcove/psi` reporting no
  // summary, and the seat reads that rather than the cardinality label.
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming(MANY_TO_MANY_SHAPE) as never,
  );
  await runBothParties();

  expect(
    mockState.infos.filter((line) => line.includes("Entity clusters")),
  ).toStrictEqual([]);
}, 20_000);

test("puts the cluster summary on the terminal event a many-to-many run emits", async () => {
  // The console seat and a supervisor reading fd 3 see no info line, so the
  // terminal event is their only route to the grouping. Absent it, the console
  // can never state what the closure grouped the result into.
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming(MANY_TO_MANY_SHAPE, {
      associationTable: [[], []],
      partnerPayload: {},
      matching: STUB_MATCHING,
      entityClusters: CLUSTER_SUMMARY,
    }) as never,
  );
  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  const terminal = lines[lines.length - 1];
  expect(terminal.type).toBe("result");
  expect(terminal.entityClusters).toEqual(CLUSTER_SUMMARY);
}, 20_000);

test("leaves the terminal event without the field on a run that grouped nothing", async () => {
  // `@alcove/psi` composes no summary under any other cardinality, and the seat
  // reads that rather than the cardinality label: the field's absence is what a
  // consumer keys on.
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming(MANY_TO_MANY_SHAPE) as never,
  );
  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  const terminal = lines[lines.length - 1];
  expect(terminal.type).toBe("result");
  expect("entityClusters" in terminal).toBe(false);
}, 20_000);

test("states nothing about deduplication where neither party turned it on", async () => {
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming({
      cardinality: "one-to-one",
      localDeduplicate: false,
      partnerDeduplicate: false,
      localRecordCount: 4,
      localDeclaredRecordCount: 4,
      partnerRecordCount: 6,
      localExpectsOutput: true,
      partnerAssociationTableWithheld: false,
    }) as never,
  );
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  expect(
    mockState.infos.filter((line) => line.includes("Deduplication")),
  ).toEqual([]);
  expect(mockState.warnings).toStrictEqual([]);
  expect(
    mockState.infos.filter((line) => ZERO_MATCH_WARNINGS.includes(line)),
  ).toStrictEqual(ZERO_MATCH_WARNINGS);
}, 20_000);

test("states who turned deduplication on and what the run matches", async () => {
  const matching = {
    localDeduplicate: false,
    partnerDeduplicate: true,
    cardinality: "one-to-many",
  } as const;
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming({
      ...matching,
      localRecordCount: 4,
      localDeclaredRecordCount: 4,
      partnerRecordCount: 6,
      localExpectsOutput: true,
      partnerAssociationTableWithheld: false,
    }) as never,
  );
  await runBothHalves(path.join(tmpDir, "deduplicating"));

  expect(mockState.infos).toContain(describeResolvedMatching(matching));
}, 20_000);

test("tells a non-receiving party what the run's completion tells it too", async () => {
  // The contradiction this closes, end to end on one seat: only the declaring
  // "many" party is required to expect output, so the "one" party of a
  // one-to-many run can legitimately receive none, and a pre-round notice naming
  // its result file meets the same run's completion line ("you receive no
  // result, so no result file was written") minutes later.
  vi.mocked(runExchange).mockImplementation(
    runExchangeConfirming(
      {
        cardinality: "one-to-many",
        localDeduplicate: false,
        partnerDeduplicate: true,
        localRecordCount: 4,
        localDeclaredRecordCount: 4,
        partnerRecordCount: 6,
        localExpectsOutput: false,
        partnerAssociationTableWithheld: false,
      },
      // What the library hands a party its terms give no output: no association
      // table, which is what the completion line below reads.
      {
        associationTable: undefined,
        partnerPayload: {},
        matching: STUB_MATCHING,
      },
    ) as never,
  );
  const output = path.join(tmpDir, "no-output-party");

  await runBothHalves(output);

  const notice = mockState.infos.find((line) =>
    line.startsWith("This exchange resolved to one-to-many"),
  );
  expect(notice).toContain("you receive no result from this run");
  expect(notice).not.toContain("Your result file");
  // The two lines the one run puts in front of the same operator agree.
  expect(
    mockState.infos.some((line) => line.includes("you receive no result")),
  ).toBe(true);
  expect(resultFilesIn(output)).toEqual([]);
}, 20_000);

// --- Self-attested record persistence via runProtocol ------------------------

/** The result files a run wrote in `folder`, by name. */
function resultFilesIn(folder: string): string[] {
  if (!fs.existsSync(folder)) return [];
  return fs
    .readdirSync(folder)
    .filter((name) => name.startsWith("alcove-results-"));
}

/** The record files a run wrote in `folder`, by name. */
function recordFilesIn(folder: string): string[] {
  if (!fs.existsSync(folder)) return [];
  return fs
    .readdirSync(folder)
    .filter((name) => name.startsWith("alcove-record-"));
}

const sampleRecord: ExchangeRecord = {
  version: "alcove-exchange-record/v2",
  outcome: "completed",
  certificateMismatchObserved: false,
  createdAt: "2026-01-02T03:04:05.000Z",
  termsHash: "hQi6gjL9Z0RFtfz2TZVqXmUF1Cu8PaBFbClOJ9R8l_Q",
  localIdentity: "Party A",
  partnerIdentity: "Party B",
  governance: {
    algorithm: "psi",
    matchingBasis: [{ name: "ssn", type: "ssn" }],
    payloadSent: [],
    payloadReceived: [],
    matching: {
      localDeduplicate: false,
      partnerDeduplicate: false,
      cardinality: "one-to-one",
    },
  },
  recordsExposed: 5,
  bindingNonce: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  commitments: {
    localPayloadSent: "We5eIlrtkWBUe1uSGrla5rvLs0YhGFPPVDjk4EPX2k8",
    partnerPayloadReceived: "IFfNSyYoX8tKe2k-o6TjmrS1sW1ndtpZjexzR-fZa5g",
  },
  agreedTerms: {
    localTerms: getDefaultLinkageTerms("Party A"),
    partnerTerms: getDefaultLinkageTerms("Party B"),
  },
};
const sampleKeys: VerificationKeys = {
  version: "alcove-exchange-keys/v1",
  salts: {
    localPayloadSent: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
    partnerPayloadReceived: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI",
  },
};
const audit = { record: sampleRecord, keys: sampleKeys };

// Drain the drop directory exactly as the default mock does (so neither party's
// cleanup races the other's poller), then return the audit alongside the usual
// fields.
async function runExchangeWithAudit(): Promise<unknown> {
  const base = (await defaultRunExchange()) as Record<string, unknown>;
  return { ...base, audit };
}

test("writes the self-attested record and verification keys when runExchange returns an audit", async () => {
  // Covers the record-write wiring in runProtocol (the runExchange audit ->
  // writeExchangeRecord call), which the default mock leaves unexercised by
  // returning no audit. Each party's runExchange returns a built audit and is
  // given its own record output paths; both the record and its keys must land
  // on disk and round-trip the schema parsers.
  vi.mocked(runExchange).mockImplementation(runExchangeWithAudit as never);

  const folderA = path.join(tmpDir, "out-a");
  const folderB = path.join(tmpDir, "out-b");
  const recordA = recordFilePathIn(folderA, sampleRecord.createdAt);
  const recordB = recordFilePathIn(folderB, sampleRecord.createdAt);
  const keysA = keysPathFor(recordA);
  const keysB = keysPathFor(recordB);

  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: folderA,
      verbosity: -1,
      loggerName: "test-a",
      writeRecord: true,
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: folderB,
      verbosity: -1,
      loggerName: "test-b",
      writeRecord: true,
    }),
  ]);

  for (const [rec, keyPath] of [
    [recordA, keysA],
    [recordB, keysB],
  ] as const) {
    expect(
      parseExchangeRecord(JSON.parse(fs.readFileSync(rec, "utf8"))),
    ).toEqual(sampleRecord);
    expect(
      parseVerificationKeys(JSON.parse(fs.readFileSync(keyPath, "utf8"))),
    ).toEqual(sampleKeys);
  }
}, 20_000);

test("a record the run was asked for and could not write warns on fd 3 and exits 73", async () => {
  // The unattended case: records are enabled, the exchange succeeds, and the
  // record write fails (here on a directory standing at the record's path). A
  // supervisor that discards stderr would otherwise see a clean exit 0 for a
  // run that produced no audit artifact. Both machine channels must send it: a
  // warning event ahead of the terminal event, and exit code 73 (EX_CANTCREAT,
  // per docs/WHEN_A_RUN_FAILS.md) rather than 69, which tells a supervisor to retry.
  // The terminal event stays `result` since the exchange itself succeeded.
  const folderA = path.join(tmpDir, "out-a");
  const folderB = path.join(tmpDir, "out-b");
  fs.mkdirSync(recordFilePathIn(folderA, sampleRecord.createdAt), {
    recursive: true,
  });
  vi.mocked(runExchange).mockImplementation(runExchangeWithAudit as never);
  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: folderA,
        verbosity: -1,
        loggerName: "test-a",
        writeRecord: true,
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: folderB,
        verbosity: -1,
        loggerName: "test-b",
        writeRecord: true,
      }),
    ]);
    expect(process.exitCode).toBe(73);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // Only party A ran under --event-stream, so every captured line is its own.
  const lines = takeFd3Lines();
  expect(lines.map((l) => l.type)).toEqual([
    "waitingForPartner",
    "stages",
    "warning",
    "metrics",
    "result",
  ]);
  expect(lines[2].source).toBe("persistenceLoss");
  expect(String(lines[2].message)).toContain(
    "the exchange record could not be written to",
  );
  // The successful party is untouched: its record landed and its exit is clean.
  expect(fs.existsSync(recordFilePathIn(folderB, sampleRecord.createdAt))).toBe(
    true,
  );
}, 20_000);

// The fixed text runProtocol reports when records were asked for and runExchange
// returned no audit. It names no destination -- none was ever resolved -- so it
// says instead that nothing was written and that the run must not be re-run.
const NO_RECORD_BUILT_WARNING =
  "no exchange record could be built for this exchange, so none was written; " +
  "the exchange completed, so do not run it again";

test(
  "a record that could not be built warns and exits non-zero",
  { timeout: 20_000 },
  async () => {
    // The other missing-artifact shape: records are enabled, the exchange and its
    // results succeed, and runExchange returns no audit at all -- the record could
    // not be BUILT, warned with its cause inside runExchange, which a supervisor
    // that discards stderr never sees. The default runExchange mock returns
    // exactly that shape. Party B is asked for no record, so the single warning
    // and the non-zero exit are provably party A's.
    const folderA = path.join(tmpDir, "out-a");
    mockFd3Open();
    try {
      await Promise.all([
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: null,
          prepared: minimalPrepared,
          output: folderA,
          verbosity: -1,
          loggerName: "test-a",
          writeRecord: true,
          fileSyncRuntime: { eventStream: true },
        }),
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: null,
          prepared: minimalPrepared,
          output: undefined,
          verbosity: -1,
          loggerName: "test-b",
        }),
      ]);
      expect(process.exitCode).toBe(73);
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }

    const lines = takeFd3Lines();
    expect(lines.map((l) => l.type)).toEqual([
      "waitingForPartner",
      "stages",
      "warning",
      "metrics",
      "result",
    ]);
    expect(lines[2].source).toBe("persistenceLoss");
    expect(lines[2].message).toBe(NO_RECORD_BUILT_WARNING);
    expect(lines[4].resultWritten).toBe(true);
    // What the warning asserts: neither the record nor its keys reached disk.
    expect(recordFilesIn(folderA)).toEqual([]);
  },
);

test("a result file that could not be written fails with the persistence-loss exit code", async () => {
  // The terminal form of the same loss: the exchange completed and only local
  // result generation failed (here a directory stands at the result's path),
  // so re-running would re-send this party's data for an exchange that already
  // happened. The run fails -- there is no result -- but it reaches the command
  // boundary with 73 rather than the 69 a transport fault gets, and the terminal
  // event's `output` category names the finer distinction for a reader of fd 3,
  // with the cause and the step.
  // A backslash in the folder's path on every platform.
  const folderA = path.join(tmpDir, "out\\a");
  fs.mkdirSync(resultFilePath(folderA, sampleRecord.createdAt), {
    recursive: true,
  });
  vi.mocked(runExchange).mockImplementation(runExchangeWithAudit as never);
  mockFd3Open();
  let outcome: PromiseSettledResult<unknown>;
  try {
    [outcome] = await Promise.allSettled([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: folderA,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(outcome.status).toBe("rejected");
  const reason: unknown = (outcome as PromiseRejectedResult).reason;
  expect(annotatedExitCode(reason)).toBe(73);
  // What a command boundary would actually report for it. The stamped property
  // is only half the contract: exchange.test.ts and zeroSetup.test.ts drive the
  // handlers to a real process exit, and this is the rule they share.
  expect(exitCodeForError(reason)).toBe(73);

  const lines = takeFd3Lines();
  const terminal = lines[lines.length - 1];
  expect(terminal.type).toBe("error");
  expect(terminal.category).toBe("output");
  expect(terminal.cause).toEqual({
    kind: "result-file-not-written",
    path: folderA,
  });
  expect(terminal.nextStep).toContain("do not run this exchange again");
  expect(terminal.nextStep).toContain(folderA);
  expect(terminal.message).toContain(
    `The results file could not be written in the folder ${folderA}.`,
  );
}, 20_000);

test("a partner-shaped output-phase fault exits 76, not the local write-loss code", async () => {
  // The other half of the same boundary. buildOutputTableRows's integrity checks run
  // in the output phase but refuse PARTNER-controlled shapes -- here a payload
  // holding no row for a record the association table matched, thrown by the
  // real library function -- and 73's published meaning is that what failed is
  // a local write on this machine. Such a fault is a partner refusal, 76; only
  // the result file failing to reach disk is stamped. The terminal event's
  // `output` category still covers it, since the exchange did complete and must
  // not be re-run.
  const { buildOutputTableRows: libraryBuildOutputTable } =
    await vi.importActual<typeof import("@alcove/exchange/payloadExchange")>(
      "@alcove/exchange/payloadExchange",
    );
  const payloadMissingAMatchedRow: PartnerPayload = {
    columns: ["dob"],
    rowIndices: [5],
    rows: [["1990-01-02"]],
  };
  const associationNamingAnotherRow: AssociationTable = [[0], [7]];
  vi.mocked(buildOutputTableRows).mockImplementation(() =>
    libraryBuildOutputTable(
      associationNamingAnotherRow,
      [],
      [],
      payloadMissingAMatchedRow,
    ),
  );

  mockFd3Open();
  let outcome: PromiseSettledResult<unknown>;
  try {
    [outcome] = await Promise.allSettled([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
    vi.mocked(buildOutputTableRows).mockReturnValue({
      headers: [],
      rowCount: 0,
      rows: [],
    });
  }

  expect(outcome.status).toBe("rejected");
  const reason = (outcome as PromiseRejectedResult).reason as Error & {
    exitCode?: number;
  };
  // The real library refusal, not a stand-in shaped like one.
  expect(reason.message).toContain(
    "missing rows for association table indices",
  );
  expect(annotatedExitCode(reason)).toBeUndefined();
  expect(exitCodeForError(reason)).toBe(76);

  const lines = takeFd3Lines();
  const terminal = lines[lines.length - 1];
  expect(terminal.type).toBe("error");
  expect(terminal.category).toBe("output");
}, 20_000);

test("a partner-shaped output-phase fault reports the post-exchange persistence it skipped", async () => {
  // A --save or online invite/accept run whose result table cannot be built
  // never writes its configuration or key, and the partner may have saved
  // theirs, so the skipped step is named on fd 3 before the terminal error.
  const { buildOutputTableRows: libraryBuildOutputTable } =
    await vi.importActual<typeof import("@alcove/exchange/payloadExchange")>(
      "@alcove/exchange/payloadExchange",
    );
  vi.mocked(buildOutputTableRows).mockImplementation(() =>
    libraryBuildOutputTable([[0], [7]], [], [], {
      columns: ["dob"],
      rowIndices: [5],
      rows: [["1990-01-02"]],
    }),
  );
  const onOutputComplete = vi.fn(() => ({ persisted: true }));

  mockFd3Open();
  let outcome: PromiseSettledResult<unknown>;
  try {
    [outcome] = await Promise.allSettled([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true, onOutputComplete },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
    vi.mocked(buildOutputTableRows).mockReturnValue({
      headers: [],
      rowCount: 0,
      rows: [],
    });
  }

  expect(outcome.status).toBe("rejected");
  expect(exitCodeForError((outcome as PromiseRejectedResult).reason)).toBe(76);
  expect(onOutputComplete).not.toHaveBeenCalled();

  const lines = takeFd3Lines();
  const terminal = lines[lines.length - 1];
  expect(terminal.type).toBe("error");
  expect(terminal.category).toBe("output");
  const warnings = lines.filter((line) => line.type === "warning");
  expect(warnings).toHaveLength(1);
  expect(warnings[0].source).toBe("persistenceLoss");
  expect(String(warnings[0].message)).toContain(
    "could not be built from your partner's payload",
  );
  expect(String(warnings[0].message)).toContain(
    "the post-exchange persistence step did not run",
  );
  expect(
    mockState.errors.some((line) =>
      line.includes("the post-exchange persistence step did not run"),
    ),
  ).toBe(true);
}, 20_000);

test("a stdout result the reader refused exits 73 with the skipped persistence logged before the cause and its remedy", async () => {
  const refused = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  const onOutputComplete = vi.fn(() => ({ persisted: true }));

  mockFd3Open();
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((
    _chunk: string | Uint8Array,
    flushed?: (err?: Error | null) => void,
  ): boolean => {
    flushed?.(refused);
    return true;
  }) as typeof process.stdout.write);
  let outcome: PromiseSettledResult<unknown>;
  try {
    [outcome] = await Promise.allSettled([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true, onOutputComplete },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: path.join(tmpDir, "b-out"),
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    stdoutSpy.mockRestore();
    resetStdoutErrorGuard();
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(outcome.status).toBe("rejected");
  const reason = (outcome as PromiseRejectedResult).reason as Error;
  expect(exitCodeForError(reason)).toBe(73);
  expect(onOutputComplete).not.toHaveBeenCalled();

  const cause = { kind: "result-not-delivered", failure: "write-failed" };
  const lines = takeFd3Lines();
  const warningAt = lines.findIndex(
    (line) => line.type === "warning" && line.source === "persistenceLoss",
  );
  const terminal = lines[lines.length - 1];
  expect(warningAt).toBeGreaterThan(-1);
  expect(warningAt).toBeLessThan(lines.length - 1);
  expect(terminal.type).toBe("error");
  expect(terminal.category).toBe("output");
  expect(terminal.cause).toEqual(cause);

  const rendered =
    "The result could not be written to stdout, so what is past the point " +
    "it stopped is lost.\ncaused by: write EPIPE\n" +
    "The exchange itself completed, so re-running conducts a second one: " +
    "fix the receiving command to read the result to its end, and write the " +
    "result to a path instead of a pipe if it cannot.";
  expect(terminal.message).toBe(rendered);

  // The run logged the skipped persistence before it rejected; the command
  // boundary then logs the failure as the terminal event states it.
  expect(
    mockState.errors.filter((line) =>
      line.startsWith(
        "the result was not delivered, so the post-exchange persistence " +
          "step did not run",
      ),
    ),
  ).toHaveLength(1);
  expect(renderFailureForOperator(reason)).toBe(rendered);
  const exitSpy = captureProcessExit();
  try {
    await expect(
      runOrExit("test-a", () => Promise.reject(reason)),
    ).rejects.toThrow("exit:73");
    expect(exitSpy).toHaveBeenCalledWith(73);
  } finally {
    exitSpy.mockRestore();
  }
}, 20_000);

test("a result-delivery failure on a relay-registering run does not report a local persistence loss", async () => {
  // The relay key registration writes nothing to this party's disk, so the
  // skipped-persistence notice a failed result raises for a local write does
  // not apply to it; the exchange command registers on its failure path.
  const { buildOutputTableRows: libraryBuildOutputTable } =
    await vi.importActual<typeof import("@alcove/exchange/payloadExchange")>(
      "@alcove/exchange/payloadExchange",
    );
  vi.mocked(buildOutputTableRows).mockImplementation(() =>
    libraryBuildOutputTable([[0], [7]], [], [], {
      columns: ["dob"],
      rowIndices: [5],
      rows: [["1990-01-02"]],
    }),
  );
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const onRemoteFollowUp = vi.fn();

  mockFd3Open();
  let outcome: PromiseSettledResult<unknown>;
  try {
    [outcome] = await Promise.allSettled([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: {
          sharedSecret: TOKEN_A,
          keyStore: fileKeyStore(keyFileA),
          onRotatedSecretStoring: () => {},
        },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true, onRemoteFollowUp },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
    vi.mocked(buildOutputTableRows).mockReturnValue({
      headers: [],
      rowCount: 0,
      rows: [],
    });
  }

  expect(outcome.status).toBe("rejected");
  expect(exitCodeForError((outcome as PromiseRejectedResult).reason)).toBe(76);
  expect(onRemoteFollowUp).not.toHaveBeenCalled();
  expect(loadKeyFile(keyFileA)?.relayRegistrationPendingSince).toBeDefined();

  const lines = takeFd3Lines();
  expect(lines[lines.length - 1].type).toBe("error");
  expect(
    lines.filter(
      (line) => line.type === "warning" && line.source === "persistenceLoss",
    ),
  ).toEqual([]);
  expect(
    mockState.errors.some((line) => line.includes("did not reach disk")),
  ).toBe(false);
}, 20_000);

test("a partner payload missing a matched row still leaves the record and the receipt", async () => {
  // runExchange completed and returned its audit and the signed receipt,
  // so the disclosure happened; the partner payload then fails the real library
  // table build. The failure is raised only after both artifacts are on disk.
  const { buildOutputTableRows: libraryBuildOutputTable } =
    await vi.importActual<typeof import("@alcove/exchange/payloadExchange")>(
      "@alcove/exchange/payloadExchange",
    );
  vi.mocked(buildOutputTableRows).mockImplementation(() =>
    libraryBuildOutputTable([[0], [7]], [], [], {
      columns: ["dob"],
      rowIndices: [5],
      rows: [["1990-01-02"]],
    }),
  );
  vi.mocked(runExchange).mockImplementation((async () => {
    const base = (await defaultRunExchange()) as Record<string, unknown>;
    return { ...base, audit, signedReceipt: signedReceiptFixture };
  }) as never);
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const parties = ["a", "b"].map((name) => ({
    folder: path.join(tmpDir, `out-${name}`),
    record: recordFilePathIn(
      path.join(tmpDir, `out-${name}`),
      sampleRecord.createdAt,
    ),
    receipt: receiptFilePathIn(
      path.join(tmpDir, `out-${name}`),
      sampleRecord.createdAt,
    ),
    keyFile: name === "a" ? keyFileA : keyFileB,
    name: `test-${name}`,
  }));

  let outcomes: PromiseSettledResult<unknown>[];
  try {
    outcomes = await Promise.allSettled(
      parties.map((p) => runSigningParty(p.keyFile, p.name, p.folder)),
    );
  } finally {
    vi.mocked(buildOutputTableRows).mockReturnValue({
      headers: [],
      rowCount: 0,
      rows: [],
    });
  }

  for (const [i, p] of parties.entries()) {
    const outcome = outcomes[i];
    expect(outcome.status).toBe("rejected");
    const reason = (outcome as PromiseRejectedResult).reason as Error;
    expect(reason.message).toContain(
      "missing rows for association table indices",
    );
    expect(exitCodeForError(reason)).toBe(76);
    expect(
      parseExchangeRecord(JSON.parse(fs.readFileSync(p.record, "utf8"))),
    ).toEqual(sampleRecord);
    expect(JSON.parse(fs.readFileSync(p.receipt, "utf8"))).toEqual(
      signedReceiptFixture,
    );
  }
}, 20_000);

test("a single-pass run's stages event names every stage id it emits", async () => {
  // The library's own list names only the confirming step for single-pass, and
  // which encrypt and match stages a party then emits follows its role; here
  // one party emits every one of them, so no id can go unlisted whatever the
  // role. Its closing end marker is not a stage and reaches neither event.
  const {
    describeExchangeStages: actualDescribeExchangeStages,
    CONFIRMING_PROTOCOL_STAGE_ID,
  } = await vi.importActual<typeof import("@alcove/exchange/exchange")>(
    "@alcove/exchange/exchange",
  );
  const { SINGLE_PASS_END_MARKER, SINGLE_PASS_STAGE_IDS } =
    await vi.importActual<typeof import("@alcove/psi/singlePassLink")>(
      "@alcove/psi/singlePassLink",
    );
  vi.mocked(describeExchangeStages).mockImplementation(
    actualDescribeExchangeStages,
  );
  vi.mocked(runExchange).mockImplementation((async (
    _conn: unknown,
    _role: unknown,
    _prepared: unknown,
    options: { onStage?: (id: string) => void },
  ) => {
    options.onStage?.(CONFIRMING_PROTOCOL_STAGE_ID);
    for (const id of Object.values(SINGLE_PASS_STAGE_IDS))
      options.onStage?.(id);
    options.onStage?.(SINGLE_PASS_END_MARKER);
    return defaultRunExchange();
  }) as never);
  const singlePass = {
    ...minimalPrepared,
    linkageTerms: {
      ...minimalPrepared.linkageTerms,
      linkageStrategy: "single-pass" as const,
    },
  };

  mockFd3Open();
  try {
    await Promise.all(
      ["test-a", "test-b"].map((loggerName) =>
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: null,
          prepared: singlePass,
          output: undefined,
          verbosity: -1,
          loggerName,
          fileSyncRuntime: { eventStream: loggerName === "test-a" },
        }),
      ),
    );
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
    vi.mocked(describeExchangeStages).mockReturnValue([]);
  }

  const lines = takeFd3Lines();
  const listed = (lines[1].stages as Array<{ id: string }>).map((s) => s.id);
  const emitted = lines.filter((l) => l.type === "stage").map((l) => l.id);
  const ended = lines.filter((l) => l.type === "stageEnd").map((l) => l.id);
  expect(listed).toEqual(emitted);
  expect(ended).toEqual(emitted);
}, 20_000);

test("a count-only run declaring single-pass lists the cascade's stages and no single-pass stage", async () => {
  // A count-only run takes the cascade's rounds whichever strategy its terms
  // name, so the stages event is the library's list alone
  // (describeExchangeStages).
  const { describeExchangeStages: actualDescribeExchangeStages } =
    await vi.importActual<typeof import("@alcove/exchange/exchange")>(
      "@alcove/exchange/exchange",
    );
  const { SINGLE_PASS_STAGE_IDS } = await vi.importActual<
    typeof import("@alcove/psi/singlePassLink")
  >("@alcove/psi/singlePassLink");
  vi.mocked(describeExchangeStages).mockImplementation(
    actualDescribeExchangeStages,
  );
  const countOnlySinglePass = {
    ...minimalPrepared,
    linkageTerms: {
      ...minimalPrepared.linkageTerms,
      algorithm: "psi-c" as const,
      linkageStrategy: "single-pass" as const,
    },
  };

  mockFd3Open();
  try {
    await Promise.all(
      ["test-a", "test-b"].map((loggerName) =>
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: null,
          prepared: countOnlySinglePass,
          output: undefined,
          verbosity: -1,
          loggerName,
          fileSyncRuntime: { eventStream: loggerName === "test-a" },
        }),
      ),
    );
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
    vi.mocked(describeExchangeStages).mockReturnValue([]);
  }

  const listed = (takeFd3Lines()[1].stages as Array<{ id: string }>).map(
    (s) => s.id,
  );
  expect(listed).toEqual(
    actualDescribeExchangeStages(countOnlySinglePass).map((s) => s.id),
  );
  expect(listed.length).toBeGreaterThan(1);
  for (const id of Object.values(SINGLE_PASS_STAGE_IDS))
    expect(listed).not.toContain(id);
}, 20_000);

// --- One-sided result withholding via runProtocol ----------------------------

test("writes no result file for a non-receiving party when the exchange withholds the table", async () => {
  // The CLI half of the one-sided result-withholding gate: when the exchange
  // returns no association table (this party's agreed terms give it no output, so
  // it is the PSI sender/helper), runProtocol must write no result CSV -- it
  // contributed to the match but is not entitled to the result. Both parties model
  // a withheld result here, so neither writes an output file and the table
  // formatter (buildOutputTableRows) is never reached.
  async function runExchangeWithheld(): Promise<unknown> {
    // Drain the drop dir exactly as the default mock does, so neither party's
    // cleanup races the other's poller, then return a withheld result.
    await defaultRunExchange();
    return {
      associationTable: undefined,
      partnerPayload: {},
      matching: STUB_MATCHING,
    };
  }
  vi.mocked(runExchange).mockImplementation(runExchangeWithheld as never);
  // Other tests in this file call buildOutputTableRows through runProtocol's normal
  // (non-withheld) path, so clear its accumulated calls before asserting it is not
  // reached here.
  vi.mocked(buildOutputTableRows).mockClear();

  const outputA = path.join(tmpDir, "out-a");
  const outputB = path.join(tmpDir, "out-b");

  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: outputA,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: outputB,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  // No result file is written for either non-receiving party...
  expect(resultFilesIn(outputA)).toEqual([]);
  expect(resultFilesIn(outputB)).toEqual([]);
  // ...and the table-formatting step is never reached, so there is nothing in
  // memory to write either.
  expect(vi.mocked(buildOutputTableRows)).not.toHaveBeenCalled();
}, 20_000);

// Mock a count-only run for the given PSI seat: the receiver computed the count
// itself, the sender was handed one over the count-report leg.
function mockCountOnlyRun(resolvedRole: "receiver" | "sender") {
  async function runExchangeCountOnly(): Promise<unknown> {
    await defaultRunExchange();
    return {
      associationTable: undefined,
      intersectionCount: 7,
      resolvedRole,
      partnerPayload: {},
      matching: STUB_MATCHING,
    };
  }
  vi.mocked(runExchange).mockImplementation(runExchangeCountOnly as never);
  vi.mocked(buildOutputTableRows).mockClear();
}

// Drive both halves of a filedrop run, writing this party's result to `output`.
function runBothHalves(output: string) {
  return Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: `${output}.partner`,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);
}

test("reports a count-only exchange's count instead of treating it as withheld", async () => {
  // A count-only run hands back no association table for anyone, so it lands in the
  // same no-result-file branch a withheld table does -- and must not be reported the
  // same way: this party received exactly what its terms promised.
  mockCountOnlyRun("receiver");

  const output = path.join(tmpDir, "count-only");
  await runBothHalves(output);

  expect(resultFilesIn(output)).toEqual([]);
  expect(vi.mocked(buildOutputTableRows)).not.toHaveBeenCalled();
  const countLines = mockState.infos.filter((line) =>
    line.includes("7 records in common"),
  );
  expect(countLines).toHaveLength(2);
  for (const line of countLines)
    expect(line).toContain(
      "exchange complete: 7 records in common, no result file (count only)",
    );
  expect(
    mockState.infos.some((line) => line.includes("you receive no result")),
  ).toBe(false);
  // The receiver computed its own count under an enforced mode, so it gets no
  // trust-contingent caveat -- one there would be false. Asserted on the caveat's
  // own clause: the rendezvous lines name the partner too, in the ordinary way.
  expect(
    mockState.infos.some((line) =>
      line.includes("only your partner computed this count"),
    ),
  ).toBe(false);
}, 20_000);

test("caveats a count-only count the partner reported rather than computed", async () => {
  // The sender seat's number arrives over the partner's count-report leg and is
  // checked against no run of its own, so the reminder lands where the operator
  // reads the number rather than only at consent time.
  mockCountOnlyRun("sender");

  const output = path.join(tmpDir, "count-only-sender");
  await runBothHalves(output);

  expect(resultFilesIn(output)).toEqual([]);
  const countLines = mockState.infos.filter((entry) =>
    entry.includes("7 records in common"),
  );
  expect(countLines).toHaveLength(2);
  for (const line of countLines) {
    expect(line).toContain(
      "exchange complete: your partner reported 7 records in common (only " +
        "your partner computed this count; Alcove does not check it against " +
        "a run of its own), no result file (count only)",
    );
  }
}, 20_000);

// --- Expired token via runProtocol -------------------------------------------

test("runProtocol rejects an expired token without rotating, and the marked recovery hint suppresses the generic catch advisory", async () => {
  // runProtocol checks the pre-handshake expiry
  // (assertSharedSecretReadyForHandshake) before opening any connection, so
  // each party trips the same check independently with no rendezvous I/O and
  // both reject deterministically with the "expired" hint. The error holds
  // the markStatesItsOwnNextStep mark (set in auth.ts), so the runProtocol
  // catch must NOT log either generic advisory line - both would contradict
  // the specific "obtain a new invitation" message. Also verifies no token
  // rotation occurred: key file contents are unchanged after the failure.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, {
    sharedSecret: TOKEN_A,
    expires: "2000-01-01T00:00:00.000Z",
  });
  saveKeyFile(keyFileB, {
    sharedSecret: TOKEN_A,
    expires: "2000-01-01T00:00:00.000Z",
  });

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: {
      sharedSecret: TOKEN_A,
      expires: "2000-01-01T00:00:00.000Z",
      keyStore: fileKeyStore(keyFileA),
    },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: {
      sharedSecret: TOKEN_A,
      expires: "2000-01-01T00:00:00.000Z",
      keyStore: fileKeyStore(keyFileB),
    },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  const [resultA, resultB] = await Promise.allSettled([pA, pB]);
  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  expect((resultA as PromiseRejectedResult).reason.message).toContain(
    "expired",
  );
  expect((resultB as PromiseRejectedResult).reason.message).toContain(
    "expired",
  );

  // Neither generic advisory line in runProtocol's catch must fire: both
  // would contradict the marked "obtain a new invitation" recovery hint.
  expectNoGenericRecoveryAdvisory(mockState.errors);

  // Token must remain unchanged on both sides.
  expect(loadKeyFile(keyFileA)?.sharedSecret).toBe(TOKEN_A);
  expect(loadKeyFile(keyFileB)?.sharedSecret).toBe(TOKEN_A);
}, 20_000);

test("runProtocol rejects an already-expired token before opening any connection (no rendezvous I/O)", async () => {
  // The regression guard for hoisting the pre-handshake expiry check ahead of
  // connect(). A LONE party with an expired token must reject at once with the
  // "expired" hint, WITHOUT entering the file-drop rendezvous: it writes no
  // hello/lock files and never waits for a peer. Were the check inside
  // authenticateConnection instead, this party would write its hello and
  // block at the rendezvous until peerTimeoutMs, then reject with a timeout
  // instead of "expired", failing the assertions below.
  const keyFile = path.join(tmpDir, "lone.key");
  saveKeyFile(keyFile, {
    sharedSecret: TOKEN_A,
    expires: "2000-01-01T00:00:00.000Z",
  });

  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          pollIntervalMs: 1,
          peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
          inactivityTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
        },
      },
      auth: {
        sharedSecret: TOKEN_A,
        expires: "2000-01-01T00:00:00.000Z",
        keyStore: fileKeyStore(keyFile),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-lone",
    }),
  ).rejects.toThrow("expired");

  // The rendezvous was never entered: nothing was written to the drop directory.
  expect(fs.readdirSync(dropDir)).toEqual([]);
  // The marked hint means runProtocol emits neither generic catch advisory, and
  // the credential is left untouched (no rotation on a pre-connect failure).
  expectNoGenericRecoveryAdvisory(mockState.errors);
  expect(loadKeyFile(keyFile)?.sharedSecret).toBe(TOKEN_A);
});

// --- Online invite early-invalidation: nothing persisted before acceptance ---
//
// The online-invite revocation guarantee holds by construction: the setup secret
// is held only in memory and the key file is written only after a successful
// handshake (saveKeyFile runs inside the post-authentication block). So when the
// inviter exits before acceptance -- the partner never arrives (accept-timeout /
// connection timeout) or the user cancels -- no usable credential is left behind.
// These two tests lock that in for the lone-inviter case.

test("runProtocol writes no key when the partner never arrives (accept-timeout)", async () => {
  // A lone inviter waits at the rendezvous and the accept-timeout (modeled by
  // peerTimeoutMs) elapses with no peer. The failure is shown with the remedy
  // naming --accept-timeout alone, and the run must persist nothing: the key
  // file is never created.
  const keyFile = path.join(tmpDir, "a.key");
  const err: unknown = await runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: {
        pollIntervalMs: 1,
        peerTimeoutMs: 2_000,
        inactivityTimeoutMs: 2_000,
      },
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFile) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
    arrivalWait: "online-invitation",
  }).catch((e: unknown) => e);
  expect(renderFailureForOperator(err)).toBe(
    "Your partner did not arrive in the shared folder within 2 seconds.\n" +
      "Run alcove invite again and have your partner accept the new " +
      "invitation while it waits; --accept-timeout sets how long to wait.",
  );
  expect(fs.existsSync(keyFile)).toBe(false);
});

test.each([
  ["had expired", 500, "The invitation has expired."],
  [
    "had not expired",
    60_000,
    "This command stopped waiting before the invitation expires,",
  ],
])(
  "runProtocol says at a no-show that the invitation %s",
  async (_, lifetimeMs, expected) => {
    const err: unknown = await runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: { pollIntervalMs: 1, peerTimeoutMs: 1_000 },
      },
      auth: {
        sharedSecret: TOKEN_A,
        expires: new Date(Date.now() + lifetimeMs).toISOString(),
        keyStore: fileKeyStore(path.join(tmpDir, "a.key")),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      arrivalWait: "online-invitation",
      invitationWaitEnd: "expires-in",
    }).catch((e: unknown) => e);
    const rendered = renderFailureForOperator(err);
    expect(rendered).toContain(`within 1 second.\n${expected}`);
    expect(rendered).toContain("--expires-in sets how long to wait.");
  },
);

/**
 * Wait until each of `handlers` signal handlers has made its last step, the
 * exit at `code`. The command promises settle while a handler is still tearing
 * down, and a handler that exits after the test restores the stub calls the
 * real `process.exit`.
 */
async function awaitSignalExits(
  exitSpy: ReturnType<typeof recordProcessExit>,
  code: number,
  handlers: number,
): Promise<void> {
  await vi.waitFor(
    () =>
      expect(exitSpy.mock.calls).toEqual(
        Array.from({ length: handlers }, () => [code]),
      ),
    { timeout: 5_000 },
  );
}

test("runProtocol writes no key when SIGINT cancels before the handshake completes", async () => {
  // Cancelling the lone inviter mid-wait (before any peer arrives, so before the
  // handshake) must leave no usable credential: the in-memory setup secret is
  // discarded and the key file is never written. process.exit is mocked so the
  // signal handler runs to completion without terminating the test process.
  const exitSpy = recordProcessExit();
  const keyFile = path.join(tmpDir, "a.key");
  // peerTimeoutMs is generous so the wait does not time out on its own before the
  // signal arrives; the SIGINT is what ends the run.
  const p = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: {
        pollIntervalMs: 1,
        peerTimeoutMs: 5_000,
        inactivityTimeoutMs: 5_000,
      },
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFile) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  try {
    // Wait until the inviter has written its rendezvous file (it is now waiting
    // for a peer in synchronize()), then cancel. A lone party has no peer whose
    // lock files the cleanup could disrupt, so cancelling during synchronize() is
    // safe here.
    await vi.waitFor(
      () => expect(fs.readdirSync(dropDir).length).toBeGreaterThan(0),
      { timeout: 5_000 },
    );
    process.emit("SIGINT");
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(130), {
      timeout: 5_000,
    });
    // Drain the interrupted run before asserting. It resolves cleanly via the
    // signal path, but settle it with allSettled so a cleanup-race rejection
    // cannot skip the key-file invariant below (and to match the other
    // SIGINT-mid-synchronize tests in this file).
    await Promise.allSettled([p]);
    expect(fs.existsSync(keyFile)).toBe(false);
  } finally {
    exitSpy.mockRestore();
  }
});

// --- Entry-present hello attribution -----------------------------------------

const LOCK_HELLO_BODY = JSON.stringify({
  locklessRendezvous: false,
  retainFiles: false,
});

const leftoverHelloName = (id: string): string =>
  `${id}-hello-${Buffer.byteLength(LOCK_HELLO_BODY)}.json`;

// Runs a lone party into a folder already holding a leftover peer hello under a
// foreign id -- exactly what a hard kill during a prior rendezvous leaves when
// the party id is a fresh uuid per run. In the default lock mode the run takes
// the joiner fast path, consumes the leftover, commits a peer id, and then
// stalls in the key exchange against a party that does not exist.
async function runIntoLeftoverPeerHello(
  leftoverId: string = LEFTOVER_HELLO_ID,
): Promise<unknown> {
  fs.writeFileSync(
    path.join(dropDir, leftoverHelloName(leftoverId)),
    LOCK_HELLO_BODY,
  );
  const [result] = await Promise.allSettled([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          pollIntervalMs: 1,
          peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
          inactivityTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
        },
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(path.join(tmpDir, "a.key")),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }),
  ]);
  expect(result.status).toBe("rejected");
  return (result as PromiseRejectedResult).reason;
}

const LEFTOVER_HELLO_ID = "2f1c9a04-3b7e-4f6a-9d21-88ca0e6b5477";
const LEFTOVER_HELLO_REMEDY =
  "Run again, and remove the hello file found at start only if this happens " +
  "again.";

test("a run against an unconfirmed entry-present hello blames the leftover, not the peer", async () => {
  const err = await runIntoLeftoverPeerHello();

  const rendered = renderFailureForOperator(err);
  // The claim the code cannot support is gone: nothing here established that a
  // peer completed the rendezvous, so the operator is not sent to their partner.
  expect(rendered).not.toContain("The peer completed the rendezvous");
  expect(rendered).not.toContain("cause is on the peer's side");
  // Replaced by the fact the run does hold, the leftover named, and the local
  // recovery step -- asserted through the rendering path, where each cause-chain
  // link is truncated, not on the raw message.
  expect(rendered).toContain("no partner was confirmed");
  expect(rendered).toContain(leftoverHelloName(LEFTOVER_HELLO_ID));
  // The re-run leads and the removal is conditioned on surviving it: from here
  // a leftover and a partner that arrived first and then stalled are the same
  // shape, and a partner that is merely slow completes the re-run.
  expect(rendered).toContain(LEFTOVER_HELLO_REMEDY);
  expect(buildErrorEvent(err, "run").cause).toEqual({
    kind: "key-exchange-timed-out",
    atInactivityLimit: true,
    unconfirmedHello: true,
  });
  expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
  // The lock-mode run consumed the leftover on the way through and cleared its
  // own files, so a straight re-run starts from a clear directory
  // (docs/EXCHANGE_REFERENCE.md, Directory exclusivity).
  expect(fs.readdirSync(dropDir)).toEqual([]);
}, 20_000);

test("a run whose partner completed the rendezvous keeps the peer-side guidance", async () => {
  // The partner's hello appears AFTER this party's entry scan and it acks this
  // party's own hello, so nothing about it is unconfirmed residue: the default
  // attribution is the true one and must be preserved.
  const err = await runPartyToKeyExchangeTimeout();

  const rendered = renderFailureForOperator(err);
  expect(rendered).toContain("The peer completed the rendezvous");
  expect(rendered).not.toContain("no partner was confirmed");
}, 20_000);

// The residue filename is on a cause-chain link of its own, which the display
// truncates at 256 characters.
test("the residue guidance renders in full for a configured peer_id longer than a uuid", async () => {
  const err = await runIntoLeftoverPeerHello(
    "acme-health-2026-partner-exchange-north-region-01",
  );

  const rendered = renderFailureForOperator(err);
  expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
  expect(rendered).toContain(
    "acme-health-2026-partner-exchange-north-region-01-hello-48.json",
  );
  expect(rendered).toContain(LEFTOVER_HELLO_REMEDY);
}, 20_000);

// The residue filename is partner-chosen text that reaches the operator only
// through this cause link, and the escaping happens at ONE altitude: the
// fragment is composed RAW into the error and renderFailureForOperator escapes
// the whole chain once where it is shown. Twice is not cosmetic --
// sanitizeForDisplay doubles a literal backslash on every pass, so one
// backslash in the name would reach the operator as four. Both halves are
// asserted, because the presence check alone passes on the doubled output too.
//
// A backslash and a control byte are characters Windows refuses in a filename,
// so a residue name holding one exists only off it. The remaining two cover
// the same single-escape rule on every platform.
const RESIDUE_NAMES: [string, string][] = [
  ["a non-ASCII code point", "你好"],
  ["an astral code point", "\u{1f600}"],
  ...(process.platform === "win32"
    ? ([] as [string, string][])
    : ([
        ["a literal backslash", "back\\slash"],
        ["a control byte", "\x1b[31mred"],
      ] as [string, string][])),
];

test.each(RESIDUE_NAMES)(
  "a residue filename containing %s is escaped once at the rendered boundary",
  async (_, leftoverId) => {
    const err = await runIntoLeftoverPeerHello(leftoverId);

    const rendered = renderFailureForOperator(err);
    const once = sanitizeForDisplay(leftoverHelloName(leftoverId));
    expect(rendered).toContain(once);
    expect(rendered).not.toContain(sanitizeForDisplay(once));
    // The whole link survives the per-link cap, so the escaped name is the
    // one the operator reads rather than a clipped prefix of it.
    expect(rendered).not.toContain(DISPLAY_TRUNCATION_MARKER);
    expect(rendered).toContain(LEFTOVER_HELLO_REMEDY);
  },
  20_000,
);

// --- Both-parties-swept retry advice -----------------------------------------

// Runs a lone party against the shared folder with no partner ever arriving.
// Given a clean folder it reaches the rendezvous peer-wait timeout, which is
// the failure the second party to sweep observes.
async function runLonePartyWithNoPartner(
  fileSyncRuntime: { sweepExchangeFiles?: boolean } = {},
): Promise<unknown> {
  const [result] = await Promise.allSettled([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          pollIntervalMs: 1,
          peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
          inactivityTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
        },
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(path.join(tmpDir, "a.key")),
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      fileSyncRuntime,
    }),
  ]);
  expect(result.status).toBe("rejected");
  return (result as PromiseRejectedResult).reason;
}

// Runs a party whose partner completes the rendezvous and then never answers
// the handshake -- the failure the first party to sweep observes, its own live
// hello having been taken by the second party's sweep. The partner is a bare
// connection that rendezvouses and then stays silent, because the point of
// departure has to be after the rendezvous and before the first handshake
// message. The surviving party is started first so its own entry sweep runs
// against an empty folder and cannot itself remove the partner's files.
async function runPartyToKeyExchangeTimeout(
  fileSyncRuntime: {
    sweepExchangeFiles?: boolean;
    forceRetainSweep?: boolean;
  } = {},
  connectionOptions: {
    retainFiles?: boolean;
    timestampInFilename?: boolean;
    locklessRendezvous?: boolean;
  } = {},
): Promise<unknown> {
  const surviving = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: {
        // Not the shared safety check: this budget is the thing under test, waited
        // out in full on every healthy run, so each case below spends it and
        // measures ~1.6 s for that reason rather than for a loaded runner. The
        // arrival budget stays at its one-hour default: the partner does arrive.
        pollIntervalMs: 1,
        inactivityTimeoutMs: 1_500,
        ...connectionOptions,
      },
    },
    auth: {
      sharedSecret: TOKEN_A,
      keyStore: fileKeyStore(path.join(tmpDir, "a.key")),
    },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
    fileSyncRuntime,
  });
  await vi.waitFor(
    () => expect(fs.readdirSync(dropDir).length).toBeGreaterThan(0),
    { timeout: 5_000 },
  );
  const silentPartner = new FileSyncConnection(new LocalFSClient(), {
    verbose: -1,
    pollingFrequency: 1,
  });
  let result: PromiseSettledResult<RunProtocolResult>;
  try {
    // The peer runs the same bilateral flags: retain_files and
    // lockless_rendezvous must match on both sides or the rendezvous fast-fails
    // with a mismatch instead of reaching the handshake.
    await silentPartner.open({
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 1, ...connectionOptions },
    });
    await silentPartner.synchronize();
    [result] = await Promise.allSettled([surviving]);
  } finally {
    await silentPartner.close().catch(() => {});
  }
  expect(result.status).toBe("rejected");
  return (result as PromiseRejectedResult).reason;
}

// The gate tests below compare against the imported constant, so rewriting
// the constant to assert a definite cause keeps every one of them green. Only
// the party that swept FIRST can observe the collision -- its own live hello
// vanished; the second can only infer it, and a run that swept and then timed
// out because the partner never started reads this line too. The hedge is what
// keeps it a likely cause rather than a wrong diagnosis, so it is pinned on the
// words.
test("the both-swept advice is phrased as a likely cause, not a diagnosis", () => {
  expect(BOTH_SWEPT_GUIDANCE).toContain("appear to have");
});

test("the both-swept advice appears on a flagged run that fails waiting for the partner", async () => {
  const err = await runLonePartyWithNoPartner({
    sweepExchangeFiles: true,
  });
  expect((err as Error).message).toContain("Your partner did not arrive");
  expect(mockState.errors).toContain(BOTH_SWEPT_GUIDANCE);
  // The console reads the terminal event, which states the cause alone.
  expect(buildErrorEvent(err, "run").message).not.toContain(
    BOTH_SWEPT_GUIDANCE,
  );
});

test("the both-swept advice appears on a flagged run that fails in the key exchange", async () => {
  const err = await runPartyToKeyExchangeTimeout({ sweepExchangeFiles: true });
  expect((err as Error).message).toBe("key exchange handshake timed out");
  expect(mockState.errors).toContain(BOTH_SWEPT_GUIDANCE);
  // The console reads the terminal event and recognizes this failure by its
  // cause. The message keeps the library's text, with the CLI's step beneath
  // it.
  const event = buildErrorEvent(err, "run");
  expect(event.category).toBe("exchange");
  expect(event.message.split("\n")[0]).toBe(KEX_HANDSHAKE_TIMEOUT_MESSAGE);
  expect(event.cause).toEqual({
    kind: "key-exchange-timed-out",
    atInactivityLimit: true,
  });
  expect(event.nextStep).toContain("--inactivity-timeout");
  expect(event.message.endsWith(`\n${event.nextStep}`)).toBe(true);
  expect(event.recoveryHint).toBe(true);
  expect(event.message).not.toContain(BOTH_SWEPT_GUIDANCE);
}, 20_000);

test("the both-swept advice is absent from an unflagged run that fails the same two ways", async () => {
  const waitErr = await runLonePartyWithNoPartner();
  expect((waitErr as Error).message).toContain("Your partner did not arrive");
  expect(mockState.errors).not.toContain(BOTH_SWEPT_GUIDANCE);

  fs.rmSync(dropDir, { recursive: true, force: true });
  fs.mkdirSync(dropDir);
  mockState.errors.length = 0;

  const kexErr = await runPartyToKeyExchangeTimeout();
  expect((kexErr as Error).message).toBe("key exchange handshake timed out");
  expect(mockState.errors).not.toContain(BOTH_SWEPT_GUIDANCE);
}, 20_000);

test("the both-swept advice of a failure a refused host key displaces follows the confirmation, not on a line of its own", async () => {
  const sweep = { sweepExchangeFiles: true };
  const waitErr = await runLonePartyWithNoPartner(sweep);
  expect(mockState.errors).toEqual([BOTH_SWEPT_GUIDANCE]);

  fs.rmSync(dropDir, { recursive: true, force: true });
  fs.mkdirSync(dropDir);
  mockState.errors.length = 0;
  const hostKey = changedHostKey();
  hostKey.refuse();
  try {
    expect(await runLonePartyWithNoPartner(sweep)).toBe(hostKey.refusal);
    expect(mockState.errors).toEqual([
      DISPLACED_LEAD +
        `${renderFailureForOperator(waitErr)}\n${BOTH_SWEPT_GUIDANCE}`,
    ]);
  } finally {
    hostKey.restore();
  }
}, 20_000);

test("the both-swept advice is absent when the sweep could not delete every file", async () => {
  // The claim that the folder is now empty is unfounded when the sweep itself
  // failed part-way, so this run keeps its own error and nothing else. The
  // transport delete is stubbed to fail because a leftover the process cannot
  // unlink is not constructible from within the test's own directory.
  fs.writeFileSync(path.join(dropDir, "leftover-peer-lock.json"), "{}");
  const deleteSpy = vi
    .spyOn(LocalFSClient.prototype, "delete")
    .mockRejectedValue(new Error("simulated delete failure"));
  try {
    const err = await runLonePartyWithNoPartner({
      sweepExchangeFiles: true,
    });
    expect((err as Error).message).toContain("may be partially swept");
    expect(mockState.errors).not.toContain(BOTH_SWEPT_GUIDANCE);
  } finally {
    deleteSpy.mockRestore();
  }
});

test("a file-sync run whose partner never arrives names --peer-timeout alone, with no role tag", async () => {
  const err = await runLonePartyWithNoPartner();
  expect(isPeerWaitTimeout(err)).toBe(true);
  expect(renderFailureForOperator(err)).toBe(
    "Your partner did not arrive in the shared folder within 2 seconds.\n" +
      "Check that you and your partner use the same folder and " +
      "that it is syncing: one of you may use one folder and the other two. " +
      "Then run again; --peer-timeout sets how long to wait.",
  );
});

test.each([
  { run: "a quick exchange", configured: false, given: undefined, by: true },
  { run: "a configuration", configured: true, given: undefined, by: false },
  {
    run: "a configuration and another option",
    configured: true,
    given: "--peer-id",
    by: false,
  },
  {
    run: "a configuration and the option",
    configured: true,
    given: "--retain-files",
    by: true,
  },
])(
  "a run on $run has its failed delete's next step name --retain-files: $by",
  async ({ configured, given, by }) => {
    let retainFilesByOption: unknown;
    const openSpy = vi
      .spyOn(FileSyncConnection.prototype, "open")
      .mockImplementation(async function (this: FileSyncConnection) {
        ({ retainFilesByOption } = (
          this as unknown as { options: { retainFilesByOption: unknown } }
        ).options);
        throw new ConnectionError("simulated transport fault", "transport");
      });
    const keyFilePath = path.join(tmpDir, "a.key");
    saveKeyFile(keyFilePath, { sharedSecret: TOKEN_A });
    try {
      await expect(
        runProtocol({
          connection: { channel: "filedrop", path: dropDir },
          auth: configured
            ? { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) }
            : null,
          prepared: minimalPrepared,
          output: undefined,
          verbosity: -1,
          loggerName: "test-a",
          fileSyncRuntime:
            given === undefined
              ? undefined
              : { settingOptions: new Set([given]) },
        }),
      ).rejects.toThrow("simulated transport fault");
      expect(retainFilesByOption).toBe(by);
    } finally {
      openSpy.mockRestore();
    }
  },
);

test.each([
  {
    folders: "one",
    split: false,
    partnerLockless: false,
    step:
      "remove retain_files from alcove.yaml, and lockless_rendezvous with " +
      "it unless your partner sets that",
  },
  {
    folders: "one",
    split: false,
    partnerLockless: true,
    step:
      "remove retain_files from alcove.yaml, and lockless_rendezvous with " +
      "it unless your partner sets that",
  },
  {
    folders: "two",
    split: true,
    partnerLockless: false,
    step: "set path in place of inbound_path",
  },
])(
  "a partner that deletes the files this side keeps in $folders folder(s), lockless rendezvous $partnerLockless, gets that side's step",
  async ({ split, partnerLockless, step }) => {
    const hello = JSON.stringify({
      locklessRendezvous: partnerLockless,
      retainFiles: false,
    });
    fs.writeFileSync(
      path.join(dropDir, `partner-hello-${hello.length}.json`),
      hello,
    );
    const keyFilePath = path.join(tmpDir, "a.key");
    saveKeyFile(keyFilePath, { sharedSecret: TOKEN_A });
    const outboundPath = path.join(tmpDir, "outbound");
    fs.mkdirSync(outboundPath);
    const err: unknown = await runProtocol({
      connection: {
        channel: "filedrop",
        ...(split ? { inboundPath: dropDir, outboundPath } : { path: dropDir }),
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
        },
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }).catch((error: unknown) => error);
    expect(renderFailureForOperator(err)).toContain(step);
  },
);

test.each([
  { options: undefined, inConfiguration: false, step: "replaces the longer" },
  {
    options: { inactivityTimeoutMs: 90_000 },
    inConfiguration: false,
    step: "or raise inactivity_timeout_ms",
  },
  {
    options: { inactivityTimeoutMs: 90_000 },
    inConfiguration: true,
    step: "remove inactivity_timeout_ms",
  },
])(
  "the remedy for a wait that ran out follows the run's options $options, set in the configuration $inConfiguration",
  async ({ options, inConfiguration, step }) => {
    let settable: unknown;
    const openSpy = vi
      .spyOn(FileSyncConnection.prototype, "open")
      .mockImplementation(async function (this: FileSyncConnection) {
        settable = (
          this as unknown as { options: { inactivityTimeoutSettable: unknown } }
        ).options.inactivityTimeoutSettable;
        throw failureCauseError({
          kind: "inactivity-limit-reached",
          wait: "message",
          waitedMs: 90_000,
          limit: "setting-under-record-counts",
        });
      });
    try {
      const failure = await runProtocol({
        connection: { channel: "filedrop", path: dropDir, options },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: {
          inactivityTimeoutSetInConfiguration: inConfiguration,
        },
      }).catch((err: unknown) => err);
      expect(settable).toBe(true);
      expect(failureRemedy(failure)).toContain("The peer completed the");
      expect(failureRemedy(failure)).toContain(step);
    } finally {
      openSpy.mockRestore();
    }
  },
);

// --- Version selection at the file-sync rendezvous ---------------------------

// Two parties over one folder, with synchronize() recording the options it is
// given and the connections' selectedVersions reading as `reported` (the real
// reading, a given pair, or none). The runExchange options each party was handed are
// returned beside the recorded synchronize options.
async function runPairRecordingVersionWiring(
  auth: (keyFilePath: string) => Parameters<typeof runProtocol>[0]["auth"],
  reported: { protocol: number; envelope: number } | "real" | "absent",
): Promise<{
  synchronizeOptions: Array<unknown>;
  exchangeOptions: Array<{ unkeyedProtocolVersion?: number }>;
}> {
  const synchronizeOptions: Array<unknown> = [];
  const realSynchronize = FileSyncConnection.prototype.synchronize;
  const synchronizeSpy = vi
    .spyOn(FileSyncConnection.prototype, "synchronize")
    .mockImplementation(function (
      this: FileSyncConnection,
      options?: Parameters<FileSyncConnection["synchronize"]>[0],
    ) {
      synchronizeOptions.push(options);
      return realSynchronize.call(this, options);
    });
  const versionsSpy =
    reported === "real"
      ? undefined
      : vi
          .spyOn(FileSyncConnection.prototype, "selectedVersions", "get")
          .mockReturnValue(reported === "absent" ? undefined : reported);
  try {
    const party = (name: string) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: auth(path.join(tmpDir, `${name}.key`)),
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: name,
      });
    await Promise.all([party("test-a"), party("test-b")]);
  } finally {
    synchronizeSpy.mockRestore();
    versionsSpy?.mockRestore();
  }
  return {
    synchronizeOptions,
    exchangeOptions: vi
      .mocked(runExchange)
      .mock.calls.map((call) => call[3] as { unkeyedProtocolVersion?: number }),
  };
}

test("a run with no key exchange asks the file-sync connection to select versions at the rendezvous", async () => {
  const { synchronizeOptions } = await runPairRecordingVersionWiring(
    () => null,
    "real",
  );
  expect(synchronizeOptions).toHaveLength(2);
  for (const options of synchronizeOptions)
    expect(options).toEqual({ selectVersions: true });
});

test("a keyed run does not ask the file-sync connection to select versions", async () => {
  const { synchronizeOptions, exchangeOptions } =
    await runPairRecordingVersionWiring((keyFilePath) => {
      saveKeyFile(keyFilePath, { sharedSecret: TOKEN_A });
      return { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) };
    }, "real");
  expect(synchronizeOptions).toHaveLength(2);
  for (const options of synchronizeOptions)
    expect(options).toEqual({ selectVersions: false });
  for (const options of exchangeOptions)
    expect(options.unkeyedProtocolVersion).toBeUndefined();
}, 20_000);

test("an unkeyed run uses the protocol version the connection reports as selected", async () => {
  const { exchangeOptions } = await runPairRecordingVersionWiring(() => null, {
    protocol: 7,
    envelope: 1,
  });
  expect(exchangeOptions.map((o) => o.unkeyedProtocolVersion)).toEqual([7, 7]);
});

test("an unkeyed run uses the version the real rendezvous selected", async () => {
  const { exchangeOptions } = await runPairRecordingVersionWiring(
    () => null,
    "real",
  );
  expect(exchangeOptions.map((o) => o.unkeyedProtocolVersion)).toEqual([
    PROTOCOL_VERSION,
    PROTOCOL_VERSION,
  ]);
});

test.each([
  { channel: "sftp" as const, server: { host: "sftp.example.org" } },
  { channel: "filedrop" as const, path: "/drop" },
])(
  "a $channel exchange breaks an equal-count role tie on identity",
  async (block) => {
    const spies = [
      vi
        .spyOn(FileSyncConnection.prototype, "open")
        .mockResolvedValue(undefined),
      vi
        .spyOn(FileSyncConnection.prototype, "synchronize")
        .mockImplementation(async function (this: FileSyncConnection) {
          this.handshakeRole = "initiator";
        }),
      vi
        .spyOn(FileSyncConnection.prototype, "start")
        .mockImplementation(() => {}),
      vi
        .spyOn(FileSyncConnection.prototype, "close")
        .mockResolvedValue(undefined),
    ];
    vi.mocked(runExchange).mockImplementationOnce((async () => ({
      associationTable: [[], []],
      partnerPayload: {},
      matching: STUB_MATCHING,
    })) as never);
    try {
      await runProtocol({
        connection: block,
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test",
      });
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(vi.mocked(runExchange)).toHaveBeenCalledTimes(1);
    const options = vi.mocked(runExchange).mock.calls[0]?.[3];
    expect(options).toMatchObject({ breakRoleTieOnIdentity: true });
    // The read gate weighs each part on these channels.
    expect(options).not.toHaveProperty("checkJoinedSet");
  },
);

// Runs a file-sync exchange up to its data exchange, has the connection told
// its partner may be in an eight-hour PSI step, and returns the report of the
// failure a receive nothing answers ends the run with after `silentMs`, or
// undefined while it still waits.
async function receiveFailureInPartnerStep(
  options: { inactivityTimeoutMs?: number },
  silentMs: number,
  run: {
    channel?: "sftp" | "filedrop";
    inactivityTimeoutSetInConfiguration?: boolean;
  } = {},
): Promise<string | undefined> {
  const { channel = "filedrop", ...fileSyncRuntime } = run;
  const spies = [
    vi.spyOn(FileSyncConnection.prototype, "open").mockResolvedValue(undefined),
    vi
      .spyOn(FileSyncConnection.prototype, "synchronize")
      .mockImplementation(async function (this: FileSyncConnection) {
        this.handshakeRole = "initiator";
      }),
    vi
      .spyOn(FileSyncConnection.prototype, "start")
      .mockImplementation(() => {}),
    vi
      .spyOn(FileSyncConnection.prototype, "close")
      .mockResolvedValue(undefined),
  ];
  let failure: unknown;
  let failureByThen: unknown;
  vi.mocked(runExchange).mockImplementationOnce((async (
    conn: MessageConnection,
  ) => {
    vi.useFakeTimers();
    try {
      conn.setPartnerStepWait?.(8 * 60 * 60 * 1000);
      conn.receive().catch((err: unknown) => {
        failure = err;
      });
      await vi.advanceTimersByTimeAsync(silentMs);
      // Teardown ends a receive still parked, so the answer is read here.
      failureByThen = failure;
    } finally {
      vi.useRealTimers();
    }
    if (failureByThen !== undefined) throw failureByThen;
    return {
      associationTable: [[], []],
      partnerPayload: {},
      matching: STUB_MATCHING,
    };
  }) as never);
  try {
    await runProtocol({
      connection:
        channel === "sftp"
          ? { channel, server: { host: "sftp.example.org" }, options }
          : { channel, path: dropDir, options },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
      fileSyncRuntime,
    });
    return undefined;
  } catch (err) {
    expect(err).toBe(failureByThen);
    return renderFailureForOperator(err);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

test("a file-sync run that sets no inactivity_timeout_ms waits out a partner's long step", async () => {
  const hour = 60 * 60 * 1000;
  expect(await receiveFailureInPartnerStep({}, 8 * hour - 1)).toBeUndefined();
  const message = await receiveFailureInPartnerStep({}, 8 * hour);
  expect(message).toContain(
    "within 8 hours, the wait set from the two parties' record counts",
  );
  expect(message).toContain("--inactivity-timeout longer than that wait");
});

test("a file-sync run's own inactivity_timeout_ms is not lengthened by a partner's long step", async () => {
  expect(
    await receiveFailureInPartnerStep({ inactivityTimeoutMs: 90_000 }, 90_000),
  ).toContain("No message arrived from your partner within 90 seconds");
});

const REMOVE_THE_LINE =
  "remove inactivity_timeout_ms under connection.options in the configuration, or raise it";

test.each(["sftp", "filedrop"] as const)(
  "a %s run its configuration's inactivity_timeout_ms ends during matching says to remove the line or raise it",
  async (channel) => {
    const message = await receiveFailureInPartnerStep(
      { inactivityTimeoutMs: 3_600_000 },
      3_600_000,
      { channel, inactivityTimeoutSetInConfiguration: true },
    );
    expect(message).toContain(`${REMOVE_THE_LINE}.`);
    expect(message).not.toContain("--inactivity-timeout");
  },
);

test.each(["sftp", "filedrop"] as const)(
  "a %s run --inactivity-timeout ends during matching is not told to remove a line",
  async (channel) => {
    const message = await receiveFailureInPartnerStep(
      { inactivityTimeoutMs: 3_600_000 },
      3_600_000,
      { channel, inactivityTimeoutSetInConfiguration: false },
    );
    expect(message).toContain("run again with a longer --inactivity-timeout");
    expect(message).not.toContain("remove");
  },
);

test("an unkeyed run whose connection reports no selected versions leaves the protocol version unset", async () => {
  const { exchangeOptions } = await runPairRecordingVersionWiring(
    () => null,
    "absent",
  );
  expect(exchangeOptions).toHaveLength(2);
  for (const options of exchangeOptions)
    expect(options.unkeyedProtocolVersion).toBeUndefined();
});

test.each([
  [
    "a run with a key exchange caps its JSON messages at the key exchange's largest",
    true,
  ],
  [
    "a run without a key exchange leaves its JSON messages at the frame bound",
    false,
  ],
])("%s", async (_, keyed) => {
  const { KEX_MESSAGE_MAX_BYTES } = await vi.importActual<
    typeof import("@alcove/connection/frameSize")
  >("@alcove/connection/frameSize");
  const keyFile = path.join(tmpDir, "a.key");
  if (keyed) saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
  let options: { maxJsonMessageBytes?: number } | undefined;
  const openSpy = vi
    .spyOn(FileSyncConnection.prototype, "open")
    .mockImplementation(async function (this: FileSyncConnection) {
      options = (this as unknown as { options: typeof options }).options;
      throw new Error("stop after construction");
    });
  try {
    await Promise.allSettled([
      runProtocol({
        connection: { channel: "filedrop", path: dropDir },
        auth: keyed
          ? { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFile) }
          : null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
    ]);
  } finally {
    openSpy.mockRestore();
  }
  expect(options).toBeDefined();
  expect(options?.maxJsonMessageBytes).toBe(
    keyed ? KEX_MESSAGE_MAX_BYTES : undefined,
  );
});

test("the both-swept advice is absent from a flagged retain-mode run", async () => {
  // Retain mode keeps the transcript -- cleanup() deletes nothing -- so the
  // folder this run leaves behind still holds the rendezvous files, and the
  // advice's assumption that it is now empty (and so its "run it again" recovery,
  // which the next run's entry guard rejects) does not hold. Retain mode is
  // itself a retain signal, so the sweep needs --force-retain-sweep too.
  const err = await runPartyToKeyExchangeTimeout(
    { sweepExchangeFiles: true, forceRetainSweep: true },
    { retainFiles: true, timestampInFilename: true, locklessRendezvous: true },
  );
  expect((err as Error).message).toBe("key exchange handshake timed out");
  // The very failure the advice is gated on, so its absence below is the
  // retain-mode exclusion and not some other error arriving first.
  expect(isPeerWaitTimeout(err)).toBe(true);
  expect(fs.readdirSync(dropDir).length).toBeGreaterThan(0);
  expect(mockState.errors).not.toContain(BOTH_SWEPT_GUIDANCE);
}, 20_000);

// A partner in a kept folder whose hello is two hours old when this side
// starts, past this side's peer timeout.
async function runBesideAPartnerWaitingTwoHours(
  peerTimeoutMs: number,
  fileSyncRuntime: { meetYoungestPartnerHello?: boolean },
): Promise<PromiseSettledResult<RunProtocolResult>> {
  // The default mock waits for the folder to empty, which a kept one never does.
  vi.mocked(runExchange).mockImplementation((async () => ({
    associationTable: [[], []],
    partnerPayload: {},
    matching: STUB_MATCHING,
  })) as never);
  const party = (
    name: string,
    runtime: { meetYoungestPartnerHello?: boolean } = {},
  ) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          ...TWO_PARTY_OPTIONS,
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
          peerTimeoutMs,
        },
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(path.join(tmpDir, `${name}.key`)),
      },
      prepared: minimalPrepared,
      output: path.join(tmpDir, `out-${name}`),
      verbosity: -1,
      loggerName: `test-${name}`,
      fileSyncRuntime: runtime,
    });
  const partnerSettled = Promise.allSettled([party("partner")]);
  const hello = await vi.waitFor(
    () => {
      const name = fs
        .readdirSync(dropDir)
        .find((entry) => /-hello-\d+\.json$/.test(entry));
      expect(name).toBeDefined();
      return path.join(dropDir, name!);
    },
    { timeout: 5_000 },
  );
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(hello, twoHoursAgo, twoHoursAgo);
  const [result] = await Promise.allSettled([party("late", fileSyncRuntime)]);
  await partnerSettled;
  return result;
}

test("a run that meets the youngest partner file whatever its age exchanges with one that waited longer than its peer timeout", async () => {
  const result = await runBesideAPartnerWaitingTwoHours(
    PEER_WAIT_HANG_BACKSTOP_MS,
    { meetYoungestPartnerHello: true },
  );
  expect(result).toMatchObject({ status: "fulfilled" });
}, 20_000);

describe("a first accept that met another party's file as the youngest", () => {
  const STEP = (name: string): string =>
    "This run met the youngest of 2 unanswered partner files. It may not be " +
    "your partner's. Ask them to stop their run. Delete all files ending in " +
    "-hello-<number>.json in your folder or folders, if no other exchange " +
    "uses them. Ask them to start again, then accept again, with any new " +
    `invitation. The file: ${name}`;

  const hellos = (): string[] =>
    fs.readdirSync(dropDir).filter((name) => /-hello-\d+\.json$/.test(name));
  function strayHello(ageMinutes: number): string {
    const name = `${randomUUID()}-hello-46.json`;
    fs.writeFileSync(
      path.join(dropDir, name),
      '{"locklessRendezvous":true,"retainFiles":true}',
    );
    const written = new Date(Date.now() - ageMinutes * 60_000);
    fs.utimesSync(path.join(dropDir, name), written, written);
    return name;
  }
  const party = (
    name: string,
    sharedSecret: string,
    options: {
      peerTimeoutMs?: number;
      inactivityTimeoutMs?: number;
      ignoreFilesOlderThanMs?: number;
    } = {},
  ) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          ...TWO_PARTY_OPTIONS,
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
          ignoreFilesOlderThanMs: 15 * 60_000,
          ...options,
        },
      },
      auth: {
        sharedSecret,
        keyStore: fileKeyStore(path.join(tmpDir, `${name}.key`)),
      },
      prepared: minimalPrepared,
      output: path.join(tmpDir, `out-${name}`),
      verbosity: -1,
      loggerName: `test-${name}`,
      fileSyncRuntime: { meetYoungestPartnerHello: name === "accept" },
      ...(name === "accept" && { signing: signingPersistFixture() }),
    });
  // Everything the failed accept printed, one entry for each error line, with
  // the command boundary's last.
  async function failedAccept(
    options?: Parameters<typeof party>[2],
  ): Promise<{ err: unknown; printed: string[] }> {
    mockState.errors.length = 0;
    mockState.infos.length = 0;
    const [result] = await Promise.allSettled([
      party("accept", TOKEN_A, options),
    ]);
    expect(result.status).toBe("rejected");
    const err = (result as PromiseRejectedResult).reason as unknown;
    expect(
      mockState.infos.filter((line) => line.includes(MISSING_RECEIPT_WARNING)),
    ).toEqual([]);
    return {
      err,
      printed: [...mockState.errors, renderFailureForOperator(err)],
    };
  }

  test("one with another secret ends the run before any data, and the step it prints completes the exchange", async () => {
    vi.mocked(runExchange).mockImplementation((async () => ({
      associationTable: [[], []],
      partnerPayload: {},
      matching: STUB_MATCHING,
    })) as never);
    vi.mocked(runExchange).mockClear();
    const old = strayHello(20);
    const other = Promise.allSettled([party("other", TOKEN_B)]);
    await vi.waitFor(() => expect(hellos()).toHaveLength(2), {
      timeout: 5_000,
    });
    const met = hellos().find((name) => name !== old)!;
    const { err, printed } = await failedAccept();
    await other;
    // The one line of the other party's run, which picked nothing.
    expect(
      mockState.errors.filter((line) =>
        line.includes("A retry with this key file"),
      ),
    ).toHaveLength(1);
    expect(failureCauseOf(err)?.kind).toBe("partner-not-verified");
    expect(runExchange).not.toHaveBeenCalled();
    expect(printed.filter((line) => line.includes(met))).toEqual([STEP(met)]);
    expect(renderFailureForOperator(err)).toBe(
      "key exchange authentication failed",
    );
    expect(buildErrorEvent(err, "run").recoveryHint).toBeUndefined();

    for (const name of hellos()) fs.rmSync(path.join(dropDir, name));
    const partner = Promise.allSettled([party("partner", TOKEN_A)]);
    await vi.waitFor(() => expect(hellos()).toHaveLength(1), {
      timeout: 5_000,
    });
    const [again] = await Promise.allSettled([party("accept", TOKEN_A)]);
    expect(again.status).toBe("fulfilled");
    expect((await partner)[0].status).toBe("fulfilled");
  }, 20_000);

  test("one nobody answers for ends at the peer timeout with one step", async () => {
    strayHello(5);
    const met = strayHello(1);
    const { err, printed } = await failedAccept({
      peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
    });
    expect(printed).toEqual([
      "Your partner did not arrive in the shared folder within 2 seconds.\n" +
        STEP(met),
    ]);
    expect(buildErrorEvent(err, "run").nextStep).toBe(STEP(met));
  }, 20_000);

  // The bounded window's own text is tested in file-sync, where its 30 seconds
  // can be shortened; this ending also comes before the partner is verified,
  // from a refusal with no catalog cause.
  test("one joined by a later file ends with the refusal alone", async () => {
    strayHello(5);
    const met = strayHello(1);
    const failing = failedAccept();
    await vi.waitFor(
      () =>
        expect(
          fs
            .readdirSync(dropDir)
            .filter((name) => name.endsWith(`${met.slice(0, -5)}-ack.json`)),
        ).toHaveLength(1),
      { timeout: 5_000 },
    );
    strayHello(0);
    const { printed } = await failing;
    expect(printed).toEqual([
      expect.stringContaining("more than one peer hello file"),
    ]);
  }, 20_000);

  test("one whose writer goes silent in the key exchange ends with one step", async () => {
    const old = strayHello(20);
    const silent = new FileSyncConnection(new LocalFSClient(), {
      verbose: -1,
      pollingFrequency: 1,
    });
    await silent.open({
      channel: "filedrop",
      path: dropDir,
      options: {
        pollIntervalMs: 1,
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
        ignoreFilesOlderThanMs: 15 * 60_000,
      },
    });
    const silentMeets = silent.synchronize();
    await vi.waitFor(() => expect(hellos()).toHaveLength(2), {
      timeout: 5_000,
    });
    const met = hellos().find((name) => name !== old)!;
    const failed = await failedAccept({ inactivityTimeoutMs: 1_500 });
    await silentMeets;
    await silent.close().catch(() => {});
    expect(failed.printed.join("\n").split("\n")).toEqual(
      expect.arrayContaining([KEX_HANDSHAKE_TIMEOUT_MESSAGE, STEP(met)]),
    );
    expect(failed.printed.join("\n")).not.toContain("run again");
  }, 20_000);
});

test("any other run ignores that partner's file and times out", async () => {
  const result = await runBesideAPartnerWaitingTwoHours(
    LONE_PARTY_PEER_BUDGET_MS,
    {},
  );
  expect(result.status).toBe("rejected");
  expect(
    failureCauseOf((result as PromiseRejectedResult).reason),
  ).toMatchObject({
    kind: "partner-never-arrived",
    ignoredHello: expect.anything(),
  });
}, 20_000);

// --- Token rotation via runProtocol ------------------------------------------

test("both key files hold the same rotated token after a successful exchange", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const outputA = path.join(tmpDir, "out-a");
  const outputB = path.join(tmpDir, "out-b");

  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: minimalPrepared,
      output: outputA,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
      prepared: minimalPrepared,
      output: outputB,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  const loadedA = loadKeyFile(keyFileA);
  const loadedB = loadKeyFile(keyFileB);

  // Both parties derive the same new token from the shared session key.
  expect(loadedA?.sharedSecret).toBeDefined();
  expect(loadedA?.sharedSecret).toBe(loadedB?.sharedSecret);
  // The token must differ from the original (it was rotated).
  expect(loadedA?.sharedSecret).not.toBe(TOKEN_A);
  // Rotation tokens have no expiry.
  expect(loadedA?.expires).toBeUndefined();
  expect(loadedB?.expires).toBeUndefined();
}, 20_000);

test.each([
  [
    "a run on suite 4 states it, once per party, and names it on the result event",
    4,
    "Key exchange: P-256 ECDH with ML-KEM-1024 (post-quantum)",
  ],
  [
    "a run on suite 3 states it, once per party, and names it on the result event",
    3,
    "Key exchange: P-256 ECDH (not post-quantum)",
  ],
] as const)(
  "%s",
  async (_name, suite, line) => {
    const { authenticateConnection: actualAuthenticateConnection } =
      await vi.importActual<typeof import("@alcove/session/auth")>(
        "@alcove/session/auth",
      );
    const { supportedVersions } = await vi.importActual<
      typeof import("@alcove/session/kex")
    >("@alcove/session/kex");
    // This process passes the ML-KEM-1024 detection, so both parties offer
    // suite 4 unless one is held to the suite-3 offer.
    if (suite === 3)
      vi.mocked(authenticateConnection).mockImplementation(
        (conn, authentication, role, requestEncryption, rotationState) =>
          actualAuthenticateConnection(
            conn,
            authentication,
            role,
            requestEncryption,
            rotationState,
            supportedVersions(),
          ),
      );
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    mockFd3Open();
    try {
      await Promise.all([
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
          prepared: minimalPrepared,
          output: undefined,
          verbosity: -1,
          loggerName: "test-a",
          fileSyncRuntime: { eventStream: true },
        }),
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
          prepared: minimalPrepared,
          output: undefined,
          verbosity: -1,
          loggerName: "test-b",
        }),
      ]);
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }

    expect(
      mockState.infos.filter((entry) => entry.startsWith("Key exchange:")),
    ).toEqual([line, line]);
    const lines = takeFd3Lines();
    const terminal = lines[lines.length - 1];
    expect(terminal.type).toBe("result");
    expect(terminal.keyExchangeSuite).toBe(suite);
  },
  20_000,
);

test("a run with no key exchange states no suite and leaves it off the result event", async () => {
  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(
    mockState.infos.filter((entry) => entry.startsWith("Key exchange:")),
  ).toEqual([]);
  const lines = takeFd3Lines();
  const terminal = lines[lines.length - 1];
  expect(terminal.type).toBe("result");
  expect("keyExchangeSuite" in terminal).toBe(false);
}, 20_000);

test("a completed run ends with one outcome line naming the count, the paths and the rotation", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  fs.mkdirSync(path.join(tmpDir, "sub"));
  const keyFileB = [tmpDir, "sub", "..", "b.key"].join(path.sep);
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  vi.mocked(runExchange).mockImplementation(runExchangeWithAudit as never);
  vi.mocked(buildOutputTableRows).mockReturnValue({
    headers: ["id"],
    rowCount: 2,
    rows: [["1"], ["2"]],
  });
  const folderA = path.join(tmpDir, "out-a");
  const recordA = recordFilePathIn(folderA, sampleRecord.createdAt);
  const outputA = resultFilePath(folderA, sampleRecord.createdAt);
  const linesA: string[] = [];
  const linesB: string[] = [];
  const emitted: Array<{ event: string; args: unknown[] }> = [];
  const record =
    (event: string) =>
    (...args: unknown[]): void => {
      emitted.push({ event, args });
    };
  const emitter: EventStreamEmitter = {
    stages: record("stages"),
    stage: record("stage"),
    stageEnd: record("stageEnd"),
    waitingForPartner: record("waitingForPartner"),
    partnerReached: record("partnerReached"),
    partnerProgress: record("partnerProgress"),
    ownProgress: record("ownProgress"),
    warning: record("warning"),
    payloadReceiveTaken: record("payloadReceiveTaken"),
    logFileLoss: record("logFileLoss"),
    partnerCertificatePinned: record("partnerCertificatePinned"),
    invitationRelayEnrollment: record("invitationRelayEnrollment"),
    metrics: record("metrics"),
    result: record("result"),
    error: record("error"),
  };
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
        prepared: minimalPrepared,
        output: folderA,
        verbosity: -1,
        loggerName: "test-a",
        writeRecord: true,
        fileSyncRuntime: { eventStream: emitter },
        writeOutcomeLine: (line) => linesA.push(line),
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
        writeOutcomeLine: (line) => linesB.push(line),
      }),
    ]);
  } finally {
    vi.mocked(buildOutputTableRows).mockReturnValue({
      headers: [],
      rowCount: 0,
      rows: [],
    });
  }

  expect(linesA).toEqual([
    describeExchangeOutcome({
      result: { kind: "file", matchedRows: 2, path: outputA },
      record: { kind: "written", path: recordA },
      rotatedKeyFilePath: keyFileA,
    }),
  ]);
  expect(linesB).toEqual([
    describeExchangeOutcome({
      result: { kind: "stdout", matchedRows: 2 },
      record: { kind: "disabled" },
      // Off Windows a `..` stays for the system to resolve.
      rotatedKeyFilePath:
        process.platform === "win32" ? path.resolve(keyFileB) : keyFileB,
    }),
  ]);
  expect(mockState.warnings).toEqual([]);
  const result = emitted.find((e) => e.event === "result");
  expect(result?.args[3]).toEqual({ matchedRows: 2, resultPath: outputA });
  // A file-sync run says that it waits for the partner once, with nothing
  // beside it, before the first stage of the exchange.
  const names = emitted.map((e) => e.event);
  expect(emitted.filter((e) => e.event === "waitingForPartner")).toEqual([
    { event: "waitingForPartner", args: [] },
  ]);
  expect(names.indexOf("waitingForPartner")).toBeLessThan(
    names.indexOf("stages"),
  );
}, 20_000);

test("a run with no record stamps a folder result from the output stage's start", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  vi.mocked(buildOutputTableRows).mockReturnValue({
    headers: ["id"],
    rowCount: 1,
    rows: [["1"]],
  });
  const resultsDir = path.join(tmpDir, "results");
  fs.mkdirSync(resultsDir);
  const before = Date.now();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
        prepared: minimalPrepared,
        output: `${resultsDir}/`,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(buildOutputTableRows).mockReturnValue({
      headers: [],
      rowCount: 0,
      rows: [],
    });
  }
  const after = Date.now();

  const written = fs.readdirSync(resultsDir);
  expect(written).toHaveLength(1);
  const match =
    /^alcove-results-(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3}Z)\.csv$/.exec(
      written[0],
    );
  expect(match).not.toBeNull();
  const [, dateHour, minute, second, millis] = match!;
  const stampedAt = Date.parse(`${dateHour}:${minute}:${second}.${millis}`);
  expect(stampedAt).toBeGreaterThanOrEqual(before);
  expect(stampedAt).toBeLessThanOrEqual(after);
}, 20_000);

test("an unauthenticated run with nothing matched warns and states that no secret rotated", async () => {
  const lines: string[] = [];
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      writeOutcomeLine: (line) => lines.push(line),
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);
  expect(lines).toEqual([
    "exchange complete: 0 records matched, result written to standard " +
      "output; no exchange record (--no-record); no shared secret was rotated",
  ]);
  expect(mockState.warnings).toStrictEqual([]);
  expect(
    mockState.infos.filter((line) => ZERO_MATCH_WARNINGS.includes(line)),
  ).toStrictEqual(ZERO_MATCH_WARNINGS);
}, 20_000);

/** Run B first and start A once B's hello is in place, so B is the responder
 * and A the initiator. */
async function runResponderBThenInitiatorA(
  keyFileA: string,
  keyFileB: string,
  options: Partial<Parameters<typeof runProtocol>[0]> = {},
): Promise<[PromiseSettledResult<unknown>, PromiseSettledResult<unknown>]> {
  const run = (keyFilePath: string, loggerName: string) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName,
      ...options,
    });
  const b = run(keyFileB, "test-b");
  await waitForFirstPartyHello(dropDir);
  const a = run(keyFileA, "test-a");
  const [resultA, resultB] = await Promise.allSettled([a, b]);
  return [resultA, resultB];
}

test("the key exchange marks only the responder's key file before the rotation, and the rotated save clears it", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const before = Date.now();
  const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);
  for (const result of results) expect(result.status).toBe("fulfilled");

  const replacedA = mockState.keyFileBeforeRotation[keyFileA] as {
    sharedSecret: string;
    rotationInFlightSince?: string;
  };
  const replacedB = mockState.keyFileBeforeRotation[keyFileB] as {
    sharedSecret: string;
    rotationInFlightSince?: string;
  };
  // The initiator stores first, so only the responder can be left behind.
  expect(replacedA).toEqual({ sharedSecret: TOKEN_A });
  expect(replacedB.sharedSecret).toBe(TOKEN_A);
  expect(
    Date.parse(replacedB.rotationInFlightSince ?? ""),
  ).toBeGreaterThanOrEqual(before - 1000);
  for (const keyFilePath of [keyFileA, keyFileB]) {
    const after = loadKeyFile(keyFilePath);
    expect(after?.sharedSecret).not.toBe(TOKEN_A);
    expect(after?.rotationInFlightSince).toBeUndefined();
  }
}, 20_000);

test.skipIf(process.platform === "win32")(
  "a rotating run through symlinked key files writes each rotation into the file the link names, owner-only, and keeps the links",
  async () => {
    const realA = path.join(tmpDir, "keep-a", "a.key");
    const realB = path.join(tmpDir, "keep-b", "b.key");
    for (const real of [realA, realB]) {
      saveKeyFile(real, { sharedSecret: TOKEN_A });
      fs.chmodSync(real, 0o640);
    }
    const linkA = path.join(tmpDir, "a.key");
    const linkB = path.join(tmpDir, "b.key");
    fs.symlinkSync(realA, linkA);
    fs.symlinkSync(realB, linkB);
    const marked: string[] = [];
    mockState.onRotationMarked = (keyFilePath) => {
      marked.push(keyFilePath);
      expect(fs.lstatSync(keyFilePath).isSymbolicLink()).toBe(true);
    };

    const results = await runResponderBThenInitiatorA(linkA, linkB);
    for (const result of results) expect(result.status).toBe("fulfilled");

    expect(marked).toEqual([linkB]);
    const rotated = loadKeyFile(realA)?.sharedSecret;
    expect(rotated).toBeDefined();
    expect(rotated).not.toBe(TOKEN_A);
    for (const [link, real] of [
      [linkA, realA],
      [linkB, realB],
    ]) {
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(link)).toBe(real);
      expect(loadKeyFile(real)?.sharedSecret).toBe(rotated);
      expect(loadKeyFile(real)?.rotationInFlightSince).toBeUndefined();
      expect(fs.statSync(real).mode & 0o777).toBe(0o600);
      expect(fs.readdirSync(path.dirname(real))).toEqual([path.basename(real)]);
    }
  },
  20_000,
);

test.skipIf(process.platform === "win32")(
  "a rotating run over a hard-linked key file warns before it starts, then replaces the file and leaves the other name holding the old secret",
  async () => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    const otherName = path.join(tmpDir, "a-other-name.key");
    fs.linkSync(keyFileA, otherName);
    const warning =
      `key file ${keyFileA} has another name (a hard link). This run writes ` +
      `a new file at ${keyFileA}, and the other name keeps the previous ` +
      "shared secret.";
    mockState.onRotationMarked = () => {
      expect(mockState.warnings.some((w) => w.includes(warning))).toBe(true);
    };

    const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);
    for (const result of results) expect(result.status).toBe("fulfilled");

    expect(mockState.warnings.filter((w) => w.includes(warning))).toHaveLength(
      1,
    );
    expect(loadKeyFile(keyFileA)?.sharedSecret).not.toBe(TOKEN_A);
    expect(loadKeyFile(otherName)).toEqual({ sharedSecret: TOKEN_A });
    expect(fs.statSync(keyFileA).nlink).toBe(1);
  },
  20_000,
);

test("a rotating run over a plain key file writes a plain owner-only file and warns of no other name", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);
  for (const result of results) expect(result.status).toBe("fulfilled");

  for (const keyFilePath of [keyFileA, keyFileB]) {
    expect(fs.lstatSync(keyFilePath).isFile()).toBe(true);
    expect(fs.statSync(keyFilePath).nlink).toBe(1);
    expect(loadKeyFile(keyFilePath)?.sharedSecret).not.toBe(TOKEN_A);
    if (process.platform !== "win32")
      expect(fs.statSync(keyFilePath).mode & 0o777).toBe(0o600);
  }
  expect(mockState.warnings.some((w) => w.includes("has another name"))).toBe(
    false,
  );
}, 20_000);

test("a marker an earlier run left stays on an initiator until its rotated save", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  const earlier = new Date(Date.now() - 86_400_000).toISOString();
  saveKeyFile(keyFileA, {
    sharedSecret: TOKEN_A,
    rotationInFlightSince: earlier,
  });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);
  for (const result of results) expect(result.status).toBe("fulfilled");
  // The initiator wrote no marker of its own and kept the earlier one until
  // the save superseded it.
  expect(mockState.keyFileBeforeRotation[keyFileA]).toEqual({
    sharedSecret: TOKEN_A,
    rotationInFlightSince: earlier,
  });
  expect(loadKeyFile(keyFileA)?.rotationInFlightSince).toBeUndefined();
}, 20_000);

test("a responder that stops before its rotated save leaves its marker, and only on its side", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  mockState.unwritableKeyFilePath = keyFileB;
  const marked: string[] = [];
  mockState.onRotationMarked = (keyFilePath) => marked.push(keyFilePath);
  // The store order: the initiator stores before the responder's store, which
  // fails here.
  const stores: string[] = [];
  let initiatorStored: () => void = () => {};
  const initiatorStore = new Promise<void>((resolve) => {
    initiatorStored = resolve;
  });
  driveTermsExchange({
    initiator: async (rotation, nextSecret) => {
      stores.push("initiator");
      try {
        await rotation.store(nextSecret);
      } finally {
        initiatorStored();
      }
    },
    responder: async (rotation, nextSecret) => {
      await initiatorStore;
      rotation.partnerMayHoldNextSecret?.(true);
      stores.push("responder");
      await rotation.store(nextSecret);
    },
  });

  const [, resultB] = await runResponderBThenInitiatorA(keyFileA, keyFileB);
  expect(resultB.status).toBe("rejected");
  // B ran as the responder: only a responder writes the marker, so with the
  // roles the other way round B would hold no marker for a reason other than
  // the one under test.
  expect(marked).toEqual([keyFileB]);
  expect(stores).toEqual(["initiator", "responder"]);

  // The responder still holds the secret the handshake used, marked; the
  // initiator saved the next secret, which has no marker.
  const stranded = loadKeyFile(keyFileB);
  expect(stranded?.sharedSecret).toBe(TOKEN_A);
  expect(stranded?.rotationInFlightSince).toBeDefined();
  const partner = loadKeyFile(keyFileA);
  expect(partner?.sharedSecret).not.toBe(TOKEN_A);
  expect(partner?.rotationInFlightSince).toBeUndefined();
}, 20_000);

/**
 * Drive each party's terms exchange through `steps`, its rotation step by
 * role, once both parties have reached it: the first to end its run otherwise
 * leaves an abort marker the other may read before it gets there.
 */
function driveTermsExchange(
  steps: Record<
    HandshakeRole,
    (rotation: TermsRotation, nextSecret: string) => Promise<void>
  >,
): void {
  let arrived = 0;
  let bothArrived: () => void = () => {};
  const both = new Promise<void>((resolve) => {
    bothArrived = resolve;
  });
  mockState.termsRotation = async (role, rotation, nextSecret) => {
    arrived += 1;
    if (arrived === 2) bothArrived();
    await both;
    await steps[role](rotation, nextSecret);
  };
}

/** The rotation lines runProtocol logged, from both parties. */
function rotationLines(): string[] {
  return mockState.errors.filter((m) =>
    ROTATION_LINE_PHRASES.some((phrase) => m.includes(phrase)),
  );
}

// The store order (docs/spec/SHARED_SECRET_ROTATION.md, "The rotation at
// the terms exchange"): the responder sends its value only in an agreeing
// terms message 2, the initiator stores before it sends proceed, and the
// responder stores on reading proceed. A run refused at the terms exchange
// rotates nobody.
test("a refusal by the responder at terms message 2 rotates nobody: no rotated-token line on either side, and the responder's marker is removed", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const marked: string[] = [];
  mockState.onRotationMarked = (keyFilePath) => marked.push(keyFilePath);
  driveTermsExchange({
    responder: () =>
      Promise.reject(
        new ProtocolRefusalError("linkage terms are incompatible: deduplicate"),
      ),
    initiator: () =>
      Promise.reject(
        new ProtocolRefusalError(
          "Your partner stopped the exchange because the linkage terms differ",
        ),
      ),
  });

  const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);

  for (const result of results) {
    expect(result.status).toBe("rejected");
    // The refusal's own step rules out a retry unchanged; no line beneath it
    // names a rotated token or a new invitation.
    expect(
      fixedNextStep((result as PromiseRejectedResult).reason),
    ).toBeDefined();
  }
  expect(rotationLines()).toEqual([]);
  expect(
    [...mockState.errors, ...mockState.warnings].filter((m) =>
      /rotated|new invitation/.test(m),
    ),
  ).toEqual([]);
  expect(marked).toEqual([keyFileB]);
  expect(loadKeyFile(keyFileA)).toEqual({ sharedSecret: TOKEN_A });
  expect(loadKeyFile(keyFileB)).toEqual({ sharedSecret: TOKEN_A });
}, 20_000);

test("a refusal by the initiator at its proceed rotates nobody: no rotated-token line on either side, and the responder's marker is removed", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  driveTermsExchange({
    // The responder sent its value, then read the initiator's abort, which the
    // initiator sends before any store.
    responder: (rotation) => {
      rotation.partnerMayHoldNextSecret?.(true);
      rotation.partnerMayHoldNextSecret?.(false);
      return Promise.reject(
        new ProtocolRefusalError(
          "Your partner stopped the exchange at the linkage terms",
        ),
      );
    },
    initiator: () =>
      Promise.reject(
        new ProtocolRefusalError("linkage terms are incompatible: deduplicate"),
      ),
  });

  const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);

  for (const result of results) expect(result.status).toBe("rejected");
  expect(rotationLines()).toEqual([]);
  expect(
    [...mockState.errors, ...mockState.warnings].filter((m) =>
      /rotated|new invitation/.test(m),
    ),
  ).toEqual([]);
  expect(loadKeyFile(keyFileA)).toEqual({ sharedSecret: TOKEN_A });
  expect(loadKeyFile(keyFileB)).toEqual({ sharedSecret: TOKEN_A });
}, 20_000);

test.each([
  ["once its save has run", true],
  ["once a run that saved nothing has ended", false],
])(
  "the rotation the run holds releases the next secret's inputs %s",
  async (_case, proceeds) => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    const held: Array<ReleasableTermsRotation> = [];
    const step = async (
      rotation: TermsRotation,
      nextSecret: string,
    ): Promise<void> => {
      const releasable = rotation as ReleasableTermsRotation;
      held.push(releasable);
      expect(releasable.holdsInputs()).toBe(true);
      if (!proceeds)
        throw new ProtocolRefusalError("linkage terms are incompatible");
      await rotation.store(nextSecret);
      expect(releasable.holdsInputs()).toBe(false);
    };
    driveTermsExchange({ initiator: step, responder: step });

    const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);

    for (const result of results)
      expect(result.status).toBe(proceeds ? "fulfilled" : "rejected");
    expect(held).toHaveLength(2);
    for (const rotation of held) {
      expect(rotation.holdsInputs()).toBe(false);
      expect(() => rotation.inputs).toThrow(InternalConsistencyError);
    }
  },
  20_000,
);

/** Put a folder with a file in it at the temp path saveKeyFile writes `keyFile`
 * through, which it can remove on no platform, so that the save fails. */
function obstructKeyFileTemp(keyFile: string): void {
  const folder = `${keyFile}.tmp.${process.pid}`;
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "another program's"), "");
}

test.skipIf(process.platform === "win32")(
  "a failed save on the initiator rotates nobody: its error names no rotated token on the partner's side and exits 69",
  async () => {
    // As in the responder's save-failure case below.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    obstructKeyFileTemp(keyFileA);
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    driveTermsExchange({
      initiator: (rotation, nextSecret) =>
        Promise.resolve(rotation.store(nextSecret)),
      // The responder sent its value, then read the initiator's abort in
      // place of `proceed`.
      responder: (rotation) => {
        rotation.partnerMayHoldNextSecret?.(true);
        rotation.partnerMayHoldNextSecret?.(false);
        return Promise.reject(
          new ProtocolRefusalError(
            "Your partner stopped the exchange at the linkage terms",
          ),
        );
      },
    });

    const [resultA, resultB] = await runResponderBThenInitiatorA(
      keyFileA,
      keyFileB,
    );

    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    const reason = (resultA as PromiseRejectedResult).reason as Error;
    expect(reason.message).toContain(
      "authentication succeeded, but the next shared secret could not be " +
        "saved to ",
    );
    expect(reason.message).toContain(
      "Your partner did not save it. Fix the key file's location or " +
        "permissions, then run the same command again; if authentication " +
        "fails on that run, ask your partner for a new invitation.",
    );
    expect(reason.message).not.toContain("rotated token");
    expect(statesItsOwnNextStep(reason)).toBe(true);
    expect(exitCodeForError(reason)).toBe(69);
    expect(rotationLines()).toEqual([]);
    expect(fs.existsSync(keyFileA)).toBe(false);
    expect(loadKeyFile(keyFileB)).toEqual({ sharedSecret: TOKEN_A });
  },
  20_000,
);

function vaultStoreOn(server: FakeVault) {
  return vaultKeyStore(
    {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "alcove/agency-b",
      auth: { method: "kubernetes", role: "alcove-agency-b" },
    },
    { fetch: server.fetch, readServiceAccountToken: () => "eyJfake-for-tests" },
  );
}

async function runResponderBThenVaultInitiatorA(
  keyFileB: string,
  store: KeyStore,
  sharedSecret: string,
): Promise<[PromiseSettledResult<unknown>, PromiseSettledResult<unknown>]> {
  const run = (auth: AuthPersist, loggerName: string) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName,
    });
  const b = run({ sharedSecret, keyStore: fileKeyStore(keyFileB) }, "test-b");
  await waitForFirstPartyHello(dropDir);
  const a = run(
    {
      sharedSecret,
      keyStore: store,
    },
    "test-a",
  );
  const [resultA, resultB] = await Promise.allSettled([a, b]);
  return [resultA, resultB];
}

test("a key store other than the key file keeps the rotated secret, written with check-and-set, and the next run reads it", async () => {
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: TOKEN_A }));
  const first = vaultStoreOn(server);
  await first.open();

  const results = await runResponderBThenVaultInitiatorA(
    keyFileB,
    first,
    TOKEN_A,
  );
  for (const result of results) expect(result.status).toBe("fulfilled");

  const rotated = loadKeyFile(keyFileB)?.sharedSecret;
  expect(rotated).toBeDefined();
  expect(rotated).not.toBe(TOKEN_A);
  const next = vaultStoreOn(server);
  await next.open();
  const stored = next.startingContents();
  expect(stored?.sharedSecret).toBe(rotated);
  expect(fs.existsSync(path.join(tmpDir, "unused.key"))).toBe(false);
  const writes = server.requests.filter(
    (request) => request.method === "POST" && !request.path.includes("login"),
  );
  expect(writes.length).toBeGreaterThan(0);
  for (const write of writes) expect(write.body).toHaveProperty("options.cas");

  const again = await runResponderBThenVaultInitiatorA(
    keyFileB,
    next,
    rotated!,
  );
  for (const result of again) expect(result.status).toBe("fulfilled");
  expect((await vaultStoreOn(server).load())?.sharedSecret).toBe(
    loadKeyFile(keyFileB)?.sharedSecret,
  );
}, 40_000);

test("on a volume with no hard links an online setup is refused before any contact, and a recurring exchange rotates", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  const run = (keyFilePath: string, loggerName: string, online: boolean) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(keyFilePath),
        saveKeyFileExclusively: online,
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName,
    });
  const linkSpy = vi.spyOn(fs, "linkSync").mockImplementation(() => {
    throw Object.assign(new Error("ENOTSUP: not supported, link"), {
      code: "ENOTSUP",
      syscall: "link",
    });
  });
  try {
    const refusal = await run(keyFileA, "test-a", true).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((refusal as Error).message).toContain(
      "is on a volume that cannot hold the key file safely",
    );
    expect(exitCodeForError(refusal)).toBe(64);
    expect(fs.readdirSync(dropDir)).toEqual([]);

    for (const keyFilePath of [keyFileA, keyFileB])
      saveKeyFile(keyFilePath, { sharedSecret: TOKEN_A });
    const b = run(keyFileB, "test-b", false);
    await waitForFirstPartyHello(dropDir);
    const results = await Promise.allSettled([
      run(keyFileA, "test-a", false),
      b,
    ]);
    for (const result of results) expect(result.status).toBe("fulfilled");
    const rotated = loadKeyFile(keyFileA)?.sharedSecret;
    expect(rotated).not.toBe(TOKEN_A);
    expect(loadKeyFile(keyFileB)?.sharedSecret).toBe(rotated);
  } finally {
    linkSpy.mockRestore();
  }
}, 20_000);

test("an online setup responding from an empty Vault store marks nothing and creates the secret with one check-and-set write", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const server = fakeVault();
  const store = vaultStoreOn(server);
  await store.open();
  const run = (keyStore: KeyStore, loggerName: string) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore, saveKeyFileExclusively: true },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName,
    });
  const b = run(store, "test-b");
  await waitForFirstPartyHello(dropDir);
  const results = await Promise.allSettled([
    run(fileKeyStore(keyFileA), "test-a"),
    b,
  ]);
  for (const result of results) expect(result.status).toBe("fulfilled");

  const writes = server.requests.filter(
    (request) => request.method === "POST" && !request.path.includes("login"),
  );
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toHaveProperty("options.cas", 0);
  const stored = await vaultStoreOn(server).load();
  expect(stored?.sharedSecret).toBe(loadKeyFile(keyFileA)?.sharedSecret);
  expect(stored?.sharedSecret).not.toBe(TOKEN_A);
  expect(stored?.rotationInFlightSince).toBeUndefined();
}, 20_000);

test("a second copy's write to the key store first: the initiator's rotated save is refused and reported as a failed save, exiting 69", async () => {
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const server = fakeVault();
  server.seed(serializeKeyFile({ sharedSecret: TOKEN_A }));
  const store = vaultStoreOn(server);
  await store.open();
  const otherCopy = serializeKeyFile({
    sharedSecret: TOKEN_A,
    rotationInFlightSince: new Date().toISOString(),
  });
  server.seed(otherCopy);
  driveTermsExchange({
    initiator: (rotation, nextSecret) =>
      Promise.resolve(rotation.store(nextSecret)),
    responder: (rotation) => {
      rotation.partnerMayHoldNextSecret?.(true);
      rotation.partnerMayHoldNextSecret?.(false);
      return Promise.reject(
        new ProtocolRefusalError(
          "Your partner stopped the exchange at the linkage terms",
        ),
      );
    },
  });

  const [resultA, resultB] = await runResponderBThenVaultInitiatorA(
    keyFileB,
    store,
    TOKEN_A,
  );

  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  const reason = (resultA as PromiseRejectedResult).reason as Error;
  expect(reason.message).toContain(
    "authentication succeeded, but the next shared secret could not be " +
      `saved to ${store.location}: ${store.location} changed after this run ` +
      "read it (version 1), so another copy of this exchange may be running " +
      "Your partner did not save it. Stop the other copy of this exchange, " +
      "then run the same command again;",
  );
  expect(statesItsOwnNextStep(reason)).toBe(true);
  expect(exitCodeForError(reason)).toBe(69);
  expect(server.stored()).toBe(otherCopy);
  expect(loadKeyFile(keyFileB)).toEqual({ sharedSecret: TOKEN_A });
}, 20_000);

test("a failed save on the responder: the initiator, which saved first and kept the secret the run used, reports that its partner could not save the new secret, and both exit 69", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  mockState.unwritableKeyFilePath = keyFileB;
  driveTermsExchange({
    // The initiator stored, sent proceed, and read the responder's abort as
    // its first frame past the terms exchange.
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
      throw new PeerAbortError(
        undefined,
        NEXT_SECRET_STORE_FAILED_ABORT_REASON,
      );
    },
    responder: async (rotation, nextSecret) => {
      rotation.partnerMayHoldNextSecret?.(true);
      await rotation.store(nextSecret);
    },
  });

  const [resultA, resultB] = await runResponderBThenInitiatorA(
    keyFileA,
    keyFileB,
  );

  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  const reason = (resultA as PromiseRejectedResult).reason as Error;
  expect(reason).not.toBeInstanceOf(PeerAbortError);
  expect(reason.message).toContain(
    "Your partner could not save the new shared secret, so the exchange " +
      "stopped. This side had already saved it to ",
  );
  expect(reason.message).toContain(
    ", and kept the secret this run used, so the next run can use that one. " +
      "Run the exchange again once your partner has fixed what stopped " +
      "their save. If authentication then fails, or the run never meets your " +
      `partner, you and your partner hold different secrets. ${NEW_INVITATION_REMEDY} `,
  );
  expect(statesItsOwnNextStep(reason)).toBe(true);
  expect(fixedNextStep(reason)).toBeUndefined();
  expect(exitCodeForError(reason)).toBe(69);
  // The responder's own failed save: the initiator kept the secret the run
  // used, so a retry heals.
  const responderReason = (resultB as PromiseRejectedResult).reason as Error;
  expect(responderReason.message).toContain(
    "Your partner saved the new token and kept the one this run used",
  );
  expect(exitCodeForError(responderReason)).toBe(69);
  expect(isNoHealSaveFailure(reason)).toBe(false);
  expect(isNoHealSaveFailure(responderReason)).toBe(false);
  expect(rotationLines()).toEqual([]);
  const ahead = loadKeyFile(keyFileA);
  expect(ahead?.sharedSecret).not.toBe(TOKEN_A);
  expect(ahead?.previousSharedSecret).toBe(TOKEN_A);
  expect(loadKeyFile(keyFileB)?.sharedSecret).toBe(TOKEN_A);
}, 20_000);

test("a failed save on an online invite or accept responder, which holds no key file to heal from: both sides exit 77 with the re-invite remedy", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  mockState.unwritableKeyFilePath = keyFileB;
  driveTermsExchange({
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
      throw new PeerAbortError(
        undefined,
        NEXT_SECRET_STORE_FAILED_ABORT_REASON,
      );
    },
    responder: async (rotation, nextSecret) => {
      rotation.partnerMayHoldNextSecret?.(true);
      await rotation.store(nextSecret);
    },
  });
  const run = (keyFilePath: string, loggerName: string) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(keyFilePath),
        saveKeyFileExclusively: true,
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName,
    });
  const b = run(keyFileB, "test-b");
  await waitForFirstPartyHello(dropDir);
  const [resultA, resultB] = await Promise.allSettled([
    run(keyFileA, "test-a"),
    b,
  ]);

  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  const initiatorReason = (resultA as PromiseRejectedResult).reason as Error;
  expect(initiatorReason.message).toContain(
    ", so you and your partner now hold different secrets, and running the " +
      `exchange again cannot reconnect you. ${NEW_INVITATION_REMEDY}`,
  );
  expect(initiatorReason.message).not.toContain(
    "kept the secret this run used",
  );
  expect(exitCodeForError(initiatorReason)).toBe(77);
  expect(isNoHealSaveFailure(initiatorReason)).toBe(true);
  const responderReason = (resultB as PromiseRejectedResult).reason as Error;
  expect(responderReason.message).toContain(
    ` Your partner may already hold the rotated token. ${NEW_INVITATION_REMEDY}`,
  );
  expect(responderReason.message).not.toContain("kept the one this run used");
  expect(statesItsOwnNextStep(responderReason)).toBe(true);
  expect(exitCodeForError(responderReason)).toBe(77);
  expect(isNoHealSaveFailure(responderReason)).toBe(true);
}, 20_000);

test.each([
  [
    "another abort reason, on an initiator that saved",
    "initiator",
    PSI_SET_REFUSED_ABORT_REASON,
  ],
  [
    "the store-failure reason, on a responder",
    "responder",
    NEXT_SECRET_STORE_FAILED_ABORT_REASON,
  ],
] as const)(
  "a partner abort with %s reads as before: the partner stopped the exchange, exit 76",
  async (_case, aborted, partnerReason) => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    driveTermsExchange({
      initiator: async (rotation, nextSecret) => {
        await rotation.store(nextSecret);
        if (aborted === "initiator")
          throw new PeerAbortError(undefined, partnerReason);
        throw new ConnectionError("the partner went away", "transport");
      },
      responder: async (rotation, nextSecret) => {
        rotation.partnerMayHoldNextSecret?.(true);
        await rotation.store(nextSecret);
        if (aborted === "responder")
          throw new PeerAbortError(undefined, partnerReason);
        throw new ConnectionError("the partner went away", "transport");
      },
    });

    const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);

    const reason = (
      results[aborted === "initiator" ? 0 : 1] as PromiseRejectedResult
    ).reason as Error;
    expect(reason).toBeInstanceOf(PeerAbortError);
    expect(reason.message).toMatch(/^Your partner stopped the exchange/);
    expect(exitCodeForError(reason)).toBe(76);
  },
  20_000,
);

test("a failure after the proceed: the initiator, which stored first, names a new invitation if the retry fails, and the responder that stored after it does not", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const dropped = () =>
    new ConnectionError("the exchange directory went away", "transport");
  driveTermsExchange({
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
      throw dropped();
    },
    responder: async (rotation, nextSecret) => {
      rotation.partnerMayHoldNextSecret?.(true);
      await rotation.store(nextSecret);
      throw dropped();
    },
  });

  const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);

  for (const result of results) expect(result.status).toBe("rejected");
  expect(rotationLines().sort()).toEqual([
    "The shared secret was already rotated and saved before this error. " +
      "Retry the exchange with the same key file; if authentication fails " +
      "on retry, ask your partner for a new invitation.",
    "The shared secret was already rotated and saved before this error. " +
      "Your partner saved it too, so retry the exchange with the same key " +
      "file.",
  ]);
}, 20_000);

test("a failure after the proceed that the responder never read: it keeps its marker and names a new invitation if the retry fails, as does the initiator", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const dropped = () =>
    new ConnectionError("the exchange directory went away", "transport");
  driveTermsExchange({
    // The proceed is lost: the initiator stored, and both runs end on the
    // transport.
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
      throw dropped();
    },
    responder: (rotation) => {
      rotation.partnerMayHoldNextSecret?.(true);
      return Promise.reject(dropped());
    },
  });

  const results = await runResponderBThenInitiatorA(keyFileA, keyFileB);

  for (const result of results) expect(result.status).toBe("rejected");
  expect(rotationLines().sort()).toEqual([
    "The shared secret was already rotated and saved before this error. " +
      "Retry the exchange with the same key file; if authentication fails " +
      "on retry, ask your partner for a new invitation.",
    "This side had not saved the next shared secret when this error " +
      "occurred, and your partner may already have saved it. Retry the " +
      "exchange with the existing key file; if authentication fails on " +
      "retry, ask your partner for a new invitation.",
  ]);
  const behind = loadKeyFile(keyFileB);
  expect(behind?.sharedSecret).toBe(TOKEN_A);
  expect(behind?.rotationInFlightSince).toBeDefined();
  expect(loadKeyFile(keyFileA)?.sharedSecret).not.toBe(TOKEN_A);
}, 20_000);

test("a responder whose failure after its value rules out a retry states the token state without prescribing one", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  driveTermsExchange({
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
      throw new ConnectionError(
        "the exchange directory went away",
        "transport",
      );
    },
    // Terms message 3 does not parse.
    responder: (rotation) => {
      rotation.partnerMayHoldNextSecret?.(true);
      return Promise.reject(
        new ConnectionError("the partner's decision did not parse", "protocol"),
      );
    },
  });

  const [, resultB] = await runResponderBThenInitiatorA(keyFileA, keyFileB);

  expect(fixedNextStep((resultB as PromiseRejectedResult).reason)).toBe(
    PARTNER_REFUSED_NEXT_STEP,
  );
  expect(rotationLines().filter((m) => m.includes("had not saved"))).toEqual([
    "This side had not saved the next shared secret when this error " +
      "occurred, and your partner may already have saved it, so the next " +
      "run may need a new invitation from your partner.",
  ]);
}, 20_000);

test("an exclusive rotated save refuses a key file already at the path and leaves it untouched", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  const unrelated = { sharedSecret: TOKEN_B };
  saveKeyFile(keyFileA, unrelated);
  // The default implementation waits for the folder to empty, and the refused
  // side's abort marker can stay in it, unread.
  vi.mocked(runExchange).mockImplementation((async () => ({
    associationTable: [[], []],
    partnerPayload: {},
    matching: STUB_MATCHING,
  })) as never);

  const [resultA] = await Promise.allSettled(
    [keyFileA, keyFileB].map((keyFilePath, index) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: {
          sharedSecret: TOKEN_A,
          keyStore: fileKeyStore(keyFilePath),
          saveKeyFileExclusively: true,
        },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: `test-${index}`,
      }),
    ),
  );
  expect(resultA.status).toBe("rejected");
  expect(
    ((resultA as PromiseRejectedResult).reason as Error).message,
  ).toContain("refusing to overwrite");
  expect(loadKeyFile(keyFileA)).toEqual(unrelated);
}, 20_000);

test("a marker that cannot be written stops the run before the key exchange, the secret unchanged", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  mockState.unmarkableKeyFilePath = keyFileB;

  const [, resultB] = await runResponderBThenInitiatorA(keyFileA, keyFileB, {
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: {
        ...TWO_PARTY_OPTIONS,
        peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
        inactivityTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
      },
    },
  });
  expect(resultB.status).toBe("rejected");
  const thrown = (resultB as PromiseRejectedResult).reason as Error;
  expect(thrown.message).toContain("the key exchange did not start");
  expect(thrown.message).toContain("The shared secret is unchanged");
  expect(loadKeyFile(keyFileB)).toEqual({ sharedSecret: TOKEN_A });
  expect(mockState.keyFileBeforeRotation[keyFileB]).toBeUndefined();
}, 20_000);

test("a marker whose write fails after the rename stops the run before the key exchange, the secret unchanged", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  // The step after the rename differs by platform -- a directory flush on
  // POSIX, none on Windows -- so the failure is raised once the rename into
  // A's key file has landed the marker.
  // The write lands through the key file's real path, which differs from
  // keyFileA where the temp folder is itself reached through a link.
  const realKeyFileA = fs.realpathSync(keyFileA);
  const realRename = fs.renameSync;
  const renameSpy = vi
    .spyOn(fs, "renameSync")
    .mockImplementation((...args: Parameters<typeof fs.renameSync>) => {
      realRename(...args);
      if (path.resolve(String(args[1])) === realKeyFileA)
        throw new Error("EIO: i/o error");
    });
  let results: PromiseSettledResult<unknown>[];
  try {
    // A is the responder, the side that writes a marker.
    results = await runResponderBThenInitiatorA(keyFileB, keyFileA, {
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          ...TWO_PARTY_OPTIONS,
          peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
          inactivityTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
        },
      },
    });
  } finally {
    renameSpy.mockRestore();
  }
  const [, resultA] = results;
  expect(resultA.status).toBe("rejected");
  const thrown = (resultA as PromiseRejectedResult).reason as Error;
  expect(thrown.message).toContain("the key exchange did not start");
  expect(thrown.message).toContain("The shared secret is unchanged");
  const left = loadKeyFile(keyFileA);
  expect(left?.sharedSecret).toBe(TOKEN_A);
  expect(left?.rotationInFlightSince).toBeDefined();
  expect(mockState.keyFileBeforeRotation[keyFileA]).toBeUndefined();
}, 20_000);

test("a key exchange that fails closed removes both markers and leaves both secrets", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_B });

  const results = await Promise.allSettled(
    [
      [keyFileA, TOKEN_A],
      [keyFileB, TOKEN_B],
    ].map(([keyFilePath, sharedSecret], index) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret, keyStore: fileKeyStore(keyFilePath) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: `test-${index}`,
      }),
    ),
  );
  for (const result of results) {
    expect(result.status).toBe("rejected");
    const cause = (result as PromiseRejectedResult).reason as Error;
    expect(
      causeChainSome(
        cause,
        (link) => link instanceof ConnectionError && link.kind === "security",
      ),
    ).toBe(true);
  }
  expect(loadKeyFile(keyFileA)).toEqual({ sharedSecret: TOKEN_A });
  expect(loadKeyFile(keyFileB)).toEqual({ sharedSecret: TOKEN_B });
}, 20_000);

test("a security failure wrapped in a transport failure removes the marker and leaves the secret", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  let started = 0;
  let bothStarted: () => void = () => {};
  const bothInKeyExchange = new Promise<void>((resolve) => {
    bothStarted = resolve;
  });
  vi.mocked(authenticateConnection).mockImplementation(async () => {
    started += 1;
    if (started === 2) bothStarted();
    await bothInKeyExchange;
    throw new ConnectionError("the message send failed", "transport", {
      cause: new ConnectionError(
        "a frame failed its integrity check",
        "security",
      ),
    });
  });

  const results = await Promise.allSettled(
    [keyFileA, keyFileB].map((keyFilePath, index) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: `test-${index}`,
      }),
    ),
  );
  for (const result of results) expect(result.status).toBe("rejected");
  expect(loadKeyFile(keyFileA)).toEqual({ sharedSecret: TOKEN_A });
  expect(loadKeyFile(keyFileB)).toEqual({ sharedSecret: TOKEN_A });
}, 20_000);

test.each([
  {
    ending: "the partner never answers",
    failure: undefined,
  },
  {
    ending: "a refused SFTP host key ends",
    failure: new HostKeyRefusedError("refused key"),
  },
])(
  "a key exchange $ending leaves the marker set",
  async ({ failure }) => {
    const keyFileA = path.join(tmpDir, "a.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    // The partner, the initiator, stops before its key exchange, so this side's
    // marked key exchange ends on the transport, not on a failed-closed
    // handshake.
    const realAuthenticate = vi
      .mocked(authenticateConnection)
      .getMockImplementation()!;
    vi.mocked(authenticateConnection).mockImplementation(
      async (mc, authentication, role, requestEncryption, rotationState) => {
        if (role === "initiator")
          throw new ConnectionError("the partner stopped", "transport");
        if (failure !== undefined) throw failure;
        return realAuthenticate(
          mc,
          authentication,
          role,
          requestEncryption,
          rotationState,
        );
      },
    );
    // The partner's close sweeps its hello; a partner that joined and closed
    // before this side next listed the directory would strand this side in the
    // rendezvous, short of its marker. Hold every close until this side's marker
    // is written, or until twice the budget, past which its rendezvous has ended.
    let backstop: ReturnType<typeof setTimeout> | undefined;
    mockState.teardownGate = Promise.race([
      new Promise<void>((resolve) => {
        mockState.onRotationMarked = (keyFilePath) => {
          if (keyFilePath === keyFileA) resolve();
        };
      }),
      new Promise<void>((resolve) => {
        backstop = setTimeout(resolve, 2 * LONE_PARTY_PEER_BUDGET_MS);
      }),
    ]);

    // A is the responder, the side that writes a marker.
    const [, resultA] = await runResponderBThenInitiatorA(keyFileB, keyFileA, {
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          ...TWO_PARTY_OPTIONS,
          peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
          inactivityTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
        },
      },
    });
    clearTimeout(backstop);
    expect(resultA.status).toBe("rejected");
    const left = loadKeyFile(keyFileA);
    expect(left?.sharedSecret).toBe(TOKEN_A);
    expect(left?.rotationInFlightSince).toBeDefined();
  },
  20_000,
);

test("a token_max_age_days policy stamps expires onto both rotated key files", async () => {
  // The no-policy test above locks in the absent-expiry default; this exercises
  // the other half of the rotation write path -- that auth.tokenMaxAgeDays is
  // threaded through runProtocol into buildRotatedKeyFile and a stamped expiry
  // actually lands on disk. Without this, a regression that dropped the argument
  // would still pass every test.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const outputA = path.join(tmpDir, "out-a.csv");
  const outputB = path.join(tmpDir, "out-b.csv");

  const before = Date.now();
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(keyFileA),
        tokenMaxAgeDays: 30,
      },
      prepared: minimalPrepared,
      output: outputA,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(keyFileB),
        tokenMaxAgeDays: 30,
      },
      prepared: minimalPrepared,
      output: outputB,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);
  const after = Date.now();

  const loadedA = loadKeyFile(keyFileA);
  const loadedB = loadKeyFile(keyFileB);

  // Both rotated tokens hold a stamped expiry of ~now + 30 days, where "now" is
  // the rotation moment somewhere between `before` and `after`.
  expect(loadedA?.expires).toBeDefined();
  expect(loadedB?.expires).toBeDefined();
  const THIRTY_DAYS_MS = 30 * 86_400_000;
  const expiresA = Date.parse(loadedA?.expires ?? "");
  const expiresB = Date.parse(loadedB?.expires ?? "");
  expect(expiresA).toBeGreaterThanOrEqual(before + THIRTY_DAYS_MS);
  expect(expiresA).toBeLessThanOrEqual(after + THIRTY_DAYS_MS);
  expect(expiresB).toBeGreaterThanOrEqual(before + THIRTY_DAYS_MS);
  expect(expiresB).toBeLessThanOrEqual(after + THIRTY_DAYS_MS);
}, 20_000);

test("a run that registers its relay key records the registration as pending in the rotation write", async () => {
  // The pending record is written by the same write that stores the rotated
  // secret, so no moment exists at which the key file holds the rotated secret
  // without it; the post-exchange hook already sees it on disk.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  let seenAtOutputComplete: unknown;

  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(keyFileA),
        onRotatedSecretStoring: () => {},
      },
      prepared: minimalPrepared,
      output: path.join(tmpDir, "out-a.csv"),
      verbosity: -1,
      loggerName: "test-a",
      fileSyncRuntime: {
        onOutputComplete: () => {
          seenAtOutputComplete = loadKeyFile(keyFileA);
          return { persisted: true };
        },
      },
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
      prepared: minimalPrepared,
      output: path.join(tmpDir, "out-b.csv"),
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  const rotatedA = loadKeyFile(keyFileA);
  expect(rotatedA?.sharedSecret).not.toBe(TOKEN_A);
  expect(rotatedA?.relayRegistrationPendingSince).toBeDefined();
  expect(seenAtOutputComplete).toEqual(rotatedA);
  expect(loadKeyFile(keyFileB)?.relayRegistrationPendingSince).toBeUndefined();
}, 20_000);

test.each([
  ["succeeds", false],
  ["fails after its rename", true],
])(
  "the rotated secret is reported before its save, when the save %s",
  async (_outcome, saveFails) => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    // The default implementation waits for the folder to empty, and the failed
    // side's abort marker can stay in it, unread.
    vi.mocked(runExchange).mockImplementation((async () => ({
      associationTable: [[], []],
      partnerPayload: {},
      matching: STUB_MATCHING,
    })) as never);
    const reports: Array<{ secret: string; storedThen: string | undefined }> =
      [];
    const realKeyFileA = fs.realpathSync(keyFileA);
    const realRename = fs.renameSync;
    const renameSpy = vi
      .spyOn(fs, "renameSync")
      .mockImplementation((...args: Parameters<typeof fs.renameSync>) => {
        realRename(...args);
        if (
          saveFails &&
          reports.length > 0 &&
          path.resolve(String(args[1])) === realKeyFileA
        )
          throw new Error("EIO: i/o error");
      });
    const party = (
      name: string,
      keyFilePath: string,
      onRotatedSecretStoring?: (secret: string) => void,
    ) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: {
          sharedSecret: TOKEN_A,
          keyStore: fileKeyStore(keyFilePath),
          onRotatedSecretStoring,
        },
        prepared: minimalPrepared,
        output: path.join(tmpDir, `out-${name}.csv`),
        verbosity: -1,
        loggerName: `test-${name}`,
      });

    let resultA: PromiseSettledResult<unknown>;
    try {
      [resultA] = await Promise.allSettled([
        party("a", keyFileA, (secret) => {
          reports.push({
            secret,
            storedThen: loadKeyFile(keyFileA)?.sharedSecret,
          });
        }),
        party("b", keyFileB),
      ]);
    } finally {
      renameSpy.mockRestore();
    }

    expect(resultA.status).toBe(saveFails ? "rejected" : "fulfilled");
    const stored = loadKeyFile(keyFileA)?.sharedSecret;
    expect(stored).not.toBe(TOKEN_A);
    expect(reports).toEqual([{ secret: stored, storedThen: TOKEN_A }]);
  },
  20_000,
);

test("a run that fails before its key exchange reports no rotated secret", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  const onRotatedSecretStoring = vi.fn();
  await expect(
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: {
          ...TWO_PARTY_OPTIONS,
          peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
        },
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(keyFileA),
        onRotatedSecretStoring,
      },
      prepared: minimalPrepared,
      output: path.join(tmpDir, "out-a.csv"),
      verbosity: -1,
      loggerName: "test-a",
    }),
  ).rejects.toThrow();
  expect(onRotatedSecretStoring).not.toHaveBeenCalled();
}, 20_000);

// --- The abort frame on a run with no armed marker -----------------------------

test(
  "a local fault past the terms exchange on an unauthenticated run sends the partner the abort frame",
  { timeout: 20_000 },
  async () => {
    const frames: Array<unknown> = [];
    vi.mocked(runExchange).mockImplementation((async (
      conn: { receive: () => Promise<unknown> },
      role: unknown,
      _prepared: unknown,
      options: {
        onProtocolConfirmed: (
          terms: { identity: string },
          resolvedRole: string,
          shape: unknown,
        ) => void;
      },
    ) => {
      await awaitBothArmed();
      if (role === "initiator") {
        options.onProtocolConfirmed({ identity: "p" }, "sender", {
          deduplicate: { local: false, partner: false },
          cardinality: "one-to-one",
        });
        throw new ConnectionError("simulated local fault", "transport");
      }
      frames.push(await conn.receive());
      throw new PeerAbortError(undefined, LOCAL_FAULT_ABORT_REASON);
    }) as never);

    const party = (name: string) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: {
            pollIntervalMs: 1,
            peerTimeoutMs: 2_000,
            inactivityTimeoutMs: 2_000,
          },
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: name,
      }) as unknown as Promise<unknown>;
    await Promise.allSettled([party("test-a"), party("test-b")]);
    expect(frames).toEqual([
      { decision: "abort", abortReasons: [LOCAL_FAULT_ABORT_REASON] },
    ]);
  },
);

const PARTNER_NOT_TOLD =
  "your partner's run may not know that this run stopped, and can go on " +
  "waiting. Tell your partner to stop that run before either of you runs " +
  "the exchange again.";

const partnerNotToldWarnings = (): string[] =>
  mockState.warnings.filter((line) => line.includes(PARTNER_NOT_TOLD));

/** The messages in the exchange folder, without its control files. */
const messagesInFolder = (): string[] =>
  fs
    .readdirSync(dropDir)
    .filter(
      (name) =>
        /-\d+\.json$/.test(name) && !/-(hello|joining|abort)-\d+/.test(name),
    );

test(
  "a signal on an unauthenticated run sends nothing more, though the partner then takes the message a send was waiting on",
  { timeout: 20_000 },
  async () => {
    const output = path.join(tmpDir, "out");
    let waitingSend: Promise<void> | undefined;
    vi.mocked(runExchange).mockImplementation((async (
      conn: { send: (message: unknown) => Promise<void> },
      _role: unknown,
      _prepared: unknown,
      options: {
        onProtocolConfirmed: (
          terms: { identity: string },
          resolvedRole: string,
          shape: unknown,
        ) => void;
      },
    ) => {
      options.onProtocolConfirmed({ identity: "p" }, "sender", {
        deduplicate: { local: false, partner: false },
        cardinality: "one-to-one",
      });
      await conn.send({ message: "first" });
      waitingSend = conn.send({ message: "the second, of another length" });
      await waitingSend;
      return {
        associationTable: [[], []],
        partnerPayload: {},
        matching: STUB_MATCHING,
      };
    }) as never);

    const exitSpy = recordProcessExit();
    const stopped = runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        // Bounds the close of a run that did send a later message.
        options: { ...TWO_PARTY_OPTIONS, inactivityTimeoutMs: 5_000 },
      },
      auth: null,
      prepared: minimalPrepared,
      output,
      verbosity: -1,
      loggerName: "test-a",
    });
    // Its poller never starts, so it takes a message only as the test deletes
    // one.
    const partner = new FileSyncConnection(new LocalFSClient(), {
      verbose: -1,
      pollingFrequency: 1,
    });
    try {
      await waitForFirstPartyHello(dropDir);
      await partner.open({ channel: "filedrop", path: dropDir });
      await partner.synchronize({ selectVersions: true });
      await vi.waitFor(() => expect(waitingSend).toBeDefined(), {
        timeout: 5_000,
      });
      const [first, ...others] = messagesInFolder();
      expect(others).toEqual([]);

      process.emit("SIGINT");
      // The stop ends the waiting send; the bound is for a run that leaves it.
      await Promise.race([
        waitingSend?.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 1_000)),
      ]);
      fs.unlinkSync(path.join(dropDir, first));

      const later = new Set<string>();
      await vi.waitFor(
        () => {
          for (const name of messagesInFolder()) later.add(name);
          expect(exitSpy).toHaveBeenCalled();
        },
        { timeout: 10_000, interval: 1 },
      );
      expect({
        laterMessages: [...later],
        results: fs.readdirSync(output),
        exits: exitSpy.mock.calls,
      }).toEqual({ laterMessages: [], results: [], exits: [[130]] });
      expect(partnerNotToldWarnings()).toHaveLength(1);
    } finally {
      await partner.close().catch(() => {});
      await Promise.allSettled([stopped]);
      exitSpy.mockRestore();
    }
  },
);

test.each([
  { send: "waits on the partner", partnerTakesFirst: false, warnings: 1 },
  { send: "has finished", partnerTakesFirst: true, warnings: 0 },
])(
  "a signal on an unauthenticated run whose abort frame send $send warns $warnings time(s)",
  { timeout: 20_000 },
  async ({ partnerTakesFirst, warnings }) => {
    let sendingAbort = false;
    let abortSent = false;
    vi.mocked(runExchange).mockImplementation((async (
      conn: MessageConnection,
    ) => {
      await conn.send({ message: "first" });
      sendingAbort = true;
      await sendAbort(conn, [LOCAL_FAULT_ABORT_REASON]);
      abortSent = true;
      // Parked, so the signal finds the run going.
      return conn.receive();
    }) as never);
    const sendSpy = vi.spyOn(FileSyncConnection.prototype, "send");

    const exitSpy = recordProcessExit();
    const stopped = runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        // Bounds the drain of a frame the partner does not take.
        options: { ...TWO_PARTY_OPTIONS, inactivityTimeoutMs: 5_000 },
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    });
    // Its poller never starts, so it takes a message only as the test deletes
    // one.
    const partner = new FileSyncConnection(new LocalFSClient(), {
      verbose: -1,
      pollingFrequency: 1,
    });
    try {
      await waitForFirstPartyHello(dropDir);
      await partner.open({ channel: "filedrop", path: dropDir });
      await partner.synchronize({ selectVersions: true });
      await vi.waitFor(() => expect(sendingAbort).toBe(true), {
        timeout: 5_000,
      });
      // The first message, then the abort frame.
      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(2));
      const [first, ...others] = messagesInFolder();
      expect(others).toEqual([]);
      if (partnerTakesFirst) {
        fs.unlinkSync(path.join(dropDir, first));
        await vi.waitFor(() => expect(abortSent).toBe(true), {
          timeout: 5_000,
        });
        for (const sent of messagesInFolder())
          fs.unlinkSync(path.join(dropDir, sent));
      }

      process.emit("SIGINT");
      if (!partnerTakesFirst) {
        // The stop ends the waiting send; taking the first message then ends
        // the close's wait for it.
        await Promise.resolve(sendSpy.mock.results[1].value).catch(() => {});
        fs.unlinkSync(path.join(dropDir, first));
      }
      await awaitSignalExits(exitSpy, 130, 1);
      expect(messagesInFolder()).toEqual([]);
      expect(partnerNotToldWarnings()).toHaveLength(warnings);
    } finally {
      await partner.close().catch(() => {});
      await Promise.allSettled([stopped]);
      sendSpy.mockRestore();
      exitSpy.mockRestore();
    }
  },
);

test("a signal before any partner has started says nothing of a partner's run", async () => {
  const exitSpy = recordProcessExit();
  const stopped = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  try {
    await waitForFirstPartyHello(dropDir);
    process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 1);
    expect(partnerNotToldWarnings()).toEqual([]);
  } finally {
    await Promise.allSettled([stopped]);
    exitSpy.mockRestore();
  }
});

/**
 * Run `exchange` as the exchange of one unauthenticated party, against a partner
 * that meets it and takes a message only as the test deletes one, its poller
 * never being started.
 */
async function runAgainstIdlePartner(
  exchange: (
    conn: MessageConnection,
    options: {
      onProtocolConfirmed: (
        terms: { identity: string },
        resolvedRole: string,
        shape: unknown,
      ) => void;
    },
  ) => Promise<unknown>,
) {
  vi.mocked(runExchange).mockImplementation((async (
    conn: MessageConnection,
    _role: unknown,
    _prepared: unknown,
    options: Parameters<typeof exchange>[1],
  ) => exchange(conn, options)) as never);
  const exitSpy = recordProcessExit();
  const stopped = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      // Bounds the wait at the close for the partner to take the last message.
      options: { ...TWO_PARTY_OPTIONS, inactivityTimeoutMs: 5_000 },
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  // A failed run rejects before the test awaits it.
  stopped.catch(() => {});
  const partner = new FileSyncConnection(new LocalFSClient(), {
    verbose: -1,
    pollingFrequency: 1,
  });
  await waitForFirstPartyHello(dropDir);
  await partner.open({ channel: "filedrop", path: dropDir });
  await partner.synchronize({ selectVersions: true });
  return { exitSpy, stopped, partner };
}

test.each([
  { ends: "is still running", signals: 1, warnings: 1 },
  { ends: "is still running", signals: 2, warnings: 1 },
  { ends: "has failed", signals: 1, warnings: 1 },
  { ends: "has completed", signals: 1, warnings: 0 },
  { ends: "was stopped by the partner", signals: 1, warnings: 0 },
])(
  "an unauthenticated run that $ends, its close waiting on the partner, warns $warnings time(s) at once on $signals signal(s)",
  { timeout: 20_000 },
  async ({ ends, signals, warnings }) => {
    let sent = false;
    const { exitSpy, stopped, partner } = await runAgainstIdlePartner(
      async (conn) => {
        await conn.send({ message: "first" });
        sent = true;
        if (ends === "has failed")
          throw new ConnectionError("simulated transport fault", "transport");
        if (ends === "was stopped by the partner") throw new PeerAbortError();
        if (ends === "has completed")
          return {
            associationTable: [[], []],
            partnerPayload: {},
            matching: STUB_MATCHING,
          };
        return conn.receive();
      },
    );
    try {
      await vi.waitFor(() => expect(sent).toBe(true), { timeout: 5_000 });
      if (ends !== "is still running")
        await vi.waitFor(
          () => expect(mockState.infos).toContain("closing connection"),
          { timeout: 5_000 },
        );
      const [first] = messagesInFolder();

      for (let sending = 0; sending < signals; sending++)
        process.emit("SIGINT");
      expect(partnerNotToldWarnings()).toHaveLength(warnings);
      // The first signal waits for the close; a second ends the process.
      expect(exitSpy).toHaveBeenCalledTimes(signals - 1);

      fs.unlinkSync(path.join(dropDir, first));
      await awaitSignalExits(exitSpy, 130, signals);
      expect(partnerNotToldWarnings()).toHaveLength(warnings);
    } finally {
      await partner.close().catch(() => {});
      await Promise.allSettled([stopped]);
      exitSpy.mockRestore();
    }
  },
);

/** The error a party gets where its partner aborts the terms exchange, over a
 * difference in the terms or for another reason. */
async function partnerTermsAbort(abortReasons: string[]): Promise<unknown> {
  const [own, partner] = createMessagePipe();
  const { linkageTerms } = minimalPrepared;
  const failed = exchangeTerms(own, "initiator", linkageTerms, 1).then(
    () => {
      throw new Error("the terms exchange completed");
    },
    (error: unknown) => error,
  );
  await partner.receive();
  await partner.send({
    linkageTerms,
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons,
  });
  return failed;
}

test.each([
  {
    ends: "fails before the terms exchange agreed",
    warnings: 1,
    exchange: async () => {
      throw new ConnectionError("simulated transport fault", "transport");
    },
  },
  {
    ends: "fails once it has sent an abort frame",
    warnings: 0,
    exchange: async (conn: MessageConnection) => {
      await sendAbort(conn, [LOCAL_FAULT_ABORT_REASON]);
      throw new ProtocolRefusalError("the terms differ");
    },
  },
  {
    ends: "ends on its partner's abort frame",
    warnings: 0,
    exchange: async () => {
      throw new PeerAbortError();
    },
  },
  ...[["an unlisted reason"], [TERMS_CHANGE_NOT_ACCEPTED_REASON]].map(
    (reasons) => ({
      ends: `ends on its partner's abort of the terms exchange (${reasons[0]})`,
      warnings: 0,
      exchange: async () => {
        throw await partnerTermsAbort(reasons);
      },
    }),
  ),
])(
  "an unauthenticated run that $ends warns $warnings time(s) of its partner's run",
  { timeout: 20_000 },
  async ({ exchange, warnings }) => {
    const { exitSpy, stopped, partner } = await runAgainstIdlePartner(exchange);
    // Takes each message, so the close does not wait for the partner.
    const taking = setInterval(() => {
      for (const name of messagesInFolder())
        fs.rmSync(path.join(dropDir, name), { force: true });
    }, 5);
    try {
      await expect(stopped).rejects.toThrow();
      expect(partnerNotToldWarnings()).toHaveLength(warnings);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      clearInterval(taking);
      await partner.close().catch(() => {});
      exitSpy.mockRestore();
    }
  },
);

test.each([
  { write: "is refused", hangs: false },
  { write: "never finishes", hangs: true },
])(
  "an unauthenticated run that fails past the terms exchange and whose abort frame write $write warns once",
  { timeout: 40_000 },
  async ({ hangs }) => {
    let failing = false;
    const realPut = LocalFSClient.prototype.put;
    const putSpy = vi
      .spyOn(LocalFSClient.prototype, "put")
      .mockImplementation(function (this: LocalFSClient, ...args) {
        if (!failing) return realPut.apply(this, args);
        return hangs
          ? new Promise<never>(() => {})
          : Promise.reject(new Error("the folder is gone"));
      });
    const { exitSpy, stopped, partner } = await runAgainstIdlePartner(
      async (_conn, options) => {
        options.onProtocolConfirmed({ identity: "p" }, "sender", {
          deduplicate: { local: false, partner: false },
          cardinality: "one-to-one",
        });
        failing = true;
        throw new ConnectionError("simulated local fault", "transport");
      },
    );
    try {
      await expect(stopped).rejects.toThrow("simulated local fault");
      expect(partnerNotToldWarnings()).toHaveLength(1);
    } finally {
      putSpy.mockRestore();
      await partner.close().catch(() => {});
      exitSpy.mockRestore();
    }
  },
);

test.each([
  { write: "then fails", warnings: 1 },
  { write: "then finishes", warnings: 0 },
  { write: "is under way at a second signal", warnings: 1 },
  { write: "is under way as the process ends", warnings: 1 },
])(
  "a signal during an abort frame write that $write warns $warnings time(s)",
  { timeout: 20_000 },
  async ({ write, warnings }) => {
    const gate = () => {
      let release!: () => void;
      let fail!: (error: Error) => void;
      const released = new Promise<void>((resolve, reject) => {
        release = resolve;
        fail = reject;
      });
      released.catch(() => {});
      return { release, fail, released };
    };
    const frameRename = gate();
    const closeEnd = gate();
    let sendingAbort = false;
    let renameHeld = false;
    const realRename = LocalFSClient.prototype.rename;
    const realEnd = LocalFSClient.prototype.end;
    const renameSpy = vi
      .spyOn(LocalFSClient.prototype, "rename")
      .mockImplementation(async function (this: LocalFSClient, ...args) {
        if (sendingAbort && !renameHeld) {
          renameHeld = true;
          await frameRename.released;
        }
        return realRename.apply(this, args);
      });
    // Holds the close open, so the process does not end before the test says.
    const endSpy = vi
      .spyOn(LocalFSClient.prototype, "end")
      .mockImplementation(async function (this: LocalFSClient) {
        await closeEnd.released;
        return realEnd.apply(this);
      });
    const sendSpy = vi.spyOn(FileSyncConnection.prototype, "send");
    const { exitSpy, stopped, partner } = await runAgainstIdlePartner(
      async (conn) => {
        sendingAbort = true;
        await sendAbort(conn, [LOCAL_FAULT_ABORT_REASON]);
        return conn.receive();
      },
    );
    const warnedAtExit: number[] = [];
    exitSpy.mockImplementation((() => {
      warnedAtExit.push(partnerNotToldWarnings().length);
    }) as never);
    let signals = 1;
    try {
      await vi.waitFor(() => expect(renameHeld).toBe(true), { timeout: 5_000 });

      process.emit("SIGINT");
      expect(partnerNotToldWarnings()).toEqual([]);
      if (write === "then fails") {
        frameRename.fail(new Error("the folder is gone"));
        await vi.waitFor(() =>
          expect(partnerNotToldWarnings()).toHaveLength(1),
        );
        expect(exitSpy).not.toHaveBeenCalled();
      } else if (write === "then finishes") {
        frameRename.release();
        await sendSpy.mock.results[0].value;
      } else if (write === "is under way at a second signal") {
        signals = 2;
        process.emit("SIGINT");
        await awaitSignalExits(exitSpy, 130, 1);
        expect(warnedAtExit).toEqual([1]);
      }
      closeEnd.release();
      await awaitSignalExits(exitSpy, 130, signals);
      expect(warnedAtExit).toEqual(Array(signals).fill(warnings));
      expect(partnerNotToldWarnings()).toHaveLength(warnings);
    } finally {
      frameRename.release();
      closeEnd.release();
      await partner.close().catch(() => {});
      await Promise.allSettled([stopped]);
      for (const spy of [renameSpy, endSpy, sendSpy, exitSpy])
        spy.mockRestore();
    }
  },
);

// --- Abort-marker echo suppression via runProtocol ---------------------------
//
// These pin the orchestrator-side gate that DECIDES whether to write an abort
// marker, tellPartnerRunEnded in runProtocol; the library test
// (fileSyncAbortMarker.test.ts) exercises the connection's seal-vs-write
// machinery directly, so nothing else drives this gate. Both tests run a REAL
// two-party handshake to the armed state, then inject the fault by throwing
// from runExchange, keyed on the rendezvous-assigned role so a barrier can
// hold both parties past the handshake before either fails.

// BOTH_ARMED_HANG_BACKSTOP_MS bounds a party that never arrives, not how long
// the other party's rendezvous may take. The two start together and meet
// within milliseconds, but a loaded machine can stretch the second party's
// rendezvous past a bound sized near that: the party already through then
// gives up, tears down, and strands the one still arriving, failing the run
// for scheduling rather than for what the test injected.
const BOTH_ARMED_HANG_BACKSTOP_MS = 15_000;

// Holds the calling party inside the mocked runExchange until BOTH parties have
// arrived (both are armed and past the handshake), bounded so a lone arrival does
// not hang. See mockState.runExchangeEntries.
async function awaitBothArmed(): Promise<void> {
  mockState.runExchangeEntries++;
  const deadline = Date.now() + BOTH_ARMED_HANG_BACKSTOP_MS;
  while (mockState.runExchangeEntries < 2 && Date.now() < deadline)
    await new Promise<void>((r) => setTimeout(r, 1));
}

function runAbortParty(
  keyFilePath: string,
  name: string,
  fileSyncRuntime?: RunProtocolOptions["fileSyncRuntime"],
): Promise<unknown> {
  return runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      // Bound peerTimeoutMs: when a party fails it tears down without consuming
      // a trailing handshake frame the peer may have left, so the peer's
      // teardown drain would otherwise wait the full default peerTimeoutMs. The
      // bound is a safety check for that drain, not a budget for the rendezvous
      // and handshake it also bounds, so it must stay well above the happy-path
      // cost of both to avoid failing on scheduling alone.
      options: {
        pollIntervalMs: 1,
        peerTimeoutMs: 2_000,
        inactivityTimeoutMs: 2_000,
      },
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: name,
    fileSyncRuntime,
  }) as unknown as Promise<unknown>;
}

/** The key exchange's abort, as a message in the folder holds it. */
const KEY_EXCHANGE_ABORT = '"kexMsg":"abort"';

/** Two runs over the exchange folder, each from its own secret and history. */
async function runKeyExchangePair(
  parties: ReadonlyArray<{ sharedSecret: string; retired?: string }>,
) {
  return Promise.allSettled(
    parties.map(async ({ sharedSecret, retired }, index) => {
      const keyFile = path.join(tmpDir, `${index}.key`);
      const rotationHistory =
        retired === undefined
          ? []
          : [{ verifier: await deriveHistoryVerifier(retired) }];
      saveKeyFile(keyFile, { sharedSecret, rotationHistory });
      return runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: {
            pollIntervalMs: 1,
            peerTimeoutMs: 2_000,
            inactivityTimeoutMs: 2_000,
          },
        },
        auth: {
          sharedSecret,
          rotationHistory,
          keyStore: fileKeyStore(keyFile),
        },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: `test-${index}`,
      });
    }),
  );
}

test.each([
  {
    refusal: "a shared secret that does not match",
    parties: [{ sharedSecret: TOKEN_A }, { sharedSecret: TOKEN_B }],
    narrowed: false,
    raised: [AuthenticationError, AuthenticationError],
  },
  {
    refusal: "no version in common",
    parties: [{ sharedSecret: TOKEN_A }, { sharedSecret: TOKEN_A }],
    narrowed: true,
    raised: [PartnerProtocolRefusalError, PartnerProtocolRefusalError],
  },
  {
    refusal: "an older copy",
    parties: [
      { sharedSecret: TOKEN_B, retired: TOKEN_A },
      { sharedSecret: TOKEN_A },
    ],
    narrowed: false,
    raised: [PartnerCopyBehindError, LocalCopyBehindError],
  },
])(
  "two runs whose key exchange ends on $refusal do not warn of the partner's run",
  { timeout: 30_000 },
  async ({ parties, narrowed, raised }) => {
    if (narrowed) {
      const { authenticateConnection: actual } = await vi.importActual<
        typeof import("@alcove/session/auth")
      >("@alcove/session/auth");
      vi.mocked(authenticateConnection).mockImplementationOnce(
        (conn, auth, role, encrypt, state) =>
          actual(conn, auth, role, encrypt, state, {
            ...supportedVersions(),
            protocol: [999],
          }),
      );
    }
    const results = await runKeyExchangePair(parties);
    results.forEach((result, index) => {
      expect(result.status).toBe("rejected");
      expect((result as PromiseRejectedResult).reason).toBeInstanceOf(
        raised[index],
      );
    });
    expect(partnerNotToldWarnings()).toEqual([]);
  },
);

test(
  "a run whose abort of the key exchange cannot be written warns of the partner's run, as its partner does",
  { timeout: 30_000 },
  async () => {
    const realPut = LocalFSClient.prototype.put;
    let refused = 0;
    const putSpy = vi
      .spyOn(LocalFSClient.prototype, "put")
      .mockImplementation(function (this: LocalFSClient, ...args) {
        if (!String(args[0]).includes(KEY_EXCHANGE_ABORT))
          return realPut.apply(this, args);
        refused++;
        return Promise.reject(new Error("the folder is gone"));
      });
    try {
      const results = await runKeyExchangePair([
        { sharedSecret: TOKEN_A },
        { sharedSecret: TOKEN_B },
      ]);
      expect(results.map(({ status }) => status)).toEqual([
        "rejected",
        "rejected",
      ]);
      expect(refused).toBeGreaterThan(0);
      expect(partnerNotToldWarnings()).toHaveLength(2);
    } finally {
      putSpy.mockRestore();
    }
  },
);

/** What the abort marker holds, as the client is given it to write. */
const isAbortMarkerBody = (body: unknown): boolean =>
  /^\{"version":1,"token":"/.test(String(body));

/** One party's part in an exchange its run ends in. */
type EndingExchange = (
  conn: MessageConnection,
  role: HandshakeRole,
) => Promise<unknown>;

const refusedTerms: EndingExchange = (conn, role) =>
  exchangeTerms(
    conn,
    role,
    {
      ...minimalPrepared.linkageTerms,
      linkageStrategy: role === "initiator" ? "cascade" : "single-pass",
    },
    1,
  );

const refusedAfterTerms: EndingExchange = async (conn, role) => {
  if (role === "responder")
    return receiveAfterTerms(conn, { parse: (frame: unknown) => frame });
  await sendAbort(conn, [PSI_SET_REFUSED_ABORT_REASON]);
  throw new ConnectionError("simulated refusal", "protocol");
};

describe.each([
  { run: "a run with a shared secret", configured: true },
  { run: "a quick exchange", configured: false },
])("$run whose abort marker cannot be written", ({ configured }) => {
  test.each([
    { abort: "of the terms exchange", exchange: refusedTerms },
    { abort: "past the terms exchange", exchange: refusedAfterTerms },
  ])(
    "warns of the partner's run only where its abort $abort is not written either",
    { timeout: 60_000 },
    async ({ exchange }) => {
      const realPut = LocalFSClient.prototype.put;
      let messagesRefused = false;
      const putSpy = vi
        .spyOn(LocalFSClient.prototype, "put")
        .mockImplementation(function (this: LocalFSClient, ...args) {
          return messagesRefused || isAbortMarkerBody(args[0])
            ? Promise.reject(new Error("the folder is gone"))
            : realPut.apply(this, args);
        });
      const bothRuns = async (refuseMessages: boolean) => {
        fs.rmSync(dropDir, { recursive: true, force: true });
        fs.mkdirSync(dropDir);
        mockState.warnings.length = 0;
        mockState.runExchangeEntries = 0;
        messagesRefused = false;
        vi.mocked(runExchange).mockImplementation((async (
          conn: MessageConnection,
          role: HandshakeRole,
        ) => {
          await awaitBothArmed();
          const refusing = connectionLayer(conn, {
            send: (frame: unknown) => {
              messagesRefused ||= refuseMessages && isPartnerAbortFrame(frame);
              return conn.send(frame);
            },
          });
          return exchange(refusing, role);
        }) as never);
        const results = await Promise.allSettled(
          ["a", "b"].map((party) => {
            const keyFile = path.join(tmpDir, `${party}.key`);
            saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
            return runProtocol({
              connection: {
                channel: "filedrop",
                path: dropDir,
                options: {
                  pollIntervalMs: 1,
                  peerTimeoutMs: 2_000,
                  inactivityTimeoutMs: 2_000,
                },
              },
              auth: configured
                ? { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFile) }
                : null,
              prepared: minimalPrepared,
              output: undefined,
              verbosity: -1,
              loggerName: `test-${party}`,
            });
          }),
        );
        expect(results.map(({ status }) => status)).toEqual([
          "rejected",
          "rejected",
        ]);
        expect(abortMarkersLeft()).toEqual([]);
        return partnerNotToldWarnings().length;
      };
      try {
        expect(await bothRuns(false)).toBe(0);
        expect(await bothRuns(true)).toBe(2);
      } finally {
        putSpy.mockRestore();
      }
    },
  );
});

test(
  "two runs that refuse each other as they meet do not warn of the partner's run",
  { timeout: 30_000 },
  async () => {
    const results = await Promise.allSettled(
      [{ retainFiles: true, timestampInFilename: true }, {}].map(
        (options, index) =>
          runProtocol({
            connection: {
              channel: "filedrop",
              path: dropDir,
              options: {
                pollIntervalMs: 1,
                peerTimeoutMs: 2_000,
                inactivityTimeoutMs: 2_000,
                locklessRendezvous: true,
                ...options,
              },
            },
            auth: null,
            prepared: minimalPrepared,
            output: undefined,
            verbosity: -1,
            loggerName: `test-${index}`,
          }),
      ),
    );
    for (const result of results)
      expect(
        failureCauseOf((result as PromiseRejectedResult).reason)?.kind,
      ).toBe("file-handling-mismatch");
    expect(partnerNotToldWarnings()).toEqual([]);
  },
);

const abortMarkersLeft = (): string[] =>
  fs.readdirSync(dropDir).filter((f) => /-abort-\d+\.json$/.test(f));

/** Interrupt two parties parked in their exchange, `signals` times, with
 * `atSignal` run just before, and return how long both took to end. An exchange
 * still parked then fails with `lateFailure`. */
async function interruptArmedPair(
  atSignal: (
    exitSpy: ReturnType<typeof recordProcessExit>,
    failExchanges: (failure: Error) => void,
  ) => void,
  signals = 1,
  lateFailure = new Error("test cleanup"),
): Promise<number> {
  const exitSpy = recordProcessExit();
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const pending: Array<(err: Error) => void> = [];
  vi.mocked(runExchange).mockImplementation(
    (() =>
      new Promise<never>((_, reject) => {
        pending.push(reject);
      })) as never,
  );
  const parties = [
    runAbortParty(keyFileA, "test-a"),
    runAbortParty(keyFileB, "test-b"),
  ];
  try {
    await vi.waitFor(() => expect(pending).toHaveLength(2), {
      timeout: BOTH_ARMED_HANG_BACKSTOP_MS,
    });
    atSignal(exitSpy, (failure) => {
      for (const reject of pending) reject(failure);
    });
    const at = Date.now();
    for (let sending = 0; sending < signals; sending++) process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 2 * signals);
    return Date.now() - at;
  } finally {
    exitSpy.mockRestore();
    for (const reject of pending) reject(lateFailure);
    await Promise.allSettled(parties);
  }
}

test(
  "a signal during the exchange writes an abort marker on each side",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    await interruptArmedPair(() => {});
    expect(abortMarkersLeft()).toHaveLength(2);
    expect(partnerNotToldWarnings()).toEqual([]);
  },
);

test(
  "a second signal warns of the partner before the process ends while the abort marker is being written",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 10_000 },
  async () => {
    const putSpy = vi.spyOn(LocalFSClient.prototype, "put");
    const atExit: { warnings: number; writesGivenUp: number }[] = [];
    try {
      await interruptArmedPair((exitSpy) => {
        putSpy.mockImplementation(() => new Promise<never>(() => {}));
        exitSpy.mockImplementation((() => {
          atExit.push({
            warnings: partnerNotToldWarnings().length,
            writesGivenUp: mockState.debugs.filter((line) =>
              line.includes("could not tell the partner"),
            ).length,
          });
        }) as never);
      }, 2);
    } finally {
      putSpy.mockRestore();
    }
    // The second signal's exits, then the first's.
    expect(atExit[1]).toEqual({ warnings: 2, writesGivenUp: 0 });
    expect(partnerNotToldWarnings()).toHaveLength(2);
  },
);

test(
  "a signal ends a waiting send while the abort marker is written, though the partner then takes the earlier message",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    const heldUntil = () => {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      return { release, released };
    };
    const partnerRead = heldUntil();
    const markerWrite = heldUntil();
    let markerWrites = 0;
    let first: string | undefined;
    let waiting = false;
    const realGet = LocalFSClient.prototype.get;
    const realPut = LocalFSClient.prototype.put;
    // The partner does not read the first message before the signal.
    const getSpy = vi
      .spyOn(LocalFSClient.prototype, "get")
      .mockImplementation(async function (this: LocalFSClient, ...args) {
        if (mockState.runExchangeEntries === 2) await partnerRead.released;
        return realGet.apply(this, args);
      });
    const putSpy = vi
      .spyOn(LocalFSClient.prototype, "put")
      .mockImplementation(async function (this: LocalFSClient, ...args) {
        // The marker is one Buffer; a message is a header and payload list.
        if (waiting && Buffer.isBuffer(args[0])) {
          markerWrites++;
          await markerWrite.released;
        }
        return realPut.apply(this, args);
      });
    // The connection's own sends, which go on beneath the bridge's rejection.
    const sendSpy = vi.spyOn(FileSyncConnection.prototype, "send");
    vi.mocked(runExchange).mockImplementation((async (
      conn: {
        send: (message: unknown) => Promise<void>;
        receive: () => unknown;
      },
      role: unknown,
    ) => {
      await awaitBothArmed();
      if (role !== "initiator") return conn.receive();
      await conn.send(new Uint8Array(8));
      [first] = messagesInFolder();
      const second = conn.send(new Uint8Array(64));
      waiting = true;
      return second;
    }) as never);

    const exitSpy = recordProcessExit();
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    const parties = [
      runAbortParty(keyFileA, "test-a"),
      runAbortParty(keyFileB, "test-b"),
    ];
    try {
      await vi.waitFor(() => expect(waiting).toBe(true), {
        timeout: BOTH_ARMED_HANG_BACKSTOP_MS,
      });
      // Encryption is asynchronous, so the second send is under way only once
      // its longer frame has reached the connection.
      await vi.waitFor(() =>
        expect(
          sendSpy.mock.calls.filter(
            ([data]) => data instanceof Uint8Array && data.length > 64,
          ),
        ).toHaveLength(1),
      );
      process.emit("SIGINT");
      await vi.waitFor(() => expect(markerWrites).toBe(2));
      fs.unlinkSync(path.join(dropDir, first!));
      partnerRead.release();

      await Promise.allSettled(sendSpy.mock.results.map((sent) => sent.value));
      expect(messagesInFolder()).toEqual([]);

      markerWrite.release();
      await awaitSignalExits(exitSpy, 130, 2);
      expect(messagesInFolder()).toEqual([]);
      expect(abortMarkersLeft()).toHaveLength(2);
    } finally {
      partnerRead.release();
      markerWrite.release();
      await Promise.allSettled(parties);
      await awaitSignalExits(exitSpy, 130, 2).catch(() => {});
      for (const spy of [getSpy, putSpy, sendSpy, exitSpy]) spy.mockRestore();
    }
  },
);

test.each([
  { markerWrite: "succeeds", refused: false, warnings: 0 },
  { markerWrite: "fails", refused: true, warnings: 2 },
])(
  "two runs that fail with the abort marker armed, whose write $markerWrite, warn $warnings time(s) of the partner's run",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async ({ refused, warnings }) => {
    const keyFiles = ["a", "b"].map((party) => {
      const keyFile = path.join(tmpDir, `${party}.key`);
      saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
      return keyFile;
    });
    let failing = false;
    const realPut = LocalFSClient.prototype.put;
    const putSpy = vi
      .spyOn(LocalFSClient.prototype, "put")
      .mockImplementation(function (this: LocalFSClient, ...args) {
        return failing && refused
          ? Promise.reject(new Error("the folder is gone"))
          : realPut.apply(this, args);
      });
    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      failing = true;
      throw new ConnectionError("simulated transport fault", "transport");
    }) as never);
    try {
      const results = await Promise.allSettled(
        keyFiles.map((keyFile, index) =>
          runAbortParty(keyFile, `test-${index}`),
        ),
      );
      for (const result of results) expect(result.status).toBe("rejected");
      expect(abortMarkersLeft()).toHaveLength(refused ? 0 : 2);
      expect(partnerNotToldWarnings()).toHaveLength(warnings);
    } finally {
      putSpy.mockRestore();
    }
  },
);

test.each([
  {
    failure: "fails",
    put: () => Promise.reject(new Error("the folder is gone")),
    debugged: "the folder is gone",
  },
  {
    failure: "never finishes",
    put: () => new Promise<never>(() => {}),
    debugged: "abort marker write",
  },
])(
  "a signal whose abort marker write $failure still ends the run by the signal's exit code, and says to tell the partner",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 10_000 },
  async ({ put, debugged }) => {
    const putSpy = vi.spyOn(LocalFSClient.prototype, "put");
    const tookMs = await interruptArmedPair(() => {
      putSpy.mockImplementation(put);
    });
    putSpy.mockRestore();

    // Under the 5 s after which the console sends its second signal.
    expect(tookMs).toBeLessThan(4_500);
    expect(abortMarkersLeft()).toEqual([]);
    expect(
      mockState.debugs.filter(
        (line) =>
          line.includes("could not tell the partner that this run ended") &&
          line.includes(debugged),
      ),
    ).toHaveLength(2);
    expect(partnerNotToldWarnings()).toHaveLength(2);
    expect([...mockState.warnings, ...mockState.errors].join("\n")).not.toMatch(
      /marker|could not tell the partner/,
    );
  },
);

test(
  "runProtocol suppresses its own abort marker on a PeerAbortError but writes one for a generic transport fault",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    // Exactly one role raises a PeerAbortError (as if it had READ the peer's marker)
    // and the other a generic transport fault, no matter who arrives first.
    vi.mocked(runExchange).mockImplementation((async (
      _conn: unknown,
      role: unknown,
    ) => {
      await awaitBothArmed();
      if (role === "initiator") throw new PeerAbortError();
      throw new ConnectionError("simulated transport fault", "transport");
    }) as never);

    const [resultA, resultB] = await Promise.allSettled([
      runAbortParty(keyFileA, "test-a"),
      runAbortParty(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    // Both parties must have reached the armed state and entered runExchange, or
    // "exactly one marker" could read green for the wrong reason -- a party that
    // failed the handshake before arming also writes no marker, which would mimic
    // echo suppression without exercising the gate. Asserting both arrived makes
    // the count a genuine suppression signal.
    expect(mockState.runExchangeEntries).toBe(2);

    // Echo suppressed: the PeerAbort side wrote nothing, so only the generic-fault
    // side's marker remains. (If the gate dropped `partnerEndedRun`, this would be 2.)
    expect(
      fs.readdirSync(dropDir).filter((f) => /-abort-\d+\.json$/.test(f)),
    ).toHaveLength(1);
  },
);

/** What a run says ahead of a first failure a refused host key displaced. */
const DISPLACED_LEAD =
  "this run failed before the SFTP server's host key was refused. " +
  "Confirm that key with the server's administrator before you act " +
  "on this first failure: ";

/** A changed host key's refusal, and a stand-in for `hostKeyRefusal`, which
 * reads it on a connection, or on every one, once `refuse` is called. */
function changedHostKey() {
  const presented = `SHA256:${"A".repeat(43)}`;
  const refusal = markFailureCause(new HostKeyRefusedError("refused key"), {
    kind: "sftp-host-key-changed",
    presented,
  });
  const refusedOn = new Set<FileSyncConnection>();
  let refusedOnAll = false;
  const spy = vi
    .spyOn(FileSyncConnection.prototype, "hostKeyRefusal", "get")
    .mockImplementation(function (this: FileSyncConnection) {
      return refusedOnAll || refusedOn.has(this) ? refusal : undefined;
    });
  return {
    refusal,
    warnings: () =>
      mockState.warnings.filter((line) => line.includes(presented)),
    refuse: (connection?: FileSyncConnection) => {
      if (connection === undefined) refusedOnAll = true;
      else refusedOn.add(connection);
    },
    restore: () => spy.mockRestore(),
  };
}

test.each(
  [
    { met: "ending the exchange", atMarkerWrite: false },
    { met: "at the abort marker write", atMarkerWrite: true },
  ].flatMap((met) => [
    { ...met, standing: "both-stored" },
    { ...met, standing: "partner-may-lead" },
  ]),
)(
  "a host key refused $met is what the run ends on, and no line says to run again before the key is confirmed ($standing)",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async ({ atMarkerWrite, standing }) => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    const hostKey = changedHostKey();
    const markerSpy = vi
      .spyOn(FileSyncConnection.prototype, "writeAbortMarker")
      .mockImplementation(async function (this: FileSyncConnection) {
        hostKey.refuse(this);
        throw hostKey.refusal;
      });
    const fail = (): never => {
      if (atMarkerWrite)
        throw new ConnectionError("simulated transport fault", "transport");
      hostKey.refuse();
      throw hostKey.refusal;
    };
    if (standing === "partner-may-lead")
      driveTermsExchange({
        responder: async (rotation) => {
          rotation.partnerMayHoldNextSecret?.(true);
          fail();
        },
        initiator: async (rotation, nextSecret) => {
          await rotation.store(nextSecret);
          fail();
        },
      });
    else
      vi.mocked(runExchange).mockImplementation((async () => {
        await awaitBothArmed();
        fail();
      }) as never);

    try {
      const results = await Promise.allSettled([
        runAbortParty(keyFileA, "test-a"),
        runAbortParty(keyFileB, "test-b"),
      ]);
      for (const result of results) {
        const { reason } = result as PromiseRejectedResult;
        expect(reason).toBe(hostKey.refusal);
        expect(exitCodeForError(reason)).toBe(77);
        expect(failureRemedy(reason)).toContain("Confirm the new fingerprint");
      }
      expect(hostKey.warnings()).toEqual([]);
    } finally {
      hostKey.restore();
      markerSpy.mockRestore();
    }
    const [firstFailures, keyFileLines] = [true, false].map((first) =>
      mockState.errors.filter(
        (line) => line.includes("simulated transport fault") === first,
      ),
    );
    expect(firstFailures).toEqual(
      Array.from({ length: atMarkerWrite ? 2 : 0 }, () =>
        expect.stringMatching(
          /^this run failed before the SFTP server's host key was refused\. Confirm that key with the server's administrator before you act on this first failure: /,
        ),
      ),
    );
    // A displaced failure's key file line is inside its own line.
    expect(keyFileLines).toEqual(
      standing === "partner-may-lead" && !atMarkerWrite
        ? [
            expect.stringContaining(
              "Once the server's administrator has confirmed its host key, " +
                "run the exchange again with the existing key file.",
            ),
          ]
        : [],
    );
  },
);

/** Fail both parties in the key exchange, once both are in it, so neither ends
 * on the other's abort marker. */
function failInKeyExchange(fail: () => never): void {
  let started = 0;
  let bothStarted: () => void = () => {};
  const both = new Promise<void>((resolve) => {
    bothStarted = resolve;
  });
  vi.mocked(authenticateConnection).mockImplementation(async () => {
    started += 1;
    if (started === 2) bothStarted();
    await both;
    return fail();
  });
}

/** Fail both parties in the terms exchange: the initiator after its save, and
 * the responder after its own where `responderStores`. */
const failInTermsExchange =
  (responderStores: boolean) =>
  (fail: () => never): void =>
    driveTermsExchange({
      initiator: async (rotation, nextSecret) => {
        await rotation.store(nextSecret);
        fail();
      },
      responder: async (rotation, nextSecret) => {
        rotation.partnerMayHoldNextSecret?.(true);
        if (responderStores) await rotation.store(nextSecret);
        fail();
      },
    });

const directoryGone = () =>
  new ConnectionError("the exchange directory went away", "transport");

test.each([
  {
    failure: "the partner not verified",
    arrange: failInKeyExchange,
    raise: () =>
      markFailureCause(
        new AuthenticationError("key exchange authentication failed"),
        { kind: "partner-not-verified" },
      ),
    steps: [
      "A retry with this key file fails the same way.",
      "A retry with this key file fails the same way.",
    ],
  },
  {
    failure: "another catalog cause",
    arrange: failInKeyExchange,
    raise: () =>
      markFailureCause(
        new ConnectionError("the partner never arrived", "transport"),
        { kind: "partner-never-arrived" },
      ),
    remedy: remedyForCause({ kind: "partner-never-arrived" }),
    steps: [],
  },
  {
    failure: "no catalog cause",
    arrange: failInKeyExchange,
    raise: directoryGone,
    steps: [],
  },
  {
    failure: "one side behind its partner and one ahead of it",
    arrange: failInTermsExchange(false),
    raise: directoryGone,
    steps: [
      "had not saved the next shared secret",
      "Retry the exchange with the same key file; if authentication fails",
    ],
  },
  {
    failure: "both sides stored and one side ahead of its partner",
    arrange: failInTermsExchange(true),
    raise: directoryGone,
    steps: [
      "Your partner saved it too",
      "Retry the exchange with the same key file; if authentication fails",
    ],
  },
])(
  "a first failure displaced by a refused host key keeps the steps the run would have stated, after the confirmation, for $failure",
  { timeout: 2 * BOTH_ARMED_HANG_BACKSTOP_MS },
  async ({ arrange, raise, remedy, steps }) => {
    const hostKey = changedHostKey();
    const runBoth = async (folder: string, refused: boolean) => {
      const shared = path.join(tmpDir, folder);
      fs.mkdirSync(shared);
      arrange(() => {
        if (refused) hostKey.refuse();
        throw raise();
      });
      mockState.errors.length = 0;
      const results = await Promise.allSettled(
        ["a", "b"].map((party) => {
          const keyFile = path.join(tmpDir, `${folder}-${party}.key`);
          saveKeyFile(keyFile, { sharedSecret: TOKEN_A });
          return runProtocol({
            connection: {
              channel: "filedrop",
              path: shared,
              options: TWO_PARTY_OPTIONS,
            },
            auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFile) },
            prepared: minimalPrepared,
            output: undefined,
            verbosity: -1,
            loggerName: `test-${party}`,
          });
        }),
      );
      return {
        reasons: results.map(
          (result) => (result as PromiseRejectedResult).reason as unknown,
        ),
        errors: [...mockState.errors],
      };
    };
    try {
      const asStated = await runBoth("accepted", false);
      const displaced = await runBoth("refused", true);

      expect(displaced.reasons).toEqual([hostKey.refusal, hostKey.refusal]);
      expect(asStated.errors).toHaveLength(steps.length);
      for (const step of steps)
        expect(asStated.errors.join("\n")).toContain(step);
      const rendered = renderFailureForOperator(asStated.reasons[0]);
      if (remedy !== undefined) expect(rendered).toContain(remedy);
      const ownSteps =
        steps.length === 0 ? [[], []] : asStated.errors.map((step) => [step]);
      expect([...displaced.errors].sort()).toEqual(
        ownSteps
          .map((own) => DISPLACED_LEAD + [rendered, ...own].join("\n"))
          .sort(),
      );
    } finally {
      hostKey.restore();
    }
  },
);

test.each([
  {
    setup: "a fresh configuration",
    kept: false,
    failure: directoryGone,
    states: "before you start again.",
  },
  {
    setup: "a kept configuration and a partner that could not save",
    kept: true,
    // With no key file before the run, the next run cannot heal the save.
    emptyStore: true,
    failure: () =>
      new PeerAbortError(undefined, NEXT_SECRET_STORE_FAILED_ABORT_REASON),
    states: "If you accept a new invitation, 'alcove accept' replaces",
  },
  {
    setup: "a kept configuration and a partner that does not sign",
    kept: true,
    failure: () =>
      withPartnerCertificateCondition(
        markStatesItsOwnNextStep(
          new ReceiptVerificationError("your partner does not sign receipts"),
        ),
        "absent",
      ),
    states: 'Ask your partner to sign receipts, or set signing.mode to "none"',
  },
  {
    setup: "a kept configuration and a partner's refusal",
    kept: true,
    failure: () =>
      new ConnectionError(
        "the partner sent a frame above the inbound bound",
        "protocol",
      ),
    states: PARTNER_REFUSED_NEXT_STEP,
  },
])(
  "an online setup's step for what it saved is stated once, in the displaced first failure's line, with $setup",
  { timeout: 2 * BOTH_ARMED_HANG_BACKSTOP_MS },
  async ({ kept, emptyStore, failure, states }) => {
    const hostKey = changedHostKey();
    const cut = async (refused: boolean) => {
      fs.rmSync(dropDir, { recursive: true, force: true });
      fs.mkdirSync(dropDir);
      fs.rmSync(path.join(tmpDir, "a.key"), { force: true });
      mockState.errors.length = 0;
      mockState.warnings.length = 0;
      mockState.infos.length = 0;
      const fail = (error: Error): never => {
        if (refused) hostKey.refuse();
        throw error;
      };
      driveTermsExchange({
        initiator: async (rotation, nextSecret) => {
          await rotation.store(nextSecret);
          fail(failure());
        },
        responder: async (rotation) => {
          rotation.partnerMayHoldNextSecret?.(true);
          fail(directoryGone());
        },
      });
      const { pA, pB, keyFileA } = await startCutPair(
        kept,
        "initiator",
        undefined,
        { emptyStore },
      );
      const [initiator, partner] = (await Promise.allSettled([pA, pB])).map(
        (result) => (result as PromiseRejectedResult).reason as unknown,
      );
      const rendered = renderFailureForOperator(initiator);
      return {
        initiator,
        partner,
        rendered,
        errors: [...mockState.errors],
        output: [
          ...mockState.warnings,
          ...mockState.errors,
          ...mockState.infos,
          rendered,
        ].join("\n"),
        saved: `The key file ${keyFileA} was saved`,
      };
    };
    try {
      const asStated = await cut(false);
      const displaced = await cut(true);

      expect(asStated.rendered).toContain(asStated.saved);
      expect(asStated.rendered).toContain(states);
      expect(asStated.errors).toHaveLength(1);
      expect(displaced.initiator).toBe(hostKey.refusal);
      expect(displaced.output.split(displaced.saved)).toHaveLength(2);
      expect(displaced.rendered).not.toContain(displaced.saved);
      expect([...displaced.errors].sort()).toEqual(
        [
          DISPLACED_LEAD + asStated.rendered,
          DISPLACED_LEAD +
            [
              renderFailureForOperator(asStated.partner),
              ...asStated.errors,
            ].join("\n"),
        ].sort(),
      );
    } finally {
      hostKey.restore();
    }
  },
);

test("a displaced first failure and the refused host key each name the option the run was given", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const settingOptions = new Set([
    "--retain-files",
    "--server-host-key-fingerprint",
  ]);
  const cause = {
    kind: "file-handling-mismatch",
    setting: "retain-files",
    thisSideOn: true,
  } as const;
  const hostKey = changedHostKey();
  failInKeyExchange(() => {
    hostKey.refuse();
    throw markFailureCause(
      new ConnectionError("the settings differ", "transport"),
      cause,
    );
  });
  try {
    const results = await Promise.allSettled([
      runAbortParty(keyFileA, "test-a", { settingOptions }),
      runAbortParty(keyFileB, "test-b", { settingOptions }),
    ]);
    for (const result of results) {
      const { reason } = result as PromiseRejectedResult;
      expect(reason).toBe(hostKey.refusal);
      expect(failureRemedy(reason)).toContain("--server-host-key-fingerprint");
    }
  } finally {
    hostKey.restore();
  }
  const displaced = expect.stringMatching(
    /^this run failed before the SFTP server's host key was refused[^]*--no-retain-files/,
  );
  expect(mockState.errors).toEqual([displaced, displaced]);
});

test.each(
  (["completed", "stopped by a signal", "failed"] as const).flatMap((ending) =>
    // A failure's own case before its teardown is the test above.
    (ending === "failed" ? [true] : [false, true]).map((atTeardown) => ({
      ending,
      atTeardown,
      met: atTeardown ? "at its teardown" : "before its teardown",
    })),
  ),
)(
  "a run $ending keeps its outcome and warns once of a host key refused $met",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async ({ ending, atTeardown }) => {
    const hostKey = changedHostKey();
    const realClose = FileSyncConnection.prototype.close;
    const closeSpy = vi
      .spyOn(FileSyncConnection.prototype, "close")
      .mockImplementation(async function (this: FileSyncConnection) {
        hostKey.refuse(this);
        return realClose.call(this);
      });
    const beforeTeardown = (): void => {
      if (!atTeardown) hostKey.refuse();
    };
    try {
      if (ending === "stopped by a signal")
        await interruptArmedPair(beforeTeardown);
      else {
        const keyFileA = path.join(tmpDir, "a.key");
        const keyFileB = path.join(tmpDir, "b.key");
        saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
        saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
        const fault = new ConnectionError("simulated fault", "transport");
        if (ending === "failed")
          vi.mocked(runExchange).mockImplementation((async () => {
            await awaitBothArmed();
            throw fault;
          }) as never);
        const runtime = {
          onOutputComplete: () => {
            beforeTeardown();
            return { persisted: true };
          },
        };
        expect(
          await Promise.allSettled([
            runAbortParty(keyFileA, "test-a", runtime),
            runAbortParty(keyFileB, "test-b", runtime),
          ]),
        ).toEqual(
          Array.from({ length: 2 }, () =>
            ending === "failed"
              ? { status: "rejected", reason: fault }
              : {
                  status: "fulfilled",
                  value: expect.objectContaining({ outcome: "completed" }),
                },
          ),
        );
      }
    } finally {
      hostKey.restore();
      closeSpy.mockRestore();
    }
    const warning =
      `${failureCauseSentence(failureCauseOf(hostKey.refusal)!)} Confirm ` +
      "that key with the server's administrator before the next run.";
    // One from each party.
    expect(hostKey.warnings()).toEqual([warning, warning]);
  },
);

test.each([
  { reported: "before", step: "Confirm the new fingerprint" },
  { reported: "after", step: "Confirm that key" },
])(
  "a stopped run whose failure is a refused host key, reported $reported its cleanup ends, says once to confirm the key and once to tell the partner",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async ({ reported, step }) => {
    const hostKey = changedHostKey();
    const markerSpy = vi
      .spyOn(FileSyncConnection.prototype, "writeAbortMarker")
      .mockImplementation(() => Promise.reject(hostKey.refusal));
    try {
      await interruptArmedPair(
        (_exitSpy, failExchanges) => {
          hostKey.refuse();
          if (reported === "before") failExchanges(hostKey.refusal);
        },
        1,
        hostKey.refusal,
      );
    } finally {
      hostKey.restore();
      markerSpy.mockRestore();
    }
    const lines = [...mockState.errors, ...mockState.warnings];
    // One of each from each party.
    expect(
      lines.filter((line) =>
        line.startsWith("error in flight when SIGINT arrived: refused key"),
      ),
    ).toHaveLength(2);
    expect(
      lines.flatMap((line) => line.match(/Confirm (the new|that) \w+/g) ?? []),
    ).toEqual([step, step]);
    expect(partnerNotToldWarnings()).toHaveLength(2);
  },
);

test(
  "runProtocol writes an abort marker on each side when both fail with a generic transport fault",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    // The control for the suppression test: with no PeerAbortError in play, both
    // armed parties take the write branch and two distinct markers result. This
    // proves the harness CAN produce two markers, so the "exactly one" above is a
    // genuine suppression signal rather than an artifact of only one side writing.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new ConnectionError("simulated transport fault", "transport");
    }) as never);

    const results = await Promise.allSettled([
      runAbortParty(keyFileA, "test-a"),
      runAbortParty(keyFileB, "test-b"),
    ]);
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    // Both parties reached the armed state and entered runExchange (see the
    // suppression test): without this, a one-sided handshake failure could leave
    // fewer markers and still read green.
    expect(mockState.runExchangeEntries).toBe(2);

    expect(
      fs.readdirSync(dropDir).filter((f) => /-abort-\d+\.json$/.test(f)),
    ).toHaveLength(2);
  },
);

// --- Signed-receipt missing-receipt warn gate via runProtocol ---------------
//
// Pins the catch-block gate that decides whether to warn the operator that a
// signed receipt was configured but none arrived -- `signing !== null &&
// !exchangeComplete && !isReceiptVerificationFailure && !isLocalConfigRefusal`
// in runProtocol's catch. Runs a REAL two-party handshake (only runExchange is
// mocked) with a signing config threaded through, using the same
// awaitBothArmed/runAbortParty barrier pattern as the abort-marker section
// above so both parties reach the same point deterministically.

const MISSING_RECEIPT_WARNING =
  "A signed receipt was configured for this exchange, but no receipt " +
  "reached this side before the exchange ended";

function signingPersistFixture(
  configPath = path.join(tmpDir, "alcove.yaml"),
  identityFilePath = path.join(tmpDir, "identity.json"),
): SigningPersist {
  return {
    signer: signerFixture,
    identityFilePath,
    configPath,
  };
}

function runSigningParty(
  keyFilePath: string,
  name: string,
  outputFolder?: string,
  machineInterface: { eventStream?: boolean } = {},
  configPath?: string,
  writeRecord = outputFolder !== undefined,
  identityFilePath?: string,
  options: Partial<typeof TWO_PARTY_OPTIONS> = TWO_PARTY_OPTIONS,
): Promise<unknown> {
  return runProtocol({
    connection: { channel: "filedrop", path: dropDir, options },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
    prepared: minimalPrepared,
    output: outputFolder,
    verbosity: -1,
    loggerName: name,
    writeRecord,
    fileSyncRuntime: machineInterface,
    signing: signingPersistFixture(configPath, identityFilePath),
  }) as unknown as Promise<unknown>;
}

const ADOPTED_FINGERPRINT = "WiJHb37O9YMHrcF0R6g0UXgzAjW60jWYVSTgqA326yg";

test("a first-contact pin is recorded and stated on both sinks, unattended", async () => {
  // The ruling puts no paste ceremony on the ordinary path, so the adoption
  // runs with no terminal attached: nothing is asked, the value is written into
  // the configuration the exchange was given, and the operator is told on
  // stderr AND on the machine-readable warning stream -- the one a supervisor
  // that discards stderr reads instead.
  expect(process.stdin.isTTY).toBeFalsy();
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const certificateModeConfig =
    "# hand-authored\nsigning:\n  mode: certificate\n  identity_file: /run/id.json\n";
  const configA = path.join(tmpDir, "alcove-a.yaml");
  const configB = path.join(tmpDir, "alcove-b.yaml");
  fs.writeFileSync(configA, certificateModeConfig);
  fs.writeFileSync(configB, certificateModeConfig);

  vi.mocked(runExchange).mockImplementation((async (
    _conn: unknown,
    _role: unknown,
    _prepared: unknown,
    options: {
      onPartnerCertificatePinned?: (fingerprint: string) => void;
    },
  ) => {
    options.onPartnerCertificatePinned?.(ADOPTED_FINGERPRINT);
    return defaultRunExchange();
  }) as never);

  mockFd3Open();
  try {
    const [resultA, resultB] = await Promise.allSettled([
      runSigningParty(
        keyFileA,
        "test-a",
        undefined,
        { eventStream: true },
        configA,
      ),
      runSigningParty(keyFileB, "test-b", undefined, {}, configB),
    ]);
    expect(resultA.status).toBe("fulfilled");
    expect(resultB.status).toBe("fulfilled");
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // Written into the configuration this exchange was given, comments intact.
  const raw = fs.readFileSync(configA, "utf8");
  expect(raw).toContain("# hand-authored");
  expect(YAML.parse(raw).signing.partner_fingerprint).toBe(ADOPTED_FINGERPRINT);

  const pinned = takeFd3Lines().filter(
    (l) => l.source === "partnerCertificatePinned",
  );
  expect(pinned).toHaveLength(1);
  expect(pinned[0].message).toContain(ADOPTED_FINGERPRINT);

  // The stderr line names the value and the file it went into. The two
  // parties run concurrently, so it is found by the file it names rather than
  // by its position in the log.
  const stated = mockState.infos.find((m) => m.includes(configA));
  expect(stated).toBeDefined();
  // The path is the operator's own argument, so it reaches them as typed.
  // Where the separator is not a backslash the two forms are one string.
  const escapedConfigA = pathAsDisplayed(configA);
  if (escapedConfigA !== configA) expect(stated).not.toContain(escapedConfigA);
  expect(stated).toContain(ADOPTED_FINGERPRINT);
  // The invitation's channel is trusted, so the line asks for no comparison
  // over another one.
  expect(stated).not.toMatch(/compare/i);
}, 20_000);

test("a signing identity file inside the shared folder is warned of on both sinks", async () => {
  // The run's own check, which a supervisor reading only fd 3 (the console
  // among them) sees as well as stderr.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const sharedIdentity = path.join(dropDir, "identity.json");
  mockState.warnings.length = 0;
  mockFd3Open();
  try {
    await Promise.allSettled([
      runSigningParty(
        keyFileA,
        "test-a",
        undefined,
        { eventStream: true },
        undefined,
        true,
        sharedIdentity,
      ),
      runSigningParty(keyFileB, "test-b", undefined, {}, undefined, true),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }
  const events = takeFd3Lines().filter(
    (line) => line.source === "runFilesInSharedFolder",
  );
  const identityEvents = events.filter((line) =>
    String(line.message).includes("signing key file"),
  );
  expect(identityEvents).toHaveLength(1);
  const found =
    `the signing key file ${sharedIdentity} is inside the shared folder ` +
    `${sharedFolderAsOpened(dropDir)}. `;
  expect(identityEvents[0].message).toContain(found);
  expect(mockState.warnings.filter((m) => m.includes(found))).toHaveLength(1);
}, 20_000);

test("a partner's ML-DSA-87 signatures left unchecked are stated on both sinks", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const configA = path.join(tmpDir, "alcove-a.yaml");
  const configB = path.join(tmpDir, "alcove-b.yaml");
  const config =
    "signing:\n  mode: certificate\n  identity_file: /run/id.json\n" +
    `  partner_fingerprint: ${ADOPTED_FINGERPRINT}\n`;
  fs.writeFileSync(configA, config);
  fs.writeFileSync(configB, config);

  vi.mocked(runExchange).mockImplementation((async (
    _conn: unknown,
    _role: unknown,
    _prepared: unknown,
    options: { onPartnerMlDsa87NotChecked?: () => void },
  ) => {
    options.onPartnerMlDsa87NotChecked?.();
    return defaultRunExchange();
  }) as never);

  mockFd3Open();
  try {
    const [resultA, resultB] = await Promise.allSettled([
      runSigningParty(
        keyFileA,
        "test-a",
        undefined,
        { eventStream: true },
        configA,
      ),
      runSigningParty(keyFileB, "test-b", undefined, {}, configB),
    ]);
    expect(resultA.status).toBe("fulfilled");
    expect(resultB.status).toBe("fulfilled");
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(
    mockState.warnings.filter(
      (m) => m === PARTNER_ML_DSA_87_NOT_CHECKED_WARNING,
    ),
  ).toHaveLength(2);
  const raised = takeFd3Lines().filter(
    (l) => l.source === "partnerMlDsa87NotChecked",
  );
  expect(raised).toHaveLength(1);
  expect(raised[0].message).toBe(PARTNER_ML_DSA_87_NOT_CHECKED_WARNING);
}, 20_000);

test("a completed signed run does not warn about a missing receipt", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const [resultA, resultB] = await Promise.allSettled([
    runSigningParty(keyFileA, "test-a"),
    runSigningParty(keyFileB, "test-b"),
  ]);
  expect(resultA.status).toBe("fulfilled");
  expect(resultB.status).toBe("fulfilled");

  expect(
    mockState.warnings.some((m) => m.includes(MISSING_RECEIPT_WARNING)),
  ).toBe(false);
}, 20_000);

test("a filedrop run warns once each for a signing identity and a log file inside the shared folder", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const identityFile = path.join(dropDir, "identity.json");
  const logFile = path.join(dropDir, "alcove.log");

  const [resultA, resultB] = await Promise.allSettled([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      logFile,
      loggerName: "test-a",
      writeRecord: false,
      signing: signingPersistFixture(undefined, identityFile),
    }),
    runSigningParty(keyFileB, "test-b"),
  ]);
  expect(resultA.status).toBe("fulfilled");
  expect(resultB.status).toBe("fulfilled");

  const shared = mockState.warnings.filter((m) =>
    m.includes("is inside the shared folder"),
  );
  expect(shared).toHaveLength(2);
  expect(shared[0]).toContain(`the signing key file ${identityFile}`);
  expect(shared[1]).toContain(`the log file ${normalizeLogFilePath(logFile)}`);
}, 20_000);

// A minimal schema-valid signed receipt: the receipt an exchange that
// completed its signature swap returns. Its certificates are the checked-in
// signing-cert vectors' identities, reused here for a valid shape -- nothing
// verifies them on the write path.
const signedReceiptCertificate = {
  version: "alcove-signing-cert/v1" as const,
  algorithm: "ecdsa-p256-sha256" as const,
  identity: "Party A",
  publicKey: {
    kty: "EC" as const,
    crv: "P-256" as const,
    x: "UVw9brnjlrkE0_7Kf1T9zQzB6Ze_N13KUVrQpsO0A18",
    y: "RTa-OlDzGPv5pUdZAqIhUCvvDVfgjFOyzApW8X2fk1Q",
  },
  signature:
    "CzgwEmZnlYhLunf5m3CK7WWpHiUlMeRW_hhdJmbaPiwbsuT0LPP0EJGcHskJMB7icXOXfuZ1DPlQlnkpqtVL4g",
};
const signedReceiptFixture: DualSignedRecord = {
  version: "alcove-signed-receipt/v1",
  content: {
    termsHash: "dGVybXNIYXNo",
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: "YmluZGVy",
  },
  initiator: {
    certificate: signedReceiptCertificate,
    signature: "AAAA",
  },
  responder: {
    certificate: { ...signedReceiptCertificate, identity: "Party B" },
    signature: "AAAA",
  },
};

test("writes the signed receipt when no exchange record was built", async () => {
  // The two artifacts are independent: the library signs the receipt from the
  // mutually-verifiable facts whether or not this party's local record built, so
  // a record-build failure (which leaves audit undefined, warned and swallowed
  // inside runExchange) must not discard a completed signed receipt -- the
  // one artifact a partner and an auditor can check. This models that return
  // shape exactly: a signed receipt with no audit beside it.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  vi.mocked(runExchange).mockImplementation((async () => {
    const base = (await defaultRunExchange()) as Record<string, unknown>;
    return { ...base, signedReceipt: signedReceiptFixture };
  }) as never);

  const folderA = path.join(tmpDir, "out-a");
  const folderB = path.join(tmpDir, "out-b");
  const [resultA, resultB] = await Promise.allSettled([
    runSigningParty(keyFileA, "test-a", folderA, {}, undefined, false),
    runSigningParty(keyFileB, "test-b", folderB, {}, undefined, false),
  ]);
  expect(resultA.status).toBe("fulfilled");
  expect(resultB.status).toBe("fulfilled");

  for (const folder of [folderA, folderB]) {
    const receipts = fs
      .readdirSync(folder)
      .filter((name) => /^alcove-receipt-.*\.json$/.test(name));
    expect(receipts).toHaveLength(1);
    const receipt = path.join(folder, receipts[0]!);
    expect(JSON.parse(fs.readFileSync(receipt, "utf8"))).toEqual(
      signedReceiptFixture,
    );
  }
}, 20_000);

test(
  "a ReceiptVerificationError does not warn about a missing receipt",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    // A pin-mismatch/verification failure is its own hard security failure,
    // reported on its own path (a distinct error kind/message); the softer
    // missing-receipt advisory must not also fire and dilute it.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new ReceiptVerificationError("simulated receipt pin mismatch");
    }) as never);

    const [resultA, resultB] = await Promise.allSettled([
      runSigningParty(keyFileA, "test-a"),
      runSigningParty(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    expect(mockState.runExchangeEntries).toBe(2);

    expect(
      mockState.warnings.some((m) => m.includes(MISSING_RECEIPT_WARNING)),
    ).toBe(false);
  },
);

test(
  "a ReceiptVerificationError wrapped via cause still suppresses the warn",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    // isReceiptVerificationFailure walks the error's cause chain, mirroring the
    // sibling isHintTagged and PeerAbortError checks in the same catch, so a
    // future wrap of the security failure cannot downgrade it to the soft warn.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      const inner = new ReceiptVerificationError(
        "simulated receipt pin mismatch",
      );
      throw new Error(`outer wrap: ${inner.message}`, { cause: inner });
    }) as never);

    const [resultA, resultB] = await Promise.allSettled([
      runSigningParty(keyFileA, "test-a"),
      runSigningParty(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    expect(mockState.runExchangeEntries).toBe(2);

    expect(
      mockState.warnings.some((m) => m.includes(MISSING_RECEIPT_WARNING)),
    ).toBe(false);
  },
);

test(
  "a partner's refusal of this party's certificate does not warn about a missing receipt",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    // The refusal states its own cause; the advisory would send the operator
    // to the transport instead.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      const cause = {
        kind: "partner-refused-certificate",
        certificate: "divergent",
      } as const;
      throw markFailureCause(
        new PeerAbortError(
          undefined,
          PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
          failureCauseSentence(cause),
        ),
        cause,
      );
    }) as never);

    const [resultA, resultB] = await Promise.allSettled([
      runSigningParty(keyFileA, "test-a"),
      runSigningParty(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    expect(mockState.runExchangeEntries).toBe(2);

    expect(
      mockState.warnings.some((m) => m.includes(MISSING_RECEIPT_WARNING)),
    ).toBe(false);
  },
);

test(
  "an OperatorConfigError does not warn about a missing receipt",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    // A run stopped by this party's own certificate/terms divergence (the
    // swap gate's local certificate check) is a local configuration fault,
    // not a receipt lost in transit; the advisory must not point the operator
    // at the transport for a purely local refusal.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new OperatorConfigError("simulated local certificate refusal");
    }) as never);

    const [resultA, resultB] = await Promise.allSettled([
      runSigningParty(keyFileA, "test-a"),
      runSigningParty(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    expect(mockState.runExchangeEntries).toBe(2);

    expect(
      mockState.warnings.some((m) => m.includes(MISSING_RECEIPT_WARNING)),
    ).toBe(false);
  },
);

test.each([
  { label: "setting", options: TWO_PARTY_OPTIONS, replaces: false },
  {
    label: "not setting",
    options: {
      pollIntervalMs: TWO_PARTY_OPTIONS.pollIntervalMs,
      peerTimeoutMs: TWO_PARTY_OPTIONS.peerTimeoutMs,
    },
    replaces: true,
  },
])(
  "a non-receipt failure with signing configured warns the receipt is missing, $label an inactivity timeout",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async ({ options, replaces }) => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new ConnectionError("simulated transport fault", "transport");
    }) as never);

    const run = (keyFile: string, name: string) =>
      runSigningParty(
        keyFile,
        name,
        undefined,
        {},
        undefined,
        false,
        undefined,
        options,
      );
    const [resultA, resultB] = await Promise.allSettled([
      run(keyFileA, "test-a"),
      run(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    expect(mockState.runExchangeEntries).toBe(2);

    const warnings = mockState.infos.filter((m) =>
      m.includes(MISSING_RECEIPT_WARNING),
    );
    expect(warnings).not.toHaveLength(0);
    for (const warning of warnings) {
      expect(warning).toContain("--inactivity-timeout");
      expect(warning).toContain("inactivity_timeout_ms");
      expect(warning.includes("replaces the longer wait")).toBe(replaces);
    }
    // The console reads the terminal event, which does not state the warning.
    for (const result of [resultA, resultB])
      expect(
        buildErrorEvent((result as PromiseRejectedResult).reason, "run")
          .message,
      ).not.toContain(MISSING_RECEIPT_WARNING);
  },
);

// --- The record a terminated run leaves behind -------------------------------
//
// A run that reaches the signed-receipt swap has already disclosed, so the
// library hands the self-attested record of that disclosure back on the error
// it throws (docs/spec/PROTOCOL.md, Self-attested record). This pins
// runProtocol's half: the catch writes that record to the same destination a
// completed run's goes to, under --no-record it writes nothing, and the record
// itself is what says the run terminated.

const terminatedAudit: BuiltExchangeRecord = {
  record: {
    ...sampleRecord,
    outcome: "receipt-swap-terminated" as const,
    receiptBinder: "YmluZGVy",
  },
  keys: sampleKeys,
};

test(
  "a run that fails in the receipt swap still writes the record of what it disclosed",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    const folderA = path.join(tmpDir, "out-a");
    const folderB = path.join(tmpDir, "out-b");
    const recordA = recordFilePathIn(folderA, terminatedAudit.record.createdAt);
    const recordB = recordFilePathIn(folderB, terminatedAudit.record.createdAt);

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new ReceiptVerificationError("simulated receipt pin mismatch");
    }) as never);
    vi.mocked(exchangeRecordFromFailure).mockReturnValue(terminatedAudit);

    const [resultA, resultB] = await Promise.allSettled([
      runSigningParty(keyFileA, "test-a", folderA),
      runSigningParty(keyFileB, "test-b", folderB),
    ]);
    // The run still fails: keeping the record is not a rescue of the exchange.
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");

    for (const recordPath of [recordA, recordB]) {
      const written = parseExchangeRecord(
        JSON.parse(fs.readFileSync(recordPath, "utf8")),
      );
      expect(written).toEqual(terminatedAudit.record);
      // What separates it from a completed run's record travels in the file.
      expect(written.outcome).toBe("receipt-swap-terminated");
      expect(
        parseVerificationKeys(
          JSON.parse(fs.readFileSync(keysPathFor(recordPath), "utf8")),
        ),
      ).toEqual(sampleKeys);
      expect(fs.existsSync(agreedTermsPathFor(recordPath))).toBe(false);
    }
    // No signed receipt accompanies it: a terminated swap persists no
    // partial artifact.
    for (const folder of [folderA, folderB])
      expect(
        fs
          .readdirSync(folder)
          .filter((name) => name.startsWith("alcove-receipt-")),
      ).toEqual([]);
  },
);

test(
  "--no-record suppresses the terminated run's record as it does a completed run's",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new ReceiptVerificationError("simulated receipt pin mismatch");
    }) as never);
    vi.mocked(exchangeRecordFromFailure).mockReturnValue(terminatedAudit);

    const [resultA, resultB] = await Promise.allSettled([
      runSigningParty(keyFileA, "test-a"),
      runSigningParty(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    expect(
      fs.readdirSync(tmpDir).filter((f) => f.startsWith("alcove-record-")),
    ).toHaveLength(0);
  },
);

// The other shape of the same loss on the failing path: the record was owed --
// the run had disclosed -- and the library could not build it, so there is
// nothing to write and nothing to hand back. The library warns at the build, on
// the operator log alone, which an unattended run discards; these two pin that
// the machine stream states the fact, and only when it is true.

test(
  "a terminated run whose record could not be written reports the loss on the stream",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    // The other half of the terminated-run notice: the record built and the
    // write failed. It takes the same source as its sibling, and not the
    // persistence-loss source, whose exit code would tell a supervisor the
    // opposite of what this run needs.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    // A directory standing at the record's path, so the write fails on its
    // own rather than through a mocked writer.
    const folderA = path.join(tmpDir, "out-a");
    fs.mkdirSync(recordFilePathIn(folderA, terminatedAudit.record.createdAt), {
      recursive: true,
    });

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new ReceiptVerificationError("simulated receipt pin mismatch");
    }) as never);
    vi.mocked(exchangeRecordFromFailure).mockReturnValue(terminatedAudit);
    mockFd3Open();
    try {
      const [resultA, resultB] = await Promise.allSettled([
        runSigningParty(keyFileA, "test-a", folderA, { eventStream: true }),
        runSigningParty(keyFileB, "test-b"),
      ]);
      expect(resultA.status).toBe("rejected");
      expect(resultB.status).toBe("rejected");
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }

    const warnings = takeFd3Lines().filter((l) => l.type === "warning");
    expect(warnings.map((l) => l.source)).toEqual(["terminatedRunRecord"]);
    expect(String(warnings[0].message)).toContain(
      "the exchange record could not be written to",
    );
    expect(process.exitCode).not.toBe(73);
  },
);

test(
  "a terminated run whose record could not be built reports the loss on the stream",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    const folderA = path.join(tmpDir, "out-a");

    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new ReceiptVerificationError("simulated receipt pin mismatch");
    }) as never);
    // The disclosure happened and the record for it did not build: no pair comes
    // back on the error, and the predicate is what separates that from a failure
    // that owed nothing.
    vi.mocked(exchangeRecordFromFailure).mockReturnValue(undefined);
    vi.mocked(exchangeRecordOwedButUnbuilt).mockReturnValue(true);
    mockFd3Open();
    try {
      const [resultA, resultB] = await Promise.allSettled([
        runSigningParty(keyFileA, "test-a", folderA, { eventStream: true }),
        runSigningParty(keyFileB, "test-b"),
      ]);
      expect(resultA.status).toBe("rejected");
      expect(resultB.status).toBe("rejected");
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }

    // Only party A ran under --event-stream, so every captured line is its own.
    const lines = takeFd3Lines();
    expect(
      lines
        .filter((l) => l.type === "warning")
        .map((l) => [l.source, String(l.message)]),
    ).toContainEqual([
      "terminatedRunRecord",
      TERMINATED_RECORD_UNBUILT_WARNING,
    ]);
    // The run still fails on its own terms: the terminal event is the error, not
    // the persistence-loss report a completed run's lost artifact takes.
    expect(lines[lines.length - 1].type).toBe("error");
    expect(process.exitCode).not.toBe(73);
    // Nothing was written, which is what the warning says.
    expect(recordFilesIn(folderA)).toEqual([]);
  },
);

test(
  "a failure that owed no record stays silent on the stream",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    const folderA = path.join(tmpDir, "out-a");

    // A failure raised before the payloads flowed: no disclosure to attest, so
    // the library marks the error neither way, which is what the mocked
    // defaults stand for here.
    vi.mocked(runExchange).mockImplementation((async () => {
      await awaitBothArmed();
      throw new Error("simulated failure before any payload crossed");
    }) as never);
    mockFd3Open();
    try {
      const [resultA, resultB] = await Promise.allSettled([
        runSigningParty(keyFileA, "test-a", folderA, { eventStream: true }),
        runSigningParty(keyFileB, "test-b"),
      ]);
      expect(resultA.status).toBe("rejected");
      expect(resultB.status).toBe("rejected");
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }

    const lines = takeFd3Lines();
    expect(
      lines.filter((l) => l.type === "warning").map((l) => String(l.message)),
    ).not.toContain(TERMINATED_RECORD_UNBUILT_WARNING);
  },
);

// --- Signing configured with record writing off ------------------------------
//
// A run that signs while `--no-record` suppresses the record produces a receipt
// nothing can ever pair to it, and the record cannot be rebuilt afterwards, so
// runProtocol warns while both choices are still the operator's to change.
// Warn, not refuse: the outcome of the run itself is untouched.
//
// The predicate cases below need no peer. They run the warn site and then land
// on preflightKeyFilePath, the next prepare-block throw after it, by passing an
// empty keyFilePath -- so each settles immediately, with no connection opened.

function runThroughWarnGate(
  signing: SigningPersist | null,
  writeRecord?: boolean,
  eventStream?: boolean,
): Promise<unknown> {
  return runProtocol({
    connection: { channel: "filedrop", path: dropDir },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore("") },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test",
    writeRecord,
    fileSyncRuntime: { eventStream },
    signing,
  }) as unknown as Promise<unknown>;
}

test("signing with records off warns on both the log and the event stream", async () => {
  // Both channels, because the population most likely to run this combination
  // and not notice is the unattended supervisor that discards stderr on success.
  mockFd3Open();
  try {
    await expect(
      runThroughWarnGate(signingPersistFixture(), undefined, true),
    ).rejects.toThrow("key file path is empty");
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(mockState.warnings).toContain(SIGNING_WITHOUT_RECORD_WARNING);
  // The warning precedes the prepare-phase terminal event, so it is on the
  // stream before anything the run could fail on -- and before any credential,
  // terms, or data would have been sent.
  const lines = takeFd3Lines();
  expect(lines.map((l) => l.type)).toEqual(["warning", "metrics", "error"]);
  expect(lines[0].source).toBe("signingWithoutRecord");
  expect(lines[0].message).toBe(SIGNING_WITHOUT_RECORD_WARNING);
});

test("a signing run that writes its record does not warn", async () => {
  await expect(
    runThroughWarnGate(signingPersistFixture(), true),
  ).rejects.toThrow("key file path is empty");

  expect(mockState.warnings).not.toContain(SIGNING_WITHOUT_RECORD_WARNING);
});

test("an unsigned run with records off does not warn", async () => {
  // --no-record alone is an ordinary choice: nothing is left unpairable by it.
  await expect(runThroughWarnGate(null)).rejects.toThrow(
    "key file path is empty",
  );

  expect(mockState.warnings).not.toContain(SIGNING_WITHOUT_RECORD_WARNING);
});

// --- The output folder ---------------------------------------------------------

test("an output naming a file is refused before any contact, and the file is kept", async () => {
  const file = path.join(tmpDir, "results.csv");
  fs.writeFileSync(file, "earlier\n");
  const error = await runProtocol({
    connection: { channel: "filedrop", path: dropDir },
    auth: {
      sharedSecret: TOKEN_A,
      keyStore: fileKeyStore(path.join(tmpDir, "k")),
    },
    prepared: minimalPrepared,
    output: file,
    verbosity: -1,
    loggerName: "test",
  }).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect((error as Error).message).toContain("is a file, not a folder");
  expect(exitCodeForError(error)).toBe(64);
  expect(fs.readFileSync(file, "utf8")).toBe("earlier\n");
  expect(fs.readdirSync(dropDir)).toEqual([]);
  expect(vi.mocked(runExchange)).not.toHaveBeenCalled();
});

test("a missing output folder is created before the run's other local checks", async () => {
  const folder = path.join(tmpDir, "runs", "latest");
  await expect(
    runProtocol({
      connection: { channel: "filedrop", path: dropDir },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore("") },
      prepared: minimalPrepared,
      output: folder,
      verbosity: -1,
      loggerName: "test",
    }),
  ).rejects.toThrow("key file path is empty");
  expect(fs.statSync(folder).isDirectory()).toBe(true);
  expect(fs.readdirSync(folder)).toEqual([]);
  expect(fs.readdirSync(dropDir)).toEqual([]);
});

// --- Input columns the metadata does not declare -----------------------------

test("undeclared input columns are named on the log and the event stream before connecting", async () => {
  const notice = undeclaredColumnsNotice({
    ...minimalPrepared,
    undeclaredColumns: ["notes", "amount"],
  });
  expect(notice).toBe(
    "2 input columns are not sent to your partner because the exchange's " +
      "column settings do not declare them: notes, amount. To send one, " +
      "declare it in the configuration's metadata block with is_payload: " +
      "true; to use one as your record identifier, declare it with role: " +
      "identifier and is_payload: false, which keeps it from your partner; " +
      "to leave one out without this notice, declare it with role: ignored.",
  );
  mockFd3Open();
  try {
    await expect(
      runProtocol({
        connection: { channel: "filedrop", path: dropDir },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore("") },
        prepared: {
          ...minimalPrepared,
          undeclaredColumns: ["notes", "amount"],
        },
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        fileSyncRuntime: { eventStream: true },
        signing: null,
      }),
    ).rejects.toThrow("key file path is empty");
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(mockState.infos).toContain(notice);
  expect(mockState.warnings).not.toContain(notice);
  const lines = takeFd3Lines();
  expect(lines.map((l) => l.type)).toEqual(["warning", "metrics", "error"]);
  expect(lines[0].source).toBe("undeclaredColumns");
  expect(lines[0].message).toBe(notice);
});

test("a key marker in an undeclared column name costs only that name on both sinks", async () => {
  const undeclaredColumns = ["-----BEGIN PRIVATE KEY-----", "notes"];
  const remedy = /declare it with role: ignored\.$/;
  const notice =
    undeclaredColumnsNotice({ ...minimalPrepared, undeclaredColumns }) ?? "";
  expect(notice).toContain(": [redacted private key], notes. ");
  mockFd3Open();
  try {
    await expect(
      runProtocol({
        connection: { channel: "filedrop", path: dropDir },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore("") },
        prepared: { ...minimalPrepared, undeclaredColumns },
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        fileSyncRuntime: { eventStream: true },
        signing: null,
      }),
    ).rejects.toThrow("key file path is empty");
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }
  const logged = mockState.infos.find((line) =>
    String(line).includes("not sent to your partner"),
  );
  expect(String(logged)).toMatch(remedy);
  const [warning] = takeFd3Lines();
  expect(warning.source).toBe("undeclaredColumns");
  expect(warning.message).toMatch(remedy);
  expect(warning.message).toContain("notes");
});

test("a wide undeclared header is counted past the listed names and keeps the remedy", async () => {
  const undeclaredColumns = Array.from(
    { length: 300 },
    (_, i) => `column_${i}`,
  );
  const notice =
    undeclaredColumnsNotice({ ...minimalPrepared, undeclaredColumns }) ?? "";
  expect(notice.length).toBeLessThan(WARNING_MESSAGE_MAX_DISPLAY_LENGTH);
  expect(notice).toContain("column_19, and 280 more. ");
  expect(notice).not.toContain("column_20");
  expect(notice).toMatch(
    /To send one, declare it in the configuration's metadata block with is_payload: true; to use one as your record identifier, declare it with role: identifier and is_payload: false, which keeps it from your partner; to leave one out without this notice, declare it with role: ignored\.$/,
  );
  mockFd3Open();
  try {
    await expect(
      runProtocol({
        connection: { channel: "filedrop", path: dropDir },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore("") },
        prepared: { ...minimalPrepared, undeclaredColumns },
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        fileSyncRuntime: { eventStream: true },
        signing: null,
      }),
    ).rejects.toThrow("key file path is empty");
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }
  expect(mockState.infos).toContain(notice);
  const [warning] = takeFd3Lines();
  expect(warning.source).toBe("undeclaredColumns");
  expect(warning.message).toBe(notice);
});

test("a run with an identifier is not told how to declare one", () => {
  const notice = undeclaredColumnsNotice({
    metadata: [
      {
        name: "case_id",
        type: "identifier",
        role: "identifier",
        isPayload: false,
      },
    ],
    undeclaredColumns: ["notes"],
  });
  expect(notice).toBe(
    "1 input column is not sent to your partner because the exchange's " +
      "column settings do not declare it: notes. To send one, declare it in " +
      "the configuration's metadata block with is_payload: true; to leave " +
      "one out without this notice, declare it with role: ignored.",
  );
});

test("a run with an identifier names it, and how to use an undeclared id column instead", () => {
  const metadata = [
    {
      name: "case_id",
      type: "identifier" as const,
      role: "identifier" as const,
      isPayload: false,
    },
  ];
  expect(
    undeclaredColumnsNotice({
      metadata,
      undeclaredColumns: ["notes", "Record ID"],
    }),
  ).toBe(
    "2 input columns are not sent to your partner because the exchange's " +
      "column settings do not declare them: notes, Record ID. To send one, " +
      "declare it in the configuration's metadata block with is_payload: " +
      "true; to leave one out without this notice, declare it with role: " +
      "ignored. case_id is your record identifier. To use Record ID as the " +
      "record identifier instead, declare it with role: identifier and set " +
      "case_id to role: ignored.",
  );
  const several = undeclaredColumnsNotice({
    metadata,
    undeclaredColumns: ["id", "a_id", "b_id", "c_id", "notes"],
  });
  expect(several).toContain(
    "case_id is your record identifier. To use one of id, a_id, b_id, and 1 " +
      "more as the record identifier instead, declare it with role: " +
      "identifier and set case_id to role: ignored.",
  );
});

describe("undeclared columns of a run whose configuration has no metadata block", () => {
  const configuration = { path: "a\\b.yaml", csvDelimiter: ";" };
  const step =
    "To send one, run alcove init --config-file=columns.yaml " +
    `--csv-delimiter=${shellWord(";")} INPUT_FILE, copy the metadata block of ` +
    "columns.yaml into a\\b.yaml and set is_payload: true " +
    "for it there, uncommenting its entry; ";

  test("are given the step that writes a block, the path raw for the sink", () => {
    expect(
      undeclaredColumnsNotice(
        { metadata: [], metadataInferred: true, undeclaredColumns: ["notes"] },
        configuration,
      ),
    ).toBe(
      "1 input column is not sent to your partner because the exchange's " +
        `column settings do not declare it: notes. ${step}to use one as your ` +
        "record identifier, declare it there with role: identifier and " +
        "is_payload: false, which keeps it from your partner; to leave one " +
        "out without this notice, declare it there with role: ignored.",
    );
  });

  test.each([
    ["linux", "'"],
    ["linux", "\\"],
    ["win32", "\\"],
  ] as const)(
    "on %s, name in words a delimiter whose argument the sink's escape changes: %s",
    (platform, csvDelimiter) => {
      onTestFinished(setPlatform(platform));
      const notice = undeclaredColumnsNotice(
        { metadata: [], metadataInferred: true, undeclaredColumns: ["notes"] },
        { path: "alcove.yaml", csvDelimiter },
      );
      const step =
        "To send one, run alcove init --config-file=columns.yaml INPUT_FILE " +
        "with the same --csv-delimiter as this run, copy the metadata block of ";
      expect(notice).toContain(step);
      expect(
        sanitizeForDisplay(notice ?? "", {
          maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
        }),
      ).toContain(step);
    },
  );

  test("on Windows, give the command for a single quote, which the sink's escape leaves alone", () => {
    onTestFinished(setPlatform("win32"));
    const notice = undeclaredColumnsNotice(
      { metadata: [], metadataInferred: true, undeclaredColumns: ["notes"] },
      { path: "alcove.yaml", csvDelimiter: "'" },
    );
    const step =
      "To send one, run alcove init --config-file=columns.yaml " +
      '--csv-delimiter="\'" INPUT_FILE, copy the metadata block of ';
    expect(notice).toContain(step);
    expect(
      sanitizeForDisplay(notice ?? "", {
        maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
      }),
    ).toContain(step);
  });

  test("keep the record identifier's own sentence after it", () => {
    const notice = undeclaredColumnsNotice(
      {
        metadata: [
          {
            name: "case_id",
            type: "identifier",
            role: "identifier",
            isPayload: false,
          },
        ],
        metadataInferred: true,
        undeclaredColumns: ["Record ID"],
      },
      configuration,
    );
    expect(notice).toContain(
      `${step}to leave one out without this notice, declare it there with ` +
        "role: ignored. case_id is your record identifier. To use Record ID",
    );
  });

  test("are told to edit the block where the configuration has one", () => {
    const run = { metadata: [], undeclaredColumns: ["notes"] };
    expect(
      undeclaredColumnsNotice(
        { ...run, metadataInferred: false },
        configuration,
      ),
    ).toBe(undeclaredColumnsNotice(run));
  });
});

test("a run with no undeclared input column names none", async () => {
  expect(
    undeclaredColumnsNotice({ metadata: [], undeclaredColumns: [] }),
  ).toBeUndefined();
  expect(undeclaredColumnsNotice({ metadata: [] })).toBeUndefined();
  await expect(runThroughWarnGate(null)).rejects.toThrow(
    "key file path is empty",
  );
  expect(
    mockState.warnings.some((warning) =>
      String(warning).includes("not sent to your partner"),
    ),
  ).toBe(false);
});

// --- A payload.send the metadata sends beyond ------------------------------

function preparedSending(
  listed: ReadonlyArray<string>,
  sent: ReadonlyArray<string>,
): PreparedExchange {
  const terms = getDefaultLinkageTerms("Payload send fixture");
  return {
    ...minimalPrepared,
    linkageTerms: {
      ...terms,
      payload: { send: listed.map((name) => ({ name })) },
    },
    metadata: sent.map((name) => ({
      name,
      type: "other" as const,
      role: "payload" as const,
      isPayload: true,
    })),
  };
}

async function runWithPrepared(prepared: PreparedExchange): Promise<void> {
  mockFd3Open();
  try {
    await expect(
      runProtocol({
        connection: { channel: "filedrop", path: dropDir },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore("") },
        prepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        fileSyncRuntime: { eventStream: true },
        signing: null,
      }),
    ).rejects.toThrow("key file path is empty");
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }
}

test("columns the metadata sends beyond payload.send are named on the log and the event stream before connecting", async () => {
  const prepared = preparedSending(["notes"], ["notes", "county", "zip"]);
  const notice = payloadSendBeyondConfigurationNotice(prepared);
  expect(notice).toBe(
    "This run tells your partner it sends 2 columns that payload.send in " +
      "the configuration does not list, because the metadata sends them. " +
      "To record them, add them to payload.send and send the change with " +
      "alcove terms update. Columns: county, zip.",
  );
  await runWithPrepared(prepared);
  expect(mockState.warnings).toContain(notice);
  const warnings = takeFd3Lines().filter((l) => l.type === "warning");
  expect(warnings.map((l) => l.source)).toEqual([
    "payloadSendBeyondConfiguration",
  ]);
  expect(warnings[0].message).toBe(notice);
});

test("a payload.send that lists every column the metadata sends names none", async () => {
  for (const prepared of [
    preparedSending(["notes", "county"], ["county", "notes"]),
    preparedSending(["notes", "county"], ["notes"]),
    { ...minimalPrepared, metadata: preparedSending([], ["notes"]).metadata },
  ])
    expect(payloadSendBeyondConfigurationNotice(prepared)).toBeUndefined();
  await runWithPrepared(preparedSending(["notes"], ["notes"]));
  expect(
    mockState.warnings.some((warning) =>
      String(warning).includes("payload.send"),
    ),
  ).toBe(false);
  expect(takeFd3Lines().filter((l) => l.type === "warning")).toEqual([]);
});

test("the warned run still completes", { timeout: 20_000 }, async () => {
  // The guidance is advice, not a gate: a real two-party exchange with the
  // warned combination reaches the same completed outcome an unwarned one does.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const [resultA, resultB] = await Promise.allSettled([
    runSigningParty(keyFileA, "test-a"),
    runSigningParty(keyFileB, "test-b"),
  ]);
  expect(resultA.status).toBe("fulfilled");
  expect(resultB.status).toBe("fulfilled");

  // One per party: each side warns about its own configuration.
  expect(
    mockState.warnings.filter((m) => m === SIGNING_WITHOUT_RECORD_WARNING),
  ).toHaveLength(2);
});

test("preflightRun on a signed --no-record run emits the warning ahead of its own refusal", async () => {
  // preflightRun's own local checks (here, the pre-handshake expiry check)
  // refuse the run before runProtocol -- and thus prepareTransport -- is ever
  // reached, so the warning must come from preflightRun's own pass, not the
  // pass runProtocol would otherwise have made. An undeclared column rides
  // along on the same prepared exchange, so this also pins the two notices'
  // relative order: signing first (warnSigningWithoutRecord runs first in
  // preflightRun), undeclared columns second, both ahead of the refusal.
  const undeclaredColumns = ["notes"];
  const notice =
    undeclaredColumnsNotice({ ...minimalPrepared, undeclaredColumns }) ?? "";
  mockFd3Open();
  try {
    await expect(
      preflightRun({
        connection: { channel: "filedrop", path: dropDir },
        auth: {
          sharedSecret: TOKEN_A,
          expires: "2000-01-01T00:00:00.000Z",
          keyStore: fileKeyStore(path.join(tmpDir, "expired.key")),
        },
        prepared: { ...minimalPrepared, undeclaredColumns },
        output: undefined,
        signing: signingPersistFixture(),
        writeRecord: false,
        verbosity: -1,
        loggerName: "test",
        eventStream: true,
      }),
    ).rejects.toThrow(/expired/);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(mockState.warnings).toContain(SIGNING_WITHOUT_RECORD_WARNING);
  expect(mockState.infos).toContain(notice);
  const lines = takeFd3Lines();
  expect(lines.map((l) => l.type)).toEqual([
    "warning",
    "warning",
    "metrics",
    "error",
  ]);
  expect(lines[0].source).toBe("signingWithoutRecord");
  expect(lines[1].source).toBe("undeclaredColumns");
  expect(lines[1].message).toBe(notice);
  expect(String(lines[3].message)).toContain("expired");
});

// A container limit of 1 GB, against which matching four million records, about
// 1.59 GB at the measured per-element cost, is short before their input counts.
const SHORT_MEMORY = {
  engineHeapLimitBytes: 20e9,
  engineInWorker: true,
  mainThreadHeapLimitBytes: 20e9,
  hostBytes: 32e9,
  containerLimitBytes: 1e9,
};
const SHORT_MEMORY_RECORDS = 4_000_000;

test("preflightRun warns of a run short of memory on the event stream, the read having warned on stderr", async () => {
  mockState.memoryReadings = SHORT_MEMORY;
  mockFd3Open();
  vi.mocked(assertFirstRoundWithinSetMaximum).mockClear();
  let result: Awaited<ReturnType<typeof preflightRun>>;
  try {
    result = await preflightRun({
      connection: { channel: "filedrop", path: dropDir },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(path.join(tmpDir, "k")),
      },
      prepared: { ...minimalPrepared, rowCount: SHORT_MEMORY_RECORDS },
      output: undefined,
      verbosity: -1,
      loggerName: "test",
      eventStream: true,
    });
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }
  expect(result.memoryBudgetReported).toBe(true);
  expect(vi.mocked(assertFirstRoundWithinSetMaximum)).toHaveBeenCalledTimes(1);
  expect(mockState.warnings).toEqual([]);
  expect(mockState.infos.filter((m) => m.startsWith("memory: "))).toHaveLength(
    1,
  );
  const lines = takeFd3Lines();
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({
    type: "warning",
    source: "memoryShortfall",
    message: expect.stringMatching(
      /^This run may run out of memory .*your 4,000,000 records need about 2\.63 GB of memory, and this container's limit is 1\.00 GB/,
    ),
  });
});

/** 1,000 records that share one column, `cell` in each. */
const preparedSharing = (cell: string) => ({
  ...minimalPrepared,
  metadata: [
    {
      name: "note",
      type: "other" as const,
      role: "payload" as const,
      isPayload: true,
    },
  ],
  rawRows: Array.from({ length: 1_000 }, () => ({ note: cell })),
  rowCount: 1_000,
});

test("preflightRun warns on stderr too of a need the columns it shares add to", async () => {
  mockState.memoryReadings = { ...SHORT_MEMORY, containerLimitBytes: 0.5e9 };
  const preflight = async (cell: string) => {
    mockFd3Open();
    try {
      await preflightRun({
        connection: { channel: "filedrop", path: dropDir },
        auth: {
          sharedSecret: TOKEN_A,
          keyStore: fileKeyStore(path.join(tmpDir, "k")),
        },
        prepared: preparedSharing(cell),
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        eventStream: true,
      });
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }
    return takeFd3Lines();
  };
  expect(await preflight("short")).toEqual([]);
  expect(mockState.warnings).toEqual([]);
  const lines = await preflight("x".repeat(100_000));
  expect(mockState.warnings).toEqual([
    "This run may run out of memory before it finishes: your 1,000 records " +
      "and the columns you share need about 0.67 GB of memory, and this " +
      "container's limit is 0.50 GB. If it does, give the container more " +
      "memory, share fewer columns, or split the input into smaller files.",
  ]);
  expect(lines).toMatchObject([
    {
      type: "warning",
      source: "memoryShortfall",
      message: mockState.warnings[0],
    },
  ]);
});

test("a run whose preflight reported its memory does not report it again", async () => {
  mockState.memoryReadings = SHORT_MEMORY;
  const failure: unknown = await runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 1, peerTimeoutMs: 50 },
    },
    auth: {
      sharedSecret: TOKEN_A,
      keyStore: fileKeyStore(path.join(tmpDir, "k")),
    },
    prepared: { ...minimalPrepared, rowCount: SHORT_MEMORY_RECORDS },
    output: undefined,
    verbosity: -1,
    loggerName: "test",
    writeRecord: false,
    memoryBudgetReported: true,
  }).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(failure).toBeInstanceOf(Error);
  expect(failureCauseOf(failure)?.kind).not.toBe("memory-shortfall");
  expect(mockState.infos.filter((m) => m.startsWith("memory: "))).toEqual([]);
});

test("a partner's round short of memory warns once, and not where the warning before contact stated the need", async () => {
  mockState.memoryReadings = SHORT_MEMORY;
  vi.mocked(runExchange).mockImplementation((async (
    _conn: unknown,
    _role: unknown,
    _prepared: unknown,
    options: { checkPartnerRoundCapacity?: (values: number) => void },
  ) => {
    options.checkPartnerRoundCapacity?.(SHORT_MEMORY_RECORDS);
    options.checkPartnerRoundCapacity?.(SHORT_MEMORY_RECORDS);
    return defaultRunExchange();
  }) as never);
  const party = (loggerName: string, rowCount: number) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: { ...minimalPrepared, rowCount },
      output: undefined,
      verbosity: -1,
      loggerName,
    });
  await Promise.all([
    party("test-small-input", 1),
    party("test-input-as-large", SHORT_MEMORY_RECORDS),
  ]);
  const warned = mockState.warnings.filter((m) =>
    m.startsWith("This run may run out of memory before it finishes: "),
  );
  expect(warned).toEqual([
    expect.stringContaining(
      "matching the up to 4,000,000 values your partner sends for a linkage " +
        "key needs about 1.59 GB of memory, and this container's limit is " +
        "1.00 GB",
    ),
  ]);
}, 20_000);

test("a partner's round counts the columns this party shares, as the warning before contact does", async () => {
  mockState.memoryReadings = { ...SHORT_MEMORY, containerLimitBytes: 0.5e9 };
  vi.mocked(runExchange).mockImplementation((async (
    _conn: unknown,
    _role: unknown,
    _prepared: unknown,
    options: { checkPartnerRoundCapacity?: (values: number) => void },
  ) => {
    // As large as this party's own round, which the warning before contact
    // stated; then larger, and over the limit only with the columns.
    options.checkPartnerRoundCapacity?.(1_000);
    options.checkPartnerRoundCapacity?.(100_000);
    return defaultRunExchange();
  }) as never);
  const party = (loggerName: string, prepared: PreparedExchange) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared,
      output: undefined,
      verbosity: -1,
      loggerName,
    });
  await Promise.all([
    party("test-shares-none", { ...minimalPrepared, rowCount: 1 }),
    party("test-shares-wide", preparedSharing("x".repeat(100_000))),
  ]);
  const warned = mockState.warnings.filter((m) =>
    m.startsWith("This run may run out of memory before it finishes: "),
  );
  expect(warned).toEqual([
    expect.stringContaining(
      "your 1,000 records and the columns you share need about 0.67 GB",
    ),
    "This run may run out of memory before it finishes: matching the up to " +
      "100,000 values your partner sends for a linkage key, with the columns " +
      "you share, needs about 0.70 GB of memory, and this container's limit " +
      "is 0.50 GB. If it does, give the container more memory, share fewer " +
      "columns, or ask your partner to split their input into smaller files.",
  ]);
}, 20_000);

/**
 * Run one party of a signed, no-record exchange through preflightRun and then
 * runProtocol, exactly as a command handler does: the opened stream and the
 * preflight's signingWithoutRecordWarned and undeclaredColumnsWarned both
 * thread into runProtocol so its own pass does not repeat either warning.
 */
async function runSigningPartyWithPreflight(
  keyFilePath: string,
  name: string,
  prepared: PreparedExchange = minimalPrepared,
): Promise<unknown> {
  const connection = {
    channel: "filedrop" as const,
    path: dropDir,
    options: TWO_PARTY_OPTIONS,
  };
  const auth = { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) };
  const signing = signingPersistFixture();
  const { eventStream, signingWithoutRecordWarned, undeclaredColumnsWarned } =
    await preflightRun({
      connection,
      auth,
      prepared,
      output: undefined,
      signing,
      writeRecord: false,
      verbosity: -1,
      loggerName: name,
      eventStream: undefined,
    });
  return runProtocol({
    connection,
    auth,
    prepared,
    output: undefined,
    verbosity: -1,
    loggerName: name,
    writeRecord: false,
    fileSyncRuntime: { eventStream },
    signing,
    signingWithoutRecordWarned,
    undeclaredColumnsWarned,
  });
}

test(
  "a successful run emits the warning once, not once per preflightRun/runProtocol pass",
  { timeout: 20_000 },
  async () => {
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    const [resultA, resultB] = await Promise.allSettled([
      runSigningPartyWithPreflight(keyFileA, "test-a"),
      runSigningPartyWithPreflight(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("fulfilled");
    expect(resultB.status).toBe("fulfilled");

    // One per party -- not two, which a repeat from runProtocol's own pass
    // over the same run would produce.
    expect(
      mockState.warnings.filter((m) => m === SIGNING_WITHOUT_RECORD_WARNING),
    ).toHaveLength(2);
  },
);

test(
  "a full exchange run emits the undeclaredColumns warning exactly once per party",
  { timeout: 20_000 },
  async () => {
    // Same shape as the signing-warning test above, with an undeclared
    // column riding on the prepared exchange instead: preflightRun's own
    // pass must be the one that warns, and runProtocol's pass (fed
    // undeclaredColumnsWarned back) must not repeat it.
    const undeclaredColumns = ["notes"];
    const notice =
      undeclaredColumnsNotice({ ...minimalPrepared, undeclaredColumns }) ?? "";
    const prepared = { ...minimalPrepared, undeclaredColumns };
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    const [resultA, resultB] = await Promise.allSettled([
      runSigningPartyWithPreflight(keyFileA, "test-a", prepared),
      runSigningPartyWithPreflight(keyFileB, "test-b", prepared),
    ]);
    expect(resultA.status).toBe("fulfilled");
    expect(resultB.status).toBe("fulfilled");

    // One per party -- not two, which a repeat from runProtocol's own pass
    // over the same run would produce.
    expect(mockState.infos.filter((m) => m === notice)).toHaveLength(2);
  },
);

// --- Signal and error handler recovery paths ---------------------------------
//
// SIGINT/SIGTERM tests mock process.exit so the handlers can run to completion
// without terminating the test process. vi.spyOn returns undefined rather than
// never, letting the async handler resolve normally. Each test restores the
// spy in a try/finally block for isolation.
//
// The recovery-message test does not need process.exit: runProtocol throws on
// errors and the test asserts on the rejected promise plus the captured log
// output. The runExchange mock is replaced so the first call (for whichever
// party becomes the first to reach runExchange) rejects with a synthetic
// transport error after the key exchange has rotated the secret, exercising the catch block
// in runProtocol that logs the recovery hint.

test("runProtocol suppresses the generic advisory when a marked error is wrapped via `cause`", async () => {
  // The markStatesItsOwnNextStep mark is sometimes attached to an inner
  // error that a later catch wraps with `new Error(..., { cause: innerErr })`.
  // The runProtocol catch walks the cause chain so the wrap does not lose the
  // suppression. This test simulates that wrap by having runExchange throw a
  // wrapped error whose `cause` holds the mark.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  async function waitForRotationThenThrowWrapped(): Promise<never> {
    await waitForBothKeysRotated(keyFileA, keyFileB);
    const inner = markStatesItsOwnNextStep(new Error("inner tagged failure"));
    throw new Error(`outer wrap: ${inner.message}`, { cause: inner });
  }
  vi.mocked(runExchange)
    .mockImplementationOnce(waitForRotationThenThrowWrapped)
    .mockImplementationOnce(waitForRotationThenThrowWrapped);

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  const [resultA, resultB] = await Promise.allSettled([pA, pB]);
  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");

  // Neither generic advisory should fire: the mark is on the inner error,
  // not the outer wrap, but the cause walker finds it anyway.
  expectNoGenericRecoveryAdvisory(mockState.errors);
}, 20_000);

test("runProtocol marks the key-file path when the rotated token cannot be saved, and maps to exit 69", async () => {
  // The refusal names the operator's own key file, so it marks that path and
  // the display sink shows it as they typed it rather than doubling every
  // separator. The fixture path holds backslashes off Windows too, where a
  // backslash is a legal filename character, so a missed mark is visible
  // wherever the suite runs. The cluster's other sinks are driven in
  // test/unit/operatorPathMarks.test.ts.
  const keyFileA =
    process.platform === "win32"
      ? path.join(tmpDir, "alcove", "a.key")
      : path.join(tmpDir, "C:\\alcove\\a.key");
  fs.mkdirSync(path.dirname(keyFileA), { recursive: true });
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  mockState.unwritableKeyFilePath = keyFileA;

  // A starts first and B only once A's hello is in place, so A is the
  // responder, whose save follows the initiator's.
  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  await waitForFirstPartyHello(dropDir);
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  const [resultA] = await Promise.allSettled([pA, pB]);
  expect(resultA.status).toBe("rejected");
  const thrown = (resultA as PromiseRejectedResult).reason as Error;
  expect(thrown.message).toContain("could not be saved to");
  expect(
    (operatorSuppliedSpans(thrown, thrown.message) ?? [])
      .filter((span) => span.operatorSupplied)
      .map((span) => span.text),
  ).toContain(keyFileA);

  // The initiator kept the secret the run used, so the refusal exits with the
  // code a retry clears, through the real command exit mapper.
  const exitSpy = captureProcessExit();
  try {
    await expect(
      runOrExit("test-a", () => Promise.reject(thrown)),
    ).rejects.toThrow("exit:69");
    expect(exitSpy).toHaveBeenCalledWith(69);
  } finally {
    exitSpy.mockRestore();
  }
}, 20_000);

test("runProtocol suppresses the generic advisory for a terminal FrameSizeExceededError", async () => {
  // A terminal transport/directory UsageError thrown during the data exchange
  // reaches the catch with tokenRotated=true, where the generic "retry without
  // re-inviting" advisory would otherwise fire and contradict the error's own
  // terminal refusal. FrameSizeExceededError has a class-level
  // markStatesItsOwnNextStep mark, so the hint-walker must suppress the generic
  // advisory -- this pins that the class-level mark is honored end to end, not
  // just the per-instance marks the other tests cover.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  async function waitForRotationThenThrowFrameSize(): Promise<never> {
    await waitForBothKeysRotated(keyFileA, keyFileB);
    throw new FrameSizeExceededError("inbound frame exceeds the cap");
  }
  vi.mocked(runExchange)
    .mockImplementationOnce(waitForRotationThenThrowFrameSize)
    .mockImplementationOnce(waitForRotationThenThrowFrameSize);

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  const [resultA, resultB] = await Promise.allSettled([pA, pB]);
  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");

  // The terminal error's class mark suppresses both generic advisory lines.
  expectNoGenericRecoveryAdvisory(mockState.errors);
}, 20_000);

test.each([
  {
    fault: "the reply-cap check, whose message states its step",
    raise: () =>
      markStatesItsOwnNextStep(
        new InternalConsistencyError(
          "server: single-pass built a reply of 4096 byte(s), above the 2048 " +
            "byte(s) both parties derive from their declared sizes. The " +
            "exchange cannot proceed; report it with this message.",
        ),
      ),
  },
  {
    fault: "a guard whose message states only the failed condition",
    raise: () => new InternalConsistencyError("runKex: psk must be 32 bytes"),
  },
])(
  "runProtocol suppresses the generic advisory for $fault",
  async ({ raise }) => {
    // An internal fault can fire mid-data-exchange, so it reaches the catch with
    // tokenRotated=true -- the one window where the generic "retry without
    // re-inviting" advisory does fire -- and a retry rebuilds the same state and
    // refuses it again. The advisory is suppressed whether the fault's message
    // states its own report-it step or the command boundary supplies it.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    async function waitForRotationThenThrowInternalFault(): Promise<never> {
      await waitForBothKeysRotated(keyFileA, keyFileB);
      throw raise();
    }
    vi.mocked(runExchange)
      .mockImplementationOnce(waitForRotationThenThrowInternalFault)
      .mockImplementationOnce(waitForRotationThenThrowInternalFault);

    const pA = runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    });
    const pB = runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    });

    const [resultA, resultB] = await Promise.allSettled([pA, pB]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    // The fault itself still propagates to the command boundary, which maps the
    // class to exit 70: the suppression removes the contradicting line, not the
    // guidance.
    expect((resultA as PromiseRejectedResult).reason).toBeInstanceOf(
      InternalConsistencyError,
    );
    expectNoGenericRecoveryAdvisory(mockState.errors);
  },
  20_000,
);

test.each([
  {
    failure: "a partner or terms refusal",
    raise: () =>
      new ProtocolRefusalError(
        "the partner's linkage terms are incompatible with this party's",
      ),
    code: 76,
    advisory: false,
  },
  {
    failure: "a transport failure",
    raise: () =>
      new ConnectionError("the exchange server went away", "transport"),
    code: 69,
    advisory: true,
  },
])(
  "runProtocol after rotation, for $failure, gives the step its exit code states",
  async ({ raise, code, advisory }) => {
    // Both fail after the token rotated, the window the generic "retry without
    // re-inviting" advisory prints in. A refusal exits 76, whose step is to
    // contact the partner, so the advisory is replaced by that fixed step; a
    // transport failure exits 69 and keeps the advisory.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

    async function waitForRotationThenThrow(): Promise<never> {
      await waitForBothKeysRotated(keyFileA, keyFileB);
      throw raise();
    }
    vi.mocked(runExchange)
      .mockImplementationOnce(waitForRotationThenThrow)
      .mockImplementationOnce(waitForRotationThenThrow);

    const run = (keyFilePath: string, loggerName: string) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName,
      });
    const [resultA, resultB] = await Promise.allSettled([
      run(keyFileA, "test-a"),
      run(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    const reason = (resultA as PromiseRejectedResult).reason;
    expect(exitCodeForError(reason)).toBe(code);
    expect(
      mockState.errors.some((m) =>
        m.includes("Retry the exchange with the same key file"),
      ),
    ).toBe(advisory);
    expect(
      renderFailureForOperator(reason).endsWith(PARTNER_REFUSED_NEXT_STEP),
    ).toBe(!advisory);
  },
  20_000,
);

test("runProtocol after rotation prints no retry line beneath a terms-change refusal", async () => {
  // An unattended run that meets its partner's changed terms refuses them and
  // writes them as a proposal. The refusal states its own next step (apply the
  // proposal), so the generic "retry without re-inviting" advisory, which a
  // retry against the same changed terms cannot satisfy, is not printed.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const refuseChangeAfterRotation =
    (keyPath: string, configPath: string) => async (): Promise<never> => {
      await waitForBothKeysRotated(keyFileA, keyFileB);
      const terms = getDefaultLinkageTerms("Partner");
      await termsChangeHandler({
        configPath,
        configured: { linkageTerms: terms },
        fileIdentity: terms.identity,
        keyStore: fileKeyStore(keyPath),
        interactive: false,
        standing: "established",
        log: getLogger("terms-change"),
      })({
        delta: {
          received: { added: ["county"], removed: [] },
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        partnerTerms: terms,
        adoptedTerms: terms,
        continuable: true,
      });
      throw new Error("the terms-change handler did not refuse");
    };
  vi.mocked(runExchange)
    .mockImplementationOnce(
      refuseChangeAfterRotation(keyFileA, path.join(tmpDir, "a.yaml")),
    )
    .mockImplementationOnce(
      refuseChangeAfterRotation(keyFileB, path.join(tmpDir, "b.yaml")),
    );

  const run = (keyFilePath: string, loggerName: string) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName,
    });
  const [resultA, resultB] = await Promise.allSettled([
    run(keyFileA, "test-a"),
    run(keyFileB, "test-b"),
  ]);
  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  const reason = (resultA as PromiseRejectedResult).reason;
  expect(reason).toBeInstanceOf(OperatorConfigError);
  expect(
    mockState.errors.some((m) =>
      m.includes("Retry the exchange with the same key file"),
    ),
  ).toBe(false);
  const rendered = renderFailureForOperator(reason);
  expect(rendered).not.toContain("\\x0a");
  // Which party's mock ran first is not fixed, so the paths are read by shape.
  const lines = rendered.split("\n");
  expect(lines).toHaveLength(3);
  expect(lines[1]).toBe(
    `${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them:`,
  );
  expect(lines[2]).toMatch(
    /^ {2}alcove terms apply --config-file=\S+\.yaml"? --key-file=\S+\.key"? "?@\S+\.proposed-terms"?$/,
  );
}, 20_000);

test.each([
  {
    failure: "a partner frame outside the message contract",
    raise: () =>
      new ConnectionError(
        "the partner sent a frame above the inbound bound",
        "protocol",
      ),
    code: 76,
    nextStep: PARTNER_REFUSED_NEXT_STEP,
    advisory: undefined,
  },
  {
    failure: "an internal fault",
    raise: () => new InternalConsistencyError("runKex: psk must be 32 bytes"),
    code: 70,
    nextStep: INTERNAL_FAULT_NEXT_STEP,
    advisory: undefined,
  },
  {
    failure: "an authentication failure",
    raise: () => new AuthenticationError("key exchange authentication failed"),
    code: 77,
    nextStep: undefined,
    advisory: "fails the same way. Ask your partner for a new invitation",
  },
  {
    failure: "a transport failure",
    raise: () =>
      new ConnectionError("the exchange directory went away", "transport"),
    code: 69,
    nextStep: undefined,
    advisory: undefined,
  },
])(
  "runProtocol states no rotated token after a key-exchange failure, only the step an authentication failure needs, for $failure",
  async ({ raise, code, nextStep, advisory }) => {
    // Both sides store the next secret at the terms exchange, which follows
    // the key exchange, so a failure in the key exchange rotates nobody. An
    // authentication failure has no fixed step, and its line states the
    // exit-77 step: no retry.
    const keyFileA = path.join(tmpDir, "a.key");
    const keyFileB = path.join(tmpDir, "b.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
    // Each side raises only once both have started the key exchange: one
    // side failing first leaves an abort marker, and a partner that reads it
    // before starting ends on that instead, with no key exchange to advise on.
    let started = 0;
    let bothStarted: () => void = () => {};
    const bothInKeyExchange = new Promise<void>((resolve) => {
      bothStarted = resolve;
    });
    vi.mocked(authenticateConnection).mockImplementation(async () => {
      started += 1;
      if (started === 2) bothStarted();
      await bothInKeyExchange;
      throw raise();
    });

    const run = (keyFilePath: string, loggerName: string) =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName,
      });
    const [resultA, resultB] = await Promise.allSettled([
      run(keyFileA, "test-a"),
      run(keyFileB, "test-b"),
    ]);
    expect(resultA.status).toBe("rejected");
    expect(resultB.status).toBe("rejected");
    const reason = (resultA as PromiseRejectedResult).reason;
    expect(exitCodeForError(reason)).toBe(code);
    expect(fixedNextStep(reason)).toBe(nextStep);
    if (advisory !== undefined)
      expect(mockState.errors.filter((m) => m.includes(advisory))).toHaveLength(
        2,
      );
    expectNoGenericRecoveryAdvisory(mockState.errors);
  },
  20_000,
);

test("runProtocol suppresses the generic advisory for the invitation-term divergence refusal", async () => {
  // The binding refuses at the terms exchange, inside the data exchange and so
  // after the token has rotated -- the window where the generic "retry without
  // re-inviting" advisory fires. A retry re-runs the same refusal against the
  // same invitation, so the advisory would tell an operator to loop; the
  // refusal's own message prescribes the step that ends it, obtaining an
  // invitation declaring what the partner will run.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  async function waitForRotationThenThrowDivergence(): Promise<never> {
    await waitForBothKeysRotated(keyFileA, keyFileB);
    throw new InvitationTermDivergenceError(
      "the partner presented linkage terms that contradict the invitation " +
        "this acceptance consented to",
    );
  }
  vi.mocked(runExchange)
    .mockImplementationOnce(waitForRotationThenThrowDivergence)
    .mockImplementationOnce(waitForRotationThenThrowDivergence);

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  const [resultA, resultB] = await Promise.allSettled([pA, pB]);
  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  // The refusal itself still reaches the command boundary, which renders its own
  // remedy: the suppression removes the contradicting line, not the guidance.
  expect((resultA as PromiseRejectedResult).reason).toBeInstanceOf(
    InvitationTermDivergenceError,
  );
  expectNoGenericRecoveryAdvisory(mockState.errors);
}, 20_000);

test("runProtocol logs recovery message when an error occurs after tokenRotated=true", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  // Throwing from both sides keeps the test deterministic: every protocol call
  // exercises the recovery-log catch branch in runProtocol.
  async function waitForRotationThenThrow(): Promise<never> {
    await waitForBothKeysRotated(keyFileA, keyFileB);
    throw new Error("simulated transport error after token rotation");
  }

  vi.mocked(runExchange)
    .mockImplementationOnce(waitForRotationThenThrow)
    .mockImplementationOnce(waitForRotationThenThrow);

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  const [resultA, resultB] = await Promise.allSettled([pA, pB]);
  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  expect((resultA as PromiseRejectedResult).reason.message).toContain(
    "simulated transport error",
  );
  expect((resultB as PromiseRejectedResult).reason.message).toContain(
    "simulated transport error",
  );

  expect(
    mockState.errors.some((m) =>
      m.includes("shared secret was already rotated and saved"),
    ),
  ).toBe(true);
}, 20_000);

test.skipIf(process.platform === "win32")(
  "runProtocol suppresses the generic authStarted advisory when the thrown error already holds the specific saveKeyFile recovery hint",
  async () => {
    // When saveKeyFile fails, runProtocol throws a wrapped error whose message
    // already says "authentication succeeded and the shared token was rotated,
    // but the updated token could not be saved...". The generic authStarted
    // advisory ("the partner may have already derived...while this side did
    // not") contradicts this: it understates a definite local rotation. The
    // wrapped error is marked with markStatesItsOwnNextStep to suppress it.
    //
    // To force saveKeyFile to fail AFTER the key exchange rotates (not at the
    // pre-flight in runProtocol), this uses a keyFilePath pre-flight accepts (a
    // non-existent regular file path) but obstructs saveKeyFile's temp path
    // first, isolating the failure to saveKeyFile while leaving pre-flight green.
    //
    // Gated on POSIX: Windows `unlinkSync` on a directory can return EACCES,
    // EPERM, or "operation not permitted" depending on filesystem driver and
    // permissions; the existing saveKeyFile error path is uniform under
    // POSIX-style errno but not portable enough to assert against on Windows
    // without a separate fixture.
    const keyFileA = path.join(tmpDir, "a.key");
    saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
    const bogusKeyFile = path.join(tmpDir, "b.key");
    obstructKeyFileTemp(bogusKeyFile);

    const dropConfig = {
      channel: "filedrop" as const,
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    };

    // B starts first (becomes responder) so that B's saveKeyFile failure
    // happens after the key exchange completes but before B's runExchange is reached.
    const bPromise = runProtocol({
      connection: {
        ...dropConfig,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(bogusKeyFile) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    });

    // Wait for B's hello so A joins as the initiator.
    await waitForFirstPartyHello(dropDir);

    const aPromise = runProtocol({
      connection: {
        ...dropConfig,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    });

    const [, resultB] = await Promise.allSettled([aPromise, bPromise]);
    expect(resultB.status).toBe("rejected");
    const msg = ((resultB as PromiseRejectedResult).reason as Error).message;
    // The thrown error holds the saveKeyFile-specific recovery hint.
    expect(msg).toContain(
      "authentication succeeded and the shared token was rotated",
    );
    expect(msg).toContain(
      "Your partner saved the new token and kept the one this run used",
    );
    // Neither generic catch-block advisory must fire: both would contradict the
    // wrapped error message.
    expectNoGenericRecoveryAdvisory(mockState.errors);
  },
  20_000,
);

test("runProtocol logs an 'error in flight when SIGINT arrived' error when interrupted", async () => {
  // When the signal arrives mid-runExchange and the caller swallows the
  // resulting error (so the CLI handler's process.exit(69) does not race the
  // signal handler's process.exit(130)), the in-flight error must still be
  // reported at error level so its diagnostic information is not lost even
  // under `--log-level=error`.
  const exitSpy = recordProcessExit();

  let rejectA!: (err: Error) => void;
  let rejectB!: (err: Error) => void;
  vi.mocked(runExchange)
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectA = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectB = reject;
        }),
    );

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  try {
    await vi.waitFor(
      () =>
        expect(vi.mocked(runExchange).mock.calls.length).toBeGreaterThanOrEqual(
          2,
        ),
      { timeout: 10_000 },
    );
    process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 2);

    rejectA(
      withCommandsToCopy(new Error("synthetic transport failure"), [
        "alcove synthetic",
      ]),
    );
    rejectB(new Error("synthetic transport failure"));

    await Promise.allSettled([pA, pB]);

    // The error text must reference both the signal name and the original
    // error message so that a user can correlate the two.
    expect(
      mockState.errors.some(
        (m) =>
          m.includes("SIGINT") && m.includes("synthetic transport failure"),
      ),
    ).toBe(true);
    expect(
      mockState.errors.some((m) =>
        m.endsWith("synthetic transport failure\n  alcove synthetic"),
      ),
    ).toBe(true);
  } finally {
    exitSpy.mockRestore();
  }
}, 20_000);

test("runProtocol sanitizes a hostile cause chain in the signal in-flight log", async () => {
  // The in-flight error is swallowed on the signal path (the process exits on
  // the signal), so this log is the only place its cause shows. A hostile
  // cause -- a partner-chosen message-file path containing control/ANSI bytes
  // -- must be neutralized here, and the chain shown, like the per-command
  // catches.
  const exitSpy = recordProcessExit();

  let rejectA!: (err: Error) => void;
  let rejectB!: (err: Error) => void;
  vi.mocked(runExchange)
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectA = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectB = reject;
        }),
    );

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  try {
    await vi.waitFor(
      () =>
        expect(vi.mocked(runExchange).mock.calls.length).toBeGreaterThanOrEqual(
          2,
        ),
      { timeout: 10_000 },
    );
    process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 2);

    const hostile = () =>
      new Error("transport failed", {
        cause: new Error(
          "ENOENT: no such file or directory, open '/drop/\x1b[31mEVIL\nFAKE.json'",
        ),
      });
    rejectA(hostile());
    rejectB(hostile());

    await Promise.allSettled([pA, pB]);

    const inFlight = mockState.errors.find(
      (m) => m.includes("SIGINT") && m.includes("caused by:"),
    );
    expect(inFlight).toBeDefined();
    expect(inFlight).toContain("\\x1b[31mEVIL\\x0aFAKE.json");
    expect(inFlight).not.toContain("\x1b");
  } finally {
    exitSpy.mockRestore();
  }
}, 20_000);

test("runProtocol states the command that applies a terms proposal in the signal in-flight log", async () => {
  const exitSpy = recordProcessExit();

  let rejectA!: (err: Error) => void;
  let rejectB!: (err: Error) => void;
  vi.mocked(runExchange)
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectA = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectB = reject;
        }),
    );

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  try {
    await vi.waitFor(
      () =>
        expect(vi.mocked(runExchange).mock.calls.length).toBeGreaterThanOrEqual(
          2,
        ),
      { timeout: 10_000 },
    );
    process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 2);

    const command =
      "alcove terms apply --config-file=b.yaml --key-file=b.key @b.proposed-terms";
    const cause = {
      kind: "terms-change-not-taken",
      reason: "unattended",
    } as const;
    rejectA(
      markTermsApplyCommand(
        markFailureCause(
          new OperatorConfigError(failureCauseSentence(cause)),
          cause,
        ),
        command,
      ),
    );
    rejectB(new Error("synthetic transport failure"));

    await Promise.allSettled([pA, pB]);

    expect(
      mockState.errors.filter((m) =>
        m.startsWith("error in flight when SIGINT arrived"),
      ),
    ).toContain(
      "error in flight when SIGINT arrived: " +
        `${failureCauseSentence(cause)}\n` +
        `${CONFIGURED_TERMS_PLAN} To apply theirs, review and apply them:\n` +
        `  ${command}`,
    );
  } finally {
    exitSpy.mockRestore();
  }
}, 20_000);

test("SIGINT logs recovery message when tokenRotated=true", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const exitSpy = recordProcessExit();

  let rejectA!: (err: Error) => void;
  let rejectB!: (err: Error) => void;

  vi.mocked(runExchange)
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectA = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectB = reject;
        }),
    );

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  try {
    await vi.waitFor(
      () => {
        // warnOnPermissive off: the load-time check runs a subprocess per call
        // on Windows, and this poll runs beside the two parties it is waiting
        // on, whose rendezvous is the thing that must make progress.
        const opts = { warnOnPermissive: false };
        expect(loadKeyFile(keyFileA, opts)?.sharedSecret).not.toBe(TOKEN_A);
        expect(loadKeyFile(keyFileB, opts)?.sharedSecret).not.toBe(TOKEN_A);
      },
      { timeout: 10_000 },
    );

    process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 2);

    // Both saved: the initiator cannot tell whether its partner did, and the
    // responder can. Each states the failure site's wording.
    const saved =
      "The shared secret was already rotated and saved before the exchange " +
      "was interrupted.";
    expect(mockState.warnings).toEqual(
      expect.arrayContaining([
        `${saved} Retry the exchange with the same key file; if ` +
          "authentication fails on retry, ask your partner for a new " +
          "invitation.",
        `${saved} Your partner saved it too, so retry the exchange with the ` +
          "same key file.",
      ]),
    );
  } finally {
    exitSpy.mockRestore();
    rejectA?.(new Error("test cleanup"));
    rejectB?.(new Error("test cleanup"));
    await Promise.allSettled([pA, pB]);
  }
}, 20_000);

test("SIGINT mid-synchronize exits with 130 and cleans up the hello file (started=false branch)", async () => {
  // Distinct from the SIGINT-mid-runExchange test: a single party is started
  // so no peer arrives, leaving synchronize() in waitForPeer indefinitely.
  // The party reaches `opened=true` but never `started=true`, so doCleanup
  // takes the started=false branch and conn.stop() is skipped. The hello
  // file written by synchronize() must be cleaned up by conn.cleanup()
  // before process.exit(130) is called.
  //
  // "Before" is read off the exit itself: the spy captures the drop directory as
  // it stands at the instant the handler calls exit, which is the ordering the
  // case is about. A directory read taken later, once the interrupted run has
  // been polled to completion, is satisfied by a cleanup that finished after the
  // exit too, and so cannot support that claim.
  let helloFilesAtExit: string[] | undefined;
  const exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => {
    if (code === 130 && helloFilesAtExit === undefined)
      helloFilesAtExit = fs
        .readdirSync(dropDir)
        .filter((f) => /-hello-\d+\.json$/.test(f));
    return undefined as never;
  });

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 1 },
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });

  try {
    // Hello file present in dropDir confirms synchronize() reached waitForPeer.
    // No mocked runExchange call expected: signal must arrive before that step.
    await vi.waitFor(
      () => {
        const entries = fs
          .readdirSync(dropDir)
          .filter((f) => /-hello-\d+\.json$/.test(f));
        expect(entries.length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 10_000 },
    );
    expect(vi.mocked(runExchange).mock.calls.length).toBe(0);

    process.emit("SIGINT");
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(130), {
      timeout: 5_000,
    });

    // Cleanup ran before the exit and the hello file is gone -- otherwise a
    // retry would trip the "preexisting hello or lock files" guard.
    expect(helloFilesAtExit).toEqual([]);
  } finally {
    exitSpy.mockRestore();
    await Promise.allSettled([pA]);
  }
}, 20_000);

test("logs a close failure at debug when the open completes after cleanup began", async () => {
  // SIGINT arrives while conn.open() is still awaited, so cleanup starts with
  // the run not yet marked opened and the open resolves while cleanup is
  // between layer closes. The connection did open, so the close failure takes
  // the opened run's line, at debug: the operator has nothing to do about it.
  const exitSpy = recordProcessExit();
  let openReached = false;
  let releaseOpen!: () => void;
  const openHeld = new Promise<void>((resolve) => {
    releaseOpen = resolve;
  });
  const realOpen = FileSyncConnection.prototype.open;
  const openSpy = vi
    .spyOn(FileSyncConnection.prototype, "open")
    .mockImplementation(async function (
      this: FileSyncConnection,
      config: Parameters<FileSyncConnection["open"]>[0],
    ) {
      await realOpen.call(this, config);
      openReached = true;
      await openHeld;
    });
  const closeSpy = vi
    .spyOn(FileSyncConnection.prototype, "close")
    .mockImplementation(async () => {
      releaseOpen();
      // Yield past the released open()'s continuation so the run is marked
      // opened before this rejection reaches the cleanup catch.
      await new Promise((resolve) => setImmediate(resolve));
      throw new Error("teardown failed");
    });

  const p = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 1 },
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });

  try {
    await vi.waitFor(() => expect(openReached).toBe(true), { timeout: 5_000 });
    process.emit("SIGINT");
    await vi.waitFor(
      () =>
        expect(
          mockState.debugs.some((m) =>
            m.includes("failed to close connection during cleanup"),
          ),
        ).toBe(true),
      { timeout: 5_000 },
    );
    await awaitSignalExits(exitSpy, 130, 1);
    expect(mockState.warnings.some((m) => m.includes("during cleanup"))).toBe(
      false,
    );
  } finally {
    openSpy.mockRestore();
    closeSpy.mockRestore();
    exitSpy.mockRestore();
    releaseOpen();
    await Promise.allSettled([p]);
  }
}, 20_000);

test("SIGTERM logs recovery message when tokenRotated=true", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const exitSpy = recordProcessExit();

  let rejectA!: (err: Error) => void;
  let rejectB!: (err: Error) => void;

  vi.mocked(runExchange)
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectA = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectB = reject;
        }),
    );

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  try {
    await vi.waitFor(
      () => {
        // warnOnPermissive off: the load-time check runs a subprocess per call
        // on Windows, and this poll runs beside the two parties it is waiting
        // on, whose rendezvous is the thing that must make progress.
        const opts = { warnOnPermissive: false };
        expect(loadKeyFile(keyFileA, opts)?.sharedSecret).not.toBe(TOKEN_A);
        expect(loadKeyFile(keyFileB, opts)?.sharedSecret).not.toBe(TOKEN_A);
      },
      { timeout: 10_000 },
    );

    process.emit("SIGTERM");
    await awaitSignalExits(exitSpy, 143, 2);

    expect(
      mockState.warnings.some((m) =>
        m.includes("shared secret was already rotated and saved"),
      ),
    ).toBe(true);
  } finally {
    exitSpy.mockRestore();
    rejectA?.(new Error("test cleanup"));
    rejectB?.(new Error("test cleanup"));
    await Promise.allSettled([pA, pB]);
  }
}, 20_000);

// --- SIGINT/SIGTERM exit-code race ------------------------------------------
//
// A signal-induced cleanup can make runExchange throw, and a runProtocol
// that propagated that error would let the CLI handler's process.exit(69)
// preempt the signal handler's process.exit(130/143). runProtocol detects
// signalReceived and resolves instead, so the CLI handler never enters its
// own exit path.

test("runProtocol resolves (does not reject) when interrupted by SIGINT mid-runExchange", async () => {
  const exitSpy = recordProcessExit();

  let rejectA!: (err: Error) => void;
  let rejectB!: (err: Error) => void;
  vi.mocked(runExchange)
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectA = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectB = reject;
        }),
    );

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  try {
    await vi.waitFor(
      () =>
        expect(vi.mocked(runExchange).mock.calls.length).toBeGreaterThanOrEqual(
          2,
        ),
      { timeout: 10_000 },
    );
    process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 2);

    // Simulate the production scenario: doCleanup closes the connection, so a
    // real runExchange would throw. We force that here by rejecting the mock
    // after the signal has been delivered.
    rejectA(new Error("synthetic post-signal failure"));
    rejectB(new Error("synthetic post-signal failure"));

    const [resultA, resultB] = await Promise.allSettled([pA, pB]);
    // Both runProtocol calls must resolve, not reject. A reject here would
    // mean the CLI handler's catch would fire and call process.exit(69),
    // racing the signal handler's 130.
    expect(resultA.status).toBe("fulfilled");
    expect(resultB.status).toBe("fulfilled");
    for (const result of [resultA, resultB])
      if (result.status === "fulfilled")
        expect(result.value.outcome).toBe("interrupted");
  } finally {
    exitSpy.mockRestore();
  }
}, 20_000);

test("runProtocol resolves (does not reject) when interrupted by SIGTERM mid-runExchange", async () => {
  const exitSpy = recordProcessExit();

  let rejectA!: (err: Error) => void;
  let rejectB!: (err: Error) => void;
  vi.mocked(runExchange)
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectA = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<never>((_, reject) => {
          rejectB = reject;
        }),
    );

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });

  try {
    await vi.waitFor(
      () =>
        expect(vi.mocked(runExchange).mock.calls.length).toBeGreaterThanOrEqual(
          2,
        ),
      { timeout: 10_000 },
    );
    process.emit("SIGTERM");
    await awaitSignalExits(exitSpy, 143, 2);

    rejectA(new Error("synthetic post-signal failure"));
    rejectB(new Error("synthetic post-signal failure"));

    const [resultA, resultB] = await Promise.allSettled([pA, pB]);
    expect(resultA.status).toBe("fulfilled");
    expect(resultB.status).toBe("fulfilled");
    for (const result of [resultA, resultB])
      if (result.status === "fulfilled")
        expect(result.value.outcome).toBe("interrupted");
  } finally {
    exitSpy.mockRestore();
  }
}, 20_000);

// --- Application-layer AEAD encryption ----------------------------------------

test("authenticated exchange runs through EncryptedMessageConnection: wire bytes are binary AEAD frames, not cleartext", async () => {
  // After the key exchange, runProtocol must wrap mc in EncryptedMessageConnection
  // and run the PSI exchange through it. Asserted at the wire level: at least one
  // PSI frame written to the drop directory is an encrypted binary AEAD frame, the
  // cleartext probe never appears on the wire, and the peer decrypts the frame
  // back to its original form (a real AES-GCM round-trip, not a no-op
  // pass-through). FileSyncConnection and authenticateConnection are real here,
  // so the session key, the per-direction keys, and the envelopes are genuine.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  // A distinctive cleartext probe; if it ever crossed the wire in cleartext the
  // raw-bytes substring check below would catch it. It rides the encrypted
  // channel, so it must never appear in any written frame.
  const CANARY = "ALCOVE_CLEARTEXT_CANARY_!do-not-leak!";

  // Capture every byte the transport writes, at write time, before the peer's
  // poller can consume and delete the file (reading the directory afterwards
  // would race that deletion). vi.spyOn calls through to the real put().
  const putSpy = vi.spyOn(LocalFSClient.prototype, "put");

  // Coordinate the two mocked runExchange invocations: the initiator sends one
  // PSI frame through the encrypted connection it was handed, the responder
  // receives and decrypts it. The initiator waits for the responder to consume
  // before returning, so neither party's doCleanup sweeps the frame mid-flight.
  // The decorator pairs the initiator's send key with the responder's receive
  // key, so this direction also exercises the role-keyed HKDF derivation.
  let received: unknown;
  let signalConsumed!: () => void;
  const consumed = new Promise<void>((resolve) => {
    signalConsumed = resolve;
  });

  async function encryptingExchange(
    conn: {
      send: (d: unknown) => Promise<void>;
      receive: () => Promise<unknown>;
    },
    role: "initiator" | "responder",
  ): Promise<unknown> {
    if (role === "initiator") {
      await conn.send({ probe: CANARY });
      await consumed;
    } else {
      received = await conn.receive();
      signalConsumed();
    }
    return {
      associationTable: [[], []],
      partnerPayload: {},
      matching: STUB_MATCHING,
    };
  }

  vi.mocked(runExchange).mockImplementation(encryptingExchange as never);

  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);

    // 1. The peer decrypted the frame back to the exact object that was sent:
    //    the decorator performed a real AES-GCM round-trip, not a pass-through.
    expect(received).toEqual({ probe: CANARY });

    // Collect every non-empty body the transport wrote, normalized to its
    // on-disk bytes. A protocol frame is written either as a single Buffer (a
    // hello or ack) or, for a message, as a [header, payload] chunk list
    // (FileSyncConnection.send streams the 10-byte header and payload as two
    // chunks rather than concatenating them). Assert every src is one of
    // those two shapes -- never a string or a stream -- so a future write
    // that smuggled bytes fails this test loudly instead of silently.
    const writtenSrcs = putSpy.mock.calls.map((call) => call[0]);
    const wireBuffers: Buffer[] = [];
    for (const src of writtenSrcs) {
      let buf: Buffer;
      if (Buffer.isBuffer(src)) {
        buf = src;
      } else {
        expect(
          Array.isArray(src) && src.every((part) => part instanceof Uint8Array),
        ).toBe(true);
        buf = Buffer.concat(src as Uint8Array[]);
      }
      if (buf.length > 0) wireBuffers.push(buf);
    }

    // 2. The cleartext probe never crossed the wire in any frame (PSI or
    //    key-exchange) -- checked over the raw bytes, since frames are binary.
    for (const buf of wireBuffers) {
      expect(buf.includes(CANARY)).toBe(false);
    }

    // 3. At least one message frame is a binary-typed envelope whose payload is
    //    itself an AEAD envelope -- the PSI frame went out encrypted, not as a
    //    cleartext protocol frame. The file-sync envelope is
    //    `version || type || seq || payload`; key-exchange handshake frames are
    //    MESSAGE_TYPE_OBJECT (JSON), while an encrypted AEAD frame is in a
    //    MESSAGE_TYPE_BINARY envelope. Checking the inner payload's leading
    //    AEAD_ENVELOPE_VERSION, not just the outer MESSAGE_TYPE_BINARY
    //    discriminator, keeps this specific to the AEAD layer. Both parties
    //    select that version, so it is also the file-sync envelope's version.
    //    The min length is the file-sync header plus the chunked envelope's
    //    minimum (1-byte version + 8-byte sequence number + one byte of
    //    ciphertext + 16-byte tag).
    const aeadFrames = wireBuffers.filter(
      (buf) =>
        buf.length >= MESSAGE_HEADER_BYTES + 1 + 8 + 1 + 16 &&
        buf[0] === AEAD_ENVELOPE_VERSION &&
        buf[1] === MESSAGE_TYPE_BINARY &&
        buf[MESSAGE_HEADER_BYTES] === AEAD_ENVELOPE_VERSION,
    );
    expect(aeadFrames.length).toBeGreaterThanOrEqual(1);
  } finally {
    putSpy.mockRestore();
  }
}, 20_000);

// --- The online setup's configuration step (writeConfig) ---------------------

test("runProtocol invokes writeConfig after the rotated key is saved and before the exchange begins", async () => {
  // The hook must fire at the moment of acceptance: after saveKeyFile has
  // rotated the on-disk token, but before runExchange runs. Party A has the
  // hook; party B does not (exercising the no-hook path alongside). The hook
  // reads the key file (which must already show the rotated token) and
  // inspects the recorded exchange events (A's exchange must not have started
  // yet). Moving the hook after runExchange would flip the second assertion;
  // moving it before saveKeyFile would flip the first.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  // Record per-party exchange entry, keyed off a sentinel id on `prepared`, then
  // fall through to the default polling drain so the peer consumes the last
  // key-exchange message before runExchange resolves (avoids a cleanup/receive
  // race).
  const events: string[] = [];
  vi.mocked(runExchange).mockImplementation((async (...callArgs: unknown[]) => {
    const prepared = callArgs[2] as PreparedExchange;
    events.push(`exchange:${prepared.linkageTerms.identity ?? "?"}`);
    return defaultRunExchange();
  }) as never);

  const preparedA = minimalPreparedExchange({
    linkageTerms: getDefaultLinkageTerms("A"),
  });
  const preparedB = minimalPreparedExchange({
    linkageTerms: getDefaultLinkageTerms("B"),
  });

  let hookSawToken: string | undefined;
  let aExchangeRunAtHookTime: boolean | undefined;
  const writeConfigA = () => {
    hookSawToken = loadKeyFile(keyFileA)?.sharedSecret;
    aExchangeRunAtHookTime = events.includes("exchange:A");
  };

  const [resultA] = await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: preparedA,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      onlineSetup: freshOnlineSetup(writeConfigA),
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
      prepared: preparedB,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  // Fired after the key save: the hook saw a rotated (non-original) token.
  expect(hookSawToken).toBeDefined();
  expect(hookSawToken).not.toBe(TOKEN_A);
  // Fired before the exchange: A's runExchange had not run when the hook fired.
  expect(aExchangeRunAtHookTime).toBe(false);
  // A successful hook leaves no error in the result.
  expect(resultA.configWriteError).toBeUndefined();
}, 20_000);

test("runProtocol persists the writeConfig side effect even when the data exchange then fails", async () => {
  // The recurring-exchange guarantee: a handshake success followed by an
  // exchange failure must still leave the hook's persistence on disk (the
  // bootstrap callers write the config here). A marker file stands in for the
  // config write.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const markerA = path.join(tmpDir, "config-a.marker");
  const markerB = path.join(tmpDir, "config-b.marker");

  async function waitForRotationThenThrow(): Promise<never> {
    await waitForBothKeysRotated(keyFileA, keyFileB);
    throw new Error("simulated data-exchange failure after rotation");
  }
  vi.mocked(runExchange)
    .mockImplementationOnce(waitForRotationThenThrow)
    .mockImplementationOnce(waitForRotationThenThrow);

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
    onlineSetup: freshOnlineSetup(() => fs.writeFileSync(markerA, "config-a")),
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
    onlineSetup: freshOnlineSetup(() => fs.writeFileSync(markerB, "config-b")),
  });

  const [resultA, resultB] = await Promise.allSettled([pA, pB]);
  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  // The exchange failed, but the hook's persistence survived on both sides.
  expect(fs.existsSync(markerA)).toBe(true);
  expect(fs.existsSync(markerB)).toBe(true);
  // The handshake had succeeded: the token was rotated before the failure.
  expect(loadKeyFile(keyFileA)?.sharedSecret).not.toBe(TOKEN_A);
  expect(loadKeyFile(keyFileB)?.sharedSecret).not.toBe(TOKEN_A);
}, 20_000);

test("runProtocol's recovery hint does not promise a clean retry when the configuration step failed", async () => {
  // Compound-failure regression: the handshake succeeds and the key rotates,
  // then the configuration step throws (so the config the bootstrap
  // callers write is NOT on disk), and the data exchange then also fails. The
  // catch must not tell the user to "retry the exchange without re-inviting" --
  // `alcove exchange` would have no config to run against -- but instead state
  // the step for a key file saved with no configuration written.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  async function waitForRotationThenThrow(): Promise<never> {
    await waitForBothKeysRotated(keyFileA, keyFileB);
    throw new Error("simulated data-exchange failure after rotation");
  }
  vi.mocked(runExchange)
    .mockImplementationOnce(waitForRotationThenThrow)
    .mockImplementationOnce(waitForRotationThenThrow);

  // The hook stands in for the bootstrap config write; throwing leaves
  // configWriteError set with no config on disk.
  const failingHook = () => {
    throw new Error("simulated config-write failure");
  };

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
    onlineSetup: freshOnlineSetup(failingHook),
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
    onlineSetup: freshOnlineSetup(failingHook),
  });

  const results = await Promise.allSettled([pA, pB]);
  for (const [result, keyFile] of [
    [results[0], keyFileA],
    [results[1], keyFileB],
  ] as const) {
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") continue;
    expect(
      renderFailureForOperator(result.reason).endsWith(
        `\n${CUT_STEPS.freshWriteFailed(keyFile, FRESH_ONLINE_SETUP.configPath)}`,
      ),
    ).toBe(true);
  }
  // The clean-retry advisory -- which would point `alcove exchange` at a
  // config that was never written -- is suppressed on both sides.
  expect(
    mockState.errors.some((m) =>
      m.includes("Retry the exchange with the same key file"),
    ),
  ).toBe(false);
}, 20_000);

test("runProtocol does not invoke writeConfig when the handshake fails", async () => {
  // An expired token fails the pre-handshake expiry check in
  // authenticateConnection, before any token rotation. The hook must not fire
  // -- preserving the "declined or unreachable partner leaves no config behind"
  // guarantee -- so neither marker is written and neither token rotates.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  const expired = "2000-01-01T00:00:00.000Z";
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A, expires: expired });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A, expires: expired });
  const markerA = path.join(tmpDir, "config-a.marker");
  const markerB = path.join(tmpDir, "config-b.marker");

  const pA = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: {
      sharedSecret: TOKEN_A,
      expires: expired,
      keyStore: fileKeyStore(keyFileA),
    },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-a",
    onlineSetup: freshOnlineSetup(() => fs.writeFileSync(markerA, "config-a")),
  });
  const pB = runProtocol({
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: TWO_PARTY_OPTIONS,
    },
    auth: {
      sharedSecret: TOKEN_A,
      expires: expired,
      keyStore: fileKeyStore(keyFileB),
    },
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
    onlineSetup: freshOnlineSetup(() => fs.writeFileSync(markerB, "config-b")),
  });

  const [resultA, resultB] = await Promise.allSettled([pA, pB]);
  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  // Hook never fired: no marker on either side.
  expect(fs.existsSync(markerA)).toBe(false);
  expect(fs.existsSync(markerB)).toBe(false);
  // No rotation occurred: the original token is unchanged on both sides.
  expect(loadKeyFile(keyFileA)?.sharedSecret).toBe(TOKEN_A);
  expect(loadKeyFile(keyFileB)?.sharedSecret).toBe(TOKEN_A);
}, 20_000);

test("a throw from writeConfig is non-fatal: the exchange still runs and the failure is logged", async () => {
  // The data exchange is the irreplaceable operation; a config-write failure at
  // acceptance must not abort it. A's hook throws, but A's exchange still
  // completes and the failure is reported at error level (captured in
  // mockState.errors), not silently swallowed. Party B has no hook.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const throwingHook = () => {
    throw new Error("simulated config write failure");
  };

  const [resultA, resultB] = await Promise.allSettled([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      onlineSetup: freshOnlineSetup(throwingHook),
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  // The exchange completed on both sides despite A's hook throwing.
  expect(resultA.status).toBe("fulfilled");
  expect(resultB.status).toBe("fulfilled");
  // The token still rotated (handshake + exchange succeeded).
  expect(loadKeyFile(keyFileA)?.sharedSecret).not.toBe(TOKEN_A);
  // The hook failure was reported at error level, not silently lost.
  expect(
    mockState.errors.some((m) =>
      m.includes("writing the configuration after the terms exchange failed"),
    ),
  ).toBe(true);
  expect(
    mockState.errors.some((m) => m.includes("simulated config write failure")),
  ).toBe(true);
  // ...and is shown in the resolved result so the caller can fix its message.
  const valueA = (resultA as PromiseFulfilledResult<RunProtocolResult>).value;
  expect(valueA.configWriteError).toBeInstanceOf(Error);
  expect((valueA.configWriteError as Error).message).toBe(
    "simulated config write failure",
  );
}, 20_000);

test("a failed configuration step warns on fd 3 and exits 73 with a result terminal event", async () => {
  // The unattended half of the same non-fatal contract: the exchange completed,
  // so the terminal event is a `result` and the run must NOT be re-run -- but
  // what the hook was there to persist is not on disk. A supervisor that
  // discards stderr reads that from the pair (warning + result) and, with no
  // fd 3 at all, from the exit code alone, which is the persistence-loss 73
  // rather than the 69 that would invite a retry of a completed exchange.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  mockFd3Open();
  try {
    const [resultA, resultB] = await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        onlineSetup: freshOnlineSetup(() => {
          throw new Error("simulated config write failure");
        }),
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
    // The exchange itself completed on both sides; only the hook was lost.
    expect(resultA.configWriteError).toBeInstanceOf(Error);
    expect(resultB.configWriteError).toBeUndefined();
    expect(process.exitCode).toBe(73);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // Party B ran without --event-stream, so every captured line is party A's.
  const lines = takeFd3Lines();
  const warnings = lines.filter((l) => l.type === "warning");
  expect(warnings).toHaveLength(1);
  expect(warnings[0].source).toBe("persistenceLoss");
  expect(String(warnings[0].message)).toContain(
    "writing the configuration after the terms exchange did not complete",
  );
  // The cause stays on the human log: the emitter escapes its message once, so
  // pre-rendered error text would reach a supervisor double-escaped.
  expect(String(warnings[0].message)).not.toContain(
    "simulated config write failure",
  );
  // The terminal event is the success one, and it is last: the exchange is not
  // to be re-run.
  expect(lines[lines.length - 1].type).toBe("result");
  expect(lines.filter((l) => l.type === "error")).toHaveLength(0);
}, 20_000);

test("an async writeConfig that rejects is non-fatal: the exchange still runs and the rejection is logged", async () => {
  // The hook is awaited, so an async hook works and its rejected promise is
  // caught (not a detached unhandled rejection). Same non-fatal contract as the
  // synchronous-throw case: the exchange completes and the failure is logged.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  const rejectingHook = async () => {
    await Promise.resolve();
    throw new Error("simulated async config write failure");
  };

  const [resultA, resultB] = await Promise.allSettled([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      onlineSetup: freshOnlineSetup(rejectingHook),
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  // The exchange completed despite A's async hook rejecting.
  expect(resultA.status).toBe("fulfilled");
  expect(resultB.status).toBe("fulfilled");
  expect(loadKeyFile(keyFileA)?.sharedSecret).not.toBe(TOKEN_A);
  // The rejection was caught and reported at error level, not detached.
  expect(
    mockState.errors.some((m) =>
      m.includes("writing the configuration after the terms exchange failed"),
    ),
  ).toBe(true);
  expect(
    mockState.errors.some((m) =>
      m.includes("simulated async config write failure"),
    ),
  ).toBe(true);
  // ...and is shown in the resolved result, just like a synchronous throw.
  const valueA = (resultA as PromiseFulfilledResult<RunProtocolResult>).value;
  expect(valueA.configWriteError).toBeInstanceOf(Error);
  expect((valueA.configWriteError as Error).message).toBe(
    "simulated async config write failure",
  );
}, 20_000);

test("a hook that throws a falsy value still reports a defined configWriteError (failure never masquerades as success)", async () => {
  // The caller distinguishes failure from success by the presence of
  // configWriteError; a pathological `throw undefined` must not collapse to
  // the undefined "no error" value, so runProtocol coerces it to an Error.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  // `throw undefined` via a variable so the intent is explicit (and not treated
  // as a thrown literal). This is the worst case the coercion guards against.
  const nothing: unknown = undefined;
  const throwFalsyHook = () => {
    throw nothing;
  };

  const [resultA, resultB] = await Promise.allSettled([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      onlineSetup: freshOnlineSetup(throwFalsyHook),
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  expect(resultA.status).toBe("fulfilled");
  expect(resultB.status).toBe("fulfilled");
  const valueA = (resultA as PromiseFulfilledResult<RunProtocolResult>).value;
  // Defined despite the falsy throw, so the caller's `=== undefined` success
  // guard correctly treats this as a failure rather than a clean write.
  expect(valueA.configWriteError).toBeDefined();
  expect(valueA.configWriteError).toBeInstanceOf(Error);
}, 20_000);

test("runProtocol without onlineSetup runs a normal authenticated exchange (existing callers unaffected)", async () => {
  // zeroSetup and exchange pass no online setup; the new optional
  // parameter must leave that path unchanged -- the token rotates, both sides
  // agree, and no hook-related error is logged.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  const a = loadKeyFile(keyFileA)?.sharedSecret;
  const b = loadKeyFile(keyFileB)?.sharedSecret;
  expect(a).toBeDefined();
  expect(a).not.toBe(TOKEN_A);
  expect(a).toBe(b);
  expect(
    mockState.errors.some((m) => m.includes("writing the configuration")),
  ).toBe(false);
}, 20_000);

// --- The configuration step's place after the terms exchange -------------------

/**
 * Run responder B, then initiator A, each with its own configuration step,
 * which sets that party's entry in `hookRan`.
 */
async function runPairRecordingHooks(
  keyFileA: string,
  keyFileB: string,
  hookRan: Record<HandshakeRole, boolean>,
): Promise<PromiseSettledResult<unknown>[]> {
  const run = (keyFilePath: string, loggerName: string, role: HandshakeRole) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFilePath) },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName,
      onlineSetup: freshOnlineSetup(() => {
        hookRan[role] = true;
      }),
    });
  const b = run(keyFileB, "test-b", "responder");
  await waitForFirstPartyHello(dropDir);
  const a = run(keyFileA, "test-a", "initiator");
  return Promise.allSettled([a, b]);
}

test("the configuration step runs after the terms exchange, not at the key-file save", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const hookRan = { initiator: false, responder: false };
  const ranAtSave: Partial<Record<HandshakeRole, boolean>> = {};
  // Each side's save is followed, still inside its terms exchange, by a turn
  // of the event loop in which a hook tied to the save would already have run.
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  driveTermsExchange({
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
      await turn();
      ranAtSave.initiator = hookRan.initiator;
    },
    responder: async (rotation, nextSecret) => {
      rotation.partnerMayHoldNextSecret?.(true);
      await rotation.store(nextSecret);
      await turn();
      ranAtSave.responder = hookRan.responder;
    },
  });

  const results = await runPairRecordingHooks(keyFileA, keyFileB, hookRan);

  for (const result of results) expect(result.status).toBe("fulfilled");
  expect(ranAtSave).toEqual({ initiator: false, responder: false });
  expect(hookRan).toEqual({ initiator: true, responder: true });
}, 20_000);

test("a run refused at the terms exchange runs neither side's configuration step and rotates nobody", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const hookRan = { initiator: false, responder: false };
  driveTermsExchange({
    responder: () =>
      Promise.reject(
        new ProtocolRefusalError("linkage terms are incompatible: deduplicate"),
      ),
    initiator: () =>
      Promise.reject(
        new ProtocolRefusalError(
          "Your partner stopped the exchange because the linkage terms differ",
        ),
      ),
  });

  const results = await runPairRecordingHooks(keyFileA, keyFileB, hookRan);

  for (const result of results) expect(result.status).toBe("rejected");
  expect(hookRan).toEqual({ initiator: false, responder: false });
  expect(loadKeyFile(keyFileA)).toEqual({ sharedSecret: TOKEN_A });
  expect(loadKeyFile(keyFileB)).toEqual({ sharedSecret: TOKEN_A });
}, 20_000);

// --- An online setup that saved its key file and wrote no configuration
//
// The state table, one test per cell: how the run ended (a failure, or a
// signal), whether its configuration was fresh or kept, and whether the
// failure states its own next step. In each, initiator A, an online setup,
// saves its rotated key file and its terms exchange then stops before the
// configuration step; responder B never saves. On a signal the handler states
// the step before any error in flight is seen, so for the two signal cells
// with such an error the check is that the error adds no second step. The
// rows after them: a setup whose configuration step ran and failed
// before the run stopped, and a responder online setup that stopped before
// its own save.

const onlineSetupIn = (kept: boolean, accepting = kept) => ({
  configPath: path.join(tmpDir, "alcove.yaml"),
  kept,
  accepting,
});

const KEPT_NEXT_RUN = (k: string, c: string) =>
  `Run 'alcove exchange' again. If it stops because your partner's ` +
  `deduplicate differs from the one ${c} records, run the 'alcove terms apply' ` +
  `command it prints, then 'alcove exchange' again. If it fails to ` +
  `authenticate or never meets your partner, ask your partner for a new ` +
  `invitation and accept it with 'alcove accept', which replaces ${k} in place.`;

/** The step each cell states, for key file `k` and configuration `c`. */
const CUT_STEPS = {
  freshFailed: (k: string, c: string) =>
    `The key file ${k} was saved, but the run stopped before it wrote the ` +
    `configuration ${c}. Delete ${k} before you start again. ` +
    NEW_INVITATION_REMEDY,
  freshFailedOwnStep: (k: string, c: string) =>
    `The key file ${k} was saved, but the run stopped before it wrote the ` +
    `configuration ${c}. Delete ${k} before you start again.`,
  keptFailed: (k: string, c: string) =>
    `The key file ${k} was saved and the configuration ${c} kept before the ` +
    `run stopped. ${KEPT_NEXT_RUN(k, c)}`,
  keptFailedOwnStep: (k: string, c: string) =>
    `The key file ${k} was saved and the configuration ${c} kept before the ` +
    `run stopped. If you accept a new invitation, 'alcove accept' replaces ${k} in place.`,
  freshInterrupted: (k: string, c: string) =>
    `The key file ${k} was saved, but the run was interrupted before it ` +
    `wrote the configuration ${c}. Delete ${k} before you start again. ` +
    NEW_INVITATION_REMEDY,
  keptInterrupted: (k: string, c: string) =>
    `The key file ${k} was saved and the configuration ${c} kept before the ` +
    `run was interrupted. ${KEPT_NEXT_RUN(k, c)}`,
  freshWriteFailed: (k: string, c: string) =>
    `The key file ${k} was saved, but writing the configuration ${c} failed ` +
    `(logged above), and then the run stopped. Delete ${k} before you start ` +
    `again. ${NEW_INVITATION_REMEDY}`,
  freshWriteFailedOwnStep: (k: string, c: string) =>
    `The key file ${k} was saved, but writing the configuration ${c} failed ` +
    `(logged above), and then the run stopped. Delete ${k} before you start ` +
    `again.`,
  completedWriteFailed: (k: string, c: string) =>
    `The key file ${k} was saved, but writing the configuration ${c} failed ` +
    `(logged above), and then the run stopped. The exchange completed, so ` +
    `keep ${k} and do not re-invite; recreate ${c} to match your connection ` +
    `and linkage settings before you run 'alcove exchange' again.`,
  completedWriteFailedInterrupted: (k: string, c: string) =>
    `The key file ${k} was saved, but writing the configuration ${c} failed ` +
    `(logged above), and then the run was interrupted. The exchange ` +
    `completed, so keep ${k} and do not re-invite; recreate ${c} to match ` +
    `your connection and linkage settings before you run 'alcove exchange' ` +
    `again.`,
  completedLate: (k: string, c: string, stopped = "stopped") =>
    `The key file ${k} was saved, but a file appeared at ${c} after the ` +
    `initial conflict check, so the configuration was not written, and then ` +
    `the run ${stopped}. The exchange completed, so keep ${k} and do not ` +
    `re-invite. Move the file at ${c} elsewhere, then recreate ${c} to match ` +
    `your connection and linkage settings before you run 'alcove exchange' ` +
    `again.`,
  freshWriteFailedInterrupted: (k: string, c: string) =>
    `The key file ${k} was saved, but writing the configuration ${c} failed ` +
    `(logged above), and then the run was interrupted. Delete ${k} before ` +
    `you start again. ${NEW_INVITATION_REMEDY}`,
};

/** The step a responder online setup states when it stopped before its save. */
const PARTNER_STEPS = {
  failed:
    "The run stopped before this side saved its key file, and your partner " +
    `may already have saved the next shared secret. ${NEW_INVITATION_REMEDY}`,
  interrupted:
    "The run was interrupted before this side saved its key file, and your " +
    "partner may already have saved the next shared secret. " +
    NEW_INVITATION_REMEDY,
};

/**
 * A failure that states its own next step, as the library's terminal refusals
 * do.
 */
const ownStepFailure = () =>
  markStatesItsOwnNextStep(
    new ConnectionError(
      "the server refused the write; run the exchange again in a clean directory",
      "transport",
    ),
  );

const droppedConnection = () =>
  new ConnectionError("the exchange directory went away", "transport");

/**
 * Start responder B, then initiator A, each over its own key file. The side
 * named by `onlineSide` is an online setup whose configuration step is
 * `writeConfig`, by default one that throws, as a failed configuration write
 * does; the other is a configured run. `extra.run` holds further options for
 * the online side's run, and `extra.partnerRun` for a configured one;
 * `onlineSide` "neither" makes both sides configured runs.
 * `extra.emptyStore` starts A with no key file and saves it exclusively, as
 * an online command's run does.
 */
async function startCutPair(
  kept: boolean,
  onlineSide: HandshakeRole | "neither" = "initiator",
  writeConfig: () => void = () => {
    throw new Error("the configuration step ran");
  },
  extra: {
    accepting?: boolean;
    run?: Partial<RunProtocolOptions>;
    partnerRun?: Partial<RunProtocolOptions>;
    emptyStore?: boolean;
  } = {},
) {
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  if (!extra.emptyStore) saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const onlineSetup = onlineSetupIn(kept, extra.accepting);
  const run = (keyFilePath: string, loggerName: string, online: boolean) =>
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: {
        sharedSecret: TOKEN_A,
        keyStore: fileKeyStore(keyFilePath),
        saveKeyFileExclusively: extra.emptyStore === true && online,
      },
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName,
      ...(online
        ? {
            onlineSetup: { ...onlineSetup, writeConfig },
            ...extra.run,
          }
        : extra.partnerRun),
    });
  const pB = run(keyFileB, "test-b", onlineSide === "responder");
  await waitForFirstPartyHello(dropDir);
  const pA = run(keyFileA, "test-a", onlineSide === "initiator");
  return { pA, pB, keyFileA, configPath: onlineSetup.configPath };
}

/** The lines either party logged that state a rotation for this side. */
const initiatorRotationLines = () =>
  [...mockState.errors, ...mockState.warnings].filter((m) =>
    m.includes("already rotated and saved"),
  );

test.each([
  {
    cell: "failed, fresh configuration, the failure states no step",
    kept: false,
    failure: droppedConnection,
    step: CUT_STEPS.freshFailed,
  },
  {
    cell: "failed, fresh configuration, the failure states its own step",
    kept: false,
    failure: ownStepFailure,
    step: CUT_STEPS.freshFailedOwnStep,
  },
  {
    cell: "failed, kept configuration, the failure states no step",
    kept: true,
    failure: droppedConnection,
    step: CUT_STEPS.keptFailed,
  },
  {
    cell: "failed, kept configuration, the failure states its own step",
    kept: true,
    failure: ownStepFailure,
    step: CUT_STEPS.keptFailedOwnStep,
  },
])(
  "an online setup cut after its key-file save, $cell: the failure ends with that cell's step",
  async ({ kept, failure, step }) => {
    driveTermsExchange({
      initiator: async (rotation, nextSecret) => {
        await rotation.store(nextSecret);
        throw failure();
      },
      responder: (rotation) => {
        rotation.partnerMayHoldNextSecret?.(true);
        return Promise.reject(droppedConnection());
      },
    });
    const { pA, pB, keyFileA, configPath } = await startCutPair(kept);
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator.status).toBe("rejected");
    if (initiator.status !== "rejected") return;
    expect(loadKeyFile(keyFileA)?.sharedSecret).not.toBe(TOKEN_A);
    const rendered = renderFailureForOperator(initiator.reason);
    expect(rendered).toBe(
      `${sanitizeErrorForDisplay(initiator.reason)}\n${step(keyFileA, configPath)}`,
    );
    expect(initiatorRotationLines()).toEqual([]);
    expect(
      mockState.errors.some((m) => m.includes("the configuration step ran")),
    ).toBe(false);
  },
  20_000,
);

test("an online setup cut after its key-file save by an internal fault states the fixed step, then the key file's", async () => {
  driveTermsExchange({
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
      throw new InternalConsistencyError("internal error: a check failed");
    },
    responder: (rotation) => {
      rotation.partnerMayHoldNextSecret?.(true);
      return Promise.reject(droppedConnection());
    },
  });
  const { pA, pB, keyFileA, configPath } = await startCutPair(false);
  const [initiator] = await Promise.allSettled([pA, pB]);

  expect(initiator.status).toBe("rejected");
  if (initiator.status !== "rejected") return;
  expect(renderFailureForOperator(initiator.reason)).toBe(
    `${sanitizeErrorForDisplay(initiator.reason)}\n` +
      `${INTERNAL_FAULT_NEXT_STEP}\n` +
      CUT_STEPS.freshFailedOwnStep(keyFileA, configPath),
  );
}, 20_000);

test.each([
  {
    cell: "fresh configuration, no error in flight",
    kept: false,
    inFlight: undefined,
    step: CUT_STEPS.freshInterrupted,
  },
  {
    cell: "fresh configuration, an error stating its own step in flight",
    kept: false,
    inFlight: ownStepFailure,
    step: CUT_STEPS.freshInterrupted,
  },
  {
    cell: "kept configuration, no error in flight",
    kept: true,
    inFlight: undefined,
    step: CUT_STEPS.keptInterrupted,
  },
  {
    cell: "kept configuration, an error stating its own step in flight",
    kept: true,
    inFlight: ownStepFailure,
    step: CUT_STEPS.keptInterrupted,
  },
])(
  "an online setup interrupted after its key-file save, $cell: the signal handler states that cell's step once",
  async ({ kept, inFlight, step }) => {
    const exitSpy = recordProcessExit();
    let saved!: () => void;
    const savedOnA = new Promise<void>((resolve) => {
      saved = resolve;
    });
    let failA: (err: Error) => void = () => {};
    let failB: (err: Error) => void = () => {};
    driveTermsExchange({
      initiator: async (rotation, nextSecret) => {
        await rotation.store(nextSecret);
        await new Promise<never>((_, reject) => {
          failA = reject;
          saved();
        });
      },
      responder: (rotation) => {
        rotation.partnerMayHoldNextSecret?.(true);
        return new Promise<never>((_, reject) => {
          failB = reject;
        });
      },
    });
    const { pA, pB, keyFileA, configPath } = await startCutPair(kept);
    try {
      await savedOnA;
      process.emit("SIGINT");
      await awaitSignalExits(exitSpy, 130, 2);
      failA(inFlight?.() ?? new Error("test cleanup"));
      failB(new Error("test cleanup"));
      const [initiator] = await Promise.allSettled([pA, pB]);

      expect(initiator).toEqual({
        status: "fulfilled",
        value: { outcome: "interrupted", configWriteError: undefined },
      });
      const expected = step(keyFileA, configPath);
      expect(
        [...mockState.warnings, ...mockState.errors].filter((m) =>
          m.includes(keyFileA),
        ),
      ).toEqual([expected]);
      expect(initiatorRotationLines()).toEqual([]);
      if (inFlight !== undefined)
        expect(
          mockState.errors.some((m) =>
            m.startsWith("error in flight when SIGINT arrived"),
          ),
        ).toBe(true);
    } finally {
      exitSpy.mockRestore();
      failA(new Error("test cleanup"));
      failB(new Error("test cleanup"));
      await Promise.allSettled([pA, pB]);
    }
  },
  20_000,
);

/** A terms exchange both sides complete, each storing the next secret. */
const driveStoringTermsExchange = () =>
  driveTermsExchange({
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
    },
    responder: async (rotation, nextSecret) => {
      rotation.partnerMayHoldNextSecret?.(true);
      await rotation.store(nextSecret);
    },
  });

/** The lines either party logged that name key file `k`. */
const linesNaming = (k: string) =>
  [...mockState.warnings, ...mockState.errors].filter((m) => m.includes(k));

test.each([
  {
    cell: "fresh configuration, the failure states no step",
    kept: false,
    failure: droppedConnection,
    step: CUT_STEPS.freshWriteFailed,
  },
  {
    cell: "fresh configuration, the failure states its own step",
    kept: false,
    failure: ownStepFailure,
    step: CUT_STEPS.freshWriteFailedOwnStep,
  },
  {
    cell: "kept configuration, the failure states no step",
    kept: true,
    failure: droppedConnection,
    step: CUT_STEPS.keptFailed,
  },
])(
  "an online setup whose configuration step failed, then the run failed, $cell: the failure ends with that cell's step",
  async ({ kept, failure, step }) => {
    driveStoringTermsExchange();
    vi.mocked(runExchange).mockImplementation((() =>
      Promise.reject(failure())) as never);
    const { pA, pB, keyFileA, configPath } = await startCutPair(kept);
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator.status).toBe("rejected");
    if (initiator.status !== "rejected") return;
    expect(
      mockState.errors.some((m) => m.includes("the configuration step ran")),
    ).toBe(true);
    expect(renderFailureForOperator(initiator.reason)).toBe(
      `${sanitizeErrorForDisplay(initiator.reason)}\n${step(keyFileA, configPath)}`,
    );
    expect(linesNaming(keyFileA)).toEqual([]);
  },
  20_000,
);

test("an online setup that found a file at its configuration path, then failed, states the step the refusal states, naming the same file, and not deleting the key file", async () => {
  driveStoringTermsExchange();
  vi.mocked(runExchange).mockImplementation((() =>
    Promise.reject(droppedConnection())) as never);
  const { pA, pB, keyFileA, configPath } = await startCutPair(
    false,
    "initiator",
    () => {
      throw configAppearedLateRefusal(onlineSetupIn(false).configPath);
    },
  );
  const [initiator] = await Promise.allSettled([pA, pB]);

  expect(initiator.status).toBe("rejected");
  if (initiator.status !== "rejected") return;
  const rendered = renderFailureForOperator(initiator.reason);
  expect(rendered).toBe(
    `${sanitizeErrorForDisplay(initiator.reason)}\n` +
      `The key file ${keyFileA} was saved, but a file appeared at ` +
      `${configPath} after the initial conflict check, so the configuration ` +
      `was not written, and then the run stopped. ` +
      configAppearedLateStep(configPath),
  );
  expect(rendered).not.toContain(`Delete ${keyFileA}`);
}, 20_000);

test("an online setup whose configuration step failed, then interrupted: the signal handler states the step the failed run states", async () => {
  const exitSpy = recordProcessExit();
  const pending: Array<(err: Error) => void> = [];
  let bothWaiting!: () => void;
  const waiting = new Promise<void>((resolve) => {
    bothWaiting = resolve;
  });
  driveStoringTermsExchange();
  vi.mocked(runExchange).mockImplementation(
    (() =>
      new Promise<never>((_, reject) => {
        pending.push(reject);
        if (pending.length === 2) bothWaiting();
      })) as never,
  );
  const { pA, pB, keyFileA, configPath } = await startCutPair(false);
  try {
    await waiting;
    process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 2);
    for (const reject of pending) reject(new Error("test cleanup"));
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator.status).toBe("fulfilled");
    if (initiator.status !== "fulfilled") return;
    expect(initiator.value.outcome).toBe("interrupted");
    expect(initiator.value.configWriteError).toEqual(
      new Error("the configuration step ran"),
    );
    expect(linesNaming(keyFileA)).toEqual([
      CUT_STEPS.freshWriteFailedInterrupted(keyFileA, configPath),
    ]);
  } finally {
    exitSpy.mockRestore();
    for (const reject of pending) reject(new Error("test cleanup"));
    await Promise.allSettled([pA, pB]);
  }
}, 20_000);

test("an online setup a signal reaches as its terms exchange finishes runs no configuration step and states only the interrupted step", async () => {
  const exitSpy = recordProcessExit();
  const pending: Array<(err: Error) => void> = [];
  driveTermsExchange({
    initiator: async (rotation, nextSecret) => {
      await rotation.store(nextSecret);
      process.emit("SIGINT");
    },
    responder: async (rotation, nextSecret) => {
      rotation.partnerMayHoldNextSecret?.(true);
      await rotation.store(nextSecret);
    },
  });
  vi.mocked(runExchange).mockImplementation(
    (() =>
      new Promise<never>((_, reject) => {
        pending.push(reject);
      })) as never,
  );
  const configPath = onlineSetupIn(false).configPath;
  let configStepRan = false;
  const { pA, pB, keyFileA } = await startCutPair(false, "initiator", () => {
    configStepRan = true;
    fs.writeFileSync(configPath, "written after the signal");
  });
  try {
    await awaitSignalExits(exitSpy, 130, 2);
    for (const reject of pending) reject(new Error("test cleanup"));
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator).toEqual({
      status: "fulfilled",
      value: { outcome: "interrupted", configWriteError: undefined },
    });
    expect(configStepRan).toBe(false);
    expect(fs.existsSync(configPath)).toBe(false);
    expect(linesNaming(keyFileA)).toEqual([
      CUT_STEPS.freshInterrupted(keyFileA, configPath),
    ]);
  } finally {
    exitSpy.mockRestore();
    for (const reject of pending) reject(new Error("test cleanup"));
    await Promise.allSettled([pA, pB]);
  }
}, 20_000);

// --- An online setup with its key and configuration both in place
//
// Initiator A is the online setup, whose configuration step succeeds before
// the exchange stops. Responder B is a configured run, which states a
// responder's rotation line of its own.

/** The line A logs with both files in place, for key `k`, configuration `c`. */
const IN_PLACE_LINES = {
  retry: (k: string, c: string) =>
    `the configuration at ${c} and the rotated key at ${k} are on disk; ` +
    "retry with 'alcove exchange' to recover without re-inviting.",
  laterRun: (k: string, c: string) =>
    `the configuration at ${c} and the rotated key at ${k} are on disk, so ` +
    "a later run of this exchange uses 'alcove exchange'.",
  partnerEndedInviter: (k: string, c: string) =>
    "Your partner ended the exchange after the terms were exchanged. The " +
    `configuration at ${c} and the rotated key at ${k} are on disk. If your ` +
    "partner's run says to start again from a new invitation, delete " +
    `${k}, then run 'alcove invite' without a URL to make a new invitation ` +
    `from ${c}. Otherwise, retry with 'alcove exchange'.`,
  partnerEndedAcceptor: (k: string, c: string) =>
    "Your partner ended the exchange after the terms were exchanged. The " +
    `configuration at ${c} and the rotated key at ${k} are on disk. If your ` +
    "partner's run says to start again from a new invitation, run 'alcove " +
    "accept' on the new invitation your partner sends, which replaces the " +
    `key at ${k} in place. Otherwise, retry with 'alcove exchange'.`,
};

/** The general rotation line an initiator that is no online setup logs. */
const INITIATOR_RETRY_PHRASE = "if authentication fails on retry";

test.each([
  {
    cell: "fresh configuration, a failure a retry can cure",
    setup: { kept: false, accepting: false },
    failure: droppedConnection,
    line: IN_PLACE_LINES.retry,
  },
  {
    cell: "kept configuration, a failure a retry can cure",
    setup: { kept: true, accepting: true },
    failure: droppedConnection,
    line: IN_PLACE_LINES.retry,
  },
  {
    cell: "a failure that states its own step",
    setup: { kept: false, accepting: false },
    failure: ownStepFailure,
    line: IN_PLACE_LINES.laterRun,
  },
  {
    cell: "an internal fault (exit 70)",
    setup: { kept: false, accepting: false },
    failure: () => new InternalConsistencyError("internal error: a check"),
    line: IN_PLACE_LINES.laterRun,
  },
  {
    cell: "a partner refusal (exit 76)",
    setup: { kept: false, accepting: false },
    failure: () => new ProtocolRefusalError("the partner sent a bad frame"),
    line: IN_PLACE_LINES.laterRun,
  },
  {
    cell: "an authentication failure (exit 77)",
    setup: { kept: false, accepting: false },
    failure: () => withExitCode(new Error("not authenticated"), 77),
    line: IN_PLACE_LINES.laterRun,
  },
  {
    cell: "the partner's abort, an inviter",
    setup: { kept: false, accepting: false },
    failure: () => new PeerAbortError(),
    line: IN_PLACE_LINES.partnerEndedInviter,
  },
  {
    cell: "the partner's abort behind a transport wrap, an inviter",
    setup: { kept: false, accepting: false },
    failure: () =>
      new ConnectionError("receive failed", "transport", {
        cause: new PeerAbortError(),
      }),
    line: IN_PLACE_LINES.partnerEndedInviter,
  },
  {
    cell: "the partner's abort, an acceptor",
    setup: { kept: false, accepting: true },
    failure: () => new PeerAbortError(),
    line: IN_PLACE_LINES.partnerEndedAcceptor,
  },
  {
    cell: "the partner's abort behind a transport wrap, an acceptor",
    setup: { kept: false, accepting: true },
    failure: () =>
      new ConnectionError("receive failed", "transport", {
        cause: new PeerAbortError(),
      }),
    line: IN_PLACE_LINES.partnerEndedAcceptor,
  },
  {
    cell: "the partner's abort, an acceptor keeping its configuration",
    setup: { kept: true, accepting: true },
    failure: () => new PeerAbortError(),
    line: IN_PLACE_LINES.partnerEndedAcceptor,
  },
  {
    cell: "an initiator told its partner could not save the rotated secret",
    setup: { kept: false, accepting: false },
    failure: () =>
      markNoHealSaveFailure(
        withExitCode(
          new Error("Your partner could not save the new shared secret."),
          77,
        ),
      ),
    line: undefined,
  },
  {
    cell: "a responder whose own save of the rotated secret failed",
    setup: { kept: false, accepting: true },
    failure: () =>
      markNoHealSaveFailure(
        withExitCode(
          new Error("the next shared secret could not be saved"),
          77,
        ),
      ),
    line: undefined,
  },
])(
  "an online setup with its key and configuration both in place, then failed, $cell: one line states what a later run uses, and the error gains no step",
  async ({ setup, failure, line }) => {
    driveStoringTermsExchange();
    vi.mocked(runExchange).mockImplementation((() =>
      Promise.reject(failure())) as never);
    mockFd3Open();
    try {
      const { pA, pB, keyFileA, configPath } = await startCutPair(
        setup.kept,
        "initiator",
        () => {},
        {
          accepting: setup.accepting,
          run: { fileSyncRuntime: { eventStream: true } },
        },
      );
      const [initiator] = await Promise.allSettled([pA, pB]);

      expect(initiator.status).toBe("rejected");
      if (initiator.status !== "rejected") return;
      expect(initiator.reason).toBeInstanceOf(failure().constructor);
      expect(exitCodeForError(initiator.reason)).toBe(
        exitCodeForError(failure()),
      );
      expect(linesNaming(keyFileA)).toEqual(
        line === undefined ? [] : [line(keyFileA, configPath)],
      );
      expect(
        mockState.errors.some((m) => m.includes(INITIATOR_RETRY_PHRASE)),
      ).toBe(false);
      const { type, category, message, nextStep, recoveryHint } =
        takeFd3Lines().at(-1)!;
      const bare = buildErrorEvent(failure(), "run");
      expect({ type, category, message, nextStep, recoveryHint }).toEqual({
        type: "error",
        category: bare.category,
        message: bare.message,
        nextStep: bare.nextStep,
        recoveryHint: bare.recoveryHint,
      });
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }
  },
  20_000,
);

test("an online setup with its key and configuration both in place, then interrupted, states the retry line once", async () => {
  const exitSpy = recordProcessExit();
  const pending: Array<(err: Error) => void> = [];
  let bothWaiting!: () => void;
  const waiting = new Promise<void>((resolve) => {
    bothWaiting = resolve;
  });
  driveStoringTermsExchange();
  vi.mocked(runExchange).mockImplementation(
    (() =>
      new Promise<never>((_, reject) => {
        pending.push(reject);
        if (pending.length === 2) bothWaiting();
      })) as never,
  );
  const { pA, pB, keyFileA, configPath } = await startCutPair(
    false,
    "initiator",
    () => {},
  );
  try {
    await waiting;
    process.emit("SIGINT");
    await awaitSignalExits(exitSpy, 130, 2);
    for (const reject of pending) reject(droppedConnection());
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator).toEqual({
      status: "fulfilled",
      value: { outcome: "interrupted", configWriteError: undefined },
    });
    const line = IN_PLACE_LINES.retry(keyFileA, configPath);
    expect(mockState.warnings).toContain(line);
    expect(linesNaming(keyFileA)).toEqual([line]);
  } finally {
    exitSpy.mockRestore();
    for (const reject of pending) reject(new Error("test cleanup"));
    await Promise.allSettled([pA, pB]);
  }
}, 20_000);

test.each([
  { cell: "its configuration written", writeFails: false },
  { cell: "its configuration step failed", writeFails: true },
])(
  "an online setup whose exchange completed and whose result was not written (exit 73), $cell, is not told to run it again",
  async ({ writeFails }) => {
    driveStoringTermsExchange();
    vi.mocked(runExchange).mockImplementation(runExchangeWithAudit as never);
    const folder = path.join(tmpDir, "out-a");
    fs.mkdirSync(resultFilePath(folder, sampleRecord.createdAt), {
      recursive: true,
    });
    const { pA, pB, keyFileA, configPath } = await startCutPair(
      false,
      "initiator",
      () => {
        if (writeFails) throw new Error("the configuration step ran");
      },
      { run: { output: folder } },
    );
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator.status).toBe("rejected");
    if (initiator.status !== "rejected") return;
    expect(exitCodeForError(initiator.reason)).toBe(73);
    const rendered = renderFailureForOperator(initiator.reason);
    if (writeFails) {
      expect(linesNaming(keyFileA)).toEqual([]);
      expect(rendered).toBe(
        [
          sanitizeErrorForDisplay(initiator.reason),
          failureRemedy(initiator.reason),
          CUT_STEPS.completedWriteFailed(keyFileA, configPath),
        ].join("\n"),
      );
    } else {
      expect(linesNaming(keyFileA)).toEqual([
        IN_PLACE_LINES.laterRun(keyFileA, configPath),
      ]);
      expect(rendered).not.toContain(configPath);
    }
  },
  20_000,
);

// --- A run whose exchange completed
//
// Each state an online setup can end in, and a run with none, ended after the
// exchange: by a result that could not be written (exit 73), by a result that
// could not be built from the partner's payload (exit 76), and by a signal.
// None is told to retry, to delete its key file, or to start again.

const throwingWrite = () => {
  throw new Error("the configuration step ran");
};
const lateFile = () => {
  throw configAppearedLateRefusal(onlineSetupIn(false).configPath);
};

const COMPLETED_STATES = [
  {
    state: "no configuration written",
    online: "initiator",
    kept: false,
    writeConfig: throwingWrite,
    failed: CUT_STEPS.completedWriteFailed,
    interrupted: CUT_STEPS.completedWriteFailedInterrupted,
    beneathError: true,
  },
  {
    state: "a file that appeared at the configuration path",
    online: "initiator",
    kept: false,
    writeConfig: lateFile,
    failed: CUT_STEPS.completedLate,
    interrupted: (k: string, c: string) =>
      CUT_STEPS.completedLate(k, c, "was interrupted"),
    beneathError: true,
  },
  {
    state: "a kept configuration the step did not refresh",
    online: "initiator",
    kept: true,
    writeConfig: throwingWrite,
    failed: IN_PLACE_LINES.laterRun,
    interrupted: IN_PLACE_LINES.laterRun,
    beneathError: true,
  },
  {
    state: "its configuration in place",
    online: "initiator",
    kept: false,
    writeConfig: () => {},
    failed: IN_PLACE_LINES.laterRun,
    interrupted: IN_PLACE_LINES.laterRun,
    beneathError: false,
  },
  {
    state: "no online setup",
    online: "neither",
    kept: false,
    writeConfig: () => {},
    failed: undefined,
    interrupted: undefined,
    beneathError: false,
  },
] as const;

/** Every line either party logged, and `rendered`, holds no retry step. */
const expectNoRetryOrStartOver = (rendered = "") => {
  for (const line of [
    ...mockState.warnings,
    ...mockState.errors,
    ...mockState.infos,
    rendered,
  ])
    expect(line).not.toMatch(
      /retry|delete |start again|same key file|(?<!before you |a later )run 'alcove exchange'/i,
    );
};

const failToBuildResult = async () => {
  const { buildOutputTableRows: libraryBuildOutputTable } =
    await vi.importActual<typeof import("@alcove/exchange/payloadExchange")>(
      "@alcove/exchange/payloadExchange",
    );
  vi.mocked(buildOutputTableRows).mockImplementation(() =>
    libraryBuildOutputTable([[0], [7]], [], [], {
      columns: ["dob"],
      rowIndices: [5],
      rows: [["1990-01-02"]],
    }),
  );
};

test.each(
  COMPLETED_STATES.flatMap((row) =>
    [73, 76].map((exitCode) => ({ ...row, exitCode })),
  ),
)(
  "a run whose exchange completed and then failed (exit $exitCode), $state: it is not told to retry or start over",
  async ({ online, kept, writeConfig, failed, beneathError, exitCode }) => {
    driveStoringTermsExchange();
    vi.mocked(runExchange).mockImplementation(runExchangeWithAudit as never);
    const folders = ["out-a", "out-b"].map((name) => path.join(tmpDir, name));
    if (exitCode === 73)
      for (const folder of folders)
        fs.mkdirSync(resultFilePath(folder, sampleRecord.createdAt), {
          recursive: true,
        });
    else await failToBuildResult();
    onTestFinished(() => {
      vi.mocked(buildOutputTableRows).mockReturnValue({
        headers: [],
        rowCount: 0,
        rows: [],
      });
    });
    const { pA, pB, keyFileA, configPath } = await startCutPair(
      kept,
      online,
      writeConfig,
      {
        run: { output: folders[0] },
        ...(online === "neither" && { partnerRun: { output: folders[0] } }),
      },
    );
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator.status).toBe("rejected");
    if (initiator.status !== "rejected") return;
    expect(exitCodeForError(initiator.reason)).toBe(exitCode);
    const rendered = renderFailureForOperator(initiator.reason);
    const line = failed?.(keyFileA, configPath);
    if (beneathError) expect(rendered.endsWith(`\n${line}`)).toBe(true);
    else expect(rendered).not.toContain(keyFileA);
    expect(linesNaming(keyFileA)).toEqual(
      line === undefined || beneathError ? [] : [line],
    );
    expect(rendered.split("\n").includes(UNUSABLE_PARTNER_DATA_NEXT_STEP)).toBe(
      exitCode === 76,
    );
    if (exitCode === 76)
      expect(buildErrorEvent(initiator.reason, "output")).toMatchObject({
        category: "output",
      });
    expectNoRetryOrStartOver(rendered);
  },
  20_000,
);

test.each(COMPLETED_STATES)(
  "a run whose exchange completed and was then interrupted, $state: it is not told to retry or start over",
  async ({ online, kept, writeConfig, interrupted }) => {
    const exitSpy = recordProcessExit();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let atOutput = 0;
    let bothAtOutput!: () => void;
    const reachedOutput = new Promise<void>((resolve) => {
      bothAtOutput = resolve;
    });
    const holdAfterResult = {
      fileSyncRuntime: {
        onOutputComplete: async () => {
          atOutput += 1;
          if (atOutput === 2) bothAtOutput();
          await released;
          return { persisted: true };
        },
      },
    };
    driveStoringTermsExchange();
    const { pA, pB, keyFileA, configPath } = await startCutPair(
      kept,
      online,
      writeConfig,
      { run: holdAfterResult, partnerRun: holdAfterResult },
    );
    try {
      await reachedOutput;
      process.emit("SIGINT");
      await awaitSignalExits(exitSpy, 130, 2);
      release();
      await Promise.allSettled([pA, pB]);

      const line = interrupted?.(keyFileA, configPath);
      expect(linesNaming(keyFileA)).toEqual(line === undefined ? [] : [line]);
      expectNoRetryOrStartOver();
      expect(abortMarkersLeft()).toEqual([]);
    } finally {
      exitSpy.mockRestore();
      release();
      await Promise.allSettled([pA, pB]);
    }
  },
  20_000,
);

// The partner's failed save reaches an initiator after its own save, so no
// run of the two files can reconnect them.
test.each([
  {
    state: "that found a file at its configuration path",
    kept: false,
    writeConfig: lateFile,
    step: (k: string, c: string) =>
      `The key file ${k} was saved, but a file appeared at ${c} after the ` +
      "initial conflict check, so the configuration was not written, and " +
      `then the run stopped. Before you start again, delete ${k} and move ` +
      `the file at ${c} elsewhere.`,
  },
  {
    state: "whose configuration step failed",
    kept: false,
    writeConfig: throwingWrite,
    step: CUT_STEPS.freshWriteFailedOwnStep,
  },
  {
    state: "keeping a configuration the step did not refresh",
    kept: true,
    writeConfig: throwingWrite,
    step: CUT_STEPS.keptFailedOwnStep,
  },
])(
  "an online setup $state, whose partner then could not save the new secret, is never told to run alcove exchange",
  async ({ kept, writeConfig, step }) => {
    driveStoringTermsExchange();
    vi.mocked(runExchange).mockImplementation((() =>
      Promise.reject(
        new PeerAbortError(undefined, NEXT_SECRET_STORE_FAILED_ABORT_REASON),
      )) as never);
    const { pA, pB, keyFileA, configPath } = await startCutPair(
      kept,
      "initiator",
      writeConfig,
      { emptyStore: true },
    );
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator.status).toBe("rejected");
    if (initiator.status !== "rejected") return;
    expect(isNoHealSaveFailure(initiator.reason)).toBe(true);
    const rendered = renderFailureForOperator(initiator.reason);
    expect(rendered).toBe(
      `${sanitizeErrorForDisplay(initiator.reason)}\n${step(keyFileA, configPath)}`,
    );
    for (const line of [
      ...mockState.warnings,
      ...mockState.errors,
      ...mockState.infos,
      rendered,
    ])
      expect(line).not.toContain("alcove exchange");
  },
  20_000,
);

/** Drive the terms exchange, then hand A's receive-list recorder a fill. */
function fillReceiveListOnA(): void {
  driveStoringTermsExchange();
  vi.mocked(runExchange).mockImplementation((async (...args: unknown[]) => {
    const { onPayloadReceiveFilled } = args[3] as {
      onPayloadReceiveFilled?: (columns: string[]) => Promise<void>;
    };
    await onPayloadReceiveFilled?.(["dob"]);
    throw droppedConnection();
  }) as never);
}

test.each([
  {
    cell: "whose configuration step failed",
    failure: () => new Error("EACCES"),
    step: CUT_STEPS.freshWriteFailed,
  },
  {
    cell: "that found a file at its configuration path",
    failure: () => configAppearedLateRefusal(onlineSetupIn(false).configPath),
    step: (k: string, c: string) =>
      `The key file ${k} was saved, but a file appeared at ${c} after the ` +
      "initial conflict check, so the configuration was not written, and " +
      `then the run stopped. ${configAppearedLateStep(c)}`,
  },
])(
  "an online setup $cell stops at a receive-list fill, recording nothing, with the setup's step alone",
  async ({ failure, step }) => {
    fillReceiveListOnA();
    const recorded = vi.fn();
    const { pA, pB, keyFileA, configPath } = await startCutPair(
      false,
      "initiator",
      () => {
        throw failure();
      },
      { run: { recordPayloadReceiveFill: recorded } },
    );
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator.status).toBe("rejected");
    if (initiator.status !== "rejected") return;
    const { reason } = initiator;
    expect(recorded).not.toHaveBeenCalled();
    expect(exitCodeForError(reason)).toBe(64);
    const cause = { kind: "payload-columns-not-recorded" } as const;
    expect(renderFailureForOperator(reason)).toBe(
      `${sanitizeErrorForDisplay(reason)}\n${step(keyFileA, configPath)}`,
    );
    expect(sanitizeErrorForDisplay(reason)).toContain(
      failureCauseSentence(cause),
    );
    expect(sanitizeErrorForDisplay(reason)).toContain(
      `${configPath} was not written`,
    );
    expect(buildErrorEvent(reason, "run")).toMatchObject({
      category: "config",
      cause,
      nextStep: step(keyFileA, configPath),
    });
  },
  20_000,
);

test.each([
  { cell: "wrote its configuration", kept: false, writeFails: false },
  { cell: "kept its configuration", kept: true, writeFails: false },
  {
    cell: "kept its configuration and failed to refresh it",
    kept: true,
    writeFails: true,
  },
])(
  "an online setup that $cell records a receive-list fill",
  async ({ kept, writeFails }) => {
    fillReceiveListOnA();
    const recorded = vi.fn();
    const { pA, pB } = await startCutPair(
      kept,
      "initiator",
      () => {
        if (writeFails) throw new Error("the configuration step ran");
      },
      { run: { recordPayloadReceiveFill: recorded } },
    );
    await Promise.allSettled([pA, pB]);

    expect(recorded.mock.calls).toEqual([[["dob"]]]);
  },
  20_000,
);

test("an online invite whose exchange fails after it wrote its configuration names one retry, alcove exchange", async () => {
  const configPath = path.join(tmpDir, "alcove.yaml");
  const keyPath = path.join(tmpDir, ".alcove.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  const connection = {
    channel: "filedrop" as const,
    path: dropDir,
    options: TWO_PARTY_OPTIONS,
  };
  driveStoringTermsExchange();
  // B stays in the exchange until A's lines are read, so each is A's.
  let failB: (err: Error) => void = () => {};
  const waitingOnB = new Promise<never>((_, reject) => {
    failB = reject;
  });
  vi.mocked(runExchange).mockImplementation((async (...args: unknown[]) => {
    const { linkageTerms } = args[2] as PreparedExchange;
    if (linkageTerms.identity === "B") return waitingOnB;
    throw droppedConnection();
  }) as never);
  const pB = runProtocol({
    connection,
    auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
    prepared: minimalPreparedExchange({
      linkageTerms: getDefaultLinkageTerms("B"),
    }),
    output: undefined,
    verbosity: -1,
    loggerName: "test-b",
  });
  try {
    await waitForFirstPartyHello(dropDir);
    const linkageTerms = getDefaultLinkageTerms("A");
    const failure: unknown = await runOnlineBootstrap({
      connection,
      dataSpec: { linkageTerms },
      prepared: minimalPreparedExchange({ linkageTerms }),
      sharedSecret: TOKEN_A,
      expires: undefined,
      keyPath,
      configPath,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      writePlainLine: () => {},
    }).then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(failure).toBeInstanceOf(ConnectionError);
    expect(fs.existsSync(configPath)).toBe(true);
    expect(loadKeyFile(keyPath)?.sharedSecret).not.toBe(TOKEN_A);
    const shown = [
      ...mockState.warnings,
      ...mockState.errors,
      renderFailureForOperator(failure),
    ];
    expect(shown.filter((m) => /retry/i.test(m))).toEqual([
      IN_PLACE_LINES.retry(keyPath, configPath),
    ]);
    expect(renderFailureForOperator(failure)).toBe(
      "the exchange directory went away",
    );
  } finally {
    failB(new Error("test cleanup"));
    await Promise.allSettled([pB]);
  }
}, 20_000);

test.each([
  { setup: "fresh", kept: false },
  { setup: "kept", kept: true },
])(
  "an online setup, $setup configuration, whose handshake failed before any save names neither file and no 'alcove exchange'",
  async ({ kept }) => {
    const declined = () =>
      Promise.reject(new Error("partner declined the invitation"));
    driveTermsExchange({ initiator: declined, responder: declined });
    const { pA, pB, keyFileA, configPath } = await startCutPair(
      kept,
      "initiator",
    );
    const [initiator] = await Promise.allSettled([pA, pB]);

    expect(initiator.status).toBe("rejected");
    if (initiator.status !== "rejected") return;
    const shown = [
      ...mockState.warnings,
      ...mockState.errors,
      renderFailureForOperator(initiator.reason),
    ];
    expect(
      shown.filter(
        (m) =>
          m.includes("alcove exchange") ||
          m.includes(keyFileA) ||
          m.includes(configPath),
      ),
    ).toEqual([]);
  },
  20_000,
);

// The responder of an online setup saves no key file until it reads proceed,
// and the online commands refuse one already there, so one that stopped first
// has none to retry with, whether it keeps a configuration or not.

test.each([
  { setup: "fresh", kept: false },
  { setup: "kept", kept: true },
])(
  "a responder online setup, $setup configuration, that failed before its key-file save states a new invitation, not a retry",
  async ({ kept }) => {
    driveTermsExchange({
      initiator: async (rotation, nextSecret) => {
        await rotation.store(nextSecret);
        throw droppedConnection();
      },
      responder: (rotation) => {
        rotation.partnerMayHoldNextSecret?.(true);
        return Promise.reject(droppedConnection());
      },
    });
    const { pA, pB } = await startCutPair(kept, "responder");
    const [, responder] = await Promise.allSettled([pA, pB]);

    expect(responder.status).toBe("rejected");
    expect(mockState.errors.filter((m) => m === PARTNER_STEPS.failed)).toEqual([
      PARTNER_STEPS.failed,
    ]);
    expect(
      [...mockState.errors, ...mockState.warnings].some((m) =>
        m.includes("existing key file"),
      ),
    ).toBe(false);
  },
  20_000,
);

test.each([
  { setup: "fresh", kept: false },
  { setup: "kept", kept: true },
])(
  "a responder online setup, $setup configuration, interrupted before its key-file save states a new invitation, not a retry",
  async ({ kept }) => {
    const exitSpy = recordProcessExit();
    let waiting!: () => void;
    const responderWaiting = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    let failA: (err: Error) => void = () => {};
    let failB: (err: Error) => void = () => {};
    driveTermsExchange({
      initiator: async (rotation, nextSecret) => {
        await rotation.store(nextSecret);
        await new Promise<never>((_, reject) => {
          failA = reject;
        });
      },
      responder: (rotation) => {
        rotation.partnerMayHoldNextSecret?.(true);
        return new Promise<never>((_, reject) => {
          failB = reject;
          waiting();
        });
      },
    });
    const { pA, pB } = await startCutPair(kept, "responder");
    try {
      await responderWaiting;
      process.emit("SIGINT");
      await awaitSignalExits(exitSpy, 130, 2);

      expect(
        mockState.warnings.filter((m) => m === PARTNER_STEPS.interrupted),
      ).toEqual([PARTNER_STEPS.interrupted]);
      expect(
        [...mockState.errors, ...mockState.warnings].some((m) =>
          m.includes("existing key file"),
        ),
      ).toBe(false);
    } finally {
      exitSpy.mockRestore();
      failA(new Error("test cleanup"));
      failB(new Error("test cleanup"));
      await Promise.allSettled([pA, pB]);
    }
  },
  20_000,
);

// --- Machine-interface event stream (--event-stream) --------------------------
//
// The flag-on tests below mock fstatSync for fd 3 (so the fail-closed preflight
// passes deterministically regardless of how the test process was spawned) and
// read the events from the fd-3 capture installed in beforeEach. Each drains the
// capture with takeFd3Lines() and accounts for every line, so the afterEach
// empty-capture assertion doubles as an exactly-one-terminal-event check.

/**
 * Make fstatSync succeed for fd 3 (pass every other target through), and count
 * the fd-3 probes in the returned live state. The probe is the observable half
 * of opening the stream -- the fail-closed preflight -- so a test that hands
 * runProtocol an already-open emitter asserts the count stayed at zero.
 */
function mockFd3Open(): { preflightProbes: number } {
  const state = { preflightProbes: 0 };
  const realFstatSync = fs.fstatSync;
  vi.spyOn(fs, "fstatSync").mockImplementation(((
    fd: number,
    ...rest: unknown[]
  ) => {
    if (fd === EVENT_STREAM_FD) {
      state.preflightProbes += 1;
      return {} as fs.Stats;
    }
    return (realFstatSync as (...a: unknown[]) => fs.Stats)(fd, ...rest);
  }) as typeof fs.fstatSync);
  return state;
}

test("an expired shared secret under --event-stream emits exactly one terminal error event", async () => {
  // The expired-secret rejection (assertSharedSecretReadyForHandshake) fires in
  // the pre-connection prepare block, BEFORE the main try whose catch is the
  // other emission site; this pins that the prepare block's own catch emits the
  // terminal event for it. The error is a plain marked Error (not an
  // OperatorConfigError, not a security-kind ConnectionError), so the category
  // is "exchange" per the classification rules.
  mockFd3Open();
  try {
    await expect(
      runProtocol({
        connection: { channel: "filedrop", path: dropDir },
        auth: {
          sharedSecret: TOKEN_A,
          expires: "2000-01-01T00:00:00.000Z",
          keyStore: fileKeyStore(path.join(tmpDir, "expired.key")),
        },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        fileSyncRuntime: { eventStream: true },
      }),
    ).rejects.toThrow(/expired/);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // The events were flushed before the rejection propagated (emit precedes the
  // rethrow), so they are already in the capture here. The metrics summary
  // precedes the classified terminal error; both have the schema version.
  const lines = takeFd3Lines();
  expect(lines).toHaveLength(2);
  expect(lines[0].type).toBe("metrics");
  expect(lines[1].type).toBe("error");
  expect(lines[1].category).toBe("exchange");
  expect(lines[1].v).toBe(1);
  expect(String(lines[1].message)).toContain("expired");
});

test("a main-try failure under --event-stream emits exactly one terminal error event (no double emission)", async () => {
  // conn.open() on a nonexistent drop path rejects inside the main try, whose
  // catch is the other emission site. Exactly one terminal (error) line -- after
  // the single metrics summary -- proves the prepare block's catch did not also
  // fire for the same failure.
  mockFd3Open();
  try {
    await expect(
      runProtocol({
        connection: {
          channel: "filedrop",
          path: "/nonexistent-path-that-cannot-exist-alcove-test",
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        fileSyncRuntime: { eventStream: true },
      }),
    ).rejects.toThrow();
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  expect(lines).toHaveLength(2);
  expect(lines[0].type).toBe("metrics");
  expect(lines[1].type).toBe("error");
  expect(lines[1].category).toBe("exchange");
  expect(lines[1].v).toBe(1);
}, 20_000);

test("a close that throws during an organic failure still emits the terminal error event", async () => {
  // A layer close that throws OUTSIDE its own catch -- synchronously, before
  // it returns a promise at all -- propagates out of the cleanup the failure
  // path awaits before it emits. Unguarded, it would take the place of the
  // fault that ended the run and leave the run's one classified error event
  // unsent (docs/spec/CLI_EVENTS.md, Terminal-event guarantees).
  const realClose = FileSyncConnection.prototype.close;
  FileSyncConnection.prototype.close = function (): Promise<void> {
    throw new Error("close() threw before it returned a promise");
  };
  mockFd3Open();
  let failure: unknown;
  try {
    failure = await runProtocol({
      connection: {
        channel: "filedrop",
        path: "/nonexistent-path-that-cannot-exist-alcove-test",
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
      fileSyncRuntime: { eventStream: true },
    }).then(
      () => undefined,
      (err: unknown) => err,
    );
  } finally {
    FileSyncConnection.prototype.close = realClose;
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // What propagates is the fault the run failed on, not the cleanup's throw.
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).not.toContain("returned a promise");

  const lines = takeFd3Lines();
  expect(lines.map((line) => line.type)).toEqual(["metrics", "error"]);
  expect(lines[1].category).toBe("exchange");
  expect(String(lines[1].message)).not.toContain("returned a promise");
}, 20_000);

test("a close that throws deregisters the run's signal handlers all the same", async () => {
  // Cleanup is single-entry, so a throwing close is the last chance to take
  // this run's SIGINT and SIGTERM handlers off the process; left installed,
  // they accumulate wherever a caller drives runProtocol in-process, and the
  // max-listener threshold this run raised stays raised with them.
  const sigintBefore = process.listenerCount("SIGINT");
  const sigtermBefore = process.listenerCount("SIGTERM");
  const maxListenersBefore = process.getMaxListeners();
  const realClose = FileSyncConnection.prototype.close;
  FileSyncConnection.prototype.close = function (): Promise<void> {
    throw new Error("close() threw before it returned a promise");
  };
  try {
    await runProtocol({
      connection: {
        channel: "filedrop",
        path: "/nonexistent-path-that-cannot-exist-alcove-test",
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
    }).catch(() => undefined);
  } finally {
    FileSyncConnection.prototype.close = realClose;
  }

  expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
  expect(process.getMaxListeners()).toBe(maxListenersBefore);
}, 20_000);

test("a close that throws on a completed run still emits the terminal result event", async () => {
  // The success path's own cleanup: the exchange finished and the result,
  // record and receipt are on disk, so a layer close that throws OUTSIDE its
  // own catch -- synchronously, before it returns a promise at all -- must not
  // turn the run into a terminal error (docs/spec/CLI_EVENTS.md, Terminal-event
  // guarantees). Both parties throw from close, and each is closed for real in
  // the finally so no poller outlives the case.
  const realClose = FileSyncConnection.prototype.close;
  const unclosed = new Set<FileSyncConnection>();
  FileSyncConnection.prototype.close = function (
    this: FileSyncConnection,
  ): Promise<void> {
    unclosed.add(this);
    throw new Error("close() threw before it returned a promise");
  };
  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: path.join(tmpDir, "throwing-close.csv"),
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: path.join(tmpDir, "throwing-close-b.csv"),
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    FileSyncConnection.prototype.close = realClose;
    vi.mocked(fs.fstatSync).mockRestore();
    await Promise.all(
      [...unclosed].map((conn) => realClose.call(conn).catch(() => {})),
    );
  }

  const lines = takeFd3Lines();
  expect(lines.map((line) => line.type)).toEqual([
    "waitingForPartner",
    "stages",
    "metrics",
    "result",
  ]);
  // The exchange completed, so the run's status is the exchange's own.
  expect(process.exitCode).toBeUndefined();
}, 20_000);

// Which run a callback belongs to, for the close hook below. A two-party case
// closes two connections in one process while only one of the parties writes to
// fd 3, and the async context is what tells them apart: every continuation of a
// party's runProtocol call, its teardown close included, runs with the store
// the call was entered with.
const closeWatchParty = new AsyncLocalStorage<string>();

/**
 * Capture what fd 3 held when `party`'s own transport close began, reading it
 * back as the event types written to that point. The party's run is entered
 * through `closeWatchParty.run(party, ...)`; another party's close in the same
 * case is left alone.
 */
function snapshotStreamAtClose(party: string): {
  eventTypesAtClose: () => string[];
  restore: () => void;
} {
  const realClose = FileSyncConnection.prototype.close;
  let streamAtClose: string | undefined;
  FileSyncConnection.prototype.close = function (
    this: FileSyncConnection,
  ): Promise<void> {
    if (closeWatchParty.getStore() === party)
      streamAtClose ??= Buffer.concat(fd3Chunks).toString("utf8");
    return realClose.call(this);
  };
  return {
    eventTypesAtClose: () =>
      (streamAtClose ?? "")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => (JSON.parse(line) as { type: string }).type),
    restore: () => {
      FileSyncConnection.prototype.close = realClose;
    },
  };
}

test("the terminal event is on the stream before the transport close begins", async () => {
  // The ordering the stream's terminal-event guarantee rests on: the outcome
  // reaches a consumer without waiting on a close that has a ceiling of its
  // own, and everything the close then reports goes to the operator log alone
  // (docs/spec/CLI_EVENTS.md, Terminal-event guarantees). One party waits for a
  // partner who never arrives, so one connection is closed and the snapshot
  // below is that close's own.
  const watched = snapshotStreamAtClose("lone");
  mockFd3Open();
  try {
    await closeWatchParty.run("lone", () =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: {
            pollIntervalMs: 1,
            peerTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
            inactivityTimeoutMs: LONE_PARTY_PEER_BUDGET_MS,
          },
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        fileSyncRuntime: { eventStream: true },
      }).catch(() => undefined),
    );
  } finally {
    watched.restore();
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const typesAtClose = watched.eventTypesAtClose();
  expect(typesAtClose[typesAtClose.length - 1]).toBe("error");
  expect(typesAtClose[typesAtClose.length - 2]).toBe("metrics");
  // The close added nothing to what the outcome already said.
  expect(takeFd3Lines().map((line) => line.type)).toEqual(typesAtClose);
}, 20_000);

test("a completed exchange states its result before its own close begins", async () => {
  // The same ordering on the path that has an outcome to state: two parties
  // complete the exchange, and the metrics and result of the party reading fd 3
  // are already on the stream when its own close starts -- the close that on this
  // channel deletes its protocol files and can run to the teardown ceiling
  // (docs/spec/CLI_EVENTS.md, Terminal-event guarantees).
  const watched = snapshotStreamAtClose("a");
  mockFd3Open();
  try {
    await Promise.all([
      closeWatchParty.run("a", () =>
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: null,
          prepared: minimalPrepared,
          output: path.join(tmpDir, "close-after-result.csv"),
          verbosity: -1,
          loggerName: "test-a",
          fileSyncRuntime: { eventStream: true },
        }),
      ),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: path.join(tmpDir, "close-after-result-b.csv"),
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    watched.restore();
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const typesAtClose = watched.eventTypesAtClose();
  expect(typesAtClose.slice(-2)).toEqual(["metrics", "result"]);
  // The close added nothing to what the outcome already said.
  expect(takeFd3Lines().map((line) => line.type)).toEqual(typesAtClose);
}, 20_000);

test("a failure after the handshake states its error before its own close begins", async () => {
  // The failure path's own ordering, on the fault that has a handshake behind
  // it: both parties rotate their token, then this party fails in the exchange
  // and reaches teardown holding a session, an armed abort marker and files of
  // its own in the directory -- and its error is on the stream before any of
  // that is closed (docs/spec/CLI_EVENTS.md, Terminal-event guarantees). The
  // partner fails only on this party's abort: a partner failing first would
  // have this party's connection close itself ahead of its error.
  const keyFileA = path.join(tmpDir, "a.key");
  const keyFileB = path.join(tmpDir, "b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });
  async function failInTheExchange(conn: MessageConnection): Promise<never> {
    await waitForBothKeysRotated(keyFileA, keyFileB);
    if (closeWatchParty.getStore() !== "a") await conn.receive();
    throw new Error("simulated transport error after token rotation");
  }
  vi.mocked(runExchange)
    .mockImplementationOnce(failInTheExchange)
    .mockImplementationOnce(failInTheExchange);

  const watched = snapshotStreamAtClose("a");
  mockFd3Open();
  try {
    const settled = await Promise.allSettled([
      closeWatchParty.run("a", () =>
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
          prepared: minimalPrepared,
          output: undefined,
          verbosity: -1,
          loggerName: "test-a",
          fileSyncRuntime: { eventStream: true },
        }),
      ),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
    expect(settled.map((outcome) => outcome.status)).toEqual([
      "rejected",
      "rejected",
    ]);
  } finally {
    watched.restore();
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const typesAtClose = watched.eventTypesAtClose();
  expect(typesAtClose[typesAtClose.length - 1]).toBe("error");
  expect(typesAtClose[typesAtClose.length - 2]).toBe("metrics");
  // The close added nothing to what the outcome already said.
  expect(takeFd3Lines().map((line) => line.type)).toEqual(typesAtClose);
}, 20_000);

test("a count-only run's terminal event includes the count beside resultWritten:false", async () => {
  // The outcome a supervisor reading only fd 3 would otherwise misreport: a
  // count-only run writes no result file, so its terminal event has the same
  // resultWritten:false a withheld helper's does. The count is what separates
  // them, and it must ride the machine event rather than only the human log.
  mockCountOnlyRun("sender");

  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: path.join(tmpDir, "count-only-stream.csv"),
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  expect(lines.map((line) => line.type)).toEqual([
    "waitingForPartner",
    "stages",
    "metrics",
    "result",
  ]);
  expect(lines[3].resultWritten).toBe(false);
  expect(lines[3].intersectionCount).toBe(7);
  // The provenance the human line states rides the same event, so a console
  // rendering only fd 3 caveats the number exactly where the terminal does.
  expect(lines[3].countReportedByPartner).toBe(true);
}, 20_000);

test("a receiver seat's count-only event reports the count as computed here", async () => {
  // The other seat of the same pairing: this party ran the count-only round under
  // a mode the wire enforces, so its event states the provenance as false rather
  // than omitting the field. Omission is reserved for a run having no count at
  // all, so a consumer separating the two seats reads this value, not the field's
  // presence.
  mockCountOnlyRun("receiver");

  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: path.join(tmpDir, "count-only-receiver-stream.csv"),
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  expect(lines.map((line) => line.type)).toEqual([
    "waitingForPartner",
    "stages",
    "metrics",
    "result",
  ]);
  expect(lines[3].resultWritten).toBe(false);
  expect(lines[3].intersectionCount).toBe(7);
  expect(lines[3].countReportedByPartner).toBe(false);
}, 20_000);

test("a withheld result's terminal event has no count at all", async () => {
  // The other side of the same discriminant: a helper whose terms give it no
  // output table has no count either, so the field is absent rather than zero.
  vi.mocked(runExchange).mockImplementation((async () => {
    await defaultRunExchange();
    return {
      associationTable: undefined,
      partnerPayload: {},
      matching: STUB_MATCHING,
    };
  }) as never);

  mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: path.join(tmpDir, "withheld-stream.csv"),
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  expect(lines[lines.length - 1].type).toBe("result");
  expect(lines[lines.length - 1].resultWritten).toBe(false);
  expect("intersectionCount" in lines[lines.length - 1]).toBe(false);
  // With no count there is nothing to qualify, so the provenance field is absent
  // rather than a false that would be treated as a locally computed count.
  expect("countReportedByPartner" in lines[lines.length - 1]).toBe(false);
}, 20_000);

test("a run with no terminal sends its own step's time left on the stream", async () => {
  const pause = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  vi.mocked(runExchange).mockImplementation((async (
    ...args: Parameters<typeof runExchange>
  ) => {
    const report = args[3]!.onPsiProgress!;
    const step = { operation: "createServerSetup", elements: 40 } as const;
    report({ ...step, state: "started" });
    await pause(20);
    report({ ...step, state: "progress", processed: 10 });
    await pause(100);
    report({ ...step, state: "progress", processed: 20 });
    // Past the display's one-second redraw.
    await pause(1100);
    report({ ...step, state: "finished", durationMs: 1220 });
    return defaultRunExchange();
  }) as never);

  mockFd3Open();
  try {
    await Promise.all(
      [true, undefined].map((eventStream, index) =>
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: null,
          prepared: minimalPrepared,
          output: undefined,
          verbosity: -1,
          loggerName: `test-${index}`,
          fileSyncRuntime: { eventStream },
        }),
      ),
    );
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(
    takeFd3Lines().filter((line) => line.type === "ownProgress"),
  ).toStrictEqual([
    { v: 1, type: "ownProgress", step: "first", minutesLeft: 0 },
    { v: 1, type: "ownProgress" },
  ]);
}, 20_000);

test("an emitter passed instead of the flag receives every event, and no second stream is opened", async () => {
  // The object-reuse branch, which the online bootstrap takes: that caller opens
  // the stream itself (it emits persistence warnings from outside this frame)
  // and hands the emitter over. runProtocol must drive THAT object -- opening
  // one of its own would take a second fail-closed preflight and build a second
  // writer, splitting one run's events across two streams. Both halves of the
  // second open are observable here: this emitter goes nowhere near fd 3, so a
  // preflight probe or a captured fd-3 line could only come from a writer
  // runProtocol built for itself.
  const emitted: Array<{ event: string; args: unknown[] }> = [];
  const record =
    (event: string) =>
    (...args: unknown[]): void => {
      emitted.push({ event, args });
    };
  const emitter: EventStreamEmitter = {
    stages: record("stages"),
    stage: record("stage"),
    stageEnd: record("stageEnd"),
    waitingForPartner: record("waitingForPartner"),
    partnerReached: record("partnerReached"),
    partnerProgress: record("partnerProgress"),
    ownProgress: record("ownProgress"),
    warning: record("warning"),
    payloadReceiveTaken: record("payloadReceiveTaken"),
    logFileLoss: record("logFileLoss"),
    partnerCertificatePinned: record("partnerCertificatePinned"),
    invitationRelayEnrollment: record("invitationRelayEnrollment"),
    metrics: record("metrics"),
    result: record("result"),
    error: record("error"),
  };

  const fd3 = mockFd3Open();
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: emitter },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // The whole run reported through the caller's object, terminal event included.
  // A one-to-one matched run passes neither a count nor a cluster summary, so
  // the terminal call has what the deduplicate pair resolved to, both optional
  // arguments absent (the builder omits their fields entirely for it), and the
  // written table. A run with no key exchange names no suite.
  expect(emitted.map((e) => e.event)).toEqual([
    "waitingForPartner",
    "stages",
    "metrics",
    "result",
  ]);
  expect(emitted[3].args).toEqual([
    STUB_MATCHING,
    undefined,
    undefined,
    { matchedRows: 0 },
    undefined,
  ]);
  // Nothing re-ran the preflight and nothing reached the descriptor: the
  // already-preflighted emitter was reused rather than re-opened.
  expect(fd3.preflightProbes).toBe(0);
  expect(takeFd3Lines()).toHaveLength(0);
}, 20_000);

test("a --log-file that stopped taking lines mid-run is counted on the stream once, before the metrics event", async () => {
  // The unattended operator's record of a log file that lost lines: the
  // count reaches the stream as one warning ahead of the terminal events,
  // stderr holds the first failure and one summary, and the exit code is
  // untouched. The sink is process-wide and both parties share this process,
  // so whichever party ends first takes the report: party b records its
  // events too, and the assertions hold across the two.
  const partyB: Array<{ type: string; args: unknown[] }> = [];
  const recordB =
    (type: string) =>
    (...args: unknown[]): void => {
      partyB.push({ type, args });
    };
  const emitterB: EventStreamEmitter = {
    stages: recordB("stages"),
    stage: recordB("stage"),
    stageEnd: recordB("stageEnd"),
    waitingForPartner: recordB("waitingForPartner"),
    partnerReached: recordB("partnerReached"),
    partnerProgress: recordB("partnerProgress"),
    ownProgress: recordB("ownProgress"),
    warning: recordB("warning"),
    payloadReceiveTaken: recordB("payloadReceiveTaken"),
    logFileLoss: recordB("logFileLoss"),
    partnerCertificatePinned: recordB("partnerCertificatePinned"),
    invitationRelayEnrollment: recordB("invitationRelayEnrollment"),
    metrics: recordB("metrics"),
    result: recordB("result"),
    error: recordB("error"),
  };
  const openSpy = vi.spyOn(fs, "openSync");
  const sink = configureLogFile(path.join(tmpDir, "run.log"));
  const logFd = openSpy.mock.results[0].value as number;
  openSpy.mockRestore();
  const passThrough = vi.mocked(fs.writeSync).getMockImplementation() as (
    ...a: unknown[]
  ) => number;
  vi.mocked(fs.writeSync).mockImplementation(((
    fd: number,
    ...args: unknown[]
  ) => {
    if (fd === logFd)
      throw Object.assign(new Error("ENOSPC: no space left on device"), {
        code: "ENOSPC",
      });
    return passThrough(fd, ...args);
  }) as typeof fs.writeSync);
  const stderrWrites: string[] = [];
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: string | Uint8Array,
  ) => {
    stderrWrites.push(String(chunk));
    return true;
  }) as typeof process.stderr.write);

  mockFd3Open();
  try {
    sink.writePlain("first lost line");
    sink.writePlain("second lost line");
    sink.writePlain("third lost line");
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
        fileSyncRuntime: { eventStream: emitterB },
      }),
    ]);
    sink.close();
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
    stderrSpy.mockRestore();
  }

  const lines = takeFd3Lines();
  const typesA = lines.map((line) =>
    line.type === "warning" ? `warning:${String(line.source)}` : line.type,
  );
  const typesB = partyB.map((e) => e.type);
  const reportedByA = typesA.includes("warning:logFileLoss");
  expect(reportedByA ? typesA : typesB).toEqual(
    reportedByA
      ? [
          "waitingForPartner",
          "stages",
          "warning:logFileLoss",
          "metrics",
          "result",
        ]
      : ["waitingForPartner", "stages", "logFileLoss", "metrics", "result"],
  );
  expect(reportedByA ? typesB : typesA).toEqual([
    "waitingForPartner",
    "stages",
    "metrics",
    "result",
  ]);
  const [message, lostLines] = reportedByA
    ? [lines[2].message, lines[2].lostLines]
    : [(partyB[2].args[0] as MessageWithOperatorText).text, partyB[2].args[1]];
  expect(lostLines).toBe(3);
  expect(message).toContain("3 diagnostic lines could not be saved");
  expect(message).toMatch(
    /, and the file may be missing them\. Check the disk or mount holding the file before the next run\.$/,
  );
  expect(stderrWrites.filter((w) => w.includes("write error"))).toHaveLength(1);
  expect(
    stderrWrites.filter((w) => w.includes("could not be saved to log file")),
  ).toHaveLength(1);
  expect(process.exitCode).toBe(exitCodeBeforeTest);
}, 20_000);

// --- The caller's pre-terminal hook ------------------------------------------

/** The received-payload column set the mocked exchange reports. */
const OBSERVED_PARTNER_COLUMNS = ["dob", "zip"];

/** Complete both parties' exchanges with a partner payload holding `columns`. */
function mockExchangeObserving(columns: string[]): void {
  vi.mocked(runExchange).mockImplementation((async () => {
    const base = (await defaultRunExchange()) as Record<string, unknown>;
    return { ...base, partnerPayload: { columns, rowIndices: [], rows: [] } };
  }) as never);
}

test("a receive list the exchange fills is recorded, then named on the log escaped once", async () => {
  // The terms exchange hands the filled list to runProtocol's wrapper, which
  // records it through the caller before anything else moves and then logs
  // the columns taken, the line an unattended run leaves behind.
  const recorded: string[][] = [];
  const loggedAtRecord: boolean[] = [];
  vi.mocked(runExchange).mockImplementation((async (
    ...args: Parameters<typeof runExchange>
  ) => {
    await args[3].onPayloadReceiveFilled?.([
      "back\\slash",
      "bell\u0007",
      "zip\u202e",
    ]);
    return defaultRunExchange();
  }) as never);
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      recordPayloadReceiveFill: (columns) => {
        recorded.push(columns);
        loggedAtRecord.push(
          mockState.infos.some((line) => line.includes("payload.receive")),
        );
      },
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);
  expect(recorded).toEqual([["back\\slash", "bell\u0007", "zip\u202e"]]);
  expect(loggedAtRecord).toEqual([false]);
  const logged = mockState.infos.filter((line) =>
    line.includes("payload.receive was not set"),
  );
  expect(logged).toHaveLength(1);
  expect(logged[0]).toContain('"back\\\\slash", "bell\\x07", "zip\\u202e"');
  expect(logged[0]).not.toContain("back\\\\\\slash");
  for (const raw of ["\u0007", "\u202e"]) expect(logged[0]).not.toContain(raw);
}, 20_000);

test("a caller's fill notice replaces the info line for every fill", async () => {
  const noticed: string[][] = [];
  for (const columns of [["dob"], []]) {
    vi.mocked(runExchange).mockImplementation((async (
      ...args: Parameters<typeof runExchange>
    ) => {
      await args[3].onPayloadReceiveFilled?.(columns);
      return defaultRunExchange();
    }) as never);
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        recordPayloadReceiveFill: () => {},
        payloadReceiveFillNotice: (taken) => noticed.push(taken),
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  }
  expect(noticed).toEqual([["dob"], []]);
  expect(
    mockState.infos.filter((line) =>
      line.includes("payload.receive was not set"),
    ),
  ).toEqual([]);
}, 20_000);

test("the question before a receive list is filled reaches the exchange, and a run passing none asks nothing", async () => {
  const asked: string[][] = [];
  const offered: boolean[] = [];
  vi.mocked(runExchange).mockImplementation((async (
    ...args: Parameters<typeof runExchange>
  ) => {
    offered.push(args[3].onPayloadReceiveFill !== undefined);
    await args[3].onPayloadReceiveFill?.(["notes"]);
    return defaultRunExchange();
  }) as never);
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
      onPayloadReceiveFill: async (columns) => {
        asked.push(columns);
        return { accepted: true };
      },
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);
  expect(asked).toEqual([["notes"]]);
  expect(offered.sort()).toEqual([false, true]);
}, 20_000);

test("a loss reported from the pre-terminal hook precedes the terminal events and drops the on-disk claim", async () => {
  // The ordering the whole hook exists for, measured on the REAL stream. A
  // caller's last write -- the zero-setup `--save` configuration -- can fail,
  // and the warning naming that loss is
  // only useful ahead of the terminal event: the spec makes the terminal
  // event last, and a supervisor that stops there discards anything behind
  // it (apps/web's job manager drops post-terminal events outright). Driven
  // as the bootstrap drives it: the caller opens the stream and hands
  // runProtocol the emitter.
  //
  // The hook catches its own failure, as both real hooks do, so the run learns
  // of the loss from what the hook reports back and from nothing else: the
  // teardown notice each party states below is where that shows.
  mockState.expireTeardown = true;
  mockExchangeObserving(OBSERVED_PARTNER_COLUMNS);
  const emitter = openEventStreamWithFdWired();
  let called = false;
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: {
          eventStream: emitter,
          onOutputComplete: () => {
            called = true;
            reportPersistenceLoss("the lock-in was not recorded", emitter);
            return { persisted: false };
          },
        },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
    // Reported on the exit code too, from inside the hook rather than after it.
    expect(process.exitCode).toBe(73);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(called).toBe(true);
  expect(takeFd3Lines().map((line) => line.type)).toEqual([
    "waitingForPartner",
    "stages",
    "warning",
    "metrics",
    "result",
  ]);

  // What each party's abandoned close then tells its operator about the files
  // on disk. The party whose hook lost its write claims nothing; its partner,
  // which lost nothing, still claims everything -- and that difference is what
  // tells the two notices apart, both runs sharing this process and this log.
  const notices = mockState.errors.filter((line) =>
    line.includes("the transport did not finish closing"),
  );
  expect(notices).toHaveLength(2);
  expect(
    notices.filter((line) =>
      line.includes("everything it writes is already on disk"),
    ),
  ).toHaveLength(1);
}, 20_000);

test("a throw from the pre-terminal hook does not fail the completed exchange", async () => {
  // The hook reports its own losses, so a throw escaping it is a defect -- but
  // the exchange has already happened and cannot be undone by a local write, so
  // it must not turn a completed run into a failure. It still reports: an
  // unattended run that swallowed it silently would display as a clean success.
  mockExchangeObserving(OBSERVED_PARTNER_COLUMNS);
  const emitter = openEventStreamWithFdWired();
  let called = false;
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: {
          eventStream: emitter,
          onOutputComplete: () => {
            called = true;
            throw new Error("the hook let one escape");
          },
        },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
    // The run resolved: the exchange completed and reached the hook.
    expect(called).toBe(true);
    expect(process.exitCode).toBe(73);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  expect(lines.map((line) => line.type)).toEqual([
    "waitingForPartner",
    "stages",
    "warning",
    "metrics",
    "result",
  ]);
  // The cause stays on the human log; the stream warning has first-party
  // prose only, so no pre-rendered error text reaches it double-escaped.
  expect(lines[2].source).toBe("persistenceLoss");
  expect(String(lines[2].message)).not.toContain("let one escape");
  expect(mockState.errors.some((line) => line.includes("let one escape"))).toBe(
    true,
  );
}, 20_000);

// --- Stage/warning stderr sanitization -----------------------------------------

test("a hostile stage label and terms warning reach the human log neutralized", async () => {
  // The onStage/onWarning strings can derive from partner-authored linkage-key
  // and column names. Drive both callbacks with the repo's hostile patterns (a
  // bidi override and an ANSI ESC sequence) through a real two-party run and
  // assert the captured stderr lines have only the visible escapes.
  const hostileStageId = "user\u202eEVIL stage";
  const hostileWarning = "column \x1b[31mEVIL\x1b[0m mismatch";

  vi.mocked(runExchange).mockImplementationOnce((async (...args: unknown[]) => {
    const options = args[3] as {
      onStage?: (id: string) => void;
      onWarning?: (msg: string) => void;
    };
    // describeExchangeStages is mocked to [], so the raw id doubles as the
    // label the log line renders.
    options.onStage?.(hostileStageId);
    options.onWarning?.(hostileWarning);
    return defaultRunExchange();
  }) as never);

  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  const stageLine = mockState.infos.find((m) => m.includes("EVIL stage"));
  expect(stageLine).toBeDefined();
  expect(stageLine).not.toContain("\u202e");
  expect(stageLine).toContain("\\u202e");

  const warnLine = mockState.infos.find((m) => m.includes("terms exchange:"));
  expect(warnLine).toBeDefined();
  expect(warnLine).not.toContain("\x1b");
  expect(warnLine).toContain("\\x1b");
}, 20_000);

// --- connection_per_poll threads to the SFTP adapter -------------------------
//
// The resolved config's connectionPerPoll must set the SFTP adapter's
// ephemeralSessions constructor option, turning on connection-per-poll
// (ephemeral-session) mode end to end. The mock adapter records its constructor
// options so the wiring is asserted with no live server; the run then rejects at
// the pinned-host-key verifier, which is irrelevant here -- the constructor has
// already run and recorded its options.

test("runProtocol threads connection_per_poll into the adapter's ephemeralSessions", async () => {
  await runProtocol({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        hostKeyFingerprint: "SHA256:" + "A".repeat(43),
      },
      options: { connectionPerPoll: true },
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test",
  }).catch(() => undefined);
  expect(mockState.lastSftpAdapterOptions?.["ephemeralSessions"]).toBe(true);
});

test("runProtocol leaves ephemeralSessions unset when connection_per_poll is absent", async () => {
  await runProtocol({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        hostKeyFingerprint: "SHA256:" + "A".repeat(43),
      },
    },
    auth: null,
    prepared: minimalPrepared,
    output: undefined,
    verbosity: -1,
    loggerName: "test",
  }).catch(() => undefined);
  expect(
    mockState.lastSftpAdapterOptions?.["ephemeralSessions"],
  ).toBeUndefined();
});

// --- write_without_renaming is announced before the run connects -------------

for (const writeWithoutRenaming of [true, false])
  test(`runProtocol ${writeWithoutRenaming ? "logs once at info, and emits the event, naming the assumption" : "says nothing"} with write_without_renaming ${writeWithoutRenaming ? "on" : "off"}`, async () => {
    mockState.warnings.length = 0;
    mockFd3Open();
    try {
      await runProtocol({
        connection: {
          channel: "sftp",
          server: {
            host: "sftp.example.org",
            hostKeyFingerprint: "SHA256:" + "A".repeat(43),
          },
          options: { writeWithoutRenaming },
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test",
        fileSyncRuntime: { eventStream: true },
      }).catch(() => undefined);
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }
    const isNotice = (m: string): boolean =>
      m.includes("Writing without renaming");
    expect(mockState.warnings.filter(isNotice)).toEqual([]);
    const notices = mockState.infos.filter(isNotice);
    expect(notices).toEqual(
      writeWithoutRenaming ? [WRITE_WITHOUT_RENAMING_NOTICE] : [],
    );
    const events = takeFd3Lines().filter(
      (line) => line.source === "writeWithoutRenaming",
    );
    expect(events.map((line) => line.message)).toEqual(
      writeWithoutRenaming ? [WRITE_WITHOUT_RENAMING_NOTICE] : [],
    );
  });

// --- Security classification, end to end ---------------------------------------
//
// The two canonical trust-boundary failures must classify as category "security"
// on the event stream from their REAL production paths (not a hand-built
// ConnectionError): a failed key-exchange authentication driven by a genuine
// mismatched-secret handshake over the real filedrop transport, and an SFTP
// host-key verification failure driven through file-sync's real hostVerifier
// wrap (mocked transport). Both exit 77, the authentication code, pinned
// through the real runOrExit mapper fed the real captured error.

test("a mismatched shared secret under --event-stream emits category security and maps to exit 77", async () => {
  const keyFileA = path.join(tmpDir, "a.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });

  // Party B: a real peer running the real key exchange with a DIFFERENT
  // token, orchestrated by hand (open/synchronize/start, then
  // authenticateConnection) exactly as authentication.test.ts does. Its
  // teardown is deferred until both parties settle so its handshake files --
  // including a best-effort abort -- stay readable for party A. Its own
  // outcome is not asserted (it may see the generic failure or, if A's
  // teardown swept the abort file first, a bounded transport timeout).
  const connB = new FileSyncConnection(new LocalFSClient(), {
    verbose: -1,
    pollingFrequency: 10,
  });
  const partyB = (async () => {
    await connB.open({ channel: "filedrop", path: dropDir });
    await connB.synchronize();
    connB.start();
    const roleB = connB.handshakeRole;
    if (roleB === undefined) throw new Error("party B resolved no role");
    const mcB = fromEventConnection(connB, { inactivityTimeoutMs: 2000 });
    return authenticateConnection(mcB, { sharedSecret: TOKEN_B }, roleB, true, {
      history: [],
    });
  })();

  mockFd3Open();
  let resA: PromiseSettledResult<unknown>;
  try {
    [resA] = await Promise.allSettled([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      partyB,
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
    await connB.close().catch(() => {});
  }

  // The real handshake failure: the generic non-oracular message, held by a
  // security-kind AuthenticationError.
  expect(resA.status).toBe("rejected");
  const reasonA = (resA as PromiseRejectedResult).reason as unknown;
  expect(reasonA).toBeInstanceOf(AuthenticationError);
  expect((reasonA as ConnectionError).kind).toBe("security");
  expect((reasonA as ConnectionError).message).toBe(
    "key exchange authentication failed",
  );

  // Exactly one terminal event, classified security, after the metrics summary.
  const lines = takeFd3Lines();
  expect(lines).toHaveLength(3);
  expect(lines[0].type).toBe("waitingForPartner");
  expect(lines[1].type).toBe("metrics");
  expect(lines[2].type).toBe("error");
  expect(lines[2].category).toBe("security");
  expect(lines[2].v).toBe(1);

  // Feed the real captured error through the real command exit mapper.
  const exitSpy = captureProcessExit();
  try {
    await expect(
      runOrExit("test-a", () => Promise.reject(reasonA)),
    ).rejects.toThrow("exit:77");
    expect(exitSpy).toHaveBeenCalledWith(77);
  } finally {
    exitSpy.mockRestore();
  }
}, 20_000);

test("an SFTP host-key mismatch under --event-stream emits category security, its cause and its step, and maps to exit 77", async () => {
  // The pinned fingerprint is well-formed but matches no key, so file-sync's
  // real hostVerifier wrap (driven by the mocked adapter's connect) fails
  // closed with its mismatch error.
  mockFd3Open();
  let err: unknown;
  try {
    err = await runProtocol({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          hostKeyFingerprint: "SHA256:" + "A".repeat(43),
        },
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test",
      fileSyncRuntime: { eventStream: true },
    }).then(
      () => {
        throw new Error("expected the host-key mismatch to reject");
      },
      (e: unknown) => e,
    );
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect((err as Error).message).toMatch(/SFTP host-key verification failed/);
  expect(err).toBeInstanceOf(AuthenticationError);
  expect((err as ConnectionError).kind).toBe("security");

  const lines = takeFd3Lines();
  expect(lines).toHaveLength(2);
  expect(lines[0].type).toBe("metrics");
  expect(lines[1].type).toBe("error");
  expect(lines[1].category).toBe("security");
  expect(lines[1].v).toBe(1);
  expect(lines[1].cause).toEqual({
    kind: "sftp-host-key-changed",
    presented: expect.stringMatching(/^SHA256:/),
  });
  expect(lines[1].nextStep).toMatch(
    /^Confirm the new fingerprint with whoever runs the server before you accept it\./,
  );

  const exitSpy = captureProcessExit();
  try {
    await expect(runOrExit("test", () => Promise.reject(err))).rejects.toThrow(
      "exit:77",
    );
    expect(exitSpy).toHaveBeenCalledWith(77);
  } finally {
    exitSpy.mockRestore();
  }
});

test("a host-key divergence under --event-stream emits a warning event and still warns on stderr", async () => {
  // The divergence notice is the one control that catches a one-sided SFTP
  // interception, and a supervisor that discards child stderr on success (the
  // console job runner) would otherwise lose it -- so it must ride the fd-3
  // stream as a structured warning event, in addition to the human warn line.
  // The library composes the notice raw, so the partner's fingerprint -- a
  // value it advertised -- holds a backslash and a non-ASCII character here,
  // and each sink below is held to escaping it exactly once.
  const divergence =
    "Both observed key type 'ssh-ed25519', but this party observed " +
    `fingerprint SHA256:${"A".repeat(43)} while the partner observed ` +
    `SHA256:${"B".repeat(40)}a\\b\u00e9.`;
  const escapedOnce =
    "Both observed key type 'ssh-ed25519', but this party observed " +
    `fingerprint SHA256:${"A".repeat(43)} while the partner observed ` +
    `SHA256:${"B".repeat(40)}a\\\\b\\xe9.`;

  vi.mocked(runExchange).mockImplementation((async (...args: unknown[]) => {
    const options = args[3] as {
      onHostKeyDivergence?: (msg: string) => void;
    };
    options.onHostKeyDivergence?.(divergence);
    return defaultRunExchange();
  }) as never);

  mockFd3Open();
  try {
    // Party A runs flag-on; party B flag-off, so every captured fd-3 line is
    // A's (the afterEach empty-capture assertion backs this up). The mocked
    // runExchange fires the divergence callback for both parties, so the
    // emission is exercised regardless of which party reaches it first.
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // A's full stream: the wait for the partner, the one-shot (empty, mocked)
  // stage list, the divergence
  // warning, the metrics summary, and the success terminal event. The mocked
  // runExchange fires no onStage, so there is no stageEnd line.
  const lines = takeFd3Lines();
  expect(lines).toHaveLength(5);
  expect(lines[0].type).toBe("waitingForPartner");
  expect(lines[1].type).toBe("stages");
  expect(lines[2].type).toBe("warning");
  expect(lines[2].v).toBe(1);
  // The security signal of this stream, under a source of its own: a supervisor
  // alerting on it alone never has to read the prose of a routine notice.
  expect(lines[2].source).toBe("hostKeyDivergence");
  expect(lines[2].message).toBe(escapedOnce);
  expect(lines[2].unescapedMessage).toBe(divergence);
  expect(lines[3].type).toBe("metrics");
  expect(lines[4].type).toBe("result");

  // The stderr warn line is un-prefixed, unlike the "terms exchange:" lines
  // onWarning produces, and escapes the notice once.
  expect(mockState.warnings).toContain(escapedOnce);
}, 20_000);

test("a terms-exchange warning under --event-stream reaches the fd-3 warning event", async () => {
  // The partner-width notice (packages/exchange/src/protocolSetup.ts) is a
  // terms-exchange warning, so it rides onWarning. An unattended run is the case
  // it exists for -- nobody is watching the terminal when a scheduled exchange
  // runs wider than the terms its operator agreed to -- so it has to land on the
  // machine-readable stream a supervisor reads, not only on stderr.
  const widthNotice =
    "effective key count above the agreed terms: partner advertised 21 " +
    "value slot(s) per record against the 2 the agreed linkage keys imply; " +
    "the extra width is the partner's own declaration and is not shown in " +
    "the agreed terms";

  vi.mocked(runExchange).mockImplementation((async (...args: unknown[]) => {
    const options = args[3] as { onWarning?: (msg: string) => void };
    options.onWarning?.(widthNotice);
    return defaultRunExchange();
  }) as never);

  mockFd3Open();
  try {
    // Party A runs flag-on, party B flag-off, so every captured fd-3 line is A's.
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  const warning = lines.find((line) => line.type === "warning");
  expect(warning).toBeDefined();
  expect(warning!.v).toBe(1);
  expect(warning!.source).toBe("termsExchange");
  // Numbers and first-party prose only, and short of the per-value display cap,
  // so both sinks hold the notice whole: neither escape rewrites or cuts it.
  expect(warning!.message).toBe(widthNotice);
  // Present on the human log too, under the terms-exchange prefix.
  expect(
    mockState.infos.some(
      (line) => line.includes("terms exchange:") && line.includes(widthNotice),
    ),
  ).toBe(true);
}, 20_000);

test("a terms-exchange warning past the per-value cap reaches stderr as whole as it reaches fd 3", async () => {
  // A terms warning is a COMPOSITION -- first-party explanation and recovery
  // text around fragments each escaped and capped where they were
  // interpolated -- so both CLI sinks must hold one text; neither may
  // deliver less of it than the other. Capping the stderr line at the
  // per-value cap would delete the recovery clause a composed warning ends
  // on while fd 3 relays the whole of it. No warning the library composes today
  // is this wide, so the width is manufactured here.
  const partnerKeys = Array.from(
    { length: 12 },
    (_, index) => `partner_linkage_key_${index}`,
  ).join(", ");
  const composedWarning =
    `linkage key set mismatch: the partner's copy of the agreed terms names ` +
    `[${partnerKeys}], which is not the set this party's copy names; one ` +
    `party may have a stale copy of the linkage terms, so compare the two ` +
    `copies out of band before you re-run the exchange`;
  expect(composedWarning.length).toBeGreaterThan(DEFAULT_MAX_DISPLAY_LENGTH);
  expect(composedWarning.length).toBeLessThan(
    WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  );

  vi.mocked(runExchange).mockImplementation((async (...args: unknown[]) => {
    const options = args[3] as { onWarning?: (msg: string) => void };
    options.onWarning?.(composedWarning);
    return defaultRunExchange();
  }) as never);

  mockFd3Open();
  try {
    // Party A runs flag-on, party B flag-off, so every captured fd-3 line is A's.
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const warning = takeFd3Lines().find((line) => line.type === "warning");
  expect(warning).toBeDefined();
  expect(warning!.source).toBe("termsExchange");
  expect(warning!.message).toBe(composedWarning);

  // The same text on the human log, prefix aside: equality rather than
  // containment, so a cap that shortened either sink fails here.
  const stderrLine = mockState.infos.find((line) =>
    line.startsWith("terms exchange:"),
  );
  expect(stderrLine).toBe(`terms exchange: ${warning!.message as string}`);
  expect(stderrLine).not.toContain(DISPLAY_TRUNCATION_MARKER);
}, 20_000);

test("a failed configuration step under --event-stream emits a warning event before the success terminal event", async () => {
  // The run completes and writes its result, so the terminal event is a success:
  // a supervisor that discards stderr would treat the whole stream as a clean
  // provisioning while the configuration never reached disk. The warning event is
  // what tells it the setup is half provisioned, and it must arrive before the
  // terminal event like every other non-terminal line.
  const keyFileA = path.join(tmpDir, "hook-event-a.key");
  const keyFileB = path.join(tmpDir, "hook-event-b.key");
  saveKeyFile(keyFileA, { sharedSecret: TOKEN_A });
  saveKeyFile(keyFileB, { sharedSecret: TOKEN_A });

  mockFd3Open();
  try {
    // Party A runs flag-on and has the throwing hook; party B flag-off and
    // hookless, so every captured fd-3 line is A's.
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileA) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        onlineSetup: freshOnlineSetup(() => {
          throw new Error("simulated config write failure");
        }),
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: { sharedSecret: TOKEN_A, keyStore: fileKeyStore(keyFileB) },
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  // The hook runs right after the rotated save, which the terms exchange
  // makes, so its warning follows the stage list and precedes the rest.
  const lines = takeFd3Lines();
  expect(lines.map((l) => l.type)).toEqual([
    "waitingForPartner",
    "stages",
    "warning",
    "metrics",
    "result",
  ]);
  expect(lines[2].source).toBe("persistenceLoss");
  expect(String(lines[2].message)).toContain("did not complete");
  // The cause stays on the human log, which the warning event does not repeat
  // (its own escape pass would double-escape rendered error text).
  expect(String(lines[2].message)).not.toContain("simulated config write");
  expect(
    mockState.errors.some((m) => m.includes("simulated config write failure")),
  ).toBe(true);
}, 20_000);

// --- Stage timing and operational counters -------------------------------------

test("a successful run under --event-stream reports stage timing and counters", async () => {
  // Drive two real stage transitions through the mocked runExchange so the
  // stream sends a stageEnd (with a duration) for each completed stage, then a
  // metrics summary, then the success terminal event. recordsProcessed reflects
  // this party's own input row count; a clean filedrop run retried/reconnected
  // zero times.
  const preparedWithRows = minimalPreparedExchange({ rowCount: 7 });
  vi.mocked(runExchange).mockImplementation((async (...args: unknown[]) => {
    const options = args[3] as { onStage?: (id: string) => void };
    options.onStage?.("stage 1 / 2");
    options.onStage?.("stage 2 / 2");
    return defaultRunExchange();
  }) as never);

  mockFd3Open();
  try {
    // Party A runs flag-on; party B flag-off, so every captured fd-3 line is A's.
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: preparedWithRows,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: preparedWithRows,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    vi.mocked(fs.fstatSync).mockRestore();
  }

  const lines = takeFd3Lines();
  // A stageEnd closes each stage: the first when the second starts, the second
  // when the exchange completes. The metrics summary precedes the terminal event.
  expect(lines.map((l) => l.type)).toEqual([
    "waitingForPartner",
    "stages",
    "stage",
    "stageEnd",
    "stage",
    "stageEnd",
    "metrics",
    "result",
  ]);

  const stageEnds = lines.filter((l) => l.type === "stageEnd");
  expect(stageEnds.map((l) => l.id)).toEqual(["stage 1 / 2", "stage 2 / 2"]);
  for (const stageEnd of stageEnds) {
    expect(typeof stageEnd.durationMs).toBe("number");
    expect(stageEnd.durationMs as number).toBeGreaterThanOrEqual(0);
  }

  const metrics = lines.find((l) => l.type === "metrics")!;
  expect(metrics.v).toBe(1);
  expect(metrics.recordsProcessed).toBe(7);
  expect(metrics.transportRetries).toBe(0);
  expect(metrics.reconnects).toBe(0);
}, 20_000);

test("summarizes the dialing retries at normal verbosity, apart from any re-establishment", async () => {
  // Without --event-stream the reconnect counts reach the operator nowhere, so a
  // server that had to be dialed repeatedly would be invisible on a normal run.
  // runProtocol logs a one-line teardown summary at info instead. Force a
  // non-zero count on the (real) file-drop client via its connectRetryCount
  // getter; midExchangeReconnectCount stays 0 (a file-drop channel holds no
  // session), so this is the retries-only case: the summary reports the retries
  // and claims no re-establishment, which a retried dial is not.
  const connectRetrySpy = vi
    .spyOn(LocalFSClient.prototype, "connectRetryCount", "get")
    .mockReturnValue(3);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    connectRetrySpy.mockRestore();
  }

  expect(
    mockState.infos.some(
      (line) =>
        line.includes("connecting was retried 3 times") &&
        line.includes("during this exchange"),
    ),
  ).toBe(true);
  // No session was lost mid-exchange, so neither the re-establishment line nor
  // its session terminology -- which does not apply to a file-drop channel --
  // may appear.
  expect(mockState.infos.some((line) => line.includes("re-established"))).toBe(
    false,
  );
  expect(mockState.infos.some((line) => line.includes("mid-exchange"))).toBe(
    false,
  );
}, 20_000);

test("summary reports the sessions lost apart from the dialing retries", async () => {
  // A single merged reconnect number cannot tell benign dialing retries from
  // chronic mid-exchange session drops -- and a dial that never established
  // anything is no re-establishment at all. The summary states each on its own
  // line so the operator sees which one happened. Force 3 sessions lost and 1
  // dialing retry on the (real) file-drop client via its metric getters.
  const connectRetrySpy = vi
    .spyOn(LocalFSClient.prototype, "connectRetryCount", "get")
    .mockReturnValue(1);
  const midExchangeSpy = vi
    .spyOn(LocalFSClient.prototype, "midExchangeReconnectCount", "get")
    .mockReturnValue(3);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    connectRetrySpy.mockRestore();
    midExchangeSpy.mockRestore();
  }

  expect(
    mockState.infos.some((line) =>
      line.includes("the connection was lost and re-established 3 times"),
    ),
  ).toBe(true);
  expect(
    mockState.infos.some((line) =>
      line.includes("connecting was retried 1 time during this exchange"),
    ),
  ).toBe(true);
}, 20_000);

test("summarizes the forced idle-boundary releases apart from the reconnects", async () => {
  // In connection-per-poll mode a partner that never closes the connection makes
  // the release close it from this side, once per cycle. The inline WARN is paced
  // (the first, then every tenth), so a run whose last one falls between those
  // states its true total nowhere -- and an operator who left the run unattended
  // cannot tell afterwards how the partner's server behaved. The teardown summary
  // reports it, apart from the reconnect line and in terms that cannot be
  // mistaken for a dropped session. Forced on the (real) file-drop client via
  // its metric getter.
  const forcedSpy = vi
    .spyOn(LocalFSClient.prototype, "forcedReleaseCount", "get")
    .mockReturnValue(7);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    forcedSpy.mockRestore();
  }

  const summary = mockState.infos.find((line) =>
    line.includes("did not close when released at 7 idle boundaries"),
  );
  expect(summary).toBeDefined();
  expect(summary).toContain("so it was closed from this side");
  // The forced close is a mechanism rather than a verdict on who ended the
  // session -- a release forced over a transport a partner's drop had already
  // ended reaches it too -- so this line says nothing about whether a session was
  // lost, and must not tell the operator none was.
  expect(summary).not.toContain("not a dropped session");
  // Whether a session was lost at one of these boundaries is the reconnect
  // summary's to report, and this run staged none.
  expect(mockState.infos.some((line) => line.includes("re-established"))).toBe(
    false,
  );
}, 20_000);

test("summarizes the declined idle releases as a line apart from the forced ones", async () => {
  // The mode's other per-cycle outcome: the release gave up its wait for
  // another session transition and closed nothing, so the session it exists
  // to release was held across the idle gap. Its WARN is paced exactly like
  // the forced release's and states its true total nowhere else, so the
  // teardown summary reports it as its own line -- the two report opposite
  // outcomes, so a reader who saw them merged could not tell which boundary
  // this side ended. Both forced on the (real) file-drop client via distinct
  // metric getters and totals.
  const forcedSpy = vi
    .spyOn(LocalFSClient.prototype, "forcedReleaseCount", "get")
    .mockReturnValue(3);
  const declinedSpy = vi
    .spyOn(LocalFSClient.prototype, "declinedReleaseCount", "get")
    .mockReturnValue(5);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    forcedSpy.mockRestore();
    declinedSpy.mockRestore();
  }

  const declined = mockState.infos.find((line) =>
    line.includes("did not close the session at 5 idle boundaries"),
  );
  expect(declined).toBeDefined();
  expect(declined).toContain("not a dropped session");
  expect(declined).toContain("the session stayed live across those idle gaps");
  // The forced line is still its own, on its own count: nothing was summed, and
  // the decline does not borrow the forced release's "this side closed it".
  expect(declined).not.toContain("closed from this side");
  expect(
    mockState.infos.some(
      (line) =>
        line.includes("did not close when released at 3 idle boundaries") &&
        line.includes("so it was closed from this side"),
    ),
  ).toBe(true);
  expect(mockState.infos.some((line) => line.includes("8 idle"))).toBe(false);
  // Neither outcome is a reconnection, so nothing about them may reach the
  // reconnect summary.
  expect(mockState.infos.some((line) => line.includes("re-established"))).toBe(
    false,
  );
}, 20_000);

test("summarizes the boundaries the partner closed on request as the forced total's denominator", async () => {
  // The mode's ordinary outcome has no inline line at all -- nothing anomalous
  // happens when a server closes on request -- so the teardown summary is where an
  // operator learns it worked, and how often. Read beside the forced total it is
  // the denominator for: 3 forced out of 3 boundaries is a server that never
  // closes, 3 out of 60 is a server that occasionally lags, and the forced count
  // alone cannot tell them apart. Separate lines on separate counts, neither
  // summed into the other.
  const releasedSpy = vi
    .spyOn(LocalFSClient.prototype, "releasedBoundaryCount", "get")
    .mockReturnValue(57);
  const forcedSpy = vi
    .spyOn(LocalFSClient.prototype, "forcedReleaseCount", "get")
    .mockReturnValue(3);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    releasedSpy.mockRestore();
    forcedSpy.mockRestore();
  }

  const released = mockState.infos.find((line) =>
    line.includes("closed the SFTP session at 57 idle boundaries"),
  );
  expect(released).toBeDefined();
  expect(released).toContain("re-dialed at the start of the next poll cycle");
  // The mode working is not a session this side had to close itself, and not a
  // drop: neither the forced line nor the reconnect line absorbs it.
  expect(released).not.toContain("closed from this side");
  expect(
    mockState.infos.some((line) =>
      line.includes("did not close when released at 3 idle boundaries"),
    ),
  ).toBe(true);
  expect(mockState.infos.some((line) => line.includes("60 idle"))).toBe(false);
  expect(mockState.infos.some((line) => line.includes("re-established"))).toBe(
    false,
  );
}, 20_000);

test("summarizes the poll cycles a declined cycle-start re-dial skipped", async () => {
  // The dialing half of what the declined release reports for the releasing half:
  // one stuck transition declines both signals of the same cycle, and a cycle that
  // had no session at all is what the operator needs to see. Its inline WARN is
  // paced like every other, so the run total is stated nowhere else. Distinct
  // totals here, so neither line can be reporting the other's count.
  const skippedSpy = vi
    .spyOn(LocalFSClient.prototype, "declinedCycleRedialCount", "get")
    .mockReturnValue(4);
  const declinedSpy = vi
    .spyOn(LocalFSClient.prototype, "declinedReleaseCount", "get")
    .mockReturnValue(6);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    skippedSpy.mockRestore();
    declinedSpy.mockRestore();
  }

  const skipped = mockState.infos.find((line) =>
    line.includes("re-dial skipped 4 poll cycles"),
  );
  expect(skipped).toBeDefined();
  expect(skipped).toContain("not a dropped session");
  expect(skipped).toContain("those cycles had no session");
  expect(
    mockState.infos.some((line) =>
      line.includes("did not close the session at 6 idle boundaries"),
    ),
  ).toBe(true);
  expect(mockState.infos.some((line) => line.includes("10 poll"))).toBe(false);
  expect(mockState.infos.some((line) => line.includes("re-established"))).toBe(
    false,
  );
}, 20_000);

test("summarizes the held idle boundaries as a line apart from the forced and declined ones", async () => {
  // The mode's third per-cycle outcome, and the only one with no inline line
  // at all: a boundary held for an operation this side had issued is
  // ordinary, so it is never warned per occurrence. The run total is still
  // the operator's only signal that the mode stopped delivering per-cycle
  // sessions, so the teardown summary reports it as its own line naming its
  // own cause: neither a session this side closed nor a release that gave up
  // its wait.
  const forcedSpy = vi
    .spyOn(LocalFSClient.prototype, "forcedReleaseCount", "get")
    .mockReturnValue(3);
  const declinedSpy = vi
    .spyOn(LocalFSClient.prototype, "declinedReleaseCount", "get")
    .mockReturnValue(5);
  const heldSpy = vi
    .spyOn(LocalFSClient.prototype, "heldBoundaryCount", "get")
    .mockReturnValue(9);
  const stretchSpy = vi
    .spyOn(LocalFSClient.prototype, "heldBoundaryStretchCount", "get")
    .mockReturnValue(9);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    forcedSpy.mockRestore();
    declinedSpy.mockRestore();
    heldSpy.mockRestore();
    stretchSpy.mockRestore();
  }

  const held = mockState.infos.find((line) =>
    line.includes("held the SFTP session at 9 idle boundaries"),
  );
  expect(held).toBeDefined();
  expect(held).toContain("not a dropped session");
  expect(held).toContain(
    "an operation this side had issued was still unsettled",
  );
  expect(held).toContain("the session stayed live across those idle gaps");
  // It borrows neither sibling's cause: the forced line's socket this side closed,
  // or the decline's transition that did not complete within the release's wait.
  expect(held).not.toContain("closed from this side");
  expect(held).not.toContain("release's wait");
  // Both siblings still report their own counts, on their own lines.
  expect(
    mockState.infos.some(
      (line) =>
        line.includes("did not close when released at 3 idle boundaries") &&
        line.includes("so it was closed from this side"),
    ),
  ).toBe(true);
  expect(
    mockState.infos.some((line) =>
      line.includes("did not close the session at 5 idle boundaries"),
    ),
  ).toBe(true);
  // Nothing was summed into anything: not a pair, not all three.
  for (const summed of ["8 idle", "12 idle", "14 idle", "17 idle"])
    expect(mockState.infos.some((line) => line.includes(summed))).toBe(false);
  // A hold is not a reconnection, so nothing about it may reach the reconnect
  // summary.
  expect(mockState.infos.some((line) => line.includes("re-established"))).toBe(
    false,
  );
}, 20_000);

test("held boundaries exceeding their stretches state the stretch count", async () => {
  // What separates one unbounded operation holding twenty boundaries from twenty
  // that each settled in between: the first has stopped the mode for the rest of
  // the run, the second is the mode working. The boundary count alone cannot say
  // which, so the sub-clause states the stretches whenever they say something it
  // does not.
  const heldSpy = vi
    .spyOn(LocalFSClient.prototype, "heldBoundaryCount", "get")
    .mockReturnValue(20);
  const stretchSpy = vi
    .spyOn(LocalFSClient.prototype, "heldBoundaryStretchCount", "get")
    .mockReturnValue(2);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    heldSpy.mockRestore();
    stretchSpy.mockRestore();
  }

  const held = mockState.infos.find((line) =>
    line.includes("held the SFTP session at 20 idle boundaries"),
  );
  expect(held).toBeDefined();
  expect(held).toContain("in 2 unbroken stretches");
}, 20_000);

test("held boundaries equal to their stretches omit the stretch sub-clause", async () => {
  // Every hold cost exactly one boundary, so the sub-count restates the total and
  // adds nothing but noise.
  const heldSpy = vi
    .spyOn(LocalFSClient.prototype, "heldBoundaryCount", "get")
    .mockReturnValue(6);
  const stretchSpy = vi
    .spyOn(LocalFSClient.prototype, "heldBoundaryStretchCount", "get")
    .mockReturnValue(6);
  try {
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    heldSpy.mockRestore();
    stretchSpy.mockRestore();
  }

  const held = mockState.infos.find((line) =>
    line.includes("held the SFTP session at 6 idle boundaries"),
  );
  expect(held).toBeDefined();
  expect(held).not.toContain("unbroken");
}, 20_000);

test("a held boundary with no session drop leaves the reconnect total and the metrics event untouched", async () => {
  // A held boundary closed nothing, so nothing was lost. The reconnect total stays
  // what it would have been -- here zero, so the line does not appear at all -- and
  // the machine metrics event has its own three counters and nothing else.
  // Neither held count reaches either: they are an operator-facing line only.
  const heldSpy = vi
    .spyOn(LocalFSClient.prototype, "heldBoundaryCount", "get")
    .mockReturnValue(11);
  const stretchSpy = vi
    .spyOn(LocalFSClient.prototype, "heldBoundaryStretchCount", "get")
    .mockReturnValue(1);
  mockFd3Open();
  try {
    // Party A runs flag-on; party B flag-off, so every captured fd-3 line is A's.
    await Promise.all([
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-a",
        fileSyncRuntime: { eventStream: true },
      }),
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: TWO_PARTY_OPTIONS,
        },
        auth: null,
        prepared: minimalPrepared,
        output: undefined,
        verbosity: -1,
        loggerName: "test-b",
      }),
    ]);
  } finally {
    heldSpy.mockRestore();
    stretchSpy.mockRestore();
    vi.mocked(fs.fstatSync).mockRestore();
  }

  expect(
    mockState.infos.some((line) => line.includes("held the SFTP session")),
  ).toBe(true);
  expect(mockState.infos.some((line) => line.includes("re-established"))).toBe(
    false,
  );

  const lines = takeFd3Lines();
  const metrics = lines.find((l) => l.type === "metrics")!;
  expect(Object.keys(metrics).sort()).toEqual([
    "reconnects",
    "recordsProcessed",
    "transportRetries",
    "type",
    "v",
  ]);
  expect(metrics.reconnects).toBe(0);
  expect(metrics.transportRetries).toBe(0);
  expect(JSON.stringify(metrics)).not.toContain("11");
}, 20_000);

test("logs no reconnect or per-cycle boundary summary of any kind on a clean run", async () => {
  // The teardown summary is guarded on a non-zero count, so a normal exchange
  // stays quiet.
  await Promise.all([
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-a",
    }),
    runProtocol({
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: TWO_PARTY_OPTIONS,
      },
      auth: null,
      prepared: minimalPrepared,
      output: undefined,
      verbosity: -1,
      loggerName: "test-b",
    }),
  ]);

  expect(mockState.infos.some((line) => line.includes("re-established"))).toBe(
    false,
  );
  expect(mockState.infos.some((line) => line.includes("idle boundar"))).toBe(
    false,
  );
  expect(
    mockState.infos.some((line) => line.includes("did not close the session")),
  ).toBe(false);
  expect(
    mockState.infos.some((line) => line.includes("held the SFTP session")),
  ).toBe(false);
  expect(
    mockState.infos.some((line) => line.includes("closed the SFTP session")),
  ).toBe(false);
  expect(mockState.infos.some((line) => line.includes("poll cycle"))).toBe(
    false,
  );
}, 20_000);

test(
  "an aborted run under --event-stream reports metrics then the classified reason",
  { timeout: BOTH_ARMED_HANG_BACKSTOP_MS + 5_000 },
  async () => {
    // A mid-run fault after a stage started: the completed stage's timing is
    // already on the stream, and the terminal sequence is the metrics summary
    // followed by the classified error -- the machine-readable abort reason,
    // distinct from the free-text stderr log. No stageEnd fires for the in-flight
    // stage (only completed stages are timed).
    const preparedWithRows = minimalPreparedExchange({ rowCount: 4 });
    vi.mocked(runExchange).mockImplementation((async (...args: unknown[]) => {
      // Hold both parties here before either fault fires: the lock winner reaches
      // runExchange the moment it creates the lock, while the loser is still
      // between its EEXIST and the exists(lock) check that tells a live winner
      // from a departed one. Without the barrier the winner's teardown deletes
      // the lock inside that gap, and the loser -- which may be party A, the one
      // asserted below -- fails with "peer appears to have abandoned the
      // handshake" instead of the fault this test injects.
      await awaitBothArmed();
      const options = args[3] as { onStage?: (id: string) => void };
      options.onStage?.("stage 1 / 1");
      throw new Error("simulated mid-run transport fault");
    }) as never);

    // Two parties complete the real rendezvous before either reaches the mocked
    // runExchange, where both then throw. Only party A is flag-on; its outcome is
    // the one asserted (party B's is not).
    mockFd3Open();
    let resA: PromiseSettledResult<unknown>;
    try {
      [resA] = await Promise.allSettled([
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: null,
          prepared: preparedWithRows,
          output: undefined,
          verbosity: -1,
          loggerName: "test-a",
          fileSyncRuntime: { eventStream: true },
        }),
        runProtocol({
          connection: {
            channel: "filedrop",
            path: dropDir,
            options: TWO_PARTY_OPTIONS,
          },
          auth: null,
          prepared: preparedWithRows,
          output: undefined,
          verbosity: -1,
          loggerName: "test-b",
        }),
      ]);
    } finally {
      vi.mocked(fs.fstatSync).mockRestore();
    }
    // Both parties reached the mocked runExchange, so the barrier above held
    // rather than expiring: a run where one party never arrives still reports the
    // injected fault on the other, which would read green without this.
    expect(mockState.runExchangeEntries).toBe(2);
    expect(resA.status).toBe("rejected");
    expect(String((resA as PromiseRejectedResult).reason)).toContain(
      "simulated mid-run transport fault",
    );

    const lines = takeFd3Lines();
    // stages, stage(1) -- no stageEnd for the aborted in-flight stage -- metrics,
    // then the classified terminal error.
    expect(lines.map((l) => l.type)).toEqual([
      "waitingForPartner",
      "stages",
      "stage",
      "metrics",
      "error",
    ]);
    const metrics = lines.find((l) => l.type === "metrics")!;
    expect(metrics.recordsProcessed).toBe(4);
    const errorLine = lines.find((l) => l.type === "error")!;
    expect(errorLine.category).toBe("exchange");
    expect(String(errorLine.message)).toContain("simulated mid-run transport");
    expect(errorLine.exitCode).toBe(
      exitCodeForError((resA as PromiseRejectedResult).reason),
    );
  },
);
