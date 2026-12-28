import { Alert, Button, CopyButton } from "@mantine/core";
import { useId, useState } from "react";

import { alertRoleFor } from "@theme";

import {
  COMPROMISE_RESPONSE_MESSAGE,
  COMPROMISE_RESPONSE_TITLE,
  COMPROMISE_RUN_GOES_ON_NOTE,
  COMPROMISE_RUN_STOPPED_NOTE,
  SCHEDULE_OFF_NOTE,
  SCHEDULE_STILL_ON_REASON,
  SCHEDULE_STILL_ON_TITLE,
  composeManagedFailureConfirmation,
} from "@psi/managed/managedFailureConfirmation";
import {
  ManagedPartnerCertificateRefusalChangedError,
  recordedPartnerCertificateTrust,
} from "@psi/managed/managedRecordPartnerCertificate";
import {
  REFUSED_PARTNER_CERTIFICATE_CHANGED_STEP,
  REFUSED_PARTNER_CERTIFICATE_CHANGED_TITLE,
  TRUSTED_PARTNER_CERTIFICATE_STEP,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
  divergentPartnerCertificateRows,
} from "@psi/managed/managedFailureCopy";
import { canReinviteFromRecord } from "@psi/managed/managedReinvite";
import { dateTimeLabel } from "@psi/formatting";

import { BusyButton } from "@components/BusyButton";
import { CopyRow } from "@exchange/RunSurface";
import { InvitationFileDownload } from "@exchange/InvitationFileDownload";
import styles from "@styles/app.module.css";

import {
  REINVITE_HELD_BY_RUN_TEXT,
  STOP_RUN_AND_REINVITE_LABEL,
} from "./managedRunHolder";
import {
  managedReinviteRecoveryCopy,
  managedRunReinvites,
} from "./managedRunLaunchModel";
import { ManagedRunHolderNote } from "./ManagedRunHolderNote";
import { PARTNER_REINVITE_TITLE } from "./partnerReinviteModel";
import { STANDING_CONDITION_CLEAR_LABEL } from "./managedStandingConditionModel";

import type { DivergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";
import type { Ref } from "react";

import type {
  ManagedCompromiseAnswer,
  ManagedCompromiseRun,
  ManagedReinviteFailureAlert,
} from "./managedRunRecoveryModel";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedReinvite } from "@psi/managed/managedReinvite";
import type { ManagedRunFailure } from "./managedRunLaunchModel";
import type { ManagedRunHolder } from "./managedRunHolder";
import type { ManagedStandingConditionView } from "./managedStandingConditionModel";
import type { routeConfirmationReply } from "@psi/managed/managedFailureConfirmation";

interface FailureRecoveryProps {
  failure: ManagedRunFailure;
  record: ManagedExchangeRecord;
  confirmationGated: boolean;
  /** Whether the write the gate's other reply started is in flight. */
  answering: boolean;
  reinviting: boolean;
  runInFlight: boolean;
  runHolder: ManagedRunHolder | undefined;
  reinviteFailure: ManagedReinviteFailureAlert | undefined;
  onReinvite: () => void;
  onStopRunAndReinvite: () => void;
  onResolveConfirmation: (
    outcome: Parameters<typeof routeConfirmationReply>[0],
  ) => void;
}

/** The recovery affordance a classified failure offers, below its alert: fast
 * re-invite for the re-invite tiers, the out-of-band confirmation and two-outcome gate
 * for the unexplained tier, and nothing extra for a retry/wait state (the run button
 * and the input picker are the recovery there). Thin over the pure model: the copy and
 * the routing are the model's; this renders the buttons. A composed re-invite renders
 * above this (the {@link ReinvitePanel}), so this never handles the minted
 * artifacts. */
export function FailureRecovery({
  failure,
  record,
  confirmationGated,
  answering,
  reinviting,
  runInFlight,
  runHolder,
  reinviteFailure,
  onReinvite,
  onStopRunAndReinvite,
  onResolveConfirmation,
}: FailureRecoveryProps) {
  if (failure.recovery === "confirm") {
    // Past the gate on a confirmed partner-side failure, the recovery is fast
    // re-invite -- the same panel a direct re-invite tier shows (which mints for the
    // inviter and names asking the partner for the acceptor, with a retry on failure).
    if (confirmationGated)
      return (
        <ReinviteRecovery
          record={record}
          reinviting={reinviting}
          runInFlight={runInFlight}
          runHolder={runHolder}
          reinviteFailure={reinviteFailure}
          onReinvite={onReinvite}
          onStopRunAndReinvite={onStopRunAndReinvite}
        />
      );
    return (
      <ConfirmationPanel
        record={record}
        busy={reinviting || answering}
        onResolve={onResolveConfirmation}
      />
    );
  }

  if (managedRunReinvites(failure))
    return (
      <ReinviteRecovery
        record={record}
        ifRunsKeepFailing={failure.reinvite === "if-runs-keep-failing"}
        reinviting={reinviting}
        runInFlight={runInFlight}
        runHolder={runHolder}
        reinviteFailure={reinviteFailure}
        onReinvite={onReinvite}
        onStopRunAndReinvite={onStopRunAndReinvite}
      />
    );

  return null;
}

/** The alert both of the standing condition's clearances show when the store
 * refused the write, which leaves the condition standing. */
function ClearFailureAlert() {
  return (
    <Alert role="alert" color="error" title="Could not clear this" mt="sm">
      The warning on this exchange was not cleared. Try again.
    </Alert>
  );
}

/** What the page shows once the operator gives the suspected-compromise answer:
 * the advice, what became of this window's run, and that the schedule is off, or
 * still on where the write that turns it off failed. It withholds nothing. */
export function CompromiseAdvice({
  answer,
  run,
  runHolder,
  scheduleOn,
}: {
  answer: Exclude<ManagedCompromiseAnswer, "none">;
  run: ManagedCompromiseRun;
  runHolder: ManagedRunHolder | undefined;
  scheduleOn: boolean;
}) {
  return (
    <>
      {answer === "failed" && scheduleOn && (
        <Alert
          role="alert"
          color="error"
          title={SCHEDULE_STILL_ON_TITLE}
          mb="md"
        >
          {SCHEDULE_STILL_ON_REASON}
        </Alert>
      )}
      <Alert
        role="alert"
        color="error"
        title={COMPROMISE_RESPONSE_TITLE}
        mb="md"
      >
        <p>{COMPROMISE_RESPONSE_MESSAGE}</p>
        {run === "stopped" && <p>{COMPROMISE_RUN_STOPPED_NOTE}</p>}
        {run === "exchanging" && runHolder === "here-exchanging" && (
          <p>{COMPROMISE_RUN_GOES_ON_NOTE}</p>
        )}
        {!scheduleOn && <p>{SCHEDULE_OFF_NOTE}</p>}
      </Alert>
    </>
  );
}

interface StandingConditionSectionProps {
  record: ManagedExchangeRecord;
  /** The condition as the page renders it, absent once nothing stands. */
  view: ManagedStandingConditionView | undefined;
  /** Whether the operator has cleared the condition on this visit. */
  settled: boolean;
  /** Whether to state that the schedule is off: not where the answer's own
   * advice states it. */
  scheduleOffNoted: boolean;
  /** Whether the write the gate's other reply started is in flight. */
  answering: boolean;
  clearing: boolean;
  clearFailed: boolean;
  reinviting: boolean;
  runInFlight: boolean;
  runHolder: ManagedRunHolder | undefined;
  reinviteFailure: ManagedReinviteFailureAlert | undefined;
  /** Whether the live failure above holds the re-invite: it offers the mint itself,
   * or it holds the gate deciding whether one happens. Either way this section shows
   * its status and its clearance and no control of its own. */
  reinviteHeldByFailure: boolean;
  onReinvite: () => void;
  onStopRunAndReinvite: () => void;
  onClear: () => void;
  onResolve: (outcome: Parameters<typeof routeConfirmationReply>[0]) => void;
}

/**
 * The standing condition on the exchange's page: the unanswered evidence an
 * earlier run raised, carried past every no-show and success since, with the one
 * clearance a page offers.
 *
 * The copy and which clearance applies are the pure model's
 * ({@link managedStandingConditionView}); this renders them. The unexplained tier
 * goes through the same two-outcome gate the live Tier-2 failure uses, so a
 * suspected compromise turns the schedule off here exactly as it does there, and
 * clears nothing. Every other tier's explanation the record already holds, so it
 * gets the re-invite recovery and a short acknowledgement instead of an attack
 * checklist (docs/MANAGED_EXCHANGE.md, "Telling a desync from an attack").
 *
 * Once cleared, the section keeps its place and shows the re-invite: settling a
 * condition is not the same act as re-establishing the secret it was raised over.
 * Where the live failure above holds that re-invite -- offering it, or holding the
 * gate that decides whether it happens -- the act is left to it, so there is one
 * control for it and no way around the gate.
 */
export function StandingConditionSection({
  record,
  view,
  settled,
  scheduleOffNoted,
  answering,
  clearing,
  clearFailed,
  reinviting,
  runInFlight,
  runHolder,
  reinviteFailure,
  reinviteHeldByFailure,
  onReinvite,
  onStopRunAndReinvite,
  onClear,
  onResolve,
}: StandingConditionSectionProps) {
  const offersReinvite = !reinviteHeldByFailure;
  const clearFailure = clearFailed ? <ClearFailureAlert /> : null;
  if (settled)
    return offersReinvite ? (
      <ReinviteRecovery
        record={record}
        reinviting={reinviting}
        runInFlight={runInFlight}
        runHolder={runHolder}
        reinviteFailure={reinviteFailure}
        onReinvite={onReinvite}
        onStopRunAndReinvite={onStopRunAndReinvite}
      />
    ) : null;
  if (view === undefined) return null;
  const color = view.clearance === "confirmation" ? "error" : "warn";
  return (
    <>
      <Alert
        color={color}
        role={alertRoleFor(color)}
        title={view.title}
        mb="md"
      >
        {view.message}
        {scheduleOffNoted &&
          (view.tier === "unexplained" || view.tier === "imported") && (
            <p>{SCHEDULE_OFF_NOTE}</p>
          )}
      </Alert>
      {view.clearance === "confirmation" ? (
        <>
          <ConfirmationPanel
            record={record}
            busy={clearing || answering}
            onResolve={onResolve}
          />
          {clearFailure}
        </>
      ) : (
        <>
          {offersReinvite && view.reinvite !== "none" && (
            <ReinviteRecovery
              record={record}
              ifRunsKeepFailing={view.reinvite === "if-runs-keep-failing"}
              reinviting={reinviting}
              runInFlight={runInFlight}
              runHolder={runHolder}
              reinviteFailure={reinviteFailure}
              onReinvite={onReinvite}
              onStopRunAndReinvite={onStopRunAndReinvite}
            />
          )}
          {clearFailure}
          <BusyButton
            mt="sm"
            variant="default"
            busy={clearing}
            onClick={onClear}
          >
            {STANDING_CONDITION_CLEAR_LABEL}
          </BusyButton>
        </>
      )}
    </>
  );
}

interface PartnerCertificateTrustPanelProps {
  record: ManagedExchangeRecord;
  /** Whether a run of this exchange is under way anywhere this browser
   * profile can see; the control waits it out. */
  runInFlight: boolean;
  /** Write the stored refusal's presented fingerprint as the partner pin,
   * given the refusal this panel rendered, only while the stored refusal
   * still holds those two fingerprints and the stored record still pins the
   * pinned one; rejects where nothing was written, with
   * {@link ManagedPartnerCertificateRefusalChangedError} where the stored
   * refusal differs. */
  onTrust: (shown: DivergentPartnerCertificate) => Promise<void>;
}

/**
 * The trust step of a run that refused a partner certificate other than the
 * pin, read from the refusal `record` stores in its last run and nowhere
 * else: both fingerprints, and one control bound to the presented one, while
 * `record` still pins the refused one. Once it pins the presented one, the
 * panel says to run again; under any other pin, or while `record` stores no
 * such refusal, it renders nothing. The operator runs the exchange again by
 * hand: nothing here starts a run.
 */
export function PartnerCertificateTrustPanel({
  record,
  runInFlight,
  onTrust,
}: PartnerCertificateTrustPanelProps) {
  const [trusting, setTrusting] = useState(false);
  const [failure, setFailure] = useState<"unwritten" | "changed" | undefined>();
  const trust = recordedPartnerCertificateTrust(record);
  const refused = record.lastRun?.partnerCertificate;
  if (trust === undefined || refused === undefined) return null;
  if (trust === "trusted")
    return (
      <div className={styles.callout}>
        <p className={styles.calloutLead}>{TRUSTED_PARTNER_CERTIFICATE_STEP}</p>
      </div>
    );
  return (
    <div className={styles.callout}>
      <p className={styles.calloutLead}>
        Check the presented fingerprint with your partner.
      </p>
      <dl className={styles.small}>
        {divergentPartnerCertificateRows(refused).map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <code>{value}</code>
            </dd>
          </div>
        ))}
      </dl>
      <p className={styles.small}>
        Trust it only if your partner confirms it over your usual trusted
        channel. Later runs then accept only the presented fingerprint.
      </p>
      {failure === "unwritten" && (
        <Alert
          role="alert"
          color="error"
          title="Could not trust the fingerprint"
          mb="sm"
        >
          The fingerprint on file is unchanged. Try again.
        </Alert>
      )}
      {failure === "changed" && (
        <Alert
          role="alert"
          color="error"
          title={REFUSED_PARTNER_CERTIFICATE_CHANGED_TITLE}
          mb="sm"
        >
          {REFUSED_PARTNER_CERTIFICATE_CHANGED_STEP}
        </Alert>
      )}
      <BusyButton
        mt="sm"
        busy={trusting}
        disabled={runInFlight}
        onClick={() => {
          setTrusting(true);
          setFailure(undefined);
          onTrust(refused)
            .catch((error: unknown) =>
              setFailure(
                error instanceof ManagedPartnerCertificateRefusalChangedError
                  ? "changed"
                  : "unwritten",
              ),
            )
            .finally(() => setTrusting(false));
        }}
      >
        {TRUST_PRESENTED_FINGERPRINT_LABEL}
      </BusyButton>
    </div>
  );
}

interface ReinviteRecoveryProps {
  record: ManagedExchangeRecord;
  /** Whether the alert above names the next run as the step, so the re-invite
   * is for runs that keep failing. */
  ifRunsKeepFailing?: boolean;
  reinviting: boolean;
  /** Whether a run of this exchange is under way anywhere this browser profile
   * can see. The mint replaces the secret that run is connecting on, so the
   * control waits it out. */
  runInFlight: boolean;
  /** Where the run holding the lock runs, by that same reading or the mint's own
   * refusal on the lock. It picks the reason shown, and offers the stop while
   * the run is this window's and still waits for its partner. */
  runHolder: ManagedRunHolder | undefined;
  reinviteFailure: ManagedReinviteFailureAlert | undefined;
  onReinvite: () => void;
  onStopRunAndReinvite: () => void;
}

/** The re-invite recovery for a re-invite tier (lapsed, storage, imported). The
 * inviter side re-mints from the stored document, so it gets the mint action; the
 * acceptor side cannot mint an inviter-namespace invitation from its mirrored
 * perspective, so its recovery is to ask the partner to send a fresh invitation,
 * accept it, and delete the record that accept supersedes. Both readings are the pure
 * model's, composed from the record's own `side` ({@link managedReinviteRecoveryCopy});
 * this renders them. */
function ReinviteRecovery({
  record,
  ifRunsKeepFailing = false,
  reinviting,
  runInFlight,
  runHolder,
  reinviteFailure,
  onReinvite,
  onStopRunAndReinvite,
}: ReinviteRecoveryProps) {
  const copy = managedReinviteRecoveryCopy(
    record,
    ifRunsKeepFailing ? "if-runs-keep-failing" : "now",
  );
  return (
    <div className={styles.callout}>
      <p className={styles.calloutLead}>{copy.lead}</p>
      {copy.body.map((paragraph) => (
        <p key={paragraph} className={styles.small}>
          {paragraph}
        </p>
      ))}
      {canReinviteFromRecord(record) && (
        <>
          {reinviteFailure !== undefined && (
            <Alert
              role="alert"
              color="error"
              title={reinviteFailure.title}
              mb="sm"
            >
              {reinviteFailure.message}
            </Alert>
          )}
          <BusyButton
            mt="sm"
            onClick={onReinvite}
            busy={reinviting}
            disabled={runInFlight}
          >
            Create a fresh invitation
          </BusyButton>
          <ManagedRunHolderNote
            holder={runHolder}
            text={REINVITE_HELD_BY_RUN_TEXT}
            stopLabel={STOP_RUN_AND_REINVITE_LABEL}
            busy={reinviting}
            onStop={onStopRunAndReinvite}
          />
        </>
      )}
    </div>
  );
}

interface ForwardableMessageProps {
  label: string;
  value: string;
}

/** A forwardable, multi-paragraph message the operator must READ before sending: the
 * whole prose is shown in a visible, wrapped, readonly area with a copy action --
 * unlike {@link CopyRow}, which collapses a secret to a one-line head/tail preview. The
 * message has no secret (it interpolates only this record's own label and failure
 * time), so showing it in full is correct, not a leak. */
function ForwardableMessage({ label, value }: ForwardableMessageProps) {
  return (
    <div className={styles.copyRow}>
      <span className={styles.copyLabel}>{label}</span>
      <textarea
        className={styles.forwardableMessage}
        readOnly
        value={value}
        aria-label={label}
        rows={value.split("\n").length}
      />
      {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        typeof navigator !== "undefined" && navigator.clipboard ? (
          <CopyButton value={value} timeout={1000}>
            {({ copied, copy }) => (
              <Button
                mt="sm"
                variant="default"
                onClick={copy}
                aria-label={
                  copied ? `${label} copied` : `Copy ${label.toLowerCase()}`
                }
              >
                {copied ? "Copied" : "Copy message"}
              </Button>
            )}
          </CopyButton>
        ) : null
      }
    </div>
  );
}

interface ConfirmationPanelProps {
  record: ManagedExchangeRecord;
  /** Whether the write a reply started is still in flight. Both legs are disabled
   * for it: the two outcomes are one answer, and a second click landing before the
   * write resolves would settle the condition under the other one. */
  busy: boolean;
  onResolve: (outcome: Parameters<typeof routeConfirmationReply>[0]) => void;
}

/** The Tier-2 out-of-band confirmation: the forwardable, pre-filled message the
 * operator copies and sends the partner, then the two-outcome gate. The message,
 * the question and the line above it, and the answers are the pure model's; this
 * renders them. */
function ConfirmationPanel({
  record,
  busy,
  onResolve,
}: ConfirmationPanelProps) {
  const confirmation = composeManagedFailureConfirmation(record);
  const guidanceId = useId();
  const questionId = useId();
  return (
    <div className={styles.callout}>
      <p className={styles.calloutLead}>Confirm with your partner first.</p>
      <p className={styles.small}>
        Send this message to your partner on your usual trusted channel, not as
        a reply to whatever arrived here.
      </p>
      <ForwardableMessage
        label="Message to your partner"
        value={confirmation.message}
      />
      <p
        className={styles.small}
        id={guidanceId}
        style={{ marginTop: "0.75rem" }}
      >
        {confirmation.answerGuidance}
      </p>
      <p className={styles.small} id={questionId}>
        {confirmation.question}
      </p>
      <div
        role="group"
        aria-labelledby={questionId}
        aria-describedby={guidanceId}
      >
        <p>
          <BusyButton
            disabled={busy}
            onClick={() => onResolve("confirmed-partner-failure")}
          >
            {confirmation.confirmedOption}
          </BusyButton>{" "}
          <BusyButton
            color="error"
            variant="light"
            disabled={busy}
            onClick={() => onResolve("suspected-compromise")}
          >
            {confirmation.suspectedCompromiseOption}
          </BusyButton>
        </p>
      </div>
    </div>
  );
}

interface ReinvitePanelProps {
  record: ManagedExchangeRecord;
  reinvite: ManagedReinvite;
  /** The panel's first line, which takes the focus once the panel appears: it
   * renders in place of the button that fired the mint, or far above it. */
  leadRef: Ref<HTMLParagraphElement>;
}

/** The composed re-invite artifacts the operator forwards: the link and code holding
 * the fresh setup secret, and the accurate ongoing cost -- every re-invite puts a fresh
 * live secret on the out-of-band channel, so the confidentiality requirement is
 * ongoing, not one-time. */
export function ReinvitePanel({
  record,
  reinvite,
  leadRef,
}: ReinvitePanelProps) {
  return (
    <div className={styles.callout}>
      <p className={styles.calloutLead} ref={leadRef} tabIndex={-1}>
        Send this fresh invitation.
      </p>
      <p className={styles.small}>
        Send this to your partner over your usual trusted channel. It includes a
        new one-time secret, so keep it confidential.
      </p>
      <CopyRow label="Invitation as a link" value={reinvite.deepLink} />
      <CopyRow
        label="Invitation as text"
        noun="invitation"
        value={reinvite.encoded}
      />
      <InvitationFileDownload invitation={reinvite.deepLink} />
      <p className={styles.small}>
        <strong>
          This invitation expires{" "}
          <span className={styles.mono}>
            {dateTimeLabel(new Date(reinvite.tokenExpires))}
          </span>
          .
        </strong>{" "}
        After your partner accepts, run the exchange once by hand before the
        invitation expires.{" "}
        {record.label === ""
          ? "The exchange keeps its terms."
          : `"${record.label}" keeps its terms.`}
        {record.exchangeFile.connection.channel === "sftp" &&
          ` A partner who saved this exchange in a browser pastes the invitation under ${PARTNER_REINVITE_TITLE} on its page.`}
      </p>
    </div>
  );
}
