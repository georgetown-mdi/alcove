import { describe, expect, test } from "vitest";

import { HOSTED_BUILD_COMMAND, hostedOutput } from "../integration/prodServer";

import { hostedBuildAvailable } from "./hostedBuildGate";

describe("hostedBuildAvailable", () => {
  test("fails in CI without the build, naming its path and command", () => {
    const check = () => hostedBuildAvailable(false, { CI: "true" });
    expect(check).toThrow(hostedOutput);
    expect(check).toThrow(HOSTED_BUILD_COMMAND);
  });

  test("lets a local run without the build skip", () => {
    expect(hostedBuildAvailable(false, {})).toBe(false);
  });

  test("runs the tests wherever the build is present", () => {
    expect(hostedBuildAvailable(true, { CI: "true" })).toBe(true);
    expect(hostedBuildAvailable(true, {})).toBe(true);
  });
});
