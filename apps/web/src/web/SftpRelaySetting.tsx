import { useState } from "react";

import { Button, Group, Stack, Text, TextInput } from "@mantine/core";
import { SFTP_RELAY_URL_EXAMPLE } from "@alcove/connection-settings/sftpRelayUrl";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  parseSftpRelayUrl,
  writeSftpRelaySetting,
} from "@psi/transport/sftpRelaySetting";
import { SettingSummaryLine } from "@components/SettingSummaryLine";
import { useOpenCloseFocus } from "@components/useOpenCloseFocus";

import styles from "@styles/app.module.css";

import type { SFTPEndpoint } from "@alcove/exchange-file/invitation";
import type { SftpRelayRead } from "@psi/transport/sftpRelaySetting";

/** What the relay is for, beside the setting. */
export const SFTP_RELAY_INTRO =
  "This browser reaches your SFTP server through an SFTP relay your " +
  "organization runs.";

/** The line where the stored setting cannot be read. */
export const SFTP_RELAY_UNREADABLE =
  "This browser's SFTP relay setting could not be read. Choose Change to " +
  "set it again, or Remove to clear it.";

/** The refusal of a Save with no url, where a setting is stored to remove. */
export const SFTP_RELAY_BLANK_SAVE_STORED =
  "Enter the SFTP relay url. To clear the setting, choose Cancel, then Remove.";

/** The refusal of a Save with no url, where none is stored. */
export const SFTP_RELAY_BLANK_SAVE = "Enter the SFTP relay url.";

/** The step after a save or a removal the browser refused. */
const ALLOW_STORAGE_STEP = "Allow this site to store data, then try again.";

/** What a save or a removal that failed states: `notDone`, the browser's own
 * reason, and the step. */
function storageFailure(notDone: string, thrown: unknown): string {
  const reason = sanitizeForDisplay(
    thrown instanceof Error ? thrown.message : String(thrown),
  ).replace(/\.$/, "");
  return `${notDone} (${reason}). ${ALLOW_STORAGE_STEP}`;
}

function summaryOf(
  setting: SftpRelayRead,
  invitation: InvitationSftpServer | undefined,
): string {
  switch (setting.kind) {
    case "set": {
      const relay = `SFTP relay: ${sanitizeForDisplay(setting.url)}`;
      if (invitation === undefined) return relay;
      return invitation.relayUrl === undefined
        ? `${relay}, yours.`
        : `${relay}, yours instead of the invitation's.`;
    }
    case "none":
      return invitation?.relayUrl === undefined
        ? "No SFTP relay set."
        : `SFTP relay: ${sanitizeForDisplay(invitation.relayUrl)}, from your ` +
            "partner's invitation.";
    case "unreadable":
      return SFTP_RELAY_UNREADABLE;
  }
}

/** What an accepted invitation states of its server. */
type InvitationSftpServer = Pick<SFTPEndpoint, "host" | "port" | "relayUrl">;

/** What the open field says of an invitation's relay. */
function invitationRelayUse({ host, port }: InvitationSftpServer): string {
  return (
    "Used for this exchange only. The relay must lead to " +
    `${sanitizeForDisplay(host)}, port ${port ?? 22}. `
  );
}

/**
 * The SFTP relay a person gives: one line until they open it, then the url
 * field with Save, under that line where the invitation names a relay. Save
 * refuses a blank url; Remove is the one way to clear the setting. An
 * inviter's is kept in this browser's storage for the invitations created in
 * it. With `invitation`, it is for that exchange alone and nothing is stored;
 * where none is given, the line names the invitation's relay.
 * `setting` is the one the run dials by, held by the caller and never read from
 * storage here: another tab can change what is stored, and the line names the
 * relay the run uses. `onChange` gets each save or removal once it is stored.
 */
export function SftpRelaySetting({
  setting,
  onChange,
  intro = SFTP_RELAY_INTRO,
  invitation,
  write = writeSftpRelaySetting,
}: {
  setting: SftpRelayRead;
  onChange: (setting: SftpRelayRead) => void;
  /** What the relay is for, where the SFTP server is not the user's own. */
  intro?: string;
  /** The accepted invitation's server, whose relay this one replaces for this
   * party alone. */
  invitation?: InvitationSftpServer;
  /** @internal */
  write?: (url: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const { fieldRef, actionRef, focusFieldNext, focusActionNext } =
    useOpenCloseFocus<HTMLInputElement>();

  const store = (url: string | undefined): boolean => {
    try {
      if (invitation === undefined) write(url);
    } catch (thrown) {
      setError(
        storageFailure(
          url === undefined
            ? "The SFTP relay was not removed"
            : "This browser did not save the SFTP relay",
          thrown,
        ),
      );
      return false;
    }
    onChange(url === undefined ? { kind: "none" } : { kind: "set", url });
    return true;
  };

  if (open) {
    const save = () => {
      const entry = parseSftpRelayUrl(text);
      if (!entry.ok) {
        setError(entry.message);
        return;
      }
      if (entry.url === undefined) {
        setError(
          setting.kind === "none"
            ? SFTP_RELAY_BLANK_SAVE
            : SFTP_RELAY_BLANK_SAVE_STORED,
        );
        return;
      }
      if (!store(entry.url)) return;
      focusActionNext();
      setOpen(false);
    };
    return (
      <Stack gap="sm">
        {invitation?.relayUrl !== undefined && (
          <Text size="sm" className={styles.wrapLongText}>
            {summaryOf(setting, invitation)}
          </Text>
        )}
        <TextInput
          ref={fieldRef}
          label="SFTP relay url"
          description={
            (invitation === undefined ? "" : invitationRelayUse(invitation)) +
            `For example: ${SFTP_RELAY_URL_EXAMPLE}`
          }
          descriptionProps={{ className: styles.wrapLongText }}
          value={text}
          error={error}
          errorProps={{ role: "alert" }}
          autoComplete="off"
          onChange={(event) => {
            setText(event.currentTarget.value);
            setError(undefined);
          }}
        />
        <Group gap="sm">
          <Button size="xs" onClick={save}>
            Save
          </Button>
          <Button
            size="xs"
            variant="default"
            onClick={() => {
              setError(undefined);
              focusActionNext();
              setOpen(false);
            }}
          >
            Cancel
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <Stack gap="xs">
      <Text size="sm">{intro}</Text>
      <SettingSummaryLine
        summary={summaryOf(setting, invitation)}
        isSet={setting.kind !== "none"}
        settingName="SFTP relay"
        {...(invitation?.relayUrl === undefined
          ? { setLabel: "Set SFTP relay" }
          : {
              setLabel: "Use my own",
              setActionName: "Use my own SFTP relay",
            })}
        actionRef={actionRef}
        onOpen={() => {
          setText(setting.kind === "set" ? setting.url : "");
          setError(undefined);
          focusFieldNext();
          setOpen(true);
        }}
        onRemove={() => {
          focusActionNext();
          store(undefined);
        }}
      />
      {error !== undefined && (
        <Text size="sm" c="error" role="alert">
          {error}
        </Text>
      )}
    </Stack>
  );
}
