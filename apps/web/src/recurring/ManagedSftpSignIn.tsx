import { useCallback, useEffect, useRef, useState } from "react";

import { Alert, Button, Checkbox, Group, Text } from "@mantine/core";

import {
  NO_SFTP_SIGN_IN,
  sftpCredential,
  sftpSignInError,
  sftpSignInStep,
} from "@exchange/sftpSignIn";
import {
  forgetManagedSftpCredential,
  readManagedSftpCredential,
  rememberManagedSftpCredential,
} from "@psi/managed/managedSftpCredential";
import {
  managedSftpRunTarget,
  sftpDocumentNamesCredential,
} from "@psi/managed/managedExchangeRecord";
import { BusyButton } from "@components/BusyButton";
import { SftpSignInFields } from "@web/SftpSignInFields";
import { StatusRegion } from "@components/StatusRegion";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import styles from "@styles/app.module.css";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedSftpCredential } from "@psi/managed/managedSftpCredential";
import type { PersonSshCredential } from "@psi/transport/browserSsh/browserSshClient";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/** The section's heading, which the run's alerts send the operator to. */
export const SFTP_SIGN_IN_HEADING = "SFTP sign-in";

/** The choice to remember what is given, off at first. */
export const REMEMBER_SIGN_IN_LABEL = "Save in this browser for later runs";

/** What remembering each means, beside the choice. */
export const REMEMBER_SIGN_IN_NOTE: Readonly<
  Record<SftpSignIn["method"], string>
> = {
  "key-file":
    "The browser does not let the saved key be exported, and the file and its passphrase are not saved.",
  password:
    "Anyone who can open this browser profile can read a saved password; a private key file is safer.",
};

/** What the section says of each kind of remembered sign-in. */
export const SAVED_SIGN_IN_TEXT: Readonly<
  Record<ManagedSftpCredential["method"], string>
> = {
  "key-file": "Runs sign in with your private key, saved in this browser.",
  password: "Runs sign in with your password, saved in this browser.",
  "browser-key":
    "Runs sign in with a key that an earlier version of Alcove made in this browser, until you replace it.",
};

/** What the section says where nothing is remembered. */
export const NO_SAVED_SIGN_IN_TEXT =
  "Nothing is saved in this browser to sign in with, so each run asks for it.";

/** What it says instead of an exchange that was imported. */
export const IMPORTED_SIGN_IN_TEXT =
  "An imported file never holds your SFTP key or password, so give it here.";

/** What it adds where the configuration names the command line's own
 * credential. */
export const COMMAND_LINE_CREDENTIAL_NOTE =
  "The configuration's own SFTP credential is for Alcove on the command line, " +
  "and this browser cannot read it.";

const UNUSABLE_SIGN_IN_TEXT =
  "This browser cannot use the sign-in saved for this exchange. Replace it.";
const READ_FAILED_TEXT =
  "The saved sign-in could not be read. Reload the page to try again.";
const SAVE_FAILED_TEXT = "This browser could not save the sign-in. Try again.";
const FORGET_FAILED_TEXT =
  "This browser could not remove the saved sign-in. Try again.";
const EXCHANGE_CHANGED_TEXT =
  "This exchange changed after this page opened, so the sign-in was not saved. Reload the page and save it again.";

/** What this browser remembers, as the section last read it. */
type SavedSignIn =
  | { kind: "reading" | "none" | "unusable" | "read-failed" }
  | { kind: "held"; method: ManagedSftpCredential["method"] };

/** What {@link useManagedSftpSignIn} hands the page. */
export interface ManagedSftpSignInHost {
  /** What the section renders, absent for an exchange that does not run over
   * SFTP here. */
  section: Omit<Parameters<typeof ManagedSftpSignIn>[0], "running"> | undefined;
  /** Whether what is remembered is still being read. */
  reading: boolean;
  /** Whether a run could sign in, showing at the fields what is missing
   * otherwise. */
  ready: () => boolean;
  /** What was given for the run that starts, dropped from the page and
   * remembered where that was chosen; undefined where the run signs in with
   * what is remembered. */
  take: () => PersonSshCredential | undefined;
}

/**
 * What `record`'s exchange signs in to its SFTP server with, on its page: what
 * this browser remembers, and what the operator gives for the next run. What is
 * given stays in this page's memory until a run takes it or it is remembered.
 */
export function useManagedSftpSignIn(
  record: ManagedExchangeRecord | undefined,
): ManagedSftpSignInHost {
  const sftp =
    record !== undefined && managedSftpRunTarget(record) !== undefined
      ? record
      : undefined;
  const [saved, setSaved] = useState<SavedSignIn>({ kind: "reading" });
  const [replacing, setReplacing] = useState(false);
  const [given, setGiven] = useState<SftpSignIn>(NO_SFTP_SIGN_IN);
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string>();
  const [writing, setWriting] = useState(false);
  const [writeFailure, setWriteFailure] = useState<string>();
  const [done, setDone] = useState<string>();
  const firstField = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const read = useCallback(async () => {
    if (sftp === undefined) return;
    try {
      const found = await readManagedSftpCredential(sftp);
      setSaved(
        found.kind === "held"
          ? { kind: "held", method: found.credential.method }
          : found.kind === "none" || found.kind === "unusable"
            ? { kind: found.kind }
            : { kind: "read-failed" },
      );
    } catch {
      setSaved({ kind: "read-failed" });
    }
  }, [sftp]);
  // A run or another tab may have changed the record, and what is kept with it.
  useEffect(() => void read(), [read]);

  const step = sftpSignInStep(given);
  useAppShellUpdateHold(step === undefined, "edits");
  const asks = saved.kind === "none" || replacing;

  function reset() {
    setGiven(NO_SFTP_SIGN_IN);
    setRemember(false);
    setReplacing(false);
    setError(undefined);
  }

  /** Run `write`, and show `success`, or why it failed. Returns whether it
   * succeeded. */
  async function store(
    write: () => Promise<string | undefined>,
    success: string,
    failed: string,
  ): Promise<boolean> {
    setWriting(true);
    setWriteFailure(undefined);
    setDone(undefined);
    const refusal = await write().catch(() => failed);
    await read();
    setWriting(false);
    setWriteFailure(refusal);
    if (refusal === undefined) setDone(success);
    return refusal === undefined;
  }

  async function saveGiven(
    shown: ManagedExchangeRecord,
    credential: PersonSshCredential,
  ): Promise<boolean> {
    return await store(
      async () =>
        (await rememberManagedSftpCredential(shown, credential))
          ? undefined
          : EXCHANGE_CHANGED_TEXT,
      "The sign-in is saved.",
      SAVE_FAILED_TEXT,
    );
  }

  function complete(): boolean {
    const problem = sftpSignInError(given);
    setError(problem);
    if (problem !== undefined) firstField.current?.focus();
    return problem === undefined;
  }

  return {
    reading: sftp !== undefined && saved.kind === "reading",
    ready: () => sftp === undefined || saved.kind !== "none" || complete(),
    take: () => {
      if (sftp === undefined || !asks || step !== undefined) return undefined;
      const credential = sftpCredential(given);
      if (replacing || remember) void saveGiven(sftp, credential);
      reset();
      return credential;
    },
    section:
      sftp === undefined || saved.kind === "reading"
        ? undefined
        : {
            saved,
            commandLineCredential: sftpDocumentNamesCredential(
              sftp.exchangeFile,
            ),
            asks,
            replacing,
            given,
            remember,
            error,
            writing,
            writeFailure,
            done,
            headingRef: heading,
            firstRef: (node) => {
              firstField.current = node;
            },
            onGiven: (next) => {
              setGiven(next);
              setError(undefined);
            },
            onRemember: setRemember,
            onReplace: () => {
              setReplacing(true);
              setDone(undefined);
              heading.current?.focus();
            },
            onKeep: () => {
              reset();
              heading.current?.focus();
            },
            onSave: () => {
              if (!complete()) return;
              void saveGiven(sftp, sftpCredential(given)).then((stored) => {
                if (!stored) return;
                reset();
                heading.current?.focus();
              });
            },
            onForget: () =>
              void store(
                async () => {
                  await forgetManagedSftpCredential(sftp.id);
                  return undefined;
                },
                "The saved sign-in is removed from this browser.",
                FORGET_FAILED_TEXT,
              ).then(() => heading.current?.focus()),
          },
  };
}

/**
 * How runs of a saved SFTP exchange sign in, on its page: what this browser
 * remembers, with Replace and Forget, or the fields that take the operator's
 * private key file or password, with the choice to remember it.
 */
export function ManagedSftpSignIn({
  saved,
  imported = false,
  commandLineCredential,
  asks,
  replacing,
  given,
  remember,
  error,
  writing,
  writeFailure,
  done,
  running,
  headingRef,
  firstRef,
  onGiven,
  onRemember,
  onReplace,
  onKeep,
  onSave,
  onForget,
}: {
  saved: SavedSignIn;
  /** Whether no run has succeeded since the exchange was imported. */
  imported?: boolean;
  commandLineCredential: boolean;
  /** Whether the fields are shown. */
  asks: boolean;
  /** Whether what is given takes the place of what is remembered. */
  replacing: boolean;
  given: SftpSignIn;
  remember: boolean;
  error: string | undefined;
  /** Whether what is remembered is being changed. */
  writing: boolean;
  writeFailure: string | undefined;
  /** What the last change did. */
  done: string | undefined;
  running: boolean;
  headingRef: React.Ref<HTMLHeadingElement>;
  firstRef: (node: HTMLElement | null) => void;
  onGiven: (given: SftpSignIn) => void;
  onRemember: (remember: boolean) => void;
  onReplace: () => void;
  /** Leaves what is remembered in place. */
  onKeep: () => void;
  onSave: () => void;
  onForget: () => void;
}) {
  const held = running || writing;
  const note = REMEMBER_SIGN_IN_NOTE[given.method];
  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow} ref={headingRef} tabIndex={-1}>
        {SFTP_SIGN_IN_HEADING}
      </h2>
      {saved.kind === "held" && (
        <p className={styles.small}>{SAVED_SIGN_IN_TEXT[saved.method]}</p>
      )}
      {saved.kind === "none" && (
        <p className={styles.small}>
          {imported ? IMPORTED_SIGN_IN_TEXT : NO_SAVED_SIGN_IN_TEXT}
        </p>
      )}
      {(saved.kind === "unusable" || saved.kind === "read-failed") && (
        <Text size="sm" c="error">
          {saved.kind === "unusable" ? UNUSABLE_SIGN_IN_TEXT : READ_FAILED_TEXT}
        </Text>
      )}
      {commandLineCredential && (
        <p className={styles.small}>{COMMAND_LINE_CREDENTIAL_NOTE}</p>
      )}
      {asks ? (
        <>
          <SftpSignInFields
            signIn={given}
            onChange={onGiven}
            error={error}
            fixed={held}
            firstRef={firstRef}
            saved={replacing || remember}
          />
          {replacing ? (
            <Text size="sm" mt="sm">
              {note}
            </Text>
          ) : (
            <Checkbox
              label={REMEMBER_SIGN_IN_LABEL}
              description={note}
              checked={remember}
              disabled={held}
              onChange={(event) => onRemember(event.currentTarget.checked)}
              mt="sm"
            />
          )}
          {(replacing || remember) && (
            <Group mt="sm">
              <BusyButton
                variant="default"
                busy={writing}
                disabled={running}
                onClick={onSave}
              >
                Save sign-in
              </BusyButton>
              {replacing && (
                <Button variant="default" disabled={held} onClick={onKeep}>
                  Cancel
                </Button>
              )}
            </Group>
          )}
        </>
      ) : (
        saved.kind !== "read-failed" && (
          <Group mt="sm">
            <Button variant="default" disabled={held} onClick={onReplace}>
              Replace
            </Button>
            <Button variant="default" disabled={held} onClick={onForget}>
              Forget
            </Button>
          </Group>
        )
      )}
      {writeFailure !== undefined && (
        <Alert
          role="alert"
          color="error"
          title="The saved sign-in did not change"
          mt="sm"
        >
          {writeFailure}
        </Alert>
      )}
      <StatusRegion>
        {done !== undefined && (
          <p className={`${styles.small} ${styles.statusLineOk}`}>{done}</p>
        )}
      </StatusRegion>
    </div>
  );
}
