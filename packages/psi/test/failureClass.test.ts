import { describe, expect, test } from "vitest";

import { ConnectionError } from "@alcove/errors/errors";
import {
  classifyFailure,
  isShardStalled,
} from "@alcove/connection/failureClass";

import { shardStalledError } from "../src/shardedPsiEngine.ts";

function behindTransport(cause: unknown): ConnectionError {
  return new ConnectionError("the message send failed", "transport", {
    cause,
  });
}

function behindTransportWraps(count: number, inner: unknown): unknown {
  let link = inner;
  for (let i = 0; i < count; i++) link = behindTransport(link);
  return link;
}

describe("isShardStalled", () => {
  test("holds for a stalled split, bare or behind transport wraps, and classifies as unavailable", () => {
    expect(isShardStalled(shardStalledError(60_000))).toBe(true);
    expect(isShardStalled(behindTransportWraps(2, shardStalledError(1)))).toBe(
      true,
    );
    expect(classifyFailure(shardStalledError(60_000))).toBe("unavailable");
  });

  test("does not hold for a plain error holding its message", () => {
    expect(isShardStalled(new Error(shardStalledError(60_000).message))).toBe(
      false,
    );
  });
});
