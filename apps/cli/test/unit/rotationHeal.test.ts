// A one-sided rotation healed on the next run, and a stale key file refused,
// over a real file-drop connection and a real key exchange: only the PSI
// exchange is mocked, standing in for the terms exchange's store order
// (docs/spec/SHARED_SECRET_ROTATION.md, "The rotation at the terms exchange").

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { TermsRotation } from "@alcove/exchange/protocolSetup";

const mockState = vi.hoisted(() => ({
  warnings: [] as string[],
  infos: [] as string[],
  // How the mocked exchange ends: `complete` stores on both sides in the store
  // order and confirms on the initiator; `cut` stores on the initiator only
  // and ends both runs, as a lost `proceed` does.
  mode: "complete" as "complete" | "cut",
  dropFails: false,
  initiatorStored: undefined as (() => void) | undefined,
  responderStored: undefined as (() => void) | undefined,
  initiatorStoredAt: Promise.resolve() as Promise<void>,
  responderStoredAt: Promise.resolve() as Promise<void>,
}));

// The confirmation write, real unless a case makes it fail.
vi.mock("../../src/keyFile", async (importActual) => {
  const actual = await importActual<typeof import("../../src/keyFile")>();
  return {
    ...actual,
    dropPreviousSecret: (
      ...args: Parameters<typeof actual.dropPreviousSecret>
    ) => {
      if (mockState.dropFails)
        throw Object.assign(new Error("EACCES: permission denied, open"), {
          code: "EACCES",
          syscall: "open",
        });
      actual.dropPreviousSecret(...args);
    },
  };
});

vi.mock("@openmined/psi.js", () => ({
  default: vi.fn().mockResolvedValue({}),
}));

vi.mock("@alcove/untrusted-text/logger", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/untrusted-text/logger")>();
  return {
    ...actual,
    getLogger: () => ({
      info: (msg: string) => {
        mockState.infos.push(msg);
      },
      warn: (msg: string, ...args: unknown[]) => {
        mockState.warnings.push([msg, ...args.map(String)].join(" "));
      },
      error: () => {},
      debug: () => {},
      trace: () => {},
    }),
  };
});

vi.mock("@alcove/exchange/exchange", async (importActual) => {
  const actual =
    await importActual<typeof import("@alcove/exchange/exchange")>();
  const { ConnectionError } = await vi.importActual<
    typeof import("@alcove/errors/errors")
  >("@alcove/errors/errors");
  const { deriveNextSecret } = await import("@alcove/session/nextSecret");
  const runExchange = async (
    _conn: unknown,
    role: HandshakeRole,
    _prepared: unknown,
    options: { rotation?: TermsRotation },
  ): Promise<unknown> => {
    const rotation = options.rotation!;
    const { keyAgreementOutput, initiatorValue } = rotation.inputs;
    const nextSecret = await deriveNextSecret(
      keyAgreementOutput,
      initiatorValue,
      new Uint8Array(32),
    );
    if (role === "initiator") {
      await rotation.store(nextSecret);
      mockState.initiatorStored?.();
      if (mockState.mode === "cut")
        throw new ConnectionError("the partner went away", "transport");
      await mockState.responderStoredAt;
      await rotation.partnerStored?.();
    } else {
      rotation.partnerMayHoldNextSecret?.(true);
      await mockState.initiatorStoredAt;
      if (mockState.mode === "cut")
        throw new ConnectionError("the partner went away", "transport");
      await rotation.store(nextSecret);
      mockState.responderStored?.();
    }
    return {
      associationTable: [[], []],
      partnerPayload: {},
      matching: {
        localDeduplicate: false,
        partnerDeduplicate: false,
        cardinality: "one-to-one",
      },
    };
  };
  return {
    ...actual,
    runExchange,
    describeExchangeStages: vi.fn().mockReturnValue([]),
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

import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import {
  LocalCopyBehindError,
  PartnerCopyBehindError,
} from "@alcove/errors/errors";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { serializeKeyFile } from "@alcove/session/keyFile";
import { TERMINAL_FRAME_DRAIN_TIMEOUT_MS } from "@alcove/file-sync/fileSyncConnection";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import {
  invitedKeyContents,
  loadKeyFile,
  saveKeyFile,
  type KeyFile,
} from "../../src/keyFile";
import { runProtocol } from "../../src/protocol";
import type { EventStreamEmitter } from "../../src/eventStream";
import { exitCodeForError } from "../../src/util/exit";
import { fileKeyStore, type KeyStore } from "../../src/keyStore";
import { vaultKeyStore } from "../../src/vaultKeyStore";
import { fakeVault } from "../fakeVault";

// 32 zero bytes, and 32 0x01 bytes, in base64url.
const SECRET_X = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const SECRET_Y = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";

const PEER_BUDGET_MS = 15_000;
const OPTIONS = {
  pollIntervalMs: 1,
  peerTimeoutMs: PEER_BUDGET_MS,
  inactivityTimeoutMs: PEER_BUDGET_MS,
};

const AHEAD_WARNING_START =
  "The last run stopped before your partner saved the new shared secret";
const BEHIND_WARNING_START =
  "Your partner still had the shared secret from before your last run";

let tmpDir: string;
let dropDir: string;
let keyFileA: string;
let keyFileB: string;

function resetStoreOrder(): void {
  mockState.initiatorStoredAt = new Promise<void>((resolve) => {
    mockState.initiatorStored = resolve;
  });
  mockState.responderStoredAt = new Promise<void>((resolve) => {
    mockState.responderStored = resolve;
  });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-rotation-heal-"));
  dropDir = path.join(tmpDir, "drop");
  fs.mkdirSync(dropDir);
  keyFileA = path.join(tmpDir, "a.key");
  keyFileB = path.join(tmpDir, "b.key");
  mockState.warnings.length = 0;
  mockState.infos.length = 0;
  mockState.mode = "complete";
  mockState.dropFails = false;
  resetStoreOrder();
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The warnings each party's run emitted on its event stream. */
type Emitted = Record<"a" | "b", Array<[string, string]>>;

function recordingEmitter(sink: Array<[string, string]>): EventStreamEmitter {
  return new Proxy({} as EventStreamEmitter, {
    get: (_target, name) =>
      name === "warning"
        ? (source: string, message: string) => sink.push([source, message])
        : () => {},
  });
}

/**
 * Run both parties from their key files, the responder first: `initiator`
 * names which of the two takes the initiator's role, and `storeA` stands in
 * for `a`'s key file, whose contents it starts from. `settledAt` is when each
 * party's run ended, in `Date.now()` milliseconds.
 */
async function runBoth(
  initiator: "a" | "b",
  options: typeof OPTIONS = OPTIONS,
  storeA: KeyStore = fileKeyStore(keyFileA),
): Promise<{
  a: PromiseSettledResult<unknown>;
  b: PromiseSettledResult<unknown>;
  emitted: Emitted;
  settledAt: Record<"a" | "b", number>;
}> {
  resetStoreOrder();
  fs.rmSync(dropDir, { recursive: true, force: true });
  fs.mkdirSync(dropDir);
  const emitted: Emitted = { a: [], b: [] };
  const settledAt = { a: NaN, b: NaN };
  const run = (party: "a" | "b") => {
    const keyFilePath = party === "a" ? keyFileA : keyFileB;
    const keyFile = loadKeyFile(keyFilePath)!;
    return runProtocol({
      connection: { channel: "filedrop", path: dropDir, options },
      auth: {
        sharedSecret: keyFile.sharedSecret,
        expires: keyFile.expires,
        keyStore: party === "a" ? storeA : fileKeyStore(keyFilePath),
        previousSharedSecret: keyFile.previousSharedSecret,
        previousExpires: keyFile.previousExpires,
        rotationHistory: keyFile.rotationHistory,
        invitationVerifier: keyFile.invitationVerifier,
      },
      prepared: minimalPreparedExchange(),
      output: undefined,
      verbosity: -1,
      loggerName: `test-${party}`,
      fileSyncRuntime: { eventStream: recordingEmitter(emitted[party]) },
    }).finally(() => {
      settledAt[party] = Date.now();
    });
  };
  const responder = initiator === "a" ? "b" : "a";
  const second = run(responder);
  await waitForHello();
  const first = run(initiator);
  const settled = await Promise.allSettled(
    initiator === "a" ? [first, second] : [second, first],
  );
  return { a: settled[0], b: settled[1], emitted, settledAt };
}

async function waitForHello(): Promise<void> {
  const deadline = Date.now() + PEER_BUDGET_MS;
  while (!fs.readdirSync(dropDir).some((n) => /-hello-\d+\.json$/.test(n))) {
    if (Date.now() > deadline) throw new Error("no hello appeared");
    await new Promise((r) => setTimeout(r, 1));
  }
}

function heals(emitted: Array<[string, string]>): string[] {
  return emitted
    .filter(([source]) => source === "rotationHeal")
    .map(([, message]) => message);
}

/** A key file left as the cut run leaves the side that stored first. */
function expectAheadOf(file: KeyFile | undefined, previous: string): void {
  expect(file?.sharedSecret).not.toBe(previous);
  expect(file?.previousSharedSecret).toBe(previous);
}

test("a run cut after the initiator's store leaves it ahead, holding the secret the run used as its previous one", async () => {
  saveKeyFile(keyFileA, { sharedSecret: SECRET_X });
  saveKeyFile(keyFileB, { sharedSecret: SECRET_X });
  mockState.mode = "cut";

  const { a, b } = await runBoth("a");

  expect(a.status).toBe("rejected");
  expect(b.status).toBe("rejected");
  const ahead = loadKeyFile(keyFileA);
  expectAheadOf(ahead, SECRET_X);
  expect(ahead?.rotationHistory).toEqual([
    { verifier: await deriveHistoryVerifier(SECRET_X) },
  ]);
  const behind = loadKeyFile(keyFileB);
  expect(behind?.sharedSecret).toBe(SECRET_X);
  expect(behind?.previousSharedSecret).toBeUndefined();
  expect(behind?.rotationInFlightSince).toBeDefined();
}, 30_000);

test("both sides keep the invitation their key came from through a cut run and the run that heals it", async () => {
  const invited = await invitedKeyContents(SECRET_X);
  saveKeyFile(keyFileA, invited);
  saveKeyFile(keyFileB, invited);
  mockState.mode = "cut";
  await runBoth("a");
  expectAheadOf(loadKeyFile(keyFileA), SECRET_X);
  mockState.mode = "complete";
  const { a, b } = await runBoth("b");

  expect(a.status).toBe("fulfilled");
  expect(b.status).toBe("fulfilled");
  for (const keyFilePath of [keyFileA, keyFileB]) {
    const file = loadKeyFile(keyFilePath)!;
    expect(file.sharedSecret).not.toBe(SECRET_X);
    expect(file.invitationVerifier).toBe(invited.invitationVerifier);
  }
}, 30_000);

test.each([
  ["the side that was ahead initiates", "a"],
  ["the side that was behind initiates", "b"],
] as const)(
  "the next run heals a cut run when %s: both report it, and both end on one secret with no previous secret",
  async (_case, initiator) => {
    saveKeyFile(keyFileA, { sharedSecret: SECRET_X });
    saveKeyFile(keyFileB, { sharedSecret: SECRET_X });
    mockState.mode = "cut";
    await runBoth("a");
    expectAheadOf(loadKeyFile(keyFileA), SECRET_X);
    mockState.mode = "complete";

    const { a, b, emitted } = await runBoth(initiator);

    expect(a.status).toBe("fulfilled");
    expect(b.status).toBe("fulfilled");
    expect(heals(emitted.a)).toHaveLength(1);
    expect(heals(emitted.a)[0]).toMatch(new RegExp(`^${AHEAD_WARNING_START}`));
    expect(heals(emitted.b)).toHaveLength(1);
    expect(heals(emitted.b)[0]).toMatch(new RegExp(`^${BEHIND_WARNING_START}`));
    expect(
      mockState.warnings.filter((w) => w.startsWith(AHEAD_WARNING_START)),
    ).toHaveLength(1);
    const fileA = loadKeyFile(keyFileA)!;
    const fileB = loadKeyFile(keyFileB)!;
    expect(fileA.sharedSecret).toBe(fileB.sharedSecret);
    expect(fileA.sharedSecret).not.toBe(SECRET_X);
    for (const file of [fileA, fileB]) {
      expect(file.previousSharedSecret).toBeUndefined();
      expect(file.previousExpires).toBeUndefined();
      expect(file.rotationInFlightSince).toBeUndefined();
    }
    // The secret the cut run stored on one side alone is never added: both
    // histories hold the one secret the two sides retired.
    const retired = [{ verifier: await deriveHistoryVerifier(SECRET_X) }];
    expect(fileA.rotationHistory).toEqual(retired);
    expect(fileB.rotationHistory).toEqual(retired);
  },
  30_000,
);

test("a run whose initiator stopped before the responder's frame confirmed it runs as usual next time, and drops the previous secret", async () => {
  // Both stored the next secret; the initiator still holds the one before it.
  saveKeyFile(keyFileA, {
    sharedSecret: SECRET_Y,
    previousSharedSecret: SECRET_X,
  });
  saveKeyFile(keyFileB, { sharedSecret: SECRET_Y });

  const { a, b, emitted } = await runBoth("b");

  expect(a.status).toBe("fulfilled");
  expect(b.status).toBe("fulfilled");
  expect(heals(emitted.a)).toEqual([]);
  expect(heals(emitted.b)).toEqual([]);
  const fileA = loadKeyFile(keyFileA)!;
  const fileB = loadKeyFile(keyFileB)!;
  expect(fileA.sharedSecret).toBe(fileB.sharedSecret);
  expect(fileA.previousSharedSecret).toBeUndefined();
  expect(fileB.previousSharedSecret).toBeUndefined();
}, 30_000);

test("a completed run leaves no previous secret on either side", async () => {
  saveKeyFile(keyFileA, { sharedSecret: SECRET_X });
  saveKeyFile(keyFileB, { sharedSecret: SECRET_X });

  const { a, b, emitted } = await runBoth("a");

  expect(a.status).toBe("fulfilled");
  expect(b.status).toBe("fulfilled");
  expect([...heals(emitted.a), ...heals(emitted.b)]).toEqual([]);
  for (const keyFilePath of [keyFileA, keyFileB]) {
    const file = loadKeyFile(keyFilePath)!;
    expect(file.sharedSecret).not.toBe(SECRET_X);
    expect(file.previousSharedSecret).toBeUndefined();
  }
}, 30_000);

describe("a previous secret that could not be removed", () => {
  const NOTICE =
    "This run finished, but could not remove the previous shared secret from " +
    "the key file. A later run replaces it.";

  /** One completed run whose initiator, `a`, could not remove its previous secret. */
  async function runWithFailedDrop() {
    saveKeyFile(keyFileA, { sharedSecret: SECRET_X });
    saveKeyFile(keyFileB, { sharedSecret: SECRET_X });
    mockState.dropFails = true;
    const ran = await runBoth("a");
    mockState.dropFails = false;
    return ran;
  }

  test("does not fail either run: the initiator states it once and keeps both secrets", async () => {
    const { a, b, emitted } = await runWithFailedDrop();

    expect(a.status).toBe("fulfilled");
    expect(b.status).toBe("fulfilled");
    expect(emitted.a).toEqual([["previousSecretKept", NOTICE]]);
    expect(emitted.b).toEqual([]);
    expect(mockState.warnings.filter((w) => w === NOTICE)).toHaveLength(1);
    expect(mockState.warnings).toContain(
      `could not remove the previous shared secret from the key file at ` +
        `${keyFileA} (permission denied, EACCES)`,
    );
    expectAheadOf(loadKeyFile(keyFileA), SECRET_X);
    const partner = loadKeyFile(keyFileB);
    expect(partner?.sharedSecret).toBe(loadKeyFile(keyFileA)?.sharedSecret);
    expect(partner?.previousSharedSecret).toBeUndefined();
  }, 30_000);

  test.each([
    ["that side initiates", "a", "the new secret", 0],
    ["its partner initiates", "b", "the new secret", 0],
    ["that side initiates", "a", "the previous secret", 1],
    ["its partner initiates", "b", "the previous secret", 1],
  ] as const)(
    "is gone after the next run, where %s (%s) and the partner holds %s",
    async (_case, initiator, partnerHolds, healsEach) => {
      await runWithFailedDrop();
      const kept = loadKeyFile(keyFileA)!.sharedSecret;
      if (partnerHolds === "the previous secret")
        saveKeyFile(keyFileB, { sharedSecret: SECRET_X });

      const { a, b, emitted } = await runBoth(initiator);

      expect(a.status).toBe("fulfilled");
      expect(b.status).toBe("fulfilled");
      for (const party of ["a", "b"] as const) {
        expect(heals(emitted[party])).toHaveLength(healsEach);
        expect(emitted[party]).toHaveLength(healsEach);
      }
      const fileA = loadKeyFile(keyFileA)!;
      const fileB = loadKeyFile(keyFileB)!;
      expect(fileA.sharedSecret).toBe(fileB.sharedSecret);
      expect([SECRET_X, kept]).not.toContain(fileA.sharedSecret);
      expect(fileA.previousSharedSecret).toBeUndefined();
      expect(fileB.previousSharedSecret).toBeUndefined();
    },
    30_000,
  );

  test("from a Vault secret another copy changed is stated with the step for that copy", async () => {
    saveKeyFile(keyFileA, { sharedSecret: SECRET_X });
    saveKeyFile(keyFileB, { sharedSecret: SECRET_X });
    const server = fakeVault();
    server.seed(serializeKeyFile({ sharedSecret: SECRET_X }));
    const store = vaultKeyStore(
      {
        backend: "vault",
        address: "https://vault.example.org:8200",
        path: "alcove/agency-b",
        auth: { method: "kubernetes", role: "alcove-agency-b" },
      },
      {
        fetch: server.fetch,
        readServiceAccountToken: () => "eyJfake-for-tests",
      },
    );
    await store.open();
    const otherCopy = serializeKeyFile({ sharedSecret: SECRET_Y });

    const changedBeforeRemoval: KeyStore = {
      ...store,
      preflight: () => changedBeforeRemoval,
      dropPreviousSecret: (sharedSecret) => {
        server.seed(otherCopy);
        return store.dropPreviousSecret(sharedSecret);
      },
    };

    const { a, b, emitted } = await runBoth("a", OPTIONS, changedBeforeRemoval);

    expect(a.status).toBe("fulfilled");
    expect(b.status).toBe("fulfilled");
    const notice =
      "This run finished, but could not remove the previous shared secret " +
      "from the Vault secret, which changed after this run read it, so " +
      "another copy of this exchange may be running. Stop the other copy of " +
      "this exchange.";
    expect(emitted.a).toEqual([["previousSecretKept", notice]]);
    expect(mockState.warnings.filter((w) => w === notice)).toHaveLength(1);
    expect(server.stored()).toBe(otherCopy);
  }, 30_000);
});

describe("a key file whose access list could not be limited", () => {
  /**
   * `a`'s key file by a link to it, whose `edit` is refused as the owner-only
   * writer refuses it: in words that name the file the link resolves to.
   */
  function refusing(edit: "dropPreviousSecret" | "clearRotationInFlight"): {
    store: KeyStore;
    refusal: string;
  } {
    const link = path.join(tmpDir, "link.key");
    fs.symlinkSync(keyFileA, link);
    const message = messageWithOperatorText`Could not clear extended ACLs on ${operatorSuppliedText(fs.realpathSync(keyFileA))}; inspect them`;
    const store: KeyStore = {
      ...fileKeyStore(link),
      preflight: () => store,
      [edit]: () =>
        Promise.reject(
          keepOperatorSuppliedText(new Error(message.text), message),
        ),
    };
    return { store, refusal: message.text };
  }

  test("is named once where the previous secret stays", async () => {
    saveKeyFile(keyFileA, { sharedSecret: SECRET_X });
    saveKeyFile(keyFileB, { sharedSecret: SECRET_X });
    const { store, refusal } = refusing("dropPreviousSecret");

    const { a } = await runBoth("a", OPTIONS, store);

    expect(a.status).toBe("fulfilled");
    expect(mockState.warnings).toContain(
      "could not remove the previous shared secret from the key file: " +
        refusal,
    );
  }, 30_000);

  test("is named once where the key exchange stays marked in flight", async () => {
    saveKeyFile(keyFileA, {
      sharedSecret: SECRET_Y,
      rotationHistory: [{ verifier: await deriveHistoryVerifier(SECRET_X) }],
    });
    saveKeyFile(keyFileB, { sharedSecret: SECRET_X });
    const { store, refusal } = refusing("clearRotationInFlight");

    const { a } = await runBoth("a", OPTIONS, store);

    expect(a.status).toBe("rejected");
    expect(mockState.infos).toContain(
      "the key file still records this key exchange as in flight, because " +
        `removing that record failed: ${refusal}`,
    );
  }, 30_000);
});

// The timeout outlasts the 60 s drain, so a run that waits it out fails on its
// measured end rather than on the timeout.
test("a stale key file restored from backup is refused with exit 65 naming the recovery, its run ending at the refusal, and its partner fails with exit 77", async () => {
  // A rotated past X; B runs from a copy of X restored from backup.
  saveKeyFile(keyFileA, {
    sharedSecret: SECRET_Y,
    rotationHistory: [{ verifier: await deriveHistoryVerifier(SECRET_X) }],
  });
  saveKeyFile(keyFileB, { sharedSecret: SECRET_X });

  // The production inactivity default, under which the stale responder's
  // teardown would otherwise wait the full terminal-frame drain for a reply
  // its partner never reads.
  const { a, b, settledAt } = await runBoth("a", {
    ...OPTIONS,
    inactivityTimeoutMs: DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
  });

  expect(settledAt.b - settledAt.a).toBeLessThan(
    TERMINAL_FRAME_DRAIN_TIMEOUT_MS / 12,
  );
  expect(b.status).toBe("rejected");
  const stale = (b as PromiseRejectedResult).reason as Error;
  expect(stale).toBeInstanceOf(LocalCopyBehindError);
  expect(stale.message).toContain(
    "This copy of the exchange is older than the one on the other side.",
  );
  expect(stale.message).toContain("ask your partner for a new invitation");
  expect(exitCodeForError(stale)).toBe(65);
  expect(a.status).toBe("rejected");
  const current = (a as PromiseRejectedResult).reason as Error;
  expect(current).toBeInstanceOf(PartnerCopyBehindError);
  expect(exitCodeForError(current)).toBe(77);
  expect(current.message).toContain("treat this as a compromise");
  // Neither side changed its key file.
  expect(loadKeyFile(keyFileA)?.sharedSecret).toBe(SECRET_Y);
  expect(loadKeyFile(keyFileB)?.sharedSecret).toBe(SECRET_X);
}, 90_000);

test.each([
  {
    name: "the invitation's secret, names a partner that started again first",
    invitedWith: SECRET_X,
    begins:
      "The other side used a shared secret your side has replaced. If your " +
      "partner confirms they started again with the same invitation, you need " +
      "a new one.",
  },
  {
    name: "a later secret than the invitation's, names an older copy",
    invitedWith: SECRET_Y,
    begins: "The other side connected with an older copy of this exchange,",
  },
])(
  "a run whose key file replaced the secret its partner is on, $name",
  async ({ invitedWith, begins }) => {
    saveKeyFile(keyFileA, {
      sharedSecret: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI",
      rotationHistory: [{ verifier: await deriveHistoryVerifier(SECRET_X) }],
      invitationVerifier: await deriveHistoryVerifier(invitedWith),
    });
    saveKeyFile(keyFileB, { sharedSecret: SECRET_X });

    const { a } = await runBoth("a");

    const { reason } = a as PromiseRejectedResult;
    expect(reason).toBeInstanceOf(PartnerCopyBehindError);
    expect((reason as Error).message.startsWith(begins)).toBe(true);
    expect(exitCodeForError(reason)).toBe(77);
  },
  30_000,
);

test.each([
  {
    name: "the only one retired, names a partner that started again first",
    retired: [SECRET_X],
    begins: "The other side used a shared secret your side has replaced.",
  },
  {
    name: "the newest of several, names a partner that started again first",
    retired: [SECRET_X, SECRET_Y],
    begins: "The other side used a shared secret your side has replaced.",
  },
  {
    name: "replaced more than once since, names an older copy",
    retired: [SECRET_Y, SECRET_X],
    begins: "The other side connected with an older copy of this exchange,",
  },
])(
  "a run whose key file holds no invitation verifier, its partner on a secret $name",
  async ({ retired, begins }) => {
    saveKeyFile(keyFileA, {
      sharedSecret: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI",
      rotationHistory: await Promise.all(
        retired.map(async (secret) => ({
          verifier: await deriveHistoryVerifier(secret),
        })),
      ),
    });
    saveKeyFile(keyFileB, { sharedSecret: SECRET_X });

    const { a } = await runBoth("a");

    const { reason } = a as PromiseRejectedResult;
    expect(reason).toBeInstanceOf(PartnerCopyBehindError);
    expect((reason as Error).message.startsWith(begins)).toBe(true);
    expect(exitCodeForError(reason)).toBe(77);
  },
  30_000,
);
