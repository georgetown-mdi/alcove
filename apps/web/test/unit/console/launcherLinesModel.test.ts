import { describe, expect, test } from "vitest";

import {
  LAUNCHER_CRON_NOTE,
  LAUNCHER_NETWORK_SHARE_NOTE,
  launcherHeading,
  launcherIntro,
  launcherLines,
} from "@console/launcherLinesModel";
import { CRONTAB_ACCOUNT_NOTE } from "@recurring/scheduledRunCommand";

import type { HandoffLauncher } from "@jobContract/jobHandoff";

const POSIX: HandoffLauncher = {
  platform: "posix",
  launcherPath: "/opt/alcove/start-alcove.sh",
  dataRoot: "/home/dana/work",
  networkShare: false,
};

const WINDOWS: HandoffLauncher = {
  platform: "windows",
  launcherPath: "C:\\alcove\\Start-Alcove.ps1",
  dataRoot: "C:\\alcove\\work",
  networkShare: false,
};

describe("the launcher lines on macOS and Linux", () => {
  test("run the launcher on the working folder alone", () => {
    expect(launcherLines(POSIX, "clients.csv")).toEqual({
      platform: "posix",
      runCommand:
        "bash /opt/alcove/start-alcove.sh --data-root /home/dana/work " +
        "--exchange clients.csv",
      cronLine:
        "0 2 * * * /bin/bash /opt/alcove/start-alcove.sh --data-root " +
        "/home/dana/work --exchange clients.csv",
    });
  });

  test("name every folder the launcher was started with, quoted where they need it", () => {
    const lines = launcherLines(
      {
        ...POSIX,
        inputDir: "/home/dana/my input",
        rendezvousDir: "/mnt/shared",
      },
      "clients.csv",
    );
    expect(lines?.runCommand).toBe(
      "bash /opt/alcove/start-alcove.sh --data-root /home/dana/work " +
        "--input-dir '/home/dana/my input' --rendezvous-dir /mnt/shared " +
        "--exchange clients.csv",
    );
  });

  test("escape a percent sign in the cron line, which cron would end the command at", () => {
    const lines = launcherLines(
      { ...POSIX, dataRoot: "/home/dana/100%" },
      "clients.csv",
    );
    expect(lines?.platform === "posix" && lines.cronLine).toContain(
      "/home/dana/100\\%",
    );
    expect(lines?.runCommand).toContain("/home/dana/100%");
  });
});

describe("the launcher lines on Windows", () => {
  test("run the launcher in PowerShell and register it with Task Scheduler", () => {
    const lines = launcherLines(
      {
        ...WINDOWS,
        inputDir: "C:\\alcove\\input",
        rendezvousDir: "D:\\Exchange In",
        rendezvousOutboundDir: "D:\\Exchange Out",
      },
      "clients.csv",
    );
    expect(lines?.runCommand).toBe(
      'powershell -ExecutionPolicy Bypass -File "C:\\alcove\\Start-Alcove.ps1" ' +
        '-DataRoot "C:\\alcove\\work" -InputDir "C:\\alcove\\input" ' +
        '-RendezvousDir "D:\\Exchange In" ' +
        '-RendezvousOutboundDir "D:\\Exchange Out" -Exchange clients.csv',
    );
    expect(lines?.platform === "windows" && lines.taskSchedulerLine).toBe(
      "Register-ScheduledTask -TaskName 'alcove exchange' -Trigger " +
        "(New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(2))) " +
        "-Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument " +
        '"/c powershell.exe -NoProfile -NonInteractive -ExecutionPolicy ' +
        "Bypass -File C:\\alcove\\Start-Alcove.ps1 -DataRoot " +
        "C:\\alcove\\work -InputDir C:\\alcove\\input -RendezvousDir " +
        '""D:\\Exchange In"" -RendezvousOutboundDir ""D:\\Exchange Out"" ' +
        '-Exchange clients.csv")',
    );
  });

  test("withhold the Task Scheduler entry for a folder on a network share", () => {
    const lines = launcherLines(
      {
        ...WINDOWS,
        rendezvousDir: "\\\\fs-04\\exchange\\in",
        networkShare: true,
      },
      "clients.csv",
    );
    expect(lines?.runCommand).toContain(
      '-RendezvousDir "\\\\fs-04\\exchange\\in"',
    );
    expect(lines).not.toHaveProperty("taskSchedulerLine");
  });

  test("pass each folder without the backslashes ending it, except a drive root", () => {
    const lines = launcherLines(
      {
        ...WINDOWS,
        dataRoot: "C:\\",
        inputDir: "D:\\Exchange Input\\\\",
        rendezvousDir: "\\\\fs-04\\ex in\\",
      },
      "clients.csv",
    );
    expect(lines?.runCommand).toBe(
      'powershell -ExecutionPolicy Bypass -File "C:\\alcove\\Start-Alcove.ps1" ' +
        '-DataRoot "C:\\" -InputDir "D:\\Exchange Input" ' +
        '-RendezvousDir "\\\\fs-04\\ex in" -Exchange clients.csv',
    );
    expect(lines?.platform === "windows" && lines.taskSchedulerLine).toContain(
      "-File C:\\alcove\\Start-Alcove.ps1 -DataRoot C:\\ -InputDir " +
        '""D:\\Exchange Input"" -RendezvousDir ""\\\\fs-04\\ex in"" ' +
        "-Exchange clients.csv",
    );
  });

  test("keep a POSIX folder as it is", () => {
    expect(
      launcherLines({ ...POSIX, dataRoot: "/home/dana/work\\" }, "clients.csv")
        ?.runCommand,
    ).toContain("--data-root '/home/dana/work\\'");
  });
});

describe("the launcher lines' text", () => {
  test("show nothing for an input name a command line cannot hold", () => {
    expect(launcherLines(POSIX, "clients\n.csv")).toBeUndefined();
    expect(launcherLines(WINDOWS, "clients\u202e.csv")).toBeUndefined();
  });

  test("name the input file and the notes the lines need", () => {
    expect(launcherIntro("clients.csv")).toContain(
      "reads clients.csv from your input folder",
    );
    expect(LAUNCHER_CRON_NOTE.startsWith(CRONTAB_ACCOUNT_NOTE)).toBe(true);
    expect(LAUNCHER_CRON_NOTE).toMatch(/PATH= line/);
    expect(LAUNCHER_NETWORK_SHARE_NOTE).toBe(
      "There is no Task Scheduler entry for a folder on a network share, " +
        "because a scheduled run needs every folder on a drive of this PC. " +
        "Run the line above by hand to run the exchange again.",
    );
  });

  test("promise a schedule only where a schedule line is shown", () => {
    const heading = (launcher: HandoffLauncher) => {
      const lines = launcherLines(launcher, "clients.csv");
      return lines === undefined ? undefined : launcherHeading(lines);
    };
    expect(heading(POSIX)).toBe("Schedule it on this machine");
    expect(heading(WINDOWS)).toBe("Schedule it on this machine");
    expect(heading({ ...WINDOWS, networkShare: true })).toBe(
      "Run it again on this machine",
    );
  });
});
