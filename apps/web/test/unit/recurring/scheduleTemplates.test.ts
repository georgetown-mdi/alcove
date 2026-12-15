import { execFileSync } from "node:child_process";

import { describe, expect, test } from "vitest";

import {
  cmdTaskSchedulerLine,
  cronIntervalGuard,
  cronScheduleFields,
  runScheduleFor,
  scheduleDescription,
  scheduleNote,
  taskSchedulerLine,
} from "@recurring/scheduleTemplates";

// The schedule half of the lines both hand-off surfaces show. An operator copies
// these verbatim into cron or PowerShell, so what is checked here is the text they
// paste: the agreed anchor and interval in the fields, the command run from the
// folder the placeholder names, and the Windows registration surviving a
// command that holds quotes of its own.

const COMMAND = "alcove exchange input.csv results.csv";

/** A Tuesday, 14:30:45 UTC. */
const ANCHOR = "2026-10-06T14:30:45.000Z";

describe("with no agreed schedule", () => {
  test("cron runs daily at 2am", () => {
    expect(cronScheduleFields(undefined)).toBe("0 2 * * *");
    expect(cronIntervalGuard(undefined)).toBe("");
    expect(scheduleDescription(undefined)).toBe("daily at 2am");
    expect(scheduleNote(undefined)).toBeUndefined();
  });

  test("the Task Scheduler line registers the same run for Windows", () => {
    expect(taskSchedulerLine(COMMAND)).toBe(
      "Register-ScheduledTask -TaskName 'alcove exchange' -Trigger " +
        "(New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(2))) " +
        "-Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument " +
        '"/c cd /d ""C:\\path\\to\\your\\exchange-folder"" && ' +
        `${COMMAND}")`,
    );
  });

  test("cmdTaskSchedulerLine registers the command from whatever folder the task starts in", () => {
    expect(cmdTaskSchedulerLine('run "C:\\a b\\x.ps1"')).toBe(
      "Register-ScheduledTask -TaskName 'alcove exchange' -Trigger " +
        "(New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(2))) " +
        "-Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument " +
        '"/c run ""C:\\a b\\x.ps1""")',
    );
    const schedule = runScheduleFor({ anchor: ANCHOR, intervalDays: 3 });
    expect(cmdTaskSchedulerLine(COMMAND, schedule)).toBe(
      taskSchedulerLine(COMMAND, schedule).replace(
        '/c cd /d ""C:\\path\\to\\your\\exchange-folder"" && ',
        "/c ",
      ),
    );
  });
});

describe("the agreed schedule", () => {
  test("is read in UTC, to the minute", () => {
    expect(runScheduleFor({ anchor: ANCHOR, intervalDays: 3 })).toEqual({
      hour: 14,
      minute: 30,
      intervalDays: 3,
      anchorDay: Math.floor(Date.parse(ANCHOR) / 86_400_000),
      weekday: 2,
      anchorDate: "2026-10-06",
    });
  });

  test("a daily schedule runs at its time every day", () => {
    const schedule = runScheduleFor({ anchor: ANCHOR, intervalDays: 1 });
    expect(cronScheduleFields(schedule)).toBe("30 14 * * *");
    expect(cronIntervalGuard(schedule)).toBe("");
    expect(taskSchedulerLine(COMMAND, schedule)).toContain(
      "(New-ScheduledTaskTrigger -Daily -At " +
        "([datetime]::Today.AddHours(14).AddMinutes(30)))",
    );
    expect(scheduleDescription(schedule)).toBe("daily at 14:30 UTC");
    expect(scheduleNote(schedule)).toMatch(/in UTC/);
  });

  test("a weekly schedule runs on the first window's weekday", () => {
    const schedule = runScheduleFor({ anchor: ANCHOR, intervalDays: 7 });
    expect(cronScheduleFields(schedule)).toBe("30 14 * * 2");
    expect(cronIntervalGuard(schedule)).toBe("");
    expect(taskSchedulerLine(COMMAND, schedule)).toContain(
      "(New-ScheduledTaskTrigger -Weekly -DaysOfWeek Tuesday -At " +
        "([datetime]::Today.AddHours(14).AddMinutes(30)))",
    );
    expect(scheduleDescription(schedule)).toBe("every Tuesday at 14:30 UTC");
    expect(scheduleNote(schedule)).toMatch(/weekday/);
  });

  test("another interval runs daily and counts days from the first window", () => {
    const schedule = runScheduleFor({ anchor: ANCHOR, intervalDays: 3 });
    expect(cronScheduleFields(schedule)).toBe("30 14 * * *");
    expect(scheduleDescription(schedule)).toBe(
      "every 3 days at 14:30 UTC, counted from 2026-10-06",
    );
    expect(scheduleNote(schedule)).toMatch(/start date/);
  });

  test("another interval is registered from its first window, a date built from its parts", () => {
    // A date written out would be read in the machine's own date format.
    const schedule = runScheduleFor({ anchor: ANCHOR, intervalDays: 3 });
    expect(taskSchedulerLine(COMMAND, schedule)).toBe(
      "Register-ScheduledTask -TaskName 'alcove exchange' -Trigger " +
        "(New-ScheduledTaskTrigger -Daily -DaysInterval 3 -At " +
        "([datetime]::new(2026, 10, 6, 14, 30, 0))) -Action " +
        "(New-ScheduledTaskAction -Execute 'cmd.exe' -Argument " +
        '"/c cd /d ""C:\\path\\to\\your\\exchange-folder"" && ' +
        `${COMMAND}")`,
    );
  });

  test.each([
    ["2026-10-06T00:00:00.000Z", 1, "-Daily -At ([datetime]::Today))"],
    [
      "2026-10-06T00:15:00.000Z",
      7,
      "-Weekly -DaysOfWeek Tuesday -At ([datetime]::Today.AddMinutes(15)))",
    ],
    [
      "2026-10-06T09:00:00.000Z",
      1,
      "-Daily -At ([datetime]::Today.AddHours(9)))",
    ],
  ])(
    "a daily or weekly line opening at %s states no start date",
    (anchor, intervalDays, trigger) => {
      const schedule = runScheduleFor({ anchor, intervalDays });
      expect(taskSchedulerLine(COMMAND, schedule)).toContain(
        `(New-ScheduledTaskTrigger ${trigger}`,
      );
    },
  );

  test("the PowerShell line keeps a dollar sign, backtick and quotes literal", () => {
    const schedule = runScheduleFor({ anchor: ANCHOR, intervalDays: 3 });
    const [open, close] = ["\u201C", "\u201D"];
    const line = taskSchedulerLine(
      `alcove "--identity=$A \`B ${open}C${close}"`,
      schedule,
    );
    expect(line).toContain(`""--identity=\`$A \`\`B \`${open}C\`${close}""`);
  });

  test.each([
    [0, true],
    [1, false],
    [2, false],
    [3, true],
    [6, true],
    [-3, true],
  ])(
    "the day count lets a run %i days after the first window through: %s",
    (daysAfter, runs) => {
      // The guard as a shell runs it at that window's open, with the clock read
      // replaced by that instant.
      const schedule = runScheduleFor({ anchor: ANCHOR, intervalDays: 3 });
      const now = Math.floor(Date.parse(ANCHOR) / 1000) + daysAfter * 86_400;
      const guard = cronIntervalGuard(schedule).replace(
        "$(date +%s)",
        String(now),
      );
      expect(
        execFileSync("/bin/sh", ["-c", `${guard}echo ran; true`], {
          encoding: "utf8",
        }).trim(),
      ).toBe(runs ? "ran" : "");
    },
  );
});

test.each([
  ["at its time", 0],
  ["an hour early, across midnight UTC", -3_600],
  ["an hour late", 3_600],
])(
  "the day count runs a window opening just after midnight UTC started %s",
  (_when, offsetSeconds) => {
    // A window at 00:30 UTC, started where the machine's clock change has moved
    // the run, on the window's day and on the day after it.
    const anchor = "2026-10-06T00:30:00.000Z";
    const schedule = runScheduleFor({ anchor, intervalDays: 3 });
    const ranAt = (daysAfter: number): string => {
      const now =
        Math.floor(Date.parse(anchor) / 1000) +
        daysAfter * 86_400 +
        offsetSeconds;
      const guard = cronIntervalGuard(schedule).replace(
        "$(date +%s)",
        String(now),
      );
      return execFileSync("/bin/sh", ["-c", `${guard}echo ran; true`], {
        encoding: "utf8",
      }).trim();
    };
    expect(ranAt(3)).toBe("ran");
    expect(ranAt(4)).toBe("");
  },
);

test("a command holding quotes, operators and single quotes keeps them in the -Argument string", () => {
  // The task's cmd reads the argument as written, so each double quote is
  // only doubled for PowerShell and nothing else is escaped.
  const line = taskSchedulerLine(
    `alcove "--csv-delimiter=|" "--identity=O'Brien & Co" input.csv ./`,
  );
  expect(line).toContain(
    `&& alcove ""--csv-delimiter=|"" ""--identity=O'Brien & Co"" input.csv ./")`,
  );
  expect(line).not.toContain("^");
});
