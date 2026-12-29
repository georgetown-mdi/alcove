import { useState } from "react";

import { Alert, Button, Radio, TextInput } from "@mantine/core";

import { SFTP_RELAY_BLANK_SAVE, SFTP_RELAY_INTRO } from "@web/SftpRelaySetting";
import {
  parseSftpRelayUrl,
  readSftpRelaySetting,
} from "@psi/transport/sftpRelaySetting";
import styles from "@styles/app.module.css";

import { SIDE_LABELS } from "./managedDetailModel";

import type { ManagedExchangeSide } from "@psi/managed/managedExchangeRecord";
import type { ManagedPairSftpAnswer } from "@psi/managed/managedCommandLineImport";
import type { SftpRelayRead } from "@psi/transport/sftpRelaySetting";

/** The heading of the question an SFTP pair import stops to ask. */
export const SFTP_RELAY_IMPORT_TITLE =
  "Choose how this browser runs this SFTP exchange";

/** What the question says before its fields. */
export const SFTP_RELAY_IMPORT_LEAD =
  `This exchange runs over SFTP. ${SFTP_RELAY_INTRO} Enter its url, and ` +
  "choose which side of the exchange you are on.";

/** The refusal of an answer with no side chosen. */
export const SFTP_SIDE_MISSING =
  "Choose which side of the exchange you are on.";

/** The url the question starts with: the configuration's relay, else this
 * browser's SFTP relay setting, else none. */
export function sftpImportRelayPrefill(
  configurationRelay: string | undefined,
  setting: SftpRelayRead,
): string {
  if (configurationRelay !== undefined) return configurationRelay;
  return setting.kind === "set" ? setting.url : "";
}

/**
 * The question a command-line pair that runs over SFTP stops on: the SFTP
 * relay this browser reaches the server through, pre-filled from the
 * configuration's `connection.sftp_relay`, else from this browser's setting,
 * and this party's side, which the configuration does not state. The url is
 * judged by the rule the SFTP relay setting applies; the answer is not given
 * without a url and a side.
 */
export function ImportSftpRelayQuestion({
  configurationRelay,
  onAnswer,
  onCancel,
  read = readSftpRelaySetting,
}: {
  /** The configuration's `connection.sftp_relay`, if it names one. */
  configurationRelay: string | undefined;
  onAnswer: (answer: ManagedPairSftpAnswer) => void;
  onCancel: () => void;
  /** @internal */
  read?: () => SftpRelayRead;
}) {
  const [text, setText] = useState(() =>
    sftpImportRelayPrefill(configurationRelay, read()),
  );
  const [side, setSide] = useState<ManagedExchangeSide>();
  const [urlError, setUrlError] = useState<string>();
  const [sideError, setSideError] = useState<string>();

  function submit() {
    const entry = parseSftpRelayUrl(text);
    const url = entry.ok ? entry.url : undefined;
    setUrlError(
      entry.ok
        ? url === undefined
          ? SFTP_RELAY_BLANK_SAVE
          : undefined
        : entry.message,
    );
    setSideError(side === undefined ? SFTP_SIDE_MISSING : undefined);
    if (url === undefined || side === undefined) return;
    onAnswer({ relayUrl: url, side });
  }

  return (
    <Alert
      color="warn"
      role="presentation"
      title={SFTP_RELAY_IMPORT_TITLE}
      mb="sm"
    >
      <p className={styles.small}>{SFTP_RELAY_IMPORT_LEAD}</p>
      <TextInput
        label="SFTP relay url"
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        error={urlError}
        mb="sm"
      />
      <Radio.Group
        label="Your side"
        value={side ?? null}
        onChange={(value) => setSide(value)}
        error={sideError}
        mb="sm"
      >
        <Radio value="inviter" label={SIDE_LABELS.inviter} mt="xs" />
        <Radio value="acceptor" label={SIDE_LABELS.acceptor} mt="xs" />
      </Radio.Group>
      <div className={styles.savedRowActions}>
        <Button variant="default" onClick={submit}>
          Import exchange
        </Button>
        <Button variant="subtle" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Alert>
  );
}
