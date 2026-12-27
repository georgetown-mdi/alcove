import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import { nativeRunLines } from "@recurring/nativeRunLines";

import type {
  NativeRunFolders,
  ShownNativeRunLines,
} from "@recurring/nativeRunLines";
import type { ScheduledRunSource } from "@alcove/printed-run-commands/dockerRunCommand";

// The lines the console's hand-off shows on a native Windows install, as the
// operator pastes them. The same builder's lines are registered and run under
// Windows PowerShell by support/maintainer-notes/ScheduleLines.Tests.ps1.

type Source = Pick<ScheduledRunSource, "argv" | "bindPaths">;

const FOLDER = "C:\\Exchanges\\County";

const EXCHANGE: Source = {
  argv: ["alcove", "exchange", "--log-file=exchange.log", "input.csv", "./"],
  bindPaths: [{ path: "/rendezvous", readOnly: false }],
};

const QUICK_FOLDER: Source = {
  argv: ["alcove", "file:///rendezvous", "input.csv", "./"],
  bindPaths: [{ path: "/rendezvous", readOnly: false }],
};

const TASK_START =
  "Register-ScheduledTask -TaskName 'alcove exchange' -Trigger " +
  "(New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(2))) " +
  "-Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ";

function shownLines(
  source: Source,
  folders: Partial<NativeRunFolders> = {},
): ShownNativeRunLines {
  const lines = nativeRunLines(source, {
    workingFolder: FOLDER,
    sharesWorkingFolder: false,
    ...folders,
  });
  if (lines.kind !== "shown")
    throw new Error(`the lines were withheld: ${lines.notice}`);
  return lines;
}

function taskLine(...args: Parameters<typeof shownLines>): string {
  const { task } = shownLines(...args);
  if ("notice" in task) throw new Error(`no task line: ${task.notice}`);
  return task.line;
}

/** `source` with its input file named `name`. */
const withInput = (name: string): Source => ({
  ...EXCHANGE,
  argv: [...EXCHANGE.argv.slice(0, -2), name, "./"],
});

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
        '"/c cd /d ""C:\\Exchanges\\County"" && ' +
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
    const line = taskLine(withInput(`${part}.csv`), {
      workingFolder: `C:\\${part}`,
    });
    const plain = /^[^\s&^()%]+$/.test(part);
    const file = plain ? `${part}.csv` : `"${part}.csv"`;
    expect(actionArgument(line)).toBe(
      `/c cd /d "C:\\${part}" && alcove exchange --log-file=exchange.log ` +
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
      const { runCommand, task } = shownLines(source, { workingFolder });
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
    expect(
      taskLine({
        argv: ["alcove", "sftp://h.example/a%20b%20c", "input.csv", "./"],
        bindPaths: [],
      }),
    ).toContain('""sftp://h.example/a%20b%20c""');
  });

  test("a network path as the working folder leaves the command and no task line", () => {
    const { runCommand, task } = shownLines(EXCHANGE, {
      workingFolder: "\\\\server\\share\\county",
    });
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
      "a double quote",
      {
        ...QUICK_FOLDER,
        argv: ["alcove", "sftp://h/x", '--identity=A "B"', "input.csv", "./"],
      },
      FOLDER,
      '--identity=A "B" contains a double quote, which Windows PowerShell ' +
        "does not pass on. Take it out, then run the exchange again.",
    ],
  ])(
    "%s withholds both lines",
    (_name, source: Source, workingFolder, reason) => {
      expect(
        nativeRunLines(source, { workingFolder, sharesWorkingFolder: false }),
      ).toEqual({
        kind: "withheld",
        notice:
          "No command to run or schedule this exchange is shown because " +
          reason,
      });
    },
  );
});

describe("a quick exchange's paths", () => {
  test("the working folder standing in for the shared folder is named as a URL of it", () => {
    const workingFolder = "C:\\Exchanges\\Peña & Co #2";
    const { runCommand, placeholders } = shownLines(QUICK_FOLDER, {
      workingFolder,
      sharesWorkingFolder: true,
    });
    expect(placeholders).toEqual([]);
    const url = /file:[^" ]+/.exec(runCommand)?.[0] ?? "";
    expect(fileURLToPath(url, { windows: true })).toBe(workingFolder);
  });

  test("a shared folder of the console's own is a placeholder a pasted path replaces", () => {
    const { runCommand, placeholders } = shownLines(QUICK_FOLDER);
    expect(placeholders).toEqual(["C:\\path\\to\\your\\shared-directory"]);
    expect(runCommand).toBe(
      'alcove "file:///C:\\path\\to\\your\\shared-directory" input.csv ./',
    );
    expect(
      fileURLToPath(new URL("file:///D:\\Agency Share\\in"), { windows: true }),
    ).toBe("D:\\Agency Share\\in");
  });

  test("a pair names each folder's placeholder", () => {
    const source: Source = {
      argv: [
        "alcove",
        "file:///rendezvous",
        "--outbound-path=/rendezvous-out",
        "input.csv",
        "./",
      ],
      bindPaths: [
        { path: "/rendezvous", readOnly: false },
        { path: "/rendezvous-out", readOnly: false },
      ],
    };
    expect(shownLines(source).placeholders).toEqual([
      "C:\\path\\to\\your\\inbound-directory",
      "C:\\path\\to\\your\\outbound-directory",
    ]);
    expect(taskLine(source)).toContain(
      'alcove ""file:///C:\\path\\to\\your\\inbound-directory"" ' +
        '""--outbound-path=C:\\path\\to\\your\\outbound-directory"" input.csv',
    );
  });

  test("each credential file is a placeholder on a Windows drive", () => {
    const { runCommand, placeholders } = shownLines({
      argv: [
        "alcove",
        "sftp://sftp.example.gov/x",
        "--server-private-key=@/path/to/your/credential-file",
        "--server-private-key-passphrase=@/path/to/your/passphrase-file",
        "input.csv",
        "./",
      ],
      bindPaths: [],
    });
    expect(placeholders).toEqual([
      "C:\\path\\to\\your\\credential-file",
      "C:\\path\\to\\your\\passphrase-file",
    ]);
    expect(runCommand).toContain(
      '"--server-private-key=@C:\\path\\to\\your\\credential-file"',
    );
  });
});
