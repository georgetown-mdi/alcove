import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Argv, Arguments } from "yargs";

import { buildCli } from "../../src/cliParser";
import { CLI_COMMAND_PATHS } from "../../src/usageHints";
import type { OnOffFlagTable } from "../../src/util/onOffFlags";
import { captureProcessExit } from "../exitCapture";

// The values of the on/off flags, through the parser index.ts drives. The flags
// tested are the ones each command's own option table declares, so a flag added
// to a command is covered without being listed here.

let stderr: string[];

beforeEach(() => {
  stderr = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    stderr.push(args.map(String).join(" "));
  });
  captureProcessExit();
});

afterEach(() => {
  vi.restoreAllMocks();
});

class ParsedBeforeHandler extends Error {}

/**
 * Parse `argv` as the CLI does and stop before validation and any handler,
 * with what a handler would be given and the command's option table. A refusal
 * leaves both unset.
 */
async function parse(argv: string[]): Promise<{
  exit: string | undefined;
  parsed: Arguments | undefined;
  table: OnOffFlagTable | undefined;
}> {
  let parsed: Arguments | undefined;
  let table: OnOffFlagTable | undefined;
  try {
    const cli: Argv = buildCli(argv).middleware((given) => {
      parsed = given;
      const { boolean, count, alias } = (
        cli as unknown as { getOptions(): OnOffFlagTable }
      ).getOptions();
      table = { boolean: [...boolean], count: [...count!], alias };
      throw new ParsedBeforeHandler();
    }, true);
    await cli.parseAsync();
  } catch (err) {
    if (!(err instanceof ParsedBeforeHandler))
      return { exit: (err as Error).message, parsed, table };
  }
  return { exit: undefined, parsed, table };
}

// A command that only holds subcommands declares no option of its own.
const RUNNABLE_COMMANDS = [
  "",
  ...CLI_COMMAND_PATHS.filter(
    (name) => !CLI_COMMAND_PATHS.some((other) => other.startsWith(`${name} `)),
  ),
].map((name) => ({ name: `alcove ${name}`.trim(), words: name.split(" ") }));

async function onOffFlagsOf(words: string[]): Promise<string[]> {
  const { table } = await parse(words.filter((word) => word !== ""));
  expect(table).toBeDefined();
  // yargs prints help and the version itself, before the middleware above.
  return table!.boolean.filter(
    (name) => !["h", "help", "V", "version"].includes(name),
  );
}

async function countFlagsOf(words: string[]): Promise<string[]> {
  const { table } = await parse(words.filter((word) => word !== ""));
  expect(table).toBeDefined();
  // The table lists each count flag under its long name.
  return [...table!.count!];
}

describe.each(RUNNABLE_COMMANDS)("$name", ({ words: allWords }) => {
  const words = allWords.filter((word) => word !== "");

  test("every on/off flag takes the six words in any letter case", async () => {
    const flags = await onOffFlagsOf(words);
    for (const [prefix, value, expected] of [
      ["--", "", true],
      ["--", "=true", true],
      ["--", "=false", false],
      ["--", "=yes", true],
      ["--", "=No", false],
      ["--", "=TRUE", true],
      ["--", "=1", true],
      ["--", "=0", false],
      ["--no-", "", false],
      ["--no-", "=yes", false],
      ["--no-", "=NO", true],
    ] as const) {
      const typed = flags.map((flag) => `${prefix}${flag}${value}`);
      const { exit, parsed } = await parse([...words, ...typed]);
      expect({
        typed,
        exit,
        values: flags.map((flag) => parsed?.[flag]),
      }).toEqual({
        typed,
        exit: undefined,
        values: flags.map(() => expected),
      });
    }
  });

  test("every count flag counts when turned on and cannot be turned off", async () => {
    for (const flag of await countFlagsOf(words)) {
      for (const [typed, count] of [
        [[`--${flag}`], 1],
        [[`--${flag}`, `--${flag}`], 2],
        [[`--${flag}=yes`], 1],
        [[`--${flag}=TRUE`], 1],
        [[`--${flag}=1`], 1],
      ] as const) {
        const { exit, parsed } = await parse([...words, ...typed]);
        expect({ typed, exit, count: parsed?.[flag] }).toEqual({
          typed,
          exit: undefined,
          count,
        });
      }
      for (const [typed, refusal] of [
        [[`--${flag}=no`], `--${flag}=no does not turn verbose logging off`],
        [[`--${flag}=False`], "does not turn verbose logging off"],
        [[`--${flag}=0`], "does not turn verbose logging off"],
        [[`--no-${flag}`], `--no-${flag} does not turn verbose logging off`],
        [[`--no-${flag}=no`], "does not turn verbose logging off"],
        [[`--no-${flag}=maybe`], "does not turn verbose logging off"],
        [[`--${flag}`, `--no-${flag}`], "does not turn verbose logging off"],
        [[`--${flag}=on`], `--${flag} was given "on"`],
        [[`--${flag}=`], `--${flag} was given an empty value`],
        [[`--${flag}`, "no"], `--${flag} does not take "no" after a space`],
        [[`--${flag}`, "off"], `--${flag} does not take "off" after a space`],
      ] as const) {
        stderr = [];
        const { exit } = await parse([...words, ...typed]);
        expect({ typed, exit }).toEqual({ typed, exit: "exit:64" });
        expect(stderr.join("\n")).toContain(refusal);
      }
    }
  });

  test("every on/off flag refuses another value and a word after a space", async () => {
    for (const flag of await onOffFlagsOf(words)) {
      for (const [typed, refusal] of [
        [[`--${flag}=on`], `--${flag} was given "on"`],
        [[`--${flag}`, "no"], `--${flag} does not take "no" after a space`],
        [[`--${flag}`, "off"], `--${flag} does not take "off" after a space`],
      ] as const) {
        stderr = [];
        const { exit } = await parse([...words, ...typed]);
        expect({ typed, exit }).toEqual({ typed, exit: "exit:64" });
        expect(stderr.join("\n")).toContain(refusal);
      }
    }
  });
});

test.each([
  [
    ["--retain-files=maybe"],
    '--retain-files was given "maybe", which is not yes or no. ' +
      "Write --retain-files=yes or --retain-files=no.",
  ],
  [
    ["--retain-files="],
    "--retain-files was given an empty value. " +
      "Write --retain-files=yes or --retain-files=no.",
  ],
  [
    ["--no-record=maybe"],
    '--no-record was given "maybe", which is not yes or no. ' +
      "Write --no-record=yes or --no-record=no.",
  ],
  ...["no", "Yes", "true", "false", "1", "0"].map(
    (word): [string[], string] => [
      ["--retain-files", word],
      `--retain-files does not take "${word}" after a space. Write ` +
        `--retain-files=${word}, or ./${word} for a file or folder named ${word}.`,
    ],
  ),
  ...(
    [
      ["on", "yes"],
      ["off", "no"],
      ["Off", "no"],
    ] as const
  ).map(([word, write]): [string[], string] => [
    ["--retain-files", word],
    `--retain-files does not take "${word}" after a space. Write ` +
      `--retain-files=${write}, or ./${word} for a file or folder named ${word}.`,
  ]),
  [
    ["--verbose=maybe"],
    '--verbose was given "maybe". ' +
      "Write --verbose on its own, or leave it out for normal logging.",
  ],
  ...["--verbose=no", "-v=no", "-vv=no", "-vvv=0", "--no-verbose"].map(
    (typed): [string[], string] => [
      [typed],
      `${typed} does not turn verbose logging off. ` +
        "Leave out --verbose and -v for normal logging.",
    ],
  ),
  ...["-vv=yes", "-vv="].map((typed): [string[], string] => {
    const flag = typed.slice(0, typed.indexOf("="));
    return [
      [typed],
      `${flag} does not take a value. Write ${flag} on its own.`,
    ];
  }),
  ...(
    [
      ["--verbose", "yes"],
      ["-v", "no"],
      ["-vv", "off"],
      ["-vvv", "1"],
    ] as const
  ).map(([flag, word]): [string[], string] => [
    [flag, word],
    `${flag} does not take "${word}" after a space. Leave it out, ` +
      `or write ./${word} for a file or folder named ${word}.`,
  ]),
  [
    ["--server-port", "--verbose=no", "5000"],
    "--verbose=no does not turn verbose logging off. " +
      "Leave out --verbose and -v for normal logging.",
  ],
  [
    ["--verbose", "--no-verbose"],
    "--no-verbose does not turn verbose logging off. " +
      "Leave out --verbose and -v for normal logging.",
  ],
  [
    ["--no-record", "yes"],
    '--no-record does not take "yes" after a space. Write ' +
      "--no-record=yes, or ./yes for a file or folder named yes.",
  ],
])("exchange in.csv %j is refused", async (typed, refusal) => {
  const { exit } = await parse(["exchange", "in.csv", ...typed]);
  expect(exit).toBe("exit:64");
  expect(stderr).toEqual([refusal]);
});

test.each([["--help"], ["-h"], ["--version"], ["-V"]])(
  "%s refuses another value and a word after a space",
  async (flag) => {
    expect((await parse(["exchange", `${flag}=on`])).exit).toBe("exit:64");
    expect((await parse(["exchange", flag, "no"])).exit).toBe("exit:64");
    expect(stderr).toEqual([
      `${flag} was given "on", which is not yes or no. ` +
        `Write ${flag}=yes or ${flag}=no.`,
      `${flag} does not take "no" after a space. Write ${flag}=no.`,
    ]);
  },
);

test("the commands declare on/off flags for the tests above to cover", async () => {
  expect(await countFlagsOf(["exchange"])).toEqual(["verbose"]);
  expect(await onOffFlagsOf(["exchange"])).toEqual(
    expect.arrayContaining(["retain-files", "record", "include-matching-key"]),
  );
  expect(await onOffFlagsOf(["accept"])).toEqual(
    expect.arrayContaining(["review-only", "consent-to-terms", "run"]),
  );
});

test("the last of a repeated on/off flag wins, whichever way each is written", async () => {
  for (const [typed, expected] of [
    [["--retain-files=yes", "--retain-files=no"], false],
    [["--retain-files=no", "--retain-files"], true],
    [["--no-retain-files=no", "--no-retain-files"], false],
  ] as const) {
    const { parsed } = await parse(["exchange", "in.csv", ...typed]);
    expect(parsed?.["retain-files"]).toBe(expected);
  }
});

test("the camelCase spelling yargs takes for a flag is read the same way", async () => {
  const { parsed } = await parse(["exchange", "in.csv", "--retainFiles=yes"]);
  expect(parsed?.["retain-files"]).toBe(true);
  const { exit } = await parse(["exchange", "in.csv", "--retainFiles=on"]);
  expect(exit).toBe("exit:64");
});

test("a file or folder named by one of the words is taken as one unless it follows a flag", async () => {
  for (const argv of [
    ["in.csv", "no", "--retain-files"],
    ["in.csv", "--retain-files", "--", "no"],
    ["in.csv", "--retain-files=yes", "no"],
    ["in.csv", "--identity", "no", "no"],
  ]) {
    const { exit, parsed } = await parse(["exchange", ...argv]);
    expect({ argv, exit }).toEqual({ argv, exit: undefined });
    expect(
      parsed?.output ?? (parsed?.["--"] as string[] | undefined)?.[0],
    ).toBe("no");
  }
  const { parsed } = await parse([
    "exchange",
    "in.csv",
    "--retain-files",
    "./no",
  ]);
  expect(parsed?.output).toBe("./no");
});

test("the refusal names no file on a command that takes none", async () => {
  await parse(["check", "--json", "no"]);
  expect(stderr).toEqual([
    '--json does not take "no" after a space. Write --json=no.',
  ]);
});

test("the refusal names no file where the positional is a server", async () => {
  await parse(["doctor", "host-key", "--json", "yes"]);
  expect(stderr).toEqual([
    '--json does not take "yes" after a space. Write --json=yes.',
  ]);
});

test("-v and -vv count as yargs counts them", async () => {
  for (const [typed, count] of [
    [["-v"], 1],
    [["-vv"], 2],
    [["-vvv"], 3],
    [["-v=yes"], 1],
    [["-v", "--verbose"], 2],
  ] as const) {
    const { parsed } = await parse(["exchange", "in.csv", ...typed]);
    expect({ typed, count: parsed?.["verbose"] }).toEqual({ typed, count });
  }
});

test("a count flag refusal names no file where the positional is a server", async () => {
  await parse(["doctor", "host-key", "-vv", "off"]);
  expect(stderr).toEqual([
    '-vv does not take "off" after a space. Leave it out.',
  ]);
});

test("a value of a flag that takes text is not read as an on/off word", async () => {
  const { exit, parsed } = await parse([
    "exchange",
    "in.csv",
    "--identity=yes",
    "--",
    "--retain-files=maybe",
  ]);
  expect(exit).toBeUndefined();
  expect(parsed?.identity).toBe("yes");
});

test("--help and --version take the words too", async () => {
  const stdout: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(" "));
  });
  expect((await parse(["exchange", "--help=yes"])).exit).toBe("exit:0");
  expect(stdout.join("\n")).toContain("Usage: alcove exchange");
  stdout.length = 0;
  expect((await parse(["-V=1"])).exit).toBe("exit:0");
  expect(stdout.join("\n")).toMatch(/^\d+\.\d+\.\d+/);
  expect((await parse(["exchange", "in.csv", "--help=no"])).exit).toBe(
    undefined,
  );
});

test("help asked for beside a mistyped value is shown", async () => {
  const stdout: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(" "));
  });
  const { exit } = await parse(["exchange", "--retain-files=maybe", "--help"]);
  expect(exit).toBe("exit:0");
  expect(stdout.join("\n")).toContain("--retain-files");
});
