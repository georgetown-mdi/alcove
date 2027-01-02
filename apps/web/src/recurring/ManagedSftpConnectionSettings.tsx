import { useLayoutEffect, useRef, useState } from "react";

import { Stack, Text, TextInput, VisuallyHidden } from "@mantine/core";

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
import { CHANGE_SFTP_SERVER_GUIDE_URL } from "@exchange/userGuide";
import { CHECK_SERVER_KEY_LABEL } from "@psi/managed/managedFailureCopy";
import { ForwardableMessage } from "@components/ForwardableMessage";
import { ManagedSftpServerKeyNotSavedError } from "@psi/managed/managedSftpRun";
import { NewTabLink } from "@components/NewTabLink";
import { SpokenAlert } from "@components/SpokenAlert";
import { StatusRegion } from "@components/StatusRegion";
import { awaitsSftpServerKey } from "@psi/managed/managedRunHold";
import { hostedSftpPasted } from "@exchange/hostedSftpConnection";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { separateFoldersPeerIdChange } from "@psi/managed/managedRecordConnection";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { useSpokenAfterOthers } from "@components/useDeferredAnnouncement";

import styles from "@styles/app.module.css";

import {
  OpensSection,
  SectionStatus,
  SettingsSection,
} from "./SettingsSection";
import {
  SFTP_SETTINGS_FIELDS,
  isFolderOfPair,
  serverKeyUnreadReason,
  sftpFoldersChange,
  sftpFoldersSwitched,
  sftpSettingsEdits,
  sftpSettingsErrors,
  sftpSettingsTextFrom,
} from "./managedSftpConnectionSettingsModel";
import { folderText, partnerFolderSteps } from "./partnerFolderSteps";
import { useSeededForm } from "./useSeededForm";

import type {
  SftpFoldersText,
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

const SEND_STEPS = "Send your partner these steps:";

/** What a change of `record`'s one folder to separate ones, or back, asks of
 * both parties before the save, with the folders of `text` as typed. */
function FoldersChangeNotice({
  to,
  text,
  stored,
  record,
}: {
  to: "separate" | "one";
  text: SftpSettingsText;
  stored: SftpSettingsText;
  record: ManagedExchangeRecord;
}) {
  const className = `${styles.small} ${styles.wrapLongText}`;
  if (to === "one")
    return (
      <div>
        <p className={className}>
          Your partner is not told about this change, and runs fail until you
          have both made it. Enter an empty folder that you can both use. It
          must already exist on the server. With one folder, each run deletes
          its files from the server as it goes.
        </p>
        <StatusRegion>
          {isFolderOfPair(text, stored) && (
            <p className={className}>
              This folder can hold files from earlier runs, and a run stops if
              it finds any. Enter an empty folder, or agree with your partner to
              have those files moved away first.
            </p>
          )}
        </StatusRegion>
      </div>
    );
  const reads = text.outboundPath?.trim() ?? "";
  const writes = text.path.trim();
  const peerId = separateFoldersPeerIdChange(record);
  return (
    <div>
      <p className={className}>
        Your partner is not told about this change, and runs fail until you have
        both made it. Both folders must already exist on the server.{" "}
        {reads !== "" && writes !== ""
          ? `Your partner reads from ${folderText(reads)} and writes to ${folderText(writes)}, or uses their own paths to the same folders.`
          : "Your partner reads from the folder you write to, and writes to the folder you read from."}
      </p>
      {peerId !== undefined && (
        <p className={className}>
          Saving also changes this exchange&apos;s peer_id from{" "}
          {sanitizeForDisplay(peerId.from)} to {sanitizeForDisplay(peerId.to)},
          so that each run writes new file names.
        </p>
      )}
    </div>
  );
}

/** What is said of a press of the folder switch, whose notice comes after it. */
const FOLDERS_CHOSEN = {
  separate:
    "Separate folders chosen. Your partner has to make the same change. " +
    "What to know before you save is after the folder fields.",
  one:
    "One folder chosen. Your partner has to make the same change. " +
    "What to know before you save is after the folder field.",
};

/**
 * A saved SFTP exchange's Connection settings: its relay, server, port, folders
 * and username, each saved alone where it alone was typed. A change between one
 * folder and separate ones is saved with both folders and the file handling
 * that goes with it, and then shows the steps to send the partner until the
 * page is left. A save that names another server or port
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
  const [partnerSteps, setPartnerSteps] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [check, setCheck] = useState<
    | ManagedSftpKeyCheck
    | { kind: "not-saved" }
    | { kind: "failed"; reason: string }
  >();
  const inputs = useRef<
    Partial<Record<keyof SftpSettingsText, HTMLInputElement | null>>
  >({});
  // The folders the last press of the folder switch took away, and the stored
  // ones the form showed then. A folder typed since in the field both forms
  // share drops them.
  const foldersSetAside = useRef<{
    folders: SftpFoldersText;
    seed: SftpFoldersText;
  }>(undefined);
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
  const storedText = sftpSettingsTextFrom(record);
  const foldersChange = sftpFoldersChange(values, seedText, storedText);
  const spokenFoldersChange = useSpokenAfterOthers(
    foldersChange === undefined ? "" : FOLDERS_CHOSEN[foldersChange],
  );
  const removesSignIn =
    signInSaved && values.username.trim() !== seedText.username;

  function edit(fields: Partial<SftpSettingsText>) {
    form.edit(fields);
    if ("path" in fields) foldersSetAside.current = undefined;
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
   * press leaves no error on a folder, and the next one brings back the folders
   * this one took away, unless a folder was typed in the field both forms share
   * or the stored ones the form shows changed in between. */
  function editOwnFolder(outboundPath: string | undefined) {
    const pressed =
      (outboundPath === undefined) !== (values.outboundPath === undefined);
    if (!pressed) {
      edit({ outboundPath });
      return;
    }
    const { path: _path, outboundPath: _outboundPath, ...others } = errors;
    setReadErrors(others);
    const { path: shownPath, outboundPath: shownOutboundPath } = values;
    const aside = foldersSetAside.current;
    const current =
      aside?.seed.path === seedText.path &&
      aside.seed.outboundPath === seedText.outboundPath;
    edit(
      sftpFoldersSwitched(
        values,
        seedText,
        current ? aside.folders : undefined,
      ),
    );
    foldersSetAside.current = {
      folders: { path: shownPath, outboundPath: shownOutboundPath },
      seed: { path: seedText.path, outboundPath: seedText.outboundPath },
    };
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
    foldersSetAside.current = undefined;
    const savedLine = removesSignIn ? SAVED_WITHOUT_SIGN_IN : SAVED;
    setSaved(
      foldersChange === undefined ? savedLine : `${savedLine} ${SEND_STEPS}`,
    );
    if (stored !== undefined) {
      const steps = partnerFolderSteps(sftpSettingsTextFrom(stored));
      setPartnerSteps((shown) =>
        foldersChange === undefined && shown === undefined ? undefined : steps,
      );
    }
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
      <SettingsSection
        title="Connection settings"
        summary={
          <span className={styles.wrapLongText}>
            {sanitizeForDisplay(storedText.host)}
          </span>
        }
        opens={SFTP_SETTINGS_FIELDS.some((name) => errors[name] !== undefined)}
      >
        <p className={styles.small}>
          If the SFTP server or its relay moves, change it here, and tell your
          partner to change their copy. The relay leads to one server: ask
          whoever runs it whether its url changes too.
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
          <VisuallyHidden role="status">{spokenFoldersChange}</VisuallyHidden>
          {foldersChange !== undefined && (
            <FoldersChangeNotice
              to={foldersChange}
              text={values}
              stored={storedText}
              record={record}
            />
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
          <SpokenAlert
            color="error"
            title="That could not be saved"
            mt="sm"
            mb="sm"
          >
            These settings were not saved. Nothing changed; try again.
            <OpensSection />
          </SpokenAlert>
        )}
        <SectionStatus>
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
        </SectionStatus>
        {partnerSteps !== undefined && (
          <>
            <ForwardableMessage
              label="Steps for your partner"
              value={partnerSteps}
            />
            <p className={styles.small}>
              <NewTabLink href={CHANGE_SFTP_SERVER_GUIDE_URL} inherit>
                How each of you changes the folders
              </NewTabLink>
            </p>
          </>
        )}
        <BusyButton
          mt="sm"
          onClick={() => void save()}
          busy={saving}
          disabled={checkingKey}
        >
          Save connection settings
        </BusyButton>
        {unread !== undefined && (
          <SpokenAlert
            color="error"
            title="The server's fingerprint could not be read"
            mt="sm"
          >
            {unread.reason} Nothing was changed. If the SFTP relay url or the
            server above is wrong, correct it and save. Then choose{" "}
            {CHECK_SERVER_KEY_LABEL}.
            <OpensSection />
          </SpokenAlert>
        )}
        {settingsChanged && (
          <SpokenAlert
            color="warn"
            title="The connection settings changed during the check"
            mt="sm"
          >
            This exchange&apos;s server, SFTP relay or saved fingerprint was
            changed in another tab during the check. Look at the settings shown
            here, then check again.
            <OpensSection />
          </SpokenAlert>
        )}
        {notSaved && (
          <SpokenAlert
            color="error"
            title="The server's fingerprint was not saved"
            mt="sm"
          >
            Nothing was changed. Try again.
            <OpensSection />
          </SpokenAlert>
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
      </SettingsSection>
    </div>
  );
}
