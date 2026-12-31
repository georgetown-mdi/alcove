import { useRef, useState } from "react";

import { Alert, Stack, Text, TextInput } from "@mantine/core";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  SftpFolderField,
  SftpOwnFolderField,
  SftpPortField,
  SftpServerAddressField,
  SftpUsernameField,
} from "@components/SftpServerFields";
import {
  managedSftpRunTarget,
  sameSftpServer,
} from "@psi/managed/managedExchangeRecord";
import { BusyButton } from "@components/BusyButton";
import { StatusRegion } from "@components/StatusRegion";
import { awaitsSftpServerKey } from "@psi/managed/managedRunHold";
import { hostedSftpPasted } from "@exchange/hostedSftpConnection";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import styles from "@styles/app.module.css";

import {
  SFTP_SETTINGS_FIELDS,
  sftpSettingsEdits,
  sftpSettingsErrors,
  sftpSettingsTextFrom,
} from "./managedSftpConnectionSettingsModel";
import { CHECK_SERVER_KEY_LABEL } from "./managedRunHoldModel";
import { useSeededForm } from "./useSeededForm";

import type {
  SftpSettingsErrors,
  SftpSettingsText,
} from "./managedSftpConnectionSettingsModel";
import type { ManagedExchangeLocalEditsSource } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedSftpKeyCheck } from "@psi/managed/managedSftpRun";

/** What the last save did, as the status line says it. */
const SAVED = "Connection settings saved.";
const SAVED_WITHOUT_SIGN_IN =
  "Connection settings saved. The sign-in for the old username is removed " +
  "from this browser, so the next run asks for one.";

/**
 * A saved SFTP exchange's Connection settings: its relay, server, port, folders
 * and username, each saved alone where it alone was typed. The folders are the
 * ones the exchange has, one or two. A save that names another server or port
 * drops the key confirmed for the old one, and this then asks about the new
 * server's (`onCheckServerKey`), as the button does while none is confirmed.
 */
export function ManagedSftpConnectionSettings({
  record,
  signInSaved,
  browserKeySaved,
  checkingKey,
  onSave,
  onCheckServerKey,
}: {
  record: ManagedExchangeRecord;
  /** Whether this browser holds a sign-in for the exchange. */
  signInSaved: boolean;
  /** Whether that is a key made in this browser. */
  browserKeySaved: boolean;
  /** Whether the server's key is being read or asked about. */
  checkingKey: boolean;
  onSave: (
    edits: ManagedExchangeLocalEditsSource,
  ) => Promise<ManagedExchangeRecord>;
  onCheckServerKey: () => Promise<ManagedSftpKeyCheck["kind"]>;
}) {
  const form = useSeededForm(record, sftpSettingsTextFrom);
  const { values } = form;
  const seedText = sftpSettingsTextFrom(form.seed);
  // Absent until a save is tried: the fields then show what is wrong with the
  // stored settings.
  const [readErrors, setReadErrors] = useState<SftpSettingsErrors>();
  const errors = readErrors ?? sftpSettingsErrors(seedText);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [check, setCheck] = useState<
    { kind: "confirmed" | "changed" } | { kind: "failed"; reason: string }
  >();
  const inputs = useRef<
    Partial<Record<keyof SftpSettingsText, HTMLInputElement | null>>
  >({});
  useAppShellUpdateHold(checkingKey, "edits");
  const removesSignIn =
    signInSaved && values.username.trim() !== seedText.username;

  function edit(fields: Partial<SftpSettingsText>) {
    form.edit(fields);
    setSaved(undefined);
    setCheck(undefined);
  }

  const field = (name: keyof SftpSettingsText) => ({
    value: values[name] ?? "",
    error: errors[name],
    onChange: (value: string) => edit({ [name]: value }),
    ref: (node: HTMLInputElement | null) => {
      inputs.current[name] = node;
    },
  });

  async function checkKey() {
    setCheck(undefined);
    try {
      const kind = await onCheckServerKey();
      setCheck(kind === "declined" ? undefined : { kind });
    } catch (error) {
      // The probe's own error repeats its cause's words after its step.
      const { cause = error } = error as { cause?: unknown };
      setCheck({ kind: "failed", reason: sanitizeErrorForDisplay(cause) });
    }
  }

  async function save() {
    const found = sftpSettingsErrors(values);
    setReadErrors(found);
    const first = SFTP_SETTINGS_FIELDS.find((name) => found[name]);
    if (first !== undefined) {
      inputs.current[first]?.focus();
      return;
    }
    const sftpSettings = sftpSettingsEdits(values, seedText);
    const before = managedSftpRunTarget(form.seed);
    setSaving(true);
    setSaved(undefined);
    setFailed(false);
    setCheck(undefined);
    let stored: ManagedExchangeRecord | undefined;
    try {
      await form.save(async () => (stored = await onSave({ sftpSettings })));
    } catch {
      setFailed(true);
      return;
    } finally {
      setSaving(false);
    }
    setReadErrors(undefined);
    setSaved(removesSignIn ? SAVED_WITHOUT_SIGN_IN : SAVED);
    const after = stored && managedSftpRunTarget(stored);
    if (
      stored !== undefined &&
      before !== undefined &&
      after !== undefined &&
      awaitsSftpServerKey(stored) &&
      !sameSftpServer(before.connection.server, after.connection.server)
    )
      await checkKey();
  }

  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>Connection settings</h2>
      <p className={styles.small}>
        If the SFTP server or its relay moves, change it here. Your partner
        changes their own copy.
      </p>
      <Stack gap="sm" mt="sm">
        <TextInput
          label="SFTP relay url"
          autoComplete="off"
          {...field("relayUrl")}
          onChange={(event) => edit({ relayUrl: event.currentTarget.value })}
        />
        <SftpServerAddressField
          {...field("host")}
          onPastedAddress={(pasted) => edit(hostedSftpPasted(pasted))}
        />
        <SftpPortField {...field("port")} />
        <SftpFolderField
          separate={values.outboundPath !== undefined}
          {...field("path")}
        />
        {values.outboundPath !== undefined && (
          <SftpOwnFolderField {...field("outboundPath")} />
        )}
        <SftpUsernameField {...field("username")} />
      </Stack>
      {removesSignIn && (
        <p className={styles.small}>
          {browserKeySaved
            ? "Saving another username removes the key an earlier version of " +
              "Alcove made in this browser, and it cannot be recovered. The " +
              "next run asks for your own key file or password."
            : "Saving another username removes the sign-in saved in this " +
              "browser for the old one, so the next run asks for it."}
        </p>
      )}
      {failed && (
        <Alert
          role="alert"
          color="error"
          title="That could not be saved"
          mt="sm"
          mb="sm"
        >
          These settings were not saved. Nothing changed; try again.
        </Alert>
      )}
      <StatusRegion>
        {saved !== undefined && (
          <p className={`${styles.small} ${styles.statusLineOk}`}>{saved}</p>
        )}
        {check?.kind === "confirmed" && (
          <p className={`${styles.small} ${styles.statusLineOk}`}>
            The server&apos;s key is confirmed and saved with this exchange.
          </p>
        )}
      </StatusRegion>
      <BusyButton
        mt="sm"
        onClick={() => void save()}
        busy={saving}
        disabled={checkingKey}
      >
        Save connection settings
      </BusyButton>
      {check?.kind === "failed" && (
        <Alert
          role="alert"
          color="error"
          title="The server's key could not be read"
          mt="sm"
        >
          {check.reason} Check the SFTP relay url and the server here, then
          choose {CHECK_SERVER_KEY_LABEL}.
        </Alert>
      )}
      {check?.kind === "changed" && (
        <Alert
          role="alert"
          color="warn"
          title="The server's key was not saved"
          mt="sm"
        >
          This exchange&apos;s server was changed in another tab while its key
          was checked. Check the key of the server shown here.
        </Alert>
      )}
      {awaitsSftpServerKey(record) && (
        <>
          <Text mt="md" className={styles.small}>
            No key is confirmed for this server, so nothing is sent to it. Ask
            its administrator for the key&apos;s fingerprint, then choose{" "}
            {CHECK_SERVER_KEY_LABEL} and trust the key only if the two match.
          </Text>
          <BusyButton
            variant="default"
            mt="sm"
            busy={checkingKey}
            onClick={() => {
              setSaved(undefined);
              void checkKey();
            }}
          >
            {CHECK_SERVER_KEY_LABEL}
          </BusyButton>
        </>
      )}
    </div>
  );
}
