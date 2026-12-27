import { afterEach, describe, expect, test, vi } from "vitest";

import { runExchangeLifecycle } from "../../../src/psi/exchangeLifecycle.js";
import { useWebAcceptorExchange } from "../../../src/exchange/useWebAcceptorExchange.js";

import type { AcceptorLaunch } from "../../../src/exchange/useAcceptorExchange.js";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

/**
 * The inviter's signing fingerprint an accepted invitation states reaches the
 * run as the partner pin, on each transport the browser acceptor runs over.
 * The hook is rendered once through the same single-render harness
 * webrtcInteropHooks.test.ts uses, and the lifecycle it hands the driver is
 * the boundary stubbed: the options it was called with are the wiring under
 * test, from the hook's accept through the in-browser driver.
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
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...reactHarness.hooks };
});

vi.mock("@openmined/psi.js/psi_wasm_web", () => ({
  default: () => Promise.resolve({}),
}));

vi.mock("../../../src/psi/exchangeLifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runExchangeLifecycle: vi.fn(() => Promise.resolve()),
}));

const mockedRunLifecycle = vi.mocked(runExchangeLifecycle);

const PINNED = "P".repeat(43);
const SIGNER = { name: "acceptor signing key" } as unknown as SigningKeyHandle;

function launchFor(
  channel: "webrtc" | "sftp",
  inviterSigningFingerprint: string | undefined,
): AcceptorLaunch {
  const token = {
    sharedSecret: "test-shared-secret",
    expires: "2999-01-01T00:00:00.000Z",
    ...(inviterSigningFingerprint !== undefined && {
      inviterSigningFingerprint,
    }),
  };
  return {
    invitation: {
      source: "decoded",
      token,
      terms: token,
      endpoint: { channel },
    },
    acceptorName: "Fixture Acceptor",
    rawRows: [],
    columns: [],
    edits: { metadata: {} },
    inputSource: { kind: "workFile", name: "input.csv" },
    signer: SIGNER,
  } as unknown as AcceptorLaunch;
}

/** The options the run's lifecycle was called with. */
async function lifecycleOptions(launch: AcceptorLaunch) {
  reactHarness.render(() => useWebAcceptorExchange({ launch }));
  await vi.waitFor(() => expect(mockedRunLifecycle).toHaveBeenCalled());
  const options = mockedRunLifecycle.mock.lastCall?.[0];
  if (options === undefined) throw new Error("the run reached no lifecycle");
  return options;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("the partner pin the acceptor hook passes the run", () => {
  test.each(["webrtc", "sftp"] as const)(
    "an invitation stating a fingerprint reaches the %s run as the partner pin, beside the signer",
    async (channel) => {
      const options = await lifecycleOptions(launchFor(channel, PINNED));

      expect(options).toMatchObject({
        signer: SIGNER,
        partnerFingerprint: PINNED,
      });
    },
  );

  test.each(["webrtc", "sftp"] as const)(
    "an invitation stating none passes the %s run no pin",
    async (channel) => {
      const options = await lifecycleOptions(launchFor(channel, undefined));

      expect(options).toMatchObject({ signer: SIGNER });
      expect(options).not.toHaveProperty("partnerFingerprint");
    },
  );
});
