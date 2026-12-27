import { readFileSync } from "node:fs";

import { afterEach, describe, expect, test, vi } from "vitest";

import { loadPsiBackend } from "@alcove/core/psi/psiBackend";

import {
  dialAsAcceptor,
  listenAsInviter,
} from "../../../src/psi/transport/rendezvous.js";
import { authenticateExchange } from "../../../src/psi/authenticateExchange.js";
import { failureFor } from "../../../src/exchange/runFailure.js";
import { openPeerMessageConnection } from "../../../src/psi/transport/peerMessageConnection.js";
import { useWebAcceptorExchange } from "../../../src/exchange/useWebAcceptorExchange.js";
import { useWebInviterExchange } from "../../../src/exchange/useWebInviterExchange.js";
import { waitForIncomingConnection } from "../../../src/psi/transport/waitForConnection.js";

import type * as ExchangeModule from "@alcove/core/exchange";
import type * as FirstRoundCapacityModule from "@alcove/core/exchange/firstRoundCapacity";
import type * as PsiBackendModule from "@alcove/core/psi/psiBackend";
import type {
  InvitationToken,
  WebRTCEndpoint,
} from "@alcove/core/config/invitation";
import type { AcceptorLaunch } from "../../../src/exchange/useAcceptorExchange.js";
import type { DataConnection } from "peerjs";
import type { GeneratedInvitation } from "../../../src/psi/invitation.js";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PackedEngine } from "@openmined/psi.js/packed";
import type Peer from "peerjs";
import type { PreparedExchange } from "@alcove/core/exchange";
import type { PsiBackendSelection } from "@alcove/core/psi/psiBackend";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type { RunFailure } from "../../../src/exchange/runFailure.js";

/**
 * The handshake role each ONE-SHOT web flow hands the key exchange, taken from
 * the key exchange's own arguments.
 *
 * The side-to-role table itself is pinned against the shared interop vectors in
 * webrtcInterop.test.ts, but a correct table read on the wrong key still fails
 * on the wire, and a web-to-web test cannot catch it -- a swapped key moves both
 * ends together. So each flow is driven here through its own hook; the CLI's
 * matching call sites are driven against the same fixture in apps/cli's suite,
 * and the managed re-run is covered the same way in managedRunDriver.test.ts.
 *
 * Everything below the hook is mocked at the transport boundaries the browser
 * suite owns -- the rendezvous, the inbound wait, the message connection,
 * and the handshake. The handshake mock rejects: the role is recorded by then,
 * and a rejection ends the run without a PSI exchange to stand up.
 */

interface InteropVectors {
  inputs: { sharedSecret: string };
  rendezvous: {
    sides: Array<{
      side: RendezvousRole;
      handshakeRole: HandshakeRole;
    }>;
  };
  signaling: { endpoint: WebRTCEndpoint };
  invitation: { token: InvitationToken };
}

const vectors = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../packages/testkit/vectors/webrtc-interop-vectors.json",
      import.meta.url,
    ),
    { encoding: "utf8" },
  ),
) as InteropVectors;

const sideVector = (side: RendezvousRole) => {
  const found = vectors.rendezvous.sides.find((s) => s.side === side);
  if (found === undefined) throw new Error(`no vector for side ${side}`);
  return found;
};

/**
 * A one-render harness for a React hook. The unit project runs on `node` with no
 * DOM to mount a component in, and these hooks need none: each starts its run
 * from an effect, so a single render plus a flush of the effects it queued
 * reaches the whole path under test. State written by the run goes into the
 * slots below, and `reread` reads it back; the rendered surface is the browser
 * project's subject.
 *
 * Only the five hooks these two flows use are substituted; anything else falls
 * through to React's own, which has no dispatcher outside a renderer.
 *
 * Hoisted because the `react` mock factory below is lifted above the file's
 * declarations.
 */
const reactHarness = vi.hoisted(() => {
  const slots: Array<{ current: unknown }> = [];
  const effects: Array<() => unknown> = [];
  let cursor = 0;
  const slotFor = (initial: () => unknown): { current: unknown } => {
    const box = slots[cursor] ?? { current: initial() };
    slots[cursor] = box;
    cursor += 1;
    return box;
  };
  const resolveInitial = (initial: unknown): unknown =>
    typeof initial === "function" ? (initial as () => unknown)() : initial;
  return {
    hooks: {
      useState: (initial: unknown) => {
        const box = slotFor(() => resolveInitial(initial));
        const setState = (next: unknown) => {
          box.current =
            typeof next === "function"
              ? (next as (previous: unknown) => unknown)(box.current)
              : next;
        };
        return [box.current, setState];
      },
      useRef: (initial: unknown) => slotFor(() => initial),
      useMemo: (factory: () => unknown) => slotFor(factory).current,
      useCallback: (callback: unknown) => slotFor(() => callback).current,
      useEffect: (effect: () => unknown) => {
        effects.push(effect);
      },
    },
    render<T>(hook: () => T): T {
      slots.length = 0;
      effects.length = 0;
      cursor = 0;
      const rendered = hook();
      for (const effect of effects.splice(0)) effect();
      return rendered;
    },
    /** Read the hook again over the state the run has written since, without
     * running its effects a second time. */
    reread<T>(hook: () => T): T {
      cursor = 0;
      const rendered = hook();
      effects.length = 0;
      return rendered;
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...reactHarness.hooks };
});

vi.mock("@openmined/psi.js/psi_wasm_web", () => ({
  default: () => Promise.resolve({}),
}));
vi.mock("@alcove/core/psi/psiBackend", async (importOriginal) => {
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

vi.mock("@alcove/core/exchange", async (importOriginal) => {
  const actual = await importOriginal<typeof ExchangeModule>();
  const { StandardizedDataset } =
    await import("@alcove/standardization/standardization");
  const stubLinkageTerms: LinkageTerms = {
    version: "1.0.0",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "single-pass",
    output: { expectsOutput: false, shareWithPartner: false },
    deduplicate: false,
    linkageFields: [],
    linkageKeys: [],
  };
  return {
    ...actual,
    // The rows and terms are not this file's subject, so the prepared exchange
    // is a stand-in and the stage tree built from it is empty.
    prepareForExchange: vi.fn(
      () =>
        ({
          metadata: [],
          linkageTerms: stubLinkageTerms,
          dataset: new StandardizedDataset([], []),
          rawRows: [],
          rowCount: 0,
        }) satisfies PreparedExchange,
    ),
    describeExchangeStages: vi.fn(() => []),
  };
});

vi.mock("@alcove/core/exchange/firstRoundCapacity", async (importOriginal) => {
  const actual = await importOriginal<typeof FirstRoundCapacityModule>();
  return {
    ...actual,
    // The acceptor's prepared exchange is a stand-in with no terms to size.
    assertFirstRoundWithinSetMaximum: vi.fn(),
  };
});
vi.mock("../../../src/exchange/acceptorExchange.js", () => ({
  prepareAcceptorExchange: vi.fn(() => ({})),
}));
vi.mock("../../../src/psi/transport/rendezvous.js", () => ({
  listenAsInviter: vi.fn(),
  dialAsAcceptor: vi.fn(),
}));
vi.mock(
  "../../../src/psi/transport/waitForConnection.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    waitForIncomingConnection: vi.fn(),
  }),
);
vi.mock("../../../src/psi/transport/peerMessageConnection.js", () => ({
  openPeerMessageConnection: vi.fn(),
}));
vi.mock("../../../src/psi/authenticateExchange.js", () => ({
  authenticateExchange: vi.fn(),
  hasRecoveryHint: vi.fn(() => false),
}));

const mockedAuthenticate = vi.mocked(authenticateExchange);
const mockedListen = vi.mocked(listenAsInviter);
const mockedDial = vi.mocked(dialAsAcceptor);
const mockedWaitForIncoming = vi.mocked(waitForIncomingConnection);
const mockedOpen = vi.mocked(openPeerMessageConnection);

/** The peer, channel, and message connection the mocked transport hands the
 * flow, and the handshake failure that ends the run once the role is recorded. */
function scriptTransport(): { mc: MessageConnection } {
  const peer = { disconnect: vi.fn(), destroy: vi.fn() };
  const conn = { once: vi.fn(), off: vi.fn(), close: vi.fn() };
  const mc = {
    close: vi.fn(() => Promise.resolve()),
  } as unknown as MessageConnection;
  mockedListen.mockResolvedValue(peer as unknown as Peer);
  mockedWaitForIncoming.mockResolvedValue(conn as unknown as DataConnection);
  mockedDial.mockResolvedValue([
    peer as unknown as Peer,
    conn as unknown as DataConnection,
  ]);
  mockedOpen.mockResolvedValue(mc);
  mockedAuthenticate.mockRejectedValue(new Error("handshake refused"));
  return { mc };
}

/** Only the fields the inviter flow reads on the browser path: the secret and
 * expiry it authenticates with, the endpoint it registers at, and the
 * terms/rows its prepare stands in for. */
const MINTED = {
  linkageTerms: vectors.invitation.token.linkageTerms,
  sharedSecret: vectors.inputs.sharedSecret,
  expires: vectors.invitation.token.expires,
  connectionEndpoint: vectors.signaling.endpoint,
  rawRows: [],
  columns: [],
} as unknown as GeneratedInvitation;

/** Only the fields the acceptor flow reads on the browser path: the accepted
 * invitation whose endpoint routes it to WebRTC, and the token it authenticates
 * with. */
const LAUNCH = {
  invitation: {
    source: "decoded",
    token: vectors.invitation.token,
    terms: vectors.invitation.token,
    endpoint: vectors.signaling.endpoint,
  },
  acceptorName: "Interop Fixture Acceptor",
  rawRows: [],
  columns: [],
  edits: { metadata: {} },
  inputSource: { kind: "workFile", name: "input.csv" },
} as unknown as AcceptorLaunch;

// Both hooks route a run's failure to a dev-gated console.error, and the
// refused handshake is how this file leaves the run rather than what it asserts.
vi.spyOn(console, "error").mockImplementation(() => {});

afterEach(() => {
  vi.clearAllMocks();
});

describe("the handshake role each one-shot web flow takes", () => {
  test("the inviter flow authenticates in the vector's inviter role", async () => {
    const inviter = sideVector("inviter");
    const { mc } = scriptTransport();

    reactHarness.render(() =>
      useWebInviterExchange({
        invitation: MINTED,
        inviterName: "Interop Fixture Party",
        channel: "browser",
      }),
    );

    await vi.waitFor(() => expect(mockedAuthenticate).toHaveBeenCalled());
    expect(mockedAuthenticate).toHaveBeenCalledWith(
      mc,
      inviter.handshakeRole,
      MINTED.sharedSecret,
      MINTED.expires,
    );
  });

  test("the acceptor flow authenticates in the vector's acceptor role", async () => {
    const acceptor = sideVector("acceptor");
    const { mc } = scriptTransport();

    reactHarness.render(() => useWebAcceptorExchange({ launch: LAUNCH }));

    await vi.waitFor(() => expect(mockedAuthenticate).toHaveBeenCalled());
    expect(mockedAuthenticate).toHaveBeenCalledWith(
      mc,
      acceptor.handshakeRole,
      vectors.invitation.token.sharedSecret,
      vectors.invitation.token.expires,
    );
  });
});

describe("a PSI library that fails to load", () => {
  const LOAD_FAILURE = "the PSI library did not load";

  test.each<{
    name: string;
    useFlow: () => { failure: RunFailure | undefined };
  }>([
    {
      name: "inviter",
      useFlow: () =>
        useWebInviterExchange({
          invitation: MINTED,
          inviterName: "Interop Fixture Party",
          channel: "browser",
        }),
    },
    {
      name: "acceptor",
      useFlow: () => useWebAcceptorExchange({ launch: LAUNCH }),
    },
  ])("ends the $name's run before it connects", async ({ useFlow }) => {
    scriptTransport();
    vi.mocked(loadPsiBackend).mockRejectedValueOnce(new Error(LOAD_FAILURE));

    reactHarness.render(useFlow);

    const failure = await vi.waitFor(() => {
      const reported = reactHarness.reread(useFlow).failure;
      expect(reported).toBeDefined();
      return reported;
    });
    expect(failure).toMatchObject(
      failureFor("exchange", new Error(LOAD_FAILURE)),
    );
    expect(mockedListen).not.toHaveBeenCalled();
    expect(mockedWaitForIncoming).not.toHaveBeenCalled();
    expect(mockedDial).not.toHaveBeenCalled();
    expect(mockedAuthenticate).not.toHaveBeenCalled();
  });
});

// The same harness reaches the dial, so the relays the acceptor flow lists are
// read off it: the launch's allowed relays decide them, not browser storage.
describe("the relays the acceptor flow dials with", () => {
  const KEPT_URL = "turn:partner.example.net:3478";
  const LEFT_OUT_URL = "turns:other.example.net:443?transport=tcp";
  const relayLaunch = (
    allowedRelays: ReadonlyArray<string> | undefined,
  ): AcceptorLaunch => ({
    ...LAUNCH,
    invitation: {
      ...LAUNCH.invitation,
      endpoint: {
        ...vectors.signaling.endpoint,
        relay: { turn: [KEPT_URL, LEFT_OUT_URL], stun: [] },
      },
    },
    allowedRelays,
  });

  test("lists only the TURN urls the launch's allowed relays keep", async () => {
    scriptTransport();

    reactHarness.render(() =>
      useWebAcceptorExchange({ launch: relayLaunch(["partner.example.net"]) }),
    );

    await vi.waitFor(() => expect(mockedDial).toHaveBeenCalled());
    expect(mockedDial.mock.calls[0]?.[2]).toMatchObject({
      relay: { turn: [KEPT_URL] },
      relaysLeftOut: [LEFT_OUT_URL],
    });
  });

  test("lists every TURN url where the launch sets none", async () => {
    scriptTransport();

    reactHarness.render(() =>
      useWebAcceptorExchange({ launch: relayLaunch(undefined) }),
    );

    await vi.waitFor(() => expect(mockedDial).toHaveBeenCalled());
    expect(mockedDial.mock.calls[0]?.[2]).toMatchObject({
      relay: { turn: [KEPT_URL, LEFT_OUT_URL] },
      relaysLeftOut: [],
    });
  });
});
