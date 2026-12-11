import { useState } from "react";

import { Alert, Button, Group, Stack, Textarea } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import { ManagedExchangeLockUnavailableError } from "@psi/managed/managedExchangeLock";
import { stopWaitingManagedWindowRun } from "@psi/managed/managedWindowRuns";
import { takePartnerReinvite } from "@psi/managed/managedReinviteAcceptDriver";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import styles from "@styles/app.module.css";

import {
  PARTNER_REINVITE_COMPROMISE_REASON,
  PARTNER_REINVITE_EXPIRED,
  PARTNER_REINVITE_IN_USE,
  PARTNER_REINVITE_RETAINED_FILES,
  PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM,
  PARTNER_REINVITE_SIGNING_CHANGE_TEXT,
  PARTNER_REINVITE_SIGNING_CHANGE_TITLE,
  PARTNER_REINVITE_TEXT,
  PARTNER_REINVITE_TITLE,
  PARTNER_REINVITE_UNREADABLE,
  PARTNER_REINVITE_USED_BEFORE,
  partnerReinviteFailedMessage,
  partnerReinviteNewExchangeMessage,
  partnerReinviteSigningChangeRows,
  partnerReinviteTakenMessage,
} from "./partnerReinviteModel";
import {
  PARTNER_REINVITE_HELD_BY_RUN_TEXT,
  STOP_RUN_AND_TAKE_REINVITE_LABEL,
} from "./managedRunHolder";
import { ManagedRunHolderNote } from "./ManagedRunHolderNote";

import type { ManagedRunHolder } from "./managedRunHolder";
import type { PartnerReinviteResult } from "@psi/managed/managedReinviteAcceptDriver";
import type { PartnerSigningChange } from "@psi/managed/managedReinviteAccept";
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
 * fresh invitation in place ({@link takePartnerReinvite}). The pasted text
 * is component state until it is taken, found to be a new exchange, or found
 * to name another signing fingerprint for the partner, then cleared; after
 * either of the last two the extracted invitation stays in the outcome
 * state, for its accept link or for the take once the operator confirms the
 * fingerprint change, until the next take, a cancel, or unmount. Only its
 * secret, and a confirmed fingerprint, reach the store, through the driver's
 * write. The write
 * takes the exchange's run lock, so the control waits out a run, and a run of
 * this window still waiting for its partner can be stopped to use the
 * invitation at once. A compromise response withholds it. `onChanged` is told
 * once the stored exchange changed.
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

  const take = async (
    afterStop: boolean,
    confirmed?: PartnerSigningChange & { encoded: string },
  ) => {
    setOutcome(undefined);
    setBusy(true);
    try {
      // After a stop the lock is requested queued, so the stopped run's next
      // scheduled attempt, which asks ifAvailable, cannot take it first.
      const result = await takePartnerReinvite(
        record.id,
        confirmed?.encoded ?? input,
        {
          lock: afterStop ? {} : { ifAvailable: true },
          ...(confirmed !== undefined && {
            confirmedSigningChange: {
              held: confirmed.held,
              stated: confirmed.stated,
            },
          }),
        },
      );
      if (result.kind === "taken") {
        setInput("");
        setOutcome({
          kind: "taken",
          message: partnerReinviteTakenMessage(result),
        });
        onChanged();
        return;
      }
      if (result.kind === "new-exchange" || result.kind === "signing-change")
        setInput("");
      setOutcome(result);
    } catch (error) {
      if (error instanceof ManagedExchangeLockUnavailableError)
        onRunLockRefused();
      setOutcome({
        kind: "failed",
        message: partnerReinviteFailedMessage(error),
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
          busy={busy}
          confirmBlocked={compromiseResponse || runInFlight}
          onAcceptAsNew={(encoded) =>
            void navigate({ to: "/accept", hash: encoded })
          }
          onConfirmSigningChange={(change) => void take(false, change)}
          onCancel={() => setOutcome(undefined)}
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
  busy,
  confirmBlocked,
  onAcceptAsNew,
  onConfirmSigningChange,
  onCancel,
}: {
  outcome: Outcome | undefined;
  busy: boolean;
  confirmBlocked: boolean;
  onAcceptAsNew: (encoded: string) => void;
  onConfirmSigningChange: (
    change: PartnerSigningChange & { encoded: string },
  ) => void;
  onCancel: () => void;
}) {
  if (outcome === undefined) return null;
  switch (outcome.kind) {
    case "signing-change":
      return (
        <Alert color="warn" title={PARTNER_REINVITE_SIGNING_CHANGE_TITLE}>
          <p>{PARTNER_REINVITE_SIGNING_CHANGE_TEXT}</p>
          <dl className={styles.small}>
            {partnerReinviteSigningChangeRows(outcome).map(
              ({ label, value }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    <code>{value}</code>
                  </dd>
                </div>
              ),
            )}
          </dl>
          <Group mt="xs" gap="xs">
            <Button
              variant="default"
              loading={busy}
              disabled={confirmBlocked}
              onClick={() => onConfirmSigningChange(outcome)}
            >
              {PARTNER_REINVITE_SIGNING_CHANGE_CONFIRM}
            </Button>
            <Button variant="subtle" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </Group>
        </Alert>
      );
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
    case "retained-files":
      return (
        <Alert
          role="alert"
          color="error"
          title="This browser does not run this invitation"
        >
          {PARTNER_REINVITE_RETAINED_FILES}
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
