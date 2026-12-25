import { describe, expect, test } from "vitest";

import {
  LAUNCHER_CRON_NOTE,
  launcherIntro,
  launcherLines,
  launcherNetworkShareNote,
  launcherPastedCredentialNote,
} from "@console/launcherLinesModel";
import { CRONTAB_ACCOUNT_NOTE } from "@recurring/scheduledRunCommand";

import type { HandoffLauncher } from "@alcove/console-job-api/jobHandoff";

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

  test("offer the Task Scheduler entry for a folder on a network share", () => {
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
    expect(lines?.platform === "windows" && lines.networkShare).toBe(true);
    expect(lines?.platform === "windows" && lines.taskSchedulerLine).toBe(
      "Register-ScheduledTask -TaskName 'alcove exchange' -Trigger " +
        "(New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.AddHours(2))) " +
        "-Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument " +
        '"/c powershell.exe -NoProfile -NonInteractive -ExecutionPolicy ' +
        "Bypass -File C:\\alcove\\Start-Alcove.ps1 -DataRoot " +
        "C:\\alcove\\work -RendezvousDir \\\\fs-04\\exchange\\in " +
        '-Exchange clients.csv")',
    );
  });

  test("offer the Task Scheduler entry for a mapped drive on a network share", () => {
    const lines = launcherLines(
      { ...WINDOWS, rendezvousDir: "Z:\\exchange\\in", networkShare: true },
      "clients.csv",
    );
    expect(lines?.platform === "windows" && lines.taskSchedulerLine).toContain(
      "-RendezvousDir Z:\\exchange\\in -Exchange clients.csv",
    );
  });

  test("name the volume the console was started with, quoted as the folders are", () => {
    const lines = launcherLines(
      {
        ...WINDOWS,
        rendezvousDir: "\\\\fs-04\\exchange\\in",
        networkShare: true,
        volumeName: "alcove exchange",
      },
      "clients.csv",
    );
    expect(lines?.runCommand).toBe(
      'powershell -ExecutionPolicy Bypass -File "C:\\alcove\\Start-Alcove.ps1" ' +
        '-DataRoot "C:\\alcove\\work" -RendezvousDir "\\\\fs-04\\exchange\\in" ' +
        '-VolumeName "alcove exchange" -Exchange clients.csv',
    );
    expect(lines?.platform === "windows" && lines.taskSchedulerLine).toContain(
      '-RendezvousDir \\\\fs-04\\exchange\\in -VolumeName ""alcove exchange"" ' +
        "-Exchange clients.csv",
    );
  });

  test("carry the exchange's own volume name, or alcove-sync for a setup that kept it", () => {
    for (const volumeName of ["alcove-c-alcove-work-1a2b3c4d", "alcove-sync"]) {
      const named = launcherLines(
        { ...WINDOWS, networkShare: true, volumeName },
        "clients.csv",
      );
      expect(named?.runCommand).toContain(
        `-VolumeName ${volumeName} -Exchange clients.csv`,
      );
      expect(
        named?.platform === "windows" && named.taskSchedulerLine,
      ).toContain(`-VolumeName ${volumeName} -Exchange clients.csv`);
    }
  });

  test("put no -VolumeName on a line the launcher named no volume for", () => {
    const none = launcherLines(
      { ...WINDOWS, networkShare: true },
      "clients.csv",
    );
    expect(none?.runCommand).not.toContain("-VolumeName");
    expect(
      none?.platform === "windows" && none.taskSchedulerLine,
    ).not.toContain("-VolumeName");
  });

  test("never put -VolumeName on a POSIX line", () => {
    expect(
      launcherLines({ ...POSIX, volumeName: "other" }, "clients.csv")
        ?.runCommand,
    ).not.toContain("other");
  });

  test("mark the lines of folders on this PC as not on a network share", () => {
    const lines = launcherLines(WINDOWS, "clients.csv");
    expect(lines?.platform === "windows" && lines.networkShare).toBe(false);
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
  });

  test("say how a scheduled run reaches a network folder, without mapped-drive advice", () => {
    const lines = launcherLines(
      {
        ...WINDOWS,
        rendezvousDir: "\\\\fs-04\\exchange\\in",
        networkShare: true,
      },
      "clients.csv",
    );
    expect(lines?.platform === "windows" && lines.mappedDrive).toBe(false);
    expect(launcherNetworkShareNote(false)).toBe(
      "Each run reaches your network share through the volume the launcher " +
        "made when it started the console, with the username and password " +
        "you gave then, and asks nothing. If that password changes or the " +
        "volume is removed, the run stops: start the console again once to " +
        "set the share up again.",
    );
  });

  test("name the exchange's own volume, and the -VolumeName that sets it up again", () => {
    expect(
      launcherNetworkShareNote(false, "alcove-c-alcove-work-1a2b3c4d"),
    ).toBe(
      "Each run reaches your network share through the volume " +
        "alcove-c-alcove-work-1a2b3c4d, which the launcher made for this exchange " +
        "when it started the console, with the username and password you " +
        "gave then, and asks nothing. If that password changes or the " +
        "volume is removed, the run stops: start the console again once " +
        "with -VolumeName alcove-c-alcove-work-1a2b3c4d to set the share up again.",
    );
    const mapped = launcherNetworkShareNote(
      true,
      "alcove-c-alcove-work-1a2b3c4d",
    );
    expect(
      mapped.startsWith(
        launcherNetworkShareNote(false, "alcove-c-alcove-work-1a2b3c4d"),
      ),
    ).toBe(true);
    expect(mapped).toContain("that drive has to be connected");
  });

  test("add what a mapped drive needs when a shared folder is a drive letter", () => {
    for (const folders of [
      { rendezvousDir: "Z:\\exchange\\in" },
      { rendezvousDir: "\\\\fs-04\\in", rendezvousOutboundDir: "Y:\\out" },
    ]) {
      const lines = launcherLines(
        { ...WINDOWS, ...folders, networkShare: true },
        "clients.csv",
      );
      expect(lines?.platform === "windows" && lines.mappedDrive).toBe(true);
    }
    const note = launcherNetworkShareNote(true);
    expect(note.startsWith(launcherNetworkShareNote(false))).toBe(true);
    expect(note).toContain(
      "If a shared folder is on a mapped drive such as Z:, that drive has to be connected when the task runs.",
    );
    expect(note).toContain("\\\\server\\share\\folder");
    expect(note).not.toMatch(/drive of this PC/);
  });
});

describe("the note on a pasted credential", () => {
  const remedy =
    "Save the credential as a file in your working folder, set the " +
    "credential path in alcove.yaml to that file's name, and keep that " +
    "folder out of any sync.";

  test("says a scheduled run cannot read a file the console does not keep", () => {
    expect(launcherPastedCredentialNote(undefined)).toBe(
      "A scheduled run cannot read the file the console wrote your pasted " +
        `SFTP credential to. ${remedy}`,
    );
  });

  test("says these lines do not mount the volume that keeps it", () => {
    expect(launcherPastedCredentialNote("mount")).toBe(
      "A scheduled run reads the file the console wrote your pasted SFTP " +
        "credential to only in a container with the same volume at the same " +
        `path, which these lines do not mount. ${remedy}`,
    );
  });
});
