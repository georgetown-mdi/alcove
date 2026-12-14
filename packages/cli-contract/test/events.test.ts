import { describe, expect, it } from "vitest";

import {
  EVENT_TYPES,
  isErrorEventPartnerCertificate,
  isEventType,
  isProgressPercent,
} from "../src/events.js";

describe("isProgressPercent", () => {
  it("accepts an integer from 0 to 100", () => {
    for (const value of [0, 1, 42, 99, 100])
      expect(isProgressPercent(value)).toBe(true);
  });

  it("refuses any other value", () => {
    for (const value of [
      -1,
      101,
      4.5,
      Number.NaN,
      Infinity,
      "42",
      null,
      true,
      undefined,
      {},
    ])
      expect(isProgressPercent(value)).toBe(false);
  });
});

describe("isEventType", () => {
  it("accepts every listed type", () => {
    expect(EVENT_TYPES.filter((type) => !isEventType(type))).toEqual([]);
  });

  it("refuses a type off the list, a non-string and an inherited name", () => {
    for (const value of ["invented", "", 1, null, undefined, {}, "toString"])
      expect(isEventType(value)).toBe(false);
  });
});

describe("isErrorEventPartnerCertificate", () => {
  const pinned = `${"A".repeat(42)}A`;
  const presented = `${"B".repeat(42)}E`;

  it("accepts two distinct canonical fingerprints", () => {
    expect(isErrorEventPartnerCertificate({ pinned, presented })).toBe(true);
  });

  it("refuses any other shape", () => {
    for (const value of [
      undefined,
      null,
      "pinned",
      [pinned, presented],
      { pinned },
      { presented },
      { pinned, presented: pinned },
      { pinned, presented, extra: "x" },
      { pinned, presented: `${presented} ` },
      { pinned, presented: `${"B".repeat(42)}B` },
      { pinned: 1, presented },
      { pinned, presented: `${presented}\n` },
    ])
      expect(isErrorEventPartnerCertificate(value)).toBe(false);
  });
});
