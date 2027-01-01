import { useCallback, useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  CopyButton,
  FileButton,
  TextInput,
  VisuallyHidden,
} from "@mantine/core";

import { isDualCertificate } from "@alcove/signing/signingIdentity";

import { alertRoleFor } from "@theme";

import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  SigningIdentityRefusedError,
  UNUSABLE_STORED_IDENTITY_MESSAGE,
  createSigningIdentity,
  deleteSigningIdentity,
  fingerprintStart,
  listSigningIdentities,
  loadSigningIdentityFile,
  signingIdentityFailureMessage,
} from "@psi/signingIdentityStore";

import styles from "@styles/app.module.css";

import {
  AFTER_EVERY_LINE_MS,
  AFTER_FILE_DIALOG_MS,
  useSpokenAfterOthers,
} from "./useDeferredAnnouncement";
import { AsyncConfirmButton } from "./AsyncConfirmButton";
import { BusyButton } from "./BusyButton";
import { SpokenAlert } from "./SpokenAlert";
import { StatusRegion } from "./StatusRegion";
import { focusHeadingWhenGone } from "./focusWhenGone";
import { triggerBlobDownload } from "./blobDownload";

import type { Ref } from "react";

import type {
  BrowserSigningIdentity,
  SigningIdentityFileOffer,
  SigningIdentityListing,
} from "@psi/signingIdentityStore";

/** The heading's id, which names the section's list. */
const HEADING_ID = "signing-identities-heading";

/** How long a copied fingerprint's button and announcement say so. */
const COPIED_MS = 1500;

/** A new identity whose file is offered. */
export interface OfferedIdentity {
  identity: BrowserSigningIdentity;
  /** How many times its file has been saved. */
  timesSaved: number;
}

/** What the last make or load that succeeded left to say. */
type Outcome =
  | { kind: "none" }
  | ({ kind: "made" } & OfferedIdentity)
  | { kind: "loaded"; name: string; added: boolean };

/** The title of a refused or failed make or load. */
const NOT_ADDED_TITLE = "The signing key was not added";

const NO_OUTCOME: Outcome = { kind: "none" };

/** The outcome to show beside a new action: a made identity's offer stays
 * until an action succeeds, any other outcome is cleared. */
function keepOffer(current: Outcome): Outcome {
  return current.kind === "made" ? current : NO_OUTCOME;
}

/**
 * The signing identities this browser holds: each one's name and
 * fingerprint, and that it signs with ECDSA P-256 alone where it has no
 * ML-DSA-87 key, with a copy of the fingerprint and a delete, and the controls
 * that make a new identity or load one from the command line's identity file.
 * A new identity's file is offered until Done, a make or load that succeeds,
 * or the section unmounting; a refused or failed one leaves it offered, its
 * alert shown beside the refusal. One status region, on the page throughout,
 * says that a key was made, loaded, or saved to a file.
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
  const [refusal, setRefusal] = useState<{ title: string; message: string }>();
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string>();
  const [busy, setBusy] = useState<"make" | "load">();
  const offer = useRef<SigningIdentityFileOffer | undefined>(undefined);
  const unmounted = useRef(false);
  const resetFileChoice = useRef<() => void>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const spokenOffer = useSpokenIdentityOffer(
    outcome.kind === "made" ? outcome : undefined,
  );
  const loadedText =
    outcome.kind !== "loaded"
      ? ""
      : outcome.added
        ? `Loaded "${outcome.name}".`
        : `"${outcome.name}" is already in this browser.`;
  const spokenLoaded = useSpokenAfterOthers(loadedText, AFTER_FILE_DIALOG_MS);

  const reload = useCallback(
    () =>
      listSigningIdentities().then(
        (entries) => {
          setUnreadable(false);
          setListing(entries);
        },
        () => setUnreadable(true),
      ),
    [],
  );

  useEffect(() => {
    unmounted.current = false;
    void reload();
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
    setBusy(undefined);
    void reload();
    onChanged?.();
  }

  function make() {
    setRefusal(undefined);
    setNameError(undefined);
    setOutcome(keepOffer);
    setBusy("make");
    void createSigningIdentity(name)
      .then(
        (made) => {
          if (unmounted.current) {
            made.file.discard();
            return;
          }
          replaceOffer(made.file);
          setOutcome({ kind: "made", identity: made.identity, timesSaved: 0 });
          setName("");
        },
        (error: unknown) => {
          if (error instanceof SigningIdentityRefusedError) {
            setNameError(error.message);
            nameInput.current?.focus();
          } else
            setRefusal({
              title: NOT_ADDED_TITLE,
              message: signingIdentityFailureMessage(error),
            });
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
      setRefusal({
        title: NOT_ADDED_TITLE,
        message: OVERSIZE_IDENTITY_FILE_MESSAGE,
      });
      return;
    }
    setRefusal(undefined);
    setOutcome(keepOffer);
    setBusy("load");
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
        (error: unknown) =>
          setRefusal({
            title: NOT_ADDED_TITLE,
            message: signingIdentityFailureMessage(error),
          }),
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
    setOutcome({ ...outcome, timesSaved: outcome.timesSaved + 1 });
  }

  return (
    <section className={styles.importSection} aria-labelledby={HEADING_ID}>
      <h2
        id={HEADING_ID}
        ref={heading}
        tabIndex={-1}
        className={styles.lobbyHelpHeading}
      >
        Signing keys
      </h2>
      <p className={`${styles.small} ${styles.sub}`}>
        Signing keys are kept in this browser. An invitation you create while
        signing states its key&apos;s fingerprint. To use a new key in the
        command line app, save it to a file when you make it. To check a receipt
        one of them signed, use its fingerprint on the Verify page.
      </p>
      {unreadable ? (
        <Alert color="error" role={alertRoleFor("error")} mb="sm">
          This browser could not read its signing keys. Reload the page to try
          again.
        </Alert>
      ) : listing === undefined ? null : listing.length === 0 ? (
        <p className={styles.small}>This browser holds no signing keys.</p>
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
                const reloaded = reload();
                onChanged?.();
                return reloaded;
              }}
            />
          ))}
        </ul>
      )}
      <StatusRegion>
        {spokenLoaded !== "" && <VisuallyHidden>{spokenLoaded}</VisuallyHidden>}
        {spokenOffer !== "" && <VisuallyHidden>{spokenOffer}</VisuallyHidden>}
      </StatusRegion>
      {loadedText !== "" && (
        <Alert color="success" role="presentation" mb="sm">
          {loadedText}
        </Alert>
      )}
      {outcome.kind === "made" && (
        <NewIdentityFileOffer
          name={outcome.identity.name}
          written={outcome.timesSaved > 0}
          onWrite={writeFile}
          onDone={() => {
            replaceOffer(undefined);
            setOutcome(NO_OUTCOME);
            heading.current?.focus();
          }}
        />
      )}
      {refusal !== undefined && (
        <SpokenAlert color="error" title={refusal.title} mb="sm">
          {refusal.message}
        </SpokenAlert>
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
        disabled={busy !== undefined}
      >
        {(props) => (
          <BusyButton
            mt="sm"
            variant="default"
            busy={busy === "load"}
            disabled={busy === "make"}
            {...props}
          >
            Load a signing key from a file
          </BusyButton>
        )}
      </FileButton>
    </section>
  );
}

/** What the delete of an identity says of loading its file again and of the
 * partners that pinned it. */
const DELETE_NOTE =
  "If you saved its file, you can load it again. Otherwise a new key has a " +
  "new fingerprint, and every partner who pinned this one refuses it until " +
  "they trust the new one on their side, from their refusal of it. Note its " +
  "fingerprint first: receipts it signed verify only with it.";

function IdentityRow({
  entry,
  onDeleted,
}: {
  entry: SigningIdentityListing;
  onDeleted: () => Promise<void>;
}) {
  const storedUnder =
    entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder;
  return (
    <li className={styles.savedRow}>
      <div className={styles.savedRowMain}>
        {entry.kind === "usable" ? (
          <>
            <p className={styles.savedRowLabel}>{entry.identity.name}</p>
            <p
              className={`${styles.small} ${styles.mono} ${styles.wrapAnywhere}`}
            >
              {entry.identity.fingerprint}
            </p>
            {!isDualCertificate(entry.identity.handle.certificate) && (
              <p className={styles.small}>Signs with ECDSA P-256 alone.</p>
            )}
          </>
        ) : (
          <>
            <p
              className={`${styles.small} ${styles.mono} ${styles.wrapAnywhere}`}
            >
              {entry.storedUnder}
            </p>
            <p className={styles.small}>{UNUSABLE_STORED_IDENTITY_MESSAGE}</p>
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
                    aria-label={`${copied ? "Copied" : "Copy"} fingerprint of ${entry.identity.name} (${fingerprintStart(entry.identity.fingerprint)})`}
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
          </>
        )}
        <AsyncConfirmButton
          triggerLabel="Delete"
          {...(entry.kind === "usable" && {
            triggerAriaLabel: `Delete ${entry.identity.name} (${fingerprintStart(entry.identity.fingerprint)})`,
          })}
          title="Delete from this browser"
          confirmLabel="Delete"
          failureTitle="That key could not be deleted"
          failureText="Deleting it from this browser failed. Nothing was deleted; try again."
          onConfirm={async () => {
            await deleteSigningIdentity(storedUnder);
            await onDeleted();
          }}
        >
          <p>
            {entry.kind === "usable"
              ? `Delete "${entry.identity.name}" (${fingerprintStart(entry.identity.fingerprint)})? This browser can no longer sign with it. It cannot be undone here.`
              : "Delete this key? It cannot be undone here."}
          </p>
          <p className={`${styles.small} ${styles.sub}`}>{DELETE_NOTE}</p>
        </AsyncConfirmButton>
      </div>
    </li>
  );
}

/**
 * What a status region says of a new identity's offer, which is outside the
 * region: that the key was made and what can only be done now, then each start
 * of its file's download, whose end the browser does not report. The region is
 * empty before each, so that a sentence in the words of the last one is a
 * change, and the sentence comes after the page's other lines, such as the one
 * saying that the invitation can be created.
 */
export function useSpokenIdentityOffer(
  offered: OfferedIdentity | undefined,
): string {
  const occurrence =
    offered === undefined
      ? ""
      : `${offered.identity.fingerprint} ${offered.timesSaved}`;
  const due = useSpokenAfterOthers(occurrence, AFTER_EVERY_LINE_MS);
  if (offered === undefined || due !== occurrence) return "";
  return offered.timesSaved === 0
    ? `The signing key "${offered.identity.name}" was made. To use it outside this browser, save it to a file. You can only do this now.`
    : `The download of the signing key "${offered.identity.name}" was started. Check that it reached your downloads folder, and keep the file private.`;
}

/**
 * The offer of a new identity's file: saving it, and how the
 * command line uses it once saved. Shown until Done, which drops the file. A
 * status region outside it says what it offers ({@link useSpokenIdentityOffer}).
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
      color={written ? "success" : "info"}
      role="presentation"
      title={`Made "${name}"`}
      mb="sm"
    >
      {written ? (
        <>
          <p className={styles.small}>
            The download was started. Check that the file reached your downloads
            folder before you choose Done. Keep it private: anyone with it can
            sign as you.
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
          This signing key is kept in this browser. Save it to a file to use it
          in the command line app or another browser. You can only do this now.
        </p>
      )}
      <div className={styles.savedRowActions}>
        <Button variant="default" onClick={onWrite}>
          {written ? "Save again" : "Save to a file"}
        </Button>
        <Button ref={focusHeadingWhenGone} variant="subtle" onClick={onDone}>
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
  busy: "make" | "load" | undefined;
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
      <BusyButton
        type="submit"
        mt="sm"
        busy={busy === "make"}
        disabled={busy === "load"}
      >
        Make a new signing key
      </BusyButton>
    </form>
  );
}
