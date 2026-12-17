import { afterEach, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";

import { buildCli } from "../../src/cliParser";
import { captureProcessExit } from "../exitCapture";

afterEach(() => {
  vi.restoreAllMocks();
});

class StopBeforeHandler extends Error {}

// Drive the real parser and stop at a middleware appended after the CLI's own,
// which runs once validation has passed and before any command handler, so the
// argv is what the handler would read.
async function parsedArgv(
  argv: string[],
): Promise<{ parsed: Arguments | undefined; exit: string; stderr: string }> {
  const stderr: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    stderr.push(args.map(String).join(" "));
  });
  captureProcessExit();
  let parsed: Arguments | undefined;
  let exit = "";
  try {
    await buildCli(argv)
      .middleware((reached) => {
        parsed = reached;
        throw new StopBeforeHandler();
      })
      .parseAsync();
  } catch (err) {
    if (!(err instanceof StopBeforeHandler))
      exit = err instanceof Error ? err.message : String(err);
  }
  return { parsed, exit, stderr: stderr.join("\n") };
}

test("exchange takes `-` as its INPUT", async () => {
  const { parsed, exit } = await parsedArgv(["exchange", "-", "out"]);
  expect(exit).toBe("");
  expect(parsed?.["input"]).toBe("-");
  expect(parsed?.["output"]).toBe("out");
});

test("exchange takes `-` as its INPUT with options on either side of it", async () => {
  const { parsed, exit } = await parsedArgv([
    "exchange",
    "--config-file",
    "alcove.yaml",
    "-",
    "--retain-files",
    "out",
  ]);
  expect(exit).toBe("");
  expect(parsed?.["input"]).toBe("-");
  expect(parsed?.["output"]).toBe("out");
  expect(parsed?.["config-file"]).toBe("alcove.yaml");
});

test("exchange takes `-` as its INPUT after `--`", async () => {
  const { parsed, exit } = await parsedArgv(["exchange", "--", "-", "out"]);
  expect(exit).toBe("");
  expect(parsed?.["input"]).toBe("-");
  expect(parsed?.["output"]).toBe("out");
});

test("exchange takes an empty INPUT as an empty string", async () => {
  const { parsed } = await parsedArgv(["exchange", "", "out"]);
  expect(parsed?.["input"]).toBe("");
});

test("the quick exchange takes `-` as its INPUT_FILE", async () => {
  const { parsed, exit } = await parsedArgv(["sftp://h/p", "-", "out"]);
  expect(exit).toBe("");
  expect(parsed?._).toEqual(["sftp://h/p", "-", "out"]);
});

test.each([
  ["invite, offline", ["invite", "-"]],
  ["invite, online", ["invite", "sftp://h/p", "-", "out"]],
  ["init", ["init", "sftp://h/p", "-"]],
  [
    "accept with --consent-to-terms",
    ["accept", "INV", "-", "--consent-to-terms"],
  ],
  ["accept without --consent-to-terms", ["accept", "INV", "-", "out"]],
])("%s takes `-` among its positionals", async (_name, argv) => {
  const { parsed, exit } = await parsedArgv(argv);
  expect(exit).toBe("");
  expect(parsed?.["args"]).toEqual(
    argv.slice(1).filter((token) => !token.startsWith("--")),
  );
});

test("receipt verify takes `-` as its INPUT_FILE", async () => {
  const { parsed, exit } = await parsedArgv([
    "receipt",
    "verify",
    "record.json",
    "-",
    "result.csv",
  ]);
  expect(exit).toBe("");
  expect(parsed?.["record"]).toBe("record.json");
  expect(parsed?.["input-file"]).toBe("-");
  expect(parsed?.["inputFile"]).toBe("-");
  expect(parsed?.["result-file"]).toBe("result.csv");
});

test("a `-` past the command's last positional is refused, exit 64", async () => {
  const { parsed, exit, stderr } = await parsedArgv([
    "exchange",
    "in.csv",
    "out",
    "-",
  ]);
  expect(parsed).toBeUndefined();
  expect(exit).toBe("exit:64");
  expect(stderr).toContain("too many arguments for alcove exchange");
});

test.each([
  ["--key-file", "key-file", "keyFile"],
  ["--log-file", "log-file", "logFile"],
  ["--log-level", "log-level", "logLevel"],
  ["--config-file", "config-file", "configFile"],
])(
  "%s takes no `-`: its value is the empty string",
  async (flag, key, camel) => {
    const { parsed, exit } = await parsedArgv([
      "exchange",
      "in.csv",
      flag,
      "-",
    ]);
    expect(exit).toBe("");
    expect(parsed?.["input"]).toBe("in.csv");
    expect(parsed?.[key]).toBe("");
    expect(parsed?.[camel]).toBe("");
  },
);

test("invite's --key-file takes no `-`: its value is the empty string", async () => {
  const { parsed, exit } = await parsedArgv([
    "invite",
    "sftp://h/p",
    "--key-file",
    "-",
  ]);
  expect(exit).toBe("");
  expect(parsed?.["key-file"]).toBe("");
});

test("an option written --key-file=- takes the dash itself", async () => {
  const { parsed, exit } = await parsedArgv([
    "exchange",
    "in.csv",
    "--key-file=-",
  ]);
  expect(exit).toBe("");
  expect(parsed?.["key-file"]).toBe("-");
});

test("exchange's OUTPUT_FOLDER takes no `-`: it is the empty string", async () => {
  const { parsed, exit } = await parsedArgv(["exchange", "-", "-"]);
  expect(exit).toBe("");
  expect(parsed?.["input"]).toBe("-");
  expect(parsed?.["output"]).toBe("");
});

test("receipt verify's RESULT_FILE takes no `-`: it is the empty string", async () => {
  const { parsed, exit } = await parsedArgv([
    "receipt",
    "verify",
    "record.json",
    "in.csv",
    "-",
  ]);
  expect(exit).toBe("");
  expect(parsed?.["input-file"]).toBe("in.csv");
  expect(parsed?.["result-file"]).toBe("");
});

test("a command with no input takes no `-` among its positionals", async () => {
  const { parsed, exit } = await parsedArgv(["config", "set", "-"]);
  expect(exit).toBe("");
  expect(parsed?.["settings"]).toEqual([]);
});

test("no placeholder reaches a parse error", async () => {
  const { stderr } = await parsedArgv(["exchange", "-", "--zzzzzz"]);
  expect(stderr).not.toContain("\u0000");
});
