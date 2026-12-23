import { useEffect, useRef, useState } from "react";

import { Alert, Button, FileButton } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  REPLACED_OPTION_SUFFIX,
  fingerprintStart,
  listSigningIdentities,
  loadPartySigningIdentityFile,
  replacedFingerprints,
  signingIdentityFailureMessage,
} from "@psi/signingIdentityStore";
import { IDENTITY_LIST_FAILED_MESSAGE } from "@psi/browserSigning";
import styles from "@styles/app.module.css";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";

/** The heading of the question a signing pair import stops to ask. */
export const SIGNING_IDENTITY_IMPORT_TITLE =
  "Choose the identity this exchange signs with";

/** What the question says: the party the identity must sign as, and where
 * its file is, as the configuration names it. */
export function signingIdentityImportLead(
  partyName: string,
  identityFile: string | undefined,
): string {
  const file =
    identityFile === undefined
      ? "its identity file"
      : `its identity file (${sanitizeForDisplay(identityFile)} on the ` +
        "command line)";
  return (
    `This exchange signs its receipts as "${sanitizeForDisplay(partyName)}". ` +
    `Choose that identity in this browser, or load ${file}.`
  );
}

/** What the question says of a loaded identity file naming another party. */
export function otherPartyIdentityReason(
  loadedName: string,
  partyName: string,
): string {
  return (
    `This file's identity signs as "${sanitizeForDisplay(loadedName)}", not ` +
    `"${sanitizeForDisplay(partyName)}". Load the identity file for ` +
    `"${sanitizeForDisplay(partyName)}".`
  );
}

/**
 * The question a command-line pair that signs with a certificate stops on:
 * which browser identity signs its receipts. It offers the identities this
 * browser holds for the configuration's party, each by its fingerprint, and
 * loading an identity file, which is stored non-extractable as the identity
 * list stores it. A loaded file naming another party is refused here without
 * being stored, and the question stays open.
 */
export function ImportSigningIdentityQuestion({
  partyName,
  identityFile,
  onChoose,
  onCancel,
}: {
  /** The party name the identity's certificate must state. */
  partyName: string;
  /** The `signing.identity_file` the configuration names, if any. */
  identityFile: string | undefined;
  onChoose: (fingerprint: string) => void;
  onCancel: () => void;
}) {
  const [identities, setIdentities] = useState<Array<BrowserSigningIdentity>>(
    [],
  );
  const [replaced, setReplaced] = useState<ReadonlySet<string>>(new Set());
  const [listFailed, setListFailed] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const [busy, setBusy] = useState(false);
  const unmounted = useRef(false);
  const resetFileChoice = useRef<() => void>(null);

  useEffect(() => {
    unmounted.current = false;
    void listSigningIdentities().then(
      (entries) => {
        if (unmounted.current) return;
        setReplaced(replacedFingerprints(entries));
        setIdentities(
          entries.flatMap((entry) =>
            entry.kind === "usable" && entry.identity.name === partyName
              ? [entry.identity]
              : [],
          ),
        );
      },
      () => {
        if (!unmounted.current) setListFailed(true);
      },
    );
    return () => {
      unmounted.current = true;
    };
  }, [partyName]);

  function load(file: File | null) {
    if (file === null) return;
    resetFileChoice.current?.();
    if (file.size > MAX_SIGNING_IDENTITY_FILE_BYTES) {
      setRefusal(OVERSIZE_IDENTITY_FILE_MESSAGE);
      return;
    }
    setRefusal(undefined);
    setBusy(true);
    void file
      .text()
      .then((source) => loadPartySigningIdentityFile(source, partyName))
      .then(
        (loaded) => {
          if (unmounted.current) return;
          if (loaded.kind === "other-party") {
            setRefusal(otherPartyIdentityReason(loaded.name, partyName));
            return;
          }
          onChoose(loaded.identity.fingerprint);
        },
        (error: unknown) => setRefusal(signingIdentityFailureMessage(error)),
      )
      .finally(() => setBusy(false));
  }

  return (
    <Alert color="warn" title={SIGNING_IDENTITY_IMPORT_TITLE} mb="sm">
      <p className={styles.small}>
        {signingIdentityImportLead(partyName, identityFile)}
      </p>
      {listFailed && (
        <p className={styles.small}>{IDENTITY_LIST_FAILED_MESSAGE}</p>
      )}
      <div className={styles.savedRowActions}>
        {identities.map((identity) => (
          <Button
            key={identity.fingerprint}
            variant="default"
            disabled={busy}
            onClick={() => onChoose(identity.fingerprint)}
          >
            {`Use the identity ${fingerprintStart(identity.fingerprint)}${replaced.has(identity.fingerprint) ? ` ${REPLACED_OPTION_SUFFIX}` : ""}`}
          </Button>
        ))}
        <FileButton
          accept="application/json,.json"
          onChange={load}
          resetRef={resetFileChoice}
          disabled={busy}
        >
          {(props) => (
            <Button variant="default" loading={busy} {...props}>
              Load the identity file
            </Button>
          )}
        </FileButton>
        <Button variant="subtle" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {refusal !== undefined && (
        <p className={styles.small} role="alert">
          {refusal}
        </p>
      )}
    </Alert>
  );
}
