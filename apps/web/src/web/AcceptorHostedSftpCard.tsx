import { Stack, Text } from "@mantine/core";

import { acceptorDirectories } from "@alcove/exchange-file/invitationFileHandling";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { hostedSftpConnectionErrors } from "@exchange/hostedSftpConnection";

import { HostedSftpConnectionFields } from "./HostedSftpConnectionFields";
import { SftpRelaySetting } from "./SftpRelaySetting";

import type {
  SftpRelayForExchange,
  SftpRelayRead,
} from "@psi/transport/sftpRelaySetting";
import type { SFTPEndpoint } from "@alcove/exchange-file/invitation";

import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "@exchange/hostedSftpConnection";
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

/** Where the relay this exchange dials comes from, below the setting. */
function relaySourceNote(
  relay: SftpRelayForExchange,
  invitationRelayUrl: string | undefined,
): string | undefined {
  if (relay.kind === "invitation")
    return (
      `Your partner's invitation names the SFTP relay ` +
      `${sanitizeForDisplay(relay.url)}. This exchange uses it unless you ` +
      "set your own."
    );
  if (relay.kind === "own" && invitationRelayUrl !== undefined)
    return (
      "This exchange uses your SFTP relay instead of the one your partner's " +
      "invitation names."
    );
  return undefined;
}

/**
 * The hosted accept's SFTP card: the relay this browser dials, and the account
 * on the partner-named server. The server, port and directory, or the two
 * folders of a split endpoint, are the invitation's, shown fixed; the username,
 * the password or key file, and the server fingerprint are given here. What the
 * run signs in with is held by the caller, apart from the other values, and
 * never stored.
 */
export function AcceptorHostedSftpCard({
  endpoint,
  account,
  signIn,
  relay,
  onAccountChange,
  onSignInChange,
  onRelayChange,
}: {
  endpoint: SFTPEndpoint;
  account: HostedSftpAccount;
  signIn: SftpSignIn;
  relay: SftpRelayForExchange;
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
  const note = relaySourceNote(relay, endpoint.relayUrl);
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <SftpRelaySetting
          intro={ACCEPTOR_SFTP_RELAY_INTRO}
          onChange={onRelayChange}
        />
        {note !== undefined && (
          <Text size="sm" c="dimmed">
            {note}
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
        locatorFixed
        directories={acceptorDirectories(endpoint)}
      />
    </Stack>
  );
}
