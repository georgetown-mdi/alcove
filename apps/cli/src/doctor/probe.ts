import { randomBytes } from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  stripExtendedAcls,
  writeFileOwnerOnly,
} from "@alcove/party-files/fileUtils";
import { defaultSigningFolder } from "@alcove/cli-contract/signing-identity-location";
import { shellWord } from "@alcove/party-files/commandLine";

import {
  NATIVE_FILE_SERVER_DOC_URL,
  windowsTroubleshootingSection,
} from "../docLinks";
import { MAX_DIRECTORY_ENTRIES } from "../connection/listingGuard";
import { writeStderrLine } from "../util/exitGate";
import type { CommandResult, CommandRunner } from "./runner";
import { nodeCommandRunner } from "./runner";
import type { SmbProbeInput } from "./smbEnvironment";
import type { DoctorCheckRecord, DoctorReport } from "./verdict";
import {
  fail,
  ok,
  padSkipped,
  skipped,
  warn,
  withMarkerAsAskedFor,
} from "./verdict";

// The userspace half of the file-drop checks: what the exchange needs, asked of
// the server over TCP with smbclient, with nothing mounted. `doctor mount` is
// the other half, against the same folder as the kernel sees it once mounted.
// See docs/CLI.md, "Checking a network shared folder".

/** Ceiling on one smbclient invocation. */
const SMBCLIENT_TIMEOUT_MS = 30_000;

/**
 * Ceiling on the cleanup after an interrupt: from the signal to its re-raise.
 * It sits inside Docker's default 10 s stop window, and a supervisor allowing
 * less SIGKILLs the run before its credentials file is removed.
 * @internal exported for testing
 */
export const INTERRUPT_CLEANUP_BOUND_MS = 8_000;

/**
 * Ceiling on the probe-file delete issued after an interrupt. With the stop of
 * the command in flight and the kill grace behind each, it fits the cleanup
 * bound.
 * @internal exported for testing
 */
export const INTERRUPT_DELETE_TIMEOUT_MS = 3_000;

/** Ceiling on the port-445 reachability probe. */
const TCP_PROBE_TIMEOUT_MS = 8_000;

/** The SMB port a file-drop exchange runs over. */
const SMB_PORT = 445;

/** Free space below which the share earns a warning, in MB. */
const LOW_FREE_SPACE_MB = 100;

/**
 * The checks `doctor probe` reports, in order. The list is fixed: a check that
 * did not run is reported as `skipped` rather than omitted, so a consumer can
 * index the verdict by id without discovering which checks a given run happened
 * to reach.
 */
export const PROBE_CHECK_IDS = [
  "name_resolution",
  "tcp_445",
  "smbclient_available",
  "authentication",
  "share_open",
  "subdirectory",
  "free_space",
  "write",
  "rename",
  "delete",
  "marker",
] as const;

/**
 * What each check asks, in the words a check that did not run names itself by.
 * A run that stopped early costs the operator the checks below the failure, and
 * the report says which they were rather than repeating one sentence per id.
 */
const PROBE_CHECK_NAMES: Record<(typeof PROBE_CHECK_IDS)[number], string> = {
  name_resolution: "finding the server by name",
  tcp_445: "reaching the server on port 445",
  smbclient_available: "finding smbclient where these checks are running",
  authentication: "signing in to the server",
  share_open: "opening the share",
  subdirectory: "opening the folder inside the share",
  free_space: "reading the free space on the share",
  write: "creating a file",
  rename: "renaming a file",
  delete: "deleting a file",
  marker: "leaving the cross-check file for `alcove doctor mount`",
};

/** The external effects the probe performs, injectable for unit tests. */
export interface ProbeDeps {
  runner: CommandRunner;
  /** Resolve `host` to an address, or `undefined` when it does not resolve. */
  lookupHost: (host: string) => Promise<string | undefined>;
  /** Whether a TCP connection to `host:port` completes within `timeoutMs`. */
  connectTcp: (
    host: string,
    port: number,
    timeoutMs: number,
  ) => Promise<boolean>;
  /** Write one line to stderr before the process may end on a signal. */
  announce: (line: string) => void;
}

/** The real effects. */
export const REAL_PROBE_DEPS: ProbeDeps = {
  runner: nodeCommandRunner,
  lookupHost: async (host) => {
    try {
      return (await dns.lookup(host)).address;
    } catch {
      return undefined;
    }
  },
  connectTcp: (host, port, timeoutMs) =>
    new Promise<boolean>((resolve) => {
      const socket = net.connect({ host, port });
      const settle = (reachable: boolean): void => {
        socket.destroy();
        resolve(reachable);
      };
      socket.setTimeout(timeoutMs);
      socket.once("connect", () => settle(true));
      socket.once("timeout", () => settle(false));
      socket.once("error", () => settle(false));
    }),
  announce: writeStderrLine,
};

const IPV4_LITERAL = /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/;

/**
 * The NT_STATUS token smbclient reported, if any. `NT_STATUS_OK` appears in
 * ordinary successful output and is not one. Only smbclient's own messages,
 * which start at the first column, are read: an indented line is a listing
 * entry, a share-list row, or the free-space line, and a filename or comment in
 * one is text the server supplied.
 * @internal exported for testing
 */
export function statusOf(output: string): string | undefined {
  for (const line of output.split("\n")) {
    if (!/^\S/.test(line)) continue;
    const status = (line.match(/NT_STATUS_[A-Z_]+/g) ?? []).find(
      (token) => token !== "NT_STATUS_OK",
    );
    if (status !== undefined) return status;
  }
  return undefined;
}

/**
 * Whether a command died without the server having supplied a verdict. An empty
 * status never means success: a transport that dies before the server answers
 * -- a swallowed session, a server wedged mid-negotiation -- has no NT_STATUS
 * token, so scraping alone would read it as success. The exit status is the
 * other evidence the command ran, so both are consulted.
 * @internal exported for testing
 */
export function transportFailed(result: CommandResult): boolean {
  if (result.code === 0) return false;
  return statusOf(result.output) === undefined;
}

/**
 * Free megabytes as reported in an smbclient listing, or `undefined` when the
 * server reported none. Read from the last whole line of the tab-indented shape
 * smbclient prints after the entries, never from a substring: a listing entry
 * is indented with spaces, and a filename can hold the same words.
 * @internal exported for testing
 */
export function freeMegabytes(listing: string): number | undefined {
  const figures = listing
    .split("\n")
    .map((line) =>
      /^\t+\d+ blocks of size (\d+)\. (\d+) blocks available$/.exec(line),
    )
    .filter((match) => match !== null);
  const match = figures.at(-1);
  if (match === undefined) return undefined;
  return Math.floor((Number(match[1]) * Number(match[2])) / 1_048_576);
}

/**
 * Whether a line of smbclient output is a directory-listing entry. smbclient
 * indents every entry by two spaces, a name that starts with a space included,
 * tab-indents its free-space line, and starts its own messages at the first
 * column.
 */
function isListingEntry(line: string): boolean {
  return /^ {2}.*\S/.test(line);
}

/**
 * smbclient output with the directory-listing entries removed, for the excerpt
 * a failing check keeps: the entries are the operator's own filenames, and a
 * listing cut short by a timeout still has them.
 * @internal exported for testing
 */
export function withoutListingEntries(output: string): string {
  return output
    .split("\n")
    .filter((line) => !isListingEntry(line))
    .join("\n");
}

/**
 * Entries in a listing, excluding `.` and `..`. A count by design, not the
 * listing: these are the operator's own filenames on their own share, and the
 * runbook asks them to send this output on to whoever is helping them, who is
 * not a party to their exchange.
 * @internal exported for testing
 */
export function countEntries(listing: string): number {
  return listing
    .split("\n")
    .filter(isListingEntry)
    .map((line) => line.slice(2).split(/\s+/)[0])
    .filter((name) => name !== "." && name !== "..").length;
}

/**
 * The subdirectory check over the folder the exchange will run in, which fails
 * a folder already holding more entries than the transport will list. A
 * listing the output cap cut short of that bound leaves the count unknown
 * rather than over it: lines longer than the cap allows for fill it with fewer
 * entries.
 */
function entryCountCheck(
  where: string,
  listing: CommandResult,
): DoctorCheckRecord {
  const entries = countEntries(listing.output);
  const cut = listing.truncated === true;
  const summary = `${where} ${cut ? "at least " : ""}${entries} file(s) in it.`;
  if (entries > MAX_DIRECTORY_ENTRIES)
    return fail(
      "subdirectory",
      summary,
      `Alcove will not read a shared folder holding more than ` +
        `${MAX_DIRECTORY_ENTRIES} entries, so an exchange here will ` +
        "fail however the permissions come out.",
      "use a folder dedicated to the exchange.",
    );
  if (cut)
    return warn(
      "subdirectory",
      summary,
      "the folder's listing was too long to capture in full, so how many " +
        "entries it holds was not established. Alcove will not read a " +
        `shared folder holding more than ${MAX_DIRECTORY_ENTRIES} entries.`,
      `confirm the folder holds no more than ${MAX_DIRECTORY_ENTRIES} ` +
        "entries, or use a folder dedicated to the exchange.",
    );
  return ok("subdirectory", summary);
}

/**
 * The dialect arguments for one smbclient invocation. `-m` sets the MAXIMUM
 * protocol only; the client minimum stays where it is, so asking for NT1 with
 * `-m` alone is a contradiction the client rejects out of hand against every
 * server including one that speaks nothing else. The minimum has to move too,
 * and that option name takes spaces, not underscores.
 * @internal exported for testing
 */
export function dialectArgs(dialect: string): string[] {
  if (dialect === "") return [];
  return ["-m", dialect, `--option=client min protocol=${dialect}`];
}

/**
 * Arguments for one smbclient run against the share.
 *
 * The subdirectory is reached with `-D` rather than a `cd` command for the
 * reason the setup script gives: smbclient splits `-c` on semicolons even inside
 * a quoted argument, so a folder legitimately named "q3;final" would be reported
 * missing and a crafted one could append commands of its own.
 */
function shareArgs(
  input: SmbProbeInput,
  authFile: string,
  target: string,
  command: string,
): string[] {
  return [
    `//${input.server}/${input.share}`,
    "-A",
    authFile,
    ...dialectArgs(input.dialect),
    ...(target === "" ? [] : ["-D", target]),
    "-c",
    command,
  ];
}

/**
 * The share and exchange folder as the Windows path `alcove doctor mount`
 * takes, quoted for a Windows shell.
 */
function uncPath(input: SmbProbeInput): string {
  const folders = input.subdirectory.split(/[\\/]+/).filter((p) => p !== "");
  const path = `\\\\${[input.server, input.share, ...folders].join("\\")}`;
  return shellWord(path, "win32");
}

/** Arguments for the share-list run that answers the authentication question. */
function listArgs(input: SmbProbeInput, authFile: string): string[] {
  return [
    "-L",
    `//${input.server}`,
    "-A",
    authFile,
    ...dialectArgs(input.dialect),
  ];
}

/** The transport-failure record shared by every step that can hit one. */
function transportFailureCheck(
  id: string,
  server: string,
  result: CommandResult,
): DoctorCheckRecord {
  return fail(
    id,
    `the connection to ${server} stopped responding.`,
    result.timedOut
      ? "the server accepted the connection and then sent nothing back within " +
          "the time allowed. Nothing about your credentials or your folder has " +
          "been established either way."
      : "smbclient could not finish the request and the server gave no reason " +
          `for it (exit ${String(result.code)}). Nothing about your credentials ` +
          "or your folder has been established either way.",
    "a firewall or VPN that allows the connection and then drops the " +
      "traffic behaves exactly like this. See " +
      windowsTroubleshootingSection("The container cannot reach the server"),
    { detail: withoutListingEntries(result.output) },
  );
}

/** Classify an authentication refusal the server named. */
function authenticationCheck(
  status: string,
  result: CommandResult,
): DoctorCheckRecord {
  const detail = { detail: result.output };
  switch (status) {
    case "NT_STATUS_LOGON_FAILURE":
      return fail(
        "authentication",
        status,
        "the username, password, or domain is wrong. This is the one status " +
          "that really does mean bad credentials.",
        "if this is a domain account, give its domain: answer the Domain " +
          "prompt of the Windows setup script, Setup-AlcoveFileDrop.ps1, or " +
          "set SMB_DOMAIN if you are running this image yourself. Do not work " +
          "through passwords one at a time. Each run is one failed sign-in " +
          "against the account, and a handful of those locks it out. If the " +
          "folder opens in File Explorer WITHOUT ever asking for a password, " +
          "Windows is signing you in with Kerberos and there may be no " +
          "password that works here. See " +
          windowsTroubleshootingSection("The share never asks for a password"),
        detail,
      );
    case "NT_STATUS_ACCOUNT_LOCKED_OUT":
      return fail(
        "authentication",
        status,
        "the account is locked out, most likely from earlier failed attempts, " +
          "which may now be masking the original cause.",
        "stop retrying. Wait for the lockout to expire or ask IT to unlock, " +
          "then run this once.",
      );
    case "NT_STATUS_PASSWORD_EXPIRED":
    case "NT_STATUS_PASSWORD_MUST_CHANGE":
      return fail(
        "authentication",
        status,
        "the password is expired.",
        "change it in Windows, then run this again.",
      );
    case "NT_STATUS_ACCOUNT_DISABLED":
    case "NT_STATUS_ACCOUNT_EXPIRED":
    case "NT_STATUS_ACCOUNT_RESTRICTION":
    case "NT_STATUS_INVALID_LOGON_HOURS":
    case "NT_STATUS_INVALID_WORKSTATION":
    case "NT_STATUS_PASSWORD_RESTRICTION":
      return fail(
        "authentication",
        status,
        "the account itself is not permitted to sign in - disabled, expired, " +
          "restricted to certain hours, or restricted to certain machines. The " +
          "password is not the problem and neither are the rights on your folder.",
        "ask whoever issued the account to lift that restriction, or ask for a " +
          "service account instead. Without this, every later check would " +
          "report the same status and blame your folder for it. The service " +
          "account is item 1 of the request under " +
          windowsTroubleshootingSection("What to ask your IT department for"),
        detail,
      );
    case "NT_STATUS_NOT_SUPPORTED":
    case "NT_STATUS_LOGON_TYPE_NOT_GRANTED":
      return fail(
        "authentication",
        status,
        "the server rejected the authentication METHOD, not the credentials. " +
          "NTLM is probably disabled server-side, or this account is not " +
          "allowed to sign in over the network.",
        "see " +
          windowsTroubleshootingSection("The share never asks for a password"),
        detail,
      );
    default:
      // Anything else is not decided here. A server that authenticates fine can
      // still refuse the share list -- refusing IPC$ to ordinary accounts is
      // common and reports as ACCESS_DENIED -- and aborting on that sends the
      // operator to ask for rights they already have. Opening the share the
      // exchange will use is what actually decides it.
      return ok("authentication", "the credentials were accepted.", {
        meaning:
          `the server would not list its shares (${status}). That is common ` +
          "and is not a problem by itself. Many servers refuse the list to " +
          "ordinary accounts. Opening your share is the test that counts.",
      });
  }
}

/** Classify a refusal to open the share. */
function shareOpenCheck(
  input: SmbProbeInput,
  status: string,
  result: CommandResult,
): DoctorCheckRecord {
  const detail = { detail: withoutListingEntries(result.output) };
  switch (status) {
    case "NT_STATUS_BAD_NETWORK_NAME":
    case "NT_STATUS_OBJECT_NAME_NOT_FOUND":
      return fail(
        "share_open",
        status,
        `there is no share called '${input.share}' on this server.`,
        "the share is the FIRST path component only, not the whole folder " +
          "path: in \\\\server\\exchange\\dropbox the share is 'exchange' and " +
          "'dropbox' is the subfolder, which belongs in SMB_PATH.",
        detail,
      );
    case "NT_STATUS_PATH_NOT_COVERED":
      return fail(
        "share_open",
        status,
        "the server reports that this path is a DFS link. It " +
          "does not hold the data itself and expects the client to follow a " +
          "referral to whichever server does. A volume mounted on this path " +
          "cannot follow one.",
        "find the real server by hand and pass it directly: open the folder in " +
          "File Explorer, right-click, Properties, DFS tab, and read the " +
          "referral. See " +
          windowsTroubleshootingSection("Reading the real path from Windows"),
      );
    case "NT_STATUS_NOT_A_DIRECTORY":
      return fail(
        "share_open",
        status,
        `'${input.share}' names a file rather than a share or folder.`,
        "give the folder the exchange runs in, not a file inside it.",
      );
    default:
      if (input.subdirectory !== "")
        // The ordinary shape of an agency grant is rights to your own folder
        // and nothing above it. Listing the share root is not something Alcove
        // needs, so a refusal here decides nothing.
        return ok("share_open", "the share root would not list.", {
          meaning:
            `the share root would not list (${status}). That is usual when you ` +
            "have been granted rights to your own folder rather than to the " +
            "whole share, and it does not stop anything.",
        });
      return fail(
        "share_open",
        status,
        "the credentials were accepted and access to the share was then " +
          "refused. This is not a wrong password.",
        "the account probably lacks rights when connecting from a machine that " +
          "is not domain-joined, or the server requires Kerberos. See " +
          windowsTroubleshootingSection(
            "The password works but access is refused",
          ),
        detail,
      );
  }
}

/**
 * The server and share smbclient says it reached, from a `showconnect` run,
 * or `undefined` when no such line came back. smbclient follows a DFS
 * referral on its own, so a folder that is a DFS link opens without a status,
 * and this is where it says it ended up on another share.
 * @internal exported for testing
 */
export function servedFrom(
  output: string,
): { server: string; share: string } | undefined {
  for (const line of output.split("\n")) {
    const match = /^\/\/([^/\s]+)\/([^/]*[^/\s])\s*$/.exec(line);
    if (match !== null) return { server: match[1], share: match[2] };
  }
  return undefined;
}

const DFS_LINK_MEANING =
  "its files are on another share, and a volume mounted on this path " +
  "cannot reach them.";
const DFS_LINK_ACTION =
  "read the real path from the folder's Properties, DFS tab and " +
  "pass it as SMB_SERVER, SMB_SHARE, and SMB_PATH. See " +
  windowsTroubleshootingSection("Reading the real path from Windows");

/**
 * The subdirectory verdict when smbclient reached the folder on a server or
 * share other than the one configured, or `undefined` when it did not or did
 * not say.
 */
function dfsLinkCheck(
  input: SmbProbeInput,
  connection: CommandResult,
): DoctorCheckRecord | undefined {
  const reached = servedFrom(connection.output);
  if (reached === undefined) return undefined;
  const same = (a: string, b: string): boolean =>
    a.toLowerCase() === b.toLowerCase();
  if (same(reached.server, input.server) && same(reached.share, input.share))
    return undefined;
  return fail(
    "subdirectory",
    "this folder is a DFS link.",
    DFS_LINK_MEANING,
    DFS_LINK_ACTION,
  );
}

/** Classify a refusal to open the subdirectory. */
function subdirectoryCheck(
  input: SmbProbeInput,
  status: string,
  result: CommandResult,
): DoctorCheckRecord {
  const [meaning, action] =
    status === "NT_STATUS_OBJECT_NAME_NOT_FOUND" ||
    status === "NT_STATUS_OBJECT_PATH_NOT_FOUND"
      ? [
          "the share is fine but this subfolder does not exist.",
          "check the spelling, or create it in File Explorer first.",
        ]
      : status === "NT_STATUS_NOT_A_DIRECTORY"
        ? [
            `'${input.subdirectory}' names a file, not a folder.`,
            "give the folder the exchange runs in, not a file in it.",
          ]
        : status === "NT_STATUS_PATH_NOT_COVERED"
          ? [`this folder is a DFS link: ${DFS_LINK_MEANING}`, DFS_LINK_ACTION]
          : [
              "the subfolder exists but this account cannot open it.",
              "access to a share does not imply access to every folder in it. " +
                "Ask for rights on this folder specifically.",
            ];
  return fail("subdirectory", status, meaning, action, {
    detail: withoutListingEntries(result.output),
  });
}

/** Read the free-space verdict off whichever listing the run ended up with. */
function freeSpaceCheck(listing: CommandResult): DoctorCheckRecord {
  const freeMb = freeMegabytes(listing.output);
  if (freeMb === undefined && listing.truncated === true)
    return skipped("free_space", "the listing was too long to read in full.", {
      meaning:
        "the free-space figure comes after the last entry, and the listing " +
        "was cut before it, so nothing was established about it.",
    });
  if (freeMb === undefined)
    return skipped("free_space", "the server did not report free space.", {
      meaning:
        "the listing had no free-space figure, so nothing was " +
        "established about it.",
    });
  if (freeMb === 0)
    return warn(
      "free_space",
      "the share reports no free space.",
      "a tiny test file still fits in slack, so these checks can pass while " +
        "a real exchange fails partway through.",
      "ask for quota on this share before running an exchange.",
    );
  const summary = `${freeMb} MB free on this share.`;
  if (freeMb < LOW_FREE_SPACE_MB)
    return warn(
      "free_space",
      summary,
      "that is little enough that a large exchange could exhaust it.",
      "ask for more quota if your input files are large.",
    );
  return ok("free_space", summary);
}

/** The failure of the port check, in the container image or outside it. */
function unreachableCheck(server: string, inImage: boolean): DoctorCheckRecord {
  const summary = `cannot reach ${server}:${SMB_PORT}.`;
  if (!inImage)
    return fail(
      "tcp_445",
      summary,
      "a VPN that is not connected, a firewall, or a server that is off or " +
        "refuses this computer can each be the cause.",
      "check that the shared folder opens on this computer, in File Explorer " +
        `on Windows. See ${NATIVE_FILE_SERVER_DOC_URL}`,
    );
  return fail(
    "tcp_445",
    summary,
    "this machine may reach the network through address translation, as a " +
      "container runtime does, so to the file server it can look like a " +
      "different machine than Windows does. A VPN that routes only the " +
      "Windows side, a host firewall rule, or a server-side address " +
      "restriction blocks it while File Explorer keeps working.",
    "if you are on a VPN, that is the likely cause. See " +
      windowsTroubleshootingSection("The container cannot reach the server"),
  );
}

/**
 * Run the userspace SMB checks and report a verdict. Performs no mount and
 * changes nothing on the share except the probe files it creates and removes,
 * plus the marker it leaves behind for a later `doctor mount` to find.
 */
export async function runProbe(
  input: SmbProbeInput,
  deps: ProbeDeps = REAL_PROBE_DEPS,
): Promise<DoctorReport> {
  const checks: DoctorCheckRecord[] = [];
  const { inImage } = defaultSigningFolder();
  const finish = (): DoctorReport => ({
    mode: "probe",
    checks: withMarkerAsAskedFor(
      padSkipped(checks, PROBE_CHECK_IDS, PROBE_CHECK_NAMES),
      input.marker,
    ),
  });

  if (IPV4_LITERAL.test(input.server)) {
    checks.push(
      ok("name_resolution", `${input.server} is a literal IP address.`),
    );
  } else {
    const address = await deps.lookupHost(input.server);
    if (address === undefined) {
      checks.push(
        fail(
          "name_resolution",
          `cannot resolve '${input.server}'.`,
          inImage
            ? "this machine looks names up with its own resolver, which may " +
                "not use Windows' DNS suffix search list and has no NetBIOS " +
                "name resolution, so a short server name that works in File " +
                "Explorer can fail here."
            : "the server name may be wrong, or this computer may not be " +
                "connected to the VPN or DNS server that knows it.",
          inImage
            ? `on Windows, run Resolve-DnsName ${input.server} and use the ` +
                "full name or the address it prints. See " +
                windowsTroubleshootingSection(
                  "The container cannot find the server",
                )
            : `check that ${input.server} is the server's name, and connect ` +
                "to your VPN if the server needs it. See " +
                NATIVE_FILE_SERVER_DOC_URL,
        ),
      );
      return finish();
    }
    checks.push(ok("name_resolution", `resolved to ${address}.`));
  }

  if (!(await deps.connectTcp(input.server, SMB_PORT, TCP_PROBE_TIMEOUT_MS))) {
    checks.push(unreachableCheck(input.server, inImage));
    return finish();
  }
  checks.push(ok("tcp_445", `port ${SMB_PORT} is open.`));

  const version = await deps.runner.run("smbclient", ["--version"], {
    timeoutMs: SMBCLIENT_TIMEOUT_MS,
  });
  if (version.spawnErrorCode === "ENOENT") {
    // Distinguished from the verdict failures because it is not one: the checks
    // below could not run at all, so nothing has been established about the
    // credentials, the share, the folder, or write access.
    checks.push(
      fail(
        "smbclient_available",
        "smbclient is not available where these checks are running.",
        "these checks need the smbclient the Alcove image has, and it was " +
          "not found. Nothing has been established about the credentials, the " +
          "share, the folder, or write access; the name and reachability " +
          "checks above stand.",
        "if this is an older Alcove image, use a current release and run this " +
          "again. If you installed Alcove directly on this machine, run " +
          `\`alcove doctor mount ${uncPath(input)}\` instead.`,
        { blocksRun: true },
      ),
    );
    return finish();
  }
  checks.push(ok("smbclient_available", "smbclient is present."));

  // The credentials file is the delivery channel for the password: an argv value
  // is readable by every process on the machine, and an environment variable by
  // anything that can read /proc. Its write construction -- the 0600 mode, and
  // the macOS extended-ACL strip on both the file and its mkdtemp directory --
  // is specified in docs/spec/CREDENTIAL_STORAGE.md, "macOS extended-ACL strip".
  // A refused strip or write takes the whole run with it.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-doctor-"));
  const authFile = path.join(workDir, "auth");
  const lines = [
    `username=${input.username}`,
    `password=${input.password}`,
    ...(input.domain === "" ? [] : [`domain=${input.domain}`]),
  ];
  try {
    stripExtendedAcls(workDir, {
      symlinks: "do-not-follow",
      reportedPath: os.tmpdir(),
    });
    writeFileOwnerOnly(authFile, `${lines.join("\n")}\n`);
  } catch (err) {
    fs.rmSync(workDir, { recursive: true, force: true });
    throw err;
  }

  const removeWorkDir = (): void =>
    fs.rmSync(workDir, { recursive: true, force: true });

  // Covers both of this run's probe files; set while either may be on the share.
  let leftoverMask: string | undefined;
  let target = "";
  let interrupted = false;
  let inFlight: Promise<unknown> = Promise.resolve();
  // The first signal stops the command in flight; the cleanup bound or a
  // second signal stops the cleanup's own delete.
  const stopChecks = new AbortController();
  const stopCleanup = new AbortController();

  // Every smbclient invocation runs from the work directory so the local side of
  // a `put` is a bare filename: the local path would otherwise be interpolated
  // into the `-c` command string, where a space or a semicolon anywhere in the
  // temporary directory's path would split the command.
  const runSmbclient = (
    args: string[],
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<CommandResult> =>
    deps.runner.run("smbclient", args, { cwd: workDir, timeoutMs, signal });
  // Every call reading the credentials file outside the sweep goes through
  // here, so the sweep can wait for whichever one is running.
  const smbclient = (args: string[]): Promise<CommandResult> => {
    if (interrupted)
      return Promise.reject(new Error("the checks were interrupted."));
    const pending = runSmbclient(args, SMBCLIENT_TIMEOUT_MS, stopChecks.signal);
    inFlight = pending.catch(() => undefined);
    return pending;
  };
  const smb = (command: string): Promise<CommandResult> =>
    smbclient(shareArgs(input, authFile, target, command));

  // One share stage: records a transport failure, the stage's own reading of
  // a status the server named, or `okSummary` when it named none. Returns the
  // result to continue from, or `undefined` once the stage has stopped the
  // run. With no `okSummary`, a stage that named no status records nothing.
  const stage = async (
    id: string,
    command: Promise<CommandResult>,
    onStatus: (status: string, result: CommandResult) => DoctorCheckRecord,
    okSummary?: string,
  ): Promise<CommandResult | undefined> => {
    const result = await command;
    if (transportFailed(result)) {
      checks.push(transportFailureCheck(id, input.server, result));
      return undefined;
    }
    const status = statusOf(result.output);
    if (status === undefined) {
      if (okSummary !== undefined) checks.push(ok(id, okSummary));
      return result;
    }
    const check = onStatus(status, result);
    checks.push(check);
    return check.status === "fail" ? undefined : result;
  };

  // One sweep per run, shared by the ordinary exit and an interrupt. It waits
  // for the command in flight to end, and the credentials file the delete
  // needs is removed only once it is done.
  let swept: Promise<void> | undefined;
  const sweep = (deleteTimeoutMs: number): Promise<void> =>
    (swept ??= (async () => {
      try {
        await inFlight;
        if (leftoverMask !== undefined)
          await runSmbclient(
            shareArgs(input, authFile, target, `del ${leftoverMask}`),
            deleteTimeoutMs,
            stopCleanup.signal,
          );
      } finally {
        removeWorkDir();
      }
    })());

  const listen = (listener: (signal: NodeJS.Signals) => void): void => {
    process.on("SIGINT", listener);
    process.on("SIGTERM", listener);
  };
  const stopListening = (listener: (signal: NodeJS.Signals) => void): void => {
    process.removeListener("SIGINT", listener);
    process.removeListener("SIGTERM", listener);
  };

  // Ctrl-C is the likely operator response to the very hang this command
  // exists to diagnose, and a supervisor's stop is a SIGTERM with a SIGKILL
  // behind it. The share is swept and the signal re-raised within the bound,
  // so the exit still reports it; the bound or a second signal abandons the
  // sweep, and every way out removes the credentials file first.
  const onSignal = (signal: NodeJS.Signals): void => {
    interrupted = true;
    stopListening(onSignal);
    let ended = false;
    const end = (raised: NodeJS.Signals): void => {
      if (ended) return;
      ended = true;
      clearTimeout(deadline);
      stopListening(abandon);
      stopCleanup.abort();
      try {
        removeWorkDir();
      } finally {
        process.kill(process.pid, raised);
      }
    };
    const abandon = (again: NodeJS.Signals): void => end(again);
    const deadline = setTimeout(() => end(signal), INTERRUPT_CLEANUP_BOUND_MS);
    listen(abandon);
    deps.announce(
      `cleaning up, up to ${INTERRUPT_CLEANUP_BOUND_MS / 1000} s; ` +
        "press Ctrl-C again to skip",
    );
    stopChecks.abort();
    const reraise = (): void => end(signal);
    void sweep(INTERRUPT_DELETE_TIMEOUT_MS).then(reraise, reraise);
  };
  listen(onSignal);

  try {
    const list = await smbclient(listArgs(input, authFile));
    if (transportFailed(list)) {
      checks.push(transportFailureCheck("authentication", input.server, list));
      return finish();
    }
    // Ahead of the status classification on purpose: a server that dies
    // mid-negotiation and one that refuses the dialect both mention
    // negotiation, and only the second has an NT_STATUS token, so classifying
    // on the token rather than the word keeps a wedged server from being
    // reported as a dialect disagreement.
    if (/protocol negotiation/i.test(list.output)) {
      checks.push(
        fail(
          "authentication",
          "the client and the server could not agree on an SMB dialect.",
          "this is not an authentication problem. The dialect asked for is one " +
            "the server will not speak.",
          "run again with SMB_DIALECT unset to let them negotiate, or with " +
            "SMB_DIALECT=SMB3 if you were told to pin one.",
          { detail: list.output },
        ),
      );
      return finish();
    }
    const listStatus = statusOf(list.output);
    if (listStatus !== undefined) {
      const check = authenticationCheck(listStatus, list);
      checks.push(check);
      if (check.status === "fail") return finish();
    } else if (/Sharename/.test(list.output)) {
      // A derived fact rather than the list itself: this runs against an agency
      // file server, the share names can identify programs and departments, and
      // the operator is asked to send this output to whoever is helping them.
      const listed = list.output
        .split("\n")
        .map((line) => /^\t(\S+)/.exec(line)?.[1])
        .filter((name): name is string => name !== undefined)
        .includes(input.share);
      checks.push(
        listed
          ? ok(
              "authentication",
              `authenticated, and '${input.share}' is one of the shares this ` +
                "account can see.",
            )
          : ok("authentication", "authenticated.", {
              meaning:
                `'${input.share}' is not among the shares this account can ` +
                "see. That does not decide anything. A share can be reachable " +
                "without being listed. Opening it is the test that counts.",
            }),
      );
    } else {
      checks.push(
        ok("authentication", "the credentials were accepted.", {
          meaning:
            "no share list came back. Opening your share is the test that counts.",
        }),
      );
    }

    const shareList = await stage(
      "share_open",
      smb("ls"),
      (status, result) => shareOpenCheck(input, status, result),
      "share opened.",
    );
    if (shareList === undefined) return finish();

    let listing = shareList;
    if (input.subdirectory === "") {
      checks.push(entryCountCheck("using the share root;", listing));
    } else {
      const subdirectoryList = await stage(
        "subdirectory",
        smbclient(shareArgs(input, authFile, input.subdirectory, "ls")),
        (status, result) => subdirectoryCheck(input, status, result),
      );
      if (subdirectoryList === undefined) return finish();
      const dfsLink = dfsLinkCheck(
        input,
        await smbclient(
          shareArgs(input, authFile, input.subdirectory, "showconnect"),
        ),
      );
      if (dfsLink !== undefined) {
        checks.push(dfsLink);
        return finish();
      }
      checks.push(entryCountCheck("directory listed,", subdirectoryList));
      target = input.subdirectory;
      listing = subdirectoryList;
    }

    checks.push(freeSpaceCheck(listing));

    // Fixed names an earlier run of this setup can have left on the share, swept
    // before the staged test rather than after it. Left in place, one of them
    // makes the rename stage fail and the probe report a read-only share that is
    // nothing of the kind -- a trap that sustains itself once sprung, since the
    // failed run litters again. The sweep is by mask because it has to match what
    // a PREVIOUS run named, which a fixed list cannot do.
    //
    // The marker file is not swept, by design. It is the one file another
    // operator may be relying on right now, and deleting it turns their mount
    // check into a "wrong folder" verdict that blames their server.
    const stale = await smb("del alcove-probe-*.tmp*");
    const sweptStale = stale.code === 0 && statusOf(stale.output) === undefined;

    // Named from the caller's per-run token, or a random value when it supplied
    // none. Never from the pid, which is not a source of uniqueness here: this
    // runs in a container where it is the same small number on every run on every
    // machine, so two operators setting up the same share would collide and the
    // one who lost the race would be told the share is create-only.
    const suffix =
      input.token === "" ? randomBytes(6).toString("hex") : input.token;
    const probeName = `alcove-probe-${suffix}.tmp`;
    const renamedName = `${probeName}.renamed`;
    fs.writeFileSync(path.join(workDir, probeName), "Alcove write probe\n");

    leftoverMask = `${probeName}*`;
    const put = await stage(
      "write",
      smb(`put ${probeName} ${probeName}`),
      (status, result) =>
        fail(
          "write",
          `${status} - could not create a file.`,
          "this account can read the folder but not write to it.",
          "ask whoever administers the share for write permission on this " +
            "folder. Mount options such as file_mode cannot grant it. They " +
            "only change how permissions look inside the container, not what " +
            "the server allows.",
          { detail: result.output },
        ),
      sweptStale
        ? "created a file (and removed probe files left by an earlier run)."
        : "created a file.",
    );
    if (put === undefined) return finish();

    const rename = await stage(
      "rename",
      smb(`rename ${probeName} ${renamedName}`),
      (status, result) =>
        fail(
          "rename",
          `${status} - created a file but could not rename it.`,
          "creating files is allowed here and renaming them is not. Alcove " +
            "renames every message into place, so this stops an exchange even " +
            "though the folder looks writable.",
          "ask for full change rights on this folder rather than create-only. " +
            "On a Windows share this is usually the DELETE right being " +
            "withheld, which a rename needs.",
          { detail: result.output },
        ),
      "renamed it.",
    );
    if (rename === undefined) return finish();

    const del = await stage(
      "delete",
      smb(`del ${renamedName}`),
      (status, result) =>
        fail(
          "delete",
          `${status} - created and renamed a file but could not delete it.`,
          "Alcove removes each message once the other side has read it. " +
            "Without delete rights the folder fills up and a second exchange in " +
            "it will not start.",
          "ask for delete rights on this folder. If they cannot be granted, the " +
            "exchange can still be run with --retain-files, but the folder has " +
            "to be emptied by hand between exchanges.",
          { detail: result.output },
        ),
      "deleted it.",
    );
    if (del === undefined) return finish();
    leftoverMask = undefined;

    // Left in place on purpose: these checks reached //server/share with a
    // subpath, while a mount reaches //server/share/subpath, and nothing so far
    // proves those are the same directory. `doctor mount` looks for this file,
    // and its absence means the two halves point at different places -- which is
    // the one way a wrong server or share is caught before an exchange does it.
    if (input.marker === "" || input.token === "") {
      checks.push(
        skipped("marker", "no cross-check file was left behind.", {
          meaning:
            input.marker === ""
              ? "does not apply to the inputs given: no marker was requested."
              : "SMB_MARKER is set and SMB_TOKEN is not, and the file needs both.",
        }),
      );
      return finish();
    }
    fs.writeFileSync(path.join(workDir, input.marker), `${input.token}\n`);
    const marker = await smb(`put ${input.marker} ${input.marker}`);
    checks.push(
      statusOf(marker.output) === undefined && marker.code === 0
        ? ok("marker", `left ${input.marker} for the mount check to find.`)
        : skipped("marker", "could not leave the marker file.", {
            meaning:
              "the check was attempted and could not be completed: a later " +
              "`alcove doctor mount` cannot confirm the mounted folder is " +
              "this one.",
          }),
    );
    return finish();
  } finally {
    try {
      await sweep(SMBCLIENT_TIMEOUT_MS);
    } finally {
      stopListening(onSignal);
    }
  }
}
