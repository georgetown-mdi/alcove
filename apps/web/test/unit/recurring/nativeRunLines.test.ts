import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import { CONTROL_OR_DIRECTION_CHARACTER } from "@alcove/printed-run-commands/dockerRunCommand";
import { NAME_CONTROL_CHAR_PATTERN } from "@alcove/untrusted-text/nameControls";
import { nativeRunLines } from "@recurring/nativeRunLines";

import type { ShownNativeRunLines } from "@recurring/nativeRunLines";

// The lines the console's hand-off shows on a native Windows install, as the
// operator pastes them. The same builder's lines are registered and run under
// Windows PowerShell by support/maintainer-notes/ScheduleLines.Tests.ps1.

const FOLDER = "C:\\Exchanges\\County";

const EXCHANGE = [
  "alcove",
  "exchange",
  "--log-file=exchange.log",
  "input.csv",
  "./",
];

const TASK_START =
  "Register-ScheduledTask -TaskName 'alcove exchange' -Trigger " +
  "(New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(2))) " +
  "-Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ";

function shownLines(
  argv: ReadonlyArray<string>,
  workingFolder = FOLDER,
): ShownNativeRunLines {
  const lines = nativeRunLines(argv, workingFolder);
  if (lines.kind !== "shown")
    throw new Error(`the lines were withheld: ${lines.notice}`);
  return lines;
}

function taskLine(...args: Parameters<typeof shownLines>): string {
  const { task } = shownLines(...args);
  if ("notice" in task) throw new Error(`no task line: ${task.notice}`);
  return task.line;
}

/** {@link EXCHANGE} with its input file named `name`. */
const withInput = (name: string) => [...EXCHANGE.slice(0, -2), name, "./"];

/** A quick exchange's command over `connection`. */
const quick = (...connection: Array<string>) => [
  "alcove",
  ...connection,
  "input.csv",
  "./",
];

/** The argument of the action `line` registers, as PowerShell reads its
 * double-quoted string: a doubled quote is one, and a backtick keeps the
 * character after it. */
function actionArgument(line: string): string {
  const [, quoted = ""] =
    /-Argument "((?:""|`.|[^"`])*)"\)$/su.exec(line) ?? [];
  expect(quoted).not.toBe("");
  expect(quoted.replace(/`./gsu, "")).not.toContain("$");
  return quoted.replace(/""|`(.)/gsu, (_all, kept?: string) => kept ?? '"');
}

test("an exchange runs alcove exchange in the working folder, once and as a task", () => {
  expect(shownLines(EXCHANGE)).toEqual({
    kind: "shown",
    runCommand: 'alcove exchange "--log-file=exchange.log" input.csv ./',
    task: {
      line:
        TASK_START +
        '"/c set NoDefaultCurrentDirectoryInExePath=1&& cd /d ""C:\\Exchanges\\County"" && ' +
        'alcove exchange --log-file=exchange.log input.csv ./")',
    },
    placeholders: [],
  });
});

describe("a folder or file name reaches the task as it is", () => {
  test.each([
    ["a space", "Q3 data"],
    ["a single quote", "O'Brien"],
    ["an ampersand", "A&B"],
    ["a dollar sign", "$HOME $(1)"],
    ["a backtick", "a`tb"],
    ["one percent sign", "50% sample"],
    ["a non-ASCII letter", "Peña"],
    ["a typographic quote", "the \u201Cbig\u201D one"],
    ["a caret and parentheses", "a^b (2)"],
  ])("%s", (_name, part) => {
    const line = taskLine(withInput(`${part}.csv`), `C:\\${part}`);
    const plain = /^[^\s&^()%]+$/.test(part);
    const file = plain ? `${part}.csv` : `"${part}.csv"`;
    expect(actionArgument(line)).toBe(
      `/c set NoDefaultCurrentDirectoryInExePath=1&& cd /d "C:\\${part}" && alcove exchange --log-file=exchange.log ` +
        `${file} ./`,
    );
  });

  test("the command run by hand keeps them for PowerShell", () => {
    expect(shownLines(withInput("O'Brien & $Co`s ñ.csv")).runCommand).toBe(
      'alcove exchange "--log-file=exchange.log" "O\'Brien & `$Co``s ñ.csv" ./',
    );
  });
});

describe("what a line cannot hold", () => {
  test.each([
    ["the folder", EXCHANGE, "C:\\%TEMP%\\x", "C:\\%TEMP%\\x"],
    ["the input file", withInput("%OS%.csv"), FOLDER, "%OS%.csv"],
  ])(
    "text between two percent signs in %s leaves the command and no task line",
    (_name, source, workingFolder, named) => {
      const { runCommand, task } = shownLines(source, workingFolder);
      expect(runCommand).toMatch(/^alcove exchange /);
      expect(task).toEqual({
        notice:
          `No Task Scheduler line is shown because ${named} has text between ` +
          "two % signs, which Windows can replace when the task runs. Take " +
          "out the % signs, then run the exchange again.",
      });
    },
  );

  test("percent-encoded bytes in a server's URL are not such text", () => {
    expect(taskLine(quick("sftp://h.example/a%20b%20c"))).toContain(
      '""sftp://h.example/a%20b%20c""',
    );
  });

  test("a network path as the working folder leaves the command and no task line", () => {
    const { runCommand, task } = shownLines(
      EXCHANGE,
      "\\\\server\\share\\county",
    );
    expect(runCommand).toMatch(/^alcove exchange /);
    expect(task).toEqual({
      notice:
        "No Task Scheduler line is shown because your working folder is a " +
        "network path, which the task cannot start in. Move the folder to a " +
        "drive on this computer, then choose it with Change folder on the " +
        "start page.",
    });
  });

  test.each([
    [
      "a text-direction character",
      EXCHANGE,
      "C:\\a\u202Eb",
      "C:\\a<202e>b contains a line break, another control character, or a " +
        "text-direction character. Take that character out, then run the " +
        "exchange again.",
    ],
    [
      "a line break",
      withInput("a\nb.csv"),
      FOLDER,
      "a<0a>b.csv contains a line break, another control character, or a " +
        "text-direction character. Take that character out, then run the " +
        "exchange again.",
    ],
    [
      "a C1 control",
      EXCHANGE,
      "C:\\a\u009bb",
      "C:\\a<9b>b contains a line break, another control character, or a " +
        "text-direction character. Take that character out, then run the " +
        "exchange again.",
    ],
    [
      "a double quote",
      quick("sftp://h/x", '--identity=A "B"'),
      FOLDER,
      '--identity=A "B" contains a double quote, which Windows PowerShell ' +
        "does not pass on. Take it out, then run the exchange again.",
    ],
  ])("%s withholds both lines", (_name, argv, workingFolder, reason) => {
    expect(nativeRunLines(argv, workingFolder)).toEqual({
      kind: "withheld",
      notice:
        "No command to run or schedule this exchange is shown because " +
        reason,
    });
  });
});

test("the characters no line may hold are those no name may", () => {
  for (let code = 0; code <= 0xffff; code++) {
    const character = String.fromCharCode(code);
    if (
      CONTROL_OR_DIRECTION_CHARACTER.test(character) !==
      NAME_CONTROL_CHAR_PATTERN.test(character)
    )
      expect.fail(`U+${code.toString(16)} is in one class alone`);
  }
});

describe("a quick exchange's paths", () => {
  test.each([
    ["C:\\Agency #2\\50% x?", "file:///C:/Agency%20%232/50%25%20x%3F"],
    ["C:\\a%20b\\Peña", "file:///C:/a%2520b/Pe%C3%B1a"],
    ["Z:\\", "file:///Z:/"],
  ])("the shared folder %s is one URL in both lines", (folder, url) => {
    expect(fileURLToPath(url, { windows: true })).toBe(folder);
    const argv = quick(url);
    const { runCommand, placeholders } = shownLines(argv);
    expect(placeholders).toEqual([]);
    const bare = !url.includes("%");
    expect(runCommand).toBe(`alcove ${bare ? url : `"${url}"`} input.csv ./`);
    expect(actionArgument(taskLine(argv))).toBe(
      `/c set NoDefaultCurrentDirectoryInExePath=1&& cd /d "${FOLDER}" && alcove ${bare ? url : `"${url}"`} input.csv ./`,
    );
  });

  test.each([
    ["Z:\\", "Z:\\", "Z:\\"],
    ["D:\\Out going\\", "D:\\Out going\\\\", "D:\\Out going\\\\"],
    ["D:\\A&B\\", "D:\\A&B\\", "D:\\A&B\\\\"],
  ])(
    "a pair's outbound folder %s ending in a backslash stays one argument",
    (folder, inPowerShell, inCmd) => {
      const argv = quick("file:///C:/in", `--outbound-path=${folder}`);
      expect(shownLines(argv).runCommand).toBe(
        `alcove file:///C:/in "--outbound-path=${inPowerShell}" input.csv ./`,
      );
      const outbound = `--outbound-path=${inCmd}`;
      expect(actionArgument(taskLine(argv))).toBe(
        `/c set NoDefaultCurrentDirectoryInExePath=1&& cd /d "${FOLDER}" && alcove file:///C:/in ` +
          `${/[ &]/.test(folder) ? `"${outbound}"` : outbound} input.csv ./`,
      );
    },
  );

  test("a working folder that is a drive's root is changed to as it is", () => {
    expect(actionArgument(taskLine(EXCHANGE, "E:\\"))).toBe(
      '/c set NoDefaultCurrentDirectoryInExePath=1&& cd /d "E:\\" && alcove exchange --log-file=exchange.log input.csv ./',
    );
  });

  test("a credential file is named where it is", () => {
    const { runCommand, placeholders } = shownLines(
      quick("sftp://h/x", "--server-password=@C:\\My Keys\\pw.txt"),
    );
    expect(placeholders).toEqual([]);
    expect(runCommand).toBe(
      'alcove sftp://h/x "--server-password=@C:\\My Keys\\pw.txt" input.csv ./',
    );
  });

  test("each credential the console does not keep is a placeholder on a Windows drive", () => {
    const { runCommand, placeholders } = shownLines(
      quick(
        "sftp://sftp.example.gov/x",
        "--server-private-key=@/path/to/your/credential-file",
        "--server-private-key-passphrase=@/path/to/your/passphrase-file",
      ),
    );
    expect(placeholders).toEqual([
      "C:\\path\\to\\your\\credential-file",
      "C:\\path\\to\\your\\passphrase-file",
    ]);
    expect(runCommand).toContain(
      '"--server-private-key=@C:\\path\\to\\your\\credential-file"',
    );
  });
});
