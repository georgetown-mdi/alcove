import { readFileSync } from "node:fs";
import * as path from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import { SIGNING_FOLDER_VARIABLE } from "@alcove/cli-contract/signing-identity-location";
import {
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";

import { buildCli } from "../../src/cliParser";
import { ZERO_SETUP_OPTION_GROUPS } from "../../src/commands/zeroSetup";
import {
  BARE_INVOCATION_SUMMARY,
  CLI_COMMAND_PATHS,
  COMMAND_NAMES,
} from "../../src/usageHints";
import { captureProcessExit } from "../exitCapture";

const originalColumns = process.stdout.columns;

afterEach(() => {
  process.stdout.columns = originalColumns;
  vi.restoreAllMocks();
});

// Drive the real parser against a synthetic argv with process.exit trapped (so
// execution stops at the exit instead of tearing down the test runner) and the
// console captured. Returns the rejection message the trapped exit produced (e.g.
// "exit:64"), the captured stderr text, and the captured stdout/console.log text
// (where yargs prints --version and --help). No command handler runs in any case
// here: a strict-option failure fires before the handler, and --help/--version
// short-circuit, so this drives only the parser, not a real exchange.
async function parse(
  argv: string[],
): Promise<{ exit: string; stderr: string; stdout: string }> {
  const stderr: string[] = [];
  const stdout: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    stderr.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    stdout.push(args.map(String).join(" "));
  });
  vi.spyOn(process.stdout, "write").mockImplementation((() => true) as never);
  captureProcessExit();
  let exit = "";
  try {
    await buildCli(argv).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  }
  return { exit, stderr: stderr.join("\n"), stdout: stdout.join("\n") };
}

test("signing fingerprint refuses --export-certificate as an unknown option, exit 64", async () => {
  const { exit, stderr } = await parse([
    "signing",
    "fingerprint",
    "--export-certificate",
    "cert.json",
  ]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain("Unknown option --export-certificate.");
});

test("a misspelled option on the zero-setup command exits 64, naming the option", async () => {
  const { exit, stderr } = await parse([
    "--server-user",
    "u",
    "sftp://h/p",
    "in.csv",
    "out.csv",
  ]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain(
    "Unknown option --server-user; did you mean --server-username?",
  );
  expect(stderr).toContain("Run with --help");
});

test("a misspelled option on a subcommand exits 64, naming the option", async () => {
  const { exit, stderr } = await parse(["exchange", "in.csv", "--retain-file"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain(
    "Unknown option --retain-file; did you mean --retain-files?",
  );
});

test("an unknown option is named ahead of the positional it took as its value", async () => {
  // yargs gives the unknown --retain-file the next token as its value, which
  // leaves `exchange` short of its required INPUT_FILE -- a fault yargs
  // reports before it checks options.
  const { exit, stderr } = await parse(["exchange", "--retain-file", "in.csv"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain(
    "Unknown option --retain-file; did you mean --retain-files?",
  );
  expect(stderr).not.toContain("non-option arguments");
});

test("a `--`-leading value given with = is the known option's value, not an unknown option", async () => {
  const { exit, stderr } = await parse([
    "exchange",
    "--server-password=--abc",
    "--config-file=--no-such-config.yaml",
    "--zzzzzz",
    "in.csv",
  ]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain("Unknown option --zzzzzz.");
  expect(stderr).not.toContain("--abc");
  expect(stderr).not.toContain("--no-such-config");
});

test("an unknown option on a command taking `-`-leading positionals is named with a suggestion", async () => {
  const { exit, stderr } = await parse(["invite", "--identiy", "Org"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain(
    "Unknown option --identiy; did you mean --identity?",
  );
});

test("an unknown option with nothing close is named without a suggestion", async () => {
  const { exit, stderr } = await parse(["exchange", "in.csv", "--zzzzzz"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain("Unknown option --zzzzzz.");
  expect(stderr).not.toContain("did you mean");
});

test("--publish-without-rename is refused as an unknown option", async () => {
  const { exit, stderr } = await parse([
    "exchange",
    "in.csv",
    "--publish-without-rename",
  ]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain("Unknown option --publish-without-rename");
});

test("exchange --help lists --write-without-renaming", async () => {
  const { exit, stdout } = await parse(["exchange", "--help"]);
  expect(exit).toBe("exit:0");
  expect(stdout).toContain("--write-without-renaming");
  expect(stdout).not.toContain("--publish-without-rename");
});

test("a bare `alcove` prints the common tasks and exits 64", async () => {
  const { exit, stderr } = await parse([]);
  expect(exit).toBe("exit:64");
  expect(stderr).toBe(BARE_INVOCATION_SUMMARY);
});

test("a mistyped command exits 64, naming the command it is closest to", async () => {
  const { exit, stderr } = await parse(["exchnage", "in.csv"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain(
    "'exchnage' is not an alcove command; did you mean 'alcove exchange'?",
  );
});

test("the unknown-argument message is routed through the display sanitizer", async () => {
  // A control byte in an option token must never reach the terminal raw (it could
  // drive an ANSI/escape sequence): the message is printed through
  // sanitizeForDisplay, which escapes the ESC (U+001B) to a visible `\x1b`. Build
  // the ESC with fromCharCode so no raw control byte lives in this source file.
  const esc = String.fromCharCode(0x1b);
  const { exit, stderr } = await parse([
    "exchange",
    "in.csv",
    `--foo${esc}bar`,
  ]);
  expect(exit).toBe("exit:64");
  expect(stderr).not.toContain(esc);
  expect(stderr).toContain("\\x1b");
});

test("--help short-circuits without a strict-option failure", async () => {
  // A known path (help) is not swept up by strictOptions: it exits 0 and prints no
  // unknown-argument error, confirming the check does not false-fire.
  const { exit, stderr } = await parse(["exchange", "--help"]);
  expect(exit).toBe("exit:0");
  expect(stderr).not.toContain("Unknown arguments");
});

test("--version prints the CLI's own package version, not yargs' walk-up guess", async () => {
  // yargs' default .version() heuristic walks up from ITS OWN install directory,
  // which in this npm-workspaces monorepo resolves to the repo root's package.json
  // (version 0.0.0), not apps/cli/package.json.
  const { name, version } = JSON.parse(
    readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"),
  ) as { name: string; version: string };
  expect(name).toBe("alcove");
  expect(version).not.toBe("0.0.0");

  const { exit, stdout } = await parse(["--version"]);
  expect(exit).toBe("exit:0");
  expect(stdout.trim()).toBe(version);
});

test("`doctor` on its own demands one of its checks rather than running", async () => {
  // It is registered with a builder and no handler, so the only thing standing
  // between a bare `alcove doctor` and a silent no-op is this demand.
  const { exit, stderr } = await parse(["doctor"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain("doctor probe");
});

test("`doctor mount` demands the directory it is to check", async () => {
  const { exit } = await parse(["doctor", "mount"]);
  expect(exit).toBe("exit:64");
});

test("a misspelled option on a doctor check exits 64, naming the option", async () => {
  const { exit, stderr } = await parse(["doctor", "probe", "--jsonn"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain("jsonn");
});

test("top-level help lists the commands before any option", async () => {
  const { exit, stdout } = await parse(["--help"]);
  expect(exit).toBe("exit:0");
  const commandsAt = stdout.indexOf("\nCommands:\n");
  expect(commandsAt).toBeGreaterThan(-1);
  expect(stdout.search(/^\s+-/m)).toBeGreaterThan(commandsAt);
});

test("top-level help lists exactly the commands a mistyped name is matched against", async () => {
  const { stdout } = await parse(["--help"]);
  const listed = [...stdout.matchAll(/^ {2}alcove ([a-z-]+)/gm)].map(
    (match) => match[1],
  );
  expect(listed).toEqual(COMMAND_NAMES);
});

test("CLI_COMMAND_PATHS lists every command and subcommand the help prints", async () => {
  const found: string[] = [];
  const walk = async (prefix: string[]): Promise<void> => {
    const { stdout } = await parse([...prefix, "--help"]);
    const lead = ["alcove", ...prefix].join(" ");
    for (const match of stdout.matchAll(
      new RegExp(`^ {2}${lead} ([a-z-]+)`, "gm"),
    )) {
      const next = [...prefix, match[1]];
      found.push(next.join(" "));
      await walk(next);
    }
  };
  await walk([]);
  expect([...CLI_COMMAND_PATHS].sort()).toEqual(found.sort());
});

// 40 columns is an 80-column window with its text at twice the size
// (docs/ACCESSIBILITY.md, 1.3.2 and 1.4.4).
test("help on a 40-column terminal keeps every command and option name whole", async () => {
  const helpAt = async (command: string, columns: number): Promise<string> => {
    process.stdout.columns = columns;
    return (await parse([...command.split(" ").filter(Boolean), "--help"]))
      .stdout;
  };
  const optionNames = (help: string): string[] =>
    [...new Set(help.match(/(?<=^ {2,6}(?:-\w, )?)--[a-z-]+/gm))].sort();

  expect(await helpAt("", 40)).toContain(
    "alcove exchange [input] [output]  Run",
  );
  for (const command of ["", ...CLI_COMMAND_PATHS]) {
    const wide = optionNames(await helpAt(command, 80));
    expect(wide).toContain("--help");
    expect(optionNames(await helpAt(command, 40)), command).toEqual(wide);
  }
  // A pty with no window size set reports 0 columns.
  expect(await helpAt("", 0)).toBe(await helpAt("", 80));
});

test("top-level help puts every quick-exchange option in a named group", async () => {
  const { stdout } = await parse(["--help"]);
  const optionsSection = /\nOptions:\n([\s\S]*?)(\n\n|$)/.exec(stdout);
  expect(optionsSection).not.toBeNull();
  const ungrouped = [...optionsSection![1].matchAll(/--([a-z-]+)/g)].map(
    (match) => match[1],
  );
  expect(ungrouped.sort()).toEqual(["help", "version"]);
  for (const [heading] of ZERO_SETUP_OPTION_GROUPS)
    expect(stdout).toContain(`\n${heading}\n`);
});

test("--consent-to-terms is a quick-exchange option, and `exchange` does not take it", async () => {
  const top = await parse(["--help"]);
  expect(top.stdout).toContain("--consent-to-terms");
  const exchange = await parse(["exchange", "--help"]);
  expect(exchange.stdout).not.toContain("--consent-to-terms");
});

test.each(COMMAND_NAMES)(
  "`%s --help` describes the command beneath its usage line",
  async (command) => {
    const { exit, stdout } = await parse([command, "--help"]);
    expect(exit).toBe("exit:0");
    const [usage, description] = stdout.split("\n\n");
    expect(usage).toContain(`alcove ${command}`);
    expect(description).toBeDefined();
    expect(description).not.toMatch(/^(Positionals|Options|Commands):/);
  },
);

const DOCTOR_RUN_BOTH =
  "doctor probe over the network, doctor mount through the mount. Run both.";
const DOCTOR_RUN_MOUNT_ALONE =
  "run doctor mount on its network path. doctor probe does not finish here.";

test.each([
  ["a native Windows install", "win32", "", DOCTOR_RUN_MOUNT_ALONE],
  [
    "a native Windows install with a signing folder set",
    "win32",
    "D:\\keys",
    DOCTOR_RUN_MOUNT_ALONE,
  ],
  ["the image", "linux", "/run/signing", DOCTOR_RUN_BOTH],
  ["another machine without the image", "linux", "", DOCTOR_RUN_BOTH],
] as const)(
  "`doctor --help` in %s says which shared-folder checks to run",
  async (_place, platform, signingFolder, sentence) => {
    vi.stubEnv(SIGNING_FOLDER_VARIABLE, signingFolder);
    const actual = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", {
      ...actual,
      value: platform,
    });
    try {
      const { stdout } = await parse(["doctor", "--help"]);
      const flat = stdout.replace(/\s+/g, " ");
      expect(flat).toContain(sentence);
      expect(flat.includes("Run both")).toBe(sentence === DOCTOR_RUN_BOTH);
    } finally {
      Object.defineProperty(process, "platform", actual);
      vi.unstubAllEnvs();
    }
  },
);

test("top-level help names examples that are never sent and one that is, and states no rule", async () => {
  const usage =
    "A quick exchange never sends a column whose name Alcove recognizes, " +
    "such as client_name, home_address, phone, ssn, id, or case_number. " +
    "It sends your partner every other column, such as guardian_phone, for " +
    "each matched record. The display before the run lists the columns sent and the ones held back. To send " +
    "one held back, rename it to a name Alcove does not recognize, or set " +
    "the exchange up from a configuration ('alcove init')";
  const { stdout } = await parse(["--help"]);
  const flat = stdout.replace(/\s+/g, " ");
  expect(flat.split(usage)).toHaveLength(3);
  expect(flat).not.toMatch(/ends? in|ending in|counts as _/);
  const metadata = inferMetadata(
    [
      "client_name",
      "home_address",
      "phone",
      "ssn",
      "id",
      "case_number",
      "guardian_phone",
      "caseworker_name",
      "school_address",
      "provider_phone",
    ],
    [],
    { mode: "direct" },
  );
  expect(disclosedColumnNames(metadata)).toEqual([
    "guardian_phone",
    "caseworker_name",
    "school_address",
    "provider_phone",
  ]);
});

test.each([
  [
    "invite",
    [
      "alcove invite [options] --identity IDENTITY [INPUT_FILE] (offline)",
      "alcove invite [options] --identity IDENTITY URL INPUT_FILE " +
        "[OUTPUT_FOLDER] (online)",
    ],
  ],
  [
    "accept",
    [
      "alcove accept [options] [--identity IDENTITY] INVITATION [INPUT_FILE] " +
        "[OUTPUT_FOLDER] (offline)",
      "alcove accept [options] [--identity IDENTITY] URL INVITATION " +
        "INPUT_FILE [OUTPUT_FOLDER] (online)",
      "alcove accept --review-only INVITATION (review)",
    ],
  ],
])(
  "`%s --help` names --identity on its usage lines",
  async (command, forms) => {
    const { stdout } = await parse([command, "--help"]);
    const [usage] = stdout.split("\n\n");
    expect(usage.replace(/\s+/g, " ")).toBe(`Usage: ${forms.join(" ")}`);
  },
);

test("`--retain-files` help states that it turns the options it needs on", async () => {
  for (const command of [[], ["exchange"], ["invite"], ["accept"]]) {
    const { stdout } = await parse([...command, "--help"]);
    const flat = stdout.replace(/\s+/g, " ");
    expect(flat).toContain(
      "Turns on --timestamp-in-filename and --lockless-rendezvous",
    );
    expect(flat).not.toContain("Requires --timestamp-in-filename");
  }
});

test("every command taking --peer-timeout also takes --inactivity-timeout", async () => {
  for (const command of [[], ["exchange"], ["invite"], ["accept"]]) {
    const { stdout } = await parse([...command, "--help"]);
    const flat = stdout.replace(/\s+/g, " ");
    expect(flat).toContain("--peer-timeout");
    expect(flat).toContain(
      "--inactivity-timeout how long your partner may send nothing",
    );
    expect(flat).toContain(
      "its key in alcove.yaml is connection.options.inactivity_timeout_ms",
    );
  }
});

test("`doctor probe --help` names the environment variables it reads", async () => {
  const { stdout } = await parse(["doctor", "probe", "--help"]);
  const flat = stdout.replace(/\s+/g, " ");
  for (const variable of ["SMB_SERVER", "SMB_SHARE", "SMB_USER"])
    expect(flat).toContain(variable);
});
