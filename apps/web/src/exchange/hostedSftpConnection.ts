/**
 * The hosted app's SFTP connection form: the server, port, directory and
 * username a one-off browser SFTP run connects with, and the server's
 * fingerprint where the operator has it. The password is not among these
 * values, which a page may keep between steps: it is typed at the run and
 * held apart from them (`HostedSftpConnectionFields`).
 */

import {
  RETAIN_MODE_OPTIONS,
  acceptorDirectories,
  withInvitationRetainMode,
} from "@alcove/core/config/invitationFileHandling";

import {
  SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT,
  fingerprintErrorFor,
  hostKeyFingerprintEntries,
  sftpPortError,
  sftpServerAddressError,
  sftpUsernameError,
  splitDirectoryError,
} from "@psi/sftpServerFields";

import type { InvitationToken } from "@alcove/core/config/invitation";
import type { PastedSftpAddress } from "@psi/sftpServerFields";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { SftpRelayForExchange } from "@psi/transport/sftpRelaySetting";

/** The form's field values, as typed. */
export interface HostedSftpConnectionValues {
  host: string;
  port: string;
  /** The directory both parties exchange through; blank is the account's
   * home directory. With an {@link outboundPath} it is the one this party
   * reads from and the partner writes to. */
  path: string;
  /** The directory this party writes to and the partner reads from;
   * undefined for one shared directory, blank where separate folders are
   * chosen and it is still to be filled in. */
  outboundPath: string | undefined;
  username: string;
  /** One fingerprint, or several separated by commas or spaces; blank to
   * check the server's key at the run. */
  hostKeyFingerprint: string;
  /** Set when the last server input was a refused paste: the field was cleared
   * rather than keep text that may hold a password. */
  hostPasteUnreadable?: boolean;
}

/** The form before the operator types anything. */
export const EMPTY_HOSTED_SFTP_CONNECTION: HostedSftpConnectionValues = {
  host: "",
  port: "",
  path: "",
  outboundPath: undefined,
  username: "",
  hostKeyFingerprint: "",
};

/** The change an address pasted into the server field makes: the fields it
 * states, or a refused one's cleared server field. */
export function hostedSftpPasted(
  pasted: PastedSftpAddress,
): Partial<HostedSftpConnectionValues> {
  if (pasted.kind === "refused") return { host: "", hostPasteUnreadable: true };
  return {
    host: pasted.host,
    hostPasteUnreadable: false,
    ...(pasted.port !== undefined && { port: pasted.port }),
    ...(pasted.username !== undefined && { username: pasted.username }),
    ...(pasted.directory !== undefined && { path: pasted.directory }),
  };
}

/** Each field's error, where it has one. */
export type HostedSftpConnectionErrors = Partial<
  Record<
    Exclude<keyof HostedSftpConnectionValues, "hostPasteUnreadable">,
    string
  >
>;

/** The errors the folders `values` name hold: none for one shared folder,
 * and for separate ones, a pair the connection schema refuses. */
export function hostedSftpFolderErrors(
  values: Pick<HostedSftpConnectionValues, "path" | "outboundPath">,
): Pick<HostedSftpConnectionErrors, "path" | "outboundPath"> {
  const errors: HostedSftpConnectionErrors = {};
  const path = values.path.trim();
  const outboundPath = values.outboundPath?.trim();
  if (outboundPath === undefined) return errors;
  const splitError = splitDirectoryError(path, outboundPath);
  if (splitError !== undefined)
    errors[splitError.field === "remoteDirectory" ? "path" : "outboundPath"] =
      splitError.message;
  if (outboundPath === "" && path === "")
    errors.path = SPLIT_DIRECTORY_BOTH_HALVES_REQUIREMENT;
  return errors;
}

/** The error of the server fingerprints as typed; none where they are
 * blank. */
export function hostedSftpFingerprintError(typed: string): string | undefined {
  return hostKeyFingerprintEntries(typed).length === 0
    ? undefined
    : fingerprintErrorFor(typed);
}

/** The errors `values` hold; empty when the connection can be built. */
export function hostedSftpConnectionErrors(
  values: HostedSftpConnectionValues,
): HostedSftpConnectionErrors {
  const errors: HostedSftpConnectionErrors = {};
  const hostError = sftpServerAddressError(
    values.host,
    values.hostPasteUnreadable,
  );
  if (hostError !== undefined) errors.host = hostError;
  const portError = sftpPortError(values.port);
  if (portError !== undefined) errors.port = portError;
  Object.assign(errors, hostedSftpFolderErrors(values));
  const usernameError = sftpUsernameError(values.username);
  if (usernameError !== undefined) errors.username = usernameError;
  const fingerprintError = hostedSftpFingerprintError(
    values.hostKeyFingerprint,
  );
  if (fingerprintError !== undefined)
    errors.hostKeyFingerprint = fingerprintError;
  return errors;
}

/**
 * The SFTP connection `values` describe, with no credential in it, or
 * undefined while a field has an error. With no fingerprint the connection
 * has no pin, so its first use checks the server's key with the operator
 * (`establishBrowserHostKeyTrust`).
 */
export function hostedSftpConnection(
  values: HostedSftpConnectionValues,
): SFTPConnectionConfig | undefined {
  if (Object.keys(hostedSftpConnectionErrors(values)).length > 0)
    return undefined;
  const port = values.port.trim();
  const path = values.path.trim();
  const outboundPath = values.outboundPath?.trim();
  const fingerprints = hostKeyFingerprintEntries(values.hostKeyFingerprint);
  return {
    channel: "sftp",
    server: {
      host: values.host.trim(),
      ...(port !== "" && { port: Number(port) }),
      ...(outboundPath !== undefined
        ? { inboundPath: path, outboundPath }
        : path !== "" && { path }),
      username: values.username.trim(),
      ...(fingerprints.length > 0 && { hostKeyFingerprint: fingerprints }),
    },
  };
}

/**
 * The SFTP connection a new invitation's run uses: the one `values` describe,
 * with retain mode on where the inviter keeps the exchange files or names
 * separate folders, which the connection schema takes only in retain mode.
 * Undefined while a field has an error.
 */
export function invitingHostedSftpConnection(
  values: HostedSftpConnectionValues,
  retainFiles: boolean,
): SFTPConnectionConfig | undefined {
  const connection = hostedSftpConnection(values);
  if (connection === undefined) return undefined;
  return retainFiles || connection.server.outboundPath !== undefined
    ? { ...connection, options: RETAIN_MODE_OPTIONS }
    : connection;
}

/**
 * The SFTP connection an accept of `token` runs on: the one `values`
 * describe, in the folders and the file handling the invitation states. A
 * single directory is the invitation's own text, spaces included, as the page
 * shows it. A split endpoint gives this party the inviter's folders swapped,
 * and leaves `values` with no single directory. Undefined while a field has
 * an error.
 */
export function acceptedHostedSftpConnection(
  values: HostedSftpConnectionValues,
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
): SFTPConnectionConfig | undefined {
  const connection = hostedSftpConnection(values);
  if (connection === undefined) return undefined;
  const endpoint = token.connectionEndpoint;
  return withInvitationRetainMode(
    {
      ...connection,
      server: {
        ...connection.server,
        ...(endpoint?.channel === "sftp" &&
          endpoint.path !== undefined && { path: endpoint.path }),
        ...acceptorDirectories(endpoint),
      },
    },
    token,
  );
}

/**
 * Why Create holds a hosted SFTP run, naming the relay or the SFTP card's
 * first field still to fill in or correct, in the card's reading order; the
 * sentence names the action, as it is also announced apart from the button.
 * Undefined when the run can be created.
 */
export function hostedSftpCreateHeld(
  values: HostedSftpConnectionValues,
  password: string,
  relaySet: boolean,
): string | undefined {
  if (!relaySet) return "Set the SFTP relay above to create the invitation.";
  const errors = hostedSftpConnectionErrors(values);
  const correct = "Correct the SFTP connection above to create the invitation.";
  if (values.host.trim() === "")
    return "Enter the SFTP server address above to create the invitation.";
  if (
    errors.host !== undefined ||
    errors.port !== undefined ||
    errors.path !== undefined ||
    errors.outboundPath !== undefined
  )
    return correct;
  if (errors.username !== undefined)
    return "Enter the username above to create the invitation.";
  if (password === "")
    return "Enter the password above to create the invitation.";
  if (errors.hostKeyFingerprint !== undefined) return correct;
  return undefined;
}

/**
 * Why "Start exchange" holds a hosted SFTP accept, whose server, port and
 * directory the invitation names: the relay first, then the account fields in
 * the card's reading order. Undefined when the run can start.
 */
export function hostedSftpStartHeld(
  values: HostedSftpConnectionValues,
  password: string,
  relay: SftpRelayForExchange,
): string | undefined {
  if (relay.kind === "none")
    return "Set the SFTP relay above to start the exchange.";
  if (relay.kind === "unreadable")
    return "Change or remove the SFTP relay setting above to start the exchange.";
  const errors = hostedSftpConnectionErrors(values);
  if (errors.username !== undefined)
    return "Enter the username above to start the exchange.";
  if (password === "") return "Enter the password above to start the exchange.";
  if (errors.hostKeyFingerprint !== undefined)
    return "Correct the server fingerprint above to start the exchange.";
  if (Object.keys(errors).length > 0)
    return "This invitation's SFTP server cannot be used. Ask your partner to send a new invitation.";
  return undefined;
}

/** The password field's error, where the run cannot start without one. */
export function runPasswordError(password: string): string | undefined {
  return password === ""
    ? "Enter the password for the SFTP account."
    : undefined;
}
