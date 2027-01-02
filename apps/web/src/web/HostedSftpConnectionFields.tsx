import { Stack } from "@mantine/core";

import {
  SftpFolderField,
  SftpPortField,
  SftpServerAddressField,
  SftpServerFingerprintField,
  SftpUsernameField,
  SplitDirectoryField,
} from "@components/SftpServerFields";

import { hostedSftpPasted } from "@exchange/hostedSftpConnection";

import { SftpSignInFields } from "./SftpSignInFields";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "@exchange/hostedSftpConnection";
import type { ReactNode } from "react";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/** The fingerprint field's description. */
const SERVER_FINGERPRINT_DESCRIPTION =
  "Optional. It starts with SHA256:. Separate several with commas. Leave it " +
  "blank to check the server's fingerprint when the exchange runs.";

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
  partnerServer,
}: {
  values: HostedSftpConnectionValues;
  errors: HostedSftpConnectionErrors;
  onChange: (change: Partial<HostedSftpConnectionValues>) => void;
  signIn: SftpSignIn;
  onSignInChange: (signIn: SftpSignIn) => void;
  fixed?: boolean;
  /** The server, port and folders an invitation names, shown in place of
   * their fields. */
  partnerServer?: ReactNode;
}) {
  const separate = values.outboundPath !== undefined;
  return (
    <Stack gap="sm">
      {partnerServer ?? (
        <>
          <SftpServerAddressField
            value={values.host}
            error={errors.host}
            liveError
            readOnly={fixed}
            onChange={(host) => onChange({ host })}
            onPastedAddress={(pasted) => onChange(hostedSftpPasted(pasted))}
          />
          <SftpPortField
            value={values.port}
            error={errors.port}
            liveError
            readOnly={fixed}
            onChange={(port) => onChange({ port })}
          />
          <SftpFolderField
            separate={separate}
            description={
              separate
                ? undefined
                : "Optional. The account's home folder when blank."
            }
            value={values.path}
            error={errors.path}
            liveError
            readOnly={fixed}
            onChange={(path) => onChange({ path })}
          />
          <SplitDirectoryField
            value={values.outboundPath}
            error={errors.outboundPath}
            liveError
            fixed={fixed}
            onChange={(outboundPath) => onChange({ outboundPath })}
          />
        </>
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
