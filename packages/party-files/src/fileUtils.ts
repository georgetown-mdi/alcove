import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { expandHomePrefix } from "@alcove/cli-contract/config-paths";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  type MessageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderOperatorSuppliedText,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { systemRealPath } from "./realPath.ts";
import { windowsProgramPath } from "./windowsPrograms.ts";

const log = getLogger("file-utils");

// Generic filesystem helpers shared across the CLI's file-custody modules
// (the key file, the config writer, exchange records, and the signing
// identity). Kept here -- rather than in any one feature module -- so those
// modules depend on a neutral utility instead of on each other.

let _whoami: string | undefined;
function whoami(): string {
  if (_whoami === undefined) {
    const value = execFileSync(windowsProgramPath("whoami"), [], {
      encoding: "utf8",
    }).trim();
    // An empty whoami would cause icacls to receive a bare `:(M)` grant later
    // and reject; fail loudly here so the misconfiguration shows up with a
    // clear message rather than as a downstream icacls error.
    if (value === "")
      throw new Error(
        "whoami returned an empty string; cannot identify the current user " +
          "for key file ACL operations",
      );
    _whoami = value;
  }
  return _whoami;
}

// SYSTEM (S-1-5-18) and Administrators (S-1-5-32-544) have access to files by
// default on Windows; do not warn about them. The icacls fallback exempts
// them by skipping inherited ACEs instead of matching by SID, since icacls'
// display names for built-ins are locale-dependent. See
// docs/spec/CREDENTIAL_STORAGE.md#windows-write-discipline-and-load-check.
const EXEMPT_SIDS = new Set(["S-1-5-18", "S-1-5-32-544"]);
// FILE_READ_DATA = 0x1; GenericRead = 0x80000000 (bit 31, negative as signed
// int32); GenericAll = 0x10000000.
// All grant or imply read access; check each independently since they don't
// share bits. Windows maps generic rights to object-specific rights before
// storing in ACEs, but a stored ACE holding an unmapped GENERIC_ALL bit
// (malformed or from old tooling) would be missed by the other two checks.
const GENERIC_READ = 0x80000000;
const GENERIC_ALL = 0x10000000;

// `text` as it is written inside a single-quoted PowerShell string. PowerShell
// takes each of these characters for the closing quote, and two of one for the
// character itself.
const powerShellSingleQuoted = (text: string): string =>
  text.replace(/['\u2018-\u201B]/g, "$&$&");

// The PowerShell listing: every access rule on the file, inherited and
// explicit, with each identity already a SID so no name has to be resolved and
// no locale enters. `[System.IO.FileInfo]::new(...).GetAccessControl()` reads
// it off the .NET type rather than through `Get-Acl`, which lives in a module
// an environment with strict application control -- the GitHub `windows-latest`
// runner among them -- can refuse to load; that refusal is a non-terminating
// error, so the command still exits 0 with an empty listing on its output.
//
// Every route that cannot produce the whole listing exits non-zero instead, so
// the caller sees a failure rather than an empty list it could read as a file
// with nothing granted on it.
const windowsAclListingCommand = (filePath: string): string =>
  `$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value;` +
  `$acl=$null;` +
  `try{$acl=[System.IO.FileInfo]::new('${powerShellSingleQuoted(filePath)}').GetAccessControl()}catch{};` +
  `if($null -eq $acl){exit 1};` +
  `$rules=$acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]);` +
  `if($null -eq $rules -or $rules.Count -eq 0){exit 1};` +
  `$out=@();` +
  `foreach($r in $rules){$out+=($r.IdentityReference.Value+';'+[int]$r.FileSystemRights+';'+[int]$r.AccessControlType)};` +
  `Write-Output ($sid+'|'+($out -join '|'))`;

// One access rule off the PowerShell listing: the principal's SID, the rights
// mask, and the access-control type (0 is Allow).
interface WindowsAccessRule {
  sid: string;
  rights: number;
  type: number;
}

// The string form of a SID: `S`, a revision, an identifier authority, then the
// subauthorities. Both the listing's own identity and every rule's principal
// must be one, so a body that is not the listing at all -- a prompt, a
// localized error, a truncated line -- cannot be judged as a set of rules.
const SID_TEXT = /^S-\d+-\d+(-\d+)*$/;

// The listing's own SID, then one `sid;rights;type` field per rule. Returns
// undefined for anything that is not that shape -- a missing separator, no
// rules, a field that does not hold three parts, a principal that is not a SID,
// a non-numeric rights or type -- so a listing that cannot be read whole counts
// as a failure to read and falls through to icacls, rather than being scanned
// entry by entry and found to grant nothing. See
// docs/spec/CREDENTIAL_STORAGE.md#windows-write-discipline-and-load-check.
function parseWindowsAclListing(
  listing: string,
): { currentSid: string; rules: WindowsAccessRule[] } | undefined {
  const sep = listing.indexOf("|");
  if (sep <= 0) return undefined;
  const currentSid = listing.slice(0, sep);
  if (!SID_TEXT.test(currentSid)) return undefined;
  const rules: WindowsAccessRule[] = [];
  for (const field of listing.slice(sep + 1).split("|")) {
    const parts = field.split(";");
    if (parts.length !== 3) return undefined;
    const [sid, rights, type] = parts;
    // A rights mask is signed: GenericRead sets bit 31, which .NET's [int]
    // cast renders negative.
    if (!SID_TEXT.test(sid) || !/^-?\d+$/.test(rights) || !/^-?\d+$/.test(type))
      return undefined;
    rules.push({ sid, rights: Number(rights), type: Number(type) });
  }
  return { currentSid, rules };
}

// Warn if the key file's ACL grants read access to principals other than the
// current user and well-known system accounts. Tries the PowerShell listing
// above (inherited and explicit entries, by SID) and falls back to icacls
// (explicit allow entries only). A tier that measures nothing -- an unreadable
// listing, no entry it inspects, no identity to judge one against -- falls
// through to the tier below or reports the access list unchecked, never
// silently as owner-only. Returns whether it found such a grant. The three
// outcomes an operator can get are in
// docs/spec/CREDENTIAL_STORAGE.md#windows-write-discipline-and-load-check.
function warnIfWindowsAclOverPermissive(
  keyFilePath: string,
  secretLabel: string,
  correctedByRun: boolean,
): boolean {
  // Every warning below names the same path, and it is the operator's own, so
  // it renders once as they typed it rather than escaped per message.
  const keyFileDisplay = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(keyFilePath),
  );
  const couldNotJudge = (reason: string): string =>
    `The access list on ${keyFileDisplay} could not be checked: ${reason}; ` +
    `check it by hand with \`icacls "${keyFileDisplay}"\` and restrict the ` +
    `file to owner-only so other users cannot read the ${secretLabel}`;
  const correctedWhenSaved =
    `users; the exchange restricts it to you when it saves the next ` +
    secretLabel;
  let listing: ReturnType<typeof parseWindowsAclListing>;
  try {
    // Whitespace removed rather than trimmed: PowerShell wraps a long line to
    // the console width, and none of the listing's own fields hold a space.
    const out = execFileSync(
      windowsProgramPath("powershell"),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        windowsAclListingCommand(keyFilePath),
      ],
      { encoding: "utf8", timeout: 5000 },
    ).replace(/\s+/g, "");
    listing = parseWindowsAclListing(out);
  } catch {
    // PowerShell unavailable or the listing unreadable; fall through to icacls.
  }
  if (listing !== undefined) {
    const { currentSid, rules } = listing;
    if (rules.every(({ type }) => type !== 0)) {
      log.warn(
        couldNotJudge(
          "every entry the access list holds is a deny entry, which this " +
            "check does not inspect",
        ),
      );
      return false;
    }
    if (
      rules.some(
        ({ sid, rights, type }) =>
          type === 0 &&
          ((rights & 1) !== 0 ||
            (rights & GENERIC_READ) !== 0 ||
            (rights & GENERIC_ALL) !== 0) &&
          sid !== currentSid &&
          !EXEMPT_SIDS.has(sid),
      )
    ) {
      if (correctedByRun)
        log.info(
          `${keyFileDisplay} has ACL entries granting read access to other ` +
            correctedWhenSaved,
        );
      else
        log.warn(
          `${keyFileDisplay} has ACL entries granting read access to other ` +
            "users; restrict to owner-read-only via icacls or File " +
            `Properties to prevent other users from reading the ${secretLabel}`,
        );
      return true;
    }
    return false;
  }

  // icacls fallback. It lists inherited and deny entries as well as explicit
  // grants -- `(I)` and `(DENY)` before the rights, both structural tokens and
  // locale-independent, measured against the real tool on windows-latest -- and
  // this tier judges neither, so only an explicit allow entry tells it anything.
  const couldNotRead = (reason: string): string =>
    `Could not read the access list on ${keyFileDisplay}: ${reason}; check it ` +
    `by hand with \`icacls "${keyFileDisplay}"\` and restrict the file to ` +
    `owner-only so other users cannot read the ${secretLabel}`;
  let output: string;
  try {
    output = execFileSync(windowsProgramPath("icacls"), [keyFilePath], {
      encoding: "utf8",
      timeout: 5000,
    });
  } catch {
    log.warn(
      couldNotRead("neither the PowerShell read nor icacls could be run"),
    );
    return false;
  }
  const aces = parseIcaclsAces(output, keyFilePath);
  // The same rule the PowerShell tier follows: a listing holding no
  // recognizable entry is a failed read, since it cannot be told apart from a
  // file with nothing granted on it and would otherwise pass with no entry
  // examined.
  if (aces.length === 0) {
    log.warn(couldNotRead("icacls listed no recognizable entry"));
    return false;
  }
  const judgeable = aces.filter((ace) => {
    const flags = ace.slice(ace.indexOf(":(") + 1);
    return !flags.includes("(I)") && !flags.includes("(DENY)");
  });
  // A listing of inherited and deny entries alone examines nothing: the grants
  // it holds are the ones this tier does not inspect, so passing it would be
  // the same silent pass an empty listing would be.
  if (judgeable.length === 0) {
    log.warn(
      couldNotJudge(
        "every entry icacls listed is inherited or a deny entry, neither of " +
          "which this check inspects",
      ),
    );
    return false;
  }
  let id: string;
  try {
    id = whoami();
  } catch (err) {
    // icacls did run; what is missing is the identity every entry is compared
    // against, so this says so rather than sending the operator to re-run a
    // command that worked.
    log.warn(
      `Could not determine the current user, so the access list on ` +
        `${keyFileDisplay} could not be judged: ` +
        `${sanitizeErrorForDisplay(err)}; check it by hand with ` +
        `\`icacls "${keyFileDisplay}"\` and restrict the file to owner-only ` +
        `so other users cannot read the ${secretLabel}`,
    );
    return false;
  }
  const overPermissive = judgeable.some(
    (ace) =>
      ace.slice(0, ace.indexOf(":(")).trim().toLowerCase() !== id.toLowerCase(),
  );
  if (overPermissive) {
    // The fallback does not inspect the rights an ACE grants (icacls' rights
    // notation is complex and locale-adjacent), so it warns about any explicit
    // non-owner ACE without claiming it specifically grants read -- a
    // write-only grant on a secret file is a misconfiguration worth flagging
    // too. The PowerShell tier above does mask for read and keeps that wording.
    if (correctedByRun)
      log.info(
        `${keyFileDisplay} has ACL entries granting access to other ` +
          correctedWhenSaved,
      );
    else
      log.warn(
        `${keyFileDisplay} has ACL entries granting access to other users ` +
          "(inherited entries and specific rights not inspected); restrict to " +
          "owner-only via icacls or File Properties to prevent other users " +
          `from accessing the ${secretLabel}`,
      );
  }
  return overPermissive;
}

// The ACE lines of an `icacls <path>` listing: the principal:(flags) entries it
// prints for the path, with the echoed path and the locale-dependent summary
// line ("Successfully processed N files...") left out. An empty result means
// nothing in the output had an entry's shape, which the caller takes as a
// failed read rather than as a file with no entries.
function parseIcaclsAces(output: string, keyFilePath: string): string[] {
  const lines = output.split(/\r?\n/);
  const aces: string[] = [];
  // icacls echoes the path on the first line before the first ACE entry;
  // normalize separators since icacls always outputs backslashes.
  const echoed = keyFilePath.replace(/\//g, "\\");
  const firstLine = lines[0] ?? "";
  if (firstLine.toLowerCase().startsWith(echoed.toLowerCase())) {
    const rest = firstLine.slice(echoed.length);
    // rest[0] must be a space (path + " " + ACE) or absent (path only on
    // first line). Checking the character avoids a false prefix match if
    // echoed is a strict prefix of a longer path (e.g. "C:\foo" vs
    // "C:\foobar").
    if (rest === "" || rest[0] === " ") {
      const ace = rest.trimStart();
      if (ace.includes(":(")) aces.push(ace);
    }
  }
  for (const line of lines.slice(1)) {
    const trimmed = line.trim();
    // Collect only lines that structurally look like ACE entries (contain the
    // principal:(flags) separator). This avoids matching the icacls summary
    // line ("Successfully processed N files..."), which is locale-dependent.
    if (trimmed.includes(":(")) aces.push(trimmed);
  }
  return aces;
}

/**
 * Delete every extended (NFSv4) ACL entry on `targetPath` -- a file or a
 * directory -- so an owner-only mode is its whole access story. A no-op off
 * macOS, where a numeric `chmod` (Linux) or `icacls` (Windows) already governs
 * access.
 *
 * `symlinks` sets whether the strip follows a symlink at `targetPath`: pass
 * `"do-not-follow"` for Alcove's own temp/work paths (opened `O_NOFOLLOW`,
 * so a symlink there is a plant) and `"follow"` for an operator-supplied path
 * that the write itself resolves. `reportedPath` names the destination in a
 * failure message when it differs from `targetPath`.
 *
 * A failed strip throws and the caller must fail closed. Byte-level operand
 * construction and the per-call-site rationale:
 * docs/spec/CREDENTIAL_STORAGE.md#macos-extended-acl-strip.
 */
export function stripExtendedAcls(
  targetPath: string,
  {
    symlinks,
    reportedPath = targetPath,
  }: { symlinks: "do-not-follow" | "follow"; reportedPath?: string },
): void {
  if (process.platform !== "darwin") return;
  try {
    // Built inside the fail-closed try: process.cwd() throws ENOENT once the
    // working directory is gone, and that must count as a strip that did not
    // run, not a bare errno past the writers' contract. Only a relative path
    // needs cwd, so an already-absolute operand is unaffected. See
    // docs/spec/CREDENTIAL_STORAGE.md#macos-extended-acl-strip.
    const operand = targetPath.startsWith("/")
      ? targetPath
      : absolutizeAgainstWorkingDirectory(targetPath);
    const args =
      symlinks === "do-not-follow" ? ["-h", "-N", operand] : ["-N", operand];
    execFileSync("/bin/chmod", args, {
      stdio: "ignore",
      timeout: 5000,
    });
  } catch (err) {
    // Fail closed, as the Windows icacls path does: refuse to write content
    // into a file whose extended ACL could not be cleared. Each caller's own
    // catch handles what it created -- see
    // docs/spec/CREDENTIAL_STORAGE.md#macos-extended-acl-strip.
    const message = aclStripFailureMessage(reportedPath, err);
    throw keepOperatorSuppliedText(
      new Error(message.text, { cause: err }),
      message,
    );
  }
}

// Prefix the process working directory. The root is the one working directory
// that already ends in a separator, so its own is dropped rather than emitting a
// `//name` whose leading double separator POSIX leaves to the implementation.
function absolutizeAgainstWorkingDirectory(filePath: string): string {
  const cwd = process.cwd();
  return `${cwd === "/" ? "" : cwd}/${filePath}`;
}

// Distinguishes a refusal that may have already altered the ACL (chmod was
// spawned: a status or a signal is present) from one that never ran (neither
// field present), so the operator is pointed at `ls -le` / `chmod -N` only
// when there is an ACL state to inspect. The underlying error rides along as
// `cause`. See docs/spec/CREDENTIAL_STORAGE.md#macos-extended-acl-strip.
function aclStripFailureMessage(
  reportedPath: string,
  err: unknown,
): MessageWithOperatorText {
  const chmodMayHaveRun =
    typeof err === "object" &&
    err !== null &&
    (typeof (err as { status?: unknown }).status === "number" ||
      typeof (err as { signal?: unknown }).signal === "string");
  const marked = operatorSuppliedText(reportedPath);
  return chmodMayHaveRun
    ? messageWithOperatorText`Could not clear extended ACLs on ${marked}; inspect them with \`ls -le\` and clear them manually with \`chmod -N\``
    : messageWithOperatorText`Could not run the extended-ACL strip on ${marked}; no content was written`;
}

/**
 * Warn if `filePath` is readable by users other than its owner: the POSIX
 * mode check (any group/other bit set) on Unix, the ACL check
 * (`warnIfWindowsAclOverPermissive`) on Windows. `secretLabel` names the
 * secret in the warning ("shared secret" vs "signing private key"). Advisory
 * only: a removed file or unavailable tooling is swallowed. `correctedByRun`
 * makes the finding information, for a run that writes the file again
 * owner-only; a check that could not read the access list still warns.
 * Returns whether the file was found readable by others.
 *
 * Shared by every loader of an owner-only secret file so they get the same
 * check from one implementation.
 */
export function warnIfFileOverPermissive(
  filePath: string,
  secretLabel: string,
  { correctedByRun = false }: { correctedByRun?: boolean } = {},
): boolean {
  if (process.platform !== "win32") {
    try {
      const { mode } = fs.statSync(filePath);
      if (mode & 0o077) {
        const found =
          `${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(filePath),
          )} has permissions ` +
          `${(mode & 0o777).toString(8).padStart(4, "0")}; `;
        if (correctedByRun)
          log.info(
            `${found}the exchange sets them to 0600 (owner-read-only) when ` +
              `it saves the next ${secretLabel}`,
          );
        else
          log.warn(
            `${found}restrict to 0600 (owner-read-only) to prevent other ` +
              `users from reading the ${secretLabel}`,
          );
        return true;
      }
    } catch {
      // file may have been removed between read and statSync; warning is
      // advisory
    }
    return false;
  } else {
    // fs.statSync returns synthetic POSIX mode bits on Windows that do not
    // reflect the actual ACL; warnIfWindowsAclOverPermissive handles its own
    // error paths.
    return warnIfWindowsAclOverPermissive(
      filePath,
      secretLabel,
      correctedByRun,
    );
  }
}

/**
 * Pure existence check for a provisioning conflict, run before anything is
 * written or any network activity starts. Returns the subset of `paths` that
 * are occupied, preserving order; empty means no conflict. Kept separate from
 * the writers so callers can run it up front.
 *
 * Uses `lstatSync`, not `existsSync`, so a dangling symlink -- which
 * `existsSync` reports as absent but a write would still follow or fail on --
 * counts as occupied. A path whose parent denies access (EACCES) also counts
 * as occupied: occupancy cannot be disproven, so refusing is the safe
 * direction. Only a confirmed `ENOENT` clears a path.
 */
export function detectFileConflicts(paths: string[]): string[] {
  return paths.filter((p) => {
    try {
      fs.lstatSync(p);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "ENOENT";
    }
  });
}

/**
 * Thrown by {@link writeFileOwnerOnly} in `exclusive` mode when the
 * destination already exists (another process created it first). Distinct from a generic write failure so a caller can
 * recover -- e.g. by loading the file the winning process wrote -- rather
 * than treating the lost race as a hard error.
 */
export class FileExistsError extends Error {
  readonly path: string;

  constructor(path: string) {
    const message = messageWithOperatorText`refusing to overwrite ${operatorSuppliedText(
      path,
    )}${FILE_EXISTS_REASON}`;
    super(message.text);
    this.name = "FileExistsError";
    this.path = path;
    keepOperatorSuppliedText(this, message);
  }
}

/** What {@link FileExistsError} states behind the destination path. */
const FILE_EXISTS_REASON =
  ": it already exists (another process may have created it concurrently)";

/**
 * The refusal the owner-only temp-file create raises on Windows when icacls
 * could not narrow the temp file's access list: the run refuses to put
 * content in a file whose ACL it could not restrict, and states that
 * `destPath` is unchanged, the failure path having removed the temp file.
 */
function aclRestrictFailureMessage(destPath: string): MessageWithOperatorText {
  const marked = operatorSuppliedText(destPath);
  return messageWithOperatorText`Could not restrict ACLs on ${marked}${ACL_RESTRICT_DESTINATION_UNTOUCHED}${ACL_RESTRICT_REMEDY}`;
}

/**
 * What {@link aclRestrictFailureMessage} states behind the path: the
 * destination left as it was, then the remedy.
 */
const ACL_RESTRICT_DESTINATION_UNTOUCHED =
  "; no content was written and that path is unchanged";
const ACL_RESTRICT_REMEDY =
  "; restrict manually to owner-read-only via icacls or File Properties";

// The failed command behind each Windows refusal above, held off `cause`,
// which the display would print under the refusal.
const aclRestrictCommandFailures = new WeakMap<Error, unknown>();

/**
 * The failed command behind a writer's access-list refusal, on macOS or
 * Windows, or `undefined` where the error holds none.
 */
export function accessListCommandFailure(err: Error): unknown {
  return aclRestrictCommandFailures.get(err) ?? err.cause;
}

// (M) includes the DELETE right MoveFileEx needs to rename a temp file into
// place. For a folder, (OI) gives a file created in it that entry and no other:
// one that inherits nothing takes the process's default entries instead.
function restrictAclToOwner(
  targetPath: string,
  owner: string,
  kind: "file" | "folder",
): void {
  const rights = kind === "folder" ? "(OI)(M)" : "(M)";
  execFileSync(
    windowsProgramPath("icacls"),
    [targetPath, "/inheritance:r", "/grant:r", `${owner}:${rights}`],
    { stdio: "ignore", timeout: 5000 },
  );
}

/** On Windows, narrow a just-created file's access list to the current user. */
export function restrictNewFileToOwnerOnWindows(filePath: string): void {
  if (process.platform !== "win32") return;
  restrictAclToOwner(filePath, whoami(), "file");
}

/** Options for {@link writeFileOwnerOnly}. */
export interface WriteFileOwnerOnlyOptions {
  /**
   * Refuse to overwrite an existing destination: create the file atomically
   * only if absent, failing otherwise. Use for a credential that must be
   * generated exactly once (the signing identity), so two concurrent
   * first-time creators cannot both win. The default (`false`) overwrites, as
   * a rotating key file or a rewritten config requires.
   */
  exclusive?: boolean;
}

/**
 * Flush the parent directory so a rename/link's new directory entry is
 * durable too, not just the (already fsync'd) file data -- the entry is
 * separate metadata a crash could lose independently. POSIX only: Node's fs
 * cannot open a directory handle on Windows, so NTFS journaling governs there
 * instead. See docs/spec/CREDENTIAL_STORAGE.md#posix-write-discipline.
 */
export function fsyncParentDir(filePath: string): void {
  if (process.platform === "win32") return;
  const dirFd = fs.openSync(path.dirname(filePath), "r");
  try {
    fs.fsyncSync(dirFd);
  } finally {
    try {
      fs.closeSync(dirFd);
    } catch {
      // Swallow a close failure on either path: if fsyncSync threw, that error
      // already propagates from the try body and must not be masked; if it
      // succeeded, the directory is already durable and a close hiccup changes
      // nothing. A directory-fd close failure is pathological regardless, and
      // the fd is released at process exit.
    }
  }
}

/** The access a temp file is given before any content is written to it:
 * owner-only, or `mode` with, where given, the owner and group of the file it
 * replaces ({@link writeFileInPlace}). */
type TempFileAccess =
  | "owner-only"
  | {
      readonly mode: number;
      readonly keepOwner?: { readonly uid: number; readonly gid: number };
    };

/**
 * Where a writer puts a file's content before it is moved into place. `entry`
 * is `<destination>.tmp.<pid>`, beside the destination. `file` is the temp
 * file: `entry` itself, or a file in the folder at `entry`
 * ({@link createsTempFolder}).
 */
interface TempPaths {
  readonly entry: string;
  readonly file: string;
}

/** The temp file's name in its folder: one that no other program is likely to
 * use, since it is what {@link removeTemp} deletes from a folder left there. */
const TEMP_NAME_IN_FOLDER = "alcove.tmp";

/**
 * Whether a temp file is created in a folder of its own, already narrowed to
 * this user: on macOS and Windows, where a new file takes access entries from
 * the folder it is created in. On Linux the mode a file is created with is its
 * whole access. {@link writeFileAtomic}'s file is not limited to its owner.
 */
function createsTempFolder(access: TempFileAccess): boolean {
  if (access === "owner-only")
    return process.platform === "darwin" || process.platform === "win32";
  return process.platform === "darwin" && access.keepOwner !== undefined;
}

/** Whether {@link writeFileOwnerOnly} first creates a folder beside its
 * destination ({@link createsTempFolder}). */
export function ownerOnlyWriteCreatesFolder(): boolean {
  return createsTempFolder("owner-only");
}

// Concatenated: path.join would resolve a `..` in the destination's path.
function pathInTempFolder(folder: string): string {
  return `${folder}${path.sep}${TEMP_NAME_IN_FOLDER}`;
}

function tempPathsFor(destPath: string, access: TempFileAccess): TempPaths {
  const entry = `${destPath}.tmp.${process.pid}`;
  return {
    entry,
    file: createsTempFolder(access) ? pathInTempFolder(entry) : entry,
  };
}

/**
 * The temp file {@link writeFileOwnerOnly} and
 * {@link createOwnerOnlyWriteStream} create for `destPath` in this process
 * before they move it into place. The key-file pre-flight checks this path
 * too, since it is longer than `destPath`'s own.
 */
export function ownerOnlyTempPath(destPath: string): string {
  return tempPathsFor(destPath, "owner-only").file;
}

/**
 * Remove what an interrupted owner-only write left at `entry`, a
 * `<destination>.tmp.<pid>` name: a file, or the folder with the temp file in
 * it. A link there is removed and not followed, and nothing there is not an
 * error. Throws where the removal fails, as for a folder that holds anything
 * else.
 */
export function removeOwnerOnlyTemp(entry: string): void {
  removeTemp({ entry, file: pathInTempFolder(entry) });
}

/**
 * Atomically write `content` to `destPath` with owner-only permissions: `0600`
 * on Unix, a restricted ACL (current user, inheritance stripped) on Windows.
 * Writes to a temp file on the same volume and renames so the destination is
 * never visible with wrong permissions, removing the temp file on any failure.
 * On macOS and Windows the temp file is created in a folder already narrowed to
 * this user, beside the destination. With
 * `exclusive`, the final step is an atomic create-if-absent that throws
 * ({@link FileExistsError}) rather than overwriting an existing file.
 *
 * The temp file's data is `fsync`'d before the rename and the parent
 * directory after it, so two sequential calls are crash-ordered: this is what
 * the self-attested exchange record relies on to write its verification-keys
 * file before the record (see `recordFile.ts`), and what protects a freshly
 * rotated shared-secret token (`saveKeyFile`). On macOS the extended (NFSv4)
 * ACL is cleared alongside the mode before any content is written. Byte-level
 * construction, the crash-ordering guarantee's platform scope, and the removal
 * of an `exclusive` create whose directory flush fails are specified in
 * docs/spec/CREDENTIAL_STORAGE.md.
 *
 * Shared by every owner-only writer (the key file, a new config, exchange
 * records, and the signing identity). An existing config is rewritten through
 * {@link writeFileInPlace} instead, and an existing key file or signing
 * identity through {@link rewriteFileOwnerOnly}.
 */
export function writeFileOwnerOnly(
  destPath: string,
  content: string,
  options: WriteFileOwnerOnlyOptions = {},
): void {
  writeFileThroughTemp(
    destPath,
    content,
    "owner-only",
    options.exclusive === true,
  );
}

/**
 * Atomically write `content` to `destPath` with an explicit mode (default
 * `0644`), for a file that holds no secret, where {@link writeFileOwnerOnly}
 * would force the wrong mode. The write path is {@link writeFileOwnerOnly}'s,
 * including its durability, except that no mode makes the file owner-only on
 * Windows: the mode only sets the read-only bit there, and the access list
 * stays the one the file inherits. See docs/spec/CREDENTIAL_STORAGE.md.
 */
export function writeFileAtomic(
  destPath: string,
  content: string,
  mode = 0o644,
): void {
  writeFileThroughTemp(destPath, content, { mode }, false);
}

/**
 * Rewrite the existing file at `filePath` in place, keeping what its owner set
 * on it: the operator's configuration file, which commands edit rather than
 * write fresh. A symlink is followed to the file it names, and that file is
 * replaced atomically by a temp file in its own directory, so the link stays
 * a link. The replacement keeps the file's permission bits, its owner and its
 * group where this user may set them, and never gains a bit: where the group
 * cannot be kept, the group bits are cleared, since they would apply to
 * another group. On Windows it is made owner-only, as
 * {@link writeFileOwnerOnly} makes a file. A file that does not exist yet is
 * created through {@link writeFileOwnerOnly}.
 *
 * Throws, writing nothing, where the file is not writable by this user, its
 * directory refuses the temp file or the rename, or `filePath` is a link
 * naming nothing. Specified in
 * docs/spec/CREDENTIAL_STORAGE.md#rewriting-the-configuration-in-place.
 */
export function writeFileInPlace(filePath: string, content: string): void {
  const target = existingWriteTarget(filePath);
  if (target === undefined) {
    writeFileOwnerOnly(filePath, content);
    return;
  }
  const stats = fs.statSync(target);
  // The rename below would replace a file this user may not write, overriding
  // a read-only mark its owner set.
  fs.accessSync(target, fs.constants.W_OK);
  writeFileThroughTemp(
    target,
    content,
    process.platform === "win32"
      ? "owner-only"
      : {
          mode: stats.mode & 0o777,
          keepOwner: { uid: stats.uid, gid: stats.gid },
        },
    false,
  );
}

/**
 * Rewrite the owner-only secret file at `filePath` -- the key file or the
 * signing identity -- as {@link writeFileOwnerOnly} writes it, except that a
 * symlink is followed: the file it names is replaced by a temp file in that
 * file's own directory, so the link stays a link and the file it names is
 * owner-only. A file with another hard link is replaced by the rename, and the
 * other name keeps the previous content ({@link warnIfHardLinked}). A file that
 * does not exist yet is created at `filePath`.
 *
 * Throws, writing nothing, where `filePath` is a link naming nothing.
 * Specified in docs/spec/CREDENTIAL_STORAGE.md#rewriting-a-secret-file.
 */
export function rewriteFileOwnerOnly(filePath: string, content: string): void {
  writeFileOwnerOnly(existingWriteTarget(filePath) ?? filePath, content);
}

/**
 * Warn where the file at `filePath` (a link followed) has another hard link,
 * and return whether it warned. For `action` "write" the rewrite replaces that
 * file, which the warning names beside `filePath` where `filePath` is a link,
 * and the other name keeps the previous content. For "remove" `filePath` is
 * the file about to be deleted, and the other name still holds the content.
 * `kindLabel`
 * names the file ("key file") and `secretLabel` what the other name keeps
 * ("shared secret"). A path that is not a regular file, a folder included, and
 * a file that cannot be read are left to the write or removal to report.
 */
export function warnIfHardLinked(
  filePath: string,
  kindLabel: string,
  secretLabel: string,
  logger: { warn: (message: string) => void },
  action: "write" | "remove" = "write",
): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile() || stat.nlink <= 1) return false;
  const show = (text: string) =>
    redactAndRenderOperatorSuppliedText(operatorSuppliedText(text));
  const shown = show(filePath);
  if (action === "remove") {
    logger.warn(
      `${kindLabel} ${shown} has another name (a hard link). Removing ` +
        `${shown} leaves the other name, which still holds the ` +
        `${secretLabel}. Remove the other name too.`,
    );
    return true;
  }
  let written: string = `${shown}`;
  try {
    if (fs.lstatSync(filePath).isSymbolicLink())
      written = `${show(systemRealPath(filePath))}, the file the link names`;
  } catch {
    /* the write reports what cannot be resolved */
  }
  logger.warn(
    `${kindLabel} ${shown} has another name (a hard link). This run writes ` +
      `a new file at ${written}, and the other name keeps the previous ` +
      `${secretLabel}. Use ${shown} wherever the file is needed, or remove ` +
      "the other name.",
  );
  return true;
}

/**
 * The file `filePath` names with every symlink followed, or undefined where
 * nothing is at `filePath`. A link naming nothing throws: the file it would
 * write is not one this command read.
 */
function existingWriteTarget(filePath: string): string | undefined {
  try {
    return systemRealPath(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    if (detectFileConflicts([filePath]).length > 0) throw err;
    return undefined;
  }
}

// The one write path behind writeFileOwnerOnly and writeFileAtomic. The temp
// file is in destPath's directory, or in a folder created there, so the rename
// is a same-filesystem (atomic) one. Its name tells apart only writers with
// different process ids: two containers, where each is process 1, share it.
function writeFileThroughTemp(
  destPath: string,
  content: string,
  access: TempFileAccess,
  exclusive: boolean,
): void {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const temp = tempPathsFor(destPath, access);
  // Left by a crashed run: the exclusive create below makes a fresh file rather
  // than reusing one whose permissions may not match.
  removeTemp(temp);
  try {
    const fd = createTemp(temp, destPath, access);
    try {
      fs.writeFileSync(fd, content, "utf8");
      // Flush the data before the rename, so a power loss cannot leave the
      // rename durable while the contents are lost; the parent directory is
      // flushed after it.
      fs.fsyncSync(fd);
    } finally {
      closeBestEffort(fd);
    }
    // Known limitation: a narrow window remains between the exclusive create
    // and the rename/link below, where a directory-writer could swap temp for a
    // symlink and leave destPath a redirecting link. It leaks nothing -- the
    // content was written into the real temp inode -- and the next write heals
    // it. Closing it needs renameat2(RENAME_NOREPLACE)/O_TMPFILE, which Node's
    // fs does not expose.
    if (exclusive) linkIntoPlace(temp, destPath);
    else renameIntoPlace(temp, destPath);
  } catch (err) {
    // A caller cannot remove the temp file itself: it does not know the
    // pid-qualified name. When the failure was the exclusive open refusing a
    // symlink planted at the temp path, this removes that link itself (unlink
    // never follows it, so the link's target is untouched).
    removeTempBestEffort(temp);
    throw err;
  }
}

// The emptied folder goes before the flush, which then covers both changes to
// destPath's directory.
function renameIntoPlace(temp: TempPaths, destPath: string): void {
  fs.renameSync(temp.file, destPath);
  if (temp.entry !== temp.file) removeTempBestEffort(temp);
  fsyncParentDir(destPath);
}

// Create-if-absent: linkSync fails if destPath exists, where renameSync would
// replace it. The link shares the temp file's mode and ACL, so destPath has
// its final access the instant it appears.
function linkIntoPlace(temp: TempPaths, destPath: string): void {
  try {
    fs.linkSync(temp.file, destPath);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // CreateHardLink can report EPERM rather than EEXIST when the target
    // exists on some Windows filesystems (FAT32, network shares); EPERM is the
    // refusal only when the destination is in fact present.
    if (code === "EEXIST" || (code === "EPERM" && fs.existsSync(destPath)))
      // eslint-disable-next-line no-restricted-syntax -- FileExistsError marks the path in its own constructor.
      throw new FileExistsError(destPath);
    throw e;
  }
  // destPath is the authoritative copy. A temp name this cannot remove is a
  // second name for it, which only a later run with the same process id clears.
  removeTempBestEffort(temp);
  // A create-if-absent write either creates the file or fails, so a failed
  // directory flush removes the entry just linked before it propagates.
  try {
    fsyncParentDir(destPath);
  } catch (flushErr) {
    removeBestEffort(destPath);
    throw flushErr;
  }
}

// The temp files a streamed write has open. The writers above need no entry:
// each creates its temp file and places or removes it in one synchronous call,
// which no signal handler can run inside.
const openTemps = new Set<TempPaths>();

/** How long {@link removeOpenTempFiles} waits: an arbitrary working value. */
const OPEN_TEMP_REMOVAL_LIMIT_MS = 1_000;

const REMOVE_AND_NOTIFY = `
const { temps, state } = require("node:worker_threads").workerData;
const { rmdirSync, unlinkSync } = require("node:fs");
const isGoneAfter = (remove, path) => {
  try {
    remove(path);
  } catch (error) {
    return error.code === "ENOENT";
  }
  return true;
};
temps.forEach(({ entry, file }, index) => {
  const removed =
    isGoneAfter(unlinkSync, file) &&
    (entry === file || isGoneAfter(rmdirSync, entry));
  Atomics.store(state, index + 1, removed ? 1 : 2);
});
Atomics.store(state, 0, 1);
Atomics.notify(state, 0);
`;

// What REMOVE_AND_NOTIFY stores for each file, by value; 0 until it does.
const REMOVAL_OUTCOMES = ["unconfirmed", "removed", "failed"] as const;

/** What became of one temp file {@link removeOpenTempFiles} was to remove. */
export interface OpenTempRemoval {
  /** The temp file, or the folder made for it: what there is to delete. */
  path: string;
  /** `unconfirmed`: not known within the limit, so the file may be there. */
  outcome: (typeof REMOVAL_OUTCOMES)[number];
}

/**
 * Remove every temp file a streamed write of this process has open, for a
 * process about to end: {@link createOwnerOnlyWriteStream} removes its own only
 * once its stream closes. Returns each such file with its outcome; where there
 * is one, its write may be inside a system call that `process.exit` would wait
 * for.
 *
 * Best-effort, for at most {@link OPEN_TEMP_REMOVAL_LIMIT_MS}: the removal has
 * a thread of its own, since in a folder that does not respond it may never
 * return. This thread blocks for it, so that no write that finishes meanwhile
 * can place its file; the caller must end the process without yielding.
 */
export function removeOpenTempFiles(): OpenTempRemoval[] {
  if (openTemps.size === 0) return [];
  const temps = [...openTemps];
  const state = new Int32Array(new SharedArrayBuffer(4 * (temps.length + 1)));
  try {
    new Worker(REMOVE_AND_NOTIFY, {
      eval: true,
      workerData: { temps, state },
      // Without this process's preloads, which could hold the thread up.
      env: {},
      execArgv: [],
    }).on("error", () => {});
    Atomics.wait(state, 0, 0, OPEN_TEMP_REMOVAL_LIMIT_MS);
  } catch {
    /* best-effort: where no thread can start, the files stay */
  }
  openTemps.clear();
  return temps.map(({ entry }, index) => ({
    path: entry,
    outcome: REMOVAL_OUTCOMES[Atomics.load(state, index + 1)]!,
  }));
}

// Remove whatever is at temp's path. A folder there loses the temp file, then
// goes only if that emptied it. A link is removed itself and not followed.
// Limit: a party that can write to the destination's directory can put a link
// there between the look and the unlink, which then removes a file of
// TEMP_NAME_IN_FOLDER's name elsewhere.
function removeTemp({ entry, file }: TempPaths): void {
  if (entry !== file && isFolderItself(entry)) {
    unlinkIfPresent(file);
    fs.rmdirSync(entry);
  } else unlinkIfPresent(entry);
}

// False for a link to a folder, and where the look fails: the unlink that
// follows then reports why.
function isFolderItself(entry: string): boolean {
  try {
    return fs.lstatSync(entry).isDirectory();
  } catch {
    return false;
  }
}

function unlinkIfPresent(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}

// Create the temp file, in a folder narrowed first where its access takes one
// (createsTempFolder), and return its descriptor. The file is then created with
// no entry for another account. A failure removes the folder too.
function createTemp(
  temp: TempPaths,
  destPath: string,
  access: TempFileAccess,
): number {
  // whoami gives the domain-qualified name icacls needs; resolved before the
  // creates so a whoami failure leaves nothing on disk.
  const windowsOwner =
    access === "owner-only" && process.platform === "win32"
      ? whoami()
      : undefined;
  if (temp.entry === temp.file)
    return createTempFile(temp.file, destPath, access, windowsOwner);
  // Not recursive, so anything at the name refuses it, a link included.
  fs.mkdirSync(temp.entry, { mode: 0o700 });
  try {
    if (windowsOwner !== undefined)
      narrowOrRefuse(temp.entry, windowsOwner, "folder", destPath);
    else
      stripExtendedAcls(temp.entry, {
        symlinks: "do-not-follow",
        reportedPath: destPath,
      });
    return createTempFile(temp.file, destPath, access, windowsOwner);
  } catch (err) {
    removeTempBestEffort(temp);
    throw err;
  }
}

/** {@link restrictAclToOwner}, with a failure as the refusal to write
 * `destPath`. */
function narrowOrRefuse(
  targetPath: string,
  owner: string,
  kind: "file" | "folder",
  destPath: string,
): void {
  try {
    restrictAclToOwner(targetPath, owner, kind);
  } catch (err) {
    const message = aclRestrictFailureMessage(destPath);
    const refusal = new Error(message.text);
    aclRestrictCommandFailures.set(refusal, err);
    throw keepOperatorSuppliedText(refusal, message);
  }
}

// Create the temp file exclusively and give it its access before any content
// is written, returning its descriptor. A failure after the create closes and
// removes the temp file, so destPath is left as the run found it.
function createTempFile(
  tmp: string,
  destPath: string,
  access: TempFileAccess,
  windowsOwner: string | undefined,
): number {
  if (windowsOwner !== undefined) {
    // Narrowed itself too, so that its one entry is its own and not one the
    // move could recompute. The content goes through this same descriptor: Node
    // maps a truncating reopen (O_TRUNC without O_CREAT) to TRUNCATE_EXISTING,
    // which fails EINVAL here.
    const fd = fs.openSync(
      tmp,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
    );
    try {
      narrowOrRefuse(tmp, windowsOwner, "file", destPath);
    } catch (err) {
      closeBestEffort(fd);
      removeBestEffort(tmp);
      throw err;
    }
    return fd;
  }
  const keepOwner = access === "owner-only" ? undefined : access.keepOwner;
  const mode = access === "owner-only" ? 0o600 : access.mode;
  // Exclusive, non-following create, so a symlink planted at the temp path
  // cannot redirect the write; fchmod then sets the exact mode on the
  // descriptor despite the umask. O_NOFOLLOW is absent on Windows, though
  // typed as a number, so `?? 0` drops it from the mask there. A file taking
  // another's owner is created owner-only and given its mode once its group
  // is settled. See docs/spec/CREDENTIAL_STORAGE.md#posix-write-discipline.
  const fd = fs.openSync(
    tmp,
    fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_WRONLY |
      (fs.constants.O_NOFOLLOW ?? 0),
    keepOwner === undefined ? mode : 0o600,
  );
  try {
    fs.fchmodSync(
      fd,
      keepOwner === undefined
        ? mode
        : modeUnderKeptOwner(fd, keepOwner, mode, destPath),
    );
    stripExtendedAcls(tmp, {
      symlinks: "do-not-follow",
      reportedPath: destPath,
    });
  } catch (err) {
    closeBestEffort(fd);
    removeBestEffort(tmp);
    throw err;
  }
  return fd;
}

/**
 * Give the temp file at `fd` the owner and group `keep` states, as far as this
 * user may, and return the mode it takes: `mode`, with the group bits cleared
 * where the group could not be kept, since they would grant the user's own
 * group what they granted the file's.
 */
function modeUnderKeptOwner(
  fd: number,
  keep: { uid: number; gid: number },
  mode: number,
  destPath: string,
): number {
  const created = fs.fstatSync(fd);
  if (created.uid === keep.uid && created.gid === keep.gid) return mode;
  try {
    fs.fchownSync(fd, keep.uid, keep.gid);
    return mode;
  } catch {
    // Only root may give a file away; the group alone may still be kept.
  }
  if (created.gid === keep.gid) return mode;
  try {
    fs.fchownSync(fd, -1, keep.gid);
    return mode;
  } catch {
    // This user is not in the file's group.
  }
  if ((mode & 0o070) === 0) return mode;
  log.warn(
    `${redactAndRenderOperatorSuppliedText(operatorSuppliedText(destPath))} ` +
      "was rewritten without its group permissions, because this user is " +
      "not in the file's group and cannot give the rewritten file that " +
      "group. If the group still needs access, set the group (chgrp) and " +
      "then the permissions (chmod) as a user who can",
  );
  return mode & ~0o070;
}

// A removal failure must not replace the error that led here.
function removeBestEffort(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    /* best-effort: a failed removal leaves the file in place */
  }
}

function removeTempBestEffort(temp: TempPaths): void {
  try {
    removeTemp(temp);
  } catch {
    /* best-effort: a failed removal leaves the temp file in place */
  }
}

function closeBestEffort(fd: number): void {
  try {
    fs.closeSync(fd);
  } catch {
    /* best-effort close; the failure that led here propagates */
  }
}

/**
 * Open an owner-only *streaming* write of `destPath` -- the result-CSV
 * equivalent of {@link writeFileOwnerOnly} for a large, incrementally written
 * output. Returns an `fs.WriteStream` the caller writes rows to and closes.
 *
 * The rows go to the temp file {@link ownerOnlyTempPath} names,
 * created as {@link writeFileOwnerOnly} creates its own and made owner-only
 * (`0600` on Unix; a restricted ACL on Windows) before any row is written.
 * Closing a stream that finished (`end()`) flushes the temp file's data,
 * renames it onto `destPath` and flushes the parent directory, so whatever
 * was at `destPath` -- a file or a link -- is replaced, never written
 * through. The stream's `'close'` follows that rename, and a failure of any
 * step is its `'error'`. A stream destroyed before it finished removes the
 * temp file and leaves `destPath` as it was. A process ending on a signal calls
 * {@link removeOpenTempFiles}. Construction:
 * docs/spec/CREDENTIAL_STORAGE.md#result-csv-output.
 */
export function createOwnerOnlyWriteStream(destPath: string): fs.WriteStream {
  const temp = tempPathsFor(destPath, "owner-only");
  removeTemp(temp);
  const fd = createTemp(temp, destPath, "owner-only");
  openTemps.add(temp);
  // The stream's own close step is where the temp file is placed: `flush`
  // fsyncs the descriptor before it runs, so the data is durable before the
  // rename, as in writeFileOwnerOnly. Node requires `fsync` here under
  // `flush`; @types/node does not declare it, hence the separate object.
  let syncFailed = false;
  const streamFs = {
    write: fs.write,
    writev: fs.writev,
    fsync: (
      syncFd: number,
      callback: (err?: NodeJS.ErrnoException | null) => void,
    ): void => {
      fs.fsync(syncFd, (syncErr) => {
        if (syncErr) syncFailed = true;
        callback(syncErr);
      });
    },
    close: (
      closingFd: number,
      callback: (err?: NodeJS.ErrnoException | null) => void,
    ): void => {
      fs.close(closingFd, (closeErr) => {
        try {
          if (closeErr) throw closeErr;
          if (stream.writableFinished && !syncFailed)
            renameIntoPlace(temp, destPath);
          else removeTempBestEffort(temp);
          callback(null);
        } catch (err) {
          removeTempBestEffort(temp);
          callback(err as NodeJS.ErrnoException);
        } finally {
          openTemps.delete(temp);
        }
      });
    },
  };
  const stream = fs.createWriteStream(temp.file, {
    fd,
    encoding: "utf8",
    autoClose: true,
    flush: true,
    fs: streamFs,
  });
  return stream;
}

/**
 * Expand a leading `~` (or `~/`) in a filesystem path to the current user's
 * home directory, as a path in `alcove.yaml` is expanded
 * ({@link expandHomePrefix}): a bare `~` becomes the home directory and `~/x`
 * becomes `<home>/x`, any `..` kept for the system to resolve. Any other form
 * -- `~user` (another user's home; not resolved), an embedded `~`, or
 * `undefined` -- is returned unchanged. Node's `fs` does not expand `~`, and a
 * quoted or `--flag=~/path` argument reaches the CLI unexpanded.
 */
export function expandTilde(p: string): string;
export function expandTilde(p: string | undefined): string | undefined;
export function expandTilde(p: string | undefined): string | undefined {
  return p === undefined ? undefined : expandHomePrefix(p);
}
