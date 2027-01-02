import { useEffect, useState } from "react";

import { Alert } from "@mantine/core";

import { BROWSER_SIGNING_OFF } from "@psi/browserSigning";
import { BusyButton } from "@components/BusyButton";
import { SpokenAlert } from "@components/SpokenAlert";
import { StatusRegion } from "@components/StatusRegion";
import { getSigningIdentity } from "@psi/signingIdentityStore";
import { managedSigningFingerprint } from "@psi/managed/managedExchangeRecord";
import styles from "@styles/app.module.css";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import { SignedReceiptCard } from "@web/SignedReceiptCard";

import {
  receiptSettingChange,
  receiptSettingEdit,
  receiptSettingPartnerNote,
  signingIdentityNotHeldNote,
} from "./managedReceiptSettingModel";

import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** The setting as the stored record states it, once the identity it names is
 * read: `held` is false where this browser does not hold that identity. */
interface StoredReceiptSetting {
  choice: BrowserSigningChoice;
  held: boolean;
}

/** Read the identity `fingerprint` names, so the setting opens on it. */
async function storedReceiptSetting(
  fingerprint: string | undefined,
): Promise<StoredReceiptSetting> {
  if (fingerprint === undefined)
    return { choice: BROWSER_SIGNING_OFF, held: true };
  const identity = await getSigningIdentity(fingerprint).catch(() => undefined);
  return identity?.fingerprint === fingerprint
    ? { choice: { kind: "on", identity }, held: true }
    : { choice: { kind: "on", identity: undefined }, held: false };
}

/**
 * A saved exchange's receipt setting: off, or the browser identity its runs
 * sign with, chosen, made, or loaded through the same card the invite and
 * accept screens use. The agreed terms fix this party's name, so an identity
 * for another name is refused in that card's words rather than renaming the
 * party. Saved through the store's local-fields edit, which keeps the partner
 * pin the exchange holds.
 */
export function ManagedReceiptSetting({
  record,
  onSave,
}: {
  record: ManagedExchangeRecord;
  onSave: (edits: ManagedExchangeLocalEdits) => Promise<unknown>;
}) {
  const stored = managedSigningFingerprint(record);
  const partyName = record.exchangeFile.linkageTerms.identity ?? "";
  const [read, setRead] = useState<StoredReceiptSetting>();
  const [choice, setChoice] = useState<BrowserSigningChoice>();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const change =
    choice === undefined ? "none" : receiptSettingChange(stored, choice);
  useAppShellUpdateHold(change !== "none", "edits");

  useEffect(() => {
    let current = true;
    void storedReceiptSetting(stored).then((setting) => {
      if (!current) return;
      setRead(setting);
      setChoice(setting.choice);
    });
    return () => {
      current = false;
    };
  }, [stored]);

  if (read === undefined || choice === undefined) return null;

  // A choice the card refuses, an identity for another name above all, is
  // not saved: the card states why in the invite and accept screens' words.
  const edit = receiptSettingEdit(choice, partyName);

  function choose(next: BrowserSigningChoice) {
    setChoice(next);
    setSaved(false);
    setFailed(false);
  }

  function save() {
    if (!edit.ok) return;
    setSaving(true);
    setSaved(false);
    setFailed(false);
    onSave(edit.edits).then(
      () => {
        setSaving(false);
        setSaved(true);
      },
      () => {
        setSaving(false);
        setFailed(true);
      },
    );
  }

  const partnerNote = receiptSettingPartnerNote(
    change,
    record.side ?? "inviter",
    record.exchangeFile.signing?.partnerFingerprint !== undefined,
  );
  return (
    <div className={styles.callout}>
      {!read.held &&
        stored !== undefined &&
        choice.kind === "on" &&
        choice.identity === undefined && (
          <Alert color="warn" title="The signing key is missing" mb="sm">
            {signingIdentityNotHeldNote(stored)}
          </Alert>
        )}
      <SignedReceiptCard
        choice={choice}
        partyName={partyName}
        partyNameFixed
        onOpenChange={setOpen}
        onChoice={choose}
      />
      {partnerNote !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{partnerNote}</p>
      )}
      {failed && (
        <SpokenAlert
          color="error"
          title="That could not be saved"
          mt="sm"
          mb="sm"
        >
          The receipt setting was not saved. Nothing changed; try again.
        </SpokenAlert>
      )}
      <StatusRegion>
        {saved && !failed && (
          <p className={`${styles.small} ${styles.statusLineOk}`}>
            Receipt setting saved.
          </p>
        )}
      </StatusRegion>
      {(open || change !== "none") && (
        <BusyButton
          mt="sm"
          onClick={save}
          busy={saving}
          disabled={change === "none" || !edit.ok}
        >
          Save receipt setting
        </BusyButton>
      )}
    </div>
  );
}
