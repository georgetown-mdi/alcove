import {
  bindPathHostSource,
  windowsPlaceholder,
} from "@alcove/printed-run-commands/handoffBindPaths";
import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";
import { PLACEHOLDER_SSH_USERNAME } from "@alcove/exchange-file/endpointProducer";
import { RETAIN_MODE_OPTIONS } from "@alcove/exchange-file/invitationFileHandling";
import { buildImageReference } from "@alcove/printed-run-commands/dockerRunCommand";
import { shellJoinCommand } from "@alcove/printed-run-commands/commandLineQuoting";

import {
  EXCHANGE_FOLDER_PLACEHOLDER,
  runLines,
} from "@psi/scheduledRunCommand";
import {
  hostKeyFingerprintEntries,
  sftpPortError,
  sftpServerAddressError,
} from "@psi/sftpServerFields";
import { alcoveVersion } from "@utils/clientConfig";

import { PRE_RUN_TRUST_FOOTER, settledTrustFooter } from "./trustFooter";
import {
  hostedSftpFingerprintError,
  hostedSftpFolderErrors,
} from "./hostedSftpConnection";
import { INVITATION_FILE_NAME } from "./invitationFile";

import type {
  ExchangeFileConnection,
  ExchangeFileInput,
} from "@alcove/exchange-file/exchangeFile";
import type {
  FileDropEndpoint,
  SFTPEndpoint,
} from "@alcove/exchange-file/invitation";
import type { GeneratedInvitation } from "@psi/invitation";
import type { HostedSftpConnectionValues } from "./hostedSftpConnection";
import type { PartnerResult } from "./trustFooter";
import type { PastedSftpAddress } from "@psi/sftpServerFields";
import type { Transport } from "@psi/transportChooser";

/**
 * The pure model behind the save-exchange-file surface: the transport-specific
 * copy, the field the operator authors and its validation, the download
 * filename, and the single derivation that turns the authored locator into BOTH
 * the invitation's connection endpoint and the exchange file's
 * {@link ExchangeFileConnection}. Deriving both from one place is the invariant
 * that keeps the minted invitation code and the minted YAML pointing at the
 * same rendezvous; the username and the server's fingerprint are this party's
 * own and go into the file alone. No React, no I/O -- the tested boundary for
 * the surface.
 *
 * Only the two command-line transports reach this model; a `browser` transport
 * never routes here (its Create runs the live exchange). The functions accept
 * the narrowed CLI transport to make that unrepresentable.
 */

/** The command-line transports the save surface serves -- the file-sync
 * {@link Transport} values; `browser` and `webrtc` never route here. */
export type CliTransport = Extract<Transport, "sftp" | "filedrop">;

/**
 * The fields the operator authors on the save surface. SFTP needs a host and a
 * remote directory, or two; a shared-directory exchange needs only the
 * directory both parties can reach. Both are held here so the surface's single
 * form model holds whichever the transport uses; the validators read only the
 * fields their transport requires.
 */
export interface SaveExchangeFields {
  /** SFTP server address (SFTP only). */
  host: string;
  /** The SFTP server's port as typed (SFTP only). This, the
   * {@link username}, and the {@link hostKeyFingerprint} are optional: a blank
   * one is left out of the file and the invitation. */
  port: string;
  /** This party's SFTP account (SFTP only), for the file alone. */
  username: string;
  /** The server's fingerprints as typed (SFTP only), for the file alone. */
  hostKeyFingerprint: string;
  /** Remote directory on the SFTP server (SFTP only). With an
   * {@link outboundDirectory} it is the one the partner writes to. */
  remoteDirectory: string;
  /** The remote directory this party writes to (SFTP only); undefined unless
   * the SFTP step uses separate folders. */
  outboundDirectory: string | undefined;
  /** Whether the SFTP step keeps every exchange file (SFTP only). */
  retainFiles: boolean;
  /** Shared directory both parties reach (filedrop only). */
  sharedDirectory: string;
}

/** An empty field set -- the surface's initial state before the operator
 * authors the locator. */
export const EMPTY_SAVE_FIELDS: SaveExchangeFields = {
  host: "",
  port: "",
  username: "",
  hostKeyFingerprint: "",
  remoteDirectory: "",
  outboundDirectory: undefined,
  retainFiles: false,
  sharedDirectory: "",
};

/** `fields` with the ones an address pasted into the server field states. */
export function saveFieldsPasted(
  fields: SaveExchangeFields,
  { directory, ...stated }: PastedSftpAddress,
): SaveExchangeFields {
  return {
    ...fields,
    ...stated,
    remoteDirectory: directory ?? fields.remoteDirectory,
  };
}

/** `fields` with the connection and the file handling the SFTP step holds for
 * a run in the browser. Where the step names no host, a host, port, username,
 * or fingerprint left blank there keeps the one in `fields`. */
export function saveFieldsFromSftpStep(
  fields: SaveExchangeFields,
  values: HostedSftpConnectionValues,
  retainFiles: boolean,
): SaveExchangeFields {
  const namesHost = values.host.trim() !== "";
  const stepOrKept = (
    key: "host" | "port" | "username" | "hostKeyFingerprint",
  ): string =>
    namesHost || values[key].trim() !== "" ? values[key] : fields[key];
  return {
    ...fields,
    host: stepOrKept("host"),
    port: stepOrKept("port"),
    username: stepOrKept("username"),
    hostKeyFingerprint: stepOrKept("hostKeyFingerprint"),
    remoteDirectory: values.path,
    outboundDirectory: values.outboundPath,
    retainFiles,
  };
}

/** Whether the saved file keeps every exchange file: chosen on the SFTP step,
 * or required by its separate folders. */
export function saveRetainsFiles(
  transport: CliTransport,
  fields: SaveExchangeFields,
): boolean {
  return (
    transport === "sftp" &&
    (fields.retainFiles || fields.outboundDirectory !== undefined)
  );
}

/** The lead paragraph naming the chosen transport. */
export function saveLeadCopy(transport: CliTransport): string {
  if (transport === "filedrop")
    return (
      "You chose to run this exchange over a shared folder with the Alcove " +
      "command-line tool."
    );
  return (
    "You chose to run this exchange over SFTP with the Alcove command-line " +
    "tool. The linkage terms inside the exchange file are identical to a " +
    "browser exchange - only the transport differs."
  );
}

/** What the operator adds to an SFTP file before running it: the key or
 * password, and the username where `fields` has none. The references are
 * quoted, as YAML refuses a bare `@`. */
export function credentialAlertCopy(fields: SaveExchangeFields): string {
  const credential =
    'add private_key: "@/path/to/key" or password: "@/path/to/password-file"';
  return fields.username.trim() !== ""
    ? "What is left to add to the file is your SFTP key or password: under " +
        `server, ${credential}.`
    : "What is left to add to the file is your SFTP username and your key or " +
        `password: under server, replace ${PLACEHOLDER_SSH_USERNAME} with the ` +
        `username and ${credential}.`;
}

/** The ledger footer on the inviter screen: the pre-run statement until a
 * result lands, then the settled one for what the partner got. */
export function liveRunLedgerFooter(
  serverJob: boolean,
  hasResult: boolean,
  partnerResult: PartnerResult,
): string {
  return hasResult
    ? settledTrustFooter(serverJob, partnerResult)
    : PRE_RUN_TRUST_FOOTER;
}

/** What an SFTP file does: a hosted browser runs SFTP itself, so the file is the
 * operator's choice rather than the browser's limit. One that keeps every
 * exchange file says so, since the SFTP step's control for it is not shown
 * here. */
export function saveCapabilityCopy(retainsFiles: boolean): string {
  return (
    "This file runs the SFTP exchange in the Alcove command-line tool, " +
    "not in this browser." +
    (retainsFiles
      ? " It keeps every exchange file on the server, and so does your " +
        "partner's side."
      : "")
  );
}

/** Where to run the saved file and what the run writes, and for SFTP the
 * folders the tool exchanges protocol messages through. */
export function saveClosingCopy(
  fields: SaveExchangeFields,
  transport: CliTransport,
): string {
  if (transport === "filedrop")
    return (
      "Run it on a machine that reaches the shared folder. Your partner " +
      "accepts with the same invitation and their own exchange file. The run " +
      "writes the same three result files you would download here."
    );
  const through =
    fields.outboundDirectory === undefined
      ? fields.remoteDirectory
      : `${fields.remoteDirectory} and ${fields.outboundDirectory}`;
  // The remote directory is optional; fall back to a generic phrase when it is
  // blank so the sentence still reads.
  const throughClause = through.trim() === "" ? "the shared location" : through;
  return (
    "Run it with the Alcove command-line tool on the machine that reaches " +
    "your SFTP server. Your partner accepts with the same invitation and " +
    "their own exchange file; the tool exchanges protocol messages through " +
    `${throughClause} and writes the same three result files you would ` +
    "download here."
  );
}

/** One invalid field on the save surface: the field key and the message. */
interface SaveExchangeError {
  field:
    | "host"
    | "port"
    | "remoteDirectory"
    | "outboundDirectory"
    | "hostKeyFingerprint"
    | "sharedDirectory";
  message: string;
}

/**
 * Validate the authored fields for the chosen transport, returning the first
 * blocking error or `undefined` when the fields are savable. SFTP requires a
 * host that is a server address alone, since the invitation holds it as
 * written; a remote directory is optional (the CLI defaults it) unless there
 * are two, which are both required and then checked as the SFTP step checks
 * them. A blank one has this page's own message, as the step's names a control
 * the page does not have. The port and the fingerprints are checked as the
 * SFTP step checks them.
 * Filedrop requires an absolute shared directory (an exchange with no host has
 * only the directory to locate it).
 */
export function saveExchangeError(
  transport: CliTransport,
  fields: SaveExchangeFields,
): SaveExchangeError | undefined {
  if (transport === "sftp") {
    const hostError = sftpServerAddressError(fields.host);
    if (hostError !== undefined) return { field: "host", message: hostError };
    const portError = sftpPortError(fields.port);
    if (portError !== undefined) return { field: "port", message: portError };
    if (fields.outboundDirectory !== undefined) {
      if (fields.remoteDirectory.trim() === "")
        return {
          field: "remoteDirectory",
          message: "Enter the folder your partner writes to.",
        };
      if (fields.outboundDirectory.trim() === "")
        return {
          field: "outboundDirectory",
          message: "Enter the folder you write to.",
        };
    }
    const folders = hostedSftpFolderErrors({
      path: fields.remoteDirectory,
      outboundPath: fields.outboundDirectory,
    });
    if (folders.path !== undefined)
      return { field: "remoteDirectory", message: folders.path };
    if (folders.outboundPath !== undefined)
      return { field: "outboundDirectory", message: folders.outboundPath };
    const fingerprintError = hostedSftpFingerprintError(
      fields.hostKeyFingerprint,
    );
    if (fingerprintError !== undefined)
      return { field: "hostKeyFingerprint", message: fingerprintError };
    return undefined;
  }
  const dir = fields.sharedDirectory.trim();
  if (dir === "")
    return {
      field: "sharedDirectory",
      message: "Enter the shared folder both parties can reach.",
    };
  if (!isAbsolutePath(dir))
    return {
      field: "sharedDirectory",
      message: "Enter an absolute path, e.g. /exchanges/alcove.",
    };
  return undefined;
}

/** Whether a path is absolute (POSIX `/...` or a Windows drive/UNC path). The
 * shared directory must be absolute so both parties resolve it identically. */
function isAbsolutePath(path: string): boolean {
  return (
    path.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith("\\\\")
  );
}

/** The download filename `alcove-exchange-<date>.yaml`, the date the local
 * calendar day of `at` (the moment the invitation and file are minted). Mirrors
 * the record-filename timestamp discipline: the stamp comes from the artifact's
 * own creation instant, so repeated saves after edits have distinct dates. */
export function exchangeFileName(at: Date): string {
  const year = at.getFullYear();
  const month = String(at.getMonth() + 1).padStart(2, "0");
  const day = String(at.getDate()).padStart(2, "0");
  return `alcove-exchange-${year}-${month}-${day}.yaml`;
}

/** The port an SFTP client dials where none is stated. */
const DEFAULT_SFTP_PORT = 22;

/** The port typed, or undefined where none is. */
function typedPort(fields: SaveExchangeFields): number | undefined {
  const port = fields.port.trim();
  return port === "" ? undefined : Number(port);
}

/**
 * The invitation endpoint request the authored locator maps to -- the same
 * sftp/filedrop locator fields the exchange file's connection holds, so the
 * code and the YAML point at one rendezvous. An empty optional directory is
 * omitted (the CLI defaults it) rather than sent as an empty string the
 * endpoint schema would reject, and so is the default port.
 */
export function endpointRequestFor(
  transport: CliTransport,
  fields: SaveExchangeFields,
): SFTPEndpoint | FileDropEndpoint {
  if (transport === "sftp") {
    const port = typedPort(fields);
    const path = fields.remoteDirectory.trim();
    const outboundPath = fields.outboundDirectory?.trim();
    return {
      channel: "sftp",
      host: fields.host.trim(),
      ...(port !== undefined && port !== DEFAULT_SFTP_PORT ? { port } : {}),
      ...(outboundPath !== undefined
        ? { inboundPath: path, outboundPath }
        : path === ""
          ? {}
          : { path }),
    };
  }
  return { channel: "filedrop", path: fields.sharedDirectory.trim() };
}

/** What the file states of the SFTP connection and the invitation does not:
 * the port typed, the default included, the username, and the server's
 * fingerprints. */
function sftpFileFields(
  fields: SaveExchangeFields,
): Pick<
  Extract<ExchangeFileConnection, { channel: "sftp" }>,
  "port" | "username" | "hostKeyFingerprint"
> {
  const port = typedPort(fields);
  const username = fields.username.trim();
  const fingerprints = hostKeyFingerprintEntries(fields.hostKeyFingerprint);
  return {
    ...(port !== undefined ? { port } : {}),
    ...(username !== "" ? { username } : {}),
    ...(fingerprints.length > 0
      ? {
          hostKeyFingerprint:
            fingerprints.length === 1 ? fingerprints[0] : fingerprints,
        }
      : {}),
  };
}

/**
 * Assemble the exchange-file input from the minted invitation and the authored
 * locator. The connection holds the SAME host/path {@link endpointRequestFor}
 * put in the token, with this party's own SFTP fields and the retain-mode
 * options where {@link saveRetainsFiles}; the linkage terms, metadata, standardization, and
 * disclosed payload columns are read off the invitation the code was minted
 * from, so the config and the token agree by derivation rather than by a
 * parallel rebuild.
 */
export function exchangeFileInputFor(
  transport: CliTransport,
  fields: SaveExchangeFields,
  invitation: GeneratedInvitation,
): ExchangeFileInput {
  // The file's connection starts from the endpoint request -- one derivation,
  // so the code and the config cannot point at different rendezvous.
  const endpoint = endpointRequestFor(transport, fields);
  const connection: ExchangeFileConnection =
    endpoint.channel === "sftp"
      ? {
          ...endpoint,
          ...sftpFileFields(fields),
          ...(saveRetainsFiles(transport, fields)
            ? { options: RETAIN_MODE_OPTIONS }
            : {}),
        }
      : endpoint;
  return {
    connection,
    linkageTerms: invitation.linkageTerms,
    ...(invitation.metadata !== undefined
      ? { metadata: invitation.metadata }
      : {}),
    ...(invitation.standardization !== undefined
      ? { standardization: invitation.standardization }
      : {}),
    // The local settings the mint decided against these terms, so the saved
    // file runs as the operator authored it in the browser.
    ...(invitation.includeOwnColumns !== undefined
      ? { includeOwnColumns: invitation.includeOwnColumns }
      : {}),
    ...(invitation.includeMatchingKey !== undefined
      ? { includeMatchingKey: invitation.includeMatchingKey }
      : {}),
    ...(invitation.allowedBlankColumns !== undefined
      ? { allowedBlankColumns: invitation.allowedBlankColumns }
      : {}),
  };
}

/** The `alcove` argv that runs the saved file `fileName` once, from the folder
 * holding it, the input, and the invitation, and writes its results there.
 * Reading the invitation from a file keeps it out of the shell history. */
function savedRunArgv(fileName: string): Array<string> {
  return [
    "alcove",
    "exchange",
    "your-data.csv",
    "./",
    "--config-file",
    fileName,
    "--invitation",
    `@${INVITATION_FILE_NAME}`,
  ];
}

/** The command an installed `alcove` runs the saved file with. The `@` argument
 * is quoted, since PowerShell reads a bare one as its own syntax. */
export function installedRunCommand(fileName: string): string {
  return shellJoinCommand(
    savedRunArgv(fileName),
    () => false,
    (token) => token.startsWith("@"),
  );
}

/** Why a shared folder on Windows has no Docker command, and how to get one:
 * the container reads the folder at the path the file names, so the file has to
 * name the path the command mounts the folder at. */
export const WINDOWS_PATH_NOT_OPENED_BY_IMAGE =
  "Alcove's Docker image cannot open a folder by its Windows path. To use " +
  "the image, choose Change, enter " +
  `${CONSOLE_MOUNT_POINTS.sharedFolder} as the shared folder, and save ` +
  "again: the command then has a place for your folder. Send your partner " +
  "the new invitation.";

/** A command running the image, and what to replace in it. */
interface ImageRunCommand {
  command: string;
  replace: string;
}

/** What to replace in an image command: the folder to run from, and the shared
 * folder where the command leaves it to be filled in. */
function replaceInImageCommand(
  runFolder: string,
  sharedFolder: string | undefined,
): string {
  return (
    `Replace ${runFolder} with the folder that holds those files` +
    (sharedFolder === undefined
      ? "."
      : `, and ${sharedFolder} with the shared folder.`)
  );
}

/** The commands that run a saved file, or why one is not shown. */
export interface SavedRunCommands {
  /** The image's command for Linux and macOS. */
  docker?: ImageRunCommand;
  /** The image's command for Windows, for a file that names the path the image
   * mounts a shared folder at. */
  dockerWindows?: ImageRunCommand;
  /** Why a command is not shown, and what to do. */
  notice?: string;
  installed?: string;
}

/**
 * The commands that run the saved file `fileName`. The image's command mounts
 * the shared folder at the path the file names. Windows has one only where that
 * path is the image's shared folder path, since a Windows command mounts no
 * other. An SFTP file has the installed command alone, since where its key or
 * password file is mounted is not known here.
 */
export function savedRunCommands(
  transport: CliTransport,
  fields: SaveExchangeFields,
  fileName: string,
  image: string = buildImageReference(alcoveVersion()),
): SavedRunCommands {
  const installed = installedRunCommand(fileName);
  if (transport === "sftp") return { installed };
  const folder = fields.sharedDirectory.trim();
  if (!folder.startsWith("/"))
    return { notice: WINDOWS_PATH_NOT_OPENED_BY_IMAGE, installed };
  const bindPaths = [{ path: folder, readOnly: false }];
  const lines = runLines({ argv: savedRunArgv(fileName), bindPaths, image });
  if (lines.kind === "withheld") return { notice: lines.notice };
  if (lines.dockerLinesNotice !== undefined)
    return { notice: lines.dockerLinesNotice, installed };
  const mountedFrom = bindPathHostSource(folder, bindPaths);
  const toFillIn = mountedFrom === folder ? undefined : mountedFrom;
  return {
    docker: {
      command: lines.runCommand,
      replace: replaceInImageCommand(EXCHANGE_FOLDER_PLACEHOLDER, toFillIn),
    },
    ...(folder === CONSOLE_MOUNT_POINTS.sharedFolder &&
    lines.windowsRunCommand !== undefined
      ? {
          dockerWindows: {
            command: lines.windowsRunCommand,
            replace: replaceInImageCommand(
              windowsPlaceholder(EXCHANGE_FOLDER_PLACEHOLDER),
              windowsPlaceholder(mountedFrom),
            ),
          },
        }
      : {}),
    installed,
  };
}
