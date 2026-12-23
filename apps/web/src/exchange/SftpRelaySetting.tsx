import { useState } from "react";

import { Button, Group, Stack, Text, TextInput } from "@mantine/core";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  parseSftpRelayUrl,
  readSftpRelaySetting,
  writeSftpRelaySetting,
} from "@psi/transport/sftpRelaySetting";
import { SettingSummaryLine } from "@components/SettingSummaryLine";
import { useOpenCloseFocus } from "@components/useOpenCloseFocus";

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

function summaryOf(setting: SftpRelayRead): string {
  switch (setting.kind) {
    case "set":
      return `SFTP relay: ${sanitizeForDisplay(setting.url)}`;
    case "none":
      return "No SFTP relay set.";
    case "unreadable":
      return SFTP_RELAY_UNREADABLE;
  }
}

/**
 * This browser's own SFTP relay, kept in its storage for every exchange on
 * this site: one line until the user opens it, then the url field with Save.
 * Save refuses a blank url; Remove is the one way to clear the setting.
 * `onChange` gets the setting as it stands after each save or removal.
 */
export function SftpRelaySetting({
  onChange,
  intro = SFTP_RELAY_INTRO,
  read = readSftpRelaySetting,
  write = writeSftpRelaySetting,
}: {
  onChange?: (setting: SftpRelayRead) => void;
  /** What the relay is for, where the SFTP server is not the user's own. */
  intro?: string;
  /** @internal */
  read?: () => SftpRelayRead;
  /** @internal */
  write?: (url: string | undefined) => void;
}) {
  const [setting, setSetting] = useState(read);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const { fieldRef, actionRef, focusFieldNext, focusActionNext } =
    useOpenCloseFocus<HTMLInputElement>();

  const store = (url: string | undefined): boolean => {
    try {
      write(url);
    } catch (thrown) {
      setError(
        "This browser did not save the SFTP relay: " +
          sanitizeForDisplay(
            thrown instanceof Error ? thrown.message : String(thrown),
          ),
      );
      return false;
    }
    const stored = read();
    setSetting(stored);
    onChange?.(stored);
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
        <TextInput
          ref={fieldRef}
          label="SFTP relay url"
          description="For example: wss://relay.example.org/sftp"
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
        summary={summaryOf(setting)}
        isSet={setting.kind !== "none"}
        settingName="SFTP relay"
        setLabel="Set the SFTP relay"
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
