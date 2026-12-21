import { PRE_RUN_TRUST_FOOTER, settledTrustFooter } from "./trustFooter";

import type {
  ConnectionEndpointRequest,
  GeneratedInvitation,
} from "@psi/invitation";
import type { ExchangeFileConnection, ExchangeFileInput } from "@alcove/core";
import type { JobCommandLineSftpServer } from "@jobContract/intentSchemas";
import type { PartnerResult } from "./trustFooter";
import type { Transport } from "@psi/transportChooser";

/**
 * The pure model behind the save-exchange-file surface: the transport-specific
 * copy, the field the operator authors and its validation, the download
 * filename, and the single derivation that turns the authored locator into BOTH
 * the invitation's {@link ConnectionEndpointRequest} and the exchange file's
 * {@link ExchangeFileConnection}. Deriving both from one place is the invariant
 * that keeps the minted invitation code and the minted YAML pointing at the
 * same rendezvous. No React, no I/O -- the tested boundary for the surface.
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
 * remote directory; a shared-directory exchange needs only the directory both
 * parties can reach. Both are held here so the surface's single form model
 * holds whichever the transport uses; the validators read only the fields
 * their transport requires.
 */
export interface SaveExchangeFields {
  /** SFTP server host (SFTP only). */
  host: string;
  /** Remote directory on the SFTP server (SFTP only). */
  remoteDirectory: string;
  /** Shared directory both parties reach (filedrop only). */
  sharedDirectory: string;
}

/** An empty field set -- the surface's initial state before the operator
 * authors the locator. */
export const EMPTY_SAVE_FIELDS: SaveExchangeFields = {
  host: "",
  remoteDirectory: "",
  sharedDirectory: "",
};

/** The lead paragraph naming the chosen transport; the terms are identical to a
 * browser exchange, only the transport differs. */
export function saveLeadCopy(transport: CliTransport): string {
  const over = transport === "sftp" ? "over SFTP" : "over a shared folder";
  return (
    `You chose to run this exchange ${over} with the Alcove command-line ` +
    "tool. The linkage terms inside the exchange file are identical to a " +
    "browser exchange - only the transport differs."
  );
}

/**
 * What the save surface shows. Over an `alcove.yaml` kept in the working
 * folder (`overKeptConfiguration`: before the mint, the folder holds one;
 * after it, the mint ran over one), the file sets the connection and the
 * settings, so the surface offers no endpoint fields and no lead copy, and
 * shows the file's settings in their place; after such a mint it offers no
 * create button either, since nothing on it applies to the files.
 */
export interface SaveSurfaceShape {
  heading: string;
  /** The lead paragraph, or undefined where none applies. */
  lead: string | undefined;
  /** Whether the endpoint fields are offered. */
  endpointFields: boolean;
  /** Whether the kept file's settings are shown. */
  keptSettings: boolean;
  /** The create button's label, or undefined where none is offered. */
  createButton: string | undefined;
}

/** The {@link SaveSurfaceShape} for the surface's state. */
export function saveSurfaceShape({
  transport,
  workingFolder,
  overKeptConfiguration,
  saved,
}: {
  transport: CliTransport;
  workingFolder: boolean;
  overKeptConfiguration: boolean;
  saved: boolean;
}): SaveSurfaceShape {
  if (workingFolder && overKeptConfiguration)
    return saved
      ? {
          heading: "Your invitation is ready",
          lead: undefined,
          endpointFields: false,
          keptSettings: true,
          createButton: undefined,
        }
      : {
          heading: "Create the invitation",
          lead: undefined,
          endpointFields: false,
          keptSettings: true,
          createButton: "Create the invitation",
        };
  return {
    heading: workingFolder
      ? "Create your exchange files"
      : "Save your exchange file",
    lead: saveLeadCopy(transport),
    endpointFields: true,
    keptSettings: false,
    createButton: workingFolder
      ? "Create exchange files"
      : "Save exchange file",
  };
}

/** The info-alert copy about credentials: SFTP credentials are never stored in
 * this file -- the operator fills in the SSH username and points the config at
 * a key or password (an `@file` reference) before running; the Alcove key
 * file the printed command provisions holds only the exchange's shared
 * secret. A shared-directory exchange has no credentials at all, only the
 * directory both parties can reach. */
export function credentialAlertCopy(transport: CliTransport): string {
  return transport === "sftp"
    ? "Credentials are never stored in this file. You fill in the SSH " +
        "username and point the config at your key or password (an @file " +
        "reference) before running - the Alcove key file holds only the " +
        "exchange secret, provisioned by the command below."
    : "A shared-folder exchange has no credentials at all. The file " +
        "names only the folder both parties can reach.";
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

/** The explicit channel-capability statement: the file runs in the
 * command-line tool. A hosted browser runs SFTP itself, so an SFTP file is the
 * operator's choice rather than the browser's limit. */
export function saveCapabilityCopy(transport: CliTransport): string {
  if (transport === "sftp")
    return "This file runs the SFTP exchange in the Alcove command-line tool, not in this browser.";
  return (
    "This browser does not run shared-folder exchanges; this file runs in " +
    "the Alcove command-line tool."
  );
}

/** The closing operator instructions per the mockup, naming the rendezvous the
 * tool exchanges protocol messages through. */
export function saveClosingCopy(
  fields: SaveExchangeFields,
  transport: CliTransport,
): string {
  const where =
    transport === "sftp"
      ? "on the machine that reaches your SFTP server"
      : "on a machine that reaches the shared folder";
  const through =
    transport === "sftp" ? fields.remoteDirectory : fields.sharedDirectory;
  // The SFTP remote directory is optional; fall back to a generic phrase when
  // it is blank so the sentence still reads (a filedrop directory is required).
  const throughClause = through.trim() === "" ? "the shared location" : through;
  return (
    `Run it with the Alcove command-line tool ${where}. Your partner ` +
    "accepts with the same invitation and their own exchange file; the " +
    `tool exchanges protocol messages through ${throughClause} and writes ` +
    "the same three result files you would download here."
  );
}

/** One invalid field on the save surface: the field key and the message. */
interface SaveExchangeError {
  field: "host" | "remoteDirectory" | "sharedDirectory";
  message: string;
}

/**
 * Validate the authored fields for the chosen transport, returning the first
 * blocking error or `undefined` when the fields are savable. SFTP requires a
 * non-empty host; a remote directory is optional (the CLI defaults it).
 * Filedrop requires an absolute shared directory (an exchange with no host has
 * only the directory to locate it).
 */
export function saveExchangeError(
  transport: CliTransport,
  fields: SaveExchangeFields,
): SaveExchangeError | undefined {
  if (transport === "sftp") {
    if (fields.host.trim() === "")
      return { field: "host", message: "Enter the SFTP server host." };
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

/**
 * The invitation endpoint request the authored locator maps to -- the same
 * sftp/filedrop locator fields the exchange file's connection holds, so the
 * code and the YAML point at one rendezvous. An empty optional directory is
 * omitted (the CLI defaults it) rather than sent as an empty string the
 * endpoint schema would reject.
 */
export function endpointRequestFor(
  transport: CliTransport,
  fields: SaveExchangeFields,
): ConnectionEndpointRequest & ExchangeFileConnection {
  if (transport === "sftp") {
    const path = fields.remoteDirectory.trim();
    return {
      channel: "sftp",
      host: fields.host.trim(),
      ...(path === "" ? {} : { path }),
    };
  }
  return { channel: "filedrop", path: fields.sharedDirectory.trim() };
}

/** The SFTP server a console invitation for a command-line run names: the
 * same host and directory {@link endpointRequestFor} reads. */
export function commandLineSftpServer(
  fields: SaveExchangeFields,
): JobCommandLineSftpServer {
  const endpoint = endpointRequestFor("sftp", fields);
  if (endpoint.channel !== "sftp") throw new Error("an sftp endpoint");
  return {
    host: endpoint.host,
    ...(endpoint.path !== undefined ? { path: endpoint.path } : {}),
  };
}

/**
 * Assemble the exchange-file input from the minted invitation and the authored
 * locator. The connection holds the SAME host/path {@link endpointRequestFor}
 * put in the token; the linkage terms, metadata, standardization, and disclosed
 * payload columns are read off the invitation the code was minted from, so the
 * config and the token agree by derivation rather than by a parallel rebuild.
 */
export function exchangeFileInputFor(
  transport: CliTransport,
  fields: SaveExchangeFields,
  invitation: GeneratedInvitation,
): ExchangeFileInput {
  // The file's connection IS the endpoint request -- one derivation, so the
  // code and the config cannot point at different rendezvous.
  const connection: ExchangeFileConnection = endpointRequestFor(
    transport,
    fields,
  );
  return {
    connection,
    linkageTerms: invitation.linkageTerms,
    ...(invitation.metadata !== undefined
      ? { metadata: invitation.metadata }
      : {}),
    ...(invitation.standardization !== undefined
      ? { standardization: invitation.standardization }
      : {}),
    // The local own-column and matched-key choices the mint decided against
    // these terms, so the saved file writes the result the operator authored in
    // the browser.
    ...(invitation.includeOwnColumns !== undefined
      ? { includeOwnColumns: invitation.includeOwnColumns }
      : {}),
    ...(invitation.includeMatchingKey !== undefined
      ? { includeMatchingKey: invitation.includeMatchingKey }
      : {}),
  };
}

/** The console's credential note: the `alcove.yaml` it writes into the
 * working folder names the server and directory and no sign-in. */
export const WORKING_FOLDER_CREDENTIAL_COPY =
  "The console writes the server and directory into alcove.yaml in your " +
  "working folder, and no username or credential. You add those before " +
  "you run it.";

/** What the operator does with the console's files before running them. */
export const WORKING_FOLDER_RUN_COPY =
  "Add your SSH username and your key or password (an @file reference) to " +
  "the server block of alcove.yaml. Then run this command from your " +
  "working folder, with your input file's path in place of its name if " +
  "the file is in another folder:";

/** What the operator does before running an exchange whose `alcove.yaml` was
 * already in the working folder: the file holds its own connection and
 * settings, so there is nothing for the console to ask them to add. */
export const WORKING_FOLDER_KEPT_RUN_COPY =
  "Run this command from your working folder, with your input file's path " +
  "in place of its name if the file is in another folder:";

/** The note for a run that signs: the console's `alcove.yaml` names the
 * signing identity at the console's own path. */
export const WORKING_FOLDER_SIGNING_IDENTITY_COPY =
  "alcove.yaml gives this console's path for your signing identity. Change " +
  "signing.identity_file to its path on the machine where you run alcove.";

/** The run command for the files the console wrote into the working folder,
 * which `alcove exchange` reads by default, naming the input file: a name
 * starting with `-` is given a leading `./`, so the CLI reads it as a file
 * rather than a flag. */
export function workingFolderRunCommand(inputName: string): string {
  const positional = inputName.startsWith("-") ? `./${inputName}` : inputName;
  return `alcove exchange ${positional}`;
}

/** The one copyable run command the surface offers, naming the JUST-minted
 * exchange file so the command runs as printed instead of falling back to the
 * CLI's default `./alcove.yaml`. Takes the filename rather than a `Date` so a
 * re-save's new date always flows through {@link exchangeFileName} once, at
 * the mint site, rather than being recomputed (and risking drift) here.
 * Saving the invitation to a file keeps it out of the shell history (the
 * `@file` reference reads it back). */
export function runCommand(fileName: string): string {
  return (
    `alcove exchange your-data.csv --config-file ${fileName} ` +
    '--invitation "@invitation.txt"'
  );
}
