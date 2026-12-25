import { expect, test } from "vitest";
import {
  EARLIER_COMMAND_RELEASE,
  partnerCommands,
} from "@alcove/failure-causes/partnerCommands";

import {
  partnerCommandBlock,
  partnerCommandRows,
} from "../../src/partnerCommandLines";

const TWO_VERSIONS = partnerCommands("identity fingerprint", "fingerprint");

test("an earlier release's command is marked with that release, the marks starting past the longest command", () => {
  expect(partnerCommandRows(TWO_VERSIONS, "    ")).toEqual([
    "    alcove identity fingerprint",
    `    alcove fingerprint            (${EARLIER_COMMAND_RELEASE})`,
  ]);
});

test("the block introduces the commands, each on a line of its own, indented by two spaces unless told otherwise", () => {
  const [current] = TWO_VERSIONS;
  expect(partnerCommandBlock([current])).toBe(
    "They run this command:\n  alcove identity fingerprint",
  );
  expect(partnerCommandBlock(TWO_VERSIONS, "\t").split("\n")).toEqual([
    "They run the command for their version of Alcove:",
    ...partnerCommandRows(TWO_VERSIONS, "\t"),
  ]);
});
