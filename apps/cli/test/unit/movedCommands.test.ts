import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import {
  partnerFingerprintCommands,
  partnerTermsApplyCommands,
  partnerTermsUpdateCommands,
} from "@alcove/failure-causes/partnerCommands";
import { partnerEnrollRelayKeyWords } from "@alcove/relay/relayCheckWords";

import { buildCli } from "../../src/cliParser";
import { OPTIONAL_SECTIONS } from "../../src/configTemplate";
import { MOVED_COMMANDS, movedCommandMessage } from "../../src/movedCommands";
import { CLI_COMMAND_PATHS } from "../../src/usageHints";
import { captureProcessExit } from "../exitCapture";

afterEach(() => {
  vi.restoreAllMocks();
});

// Drives the real yargs parser with process.exit trapped and the console
// captured, as cliParser.test.ts does.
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
  vi.spyOn(process.stderr, "write").mockImplementation((() => true) as never);
  captureProcessExit();
  let exit = "";
  try {
    await buildCli(argv).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  }
  return { exit, stderr: stderr.join("\n"), stdout: stdout.join("\n") };
}

function moved(from: string): (typeof MOVED_COMMANDS)[number] {
  const row = MOVED_COMMANDS.find((entry) => entry.from === from);
  if (row === undefined) throw new Error(`no moved command ${from}`);
  return row;
}

const OLD_COMMAND_LINES: ReadonlyArray<[string, string[]]> = [
  ["update", ["update"]],
  ["update", ["update", "--json", "--config-file", "a.yaml"]],
  ["update", ["update", "--help"]],
  ["update", ["update", "extra", "--no-such-flag"]],
  ["update", ["--log-level", "debug", "update"]],
  ["apply", ["apply"]],
  ["apply", ["apply", "@terms-update.txt"]],
  ["apply", ["apply", "--dry-run", "@terms-update.txt"]],
  ["apply", ["apply", "--consent-to-terms", "-update-text"]],
  ["apply", ["apply", "--help"]],
  ["apply", ["apply", "--", "-update-text"]],
  ["fingerprint", ["fingerprint"]],
  ["fingerprint", ["fingerprint", "--json"]],
  ["fingerprint", ["fingerprint", "--force", "--identity", "Agency A"]],
  ["fingerprint", ["fingerprint", "--export-certificate", "cert.json"]],
  ["fingerprint", ["fingerprint", "--identity-file", "id.json", "--help"]],
  ["fingerprint", ["fingerprint", "extra.json", "--no-such-flag"]],
  ["fingerprint", ["--log-level", "debug", "fingerprint"]],
  ["verify-receipt", ["verify-receipt"]],
  ["verify-receipt", ["verify-receipt", "rec.json", "--input-file", "x"]],
  ["verify-receipt", ["verify-receipt", "rec.json", "in.csv", "out.csv"]],
  ["verify-receipt", ["verify-receipt", "rec.json", "a", "b", "c"]],
  ["verify-receipt", ["verify-receipt", "--help"]],
  ["verify-receipt", ["verify-receipt", "--", "-rec.json"]],
  ["verify-receipt", ["--log-level", "debug", "verify-receipt", "rec.json"]],
  ["identity fingerprint", ["identity", "fingerprint"]],
  ["identity fingerprint", ["identity", "fingerprint", "--json"]],
  ["identity fingerprint", ["identity", "fingerprint", "--force", "extra"]],
  ["identity fingerprint", ["identity", "fingerprint", "--no-such-flag"]],
  ["identity fingerprint", ["identity", "fingerprint", "--help"]],
  ["identity fingerprint", ["identity"]],
  ["identity fingerprint", ["identity", "--help"]],
  ["identity fingerprint", ["--log-level", "debug", "identity", "fingerprint"]],
  ["receipt verify", ["receipt", "verify"]],
  ["receipt verify", ["receipt", "verify", "rec.json", "in.csv", "out.csv"]],
  ["receipt verify", ["receipt", "verify", "rec.json", "--no-such-flag"]],
  ["receipt verify", ["receipt", "verify", "--", "-rec.json"]],
  ["receipt verify", ["receipt", "verify", "--help"]],
  ["receipt verify", ["receipt"]],
  ["receipt verify", ["receipt", "--help"]],
  ["receipt verify", ["--log-level", "debug", "receipt", "verify", "r.json"]],
  ["enroll-relay", ["enroll-relay"]],
  ["enroll-relay", ["enroll-relay", "--config-file", "a.yaml"]],
  ["enroll-relay", ["enroll-relay", "--replace-relay-key", "--no-such-flag"]],
  ["enroll-relay", ["enroll-relay", "--help"]],
  ["enroll-relay", ["enroll-relay", "-h"]],
  ["enroll-relay", ["--log-level", "debug", "enroll-relay"]],
  ["enroll-relay", ["--no-such-flag", "enroll-relay"]],
  ["enroll-relay", ["--unknown=x", "enroll-relay"]],
  ["enroll-relay", ["--help", "enroll-relay"]],
  ["doctor relay", ["doctor", "relay"]],
  ["doctor relay", ["doctor", "relay", "--json"]],
  ["doctor relay", ["doctor", "relay", "--json", "--help"]],
  ["doctor relay", ["doctor", "--json=true", "relay"]],
  ["doctor relay", ["--log-level", "debug", "doctor", "relay", "extra"]],
  ["doctor relay", ["doctor", "relay", "--no-such-flag"]],
  ["probe-host-key", ["probe-host-key"]],
  ["probe-host-key", ["probe-host-key", "sftp://sftp.example.org"]],
  [
    "probe-host-key",
    [
      "probe-host-key",
      "sftp://sftp.example.org",
      "--connect-timeout",
      "10s",
      "--json",
    ],
  ],
  ["probe-host-key", ["probe-host-key", "--help"]],
  ["probe-host-key", ["probe-host-key", "sftp://h", "a", "b", "c"]],
];

test.each(OLD_COMMAND_LINES)(
  "'%s' given as %j exits 64 naming the new form",
  async (from, argv) => {
    const { exit, stderr, stdout } = await parse(argv);
    expect(exit).toBe("exit:64");
    expect(stderr).toBe(movedCommandMessage(moved(from)));
    expect(stdout).toBe("");
  },
);

// yargs gives a flag it does not know at that level the next word as its
// value, so the old name is no longer in command position: the command line
// is refused as it is for any command, naming the unknown option.
test.each([
  [["--unknown", "enroll-relay"]],
  [["--no-such-flag", "x", "enroll-relay"]],
  [["doctor", "--json", "relay"]],
])(
  "%j, where a flag takes the old name as its value, exits 64 naming the flag",
  async (argv) => {
    const { exit, stderr } = await parse(argv);
    expect(exit).toBe("exit:64");
    expect(stderr).toMatch(/^Unknown option --/);
  },
);

test("each refusal says nothing was run and names the new form to run with the same options", () => {
  expect(movedCommandMessage(moved("update"))).toBe(
    "'alcove update' is now 'alcove terms update', so nothing was run. " +
      "Run 'alcove terms update' with the same options.",
  );
  expect(movedCommandMessage(moved("apply"))).toBe(
    "'alcove apply' is now 'alcove terms apply', so nothing was run. " +
      "Run 'alcove terms apply' with the same options.",
  );
  expect(movedCommandMessage(moved("fingerprint"))).toBe(
    "'alcove fingerprint' is now 'alcove signing fingerprint', so nothing " +
      "was run. Run 'alcove signing fingerprint' with the same options.",
  );
  expect(movedCommandMessage(moved("identity fingerprint"))).toBe(
    "'alcove identity fingerprint' is now 'alcove signing fingerprint', so " +
      "nothing was run. Run 'alcove signing fingerprint' with the same options.",
  );
  expect(movedCommandMessage(moved("verify-receipt"))).toBe(
    "'alcove verify-receipt' is now 'alcove record verify', so nothing " +
      "was run. Run 'alcove record verify' with the same options.",
  );
  expect(movedCommandMessage(moved("receipt verify"))).toBe(
    "'alcove receipt verify' is now 'alcove record verify', so nothing " +
      "was run. Run 'alcove record verify' with the same options.",
  );
  expect(movedCommandMessage(moved("enroll-relay"))).toBe(
    "'alcove enroll-relay' is now 'alcove relay enroll', so nothing was " +
      "run. Run 'alcove relay enroll' with the same options.",
  );
  expect(movedCommandMessage(moved("doctor relay"))).toBe(
    "'alcove doctor relay' is now 'alcove relay check', so nothing was " +
      "run. Run 'alcove relay check' with the same options.",
  );
  expect(movedCommandMessage(moved("probe-host-key"))).toBe(
    "'alcove probe-host-key' is now 'alcove doctor host-key', so nothing " +
      "was run. Run 'alcove doctor host-key' with the same options.",
  );
});

test("an old name writes nothing, not even the log file it names", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-moved-"));
  try {
    const logFile = path.join(dir, "run.log");
    for (const argv of [
      ["update", "--log-file", logFile],
      ["apply", "@update.txt", "--consent-to-terms", "--log-file", logFile],
      [
        "fingerprint",
        "--identity-file",
        path.join(dir, "id.json"),
        "--identity",
        "Agency A",
        "--log-file",
        logFile,
      ],
      [
        "identity",
        "fingerprint",
        "--identity-file",
        path.join(dir, "id.json"),
        "--identity",
        "Agency A",
        "--log-file",
        logFile,
      ],
      ["verify-receipt", "rec.json", "--log-file", logFile],
      ["receipt", "verify", "rec.json", "--log-file", logFile],
      ["enroll-relay", "--log-file", logFile],
      ["doctor", "relay", "--log-file", logFile],
      ["probe-host-key", "sftp://h", "--log-file", logFile],
    ]) {
      const { exit } = await parse(argv);
      expect(exit).toBe("exit:64");
    }
    expect(fs.readdirSync(dir)).toEqual([]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the old names are left out of the help and the command names", async () => {
  const { stdout } = await parse(["--help"]);
  for (const { from } of MOVED_COMMANDS) {
    expect(CLI_COMMAND_PATHS).not.toContain(from);
    expect(stdout).not.toMatch(
      new RegExp(`^ {2}alcove ${from}(?![\\w-])`, "m"),
    );
  }
  expect(stdout).not.toMatch(/^ {2}alcove (?:identity|receipt)(?![\w-])/m);
  const doctorHelp = await parse(["doctor", "--help"]);
  expect(doctorHelp.stdout).toContain("host-key");
  expect(doctorHelp.stdout).not.toMatch(/doctor relay/);
});

test("each new form is registered: its --help prints its usage", async () => {
  for (const { to } of MOVED_COMMANDS) {
    const { exit, stdout } = await parse([...to.split(" "), "--help"]);
    expect(exit).toBe("exit:0");
    expect(stdout).toContain(`Usage: alcove ${to}`);
  }
});

// The commands a partner is told to run are kept apart from this list, in
// @alcove/failure-causes, and each must name every release whose words differ.
test.each([
  ["terms update", partnerTermsUpdateCommands()],
  ["terms apply", partnerTermsApplyCommands("@u.txt")],
  ["signing fingerprint", partnerFingerprintCommands()],
  [
    "relay enroll",
    partnerEnrollRelayKeyWords("", "").partnerStep?.commands ?? [],
  ],
])(
  "a partner told to run '%s' is given each release's old name",
  (to, given) => {
    const words = (command: string): string =>
      command.replace(/^alcove /, "").replace(/ "@u\.txt"$/, "");
    expect(words(given[0].command)).toBe(to);
    expect(
      given.slice(1).map(({ command, release }) => [words(command), release]),
    ).toEqual(
      MOVED_COMMANDS.filter((entry) => entry.to === to)
        .sort((a, b) => b.release.localeCompare(a.release))
        .map(({ from, release }) => [from, `Alcove ${release}`]),
    );
  },
);

test("docs/CLI.md's moved commands table lists every old name under its release", () => {
  const section = fs
    .readFileSync(new URL("../../../../docs/CLI.md", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n")
    .split("\n## Moved commands\n")[1]
    .split("\n## ")[0];
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("| "))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim().replaceAll("`", "")),
    );
  expect(rows[0]).toEqual(["0.9.0-beta.1", "0.9.0-beta.2", "This version"]);
  const listed = rows
    .slice(2)
    .flatMap(([beta1, beta2, now]) => [
      `0.9.0-beta.1: ${beta1} -> ${now}`,
      ...(beta2 === now ? [] : [`0.9.0-beta.2: ${beta2} -> ${now}`]),
    ]);
  expect(listed.sort()).toEqual(
    MOVED_COMMANDS.map(
      ({ from, release, to }) => `${release}: alcove ${from} -> alcove ${to}`,
    ).sort(),
  );
});

// alcove.yaml files an earlier release wrote keep its template comment, which
// names the command that creates the signing identity by that release's name.
function shippedTemplate(release: string): string {
  return fs.readFileSync(
    new URL(
      `../../../../packages/core/test/config/fixtures/shipped/v${release}/init-filedrop.alcove.yaml`,
      import.meta.url,
    ),
    "utf8",
  );
}

/** The `'alcove ...'` command a template's signing comment names. */
function signingCommentCommand(template: string): string {
  const signing = template
    .slice(template.indexOf("# signing:"))
    .split("\n")
    .filter((line) => line.startsWith("#"))
    .map((line) => line.replace(/^# ?/, ""))
    .join(" ");
  const named = /'alcove ([^']+)'/.exec(signing);
  if (named === null) throw new Error("the signing comment names no command");
  return named[1];
}

test.each([
  ["0.9.0-beta.1", "fingerprint"],
  ["0.9.0-beta.2", "identity fingerprint"],
])(
  "the command a %s alcove.yaml's signing comment names, '%s', is refused toward alcove signing fingerprint",
  async (release, from) => {
    const command = signingCommentCommand(shippedTemplate(release));
    expect(command.startsWith(from)).toBe(true);
    const argv = command
      .replace("<the path below>", "/run/signing/alcove-signing-identity.json")
      .split(" ");
    const { exit, stderr, stdout } = await parse(argv);
    expect(exit).toBe("exit:64");
    expect(stderr).toBe(movedCommandMessage(moved(from)));
    expect(stderr).toContain("'alcove signing fingerprint'");
    expect(stdout).toBe("");
  },
);

test("this version's template comment names the command that turns signed receipts on", () => {
  expect(signingCommentCommand(OPTIONAL_SECTIONS)).toBe(
    "config set signing.mode=certificate",
  );
});

test("a mistyped new name is still answered by the quick exchange's typo hint", async () => {
  const { exit, stderr } = await parse(["rela"]);
  expect(exit).toBe("exit:64");
  expect(stderr).toContain("did you mean 'alcove relay'?");
});
