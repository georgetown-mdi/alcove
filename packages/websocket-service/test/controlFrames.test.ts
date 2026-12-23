import { describe, expect, it, vi } from "vitest";

import { createControlFrameLimit } from "../src/controlFrames.ts";

describe("a control frame limit", () => {
  function limitOf(max: number, closable = true) {
    const actions = {
      closable: vi.fn(() => closable),
      close: vi.fn(),
      terminate: vi.fn(),
    };
    return { limit: createControlFrameLimit(max, actions), actions };
  }

  it("closes at the first frame past the bound, drops at the next, and ignores every later one", () => {
    const { limit, actions } = limitOf(3);
    const admitted = Array.from({ length: 10_000 }, () => limit.admit("ping"));
    expect(admitted.filter(Boolean)).toHaveLength(3);
    expect(actions.close).toHaveBeenCalledTimes(1);
    expect(actions.terminate).toHaveBeenCalledTimes(1);
    expect(actions.closable).toHaveBeenCalledTimes(1);
  });

  it("drops once a socket that cannot be closed goes past the bound", () => {
    const { limit, actions } = limitOf(1, false);
    for (let sent = 0; sent < 100; sent += 1) limit.admit("pong");
    expect(actions.close).not.toHaveBeenCalled();
    expect(actions.terminate).toHaveBeenCalledTimes(1);
  });

  it("does not count a pong answering a ping, up to two pings behind", () => {
    const { limit, actions } = limitOf(0);
    limit.pinged();
    limit.pinged();
    expect(limit.admit("pong")).toBe(true);
    expect(limit.admit("pong")).toBe(true);
    expect(actions.close).not.toHaveBeenCalled();
    expect(limit.admit("pong")).toBe(false);
    expect(actions.close).toHaveBeenCalledTimes(1);
  });

  it("closes a socket that ignored many pings after two more than the bound of pongs", () => {
    const max = 5;
    const { limit, actions } = limitOf(max);
    for (let pings = 0; pings < 1_000; pings += 1) limit.pinged();
    for (let pongs = 0; pongs < 2 + max; pongs += 1) {
      expect(limit.admit("pong")).toBe(true);
    }
    expect(actions.close).not.toHaveBeenCalled();
    expect(limit.admit("pong")).toBe(false);
    expect(actions.close).toHaveBeenCalledTimes(1);
  });

  it("counts a new interval from the relay's next ping", () => {
    const { limit, actions } = limitOf(2);
    limit.admit("ping");
    limit.admit("ping");
    limit.pinged();
    limit.admit("ping");
    limit.admit("ping");
    expect(actions.close).not.toHaveBeenCalled();
  });
});
