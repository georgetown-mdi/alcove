import { describe, expect, test } from "vitest";

import { shellWord } from "../src/commandLine.ts";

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
