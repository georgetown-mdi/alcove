import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SIGNING_FOLDER_VARIABLE } from "@alcove/cli-contract/signing-identity-location";

import { MAX_DIRECTORY_ENTRIES } from "../../../src/connection/listingGuard";
import { KILL_GRACE_MS, OutputCapture } from "../../../src/doctor/runner";
import type { CommandResult, CommandRunner } from "../../../src/doctor/runner";
import {
  INTERRUPT_CLEANUP_BOUND_MS,
  INTERRUPT_DELETE_TIMEOUT_MS,
  PROBE_CHECK_IDS,
  countEntries,
  dialectArgs,
  freeMegabytes,
  runProbe,
  servedFrom,
  statusOf,
  transportFailed,
  withoutListingEntries,
} from "../../../src/doctor/probe";
import type { ProbeDeps } from "../../../src/doctor/probe";
import type { SmbProbeInput } from "../../../src/doctor/smbEnvironment";
import { NATIVE_FILE_SERVER_DOC_URL } from "../../../src/docLinks";
import {
  DOCTOR_EXIT_CODE,
  overallOf,
  verdictJson,
  verdictLines,
  verdictOf,
} from "../../../src/doctor/verdict";
import type {
  DoctorCheckRecord,
  DoctorReport,
} from "../../../src/doctor/verdict";
import { currentWindowsUser, isOwnerOnly } from "../../windowsAcl";

const PASSWORD = "correct horse battery";

const TROUBLESHOOTING_URL =
  "https://github.com/georgetown-mdi/alcove/blob/main/support/" +
  "windows-network-filedrop/troubleshooting.md";

const INPUT: SmbProbeInput = {
  server: "files.example.org",
  share: "exchange",
  subdirectory: "dropbox",
  username: "svc-alcove",
  domain: "AGENCY",
  password: PASSWORD,
  dialect: "",
  marker: "alcove-check.txt",
  token: "abc123",
};

const SHARE_LIST = [
  "\tSharename       Type      Comment",
  "\t---------       ----      -------",
  "\texchange        Disk",
  "\tIPC$            IPC       IPC Service",
  "",
].join("\n");

const DIRECTORY_LISTING = [
  "  .                                   D        0  Mon Jan  1 00:00:00 2024",
  "  ..                                  D        0  Mon Jan  1 00:00:00 2024",
  "  january.csv                         A      100  Mon Jan  1 00:00:00 2024",
  "",
  "\t\t10485760 blocks of size 1024. 5242880 blocks available",
  "",
].join("\n");

/** A listing holding a file named like an smbclient error status. */
const STATUS_NAMED_LISTING = [
  "  .                                   D        0  Mon Jan  1 00:00:00 2024",
  "  ..                                  D        0  Mon Jan  1 00:00:00 2024",
  "  NT_STATUS_ACCESS_DENIED.csv         A      100  Mon Jan  1 00:00:00 2024",
  "  secret-client-list.csv              A      100  Mon Jan  1 00:00:00 2024",
  "",
  "\t\t10485760 blocks of size 1024. 5242880 blocks available",
  "",
].join("\n");

/**
 * A listing on a full share holding a file named like the free-space line,
 * ahead of the real one.
 */
const SPACE_NAMED_LISTING = [
  "  .                                   D        0  Mon Jan  1 00:00:00 2024",
  "  ..                                  D        0  Mon Jan  1 00:00:00 2024",
  "  blocks of size 1048576. 999999 blocks available      A      100  Mon Jan  1 00:00:00 2024",
  "",
  "\t\t1024 blocks of size 1024. 0 blocks available",
  "",
].join("\n");

/** A listing holding names that start with one space and with several. */
const LEADING_SPACE_LISTING = [
  "  .                                   D        0  Mon Jan  1 00:00:00 2024",
  "  ..                                  D        0  Mon Jan  1 00:00:00 2024",
  "   secret-client-list.csv             A      100  Mon Jan  1 00:00:00 2024",
  "      q3-payroll.csv                  A      100  Mon Jan  1 00:00:00 2024",
  "   .                                  A      100  Mon Jan  1 00:00:00 2024",
  "",
  "\t\t10485760 blocks of size 1024. 5242880 blocks available",
  "",
].join("\n");

/** A listing one entry past the bound the transport will refuse to read. */
function oversizedListing(): string {
  return [
    "  .                                   D        0  Mon Jan  1 00:00:00 2024",
    "  ..                                  D        0  Mon Jan  1 00:00:00 2024",
    ...Array.from(
      { length: MAX_DIRECTORY_ENTRIES + 1 },
      (_, i) =>
        `  file-${i}.csv                      A      100  Mon Jan  1 00:00:00 2024`,
    ),
    "",
    "\t\t10485760 blocks of size 1024. 5242880 blocks available",
    "",
  ].join("\n");
}

interface Invocation {
  args: string[];
  cwd?: string;
  /**
   * The credentials file as it stood while this invocation ran. Windows holds
   * no POSIX mode -- `fs.statSync` reports a synthetic 0o666 there whatever
   * the access list says -- so the owner-only state is read off the access
   * list itself on that platform and left undefined elsewhere.
   */
  authFile?: {
    path: string;
    contents: string;
    mode: number;
    ownerOnly?: boolean;
  };
}

/** The `-c` command an invocation contains, if any. */
function commandOf(args: string[]): string | undefined {
  const index = args.indexOf("-c");
  return index === -1 ? undefined : args[index + 1];
}

function authPathOf(args: string[]): string | undefined {
  const index = args.indexOf("-A");
  return index === -1 ? undefined : args[index + 1];
}

/**
 * A runner that answers from `reply` and records every invocation, including a
 * snapshot of the credentials file as it stood at the time -- the file is
 * removed when the run ends, so it can only be inspected from inside a call.
 * The reply's output passes through the real runner's output cap.
 */
function fakeRunner(reply: (args: string[]) => Partial<CommandResult>): {
  runner: CommandRunner;
  calls: Invocation[];
} {
  const calls: Invocation[] = [];
  return {
    calls,
    runner: {
      run(_file, args, options): Promise<CommandResult> {
        const authPath = authPathOf(args);
        const call: Invocation = { args, cwd: options.cwd };
        if (authPath !== undefined && fs.existsSync(authPath))
          call.authFile = {
            path: authPath,
            contents: fs.readFileSync(authPath, "utf8"),
            mode: fs.statSync(authPath).mode & 0o777,
            ...(process.platform === "win32"
              ? { ownerOnly: isOwnerOnly(authPath, currentWindowsUser()) }
              : {}),
          };
        calls.push(call);
        const result: CommandResult = {
          code: 0,
          output: "",
          timedOut: false,
          ...reply(args),
        };
        const capture = new OutputCapture();
        capture.append(result.output);
        return Promise.resolve({
          ...result,
          output: capture.text,
          truncated: capture.truncated || result.truncated === true,
        });
      },
    },
  };
}

function deps(
  reply: (args: string[]) => Partial<CommandResult>,
  overrides: Partial<ProbeDeps> = {},
): ProbeDeps & { calls: Invocation[] } {
  const { runner, calls } = fakeRunner(reply);
  return {
    runner,
    lookupHost: () => Promise.resolve("10.10.0.5"),
    connectTcp: () => Promise.resolve(true),
    announce: () => undefined,
    ...overrides,
    calls,
  };
}

/** The reply of a share that answers every step the way a healthy one does. */
function healthyReply(args: string[]): Partial<CommandResult> {
  if (args.includes("--version")) return { output: "Version 4.19.5" };
  if (args.includes("-L")) return { output: SHARE_LIST };
  if (commandOf(args) === "ls") return { output: DIRECTORY_LISTING };
  if (commandOf(args) === "showconnect")
    return { output: `//${args[0].slice(2)}\n` };
  return { output: "" };
}

function checkById(report: DoctorReport, id: string) {
  const check = report.checks.find((entry) => entry.id === id);
  if (check === undefined) throw new Error(`no check ${id} in the report`);
  return check;
}

describe("a healthy file drop", () => {
  test("reports every check ok, in the fixed order", async () => {
    const probeDeps = deps(healthyReply);
    const report = await runProbe(INPUT, probeDeps);
    expect(report.checks.map((check) => check.id)).toEqual([
      ...PROBE_CHECK_IDS,
    ]);
    expect(overallOf(report)).toBe("ok");
    for (const check of report.checks) expect(check.status).toBe("ok");
  });

  test("names the share it found in the account's share list", async () => {
    const report = await runProbe(INPUT, deps(healthyReply));
    expect(checkById(report, "authentication").summary).toContain("exchange");
  });

  test("counts the folder's entries instead of listing them", async () => {
    const report = await runProbe(INPUT, deps(healthyReply));
    const summary = checkById(report, "subdirectory").summary;
    expect(summary).toContain("1 file(s)");
    expect(summary).not.toContain("january.csv");
    expect(JSON.stringify(verdictOf(report))).not.toContain("january.csv");
  });

  test("reads free space off the listing", async () => {
    const report = await runProbe(INPUT, deps(healthyReply));
    expect(checkById(report, "free_space").summary).toContain("5120 MB");
  });

  test("leaves the marker behind for the mount check", async () => {
    const probeDeps = deps(healthyReply);
    await runProbe(INPUT, probeDeps);
    const commands = probeDeps.calls.map((call) => commandOf(call.args));
    expect(commands).toContain("put alcove-check.txt alcove-check.txt");
    // The probe file it created is removed; the marker is not.
    expect(commands).toContain("del alcove-probe-abc123.tmp.renamed");
  });
});

describe("the credential never becomes an argv value", () => {
  test("no argument on any invocation contains the password", async () => {
    const probeDeps = deps(healthyReply);
    await runProbe(INPUT, probeDeps);
    expect(probeDeps.calls.length).toBeGreaterThan(3);
    for (const call of probeDeps.calls)
      for (const arg of call.args) expect(arg).not.toContain(PASSWORD);
  });

  test("it travels in an owner-only credentials file that is removed after", async () => {
    const probeDeps = deps(healthyReply);
    await runProbe(INPUT, probeDeps);
    const withAuth = probeDeps.calls.filter(
      (call) => call.authFile !== undefined,
    );
    expect(withAuth.length).toBeGreaterThan(0);
    for (const call of withAuth) {
      if (process.platform === "win32")
        expect(call.authFile?.ownerOnly).toBe(true);
      else expect(call.authFile?.mode).toBe(0o600);
      expect(call.authFile?.contents).toBe(
        `username=svc-alcove\npassword=${PASSWORD}\ndomain=AGENCY\n`,
      );
    }
    expect(fs.existsSync(withAuth[0].authFile?.path ?? "")).toBe(false);
  });
});

describe("the subdirectory is entered with -D, never a -c command", () => {
  test("every command after the subdirectory check includes -D", async () => {
    const probeDeps = deps(healthyReply);
    await runProbe(INPUT, probeDeps);
    const staged = probeDeps.calls.filter((call) =>
      commandOf(call.args)?.startsWith("put alcove-probe"),
    );
    expect(staged.length).toBe(1);
    expect(staged[0].args).toContain("-D");
    expect(staged[0].args[staged[0].args.indexOf("-D") + 1]).toBe("dropbox");
    for (const call of probeDeps.calls)
      expect(commandOf(call.args) ?? "").not.toContain("cd ");
  });

  test("the local side of a put is a bare name run from the work directory", async () => {
    const probeDeps = deps(healthyReply);
    await runProbe(INPUT, probeDeps);
    const put = probeDeps.calls.find((call) =>
      commandOf(call.args)?.startsWith("put alcove-probe"),
    );
    expect(commandOf(put?.args ?? [])).toBe(
      "put alcove-probe-abc123.tmp alcove-probe-abc123.tmp",
    );
    expect(put?.cwd).toBeTypeOf("string");
  });
});

describe("a pinned dialect moves the client minimum as well as the maximum", () => {
  test("both options appear on every invocation", async () => {
    const probeDeps = deps(healthyReply);
    await runProbe({ ...INPUT, dialect: "SMB3" }, probeDeps);
    for (const call of probeDeps.calls.slice(1)) {
      expect(call.args).toContain("-m");
      expect(call.args).toContain("--option=client min protocol=SMB3");
    }
  });

  test("no dialect arguments when none is pinned", () => {
    expect(dialectArgs("")).toEqual([]);
  });
});

describe("staged failures", () => {
  test("a wrong password fails authentication and skips the rest", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        args.includes("-L")
          ? { code: 1, output: "session setup failed: NT_STATUS_LOGON_FAILURE" }
          : healthyReply(args),
      ),
    );
    expect(overallOf(report)).toBe("fix_and_retry");
    const check = checkById(report, "authentication");
    expect(check.status).toBe("fail");
    expect(check.summary).toBe("NT_STATUS_LOGON_FAILURE");
    expect(check.action).toBe(
      "if this is a domain account, give its domain: answer the Domain " +
        "prompt of the Windows setup script, Setup-AlcoveFileDrop.ps1, or " +
        "set SMB_DOMAIN if you are running this image yourself. Do not work " +
        "through passwords one at a time. Each run is one failed sign-in " +
        "against the account, and a handful of those locks it out. If the " +
        "folder opens in File Explorer WITHOUT ever asking for a password, " +
        "Windows is signing you in with Kerberos and there may be no " +
        "password that works here. See 'The share never asks for a " +
        "password' on the troubleshooting page, " +
        TROUBLESHOOTING_URL,
    );
    expect(checkById(report, "write").status).toBe("skipped");
    expect(report.checks.map((entry) => entry.id)).toEqual([
      ...PROBE_CHECK_IDS,
    ]);
  });

  test("an account barred from signing in points at the IT request", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        args.includes("-L")
          ? {
              code: 1,
              output: "session setup failed: NT_STATUS_ACCOUNT_DISABLED",
            }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "authentication").action).toBe(
      "ask whoever issued the account to lift that restriction, or ask for a " +
        "service account instead. Without this, every later check would " +
        "report the same status and blame your folder for it. The service " +
        "account is item 1 of the request under 'What to ask your IT " +
        "department for' on the troubleshooting page, " +
        TROUBLESHOOTING_URL,
    );
  });

  test("a share path the server calls a DFS link names the page section", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls" && !args.includes("-D")
          ? {
              code: 1,
              output: "tree connect failed: NT_STATUS_PATH_NOT_COVERED",
            }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "share_open");
    expect(check.status).toBe("fail");
    expect(check.meaning).toBe(
      "the server reports that this path is a DFS link. It does not hold " +
        "the data itself and expects the client to follow a referral to " +
        "whichever server does. A volume mounted on this path cannot follow " +
        "one.",
    );
    expect(check.action).toBe(
      "find the real server by hand and pass it directly: open the folder in " +
        "File Explorer, right-click, Properties, DFS tab, and read the " +
        "referral. See 'Reading the real path from Windows' on the " +
        `troubleshooting page, ${TROUBLESHOOTING_URL}`,
    );
  });

  test("a nonexistent share fails at share_open, not at the credentials", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls" && !args.includes("-D")
          ? {
              code: 1,
              output: "tree connect failed: NT_STATUS_BAD_NETWORK_NAME",
            }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "authentication").status).toBe("ok");
    const check = checkById(report, "share_open");
    expect(check.status).toBe("fail");
    expect(check.meaning).toContain("no share called 'exchange'");
  });

  test("a read-only share passes every earlier check and fails at write", async () => {
    const probeDeps = deps((args) =>
      commandOf(args)?.startsWith("put ") === true
        ? { code: 1, output: "NT_STATUS_ACCESS_DENIED opening remote file" }
        : healthyReply(args),
    );
    const report = await runProbe(INPUT, probeDeps);
    expect(checkById(report, "subdirectory").status).toBe("ok");
    const check = checkById(report, "write");
    expect(check.status).toBe("fail");
    expect(check.meaning).toContain("not write");
    expect(checkById(report, "rename").status).toBe("skipped");
    expect(overallOf(report)).toBe("fix_and_retry");
    // What it wrote (or tried to) is swept before it returns, even on the
    // failure path: the share belongs to someone else.
    expect(probeDeps.calls.map((call) => commandOf(call.args))).toContain(
      "del alcove-probe-abc123.tmp*",
    );
  });

  test("a create-but-not-rename share fails at rename with its own action", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args)?.startsWith("rename ") === true
          ? { code: 1, output: "NT_STATUS_ACCESS_DENIED renaming files" }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "write").status).toBe("ok");
    expect(checkById(report, "rename").status).toBe("fail");
    expect(checkById(report, "rename").action).toContain("DELETE right");
  });

  test("a share with no free space warns and asks for quota", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls"
          ? {
              output:
                "  .   D  0  Mon Jan  1 00:00:00 2024\n\n" +
                "\t\t1024 blocks of size 1024. 0 blocks available\n",
            }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "free_space");
    expect(check.status).toBe("warn");
    expect(check.action).toContain("quota");
    expect(overallOf(report)).toBe("ok");
  });
});

describe("each share stage reports its own record and stops the run", () => {
  type StageId = "share_open" | "subdirectory" | "write" | "rename" | "delete";
  const STAGE_COMMAND: Record<StageId, (args: string[]) => boolean> = {
    share_open: (args) => commandOf(args) === "ls" && !args.includes("-D"),
    subdirectory: (args) => commandOf(args) === "ls" && args.includes("-D"),
    write: (args) =>
      commandOf(args) === "put alcove-probe-abc123.tmp alcove-probe-abc123.tmp",
    rename: (args) =>
      commandOf(args) ===
      "rename alcove-probe-abc123.tmp alcove-probe-abc123.tmp.renamed",
    delete: (args) => commandOf(args) === "del alcove-probe-abc123.tmp.renamed",
  };

  /** Each check's status for a run the stage `stoppedAt` failed. */
  function statusesStoppedAt(stoppedAt: StageId): string[] {
    const index = PROBE_CHECK_IDS.indexOf(stoppedAt);
    return PROBE_CHECK_IDS.map((id, i) =>
      i < index ? `${id}:ok` : i === index ? `${id}:fail` : `${id}:skipped`,
    );
  }

  async function runFailingAt(
    stage: StageId,
    answer: Partial<CommandResult>,
  ): Promise<DoctorReport> {
    return runProbe(
      INPUT,
      deps((args) =>
        STAGE_COMMAND[stage](args) ? answer : healthyReply(args),
      ),
    );
  }

  test.each(Object.keys(STAGE_COMMAND) as StageId[])(
    "a %s run the connection dropped is a stopped connection",
    async (stage) => {
      const report = await runFailingAt(stage, { code: 1, output: "" });
      expect(checkById(report, stage)).toEqual({
        id: stage,
        status: "fail",
        summary: "the connection to files.example.org stopped responding.",
        meaning:
          "smbclient could not finish the request and the server gave no " +
          "reason for it (exit 1). Nothing about your credentials or your " +
          "folder has been established either way.",
        action:
          "a firewall or VPN that allows the connection and then drops the " +
          "traffic behaves exactly like this. See 'The container cannot " +
          "reach the server' on the troubleshooting page, " +
          TROUBLESHOOTING_URL,
        detail: "",
      });
      expect(
        report.checks.map((check) => `${check.id}:${check.status}`),
      ).toEqual(statusesStoppedAt(stage));
    },
  );

  const STATUS_CASES: Array<{
    stage: StageId;
    output: string;
    record: Omit<DoctorCheckRecord, "id" | "status">;
  }> = [
    {
      stage: "share_open",
      output: "tree connect failed: NT_STATUS_NOT_A_DIRECTORY",
      record: {
        summary: "NT_STATUS_NOT_A_DIRECTORY",
        meaning: "'exchange' names a file rather than a share or folder.",
        action: "give the folder the exchange runs in, not a file inside it.",
      },
    },
    {
      stage: "subdirectory",
      output: "NT_STATUS_OBJECT_NAME_NOT_FOUND listing \\dropbox",
      record: {
        summary: "NT_STATUS_OBJECT_NAME_NOT_FOUND",
        meaning: "the share is fine but this subfolder does not exist.",
        action: "check the spelling, or create it in File Explorer first.",
        detail: "NT_STATUS_OBJECT_NAME_NOT_FOUND listing \\dropbox",
      },
    },
    {
      stage: "write",
      output: "NT_STATUS_ACCESS_DENIED opening remote file",
      record: {
        summary: "NT_STATUS_ACCESS_DENIED - could not create a file.",
        meaning: "this account can read the folder but not write to it.",
        action:
          "ask whoever administers the share for write permission on this " +
          "folder. Mount options such as file_mode cannot grant it. They " +
          "only change how permissions look inside the container, not what " +
          "the server allows.",
        detail: "NT_STATUS_ACCESS_DENIED opening remote file",
      },
    },
    {
      stage: "rename",
      output: "NT_STATUS_ACCESS_DENIED renaming files",
      record: {
        summary:
          "NT_STATUS_ACCESS_DENIED - created a file but could not rename it.",
        meaning:
          "creating files is allowed here and renaming them is not. Alcove " +
          "renames every message into place, so this stops an exchange even " +
          "though the folder looks writable.",
        action:
          "ask for full change rights on this folder rather than create-only. " +
          "On a Windows share this is usually the DELETE right being " +
          "withheld, which a rename needs.",
        detail: "NT_STATUS_ACCESS_DENIED renaming files",
      },
    },
    {
      stage: "delete",
      output: "NT_STATUS_ACCESS_DENIED deleting remote file",
      record: {
        summary:
          "NT_STATUS_ACCESS_DENIED - created and renamed a file but could " +
          "not delete it.",
        meaning:
          "Alcove removes each message once the other side has read it. " +
          "Without delete rights the folder fills up and a second exchange " +
          "in it will not start.",
        action:
          "ask for delete rights on this folder. If they cannot be granted, " +
          "the exchange can still be run with --retain-files, but the " +
          "folder has to be emptied by hand between exchanges.",
        detail: "NT_STATUS_ACCESS_DENIED deleting remote file",
      },
    },
  ];

  test.each(STATUS_CASES)(
    "a status the server named at $stage is that stage's finding",
    async ({ stage, output, record }) => {
      const report = await runFailingAt(stage, { code: 1, output });
      expect(checkById(report, stage)).toEqual({
        id: stage,
        status: "fail",
        ...record,
      });
      expect(
        report.checks.map((check) => `${check.id}:${check.status}`),
      ).toEqual(statusesStoppedAt(stage));
    },
  );

  test("a passing stage reports its own summary", async () => {
    const report = await runProbe(INPUT, deps(healthyReply));
    expect(
      ["share_open", "write", "rename", "delete"].map(
        (id) => checkById(report, id).summary,
      ),
    ).toEqual([
      "share opened.",
      "created a file (and removed probe files left by an earlier run).",
      "renamed it.",
      "deleted it.",
    ]);
  });

  test("a stale-file sweep that removed nothing leaves the write summary plain", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "del alcove-probe-*.tmp*"
          ? { code: 1, output: "NT_STATUS_NO_SUCH_FILE listing" }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "write").summary).toBe("created a file.");
  });
});

describe("a transport that dies without a verdict is not a server refusal", () => {
  test("a timed-out list is reported as a stopped connection", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        args.includes("-L")
          ? { code: 124, output: "", timedOut: true }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "authentication");
    expect(check.status).toBe("fail");
    expect(check.summary).toContain("stopped responding");
    expect(check.meaning).toContain("sent nothing back");
  });

  test("a wedged server mentioning negotiation is not read as a dialect refusal", async () => {
    // Only a refusal has an NT_STATUS token, so classifying on the token
    // rather than the word keeps a server that died mid-negotiation from being
    // reported as a dialect disagreement the operator would chase.
    const report = await runProbe(
      INPUT,
      deps((args) =>
        args.includes("-L")
          ? { code: 1, output: "protocol negotiation failed: connection reset" }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "authentication").summary).toContain(
      "stopped responding",
    );
  });

  test("a genuine dialect refusal is reported as one", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        args.includes("-L")
          ? {
              code: 0,
              output: "protocol negotiation failed: NT_STATUS_CONNECTION_RESET",
            }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "authentication");
    expect(check.status).toBe("fail");
    expect(check.summary).toContain("SMB dialect");
    expect(check.action).toContain("SMB_DIALECT");
  });
});

describe("checks that could not run are fatal, not a verdict", () => {
  test("smbclient missing from the image stops the run before any connection", async () => {
    const probeDeps = deps((args) =>
      args.includes("--version")
        ? { code: null, output: "", spawnErrorCode: "ENOENT" }
        : healthyReply(args),
    );
    const report = await runProbe(INPUT, probeDeps);
    expect(overallOf(report)).toBe("fatal");
    expect(checkById(report, "smbclient_available").status).toBe("fail");
    expect(checkById(report, "authentication").status).toBe("skipped");
    expect(probeDeps.calls).toHaveLength(1);
  });

  test("smbclient missing sends a machine that reaches the share itself to doctor mount", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        args.includes("--version")
          ? { code: null, output: "", spawnErrorCode: "ENOENT" }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "smbclient_available");
    expect(check.action).toContain(
      'alcove doctor mount "\\\\files.example.org\\exchange\\dropbox"`',
    );
    expect(check.action).toContain("use a current release");
    expect(check.meaning).toContain("Nothing has been established");
  });

  test("the doctor mount command names the share root when no subdirectory is set", async () => {
    const report = await runProbe(
      { ...INPUT, subdirectory: "" },
      deps((args) =>
        args.includes("--version")
          ? { code: null, output: "", spawnErrorCode: "ENOENT" }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "smbclient_available").action).toContain(
      'alcove doctor mount "\\\\files.example.org\\exchange"`',
    );
  });

  test("the doctor mount command joins a nested subdirectory with backslashes and quotes a path with a space", async () => {
    const report = await runProbe(
      { ...INPUT, subdirectory: "/drop box/in/" },
      deps((args) =>
        args.includes("--version")
          ? { code: null, output: "", spawnErrorCode: "ENOENT" }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "smbclient_available").action).toContain(
      'alcove doctor mount "\\\\files.example.org\\exchange\\drop box\\in"`',
    );
  });

  test("the name and reachability failures and the skipped check say nothing about a container", async () => {
    const unresolved = await runProbe(
      INPUT,
      deps(healthyReply, { lookupHost: () => Promise.resolve(undefined) }),
    );
    const unreachable = await runProbe(
      INPUT,
      deps(healthyReply, { connectTcp: () => Promise.resolve(false) }),
    );
    const text = JSON.stringify([unresolved, unreachable]);
    expect(text).not.toMatch(/this container|this image/);
    expect(text).toContain("finding smbclient where these checks are running");
  });

  test("an unresolvable name stops before smbclient is invoked at all", async () => {
    const probeDeps = deps(healthyReply, {
      lookupHost: () => Promise.resolve(undefined),
    });
    const report = await runProbe(INPUT, probeDeps);
    expect(overallOf(report)).toBe("fix_and_retry");
    expect(checkById(report, "name_resolution").status).toBe("fail");
    expect(probeDeps.calls).toHaveLength(0);
  });

  test("a literal address needs no resolution", async () => {
    const report = await runProbe(
      { ...INPUT, server: "10.10.0.5" },
      deps(healthyReply, {
        lookupHost: () => Promise.reject(new Error("must not be called")),
      }),
    );
    expect(checkById(report, "name_resolution").status).toBe("ok");
  });

  test("an unreachable port 445 stops before smbclient is invoked", async () => {
    const probeDeps = deps(healthyReply, {
      connectTcp: () => Promise.resolve(false),
    });
    const report = await runProbe(INPUT, probeDeps);
    expect(checkById(report, "tcp_445").status).toBe("fail");
    expect(probeDeps.calls).toHaveLength(0);
  });

  describe("where a server that cannot be found or reached points", () => {
    afterEach(() => vi.unstubAllEnvs());

    test.each([
      {
        id: "name_resolution",
        overrides: { lookupHost: () => Promise.resolve(undefined) },
        containerSection: "The container cannot find the server",
      },
      {
        id: "tcp_445",
        overrides: { connectTcp: () => Promise.resolve(false) },
        containerSection: "The container cannot reach the server",
      },
    ])(
      "$id: the container section in the image, the native page outside it",
      async ({ id, overrides, containerSection }) => {
        const outside = checkById(
          await runProbe(INPUT, deps(healthyReply, overrides)),
          id,
        );
        expect(outside.action).toContain(NATIVE_FILE_SERVER_DOC_URL);
        expect(JSON.stringify(outside)).not.toMatch(/container/);

        vi.stubEnv(SIGNING_FOLDER_VARIABLE, "/run/signing");
        const inImage = checkById(
          await runProbe(INPUT, deps(healthyReply, overrides)),
          id,
        );
        expect(inImage.action).toContain(
          `See '${containerSection}' on the troubleshooting page, ` +
            TROUBLESHOOTING_URL,
        );
        expect(inImage.action).not.toContain(NATIVE_FILE_SERVER_DOC_URL);
      },
    );
  });
});

describe("inputs that change the shape of the run", () => {
  test("no subdirectory targets the share root and counts its entries", async () => {
    const probeDeps = deps(healthyReply);
    const report = await runProbe({ ...INPUT, subdirectory: "" }, probeDeps);
    const check = checkById(report, "subdirectory");
    expect(check.status).toBe("ok");
    expect(check.summary).toContain("share root");
    expect(check.summary).toContain("1 file(s)");
    expect(overallOf(report)).toBe("ok");
    for (const call of probeDeps.calls) expect(call.args).not.toContain("-D");
  });

  test("an oversized exchange folder fails the subdirectory check", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls" && args.includes("-D")
          ? { output: oversizedListing() }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "subdirectory");
    expect(check.status).toBe("fail");
    expect(check.meaning).toContain(
      `holding more than ${MAX_DIRECTORY_ENTRIES} entries, so an exchange here will fail`,
    );
    expect(check.action).toBe("use a folder dedicated to the exchange.");
    expect(overallOf(report)).toBe("fix_and_retry");
    expect(verdictLines(report).join("\n")).not.toContain("ALL CHECKS PASSED");
  });

  test("an oversized share root fails the same way", async () => {
    const report = await runProbe(
      { ...INPUT, subdirectory: "" },
      deps((args) =>
        commandOf(args) === "ls"
          ? { output: oversizedListing() }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "subdirectory");
    expect(check.status).toBe("fail");
    expect(check.action).toContain("dedicated to the exchange");
    expect(overallOf(report)).toBe("fix_and_retry");
  });

  test("a listing the output cap cut short of the bound leaves the count open and has no free-space figure", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls" && args.includes("-D")
          ? { output: STATUS_NAMED_LISTING.split("\n\n")[0], truncated: true }
          : healthyReply(args),
      ),
    );
    const subdirectory = checkById(report, "subdirectory");
    expect(subdirectory.status).toBe("warn");
    expect(subdirectory.summary).toContain("at least 2 file(s)");
    expect(subdirectory.meaning).toContain("too long to capture in full");
    expect(subdirectory.meaning).not.toContain("will fail");
    expect(subdirectory.action).toBe(
      `confirm the folder holds no more than ${MAX_DIRECTORY_ENTRIES} ` +
        "entries, or use a folder dedicated to the exchange.",
    );
    const freeSpace = checkById(report, "free_space");
    expect(freeSpace.status).toBe("skipped");
    expect(freeSpace.summary).toContain("too long");
  });

  test("a share root that will not list is not a failure when a subfolder was given", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls" && !args.includes("-D")
          ? { code: 1, output: "NT_STATUS_ACCESS_DENIED listing" }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "share_open");
    expect(check.status).toBe("ok");
    expect(check.meaning).toContain("granted rights to your own folder");
    expect(overallOf(report)).toBe("ok");
  });

  test("a file named like an error status does not fail the subdirectory", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls" && args.includes("-D")
          ? { output: STATUS_NAMED_LISTING }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "subdirectory").summary).toContain("2 file(s)");
    expect(overallOf(report)).toBe("ok");
    for (const check of report.checks) expect(check.status).toBe("ok");
  });

  test("a file named like an error status does not fail the share root", async () => {
    const report = await runProbe(
      { ...INPUT, subdirectory: "" },
      deps((args) =>
        commandOf(args) === "ls"
          ? { output: STATUS_NAMED_LISTING }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "share_open").status).toBe("ok");
    expect(checkById(report, "subdirectory").summary).toContain("2 file(s)");
    expect(overallOf(report)).toBe("ok");
  });

  test("a refused listing keeps its entries out of the human verdict", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls" && args.includes("-D")
          ? {
              code: 1,
              output: `${STATUS_NAMED_LISTING}NT_STATUS_ACCESS_DENIED listing \\dropbox\\*`,
            }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "subdirectory");
    expect(check.status).toBe("fail");
    expect(check.summary).toBe("NT_STATUS_ACCESS_DENIED");
    const rendered = verdictLines(report).join("\n");
    expect(rendered).toContain("listing \\dropbox\\*");
    expect(rendered).not.toContain("secret-client-list");
    expect(rendered).not.toContain("NT_STATUS_ACCESS_DENIED.csv");
  });

  test("a filename shaped like the free-space line does not set the figure", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args) === "ls"
          ? { output: SPACE_NAMED_LISTING }
          : healthyReply(args),
      ),
    );
    const check = checkById(report, "free_space");
    expect(check.status).toBe("warn");
    expect(check.summary).toBe("the share reports no free space.");
  });

  test("no marker requested leaves nothing behind and skips the check", async () => {
    const probeDeps = deps(healthyReply);
    const report = await runProbe({ ...INPUT, marker: "" }, probeDeps);
    expect(checkById(report, "marker").status).toBe("skipped");
    const lines = verdictLines(report);
    expect(lines).toContain("OK: deleted it.");
    expect(lines.join("\n")).not.toMatch(/SKIP|marker|cross-check/);
    for (const call of probeDeps.calls)
      expect(commandOf(call.args) ?? "").not.toContain("alcove-check.txt");
  });

  test("a marker named with no token prints the row and says both are needed", async () => {
    const report = await runProbe({ ...INPUT, token: "" }, deps(healthyReply));
    expect(verdictLines(report)).toContain(
      "SKIP: no cross-check file was left behind.",
    );
    expect(checkById(report, "marker").meaning).toBe(
      "SMB_MARKER is set and SMB_TOKEN is not, and the file needs both.",
    );
  });

  test("a run that stops early names each later check, the marker only where one was asked for", async () => {
    const stopsAtRename = (args: string[]) =>
      commandOf(args)?.startsWith("rename ") === true
        ? { code: 1, output: "NT_STATUS_ACCESS_DENIED renaming files" }
        : healthyReply(args);
    const skippedLines = async (marker: string) =>
      verdictLines(
        await runProbe({ ...INPUT, marker }, deps(stopsAtRename)),
      ).filter((line) => /^(SKIP|MEANING: an earlier)/.test(line));
    const reason = "MEANING: an earlier check failed and stopped the run.";
    expect(await skippedLines("")).toEqual([
      "SKIP: deleting a file - not run.",
      reason,
    ]);
    expect(await skippedLines(INPUT.marker)).toEqual([
      "SKIP: deleting a file - not run.",
      "SKIP: leaving the cross-check file for `alcove doctor mount` - not run.",
      reason,
    ]);
  });

  test("a marker the share refuses is a skip, not a failure", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args)?.startsWith("put alcove-check") === true
          ? { code: 1, output: "NT_STATUS_ACCESS_DENIED" }
          : healthyReply(args),
      ),
    );
    expect(checkById(report, "marker").status).toBe("skipped");
    expect(overallOf(report)).toBe("ok");
  });
});

describe("a subfolder that is a DFS link stops the run before anything is written", () => {
  // Shaped after the checks' lines on a standalone DFS namespace path of a
  // Windows file server: every step passed with no status, because smbclient
  // followed the referral itself. The `showconnect` answer, the share the
  // link points at, is modeled rather than recorded.
  const NAMESPACE: SmbProbeInput = {
    ...INPUT,
    server: "alcove-winfs",
    share: "AlcoveDfs",
    subdirectory: "drop",
    domain: "",
  };
  const NAMESPACE_SHARE_LIST = [
    "\tSharename       Type      Comment",
    "\t---------       ----      -------",
    "\tAlcoveDfs       Disk",
    "\tAlcoveShare     Disk",
    "\tIPC$            IPC       Remote IPC",
    "",
  ].join("\n");
  const EMPTY_LINK_LISTING = [
    "  .                                   D        0  Mon Nov  3 21:40:00 2026",
    "  ..                                  D        0  Mon Nov  3 21:40:00 2026",
    "",
    "\t\t52428800 blocks of size 1048576. 48255 blocks available",
    "",
  ].join("\n");

  function namespaceReply(showconnect: string) {
    return (args: string[]): Partial<CommandResult> => {
      if (args.includes("--version")) return { output: "Version 4.21.4" };
      if (args.includes("-L")) return { output: NAMESPACE_SHARE_LIST };
      if (commandOf(args) === "ls") return { output: EMPTY_LINK_LISTING };
      if (commandOf(args) === "showconnect") return { output: showconnect };
      return { output: "" };
    };
  }

  test("fails the subdirectory check with the DFS-link finding, exit 78", async () => {
    const probeDeps = deps(namespaceReply("//alcove-winfs/AlcoveShare\n"));
    const report = await runProbe(NAMESPACE, probeDeps);

    expect(checkById(report, "authentication").status).toBe("ok");
    expect(checkById(report, "share_open").status).toBe("ok");
    const check = checkById(report, "subdirectory");
    expect(check.status).toBe("fail");
    expect(check.summary).toBe("this folder is a DFS link.");
    expect(check.action).toContain("'Reading the real path from Windows'");
    expect(DOCTOR_EXIT_CODE[overallOf(report)]).toBe(78);

    const rendered = verdictLines(report);
    expect(rendered).toContain("FAIL: this folder is a DFS link.");
    expect(rendered.join("\n")).not.toContain("ALL CHECKS PASSED");

    const showconnect = probeDeps.calls.find(
      (call) => commandOf(call.args) === "showconnect",
    );
    expect(showconnect?.args[showconnect.args.indexOf("-D") + 1]).toBe("drop");
    const commands = probeDeps.calls.map((call) => commandOf(call.args));
    for (const command of commands)
      expect(command ?? "").not.toMatch(/^(put|rename|del) /);
    expect(checkById(report, "write").status).toBe("skipped");
    expect(checkById(report, "marker").status).toBe("skipped");
  });

  test("the configured server and share, in any case, are not a DFS link", async () => {
    const report = await runProbe(
      NAMESPACE,
      deps(namespaceReply("//ALCOVE-WINFS/alcovedfs\n")),
    );
    expect(checkById(report, "subdirectory").status).toBe("ok");
    expect(overallOf(report)).toBe("ok");
  });

  test("a showconnect answer that names no share decides nothing", async () => {
    for (const output of ["", "showconnect: command not found\n"]) {
      const report = await runProbe(NAMESPACE, deps(namespaceReply(output)));
      expect(checkById(report, "subdirectory").status).toBe("ok");
      expect(overallOf(report)).toBe("ok");
    }
  });

  test("a server that refuses the link outright gives the same finding", async () => {
    const report = await runProbe(
      NAMESPACE,
      deps((args) =>
        commandOf(args) === "ls" && args.includes("-D")
          ? { code: 1, output: "cd \\drop\\: NT_STATUS_PATH_NOT_COVERED" }
          : namespaceReply("")(args),
      ),
    );
    const check = checkById(report, "subdirectory");
    expect(check.status).toBe("fail");
    expect(check.summary).toBe("NT_STATUS_PATH_NOT_COVERED");
    expect(check.meaning).toContain("DFS link");
    expect(check.action).toContain(
      "See 'Reading the real path from Windows' on the troubleshooting " +
        `page, ${TROUBLESHOOTING_URL}`,
    );
  });

  test("the share root is not asked which share it is", async () => {
    const probeDeps = deps(healthyReply);
    await runProbe({ ...INPUT, subdirectory: "" }, probeDeps);
    expect(probeDeps.calls.map((call) => commandOf(call.args))).not.toContain(
      "showconnect",
    );
  });
});

describe("smbclient output parsing", () => {
  test("servedFrom reads the first-column //server/share line, or nothing", () => {
    expect(servedFrom("//alcove-winfs/AlcoveShare\n")).toEqual({
      server: "alcove-winfs",
      share: "AlcoveShare",
    });
    expect(servedFrom("//fs-04/Alcove Share$ \n")).toEqual({
      server: "fs-04",
      share: "Alcove Share$",
    });
    expect(servedFrom("  //alcove-winfs/AlcoveShare\n")).toBeUndefined();
    expect(servedFrom("//alcove-winfs/AlcoveShare/drop\n")).toBeUndefined();
    expect(
      servedFrom("showconnect \\drop\\: NT_STATUS_IO_TIMEOUT"),
    ).toBeUndefined();
  });

  test("statusOf ignores NT_STATUS_OK and takes the first real status", () => {
    expect(statusOf("NT_STATUS_OK\nNT_STATUS_ACCESS_DENIED")).toBe(
      "NT_STATUS_ACCESS_DENIED",
    );
    expect(statusOf("Domain=[X] OS=[Y]")).toBeUndefined();
  });

  test("transportFailed needs both a nonzero exit and no status", () => {
    const base = { output: "", timedOut: false };
    expect(transportFailed({ ...base, code: 0 })).toBe(false);
    expect(transportFailed({ ...base, code: 1 })).toBe(true);
    expect(
      transportFailed({ ...base, code: 1, output: "NT_STATUS_ACCESS_DENIED" }),
    ).toBe(false);
    expect(
      transportFailed({ ...base, code: 0, output: "NT_STATUS_ACCESS_DENIED" }),
    ).toBe(false);
  });

  test("freeMegabytes reads the block report, or nothing", () => {
    expect(
      freeMegabytes(
        "\t\t10485760 blocks of size 1024. 5242880 blocks available",
      ),
    ).toBe(5120);
    expect(freeMegabytes("no space line here")).toBeUndefined();
  });

  test("statusOf does not read a status out of a listing entry", () => {
    expect(statusOf(STATUS_NAMED_LISTING)).toBeUndefined();
    expect(
      statusOf(`${STATUS_NAMED_LISTING}\nNT_STATUS_IO_TIMEOUT listing \\*`),
    ).toBe("NT_STATUS_IO_TIMEOUT");
  });

  test("freeMegabytes reads the trailer line, not a filename shaped like it", () => {
    expect(freeMegabytes(SPACE_NAMED_LISTING)).toBe(0);
    expect(
      freeMegabytes(
        "  1 blocks of size 1048576. 999999 blocks available   A  0  Mon Jan  1 00:00:00 2024",
      ),
    ).toBeUndefined();
  });

  test("countEntries excludes the dot entries", () => {
    expect(countEntries(DIRECTORY_LISTING)).toBe(1);
    expect(countEntries("")).toBe(0);
  });
});

describe("every skipped record explains itself", () => {
  test("padded, inapplicable, and incomplete skips all have a meaning", async () => {
    const reports = [
      await runProbe(
        INPUT,
        deps((args) =>
          args.includes("--version")
            ? { code: null, output: "", spawnErrorCode: "ENOENT" }
            : healthyReply(args),
        ),
      ),
      await runProbe({ ...INPUT, marker: "" }, deps(healthyReply)),
      await runProbe(
        INPUT,
        deps((args) =>
          commandOf(args) === "put alcove-check.txt alcove-check.txt"
            ? { code: 1, output: "NT_STATUS_ACCESS_DENIED putting file" }
            : healthyReply(args),
        ),
      ),
    ];
    let skips = 0;
    for (const report of reports)
      for (const check of report.checks)
        if (check.status === "skipped") {
          skips += 1;
          expect(check.meaning).toBeDefined();
        }
    expect(skips).toBeGreaterThan(0);
  });

  test("a check a failure stopped the run before names itself", async () => {
    const report = await runProbe(
      INPUT,
      deps((args) =>
        commandOf(args)?.startsWith("rename ") === true
          ? { code: 1, output: "NT_STATUS_ACCESS_DENIED renaming files" }
          : healthyReply(args),
      ),
    );
    const padded = report.checks.filter(
      (check) =>
        check.status === "skipped" && check.summary.endsWith("not run."),
    );
    expect(padded.map((check) => check.id)).toEqual(["delete", "marker"]);
    // A summary of its own per check, so the run reports what the failure
    // cost rather than one sentence repeated.
    expect(new Set(padded.map((check) => check.summary)).size).toBe(
      padded.length,
    );
    expect(checkById(report, "delete").summary).toContain("deleting a file");
    expect(new Set(padded.map((check) => check.meaning)).size).toBe(1);
  });
});

describe("local cleanup does not depend on the remote", () => {
  test("a runner that dies during del still loses the work directory", async () => {
    // The staged delete is refused so a probe file is left, and the throw is
    // pinned to this run's own mask rather than the stale-file sweep: the
    // finally's delete must actually run for this test to measure its guard.
    let authDir: string | undefined;
    const probeDeps = deps((args) => {
      const authPath = authPathOf(args);
      if (authPath !== undefined) authDir = path.dirname(authPath);
      const command = commandOf(args) ?? "";
      if (command === "del alcove-probe-abc123.tmp.renamed")
        return { code: 1, output: "NT_STATUS_ACCESS_DENIED deleting" };
      if (command === "del alcove-probe-abc123.tmp*")
        throw new Error("runner died");
      return healthyReply(args);
    });
    await expect(runProbe(INPUT, probeDeps)).rejects.toThrow("runner died");
    expect(authDir).toBeDefined();
    expect(fs.existsSync(authDir as string)).toBe(false);
  });

  test("signal cleanup is registered for the run and removed after", async () => {
    const before = process.listenerCount("SIGINT");
    const beforeTerm = process.listenerCount("SIGTERM");
    let during = -1;
    const probeDeps = deps((args) => {
      during = process.listenerCount("SIGINT");
      return healthyReply(args);
    });
    await runProbe(INPUT, probeDeps);
    expect(during).toBe(before + 1);
    expect(process.listenerCount("SIGINT")).toBe(before);
    expect(process.listenerCount("SIGTERM")).toBe(beforeTerm);
  });
});

describe("a local fault is raised rather than reported as a verdict", () => {
  // The doctor handler maps the raised error to exit 69, pinned in
  // exitBoundaryMapping.test.ts.
  test("a work directory that cannot be created stops the run with no report", async () => {
    const before = process.listenerCount("SIGINT");
    const mkdtemp = vi.spyOn(fs, "mkdtempSync").mockImplementation(() => {
      throw Object.assign(new Error("no temporary directory"), {
        code: "ENOENT",
      });
    });
    try {
      const probeDeps = deps(healthyReply);
      await expect(runProbe(INPUT, probeDeps)).rejects.toThrow(
        "no temporary directory",
      );
      expect(probeDeps.calls.map((call) => call.args)).toEqual([["--version"]]);
      expect(process.listenerCount("SIGINT")).toBe(before);
    } finally {
      mkdtemp.mockRestore();
    }
  });
});

describe("an interrupt sweeps the share before it re-raises", () => {
  const RESULT: CommandResult = { code: 0, output: "", timedOut: false };

  /**
   * The listeners registered since `before` was taken. The probe registers
   * each of its listeners for both signals, so reading one list finds them.
   */
  function addedListeners(
    before: Set<unknown>,
  ): ((signal: NodeJS.Signals) => void)[] {
    return (
      process.listeners("SIGINT") as ((signal: NodeJS.Signals) => void)[]
    ).filter((l) => !before.has(l));
  }

  /**
   * A runner answering like a healthy share whose share list, subdirectory
   * listing, and put of the probe file each settle on the next turn after
   * `during` runs, so a signal delivered there arrives while that command is
   * still in flight; the delete of the probe files settles a turn late as well.
   * Each landing records whether the credentials file was still there when the
   * command finished, and a stop request records `stop <command>`.
   */
  function interruptingRunner(
    events: string[],
    during: {
      list?: () => void;
      subdirectory?: () => void;
      put?: () => void;
    },
  ): { runner: CommandRunner; authDir: () => string | undefined } {
    let authDir: string | undefined;
    const settleAfter = (
      hook: (() => void) | undefined,
      landed: string,
      args: string[],
    ): Promise<CommandResult> =>
      new Promise((resolve) =>
        setImmediate(() => {
          hook?.();
          setImmediate(() => {
            events.push(landed);
            const authPath = authPathOf(args);
            if (authPath !== undefined && fs.existsSync(authPath))
              events.push(`${landed} with credentials`);
            resolve({ ...RESULT, ...healthyReply(args) });
          });
        }),
      );
    return {
      authDir: () => authDir,
      runner: {
        run(_file, args, options): Promise<CommandResult> {
          const authPath = authPathOf(args);
          if (authPath !== undefined) authDir = path.dirname(authPath);
          const command = args.includes("-L")
            ? "list"
            : (commandOf(args) ?? "");
          events.push(command);
          options.signal?.addEventListener("abort", () =>
            events.push(`stop ${command}`),
          );
          if (command === "list")
            return settleAfter(during.list, "list landed", args);
          if (command === "ls" && args.includes("-D"))
            return settleAfter(
              during.subdirectory,
              "subdirectory landed",
              args,
            );
          if (command === "put alcove-probe-abc123.tmp alcove-probe-abc123.tmp")
            return settleAfter(during.put, "put landed", args);
          if (command === "del alcove-probe-abc123.tmp*")
            return settleAfter(undefined, "del landed", args);
          return Promise.resolve({ ...RESULT, ...healthyReply(args) });
        },
      },
    };
  }

  test.each([
    ["the share list", "list", "list", "list landed"],
    ["the subdirectory listing", "subdirectory", "ls", "subdirectory landed"],
  ] as const)(
    "an interrupt during %s stops it and removes the credentials file once it ends",
    async (_name, stage, command, landed) => {
      const before = new Set<unknown>(process.listeners("SIGINT"));
      const events: string[] = [];
      const kill = vi
        .spyOn(process, "kill")
        .mockImplementation((_pid, signal) => {
          events.push(`kill ${String(signal)}`);
          return true;
        });
      try {
        const { runner, authDir } = interruptingRunner(events, {
          [stage]: () => {
            for (const listener of addedListeners(before)) listener("SIGINT");
          },
        });
        await expect(
          runProbe(INPUT, deps(healthyReply, { runner })),
        ).rejects.toThrow("interrupted");
        await vi.waitFor(() => expect(events).toContain("kill SIGINT"));

        expect(events).toContain(`${landed} with credentials`);
        const stop = events.indexOf(`stop ${command}`);
        expect(stop).toBeGreaterThan(-1);
        expect(stop).toBeLessThan(events.indexOf(landed));
        expect(events.indexOf("kill SIGINT")).toBeGreaterThan(
          events.indexOf(landed),
        );
        expect(events.some((event) => event.startsWith("put "))).toBe(false);
        expect(fs.existsSync(authDir() as string)).toBe(false);
        expect(addedListeners(before)).toEqual([]);
      } finally {
        kill.mockRestore();
      }
    },
  );

  test("an interrupt during the put stops it and deletes the probe files once it ends", async () => {
    const before = new Set<unknown>(process.listeners("SIGINT"));
    const beforeTerm = process.listenerCount("SIGTERM");
    const events: string[] = [];
    const kill = vi
      .spyOn(process, "kill")
      .mockImplementation((_pid, signal) => {
        events.push(`kill ${String(signal)}`);
        return true;
      });
    try {
      const { runner, authDir } = interruptingRunner(events, {
        put: () => {
          for (const listener of addedListeners(before)) listener("SIGINT");
        },
      });
      await expect(
        runProbe(INPUT, deps(healthyReply, { runner })),
      ).rejects.toThrow("interrupted");
      await vi.waitFor(() => expect(events).toContain("kill SIGINT"));

      const put = "put alcove-probe-abc123.tmp alcove-probe-abc123.tmp";
      const stopPut = events.indexOf(`stop ${put}`);
      expect(stopPut).toBeGreaterThan(-1);
      expect(stopPut).toBeLessThan(events.indexOf("put landed"));
      const del = events.indexOf("del alcove-probe-abc123.tmp*");
      expect(del).toBeGreaterThan(events.indexOf("put landed"));
      expect(
        events.filter((event) => event.startsWith("del alcove-probe-abc123")),
      ).toHaveLength(1);
      expect(events.indexOf("kill SIGINT")).toBeGreaterThan(
        events.indexOf("del landed"),
      );
      expect(events.some((event) => event.startsWith("rename "))).toBe(false);
      expect(fs.existsSync(authDir() as string)).toBe(false);
      expect(addedListeners(before)).toEqual([]);
      expect(process.listenerCount("SIGTERM")).toBe(beforeTerm);
    } finally {
      kill.mockRestore();
    }
  });
});

describe("the cleanup after an interrupt is bounded", () => {
  const ANNOUNCEMENT = `cleaning up, up to ${INTERRUPT_CLEANUP_BOUND_MS / 1000} s; press Ctrl-C again to skip`;

  test("stopping the command in flight and the delete fit inside the bound", () => {
    // Each stop may take its SIGTERM grace before the SIGKILL lands.
    expect(
      KILL_GRACE_MS + INTERRUPT_DELETE_TIMEOUT_MS + KILL_GRACE_MS,
    ).toBeLessThan(INTERRUPT_CLEANUP_BOUND_MS);
  });

  interface HeldCall {
    command: string;
    timeoutMs: number;
    signal: AbortSignal | undefined;
  }

  /**
   * Run the probe with a runner that answers like a healthy share until
   * `holds(command)`, then delivers SIGINT to the probe's own listener while
   * that command is in flight. It never answers that command or any after it,
   * except that `answersStop` ends a held command once it is told to stop.
   * Resolves once `waitFor` names a held command, with every held call and
   * what was announced.
   */
  async function interruptAndHold(options: {
    holds: (command: string) => boolean;
    answersStop: boolean;
    waitFor: (command: string) => boolean;
  }): Promise<{ held: HeldCall[]; announced: string[]; authDir: string }> {
    const before = new Set<unknown>(process.listeners("SIGINT"));
    const held: HeldCall[] = [];
    const announced: string[] = [];
    let authDir: string | undefined;
    let signalled = false;
    let markReached = (): void => undefined;
    const reached = new Promise<void>((resolve) => {
      markReached = resolve;
    });
    const runner: CommandRunner = {
      run(_file, args, runOptions): Promise<CommandResult> {
        const authPath = authPathOf(args);
        if (authPath !== undefined) authDir = path.dirname(authPath);
        const command = args.includes("-L") ? "list" : (commandOf(args) ?? "");
        if (!signalled && !options.holds(command))
          return Promise.resolve({
            code: 0,
            output: "",
            timedOut: false,
            ...healthyReply(args),
          });
        held.push({
          command,
          timeoutMs: runOptions.timeoutMs,
          signal: runOptions.signal,
        });
        if (!signalled) {
          signalled = true;
          queueMicrotask(() => {
            for (const listener of process.listeners("SIGINT"))
              if (!before.has(listener))
                (listener as (signal: NodeJS.Signals) => void)("SIGINT");
            if (options.waitFor(command)) markReached();
          });
        } else if (options.waitFor(command)) markReached();
        return new Promise((resolve) => {
          if (options.answersStop)
            runOptions.signal?.addEventListener("abort", () =>
              resolve({ code: null, output: "", timedOut: false }),
            );
        });
      },
    };
    void runProbe(
      INPUT,
      deps(healthyReply, {
        runner,
        announce: (line) => announced.push(line),
      }),
    ).catch(() => undefined);
    await reached;
    return { held, announced, authDir: authDir as string };
  }

  test("a command that never ends cannot hold the re-raise past the bound", async () => {
    const listenersBefore = process.listenerCount("SIGINT");
    const termListenersBefore = process.listenerCount("SIGTERM");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    try {
      const { held, announced, authDir } = await interruptAndHold({
        holds: (command) => command === "list",
        answersStop: false,
        waitFor: (command) => command === "list",
      });
      expect(announced).toEqual([ANNOUNCEMENT]);
      expect(held[0]?.signal?.aborted).toBe(true);
      expect(fs.existsSync(authDir)).toBe(true);

      await vi.advanceTimersByTimeAsync(INTERRUPT_CLEANUP_BOUND_MS - 1);
      expect(kill).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, "SIGINT");
      expect(fs.existsSync(authDir)).toBe(false);
      expect(process.listenerCount("SIGINT")).toBe(listenersBefore);
      expect(process.listenerCount("SIGTERM")).toBe(termListenersBefore);
    } finally {
      kill.mockRestore();
      vi.useRealTimers();
    }
  });

  test("the probe files go in one masked delete, itself held to the bound", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    try {
      const { held, authDir } = await interruptAndHold({
        holds: (command) => command.startsWith("put alcove-probe-"),
        answersStop: true,
        waitFor: (command) => command.startsWith("del "),
      });
      expect(held.map((call) => call.command)).toEqual([
        "put alcove-probe-abc123.tmp alcove-probe-abc123.tmp",
        "del alcove-probe-abc123.tmp*",
      ]);
      const del = held[1] as HeldCall;
      expect(del.timeoutMs).toBe(INTERRUPT_DELETE_TIMEOUT_MS);
      expect(del.signal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(INTERRUPT_CLEANUP_BOUND_MS);
      expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, "SIGINT");
      expect(del.signal?.aborted).toBe(true);
      expect(fs.existsSync(authDir)).toBe(false);
    } finally {
      kill.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("a failing listing keeps the operator's filenames out of the output", () => {
  // A listing the wait cut short: entries streamed before the kill, the last
  // one partial, and no free-space trailer.
  const TRUNCATED_LISTING = [
    "  .                                   D        0  Mon Jan  1 00:00:00 2024",
    "  ..                                  D        0  Mon Jan  1 00:00:00 2024",
    "  secret-client-list.csv              A      100  Mon Jan  1 00:00:00 2024",
    "  q3-payroll-na",
  ].join("\n");

  function timedOutListing(output: string) {
    return deps((args) =>
      commandOf(args) === "ls" && args.includes("-D")
        ? { code: null, output, timedOut: true }
        : healthyReply(args),
    );
  }

  test("a timed-out subdirectory listing prints no entry in the human verdict", async () => {
    const report = await runProbe(INPUT, timedOutListing(TRUNCATED_LISTING));
    const check = checkById(report, "subdirectory");
    expect(check.status).toBe("fail");
    expect(check.summary).toContain("stopped responding");
    const rendered = verdictLines(report).join("\n");
    expect(rendered).not.toContain("secret-client-list");
    expect(rendered).not.toContain("q3-payroll");
  });

  test("the JSON verdict is the same as for a listing that printed nothing", async () => {
    const withEntries = await runProbe(
      INPUT,
      timedOutListing(TRUNCATED_LISTING),
    );
    const empty = await runProbe(INPUT, timedOutListing(""));
    expect(verdictJson(withEntries)).toBe(verdictJson(empty));
  });

  test("an entry whose name starts with a space is dropped from the excerpt and counted", () => {
    const excerpt = withoutListingEntries(LEADING_SPACE_LISTING);
    expect(excerpt).not.toContain("secret-client-list");
    expect(excerpt).not.toContain("q3-payroll");
    expect(excerpt).toContain("blocks available");
    expect(countEntries(LEADING_SPACE_LISTING)).toBe(3);
    expect(freeMegabytes(LEADING_SPACE_LISTING)).toBe(5120);
  });

  test("smbclient's own lines stay in the excerpt", () => {
    expect(
      withoutListingEntries(
        `${TRUNCATED_LISTING}\nNT_STATUS_IO_TIMEOUT listing \\dropbox\\*`,
      ),
    ).toBe("NT_STATUS_IO_TIMEOUT listing \\dropbox\\*");
  });
});
