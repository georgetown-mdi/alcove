import { useLayoutEffect, useRef, useState } from "react";

import { Alert, Stack, Text, TextInput } from "@mantine/core";

import {
  LOCKLESS_RENDEZVOUS_LABEL,
  RETAIN_FILES_LABEL,
} from "@exchange/exchangeFilesModel";
import {
  SftpFolderField,
  SftpPortField,
  SftpServerAddressField,
  SftpUsernameField,
  SplitDirectoryField,
} from "@components/SftpServerFields";
import {
  managedSftpHostKeyPins,
  managedSftpRunTarget,
  sameSftpServer,
} from "@psi/managed/managedExchangeRecord";
import { BusyButton } from "@components/BusyButton";
import { CHECK_SERVER_KEY_LABEL } from "@psi/managed/managedFailureCopy";
import { ManagedSftpServerKeyNotSavedError } from "@psi/managed/managedSftpRun";
import { StatusRegion } from "@components/StatusRegion";
import { awaitsSftpServerKey } from "@psi/managed/managedRunHold";
import { hostedSftpPasted } from "@exchange/hostedSftpConnection";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import styles from "@styles/app.module.css";

import {
  SFTP_SETTINGS_FIELDS,
  serverKeyUnreadReason,
  sftpFoldersChange,
  sftpSettingsEdits,
  sftpSettingsErrors,
  sftpSettingsTextFrom,
} from "./managedSftpConnectionSettingsModel";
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

/** What each party has to do before the next run where a save changes one
 * folder to separate ones, or back, and what becomes of the files. */
function FoldersChangeNotice({ to }: { to: "separate" | "one" }) {
  return to === "separate" ? (
    <>
      <p className={styles.small}>
        Your partner has to make the matching change before the next run. The
        folder you write to is the one they read from, and the folder they write
        to is the one you read from.
      </p>
      <ul className={styles.small}>
        <li>
          In the web app, they choose Use separate folders on the
          exchange&apos;s page, as here.
        </li>
        <li>
          In the console, they open the exchange&apos;s alcove.yaml, choose Edit
          connection, then Use separate folders.
        </li>
        <li>
          On the command line, they edit alcove.yaml: inbound_path and
          outbound_path take the place of path, and retain_files,
          lockless_rendezvous, and timestamp_in_filename are set to true.
        </li>
      </ul>
      <p className={styles.small}>
        With separate folders, the files of each run stay on the server.
      </p>
    </>
  ) : (
    <>
      <p className={styles.small}>
        Your partner has to make the matching change before the next run, and
        use the same folder.
      </p>
      <ul className={styles.small}>
        <li>
          In the web app, they choose Use one folder on the exchange&apos;s
          page, as here.
        </li>
        <li>
          In the console, they open the exchange&apos;s alcove.yaml, choose Edit
          connection, then Use one folder. They then turn off &quot;
          {RETAIN_FILES_LABEL}&quot; and set &quot;{LOCKLESS_RENDEZVOUS_LABEL}
          &quot; to &quot;Automatic&quot;.
        </li>
        <li>
          On the command line, they edit alcove.yaml: path takes the place of
          inbound_path and outbound_path, and retain_files and
          lockless_rendezvous are removed.
        </li>
      </ul>
      <p className={styles.small}>
        With one folder, a run deletes its files from the server as it goes, and
        stops if the folder still holds files of earlier runs. Enter a folder
        that holds none, or delete them first.
      </p>
    </>
  );
}

/**
 * A saved SFTP exchange's Connection settings: its relay, server, port, folders
 * and username, each saved alone where it alone was typed. A change between one
 * folder and separate ones is saved with both folders and the file handling
 * that goes with it. A save that names another server or port
 * drops the key confirmed for the old one, and this then asks about the new
 * server's (`onCheckServerKey`). The button reads the server's key at any time
 * and asks only about one that is not saved.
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
  onCheckServerKey: () => Promise<ManagedSftpKeyCheck>;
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
    | ManagedSftpKeyCheck
    | { kind: "not-saved" }
    | { kind: "failed"; reason: string }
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
  const unread = check?.kind === "failed" ? check : undefined;
  const settingsChanged = check?.kind === "changed";
  const notSaved = check?.kind === "not-saved";
  const savedCount = managedSftpHostKeyPins(record).length;
  const foldersChange = sftpFoldersChange(
    values,
    seedText,
    sftpSettingsTextFrom(record),
  );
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

  /** Take the folder field's text, or the press that opens or closes it. A
   * press leaves no error on a folder, and opening it again fills in the stored
   * folder. */
  function editOwnFolder(outboundPath: string | undefined) {
    const pressed =
      (outboundPath === undefined) !== (values.outboundPath === undefined);
    if (!pressed) {
      edit({ outboundPath });
      return;
    }
    const { path: _path, outboundPath: _outboundPath, ...others } = errors;
    setReadErrors(others);
    edit({
      outboundPath:
        outboundPath === undefined ? undefined : (seedText.outboundPath ?? ""),
    });
  }

  async function checkKey() {
    setCheck(undefined);
    try {
      setCheck(await onCheckServerKey());
    } catch (error) {
      setCheck(
        error instanceof ManagedSftpServerKeyNotSavedError
          ? { kind: "not-saved" }
          : { kind: "failed", reason: serverKeyUnreadReason(error) },
      );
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
    const edits: ManagedExchangeLocalEditsSource = (current) => ({
      sftpSettings: sftpSettingsEdits(
        values,
        seedText,
        sftpSettingsTextFrom(current),
      ),
    });
    const before = managedSftpRunTarget(form.seed);
    setSaving(true);
    setSaved(undefined);
    setFailed(false);
    setCheck(undefined);
    let stored: ManagedExchangeRecord | undefined;
    try {
      await form.save(async () => (stored = await onSave(edits)));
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
        <SplitDirectoryField
          {...field("outboundPath")}
          value={values.outboundPath}
          onChange={editOwnFolder}
        />
        <SftpUsernameField {...field("username")} />
      </Stack>
      {foldersChange !== undefined && (
        <FoldersChangeNotice to={foldersChange} />
      )}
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
        {check?.kind === "confirmed" && (
          <p className={`${styles.small} ${styles.statusLineOk}`}>
            The server&apos;s fingerprint is saved.
          </p>
        )}
        {check?.kind === "same" && (
          <p
            className={`${styles.small} ${styles.statusLineOk} ${styles.wrapLongText}`}
          >
            The fingerprint of {sanitizeForDisplay(check.host)} is the same as{" "}
            {check.saved > 1 ? "one of the saved ones" : "the saved one"}, so
            runs accept it.
          </p>
        )}
        {check?.kind === "declined" && savedCount > 0 && (
          <p className={styles.small}>
            {savedCount > 1
              ? "The saved fingerprints were kept."
              : "The saved fingerprint was kept."}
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
          title="The server's fingerprint could not be read"
          mt="sm"
        >
          {unread.reason} Nothing was changed. If the SFTP relay url or the
          server above is wrong, correct it and save. Then choose{" "}
          {CHECK_SERVER_KEY_LABEL}.
        </Alert>
      )}
      {settingsChanged && (
        <Alert
          role="alert"
          color="warn"
          title="The connection settings changed during the check"
          mt="sm"
        >
          This exchange&apos;s server, SFTP relay or saved fingerprint was
          changed in another tab during the check. Look at the settings shown
          here, then check again.
        </Alert>
      )}
      {notSaved && (
        <Alert
          role="alert"
          color="error"
          title="The server's fingerprint was not saved"
          mt="sm"
        >
          Nothing was changed. Try again.
        </Alert>
      )}
      {unread === undefined && !settingsChanged && !notSaved && (
        <Text mt="md" className={styles.small}>
          {awaitsKey
            ? "You have not trusted this server's fingerprint yet, so no run " +
              "signs in to it. "
            : "Each run checks the server against its saved " +
              `fingerprint${savedCount > 1 ? "s" : ""}. `}
          {runUnderWay
            ? "You can check it here once the run on this page has ended."
            : awaitsKey &&
              "Ask its administrator for the fingerprint, then choose " +
                `${CHECK_SERVER_KEY_LABEL}.`}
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
    </div>
  );
}
