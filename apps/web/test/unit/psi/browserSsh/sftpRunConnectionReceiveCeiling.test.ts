import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";
import {
  PeerAbortError,
  RoundSetLimitError,
  UsageError,
} from "@alcove/errors/errors";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { prepareForExchange, runExchange } from "@alcove/exchange/exchange";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import PSI from "@openmined/psi.js";
import { PSI_SET_TOO_LARGE_ABORT_REASON } from "@alcove/connection/partnerAbortFrame";
import { deriveAbortToken } from "@alcove/session/auth";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { fromEventConnection } from "@alcove/connection/messageConnection";
import { toBase64Url } from "@alcove/crypto-primitives/crypto";

import { authenticateExchange } from "@psi/authenticateExchange";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import { transportHolding } from "../../../utils/inMemorySftpTransport";

import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

// The most values a browser accepts in one PSI set, over SFTP: that its
// connection states it, and what each party does where a set is over it
// (docs/spec/LINKAGE_MEMORY.md, The receive ceiling;
// docs/spec/SINGLE_PASS_CEILING.md, The single-pass dataset ceiling). The
// server is held in memory, and no wait is shortened, so a party left waiting
// for its partner fails its test by timing out.

const CONNECTION: SFTPConnectionConfig = {
  channel: "sftp",
  server: {
    host: "sftp.example.org",
    path: "/exchange",
    username: "ana",
    hostKeyFingerprint: ["SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s"],
  },
};
const SHARED_SECRET = toBase64Url(new Uint8Array(32).fill(7));
const psiLibrary = await PSI();

let files: Map<string, Buffer>;
let ended: AbortController;

beforeEach(() => {
  files = new Map();
  ended = new AbortController();
});
afterEach(() => {
  ended.abort(new Error("the test ended"));
});

type PartyKind = "browser" | "command-line";

interface OpenParty {
  connection: MessageConnection;
  handshakeRole: HandshakeRole;
  arm: (sessionKey: Uint8Array<ArrayBuffer>) => Promise<void>;
  writeMarker: () => Promise<void>;
  seal: () => void;
}

async function openBrowser(): Promise<OpenParty> {
  const { connection, handshakeRole, abortMarker } =
    await openSftpRunConnection({
      connection: { ...CONNECTION, options: { pollIntervalMs: 5 } },
      relayUrl: "wss://relay.example.org/sftp",
      password: "typed at the run",
      signal: ended.signal,
      transport: () => transportHolding(files),
    });
  if (handshakeRole === undefined || abortMarker === undefined)
    throw new Error("the SFTP run opened without a role or an abort marker");
  return {
    connection,
    handshakeRole,
    arm: (sessionKey) => abortMarker.arm(sessionKey, handshakeRole),
    writeMarker: () => abortMarker.write(),
    seal: () => abortMarker.seal(),
  };
}

// A command-line party's connection, which states no ceiling.
async function openCommandLine(): Promise<OpenParty> {
  const fileSync = new FileSyncConnection(transportHolding(files), {
    verbose: -1,
  });
  await fileSync.open({ ...CONNECTION, options: { pollIntervalMs: 5 } });
  await fileSync.synchronize();
  const role = fileSync.handshakeRole!;
  fileSync.start();
  return {
    connection: fromEventConnection(fileSync),
    handshakeRole: role,
    arm: async (sessionKey) =>
      fileSync.armAbort(
        await deriveAbortToken(sessionKey, role),
        await deriveAbortToken(
          sessionKey,
          role === "initiator" ? "responder" : "initiator",
        ),
      ),
    writeMarker: () => fileSync.writeAbortMarker(),
    seal: () => fileSync.sealAbort(),
  };
}

type Agreed = Pick<LinkageTerms, "algorithm" | "linkageStrategy">;

function preparedNames(count: number, agreed: Agreed): PreparedExchange {
  return prepareForExchange(
    {
      linkageTerms: {
        version: "1.0.0",
        date: "2026-01-01",
        identity: "Tester",
        output: { expectsOutput: true, shareWithPartner: true },
        deduplicate: false,
        linkageFields: [{ name: "firstName", type: "first_name" }],
        linkageKeys: [
          { name: "firstName", elements: [{ field: "firstName" }] },
        ],
        ...agreed,
      },
    },
    "Tester",
    Array.from({ length: count }, (_unused, i) => ({
      first_name: `zq${String.fromCharCode(97 + i)}`,
    })),
    ["first_name"],
  );
}

interface PartyOutcome {
  /** What the run threw, or undefined where it completed. */
  error: unknown;
  /** The PSI frames the party sent. */
  psiFrames: number;
}

const isTermsMessage = (message: unknown): message is object =>
  typeof message === "object" &&
  message !== null &&
  "receiveCeiling" in message;

// One party from its open connection to its close: on a failure of its own
// it writes the abort marker, as every run past the key exchange does. With
// `readsNoCeiling` it takes its partner to have stated the protocol's maximum.
async function runParty(
  party: OpenParty,
  prepared: PreparedExchange,
  readsNoCeiling = false,
): Promise<PartyOutcome> {
  let psiFrames = 0;
  let secure: MessageConnection | undefined;
  try {
    const authenticated = await authenticateExchange(
      party.connection,
      party.handshakeRole,
      SHARED_SECRET,
    );
    secure = authenticated.connection;
    await party.arm(authenticated.sessionKey);
    const send = secure.send.bind(secure);
    secure.send = (data) => {
      if (data instanceof Uint8Array) psiFrames++;
      return send(data);
    };
    const receive = secure.receive.bind(secure);
    if (readsNoCeiling)
      secure.receive = async (timeoutMs) => {
        const message = await receive(timeoutMs);
        return isTermsMessage(message)
          ? { ...message, receiveCeiling: MAX_PSI_DECODE_ELEMENTS }
          : message;
      };
    await runExchange(secure, party.handshakeRole, prepared, {
      psiLibrary,
      verbosity: -1,
    });
    return { error: undefined, psiFrames };
  } catch (error) {
    if (!(error instanceof PeerAbortError)) await party.writeMarker();
    return { error, psiFrames };
  } finally {
    party.seal();
    await (secure ?? party.connection).close();
  }
}

// A browser of `browserValues` values against a partner of `partnerValues`,
// each browser party accepting `ceiling` in one PSI set.
async function runPair(
  partnerKind: PartyKind,
  agreed: Agreed,
  {
    browserValues = 5,
    partnerValues = 12,
    ceiling = 11,
    partnerReadsNoCeiling = false,
  } = {},
): Promise<{ browser: PartyOutcome; partner: PartyOutcome }> {
  const [browser, partner] = await Promise.all([
    openBrowser(),
    partnerKind === "browser" ? openBrowser() : openCommandLine(),
  ]);
  for (const { connection } of [browser, partner])
    if (connection.inboundPsiSetElementCeiling?.() !== undefined)
      connection.inboundPsiSetElementCeiling = () => ceiling;
  const [browserOutcome, partnerOutcome] = await Promise.all([
    runParty(browser, preparedNames(browserValues, agreed)),
    runParty(
      partner,
      preparedNames(partnerValues, agreed),
      partnerReadsNoCeiling,
    ),
  ]);
  return { browser: browserOutcome, partner: partnerOutcome };
}

const CASCADE: Agreed = { algorithm: "psi", linkageStrategy: "cascade" };
const COUNT_ONLY: Agreed = { algorithm: "psi-c", linkageStrategy: "cascade" };
const SINGLE_PASS: Agreed = {
  algorithm: "psi",
  linkageStrategy: "single-pass",
};

test("a browser SFTP run states the most values a browser accepts in one PSI set", async () => {
  const runs = await Promise.all([openBrowser(), openBrowser()]);
  for (const { connection } of runs)
    expect(connection.inboundPsiSetElementCeiling?.()).toBe(
      BROWSER_PSI_SET_MAX_ELEMENTS,
    );
  await Promise.all(runs.map(({ connection }) => connection.close()));
});

describe.each<PartyKind>(["command-line", "browser"])(
  "a browser over SFTP with a %s partner",
  (partnerKind) => {
    test.each([
      ["cascade", CASCADE],
      ["count-only", COUNT_ONLY],
    ])(
      "whose %s set is over the browser's ceiling: the partner refuses before sending it, and the browser is told",
      async (_, agreed) => {
        const { browser, partner } = await runPair(partnerKind, agreed);
        expect(partner.error).toBeInstanceOf(RoundSetLimitError);
        expect(failureCauseOf(partner.error)).toMatchObject({
          kind: "set-over-limit",
          stage: "after-terms",
          limit: "partner-ceiling",
          valueCount: 12,
          limitValues: 11,
        });
        expect(partner.psiFrames).toBe(0);
        expect(browser.error).toBeInstanceOf(PeerAbortError);
        expect((browser.error as PeerAbortError).partnerReason).toBe(
          PSI_SET_TOO_LARGE_ABORT_REASON,
        );
      },
    );

    test.each([
      ["the partner's", { browserValues: 5, partnerValues: 12 }],
      ["the browser's", { browserValues: 12, partnerValues: 5 }],
    ])(
      "in single-pass, with %s value slots over the browser's ceiling: both refuse for the size before either sends a set",
      async (_, sizes) => {
        const { browser, partner } = await runPair(
          partnerKind,
          SINGLE_PASS,
          sizes,
        );
        for (const { error, psiFrames } of [browser, partner]) {
          expect(error).toBeInstanceOf(UsageError);
          expect(failureCauseOf(error)).toMatchObject({
            kind: "single-pass-over-limit",
            limit: "value-slots",
            limitSlots: 11,
          });
          expect(psiFrames).toBe(0);
        }
      },
    );

    test.each([
      ["cascade", CASCADE],
      ["count-only", COUNT_ONLY],
      ["single-pass", SINGLE_PASS],
    ])("whose %s set is at the ceiling completes", async (_, agreed) => {
      const { browser, partner } = await runPair(partnerKind, agreed, {
        ceiling: 12,
      });
      expect(browser.error).toBeUndefined();
      expect(partner.error).toBeUndefined();
    });
  },
);

test("in single-pass, a partner that does not refuse for the size itself is told that the browser stopped", async () => {
  const { browser, partner } = await runPair("command-line", SINGLE_PASS, {
    partnerReadsNoCeiling: true,
  });
  expect(failureCauseOf(browser.error)).toMatchObject({
    kind: "single-pass-over-limit",
  });
  expect(browser.psiFrames).toBe(0);
  expect(partner.error).toBeInstanceOf(PeerAbortError);
});

test.each([
  ["cascade", CASCADE],
  ["count-only", COUNT_ONLY],
])(
  "a browser over SFTP sends a command-line partner a %s set over its own ceiling",
  async (_, agreed) => {
    const { browser, partner } = await runPair("command-line", agreed, {
      browserValues: 12,
      partnerValues: 5,
    });
    expect(browser.error).toBeUndefined();
    expect(partner.error).toBeUndefined();
  },
);
