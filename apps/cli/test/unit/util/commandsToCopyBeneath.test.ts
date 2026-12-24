import {
  withCommandBlockToCopy,
  withCommandsToCopy,
} from "@alcove/errors/commandsToCopy";
import { expect, test } from "vitest";

import {
  nextStepBeneathFailure,
  withCommandsToCopyBeneath,
} from "../../../src/util/exit";

test("a message whose error carries commands gets each on an indented line beneath it", () => {
  const err = withCommandsToCopy(new Error("refused"), ["first cmd", "second"]);
  expect(withCommandsToCopyBeneath("the message", err)).toBe(
    "the message\n  first cmd\n  second",
  );
});

test("the commands beneath a message are the ones nextStepBeneathFailure shows", () => {
  const err = withCommandsToCopy(new Error("refused"), ["first cmd", "second"]);
  expect(withCommandsToCopyBeneath("", err)).toBe(
    `\n${nextStepBeneathFailure(err)}`,
  );
});

test("a block of sentences and commands keeps its own indents", () => {
  const block = ["To fix:", "  first cmd", "Or ask for:", "  second"];
  const err = withCommandBlockToCopy(new Error("refused"), block);
  expect(nextStepBeneathFailure(err)).toBe(block.join("\n"));
});

test("a command on a cause of the error is shown too", () => {
  const cause = withCommandsToCopy(new Error("inner"), ["fix it"]);
  const err = new Error("outer", { cause });
  expect(withCommandsToCopyBeneath("the message", err)).toBe(
    "the message\n  fix it",
  );
});

test.each([
  ["an error with no command", new Error("refused")],
  [
    "an error with an empty command list",
    withCommandsToCopy(new Error("x"), []),
  ],
  ["a value that is not an error", "refused"],
])("%s adds no line to the message", (_case, err) => {
  expect(withCommandsToCopyBeneath("the message", err)).toBe("the message");
});
