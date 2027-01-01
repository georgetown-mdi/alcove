import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Button, Checkbox, Group, Text } from "@mantine/core";

import {
  KEPT_SIGN_IN_NOTE,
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
import { ConfirmedActionButton } from "@components/ConfirmedActionButton";
import { SftpSignInFields } from "@web/SftpSignInFields";
import { SpokenAlert } from "@components/SpokenAlert";
import { StatusRegion } from "@components/StatusRegion";
import { givenSignInOutdatedText } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import styles from "@styles/app.module.css";

import type { AttendedSftpSignIn } from "./attendedRunLauncher";
import type { GivenSftpSignIn } from "@psi/managed/managedSftpRun";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedSftpCredential } from "@psi/managed/managedSftpCredential";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/** The section's heading, which the run's alerts send the operator to. */
export const SFTP_SIGN_IN_HEADING = "SFTP sign-in";

/** The choice to remember what is given, on at first. */
export const REMEMBER_SIGN_IN_LABEL = "Save in this browser for later runs";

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
const SAVE_AFTER_RUN_FAILED_TEXT =
  "The run signed in, but this browser could not save the sign-in. Give it " +
  "again under SFTP sign-in on the exchange's page.";
const SAVED_TEXT = "The sign-in is saved.";
/** Where no run has used what was saved. */
const SAVED_UNTRIED_TEXT =
  "The sign-in is saved. It has not been tried yet: run the exchange once to " +
  "try it.";
const FORGOTTEN_TEXT = "The saved sign-in is removed from this browser.";
const FORGET_FAILED_TEXT =
  "This browser could not remove the saved sign-in. Try again.";
const NO_LONGER_SAVED_TEXT =
  "This exchange is no longer saved in this browser, so the sign-in was not " +
  "saved.";

/** The title over a change to what is remembered that did not take. */
export const SIGN_IN_NOT_CHANGED_TITLE = "The saved sign-in did not change";

/** What Forget and Save sign-in say first where either removes a key made in
 * this browser. The person has no copy of it, as they do of their own key file
 * or password. */
const BROWSER_KEY_REMOVED_TEXT =
  "The key an earlier version of Alcove made in this browser will be removed, " +
  "and it cannot be recovered. Runs will need your own key file or password.";

/** What this browser remembers, as the section last read it. */
type SavedSignIn =
  | { kind: "reading" | "none" | "unusable" | "read-failed" }
  | { kind: "held"; method: ManagedSftpCredential["method"] };

function holdsBrowserKey(saved: SavedSignIn): boolean {
  return saved.kind === "held" && saved.method === "browser-key";
}

/** What was typed or opened, and the record the page showed as it was begun:
 * the sign-in is for that record's host, port, user name and relay alone. */
interface GivenAtPage {
  signIn: SftpSignIn;
  shown?: ManagedExchangeRecord | undefined;
}

const NOTHING_GIVEN: GivenAtPage = { signIn: NO_SFTP_SIGN_IN };

/** Whether `next` continues what `before` began: more of a password, or the
 * key of a file that was chosen. */
function continuesGiving(before: SftpSignIn, next: SftpSignIn): boolean {
  return next.method === "key-file"
    ? next.keyFile !== undefined
    : before.method === "password" &&
        before.password !== "" &&
        next.password !== "";
}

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
  /** What was given for the run that starts, dropped from the page, and
   * remembered once the server accepts it where that was chosen; undefined
   * where the run signs in with what is remembered. */
  take: () => AttendedSftpSignIn | undefined;
  /** Whether something is remembered, absent while that is not known and for
   * an exchange that does not run over SFTP here. */
  saved: boolean | undefined;
  /** Whether what is remembered is a key made in this browser, of which the
   * person has no copy. */
  browserKeySaved: boolean;
  /** Why the last change to what is remembered did not take. */
  writeFailure: string | undefined;
}

/**
 * What `record`'s exchange signs in to its SFTP server with, on its page: what
 * this browser remembers, and what the operator gives for the next run. What is
 * given stays in this page's memory until a run takes it or it is remembered.
 * `rereadRecord` shows the record another tab changed. `notSavedByRun` is why
 * this window's run of the exchange did not save its sign-in, whichever page
 * started the run; this page shows it from then on and reports it with
 * `notSavedShown`. What is remembered is read again once `runSaveSettled`.
 */
export function useManagedSftpSignIn(
  record: ManagedExchangeRecord | undefined,
  rereadRecord: () => void,
  notSavedByRun: string | undefined,
  notSavedShown: () => void,
  runSaveSettled: boolean,
): ManagedSftpSignInHost {
  const sftp =
    record !== undefined && managedSftpRunTarget(record) !== undefined
      ? record
      : undefined;
  const [saved, setSaved] = useState<SavedSignIn>({ kind: "reading" });
  const [replacing, setReplacing] = useState(false);
  const [{ signIn: given, shown }, setGiven] =
    useState<GivenAtPage>(NOTHING_GIVEN);
  const [remember, setRemember] = useState(true);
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
  useEffect(() => void read(), [read, runSaveSettled]);

  // A layout effect: a page with no record forgets an ended run in an effect.
  useLayoutEffect(() => {
    if (notSavedByRun === undefined) return;
    setWriteFailure(notSavedByRun);
    notSavedShown();
  }, [notSavedByRun, notSavedShown]);

  const step = sftpSignInStep(given);
  useAppShellUpdateHold(step === undefined, "edits");
  const asks = saved.kind === "none" || replacing;

  function dropGiven() {
    setGiven(NOTHING_GIVEN);
    setReplacing(false);
    setError(undefined);
  }

  /** Run `write`, and show `success`, or why it failed, which it returns. */
  async function store(
    write: () => Promise<string | undefined>,
    success: string,
    failed: string,
  ): Promise<string | undefined> {
    setWriting(true);
    setWriteFailure(undefined);
    setDone(undefined);
    const refusal = await write().catch(() => failed);
    await read();
    setWriting(false);
    setWriteFailure(refusal);
    if (refusal === undefined) setDone(success);
    return refusal;
  }

  async function saveGiven(
    { credential, givenFor }: GivenSftpSignIn,
    success: string,
    failed: string,
  ): Promise<string | undefined> {
    return await store(
      async () => {
        const refused = await rememberManagedSftpCredential(
          givenFor,
          credential,
        );
        switch (refused?.kind) {
          case undefined:
            return undefined;
          case "not-stored":
            return NO_LONGER_SAVED_TEXT;
          case "account-changed":
          case "not-sftp":
            return givenSignInOutdatedText("saved");
          default:
            return failed;
        }
      },
      success,
      failed,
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
    ready: () => sftp === undefined || !asks || complete(),
    take: () => {
      setWriteFailure(undefined);
      setDone(undefined);
      if (!asks || step !== undefined || shown === undefined) return undefined;
      const signIn = {
        credential: sftpCredential(given),
        givenFor: shown,
      };
      dropGiven();
      return replacing || remember
        ? {
            ...signIn,
            save: () =>
              saveGiven(signIn, SAVED_TEXT, SAVE_AFTER_RUN_FAILED_TEXT),
          }
        : signIn;
    },
    saved:
      sftp === undefined ||
      saved.kind === "reading" ||
      saved.kind === "read-failed"
        ? undefined
        : saved.kind === "held",
    browserKeySaved: holdsBrowserKey(saved),
    writeFailure,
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
              setGiven((before) => ({
                signIn: next,
                shown: continuesGiving(before.signIn, next)
                  ? before.shown
                  : sftp,
              }));
              setError(undefined);
            },
            onRemember: setRemember,
            onReplace: () => {
              setReplacing(true);
              setDone(undefined);
              heading.current?.focus();
            },
            onKeep: () => {
              dropGiven();
              heading.current?.focus();
            },
            onSave: () => {
              if (!complete() || shown === undefined) return;
              void saveGiven(
                { credential: sftpCredential(given), givenFor: shown },
                SAVED_UNTRIED_TEXT,
                SAVE_FAILED_TEXT,
              ).then((refusal) => {
                if (refusal === SAVE_FAILED_TEXT) {
                  // The question that was asked first left the focus nowhere.
                  if (holdsBrowserKey(saved)) heading.current?.focus();
                  return;
                }
                if (refusal !== undefined) rereadRecord();
                dropGiven();
                heading.current?.focus();
              });
            },
            onForget: () =>
              void store(
                async () => {
                  await forgetManagedSftpCredential(sftp.id);
                  setRemember(false);
                  return undefined;
                },
                sftp.schedule === undefined
                  ? FORGOTTEN_TEXT
                  : `${FORGOTTEN_TEXT} Scheduled runs will stop until you save one.`,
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
  const note = KEPT_SIGN_IN_NOTE[given.method];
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
              {holdsBrowserKey(saved) ? (
                <ConfirmedActionButton
                  label="Save sign-in"
                  variant="default"
                  disabled={held}
                  asksFirst={sftpSignInStep(given) === undefined}
                  statement={BROWSER_KEY_REMOVED_TEXT}
                  onConfirm={onSave}
                />
              ) : (
                <BusyButton
                  variant="default"
                  busy={writing}
                  disabled={running}
                  onClick={onSave}
                >
                  Save sign-in
                </BusyButton>
              )}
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
            <ConfirmedActionButton
              label="Forget"
              variant="default"
              disabled={held}
              asksFirst={holdsBrowserKey(saved)}
              statement={BROWSER_KEY_REMOVED_TEXT}
              onConfirm={onForget}
            />
          </Group>
        )
      )}
      {writeFailure !== undefined && (
        <SpokenAlert color="error" title={SIGN_IN_NOT_CHANGED_TITLE} mt="sm">
          {writeFailure}
        </SpokenAlert>
      )}
      <StatusRegion>
        {done !== undefined && (
          <p className={`${styles.small} ${styles.statusLineOk}`}>{done}</p>
        )}
      </StatusRegion>
    </div>
  );
}
