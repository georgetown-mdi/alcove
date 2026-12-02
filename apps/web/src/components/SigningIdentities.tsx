import { useCallback, useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  CopyButton,
  FileButton,
  TextInput,
} from "@mantine/core";

import { alertRoleFor } from "@theme";

import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  SigningIdentityRefusedError,
  UNUSABLE_STORED_IDENTITY_MESSAGE,
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
  loadSigningIdentityFile,
} from "@psi/signingIdentityStore";

import styles from "@styles/app.module.css";

import { AsyncConfirmButton } from "./AsyncConfirmButton";
import { triggerBlobDownload } from "./blobDownload";

import type {
  BrowserSigningIdentity,
  SigningIdentityFileOffer,
  SigningIdentityListing,
} from "@psi/signingIdentityStore";

/** The heading's id, which names the section's list. */
const HEADING_ID = "signing-identities-heading";

/** What the last make or load left to say. */
type Outcome =
  | { kind: "none" }
  | { kind: "made"; identity: BrowserSigningIdentity; written: boolean }
  | { kind: "loaded"; name: string; added: boolean }
  | { kind: "refused"; message: string };

const NO_OUTCOME: Outcome = { kind: "none" };

function refusalMessage(error: unknown): string {
  return error instanceof SigningIdentityRefusedError
    ? error.message
    : "This browser could not save the identity. Nothing was saved; try again.";
}

/**
 * The signing identities this browser holds: each one's name and
 * fingerprint, with a copy of the fingerprint and a delete, and the controls
 * that make a new identity or load one from the command line's identity file.
 * A new identity's file is offered until the operator is done with it, then
 * discarded, also when the section unmounts.
 */
export function SigningIdentities() {
  const [listing, setListing] = useState<Array<SigningIdentityListing>>();
  const [unreadable, setUnreadable] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(NO_OUTCOME);
  const [busy, setBusy] = useState(false);
  const offer = useRef<SigningIdentityFileOffer | undefined>(undefined);
  const resetFileChoice = useRef<() => void>(null);

  const reload = useCallback(() => {
    void listSigningIdentities().then(
      (entries) => {
        setUnreadable(false);
        setListing(entries);
      },
      () => setUnreadable(true),
    );
  }, []);

  useEffect(() => {
    reload();
    return () => offer.current?.discard();
  }, [reload]);

  function finishOffer() {
    offer.current?.discard();
    offer.current = undefined;
  }

  function run(step: () => Promise<Outcome>) {
    finishOffer();
    setOutcome(NO_OUTCOME);
    setBusy(true);
    void step()
      .then(setOutcome, (error: unknown) =>
        setOutcome({ kind: "refused", message: refusalMessage(error) }),
      )
      .finally(() => {
        setBusy(false);
        reload();
      });
  }

  function make(name: string) {
    run(async () => {
      const made = await createSigningIdentity(name);
      offer.current = made.file;
      return { kind: "made", identity: made.identity, written: false };
    });
  }

  function load(file: File | null) {
    if (file === null) return;
    resetFileChoice.current?.();
    if (file.size > MAX_SIGNING_IDENTITY_FILE_BYTES) {
      finishOffer();
      setOutcome({
        kind: "refused",
        message: OVERSIZE_IDENTITY_FILE_MESSAGE,
      });
      return;
    }
    run(async () => {
      const { identity, added } = await loadSigningIdentityFile(
        await file.text(),
      );
      return { kind: "loaded", name: identity.name, added };
    });
  }

  function writeFile() {
    const current = offer.current;
    if (current === undefined || outcome.kind !== "made") return;
    triggerBlobDownload(
      current.fileName,
      current.contents(),
      "application/json",
    );
    setOutcome({ ...outcome, written: true });
  }

  return (
    <section className={styles.importSection} aria-labelledby={HEADING_ID}>
      <h2 id={HEADING_ID} className={styles.lobbyHelpHeading}>
        Signing identities
      </h2>
      <p className={`${styles.small} ${styles.sub}`}>
        Signing identities are kept in this browser. Send an identity&apos;s
        fingerprint to each partner. To use a new identity in the command line
        app, save it to a file when you make it.
      </p>
      {unreadable ? (
        <Alert color="error" role={alertRoleFor("error")} mb="sm">
          This browser could not read its signing identities. Reload the page to
          try again.
        </Alert>
      ) : listing === undefined ? null : listing.length === 0 ? (
        <p className={styles.small}>
          This browser holds no signing identities.
        </p>
      ) : (
        <ul className={styles.savedList} aria-labelledby={HEADING_ID}>
          {listing.map((entry) => (
            <IdentityRow
              key={
                entry.kind === "usable"
                  ? entry.identity.fingerprint
                  : entry.storedUnder
              }
              entry={entry}
              onDeleted={reload}
            />
          ))}
        </ul>
      )}
      <OutcomeAlert
        outcome={outcome}
        onWrite={writeFile}
        onDone={() => {
          finishOffer();
          setOutcome(NO_OUTCOME);
        }}
      />
      <NewIdentityForm busy={busy} onMake={make} />
      <FileButton
        accept="application/json,.json"
        onChange={load}
        resetRef={resetFileChoice}
        disabled={busy}
      >
        {(props) => (
          <Button mt="sm" variant="default" disabled={busy} {...props}>
            Load an identity from a file
          </Button>
        )}
      </FileButton>
    </section>
  );
}

function IdentityRow({
  entry,
  onDeleted,
}: {
  entry: SigningIdentityListing;
  onDeleted: () => void;
}) {
  const storedUnder =
    entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder;
  const named =
    entry.kind === "usable" ? `"${entry.identity.name}"` : "this identity";
  return (
    <li className={styles.savedRow}>
      <div className={styles.savedRowMain}>
        {entry.kind === "usable" ? (
          <>
            <span className={styles.savedRowLabel}>{entry.identity.name}</span>
            <span className={`${styles.small} ${styles.mono}`}>
              {entry.identity.fingerprint}
            </span>
          </>
        ) : (
          <span className={styles.small}>
            {UNUSABLE_STORED_IDENTITY_MESSAGE}
          </span>
        )}
      </div>
      <div className={styles.savedRowActions}>
        {entry.kind === "usable" && (
          <CopyButton value={entry.identity.fingerprint} timeout={1500}>
            {({ copied, copy }) => (
              <Button
                variant="default"
                onClick={copy}
                aria-label={`Copy the fingerprint of ${entry.identity.name}`}
              >
                {copied ? "Copied" : "Copy fingerprint"}
              </Button>
            )}
          </CopyButton>
        )}
        <AsyncConfirmButton
          triggerLabel="Delete"
          title="Delete from this browser"
          confirmLabel="Delete"
          failureTitle="That identity could not be deleted"
          failureText="Deleting it from this browser failed. Nothing was deleted; try again."
          onConfirm={async () => {
            await deleteSigningIdentity(storedUnder);
            onDeleted();
          }}
        >
          <p>
            Delete {named}? This browser can no longer sign with it. It cannot
            be undone here.
          </p>
          <p className={`${styles.small} ${styles.sub}`}>
            If you saved its file, you can load it again. Otherwise a new
            identity has a new fingerprint, which you send to each partner.
          </p>
        </AsyncConfirmButton>
      </div>
    </li>
  );
}

function OutcomeAlert({
  outcome,
  onWrite,
  onDone,
}: {
  outcome: Outcome;
  onWrite: () => void;
  onDone: () => void;
}) {
  switch (outcome.kind) {
    case "none":
      return null;
    case "refused":
      return (
        <Alert
          color="error"
          role={alertRoleFor("error")}
          title="The identity was not added"
          mb="sm"
        >
          {outcome.message}
        </Alert>
      );
    case "loaded":
      return (
        <Alert color="success" mb="sm">
          {outcome.added
            ? `Loaded "${outcome.name}".`
            : `"${outcome.name}" is already in this browser.`}
        </Alert>
      );
    case "made":
      return (
        <Alert
          color={outcome.written ? "success" : "warn"}
          title={`Made "${outcome.identity.name}"`}
          mb="sm"
        >
          <p className={styles.small}>
            {outcome.written
              ? "The file is in your downloads. Keep it private: anyone with it can sign as you."
              : "Save it to a file to use it in the command line app or another browser. You can only do this now."}
          </p>
          <div className={styles.savedRowActions}>
            <Button variant="default" onClick={onWrite}>
              {outcome.written ? "Save again" : "Save to a file"}
            </Button>
            <Button variant="subtle" onClick={onDone}>
              Done
            </Button>
          </div>
        </Alert>
      );
  }
}

function NewIdentityForm({
  busy,
  onMake,
}: {
  busy: boolean;
  onMake: (name: string) => void;
}) {
  const [name, setName] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onMake(name);
      }}
    >
      <TextInput
        label="Name or agency"
        description="The party name your exchanges state."
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <Button type="submit" mt="sm" disabled={busy}>
        Make a new identity
      </Button>
    </form>
  );
}
