import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { keptFilesAcceptanceNotice } from "../../../src/console/consoleInvitationModel.js";
import { useAcceptorExchange } from "../../../src/exchange/useAcceptorExchange.js";

import type { AcceptorLaunch } from "../../../src/exchange/useAcceptorExchange.js";
import type { WorkingFolderExchangeFileName } from "../../../src/jobContract/consoleInvitation.js";

/**
 * The notice that an acceptance went into files already in the working folder
 * stays after Try again, whose create runs over the held pair and names no
 * kept files. The hook is rendered over a harness that keeps its state and
 * effects across renders, and the console driver it builds is the stubbed
 * boundary: it reports the files its scripted create kept, then fails the
 * run so the alert offers a retry.
 */

const harness = vi.hoisted(() => {
  const slots: Array<{ current: unknown }> = [];
  const effectSlots: Array<
    | {
        deps: ReadonlyArray<unknown> | undefined;
        cleanup: unknown;
      }
    | undefined
  > = [];
  let cursor = 0;
  let effectCursor = 0;
  const pending: Array<() => void> = [];
  const resolveInitial = (initial: unknown): unknown =>
    typeof initial === "function" ? (initial as () => unknown)() : initial;
  const slotFor = (initial: () => unknown): { current: unknown } => {
    const box = slots[cursor] ?? { current: initial() };
    slots[cursor] = box;
    cursor += 1;
    return box;
  };
  const sameDeps = (
    left: ReadonlyArray<unknown> | undefined,
    right: ReadonlyArray<unknown> | undefined,
  ): boolean =>
    left !== undefined &&
    right !== undefined &&
    left.length === right.length &&
    left.every((value, index) => Object.is(value, right[index]));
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
      useEffect: (effect: () => unknown, deps?: ReadonlyArray<unknown>) => {
        const index = effectCursor;
        effectCursor += 1;
        const previous = effectSlots[index];
        if (previous !== undefined && sameDeps(previous.deps, deps)) return;
        pending.push(() => {
          if (typeof previous?.cleanup === "function")
            (previous.cleanup as () => void)();
          effectSlots[index] = { deps, cleanup: effect() };
        });
      },
    },
    render<T>(hook: () => T): T {
      cursor = 0;
      effectCursor = 0;
      const rendered = hook();
      for (const effect of pending.splice(0)) effect();
      return rendered;
    },
    reset(): void {
      slots.length = 0;
      effectSlots.length = 0;
      pending.length = 0;
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...harness.hooks };
});

vi.mock("@openmined/psi.js/psi_wasm_web", () => ({
  default: () => Promise.resolve({}),
}));

vi.mock("../../../src/utils/clientConfig.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deploymentProfile: () => "console",
}));

const scripted = vi.hoisted(() => ({
  keptByRun: [] as Array<ReadonlyArray<string>>,
  runs: 0,
}));

vi.mock(
  "../../../src/psi/jobClient/serverJobExchangeDriver.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    createServerJobExchangeDriver: (config: {
      onFilesKept?: (files: ReadonlyArray<string>) => void;
    }) => ({
      run: (events: {
        onError: (failure: { category: string; error: Error }) => void;
      }): Promise<void> => {
        const kept = scripted.keptByRun[scripted.runs] ?? [];
        scripted.runs += 1;
        if (kept.length > 0) config.onFilesKept?.(kept);
        events.onError({
          category: "exchange",
          error: new Error("the connection to the partner dropped"),
        });
        return Promise.resolve();
      },
    }),
  }),
);

function launchFor(invitationReference: string): AcceptorLaunch {
  return {
    invitation: {
      source: "reviewed",
      invitationReference,
      terms: { expires: "2999-01-01T00:00:00.000Z" },
      endpoint: { channel: "filedrop" },
    },
    acceptorName: "Fixture Acceptor",
    rawRows: [],
    columns: [],
    edits: { metadata: {} },
    inputSource: { kind: "workFile", name: "input.csv" },
  } as unknown as AcceptorLaunch;
}

const KEPT: ReadonlyArray<WorkingFolderExchangeFileName> = ["alcove.yaml"];
const NOTICE = keptFilesAcceptanceNotice(KEPT) as string;

function render(launch: AcceptorLaunch | undefined) {
  return harness.render(() => useAcceptorExchange({ launch }));
}

/** Renders until the run's failure offers a retry, then presses Try again. */
async function failThenTryAgain(launch: AcceptorLaunch): Promise<void> {
  await vi.waitFor(() => {
    expect(render(launch).failure?.retry).toBe("offered");
  });
  render(launch).tryAgain();
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  harness.reset();
  scripted.keptByRun = [];
  scripted.runs = 0;
});

describe("the notice that an acceptance went into files already in the working folder", () => {
  test("shows after the accept and is still shown after Try again", async () => {
    scripted.keptByRun = [KEPT, []];
    const launch = launchFor("first");
    await vi.waitFor(() => expect(render(launch).notices).toEqual([NOTICE]));

    await failThenTryAgain(launch);
    await vi.waitFor(() => expect(scripted.runs).toBe(2));
    await vi.waitFor(() =>
      expect(render(launch).failure?.retry).toBe("offered"),
    );
    expect(render(launch).notices).toEqual([NOTICE]);
  });

  test("shows no notice where no file was kept, on the first run or after Try again", async () => {
    scripted.keptByRun = [[], []];
    const launch = launchFor("first");
    await vi.waitFor(() =>
      expect(render(launch).failure?.retry).toBe("offered"),
    );
    expect(render(launch).notices).toEqual([]);

    await failThenTryAgain(launch);
    await vi.waitFor(() => expect(scripted.runs).toBe(2));
    expect(render(launch).notices).toEqual([]);
  });

  test("goes away where the launch is discarded or replaced", async () => {
    scripted.keptByRun = [KEPT, KEPT, []];
    const launch = launchFor("first");
    await vi.waitFor(() => expect(render(launch).notices).toEqual([NOTICE]));

    render(undefined);
    expect(render(undefined).notices).toEqual([]);

    const replacement = launchFor("second");
    await vi.waitFor(() =>
      expect(render(replacement).notices).toEqual([NOTICE]),
    );

    const keepingNone = launchFor("third");
    render(keepingNone);
    expect(render(keepingNone).notices).toEqual([]);
  });
});
