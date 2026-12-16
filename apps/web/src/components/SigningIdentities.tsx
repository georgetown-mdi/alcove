import { useCallback, useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  CopyButton,
  FileButton,
  Modal,
  TextInput,
  VisuallyHidden,
} from "@mantine/core";

import { alertRoleFor } from "@theme";

import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  SigningIdentityRefusedError,
  UNUSABLE_STORED_IDENTITY_MESSAGE,
  UPGRADE_NOTE,
  UPGRADE_UNAVAILABLE_MESSAGE,
  browserSignsMlDsa87,
  createSigningIdentity,
  deleteSigningIdentity,
  fingerprintStart,
  isUpgradable,
  listSigningIdentities,
  loadSigningIdentityFile,
  signingCertificateFile,
  signingIdentityFailureMessage,
  successorOf,
  upgradeSigningIdentity,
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

/** What the last make, upgrade, or load that succeeded left to say. An
 * upgrade's `movedExchanges` is the number of saved exchanges it moved. */
type Outcome =
  | { kind: "none" }
  | {
      kind: "made";
      identity: BrowserSigningIdentity;
      written: boolean;
      movedExchanges?: number;
    }
  | { kind: "loaded"; name: string; added: boolean };

/** The title of a refused or failed make or load. */
const NOT_ADDED_TITLE = "The identity was not added";

/** The title of a refused or failed upgrade. */
const NOT_UPGRADED_TITLE = "The identity was not upgraded";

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
      aria-label={`Save certificate of ${identity.name} (${fingerprintStart(identity.fingerprint)})`}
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
 * An identity without an ML-DSA-87 key has an upgrade, which this browser's
 * row note offers only where the browser signs with ML-DSA-87.
 * A new or upgraded identity's file is offered until Done, a make, upgrade,
 * or load that succeeds, or the section unmounting; a refused or failed one
 * leaves it offered, its alert shown beside the refusal.
 */
export function SigningIdentities({
  onChanged,
}: {
  /** Called once a make, upgrade, load, or delete has changed the identities
   * held. */
  onChanged?: () => void;
} = {}) {
  const [listing, setListing] = useState<Array<SigningIdentityListing>>();
  const [unreadable, setUnreadable] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(NO_OUTCOME);
  const [refusal, setRefusal] = useState<{ title: string; message: string }>();
  const [signsMlDsa87, setSignsMlDsa87] = useState<boolean>();
  const [upgrading, setUpgrading] = useState<BrowserSigningIdentity>();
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
    void browserSignsMlDsa87().then((signs) => {
      if (!unmounted.current) setSignsMlDsa87(signs);
    });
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
          } else
            setRefusal({
              title: NOT_ADDED_TITLE,
              message: signingIdentityFailureMessage(error),
            });
        },
      )
      .finally(settle);
  }

  function askUpgrade(identity: BrowserSigningIdentity) {
    setRefusal(undefined);
    setNameError(undefined);
    if (signsMlDsa87 === false)
      setRefusal({
        title: NOT_UPGRADED_TITLE,
        message: UPGRADE_UNAVAILABLE_MESSAGE,
      });
    else setUpgrading(identity);
  }

  async function upgrade(identity: BrowserSigningIdentity): Promise<void> {
    setOutcome(keepOffer);
    setBusy(true);
    try {
      const upgraded = await upgradeSigningIdentity(identity.fingerprint);
      if (unmounted.current) {
        upgraded.file.discard();
        return;
      }
      replaceOffer(upgraded.file);
      setUpgrading(undefined);
      setOutcome({
        kind: "made",
        identity: upgraded.identity,
        written: false,
        movedExchanges: upgraded.movedExchanges,
      });
      reload();
      onChanged?.();
    } finally {
      setBusy(false);
    }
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
              upgradable={
                entry.kind === "usable" && isUpgradable(entry.identity, listing)
              }
              successor={
                entry.kind === "usable"
                  ? successorOf(entry.identity, listing)
                  : undefined
              }
              signsMlDsa87={signsMlDsa87 === true}
              onUpgrade={askUpgrade}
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
          title={refusal.title}
          mb="sm"
        >
          {refusal.message}
        </Alert>
      )}
      {upgrading !== undefined && (
        <UpgradeDialog
          identity={upgrading}
          busy={busy}
          onUpgrade={() => upgrade(upgrading)}
          onClose={() => setUpgrading(undefined)}
        />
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

/** What a replaced identity's row says of the identity that replaced it. */
function replacedNote(successor: BrowserSigningIdentity): string {
  return `Replaced by the upgraded identity whose fingerprint starts with ${fingerprintStart(successor.fingerprint)}`;
}

/** What the delete of an identity says of loading its file again and of the
 * partners that pinned it. */
const DELETE_NOTE =
  "If you saved its file, you can load it again. Otherwise a new identity has a " +
  "new fingerprint, and every partner who pinned this one refuses it until " +
  "they trust the new one on their side, from their refusal of it.";

/** What the delete of a replaced identity says: its successor stays, but an
 * exchange that still signs with the replaced identity cannot sign once it is
 * deleted. */
function replacedDeleteNote(successor: BrowserSigningIdentity): string {
  return (
    `The upgraded identity whose fingerprint starts with ${fingerprintStart(successor.fingerprint)} stays in this ` +
    "browser. An exchange that still signs with this identity, saved or from " +
    "an invitation you already sent, cannot sign once it is deleted. If you " +
    "saved its file, you can load it again."
  );
}

function IdentityRow({
  entry,
  upgradable,
  successor,
  signsMlDsa87,
  onUpgrade,
  onDeleted,
}: {
  entry: SigningIdentityListing;
  /** Whether the identity can be upgraded: it has no ML-DSA-87 key and no
   * held identity succeeds it. */
  upgradable: boolean;
  /** The held identity that replaced this one by an upgrade, if any. */
  successor: BrowserSigningIdentity | undefined;
  /** Whether this browser signs with ML-DSA-87: the upgrade note shows only
   * then. */
  signsMlDsa87: boolean;
  onUpgrade: (identity: BrowserSigningIdentity) => void;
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
            {successor !== undefined && (
              <span className={styles.small}>{replacedNote(successor)}</span>
            )}
            {upgradable && signsMlDsa87 && (
              <span className={styles.small}>{UPGRADE_NOTE}</span>
            )}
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
            <SaveCertificateButton identity={entry.identity} />
            {upgradable && (
              <Button
                variant="default"
                aria-label={`Upgrade ${entry.identity.name}`}
                onClick={() => onUpgrade(entry.identity)}
              >
                Upgrade
              </Button>
            )}
          </>
        )}
        <AsyncConfirmButton
          triggerLabel="Delete"
          {...(entry.kind === "usable" && {
            triggerAriaLabel: `Delete ${entry.identity.name} (${fingerprintStart(entry.identity.fingerprint)})`,
          })}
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
              ? `Delete "${entry.identity.name}" (${fingerprintStart(entry.identity.fingerprint)})? This browser can no longer sign with it. It cannot be undone here.`
              : "Delete this identity? It cannot be undone here."}
          </p>
          <p className={`${styles.small} ${styles.sub}`}>
            {successor === undefined
              ? DELETE_NOTE
              : replacedDeleteNote(successor)}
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
          {...(outcome.movedExchanges !== undefined && {
            upgrade: {
              movedExchanges: outcome.movedExchanges,
              fingerprint: outcome.identity.fingerprint,
            },
          })}
        />
      );
  }
}

/** What an upgrade's outcome says of the saved exchanges it moved. */
function movedExchangesSentence(moved: number): string {
  if (moved === 0) return "No saved exchange signs with it yet.";
  return moved === 1
    ? "1 saved exchange signs with it in place of the old identity."
    : `${moved} saved exchanges sign with it in place of the old identity.`;
}

/**
 * The confirm of an upgrade: what the new identity is, and what happens to
 * the saved exchanges and the partners that pinned the old one. Closes once
 * the upgrade succeeds; a refusal or failure keeps it open with the cause.
 */
function UpgradeDialog({
  identity,
  busy,
  onUpgrade,
  onClose,
}: {
  identity: BrowserSigningIdentity;
  /** Whether a make, load, or upgrade is running. */
  busy: boolean;
  onUpgrade: () => Promise<void>;
  onClose: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();

  function confirm() {
    setPending(true);
    setFailure(undefined);
    onUpgrade().then(
      () => setPending(false),
      (error: unknown) => {
        setPending(false);
        setFailure(
          error instanceof SigningIdentityRefusedError
            ? error.message
            : "This browser could not save the upgraded identity. Nothing " +
                "was changed; try again.",
        );
      },
    );
  }

  return (
    <Modal
      opened
      onClose={() => {
        if (!pending) onClose();
      }}
      closeButtonProps={{ disabled: pending }}
      title={`Upgrade "${identity.name}"`}
      centered
      transitionProps={{ duration: 0 }}
    >
      <p>
        This makes a new identity with the same name that signs with ML-DSA-87
        as well as P-256. It has a new fingerprint.
      </p>
      <p className={styles.small}>
        Saved exchanges that use this identity switch to the new one. Each
        partner&apos;s app moves to the new fingerprint at its next exchange
        with you. Where it cannot record the move, it shows your partner how to.
      </p>
      <p className={styles.small}>
        This identity stays in this browser until you delete it, so invitations
        you have already sent can still be signed with it. If you use it in the
        command line app, save the new identity&apos;s file when it is offered
        and set <code>signing.identity_file</code> to it.
      </p>
      {failure !== undefined && (
        <Alert
          role="alert"
          color="error"
          title={NOT_UPGRADED_TITLE}
          mt="sm"
          mb="sm"
        >
          {failure}
        </Alert>
      )}
      <div
        className={`${styles.savedRowActions} ${styles.savedRowActionsBelow}`}
      >
        <Button variant="default" disabled={pending} onClick={onClose}>
          Cancel
        </Button>
        <Button loading={pending} disabled={busy && !pending} onClick={confirm}>
          Upgrade
        </Button>
      </div>
    </Modal>
  );
}

/**
 * The offer of a new or upgraded identity's file: saving it, and how the
 * command line uses it once saved. Shown until Done, which drops the file.
 */
export function NewIdentityFileOffer({
  name,
  written,
  onWrite,
  onDone,
  upgrade,
}: {
  name: string;
  written: boolean;
  onWrite: () => void;
  onDone: () => void;
  /** For an upgrade, the number of saved exchanges it moved and the upgraded
   * identity's fingerprint. */
  upgrade?: { movedExchanges: number; fingerprint: string };
}) {
  return (
    <Alert
      color={written ? "success" : "info"}
      role={alertRoleFor(written ? "success" : "info")}
      title={upgrade === undefined ? `Made "${name}"` : `Upgraded "${name}"`}
      mb="sm"
    >
      {upgrade !== undefined && (
        <>
          <p className={styles.small}>
            Its fingerprint is{" "}
            <span className={`${styles.mono} ${styles.wrapAnywhere}`}>
              {upgrade.fingerprint}
            </span>
            .
          </p>
          <p className={styles.small}>
            {movedExchangesSentence(upgrade.movedExchanges)}
          </p>
        </>
      )}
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
