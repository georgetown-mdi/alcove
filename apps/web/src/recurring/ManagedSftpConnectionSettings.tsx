import { useLayoutEffect, useRef, useState } from "react";

import { Alert, Stack, Text, TextInput } from "@mantine/core";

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
  serverKeyUnreadReason,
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
  "Connection settings saved. Give the new username's key or password under " +
  "SFTP sign-in.";

/**
 * A saved SFTP exchange's Connection settings: its relay, server, port, folders
 * and username, each saved alone where it alone was typed. The folders are the
 * ones the exchange has, one or two. A save that names another server or port
 * drops the key confirmed for the old one, and this then asks about the new
 * server's (`onCheckServerKey`), as the button does while none is confirmed.
 * Neither asks while a run of the page is under way, whose own question about a
 * key a second one would answer.
 */
export function ManagedSftpConnectionSettings({
  record,
  signInSaved,
  browserKeySaved,
  checkingKey,
  runUnderWay,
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
  /** Whether a run started on this page is under way. */
  runUnderWay: boolean;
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
  // Read once a save has settled, during which a run can have started.
  const runUnderWayNow = useRef(runUnderWay);
  useLayoutEffect(() => {
    runUnderWayNow.current = runUnderWay;
  });
  // The run asks about the key itself, so what the last check said is over.
  if (runUnderWay && check !== undefined) setCheck(undefined);
  const awaitsKey = awaitsSftpServerKey(record);
  const unread = awaitsKey && check?.kind === "failed" ? check : undefined;
  const serverChanged = awaitsKey && check?.kind === "changed";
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
      setCheck({ kind: "failed", reason: serverKeyUnreadReason(error) });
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
      !runUnderWayNow.current &&
      !sameSftpServer(before.connection.server, after.connection.server)
    )
      await checkKey();
  }

  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>Connection settings</h2>
      <p className={styles.small}>
        If the SFTP server or its relay moves, change it here, and tell your
        partner to change their copy. The relay leads to one server: ask whoever
        runs it whether its url changes too.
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
          Saving another username removes the sign-in saved for the old one.
          {browserKeySaved &&
            " Alcove made that key, and it cannot be recovered."}{" "}
          Give the new one under SFTP sign-in.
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
        {!awaitsKey && check?.kind === "confirmed" && (
          <p className={`${styles.small} ${styles.statusLineOk}`}>
            The server&apos;s key is saved.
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
      {unread !== undefined && (
        <Alert
          role="alert"
          color="error"
          title="The server's key could not be read"
          mt="sm"
        >
          {unread.reason} If the SFTP relay url or the server above is wrong,
          correct it and save. Then choose {CHECK_SERVER_KEY_LABEL}.
        </Alert>
      )}
      {serverChanged && (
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
      {awaitsKey && (
        <>
          {unread === undefined && !serverChanged && (
            <Text mt="md" className={styles.small}>
              You have not trusted this server&apos;s key yet, so no run signs
              in to it.{" "}
              {runUnderWay
                ? "You can check it here once the run on this page has ended."
                : "Ask its administrator for the key's fingerprint, then " +
                  `choose ${CHECK_SERVER_KEY_LABEL}.`}
            </Text>
          )}
          <BusyButton
            variant="default"
            mt="sm"
            busy={checkingKey}
            disabled={runUnderWay}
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
