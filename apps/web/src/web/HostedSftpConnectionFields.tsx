import { PasswordInput, Stack } from "@mantine/core";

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

import type { EndpointDirectories } from "@alcove/exchange-file/invitationFileHandling";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "@exchange/hostedSftpConnection";

/** The password field's description. */
export const RUN_PASSWORD_DESCRIPTION =
  "Used for this run only. Alcove does not save it.";

/** The fingerprint field's description. */
const SERVER_FINGERPRINT_DESCRIPTION =
  "Optional. It starts with SHA256:. Separate several with commas. Leave it " +
  "blank to check the server's key when the exchange runs.";

/** The server, port and folder fields' description where an invitation
 * names them. */
const FROM_INVITATION_DESCRIPTION = "From your partner's invitation.";

/**
 * The SFTP connection a one-off browser run uses, and the password it signs
 * in with. The password is its own prop so the caller can hold it apart from
 * the connection values. Its field is `new-password`, as the console's pasted
 * credential is: the value is the SFTP server's password, never one the
 * browser saved for this site. Where `fixed`, a started exchange took them,
 * and nothing changes.
 */
export function HostedSftpConnectionFields({
  values,
  errors,
  onChange,
  password,
  passwordError,
  onPasswordChange,
  fixed = false,
  locatorFixed = false,
  directories,
}: {
  values: HostedSftpConnectionValues;
  errors: HostedSftpConnectionErrors;
  onChange: (change: Partial<HostedSftpConnectionValues>) => void;
  password: string;
  passwordError?: string;
  onPasswordChange: (password: string) => void;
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
      <PasswordInput
        label="Password"
        description={RUN_PASSWORD_DESCRIPTION}
        value={password}
        error={passwordError}
        readOnly={fixed}
        autoComplete="new-password"
        visibilityToggleFocusable
        onChange={(event) => onPasswordChange(event.currentTarget.value)}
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
