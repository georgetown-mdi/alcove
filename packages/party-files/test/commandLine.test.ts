import { describe, expect, test } from "vitest";

import {
  configFileArgument,
  shellWord,
  shownCommandWord,
} from "../src/commandLine.ts";

describe("one argument of a printed command", () => {
  test.each([
    ["alcove", "alcove"],
    ["--force", "--force"],
    ["C:\\exchange\\alcove.yaml", '"C:\\exchange\\alcove.yaml"'],
    ["C:\\my exchange\\it's.yaml", '"C:\\my exchange\\it\'s.yaml"'],
    ["@alcove.proposed-terms", '"@alcove.proposed-terms"'],
    ['Pat "PJ" Jones', '"Pat ""PJ"" Jones"'],
  ])("on Windows, %s", (shown, printed) => {
    expect(shellWord(shown, "win32")).toBe(printed);
  });

  test.each([
    ["/srv/exchange/alcove.yaml", "/srv/exchange/alcove.yaml"],
    ["@alcove.proposed-terms", "@alcove.proposed-terms"],
    ["/srv/my exchange/it's.yaml", "'/srv/my exchange/it'\\''s.yaml'"],
  ])("on Linux and macOS, %s", (shown, printed) => {
    expect(shellWord(shown, "linux")).toBe(printed);
  });
});

test("a configuration path over 256 characters is whole, with control characters escaped", () => {
  const long = `/srv/${"d".repeat(300)}/alcove.yaml`;
  expect(configFileArgument(long)).toBe(` --config-file=${shellWord(long)}`);
  expect(shownCommandWord(`--config-file=${long}`)).toBe(
    `--config-file=${shellWord(long)}`,
  );
  expect(configFileArgument(`${long}\u001b`)).toBe(
    ` --config-file=${shellWord(`${long}<1b>`)}`,
  );
});
