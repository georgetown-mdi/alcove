import { useCallback, useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  CopyButton,
  FileButton,
  TextInput,
  VisuallyHidden,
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
  signingCertificateFile,
  signingIdentityFailureMessage,
} from "@psi/signingIdentityStore";

import styles from "@styles/app.module.css";

import { AsyncConfirmButton } from "./AsyncConfirmButton";
import { triggerBlobDownload } from "./blobDownload";

import type { Ref } from "react";

import type { ButtonProps } from "@mantine/core";

import type {
  BrowserSigningIdentity,
  SigningIdentityFileOffer,
  SigningIdentityListing,
} from "@psi/signingIdentityStore";

/** The heading's id, which names the section's list. */
const HEADING_ID = "signing-identities-heading";

/** How long a copied fingerprint's button and announcement say so. */
const COPIED_MS = 1500;

/** What the last make or load that succeeded left to say. */
type Outcome =
  | { kind: "none" }
  | { kind: "made"; identity: BrowserSigningIdentity; written: boolean }
  | { kind: "loaded"; name: string; added: boolean };

const NO_OUTCOME: Outcome = { kind: "none" };

/** The outcome to show beside a new action: a made identity's offer stays
 * until an action succeeds, any other outcome is cleared. */
function keepOffer(current: Outcome): Outcome {
  return current.kind === "made" ? current : NO_OUTCOME;
}

/**
 * Save an identity's certificate, which holds no private key, as the file the
 * Verify page takes for this party's own side of a signed receipt.
 */
export function SaveCertificateButton({
  identity,
  size,
}: {
  identity: BrowserSigningIdentity;
  size?: ButtonProps["size"];
}) {
  return (
    <Button
      variant="default"
      {...(size !== undefined ? { size } : {})}
      aria-label={`Save certificate of ${identity.name}`}
      onClick={() => {
        const file = signingCertificateFile(identity);
        triggerBlobDownload(file.fileName, file.contents, "application/json");
      }}
    >
      Save certificate
    </Button>
  );
}

/**
 * The signing identities this browser holds: each one's name and
 * fingerprint, with a copy of the fingerprint and a delete, and the controls
 * that make a new identity or load one from the command line's identity file.
 * A new identity's file is offered until Done, a make or load that succeeds,
 * or the section unmounting; a refused or failed make or load leaves it
 * offered, its alert shown beside the refusal.
 */
export function SigningIdentities({
  onChanged,
}: {
  /** Called once a make, load, or delete has changed the identities held. */
  onChanged?: () => void;
} = {}) {
  const [listing, setListing] = useState<Array<SigningIdentityListing>>();
  const [unreadable, setUnreadable] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(NO_OUTCOME);
  const [refusal, setRefusal] = useState<string>();
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const offer = useRef<SigningIdentityFileOffer | undefined>(undefined);
  const unmounted = useRef(false);
  const resetFileChoice = useRef<() => void>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);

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
    unmounted.current = false;
    reload();
    return () => {
      unmounted.current = true;
      offer.current?.discard();
      offer.current = undefined;
    };
  }, [reload]);

  function replaceOffer(next: SigningIdentityFileOffer | undefined) {
    offer.current?.discard();
    offer.current = next;
  }

  function settle() {
    setBusy(false);
    reload();
    onChanged?.();
  }

  function make() {
    setRefusal(undefined);
    setNameError(undefined);
    setOutcome(keepOffer);
    setBusy(true);
    void createSigningIdentity(name)
      .then(
        (made) => {
          if (unmounted.current) {
            made.file.discard();
            return;
          }
          replaceOffer(made.file);
          setOutcome({ kind: "made", identity: made.identity, written: false });
          setName("");
        },
        (error: unknown) => {
          if (error instanceof SigningIdentityRefusedError) {
            setNameError(error.message);
            nameInput.current?.focus();
          } else setRefusal(signingIdentityFailureMessage(error));
        },
      )
      .finally(settle);
  }

  function load(file: File | null) {
    if (file === null) return;
    resetFileChoice.current?.();
    setNameError(undefined);
    setOutcome(keepOffer);
    if (file.size > MAX_SIGNING_IDENTITY_FILE_BYTES) {
      setRefusal(OVERSIZE_IDENTITY_FILE_MESSAGE);
      return;
    }
    setRefusal(undefined);
    setBusy(true);
    const unusableBefore = new Set(
      (listing ?? []).flatMap((entry) =>
        entry.kind === "unusable" ? [entry.storedUnder] : [],
      ),
    );
    void file
      .text()
      .then(loadSigningIdentityFile)
      .then(
        ({ identity, added }) => {
          replaceOffer(undefined);
          setOutcome({
            kind: "loaded",
            name: identity.name,
            added: added || unusableBefore.has(identity.fingerprint),
          });
        },
        (error: unknown) => setRefusal(signingIdentityFailureMessage(error)),
      )
      .finally(settle);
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
      <h2
        id={HEADING_ID}
        ref={heading}
        tabIndex={-1}
        className={styles.lobbyHelpHeading}
      >
        Signing identities
      </h2>
      <p className={`${styles.small} ${styles.sub}`}>
        Signing identities are kept in this browser. An invitation you create
        while signing states its identity&apos;s fingerprint. To use a new
        identity in the command line app, save it to a file when you make it. To
        check a receipt an identity signed on the Verify page, save its
        certificate.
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
              onDeleted={() => {
                reload();
                onChanged?.();
              }}
            />
          ))}
        </ul>
      )}
      <OutcomeAlert
        outcome={outcome}
        onWrite={writeFile}
        onDone={() => {
          replaceOffer(undefined);
          setOutcome(NO_OUTCOME);
          heading.current?.focus();
        }}
      />
      {refusal !== undefined && (
        <Alert
          color="error"
          role={alertRoleFor("error")}
          title="The identity was not added"
          mb="sm"
        >
          {refusal}
        </Alert>
      )}
      <NewIdentityForm
        name={name}
        error={nameError}
        inputRef={nameInput}
        busy={busy}
        onNameChange={(value) => {
          setName(value);
          setNameError(undefined);
        }}
        onMake={make}
      />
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
  return (
    <li className={styles.savedRow}>
      <div className={styles.savedRowMain}>
        {entry.kind === "usable" ? (
          <>
            <span className={styles.savedRowLabel}>{entry.identity.name}</span>
            <span
              className={`${styles.small} ${styles.mono} ${styles.wrapAnywhere}`}
            >
              {entry.identity.fingerprint}
            </span>
          </>
        ) : (
          <>
            <span
              className={`${styles.small} ${styles.mono} ${styles.wrapAnywhere}`}
            >
              {entry.storedUnder}
            </span>
            <span className={styles.small}>
              {UNUSABLE_STORED_IDENTITY_MESSAGE}
            </span>
          </>
        )}
      </div>
      <div className={styles.savedRowActions}>
        {entry.kind === "usable" && (
          <>
            <CopyButton value={entry.identity.fingerprint} timeout={COPIED_MS}>
              {({ copied, copy }) => (
                <>
                  <Button
                    variant="default"
                    onClick={copy}
                    aria-label={`${copied ? "Copied" : "Copy"} fingerprint of ${entry.identity.name}`}
                  >
                    {copied ? "Copied" : "Copy fingerprint"}
                  </Button>
                  <VisuallyHidden
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                  >
                    {copied ? "Copied" : ""}
                  </VisuallyHidden>
                </>
              )}
            </CopyButton>
            <SaveCertificateButton identity={entry.identity} />
          </>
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
            {entry.kind === "usable"
              ? `Delete "${entry.identity.name}"? This browser can no longer sign with it. It cannot be undone here.`
              : "Delete this identity? It cannot be undone here."}
          </p>
          <p className={`${styles.small} ${styles.sub}`}>
            If you saved its file, you can load it again. Otherwise a new
            identity has a new fingerprint, and every partner who pinned this
            one refuses it until they pin the new one, by a new invitation, or,
            if they invited you from the command line, by setting
            signing.partner_fingerprint in their alcove.yaml.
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
        <NewIdentityFileOffer
          name={outcome.identity.name}
          written={outcome.written}
          onWrite={onWrite}
          onDone={onDone}
        />
      );
  }
}

/**
 * The offer of a new identity's file: saving it, and how the command line
 * uses it once saved. Shown until Done, which drops the file.
 */
export function NewIdentityFileOffer({
  name,
  written,
  onWrite,
  onDone,
}: {
  name: string;
  written: boolean;
  onWrite: () => void;
  onDone: () => void;
}) {
  return (
    <Alert
      color={written ? "success" : "warn"}
      role={alertRoleFor(written ? "success" : "warn")}
      title={`Made "${name}"`}
      mb="sm"
    >
      {written ? (
        <>
          <p className={styles.small}>
            Find the file in your browser&apos;s downloads. Keep it private:
            anyone with it can sign as you.
          </p>
          <p className={styles.small}>
            On the command line machine, make the file readable only by you, set{" "}
            <code>signing.mode</code> to <code>certificate</code>, set{" "}
            <code>signing.identity_file</code> to its path, and set{" "}
            <code>linkage_terms.identity</code> in the configuration to exactly
            &quot;{name}&quot;.
          </p>
        </>
      ) : (
        <p className={styles.small}>
          Save it to a file to use it in the command line app or another
          browser. You can only do this now.
        </p>
      )}
      <div className={styles.savedRowActions}>
        <Button variant="default" onClick={onWrite}>
          {written ? "Save again" : "Save to a file"}
        </Button>
        <Button variant="subtle" onClick={onDone}>
          {written ? "Done" : "Done without saving"}
        </Button>
      </div>
    </Alert>
  );
}

function NewIdentityForm({
  name,
  error,
  inputRef,
  busy,
  onNameChange,
  onMake,
}: {
  name: string;
  error: string | undefined;
  inputRef: Ref<HTMLInputElement>;
  busy: boolean;
  onNameChange: (name: string) => void;
  onMake: () => void;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onMake();
      }}
    >
      <TextInput
        ref={inputRef}
        label="Name or agency"
        description="The name your partner sees in the exchange terms."
        value={name}
        error={error}
        onChange={(event) => onNameChange(event.currentTarget.value)}
      />
      <Button type="submit" mt="sm" disabled={busy}>
        Make a new identity
      </Button>
    </form>
  );
}
