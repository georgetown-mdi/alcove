import { Stack } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  SftpFolderField,
  SftpOwnFolderField,
  SftpPortField,
  SftpServerAddressField,
  SftpServerFingerprintField,
  SftpUsernameField,
  SplitDirectoryField,
} from "@components/SftpServerFields";

import { hostedSftpPasted } from "@exchange/hostedSftpConnection";

import { SftpSignInFields } from "./SftpSignInFields";

import type { EndpointDirectories } from "@alcove/exchange-file/invitationFileHandling";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "@exchange/hostedSftpConnection";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/** The fingerprint field's description. */
const SERVER_FINGERPRINT_DESCRIPTION =
  "Optional. It starts with SHA256:. Separate several with commas. Leave it " +
  "blank to check the server's fingerprint when the exchange runs.";

/** The server, port and folder fields' description where an invitation
 * names them. */
const FROM_INVITATION_DESCRIPTION = "From your partner's invitation.";

/**
 * The SFTP connection a one-off browser run uses, and what it signs in with,
 * its own prop so the caller can hold it apart from the connection values.
 * Where `fixed`, a started exchange took them, and nothing changes.
 */
export function HostedSftpConnectionFields({
  values,
  errors,
  onChange,
  signIn,
  onSignInChange,
  fixed = false,
  locatorFixed = false,
  directories,
}: {
  values: HostedSftpConnectionValues;
  errors: HostedSftpConnectionErrors;
  onChange: (change: Partial<HostedSftpConnectionValues>) => void;
  signIn: SftpSignIn;
  onSignInChange: (signIn: SftpSignIn) => void;
  fixed?: boolean;
  /** Fixes the server, port and directory alone, as an invitation names them,
   * and shows the server and directory escaped for display. */
  locatorFixed?: boolean;
  /** This party's two folders, shown fixed and escaped in place of the
   * directory, where an invitation names separate ones. */
  directories?: EndpointDirectories;
}) {
  const separate = values.outboundPath !== undefined;
  return (
    <Stack gap="sm">
      <SftpServerAddressField
        {...(locatorFixed && { description: FROM_INVITATION_DESCRIPTION })}
        value={locatorFixed ? sanitizeForDisplay(values.host) : values.host}
        error={errors.host}
        liveError
        readOnly={fixed || locatorFixed}
        onChange={(host) => onChange({ host })}
        onPastedAddress={(pasted) => onChange(hostedSftpPasted(pasted))}
      />
      <SftpPortField
        {...(locatorFixed && { description: FROM_INVITATION_DESCRIPTION })}
        value={locatorFixed && values.port === "" ? "22" : values.port}
        error={errors.port}
        liveError
        readOnly={fixed || locatorFixed}
        onChange={(port) => onChange({ port })}
      />
      {directories === undefined ? (
        <SftpFolderField
          separate={separate}
          description={
            locatorFixed
              ? values.path === ""
                ? "From your partner's invitation: the account's home folder."
                : FROM_INVITATION_DESCRIPTION
              : separate
                ? undefined
                : "Optional. The account's home folder when blank."
          }
          value={locatorFixed ? sanitizeForDisplay(values.path) : values.path}
          error={errors.path}
          liveError
          readOnly={fixed || locatorFixed}
          onChange={(path) => onChange({ path })}
        />
      ) : (
        <>
          <SftpFolderField
            separate
            description={FROM_INVITATION_DESCRIPTION}
            value={sanitizeForDisplay(directories.inboundPath)}
            readOnly
          />
          <SftpOwnFolderField
            description={FROM_INVITATION_DESCRIPTION}
            value={sanitizeForDisplay(directories.outboundPath)}
            readOnly
          />
        </>
      )}
      {!locatorFixed && (
        <SplitDirectoryField
          value={values.outboundPath}
          error={errors.outboundPath}
          liveError
          fixed={fixed}
          onChange={(outboundPath) => onChange({ outboundPath })}
        />
      )}
      <SftpUsernameField
        value={values.username}
        error={errors.username}
        liveError
        readOnly={fixed}
        onChange={(username) => onChange({ username })}
      />
      <SftpSignInFields
        signIn={signIn}
        onChange={onSignInChange}
        savedWithExchange
        fixed={fixed}
      />
      <SftpServerFingerprintField
        description={SERVER_FINGERPRINT_DESCRIPTION}
        value={values.hostKeyFingerprint}
        error={errors.hostKeyFingerprint}
        liveError
        readOnly={fixed}
        onChange={(hostKeyFingerprint) => onChange({ hostKeyFingerprint })}
      />
    </Stack>
  );
}
