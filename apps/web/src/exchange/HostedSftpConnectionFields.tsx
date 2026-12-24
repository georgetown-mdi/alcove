import { useState } from "react";

import { PasswordInput, Stack, TextInput } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  OWN_FOLDER_LABEL,
  PARTNER_FOLDER_LABEL,
} from "@recurring/managedDetailModel";

import {
  SplitDirectoryField,
  firstFolderLabel,
} from "@console/SplitDirectoryField";

import type { EndpointDirectories } from "@alcove/core/config/invitationFileHandling";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "./hostedSftpConnection";

/** The password field's description. */
export const RUN_PASSWORD_DESCRIPTION =
  "Used for this run only. Alcove does not save it.";

/** The fingerprint field's description. */
export const SERVER_FINGERPRINT_DESCRIPTION =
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
  const namesSeparateFolders = values.outboundPath.trim() !== "";
  const [separateChosen, setSeparateChosen] = useState(namesSeparateFolders);
  const separate = fixed ? namesSeparateFolders : separateChosen;
  return (
    <Stack gap="sm">
      <TextInput
        label="SFTP server"
        description={
          locatorFixed
            ? FROM_INVITATION_DESCRIPTION
            : "For example: sftp.example.org"
        }
        value={locatorFixed ? sanitizeForDisplay(values.host) : values.host}
        error={errors.host}
        readOnly={fixed || locatorFixed}
        autoComplete="off"
        onChange={(event) => onChange({ host: event.currentTarget.value })}
      />
      <TextInput
        label="Port"
        description={
          locatorFixed
            ? FROM_INVITATION_DESCRIPTION
            : "Optional. 22 when blank."
        }
        inputMode="numeric"
        value={locatorFixed && values.port === "" ? "22" : values.port}
        error={errors.port}
        readOnly={fixed || locatorFixed}
        autoComplete="off"
        onChange={(event) => onChange({ port: event.currentTarget.value })}
      />
      {directories === undefined ? (
        <TextInput
          label={firstFolderLabel(separate)}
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
          readOnly={fixed || locatorFixed}
          autoComplete="off"
          onChange={(event) => onChange({ path: event.currentTarget.value })}
        />
      ) : (
        <>
          <TextInput
            label={PARTNER_FOLDER_LABEL}
            description={FROM_INVITATION_DESCRIPTION}
            value={sanitizeForDisplay(directories.inboundPath)}
            readOnly
          />
          <TextInput
            label={OWN_FOLDER_LABEL}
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
          open={separateChosen}
          fixed={fixed}
          onOpenChange={setSeparateChosen}
          onChange={(outboundPath) => onChange({ outboundPath })}
        />
      )}
      <TextInput
        label="Username"
        value={values.username}
        error={errors.username}
        readOnly={fixed}
        autoComplete="off"
        onChange={(event) => onChange({ username: event.currentTarget.value })}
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
      <TextInput
        label="Server fingerprint"
        description={SERVER_FINGERPRINT_DESCRIPTION}
        value={values.hostKeyFingerprint}
        error={errors.hostKeyFingerprint}
        readOnly={fixed}
        autoComplete="off"
        onChange={(event) =>
          onChange({ hostKeyFingerprint: event.currentTarget.value })
        }
      />
    </Stack>
  );
}
