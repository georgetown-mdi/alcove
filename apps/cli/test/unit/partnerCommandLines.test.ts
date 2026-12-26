import { expect, test } from "vitest";
import { partnerFingerprintCommands } from "@alcove/failure-causes/partnerCommands";

import {
  partnerCommandBlock,
  partnerCommandRows,
} from "../../src/partnerCommandLines";

const BY_VERSION = partnerFingerprintCommands();

test("an earlier release's command is marked with that release, the marks starting past the longest command", () => {
  expect(partnerCommandRows(BY_VERSION, "    ")).toEqual([
    "    alcove signing fingerprint",
    "    alcove identity fingerprint   (Alcove 0.9.0-beta.2)",
    "    alcove fingerprint            (Alcove 0.9.0-beta.1)",
  ]);
});

test("the block introduces the commands, each on a line of its own, indented by two spaces unless told otherwise", () => {
  const [current] = BY_VERSION;
  expect(partnerCommandBlock([current])).toBe(
    "They run this command:\n  alcove signing fingerprint",
  );
  expect(partnerCommandBlock(BY_VERSION, "\t").split("\n")).toEqual([
    "They run the command for their version of Alcove:",
    ...partnerCommandRows(BY_VERSION, "\t"),
  ]);
});
