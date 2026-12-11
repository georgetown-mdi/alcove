import { useState } from "react";

import { Alert, Button, Stack, Textarea } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import {
  ManagedExchangeSecretChangedError,
  ManagedReinviteWithheldError,
} from "@psi/managed/managedExchangeStore";
import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";
import { stopWaitingManagedWindowRun } from "@psi/managed/managedWindowRuns";
import { takePartnerReinvite } from "@psi/managed/managedReinviteAcceptDriver";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import styles from "@styles/app.module.css";

import {
  PARTNER_REINVITE_COMPROMISE_REASON,
  PARTNER_REINVITE_EXPIRED,
  PARTNER_REINVITE_FAILED,
  PARTNER_REINVITE_IN_USE,
  PARTNER_REINVITE_SECRET_CHANGED,
  PARTNER_REINVITE_TEXT,
  PARTNER_REINVITE_TITLE,
  PARTNER_REINVITE_UNREADABLE,
  PARTNER_REINVITE_USED_BEFORE,
  partnerReinviteNewExchangeMessage,
  partnerReinviteTakenMessage,
} from "./partnerReinviteModel";
import {
  PARTNER_REINVITE_HELD_BY_RUN_TEXT,
  STOP_RUN_AND_TAKE_REINVITE_LABEL,
} from "./managedRunHolder";
import { ManagedRunHolderNote } from "./ManagedRunHolderNote";

import type { ManagedRunHolder } from "./managedRunHolder";
import type { PartnerReinviteResult } from "@psi/managed/managedReinviteAcceptDriver";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** What the last use of an invitation on this page came to. */
type Outcome =
  | Exclude<PartnerReinviteResult, { kind: "taken" }>
  | {
      kind: "taken";
      message: string;
    }
  | { kind: "failed"; message: string };

/**
 * Where an acceptor-side exchange that runs over SFTP takes its partner's
 * fresh invitation in place ({@link takePartnerReinvite}). The pasted
 * invitation is component state until it is taken or found to be a new
 * exchange, then cleared; only its secret reaches the store, through the
 * driver's write. The write takes the exchange's run lock, so the control
 * waits out a run, and a run of this window still waiting for its partner can
 * be stopped to use the invitation at once. A compromise response withholds
 * it. `onChanged` is told once the stored exchange changed.
 */
export function PartnerReinvite({
  record,
  compromiseResponse,
  runInFlight,
  runHolder,
  onRunLockRefused,
  onRecheckRunLock,
  onChanged,
}: {
  record: RunnableManagedExchangeRecord;
  compromiseResponse: boolean;
  runInFlight: boolean;
  runHolder: ManagedRunHolder | undefined;
  onRunLockRefused: () => void;
  onRecheckRunLock: () => void;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  useAppShellUpdateHold(input !== "", "edits");

  const take = async (afterStop: boolean) => {
    setOutcome(undefined);
    setBusy(true);
    try {
      // After a stop the lock is requested queued, so the stopped run's next
      // scheduled attempt, which asks ifAvailable, cannot take it first.
      const result = await takePartnerReinvite(
        record.id,
        input,
        afterStop ? {} : { ifAvailable: true },
      );
      if (result.kind === "taken") {
        setInput("");
        setOutcome({
          kind: "taken",
          message: partnerReinviteTakenMessage(
            result.tokenExpires,
            result.keptSettings,
          ),
        });
        onChanged();
        return;
      }
      if (result.kind === "new-exchange") setInput("");
      setOutcome(result);
    } catch (error) {
      if (error instanceof ManagedExchangeLockUnavailableError)
        onRunLockRefused();
      setOutcome({
        kind: "failed",
        message:
          error instanceof ManagedReinviteWithheldError
            ? PARTNER_REINVITE_COMPROMISE_REASON
            : error instanceof ManagedExchangeSecretChangedError
              ? PARTNER_REINVITE_SECRET_CHANGED
              : PARTNER_REINVITE_FAILED,
      });
    } finally {
      setBusy(false);
    }
  };

  const stopRunAndTake = () => {
    if (stopWaitingManagedWindowRun(record.id) !== "stopped") {
      onRecheckRunLock();
      return;
    }
    void take(true);
  };

  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>{PARTNER_REINVITE_TITLE}</h2>
      <p className={styles.small}>{PARTNER_REINVITE_TEXT}</p>
      <Stack gap="xs">
        <Textarea
          label="Invitation link or text"
          rows={2}
          autoComplete="off"
          value={input}
          onChange={(event) => setInput(event.currentTarget.value)}
          disabled={busy || compromiseResponse}
        />
        <OutcomeAlert
          outcome={outcome}
          onAcceptAsNew={(encoded) =>
            void navigate({ to: "/accept", hash: encoded })
          }
        />
        <div>
          <Button
            variant="default"
            onClick={() => void take(false)}
            loading={busy}
            disabled={input.trim() === "" || compromiseResponse || runInFlight}
          >
            Use this invitation
          </Button>
        </div>
        {compromiseResponse ? (
          <p className={styles.small}>{PARTNER_REINVITE_COMPROMISE_REASON}</p>
        ) : (
          <ManagedRunHolderNote
            holder={runHolder}
            text={PARTNER_REINVITE_HELD_BY_RUN_TEXT}
            stopLabel={STOP_RUN_AND_TAKE_REINVITE_LABEL}
            busy={busy}
            onStop={stopRunAndTake}
          />
        )}
      </Stack>
    </div>
  );
}

/** The alert for the last use of an invitation, or nothing before one. */
function OutcomeAlert({
  outcome,
  onAcceptAsNew,
}: {
  outcome: Outcome | undefined;
  onAcceptAsNew: (encoded: string) => void;
}) {
  if (outcome === undefined) return null;
  switch (outcome.kind) {
    case "taken":
      return (
        <Alert role="status" color="success" title="Invitation used">
          {outcome.message}
        </Alert>
      );
    case "new-exchange":
      return (
        <Alert color="warn" title="This is a new exchange">
          <p>{partnerReinviteNewExchangeMessage(outcome.reason)}</p>
          <Button
            mt="xs"
            variant="default"
            onClick={() => onAcceptAsNew(outcome.encoded)}
          >
            Accept it as a new exchange
          </Button>
        </Alert>
      );
    case "expired":
      return (
        <Alert role="alert" color="error" title="The invitation has expired">
          {PARTNER_REINVITE_EXPIRED}
        </Alert>
      );
    case "in-use":
      return (
        <Alert color="info" title="This invitation is already in use">
          {PARTNER_REINVITE_IN_USE}
        </Alert>
      );
    case "used-before":
      return (
        <Alert
          role="alert"
          color="error"
          title="The invitation was used before"
        >
          {PARTNER_REINVITE_USED_BEFORE}
        </Alert>
      );
    case "unreadable":
      return (
        <Alert role="alert" color="error" title="The invitation was not read">
          <p>{PARTNER_REINVITE_UNREADABLE}</p>
          <p className={styles.small}>{outcome.detail}</p>
        </Alert>
      );
    case "failed":
      return (
        <Alert role="alert" color="error" title="The invitation was not used">
          {outcome.message}
        </Alert>
      );
  }
}
