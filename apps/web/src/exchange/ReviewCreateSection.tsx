import { useMemo } from "react";

import { Button, NativeSelect, Radio, VisuallyHidden } from "@mantine/core";

import { buildAdvancedTerms } from "@psi/authoring/advancedInvite";

import { SpokenSpace } from "@components/SpokenSpace";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";
import { useOnlineStatus } from "@components/useOnlineStatus";
import { useSettledAfterTyping } from "@components/useSettledAfterTyping";

import { LIFETIME_CHOICES, expiryLabel } from "@psi/formatting";
import { answersRows, inviterCreateStatus } from "@psi/inviterModel";
import styles from "@styles/app.module.css";
import { transportRunMode } from "@psi/transportChooser";

import {
  INVITER_RESET_STATEMENT,
  ResetToDefaultsButton,
} from "./ResetToDefaultsButton";

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type {
  AvailableTransports,
  Transport,
  TransportChooserCopy,
} from "@psi/transportChooser";
import type {
  InviterCreateGates,
  SpineProblem,
  SpineTarget,
  StatedTerms,
} from "@psi/inviterModel";
import type { ReactNode } from "react";

/** What each app's review step takes from the screen and passes on. */
export interface ReviewCreateStep {
  editor: InviterEditor;
  csv: AcquiredCsv;
  problems: ReadonlyArray<SpineProblem>;
  minting: boolean;
  onLifetime: (seconds: number) => void;
  onTransport: (transport: Transport) => void;
  onReset: () => void;
  onCreate: () => void;
  onNavigate: (target: SpineTarget) => void;
}

/** The create gates each app states for itself. */
export type ReviewCreateGates = Omit<
  InviterCreateGates,
  "offlineBlocked" | "problemCount" | "firstProblem"
>;

/**
 * The name this party signs under, read off the built terms rather than the
 * typed draft: the terms state a normalized form of what was typed, and that
 * form is what the certificate is bound to, what the partner authorizes
 * against, and what the run's own refusal compares. Terms stating no name at
 * all read as empty, which is what an unnamed exchange is held over.
 */
export function useTermsIdentity(editor: InviterEditor): string {
  const currentTerms = useMemo(
    () => buildAdvancedTerms(editor.draft),
    [editor.draft],
  );
  return currentTerms.identity ?? "";
}

/**
 * Step 3 of the inviter spine: the review-time decisions (lifetime and
 * transport), the check-your-answers restatement of the whole
 * proposal, and the create action -- the point of no return whose copy
 * says so. Each app passes in its transport cards' copy, the settings of the
 * runs it offers, and what holds the create.
 */
export function ReviewCreateSection({
  editor,
  csv,
  problems,
  minting,
  onLifetime,
  onTransport,
  onReset,
  onCreate,
  onNavigate,
  notice,
  transport,
  available,
  chooserCopy,
  transportSettings,
  keptSettings,
  settingsCards,
  beforeCreate,
  gates,
  createLabel,
  makesInvitation = true,
  continuesOpenedExchange = false,
  openedTerms,
}: ReviewCreateStep & {
  /** What the step says first, spoken where it changes while the step is
   * shown. */
  notice?: string | undefined;
  /** The transport the exchange runs over. */
  transport: Transport;
  available: AvailableTransports;
  chooserCopy: TransportChooserCopy;
  /** What the app sets for the chosen transport, shown in its card. */
  transportSettings?: ReactNode;
  /** The settings of a kept `alcove.yaml` the invitation is made over, which
   * stand in for the transport choice and the proposal: the steps' terms,
   * which the proposal restates, are not the invitation's. */
  keptSettings?: ReactNode;
  /** The cards for the run's settings, shown under the transport choice. */
  settingsCards?: ReactNode;
  /** What the app shows above the create action. */
  beforeCreate?: ReactNode;
  gates: ReviewCreateGates;
  createLabel: string;
  /** False offers no invitation duration and says nothing of creating an
   * invitation. */
  makesInvitation?: boolean;
  /** Whether the run continues the exchange the opened configuration set up,
   * under the key file beside it, so the start action makes no invitation. */
  continuesOpenedExchange?: boolean;
  /** The opened configuration's terms, which the proposal restates in place of
   * the steps' while the steps leave them unchanged. */
  openedTerms?: StatedTerms;
}) {
  const online = useOnlineStatus();
  const disabledFor = (candidate: Transport): boolean =>
    available.options.find((option) => option.transport === candidate)
      ?.disabled === true;
  const webrtcOffered = available.options.some(
    (option) => option.transport === "webrtc",
  );
  const {
    browserLabel,
    browserDescription,
    filedropLabel,
    filedropDescription,
    sftpLabel,
    sftpDescription,
    webrtcLabel,
    webrtcDescription,
    capabilityNote,
  } = chooserCopy;
  // A create that begins a live run cannot succeed with no network: this browser
  // listens for the partner from the mint onward, and a console server-job run
  // dials from the console. A save-a-file create connects to nothing -- it
  // seals the terms and hands an exchange file to the command line -- so it
  // stays available offline. Only the offline direction is gated: being online
  // is no promise the partner is there (see @utils/networkStatus).
  const offlineBlocked =
    !online && transportRunMode(available, transport) !== "save-file";
  const createStatus = inviterCreateStatus(
    {
      ...gates,
      offlineBlocked,
      problemCount: problems.length,
      firstProblem: problems[0]?.message,
    },
    continuesOpenedExchange ? "start" : "create",
  );
  // A mint already under way is the one hold with nothing to say: the button
  // holds it as its own loading state.
  const canCreate = createStatus.ready && !minting;
  // Voiced when the create gate flips either way, and not at each half-typed
  // value; deferred so a blocked state present when the section mounts still
  // announces.
  const readiness = useDeferredAnnouncement(
    useSettledAfterTyping(createStatus.announcement),
  );
  return (
    <>
      <p className={styles.eyebrow}>Step 3 of 3</p>
      <h1 tabIndex={-1}>Review &amp; create</h1>
      {notice !== undefined && (
        <div className={styles.callout} role="status">
          <p>{notice}</p>
        </div>
      )}
      {makesInvitation && (
        <>
          <NativeSelect
            label="Invitation duration"
            description="How long this invitation can be accepted before it expires."
            value={String(editor.draft.lifetimeSeconds)}
            data={LIFETIME_CHOICES.map((choice) => ({
              value: String(choice.seconds),
              label: choice.label,
            }))}
            onChange={(event) => onLifetime(Number(event.currentTarget.value))}
          />
          <p className={`${styles.small} ${styles.sub}`}>
            Shared now, it expires{" "}
            <span className={styles.mono}>
              {expiryLabel(editor.draft.lifetimeSeconds, new Date())}
            </span>
            .
          </p>
        </>
      )}
      {keptSettings === undefined && (
        <fieldset className={styles.fieldset}>
          <legend>How will this exchange run?</legend>
          <div
            className={
              transport === "browser"
                ? `${styles.radioCard} ${styles.radioCardSelected}`
                : styles.radioCard
            }
          >
            <Radio
              name="transport"
              checked={transport === "browser"}
              disabled={disabledFor("browser")}
              onChange={() => onTransport("browser")}
              label={browserLabel}
              description={browserDescription}
            />
            {transport === "browser" && transportSettings}
          </div>
          <div
            className={
              transport === "sftp"
                ? `${styles.radioCard} ${styles.radioCardSelected}`
                : styles.radioCard
            }
          >
            <Radio
              name="transport"
              checked={transport === "sftp"}
              disabled={disabledFor("sftp")}
              onChange={() => onTransport("sftp")}
              label={sftpLabel}
              description={sftpDescription}
            />
            {transport === "sftp" && transportSettings}
          </div>
          <div
            className={
              transport === "filedrop"
                ? `${styles.radioCard} ${styles.radioCardSelected}`
                : styles.radioCard
            }
          >
            <Radio
              name="transport"
              checked={transport === "filedrop"}
              disabled={disabledFor("filedrop")}
              onChange={() => onTransport("filedrop")}
              label={filedropLabel}
              description={filedropDescription}
            />
            {transport === "filedrop" && transportSettings}
          </div>
          {webrtcOffered && (
            <div
              className={
                transport === "webrtc"
                  ? `${styles.radioCard} ${styles.radioCardSelected}`
                  : styles.radioCard
              }
            >
              <Radio
                name="transport"
                checked={transport === "webrtc"}
                disabled={disabledFor("webrtc")}
                onChange={() => onTransport("webrtc")}
                label={webrtcLabel}
                description={webrtcDescription}
              />
              {transport === "webrtc" && transportSettings}
            </div>
          )}
          <p className={`${styles.small} ${styles.sub}`}>{capabilityNote}</p>
        </fieldset>
      )}
      {keptSettings}
      {settingsCards}
      {keptSettings === undefined && (
        <>
          <h2>Exchange proposal</h2>
          <p className={`${styles.small} ${styles.sub}`}>
            {continuesOpenedExchange
              ? "Check every term before you start the exchange. Once it starts, you cannot change its terms."
              : makesInvitation
                ? "Check every term before you create the invitation. After you create it, you cannot change its terms."
                : "Check every term before you save your changes."}
          </p>
          <div className={styles.tableScroll}>
            <table className={`${styles.dataTable} ${styles.answers}`}>
              <caption className={styles.visuallyHidden}>
                {continuesOpenedExchange
                  ? "Check your answers before starting the exchange"
                  : makesInvitation
                    ? "Check your answers before creating the invitation"
                    : "Check your answers before saving your changes"}
              </caption>
              <tbody>
                {answersRows(
                  editor,
                  csv,
                  transport,
                  transportRunMode(available, transport),
                  {
                    makesInvitation,
                    ...(openedTerms !== undefined
                      ? { stated: openedTerms }
                      : {}),
                  },
                ).map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    <td className={row.mono === true ? styles.mono : undefined}>
                      {row.value}
                      {row.notes?.map((note, index) => (
                        <div
                          key={index}
                          className={`${styles.small} ${styles.sub}`}
                        >
                          {note.keyNames !== undefined && (
                            <ul>
                              {note.keyNames.map((name, nameIndex) => (
                                <li key={nameIndex}>{name}</li>
                              ))}
                            </ul>
                          )}
                          <p>{note.statement}</p>
                        </div>
                      ))}
                    </td>
                    <td className={styles.answersChange}>
                      {row.changeTarget !== undefined ? (
                        <button
                          type="button"
                          className={styles.stepLink}
                          onClick={() =>
                            onNavigate(row.changeTarget as SpineTarget)
                          }
                        >
                          Change
                          <SpokenSpace />
                          <span className={styles.visuallyHidden}>
                            {row.label.toLowerCase()}
                          </span>
                        </button>
                      ) : row.setAbove === true ? (
                        <span className={styles.setAbove}>
                          Set above on this step
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <VisuallyHidden>
        <p role="status" aria-live="polite" aria-atomic="true">
          {readiness}
        </p>
      </VisuallyHidden>
      {beforeCreate}
      <div className={styles.workFoot}>
        <Button disabled={!canCreate} loading={minting} onClick={onCreate}>
          {createLabel}
        </Button>
        <ResetToDefaultsButton
          variant="default"
          disabled={minting}
          resets={INVITER_RESET_STATEMENT}
          onReset={onReset}
        />
        <p
          className={
            canCreate
              ? `${styles.statusLine} ${styles.statusLineOk}`
              : `${styles.statusLine} ${styles.statusLineDanger}`
          }
        >
          {createStatus.statusLine}
        </p>
      </div>
    </>
  );
}
