import { Stack, Text } from "@mantine/core";

import { acceptorDirectories } from "@alcove/exchange-file/invitationFileHandling";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { OWN_FOLDER_LABEL, PARTNER_FOLDER_LABEL } from "@psi/sftpServerFields";
import { hostedSftpConnectionErrors } from "@exchange/hostedSftpConnection";
import styles from "@styles/app.module.css";

import { HostedSftpConnectionFields } from "./HostedSftpConnectionFields";
import { SftpRelaySetting } from "./SftpRelaySetting";

import type { SFTPEndpoint } from "@alcove/exchange-file/invitation";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "@exchange/hostedSftpConnection";
import type { SftpRelayRead } from "@psi/transport/sftpRelaySetting";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/** What the relay is for, on the accepting side. */
export const ACCEPTOR_SFTP_RELAY_INTRO =
  "This browser reaches your partner's SFTP server through an SFTP relay.";

/** The account fields the accepting operator types. */
export interface HostedSftpAccount {
  username: string;
  hostKeyFingerprint: string;
}

/** The hosted connection values for an invitation's SFTP server and the
 * account typed for it. */
export function acceptorHostedSftpValues(
  endpoint: SFTPEndpoint,
  account: HostedSftpAccount,
): HostedSftpConnectionValues {
  return {
    host: endpoint.host,
    port: endpoint.port === undefined ? "" : String(endpoint.port),
    path: endpoint.path ?? "",
    outboundPath: undefined,
    ...account,
  };
}

/** Shown below this party's own relay, where the invitation names one too. */
const OWN_RELAY_REPLACES_INVITATIONS =
  "This exchange uses your SFTP relay instead of the one your partner's " +
  "invitation names.";

/** What leads the block naming the partner's server. */
const PARTNER_SERVER_LEAD = "From your partner's invitation:";

/** The server an invitation names, as one block of text: its address, its port,
 * and the one folder or this party's two, each escaped for display. */
function PartnerSftpServer({ endpoint }: { endpoint: SFTPEndpoint }) {
  const directories = acceptorDirectories(endpoint);
  const folders: Array<[label: string, path: string | undefined]> =
    directories === undefined
      ? [["Folder", endpoint.path]]
      : [
          [PARTNER_FOLDER_LABEL, directories.inboundPath],
          [OWN_FOLDER_LABEL, directories.outboundPath],
        ];
  return (
    <div>
      <Text size="sm">{PARTNER_SERVER_LEAD}</Text>
      <dl className={styles.factLines}>
        <div>
          <dt>SFTP server address:</dt>{" "}
          <dd className={styles.mono}>{sanitizeForDisplay(endpoint.host)}</dd>
        </div>
        <div>
          <dt>Port:</dt> <dd className={styles.mono}>{endpoint.port ?? 22}</dd>
        </div>
        {folders.map(([label, path]) => (
          <div key={label}>
            <dt>{label}:</dt>{" "}
            {path === undefined ? (
              <dd>the account's home folder</dd>
            ) : (
              <dd className={styles.mono}>{sanitizeForDisplay(path)}</dd>
            )}
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * The hosted accept's SFTP card: the relay this browser dials, and the account
 * on the partner-named server. The server, port and directory, or the two
 * folders of a split endpoint, are the invitation's, shown as text; the username,
 * the password or key file, and the server fingerprint are given here. What the
 * run signs in with is held by the caller, apart from the other values, and
 * never stored.
 */
export function AcceptorHostedSftpCard({
  endpoint,
  account,
  signIn,
  ownRelay,
  onAccountChange,
  onSignInChange,
  onRelayChange,
}: {
  endpoint: SFTPEndpoint;
  account: HostedSftpAccount;
  signIn: SftpSignIn;
  /** This browser's own relay, as the run reads it. */
  ownRelay: SftpRelayRead;
  onAccountChange: (change: Partial<HostedSftpAccount>) => void;
  onSignInChange: (signIn: SftpSignIn) => void;
  onRelayChange: (setting: SftpRelayRead) => void;
}) {
  const values = acceptorHostedSftpValues(endpoint, account);
  const allErrors = hostedSftpConnectionErrors(values);
  // A field's error shows once something is typed in it; an empty field is
  // named by the launch gate's sentence instead.
  const errors: HostedSftpConnectionErrors = {
    ...(account.username.trim() !== "" &&
      allErrors.username !== undefined && { username: allErrors.username }),
    ...(account.hostKeyFingerprint.trim() !== "" &&
      allErrors.hostKeyFingerprint !== undefined && {
        hostKeyFingerprint: allErrors.hostKeyFingerprint,
      }),
  };
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <SftpRelaySetting
          setting={ownRelay}
          intro={ACCEPTOR_SFTP_RELAY_INTRO}
          invitationRelayUrl={endpoint.relayUrl}
          onChange={onRelayChange}
        />
        {ownRelay.kind === "set" && endpoint.relayUrl !== undefined && (
          <Text size="sm" c="dimmed">
            {OWN_RELAY_REPLACES_INVITATIONS}
          </Text>
        )}
      </Stack>
      <HostedSftpConnectionFields
        values={values}
        errors={errors}
        onChange={(change) =>
          onAccountChange({
            ...(change.username !== undefined && { username: change.username }),
            ...(change.hostKeyFingerprint !== undefined && {
              hostKeyFingerprint: change.hostKeyFingerprint,
            }),
          })
        }
        signIn={signIn}
        onSignInChange={onSignInChange}
        partnerServer={<PartnerSftpServer endpoint={endpoint} />}
      />
    </Stack>
  );
}
