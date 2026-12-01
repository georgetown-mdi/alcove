import { afterEach, describe, expect, test, vi } from "vitest";

import * as diffieHellman from "@psi/transport/browserSsh/stubs/diffieHellman";
import * as vscodeJsonrpc from "@psi/transport/browserSsh/stubs/vscodeJsonrpc";
import { BrowserSshUnsupportedKeyExchangeError } from "@psi/transport/browserSsh/browserSshErrors";
import NodeRsa from "@psi/transport/browserSsh/stubs/nodeRsa";

describe("the diffie-hellman stub", () => {
  test.each([
    ["getDiffieHellman", "getDiffieHellman"],
    ["createDiffieHellman", "createDiffieHellman"],
    ["DiffieHellmanGroup", "getDiffieHellman"],
    ["createDiffieHellmanGroup", "getDiffieHellman"],
    ["DiffieHellman", "createDiffieHellman"],
  ] as const)("%s throws the named error", (name, entry) => {
    const call = diffieHellman[name] as (...args: Array<unknown>) => never;
    expect(() => call("modp14")).toThrow(BrowserSshUnsupportedKeyExchangeError);
    expect(() => call("modp14")).toThrow(
      expect.objectContaining({ entry }) as Error,
    );
  });
});

describe("the node-rsa stub", () => {
  test("throws when constructed", () => {
    expect(() => NodeRsa()).toThrow(
      "node-rsa is not included in the browser build.",
    );
  });
});

describe("the owned vscode-jsonrpc events", () => {
  const { Disposable, Emitter, Event } = vscodeJsonrpc;

  test("an emitter calls its listeners in order until each is disposed", () => {
    const emitter = new Emitter<number>();
    const seen: Array<string> = [];
    const first = emitter.event((value) => seen.push(`a${value}`));
    emitter.event((value) => seen.push(`b${value}`));
    emitter.fire(1);
    first.dispose();
    first.dispose();
    emitter.fire(2);
    expect(seen).toEqual(["a1", "b1", "b2"]);
  });

  test("calls a listener with its thisArgs and adds the subscription to disposables", () => {
    const emitter = new Emitter<number>();
    const owner = { seen: [] as Array<number> };
    const disposables: Array<vscodeJsonrpc.Disposable> = [];
    const subscription = emitter.event(
      function (this: typeof owner, value) {
        this.seen.push(value);
      },
      owner,
      disposables,
    );
    expect(disposables).toEqual([subscription]);
    emitter.fire(3);
    disposables[0].dispose();
    emitter.fire(4);
    expect(owner.seen).toEqual([3]);
  });

  test("a fire reaches the listeners subscribed when it starts", () => {
    const emitter = new Emitter<number>();
    const seen: Array<string> = [];
    emitter.event((value) => {
      seen.push(`outer${value}`);
      emitter.event((inner) => seen.push(`inner${inner}`));
    });
    emitter.fire(1);
    expect(seen).toEqual(["outer1"]);
  });

  test("a listener's throw does not stop the others and is logged in diagnostic mode", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const emitter = new Emitter<number>();
      const seen: Array<number> = [];
      const failure = new Error("listener failed");
      emitter.event(() => {
        throw failure;
      });
      emitter.event((value) => seen.push(value));
      expect(() => emitter.fire(5)).not.toThrow();
      expect(seen).toEqual([5]);
      expect(logged).toHaveBeenCalledWith(failure);
    } finally {
      logged.mockRestore();
    }
  });

  test("dispose drops every listener, and a later subscription starts afresh", () => {
    const emitter = new Emitter<number>();
    const seen: Array<string> = [];
    emitter.event((value) => seen.push(`old${value}`));
    emitter.dispose();
    emitter.fire(1);
    emitter.event((value) => seen.push(`new${value}`));
    emitter.fire(2);
    expect(seen).toEqual(["new2"]);
  });

  test("Disposable.create runs its function, and Event.None subscribes nothing", () => {
    let released = 0;
    Disposable.create(() => (released += 1)).dispose();
    expect(released).toBe(1);
    const disposables: Array<vscodeJsonrpc.Disposable> = [];
    const subscription = Event.None(() => {}, null, disposables);
    expect(() => subscription.dispose()).not.toThrow();
    expect(disposables).toEqual([]);
  });
});

describe("the owned vscode-jsonrpc cancellation", () => {
  const { CancellationToken, CancellationTokenSource } = vscodeJsonrpc;

  afterEach(() => {
    vi.useRealTimers();
  });

  test("the fixed tokens, and the shape check", () => {
    expect(CancellationToken.None.isCancellationRequested).toBe(false);
    expect(CancellationToken.Cancelled.isCancellationRequested).toBe(true);
    expect(Object.isFrozen(CancellationToken.None)).toBe(true);
    expect(CancellationToken.is(CancellationToken.None)).toBe(true);
    expect(CancellationToken.is(new CancellationTokenSource().token)).toBe(
      true,
    );
    for (const value of [
      undefined,
      null,
      {},
      { isCancellationRequested: false },
      { isCancellationRequested: "no", onCancellationRequested: () => {} },
    ])
      expect(CancellationToken.is(value)).toBe(false);
  });

  test("cancel fires the token's listeners once, and the token stays cancelled", () => {
    const source = new CancellationTokenSource();
    const token = source.token;
    expect(source.token).toBe(token);
    expect(token.isCancellationRequested).toBe(false);
    let fired = 0;
    token.onCancellationRequested(() => (fired += 1));
    source.cancel();
    source.cancel();
    expect(fired).toBe(1);
    expect(token.isCancellationRequested).toBe(true);
  });

  test("a listener added after cancel is called on a later turn, unless disposed", () => {
    vi.useFakeTimers();
    const source = new CancellationTokenSource();
    const token = source.token;
    source.cancel();
    const seen: Array<string> = [];
    token.onCancellationRequested(() => seen.push("kept"));
    const disposables: Array<vscodeJsonrpc.Disposable> = [];
    token.onCancellationRequested(
      () => seen.push("dropped"),
      null,
      disposables,
    );
    expect(seen).toEqual([]);
    disposables[0].dispose();
    vi.advanceTimersByTime(0);
    expect(seen).toEqual(["kept"]);
  });

  test("a source cancelled before its token is read hands out the cancelled token", () => {
    const source = new CancellationTokenSource();
    source.cancel();
    expect(source.token).toBe(CancellationToken.Cancelled);
  });

  test("dispose cancels", () => {
    const source = new CancellationTokenSource();
    const token = source.token;
    source.dispose();
    expect(token.isCancellationRequested).toBe(true);
  });
});
