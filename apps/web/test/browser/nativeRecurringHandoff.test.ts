/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { RecurringHandoff } from "@console/RecurringHandoff";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { stubConsoleJobApi } from "./consoleStates";

import type { JobHandoff } from "@alcove/console-job-api/jobHandoff";

// The schedule step as a console of the native Windows install shows it: the
// whole text, for each kind of exchange.

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

const JOB_ID = "job-9";
const FOLDER = "C:\\Exchanges\\State's County";

const EXCHANGE = {
  mode: "exchange",
  channel: "filedrop",
  usedKeyFile: true,
  credentialPasted: false,
  usedSigningIdentity: false,
  bindPaths: [{ path: "/rendezvous", readOnly: false }],
  template: {
    kind: "workingFolder",
    argv: ["alcove", "exchange", "--log-file=exchange.log", "input.csv", "./"],
  },
} satisfies JobHandoff;

const QUICK = {
  ...EXCHANGE,
  mode: "zeroSetup",
  usedKeyFile: false,
  template: {
    kind: "command",
    argv: [
      "alcove",
      "file:///rendezvous",
      "--log-file=exchange.log",
      "input.csv",
      "./",
    ],
  },
} satisfies JobHandoff;

const taskLine = (command: string): string =>
  "Register-ScheduledTask -TaskName 'alcove exchange' -Trigger " +
  "(New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(2))) " +
  "-Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument " +
  `"/c set NoDefaultCurrentDirectoryInExePath=1&& cd /d ""${FOLDER}"" && ${command}")`;

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

/** The panel's heading, paragraphs, list items without a paragraph, and
 * commands, in page order. */
async function shownText(
  handoff: JobHandoff,
  folder = FOLDER,
): Promise<Array<string>> {
  stubConsoleJobApi({
    routes: {
      [`GET /api/jobs/${JOB_ID}/handoff`]: { body: handoff },
      "GET /api/jobs/working-folder": { body: { folder } },
    },
  });
  app.render(createElement(RecurringHandoff, { jobId: JOB_ID }));
  await expect
    .element(page.getByRole("heading", { name: "Before you schedule it" }))
    .toBeInTheDocument();
  expect(app.container.textContent).not.toMatch(
    /docker|podman|\bcron|crontab|mount|\bimage\b|container|chmod/i,
  );
  return Array.from(
    app.container.querySelectorAll("h2, h3, p, pre, ul > li"),
  ).map((element) =>
    element.textContent
      .replace(/\s*\(opens in a new tab\)/g, "")
      .replace(/\s+/g, " "),
  );
}

const HEADING = "Run this exchange on a schedule";
const INTRO =
  "You can schedule this exchange on this computer. Leave its files where " +
  `they are, in your working folder, ${FOLDER}.`;
const INPUT = [
  "Replace input.csv before each run",
  "Each run reads input.csv in that folder, so save the current data there " +
    "under that name.",
];
const COMMAND = [
  "Check the command",
  "Each run uses this command. To run it yourself, open PowerShell in your " +
    "working folder and paste it:",
];
const TASK_LABEL =
  "Make the scheduled task (set the time you agreed on with your partner)";
const TASK = [
  TASK_LABEL,
  "Paste this line in PowerShell, signed in to Windows as you are now. It " +
    "makes a Task Scheduler task that runs the exchange daily at 2am. For " +
    "2pm, change AddHours(2) to AddHours(14).",
];
const RESULT =
  "Each run saves its result in your working folder and adds to exchange.log " +
  "there.";
const BEFORE = "Before you schedule it";
const TASK_NAME =
  "If you already have a task named alcove exchange, put another name after " +
  "-TaskName.";
const SIGNED_IN =
  "The task runs only while you are signed in to Windows. To change that, or " +
  "if the task does not start, see Run it on a schedule.";
const ELSEWHERE = "To run it on another computer, see Scheduling the run.";
const NO_SECRET =
  "A quick exchange has no shared secret, so the server or shared folder is " +
  "all that protects it.";

const EXCHANGE_LINES = [
  ...INPUT,
  ...COMMAND,
  'alcove exchange "--log-file=exchange.log" input.csv ./',
  ...TASK,
  taskLine("alcove exchange --log-file=exchange.log input.csv ./"),
];

describe("the schedule step on a native Windows install", () => {
  test.each<[string, JobHandoff]>([
    ["a shared-folder exchange", EXCHANGE],
    [
      "an SFTP exchange whose pasted password the console keeps",
      {
        ...EXCHANGE,
        channel: "sftp",
        credentialPasted: true,
        credentialKept: "account",
        bindPaths: [{ path: "/path/to/your/credential-file", readOnly: true }],
      },
    ],
    ["a WebRTC exchange", { ...EXCHANGE, channel: "webrtc", bindPaths: [] }],
  ])("%s", async (_name, handoff) => {
    expect(await shownText(handoff)).toEqual([
      HEADING,
      INTRO,
      ...EXCHANGE_LINES,
      RESULT,
      BEFORE,
      TASK_NAME,
      SIGNED_IN,
      ELSEWHERE,
    ]);
    for (const [name, href] of [
      ["Run it on a schedule", "NATIVE_INSTALL#run-it-on-a-schedule"],
      ["Scheduling the run", "CLI#scheduling-the-run"],
    ])
      await expect
        .element(page.getByRole("link", { name }))
        .toHaveAttribute("href", `https://alcoveproject.org/docs/${href}`);
  });

  test("a signed exchange has no key to copy, and its receipts are named", async () => {
    expect(
      await shownText({
        ...EXCHANGE,
        usedSigningIdentity: true,
        bindPaths: [
          { path: "/path/to/your/signing-identity.json", readOnly: true },
        ],
      }),
    ).toEqual([
      HEADING,
      INTRO,
      ...EXCHANGE_LINES,
      "Each run saves its result and its signed receipt in your working " +
        "folder and adds to exchange.log there.",
      BEFORE,
      TASK_NAME,
      SIGNED_IN,
      ELSEWHERE,
    ]);
  });

  test("an exchange whose secret is in a key store says how to check the sign-in", async () => {
    expect(await shownText({ ...EXCHANGE, usedKeyFile: false })).toEqual([
      HEADING,
      INTRO,
      ...EXCHANGE_LINES,
      RESULT,
      BEFORE,
      "The shared secret is in the Vault secret that key_store in alcove.yaml " +
        "names. To check that your account can sign in to that Vault, run " +
        "alcove doctor key-store in your working folder.",
      TASK_NAME,
      SIGNED_IN,
      ELSEWHERE,
    ]);
  });

  test("a pasted credential the console did not keep is to be saved", async () => {
    expect(
      await shownText({
        ...EXCHANGE,
        channel: "sftp",
        credentialPasted: true,
      }),
    ).toContain(
      "The console did not keep the SFTP password or key you pasted. Save it " +
        "in a file only you can read, and name that file in alcove.yaml.",
    );
  });

  test.each([
    ["the working folder", ["file:///C:/Exchanges/State's%20County"]],
    ["a separate folder", ["file:///D:/Agency%20%232/50%25"]],
    ["a pair", ["file:///D:/in%20box", "--outbound-path=D:\\out box"]],
  ])(
    "a quick exchange over %s has nothing to fill in",
    async (_name, paths) => {
      const localArgv = [
        "alcove",
        ...paths,
        "--log-file=exchange.log",
        "input.csv",
        "./",
      ];
      const quoted = paths.map((path) => `"${path}"`).join(" ");
      expect(
        await shownText({
          ...QUICK,
          template: { ...QUICK.template, localArgv },
        }),
      ).toEqual([
        HEADING,
        INTRO,
        ...INPUT,
        ...COMMAND,
        `alcove ${quoted} "--log-file=exchange.log" input.csv ./`,
        ...TASK,
        taskLine(
          `alcove ${quoted.replaceAll('"', '""')} --log-file=exchange.log input.csv ./`,
        ),
        RESULT,
        BEFORE,
        NO_SECRET,
        TASK_NAME,
        SIGNED_IN,
        ELSEWHERE,
      ]);
    },
  );

  /** A quick SFTP exchange's hand-off naming its password's file `file`. */
  const quickSftp = (file: string, credentialPasted: boolean): JobHandoff => {
    const argv = (path: string) => [
      "alcove",
      "sftp://sftp.example.gov/x",
      `--server-password=@${path}`,
      "input.csv",
      "./",
    ];
    return {
      ...QUICK,
      channel: "sftp",
      credentialPasted,
      bindPaths: [{ path: "/path/to/your/credential-file", readOnly: true }],
      template: {
        kind: "command",
        argv: argv("/path/to/your/credential-file"),
        localArgv: argv(file),
      },
    };
  };

  test.each([
    ["the operator's own", "C:\\Keys\\pw.txt", false],
    ["a kept pasted one", "C:\\Local\\alcove\\sftp-credentials\\7\\a", true],
  ])(
    "a quick SFTP exchange names its credential's file, %s",
    async (_name, file, pasted) => {
      const text = await shownText(quickSftp(file, pasted));
      expect(text.slice(2, 4)).toEqual(INPUT);
      expect(text.slice(4, 7)).toEqual([
        ...COMMAND,
        `alcove sftp://sftp.example.gov/x "--server-password=@${file}" input.csv ./`,
      ]);
    },
  );

  test("a quick SFTP exchange has a pasted credential the console does not keep saved", async () => {
    const text = await shownText(
      quickSftp("/path/to/your/credential-file", true),
    );
    expect(text.slice(4, 6)).toEqual([
      "Save your SFTP password or key",
      "The console does not keep the SFTP password, key or passphrase you " +
        "pasted. Save each one in a file only you can read. In each line " +
        "below, put its file's full path in place of " +
        "C:\\path\\to\\your\\credential-file. In a path, write a ` before " +
        "each $, `, \u201C, \u201D, or \u201E.",
    ]);
    expect(text).toContain(
      "alcove sftp://sftp.example.gov/x " +
        '"--server-password=@C:\\path\\to\\your\\credential-file" input.csv ./',
    );
  });

  test("a network working folder has the command, and why there is no task line", async () => {
    const text = await shownText(EXCHANGE, "\\\\server\\share");
    expect(text).toContain(
      'alcove exchange "--log-file=exchange.log" input.csv ./',
    );
    const label = text.indexOf(TASK_LABEL);
    expect(text[label + 1]).toMatch(/^No Task Scheduler line is shown because/);
    expect(text.join(" ")).not.toContain("Register-ScheduledTask");
  });

  test("a folder no line can hold has the reason in place of both lines", async () => {
    const text = await shownText(EXCHANGE, "C:\\a\u202Eb");
    expect(text.slice(4, 7)).toEqual([
      "Run and schedule it",
      expect.stringMatching(/^No command to run or schedule this exchange/),
      BEFORE,
    ]);
    expect(app.container.querySelectorAll("pre")).toHaveLength(0);
  });
});
