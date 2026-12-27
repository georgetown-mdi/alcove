import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  BrowserSshConnectionsRefusedError,
  BrowserSshPasswordRefusedError,
  BrowserSshRelayClosedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  SERVER_REFUSAL_RETRIES,
  SERVER_REFUSAL_WAIT_MS,
  serverRefusalOf,
  serverRefusalRetriedNote,
  serverRefusalRetry,
} from "@psi/transport/serverRefusalRetry";

import type {
  RunExpiry,
  ServerRefusalWait,
} from "@psi/transport/serverRefusalRetry";

const refused = () => new BrowserSshConnectionsRefusedError();
const wrapped = (cause: Error) =>
  new Error("could not read the server's host key", { cause });

function settledOf<T>(running: Promise<T>): Promise<unknown> {
  return running.then(
    (value) => ({ value }),
    (error: unknown) => error,
  );
}

describe("which failures are a refusal", () => {
  test.each([
    ["the server's refusal line", refused(), "stated"],
    [
      "the relay's 4000 before the server's first bytes",
      new BrowserSshRelayClosedError(4000, "", false),
      "unstated",
    ],
    [
      "the relay's 4000 after the server had answered",
      new BrowserSshRelayClosedError(4000, "", true),
      undefined,
    ],
    [
      "a server that is down (4001)",
      new BrowserSshRelayClosedError(4001, "", false),
      undefined,
    ],
    [
      "the relay's normal close",
      new BrowserSshRelayClosedError(1000, "", false),
      undefined,
    ],
    [
      "a relay that is not there (1006)",
      new BrowserSshRelayClosedError(1006, "", false),
      undefined,
    ],
    ["a wrong password", new BrowserSshPasswordRefusedError("ana"), undefined],
    ["another error", new Error("another"), undefined],
  ])("reads %s, bare or in the key check's wrap", (_name, error, refusal) => {
    expect(serverRefusalOf(error)).toBe(refusal);
    expect(serverRefusalOf(wrapped(error))).toBe(refusal);
  });
});

describe("a run's dials", () => {
  const waits: Array<ServerRefusalWait | undefined> = [];
  let ended: AbortController;

  beforeEach(() => {
    vi.useFakeTimers();
    waits.length = 0;
    ended = new AbortController();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const unbounded = { expires: undefined, expired: () => new Error("expired") };
  const dialer = (expiry: RunExpiry = unbounded) =>
    serverRefusalRetry({
      signal: ended.signal,
      onWait: (wait) => waits.push(wait),
      expiry,
    });

  /** An expiry `ms` from now, and the failure it ends a run with. */
  function boundedBy(ms: number) {
    const expired = new Error("expired");
    const expires = new Date(Date.now() + ms).toISOString();
    return { expired, expiry: { expires, expired: () => expired } };
  }

  test("wait half a minute after a refusal, show when they go on, then dial again", async () => {
    const start = Date.now();
    const dial = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(refused())
      .mockResolvedValueOnce("connected");
    const running = dialer()(dial);

    await vi.advanceTimersByTimeAsync(SERVER_REFUSAL_WAIT_MS - 1);
    expect(dial).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([
      {
        refusal: "stated",
        retry: 1,
        retryAt: new Date(start + 30_000),
        stop: expect.any(Function) as () => void,
      },
    ]);

    await vi.advanceTimersByTimeAsync(1);
    await expect(running).resolves.toBe("connected");
    expect(dial).toHaveBeenCalledTimes(2);
    expect(waits).toHaveLength(2);
    expect(waits[1]).toBeUndefined();
  });

  test("end with the last refusal after four further tries in two minutes", async () => {
    const start = Date.now();
    const errors: Array<Error> = [];
    const settled = settledOf(
      dialer()(() => {
        const error = refused();
        errors.push(error);
        return Promise.reject(error);
      }),
    );
    await vi.runAllTimersAsync();

    const failure = await settled;
    expect(errors).toHaveLength(1 + SERVER_REFUSAL_RETRIES);
    expect(failure).toBe(errors.at(-1));
    expect(Date.now() - start).toBe(120_000);
    expect(serverRefusalRetriedNote(failure)).toBe(
      "This page tried again 4 times.",
    );
  });

  test("share the four tries between the key check and the sign-in", async () => {
    const dialing = dialer();
    const probe = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(wrapped(refused()))
      .mockRejectedValueOnce(wrapped(refused()))
      .mockRejectedValueOnce(wrapped(refused()))
      .mockResolvedValueOnce("the key");
    const signIn = vi.fn(() => Promise.reject(refused()));
    const settled = settledOf(dialing(probe).then(() => dialing(signIn)));
    await vi.runAllTimersAsync();

    await settled;
    expect(probe).toHaveBeenCalledTimes(4);
    expect(signIn).toHaveBeenCalledTimes(2);
  });

  test("dial once on any other failure, and stop trying at one after a refusal", async () => {
    const other = new BrowserSshRelayClosedError(4001, "", false);
    const once = vi.fn(() => Promise.reject(other));
    await expect(dialer()(once)).rejects.toBe(other);
    expect(once).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);

    const wrongPassword = new BrowserSshPasswordRefusedError("ana");
    const dial = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(refused())
      .mockRejectedValueOnce(wrongPassword);
    const settled = settledOf(dialer()(dial));
    await vi.runAllTimersAsync();
    expect(await settled).toBe(wrongPassword);
    expect(dial).toHaveBeenCalledTimes(2);
    expect(serverRefusalRetriedNote(wrongPassword)).toBeUndefined();
  });

  test("end at once with the refusal when the wait is stopped", async () => {
    const error = refused();
    const dial = vi.fn(() => Promise.reject(error));
    const settled = settledOf(dialer()(dial));
    await vi.advanceTimersByTimeAsync(1_000);

    waits[0]?.stop();
    expect(waits[1]).toBeUndefined();
    expect(await settled).toBe(error);
    expect(serverRefusalRetriedNote(error)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(dial).toHaveBeenCalledTimes(1);
  });

  test("state the one further try of a wait stopped after it", async () => {
    const settled = settledOf(dialer()(() => Promise.reject(refused())));
    await vi.advanceTimersByTimeAsync(SERVER_REFUSAL_WAIT_MS);
    waits.at(-1)?.stop();
    expect(serverRefusalRetriedNote(await settled)).toBe(
      "This page tried again once.",
    );
  });

  test("end with the run's own reason when it is aborted in a wait", async () => {
    const reason = new Error("the page was left");
    const dial = vi.fn(() => Promise.reject(refused()));
    const settled = settledOf(dialer()(dial));
    await vi.advanceTimersByTimeAsync(1_000);

    ended.abort(reason);
    expect(await settled).toBe(reason);
    expect(waits.at(-1)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect(dial).toHaveBeenCalledTimes(1);
  });

  test("end at once at a refusal whose next try would come at the expiry", async () => {
    const { expiry } = boundedBy(SERVER_REFUSAL_WAIT_MS);
    const refusal = refused();
    const dial = vi.fn(() => Promise.reject(refusal));

    await expect(dialer(expiry)(dial)).rejects.toBe(refusal);
    expect(serverRefusalRetriedNote(refusal)).toBeUndefined();
    expect(dial).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("dial again where the next try comes just before the expiry", async () => {
    const { expiry } = boundedBy(SERVER_REFUSAL_WAIT_MS + 1);
    const errors: Array<Error> = [];
    const settled = settledOf(
      dialer(expiry)(() => {
        const error = refused();
        errors.push(error);
        return Promise.reject(error);
      }),
    );
    await vi.runAllTimersAsync();

    expect(errors).toHaveLength(2);
    expect(await settled).toBe(errors[1]);
    expect(serverRefusalRetriedNote(errors[1])).toBe(
      "This page tried again once.",
    );
  });

  test("end with the run's own failure for a refusal too late to try again, where it has one", async () => {
    const { expiry } = boundedBy(SERVER_REFUSAL_WAIT_MS);
    const refusal = refused();
    const tooLate = new Error("expires before the next try");
    const expiresBeforeRetry = vi.fn((_refusal: unknown) => tooLate);

    await expect(
      dialer({ ...expiry, expiresBeforeRetry })(() => Promise.reject(refusal)),
    ).rejects.toBe(tooLate);
    expect(expiresBeforeRetry.mock.calls).toEqual([[refusal]]);
    expect(waits).toEqual([]);
  });

  test("start none once the expiry has passed between two of them", async () => {
    const { expired, expiry } = boundedBy(60_000);
    const dialing = dialer(expiry);
    await dialing(() => Promise.resolve("the key"));
    await vi.advanceTimersByTimeAsync(60_000);
    const signIn = vi.fn(() => Promise.resolve("connected"));

    await expect(dialing(signIn)).rejects.toBe(expired);
    expect(signIn).not.toHaveBeenCalled();
  });

  test("dial once with nobody to show the wait to", async () => {
    const error = refused();
    const dial = vi.fn(() => Promise.reject(error));
    const dialing = serverRefusalRetry({
      signal: ended.signal,
      onWait: undefined,
      expiry: unbounded,
    });
    await expect(dialing(dial)).rejects.toBe(error);
    expect(dial).toHaveBeenCalledTimes(1);
  });
});
