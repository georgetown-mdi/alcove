import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  Alert,
  Anchor,
  Button,
  FileButton,
  Loader,
  VisuallyHidden,
} from "@mantine/core";
import { Link, useNavigate } from "@tanstack/react-router";

import { getLogger } from "@alcove/untrusted-text/logger";

import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { whenDiagnostic } from "@utils/diagnostics";

import {
  MAX_IMPORT_FILE_BYTES,
  ManagedImportLiveCopyError,
  ManagedImportStoredCopyError,
  importManagedCommandLinePair,
  importManagedExchangeFile,
} from "@psi/managed/managedExchangeImport";
import {
  deleteManagedExchange,
  listManagedExchanges,
  listManagedExchangesDiagnostic,
  openManagedExchangeDatabase,
  requestPersistentStorage,
} from "@psi/managed/managedExchangeStore";

import {
  MAX_KEY_FILE_IMPORT_BYTES,
  ManagedImportSftpRelayNeededError,
  ManagedImportSigningIdentityNeededError,
} from "@psi/managed/managedCommandLineImport";
import { MAX_CONFIGURATION_IMPORT_BYTES } from "@psi/managed/managedCommandLineDocument";
import { heldSigningIdentityFingerprints } from "@psi/signingIdentityStore";
import { listManagedLocalState } from "@psi/managed/managedLocalState";
import { readDisclosureAccounting } from "@psi/disclosureAccountingStore";
import { readParkedResults } from "@psi/parkedResultsStore";

import { HOSTED_RELAY_POINTER, WebLobby } from "@web/WebLobby";
import { HOME_HEADLINE } from "@exchange/homeCopy";
import { PASTE_INVITATION_FIELD_ID } from "@psi/invitation";
import { RECURRING_SETUP_SEARCH } from "@web/recurringSetup";

import {
  AFTER_FILE_DIALOG_MS,
  useSpokenAfterOthers,
} from "@components/useDeferredAnnouncement";
import { AppPage } from "@components/AppPage";
import { AsyncConfirmButton } from "@components/AsyncConfirmButton";
import { BusyButton } from "@components/BusyButton";
import { SigningIdentities } from "@components/SigningIdentities";
import { SpokenAlert } from "@components/SpokenAlert";
import styles from "@styles/app.module.css";

import {
  MANAGED_BACKUP_SECTION_ID,
  MANAGED_LABEL_FIELD_ID,
  MANAGED_SCHEDULE_SECTION_ID,
} from "./managedSectionIds";

import {
  IMPORT_FAILURE_TITLE,
  LIVE_COPY_IMPORT_CONFIRM,
  LIVE_COPY_IMPORT_TITLE,
  OVERSIZE_KEY_FILE_REASON,
  STORED_COPY_IMPORT_CONFIRM,
  STORED_COPY_IMPORT_TITLE,
  UNREADABLE_IMPORT_REASON,
  importFailureAlert,
  liveCopyImportReason,
  liveCopyKeepLabel,
  liveCopyReplaceLabel,
  pairImportFailureAlert,
  storedCopyImportReason,
  storedCopyTakeLabel,
} from "./managedImportFailure";
import {
  ImportSftpRelayQuestion,
  SFTP_RELAY_IMPORT_TITLE,
} from "./ImportSftpRelayQuestion";
import {
  ImportSigningIdentityQuestion,
  SIGNING_IDENTITY_IMPORT_TITLE,
} from "./ImportSigningIdentityQuestion";
import {
  LATER_VERSION_RECORD_NOTE,
  SAVED_EXCHANGES_FAILED_LEAD,
  STATE_UNREADABLE_NOTE,
  recoveryRowOpens,
  recoveryRows,
  savedExchangesFailedCauses,
} from "./savedExchangesRecovery";
import {
  PARTNER_NAME_NOTE,
  withUnverifiedPartnerName,
} from "./managedDetailModel";
import {
  attendedRunsUnderWay,
  dropRunsOfRemovedExchange,
  subscribeAttendedRuns,
} from "./attendedRuns";
import {
  configurationImportedNotice,
  managedImportFileChoice,
  pairImportedNotice,
} from "./managedImportFiles";
import { importedSentence, noteImported } from "./importedExchange";
import { BetweenVisitNotifications } from "./BetweenVisitNotifications";
import { keptFilesClause } from "./parkedResultsModel";
import { loadSavedExchanges } from "./savedExchangesLoad";
import { managedBackupImportedNotices } from "./managedImportGrantNotice";
import { removedBackupNote } from "./savedExchangesModel";
import { useManagedRunInFlight } from "./useManagedRunInFlight";
import { useStoreRefresh } from "./useStoreRefresh";

import type { Dispatch, RefObject, SetStateAction } from "react";
import type {
  ManagedPairImportOptions,
  ManagedStoredCopy,
} from "@psi/managed/managedPairRecognition";
import type { ImportFailureAlert } from "./managedImportFailure";
import type { ManagedBackupImportOptions } from "@psi/managed/managedExchangeStore";
import type { ManagedFolderBackupLocation } from "@psi/managed/managedBackupState";
import type { ManagedImportGrantNotice } from "./managedImportGrantNotice";
import type { ManagedPairImportAnswers } from "@psi/managed/managedExchangeImport";
import type { ManagedPairSftpAnswer } from "@psi/managed/managedCommandLineImport";
import type { RecoveryRow } from "./savedExchangesRecovery";
import type { SavedExchangeRow } from "./savedExchangesModel";
import type { SavedExchangesLoad } from "./savedExchangesLoad";

const log = getLogger("SavedExchanges");

/** Run the managed-exchange home load on mount and on demand, cancelling its state
 * write if the component unmounts before the reads settle. Returns the current
 * {@link SavedExchangesLoad} (or `undefined` while the first is in flight) and
 * two ways to run it again, each keeping the current load shown until the new one
 * settles.
 * `reload` is the delete affordance's: it resolves once the page shows the new
 * load, whatever that read, so a delete that removes the offending record
 * recovers a now-readable list to the normal surface.
 * `refresh` is for a change to the signing identities, a run, or a return to
 * the window: one that cannot read the store leaves the rows as they
 * are. */
function useSavedExchangesLoad(): {
  load: SavedExchangesLoad | undefined;
  reload: () => Promise<void>;
  refresh: () => void;
} {
  const [load, setLoad] = useState<SavedExchangesLoad>();
  const [nonce, setNonce] = useState(0);
  const awaitingReload = useRef<Array<() => void>>([]);
  useEffect(() => {
    let live = true;
    void loadSavedExchanges({
      openStore: openManagedExchangeDatabase,
      listExchanges: listManagedExchanges,
      listLocalState: listManagedLocalState,
      now: Date.now,
      listHeldIdentities: heldSigningIdentityFingerprints,
      readAccounting: readDisclosureAccounting,
    }).then((result) => {
      if (!live) return;
      const keepRows = (shown: SavedExchangesLoad | undefined) =>
        shown?.kind === "ready" && result.kind !== "ready" ? shown : result;
      const reloaded = awaitingReload.current.splice(0);
      setLoad(reloaded.length > 0 ? result : keepRows);
      for (const resolve of reloaded) resolve();
    });
    return () => {
      live = false;
    };
  }, [nonce]);
  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        awaitingReload.current.push(resolve);
        setNonce((current) => current + 1);
      }),
    [],
  );
  const refresh = useCallback(() => {
    setNonce((current) => current + 1);
  }, []);
  return { load, reload, refresh };
}

/**
 * The app's home route at `/`: the management interface is the home only once a
 * recurring exchange exists here, so this reads the store and routes on the outcome,
 * inline with no URL redirect. It holds an explicit loading state while the read
 * settles, then: a `ready` store with one or more rows renders the list surface; an
 * empty `ready` store renders the quick (invite/accept) path, so a first-run visitor
 * lands on the one-off flow rather than an empty list; an `unavailable` store (this
 * browser cannot store recurring exchanges) likewise renders the quick path, with no
 * scary banner on landing; a `failed` store (it opened but its records cannot be read)
 * renders the read-failed surface, never the quick path -- records likely exist, and
 * silently showing the lobby would hide that. A reload keeps the route the last
 * settled load chose, so the list surface stays mounted while it runs.
 *
 * The canonical always-list route is `/saved` ({@link SavedExchanges}); a visitor
 * whose browser was evicted lands here on the quick path, and the quick path links to
 * `/saved` so the empty state's restore-from-backup affordance stays discoverable.
 */
export function SavedExchangesHome() {
  const { load, reload, refresh } = useSavedExchangesLoad();

  if (load === undefined)
    return (
      <AppPage>
        <main className={styles.lobby}>
          <DelayedLoader />
        </main>
      </AppPage>
    );
  if (
    load.kind === "unavailable" ||
    (load.kind === "ready" && load.rows.length === 0)
  )
    return <WebLobby />;
  return (
    <SavedExchangesSurface
      load={load}
      reload={reload}
      refresh={refresh}
      storeUsable
    />
  );
}

/** How long a store read runs before its loader shows: a read that settles
 * sooner renders the page with no loader flashing before it. */
const LOADER_DELAY_MS = 200;

/** The loading indicator for a store read, named for assistive technology
 * and shown only once the read has run past {@link LOADER_DELAY_MS}. */
function DelayedLoader() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(true), LOADER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return <Loader role="status" aria-label="Loading" />;
}

/**
 * The managed-exchange list, the canonical always-list route at `/saved`. It lists the
 * recurring exchanges stored in this browser -- label, side, a one-line last-run
 * status, the schedule's due-ness where one is agreed on, and the derived backup state
 * -- each with a run action that opens the attended re-run surface, above a standing
 * entry into the quick (invite/accept) path.
 *
 * Unlike the home route, it renders the full surface unconditionally: the loading
 * state, then the exchanges, the designed empty state, the read-failed state, or --
 * when the store cannot be opened at all (private mode with storage blocked, an engine
 * without IndexedDB) -- the degrade message. This keeps eviction recovery discoverable:
 * a first-run visitor is routed to the quick path at `/`, and the quick path links here
 * so the restore-from-backup affordance in the empty state stays reachable.
 *
 * The empty state is a designed first-run surface, not a blank list: it explains what a
 * managed exchange is and offers creating one, accepting a recurring invitation, and a
 * standing import affordance -- a wholesale eviction erases the evidence anything
 * existed, so restore-from-backup lives here rather than only behind a detected loss
 * (see docs/MANAGED_EXCHANGE.md, "Eviction recovery is the import flow").
 *
 * Each row joins its record to the local sibling state, for its backup marker.
 */
export function SavedExchanges() {
  const { load, reload, refresh } = useSavedExchangesLoad();

  if (load?.kind === "unavailable") return <StorageUnavailable />;

  return (
    <SavedExchangesSurface
      load={load}
      reload={reload}
      refresh={refresh}
      storeUsable={load !== undefined}
    />
  );
}

/** The list surface itself: the loading loader, the exchanges, the designed empty
 * state, or the read-failed state, inside the shared page frame, with this
 * browser's signing identities below once `storeUsable`: a load has settled on a
 * store this browser can open. The identities stay mounted through a reload, which
 * would otherwise discard a new identity's file offer. Its prop type
 * excludes the `unavailable` case -- both routes intercept that ahead of it (the home
 * route to the quick path, the list route to its degrade message), so the surface never
 * receives it. */
function SavedExchangesSurface({
  load,
  reload,
  refresh,
  storeUsable,
}: {
  load: Exclude<SavedExchangesLoad, { kind: "unavailable" }> | undefined;
  reload: () => Promise<void>;
  /** Re-run the load keeping this one shown. */
  refresh: () => void;
  storeUsable: boolean;
}) {
  useStoreRefresh(refresh);
  const underWay = useSyncExternalStore(
    subscribeAttendedRuns,
    attendedRunsUnderWay,
    attendedRunsUnderWay,
  );
  const underWayAtRead = useRef(underWay);
  useEffect(() => {
    if (underWayAtRead.current === underWay) return;
    underWayAtRead.current = underWay;
    refresh();
  }, [underWay, refresh]);
  return (
    <AppPage>
      <main className={`${styles.lobby} ${styles.lobbyFullWidth}`}>
        <p className={styles.siteHeadline}>{HOME_HEADLINE}</p>
        <h1 className={styles.savedListTitle}>Recurring exchanges</h1>
        {load === undefined ? (
          <DelayedLoader />
        ) : load.kind === "failed" ? (
          <SavedExchangesFailed reload={reload} />
        ) : load.rows.length === 0 ? (
          <SavedExchangesEmpty />
        ) : (
          <SavedExchangesList
            rows={load.rows}
            underWay={underWay}
            reload={reload}
          />
        )}
        {storeUsable && <SigningIdentities onChanged={refresh} />}
      </main>
    </AppPage>
  );
}

/** The populated run list: a row per stored exchange with a run/open action and the
 * always-available remove, above a create entry into the invite/configure flow
 * (where saving as recurring is offered once the exchange completes) beside an
 * entry to the lobby's invitation field, the one-off quick-path alternative, and
 * the import every list state offers. Removing a row calls `reload`,
 * so the list reflects the removal without a page navigation. */
function SavedExchangesList({
  rows,
  underWay,
  reload,
}: {
  rows: Array<SavedExchangeRow>;
  /** The exchanges this window runs at the moment. */
  underWay: ReadonlyArray<string>;
  reload: () => Promise<void>;
}) {
  const navigate = useNavigate();

  return (
    <>
      <ul className={styles.savedList}>
        {rows.map((row) => (
          <li key={row.id} className={styles.savedRow}>
            <div className={styles.savedRowMain}>
              <h2 className={styles.savedRowLabel}>{rowName(row)}</h2>
              {row.partnerName !== undefined && (
                <p className={`${styles.small} ${styles.sub}`}>
                  {PARTNER_NAME_NOTE}
                </p>
              )}
              <NameExchangeLink row={row} />
              <StatusLine row={row} />
              {underWay.includes(row.id) && (
                <p className={styles.small}>Running now.</p>
              )}
              {row.partnerDataLine !== undefined && (
                <p className={styles.small}>{row.partnerDataLine}</p>
              )}
              {row.runHoldLine !== undefined && (
                <p className={styles.small}>{row.runHoldLine}</p>
              )}
              <ScheduleLines row={row} />
              {row.relayRegistrationLine !== undefined && (
                <p className={`${styles.small} ${styles.sub}`}>
                  {row.relayRegistrationLine}
                </p>
              )}
              {row.signingIdentityLine !== undefined && (
                <p className={styles.small}>{row.signingIdentityLine}</p>
              )}
              <BackupLine row={row} />
            </div>
            <div className={styles.savedRowActions}>
              <Button
                variant={runnableRow(row) ? "filled" : "subtle"}
                aria-label={`Open exchange: ${rowControlName(row)}`}
                onClick={() =>
                  void navigate({
                    to: "/saved/$id",
                    params: { id: row.id },
                  })
                }
              >
                Open exchange
              </Button>
              <DeleteExchangeButton
                id={row.id}
                label={row.label}
                name={rowControlName(row)}
                backedUp={row.backup.kind === "backed-up"}
                folderBackup={
                  row.backup.kind === "backed-up"
                    ? row.backup.folderBackup
                    : undefined
                }
                configurationOnly={row.configurationOnly}
                onDeleted={reload}
              />
            </div>
          </li>
        ))}
      </ul>
      <BetweenVisitNotifications />
      <div className={styles.savedListActions}>
        <Button
          variant="default"
          renderRoot={(props) => (
            <Link {...props} to="/exchange" search={RECURRING_SETUP_SEARCH} />
          )}
        >
          Set up a recurring exchange
        </Button>
        <Button
          component={Link}
          to="/quick"
          hash={PASTE_INVITATION_FIELD_ID}
          variant="default"
        >
          Accept an invitation
        </Button>
      </div>
      <p className={`${styles.sub} ${styles.small}`}>
        Need a one-off instead?{" "}
        <Anchor inherit component={Link} to="/quick">
          Start or accept a one-time exchange
        </Anchor>{" "}
        without saving it here.
      </p>
      <p className={`${styles.sub} ${styles.small}`}>{HOSTED_RELAY_POINTER}</p>
      <ImportExchangeFile />
    </>
  );
}

/** The row's side and last run, and a clause where a run left files here to
 * download. That is read for each row once it shows, and again with each load of
 * the list. */
function StatusLine({ row }: { row: SavedExchangeRow }) {
  const [waiting, setWaiting] = useState<string>();
  useEffect(() => {
    if (row.configurationOnly) return;
    let live = true;
    void readParkedResults(row.id).then((read) => {
      if (read.kind === "unavailable" || read.kind === "unreadable")
        whenDiagnostic(() =>
          log.warn(
            `saved exchange ${row.id}: its kept files were not read: ${read.kind}`,
          ),
        );
      if (live) setWaiting(keptFilesClause(read));
    });
    return () => {
      live = false;
    };
  }, [row]);
  return (
    <p className={`${styles.small} ${styles.sub}`}>
      {row.sideLabel} - {row.status}
      {waiting !== undefined && `; ${waiting}`}
    </p>
  );
}

/** The store-unavailable degrade: when the managed store cannot be opened at all
 * (private mode with storage blocked, an engine without IndexedDB), the list route
 * cannot list anything, so it hands the operator the quick path -- they can still run
 * a one-off exchange -- rather than erroring. */
function StorageUnavailable() {
  return (
    <AppPage>
      <main className={styles.lobby}>
        <p className={styles.siteHeadline}>{HOME_HEADLINE}</p>
        <h1 className={styles.savedListTitle}>Recurring exchanges</h1>
        <p className={styles.sub}>
          This browser cannot store recurring exchanges - private browsing may
          be blocking storage, or this browser does not support it. You can
          still run a one-off exchange.
        </p>
        <p>
          <Button component={Link} to="/quick">
            Set up or accept a one-off exchange
          </Button>
        </p>
      </main>
    </AppPage>
  );
}

/** What an exchange is called by its label alone. */
function exchangeName(label: string): string {
  return label === "" ? "(unnamed exchange)" : label;
}

/** What the list heads a row's exchange with: its label, or where it has none,
 * its partner's name from the last run here. */
function rowName({ label, partnerName }: SavedExchangeRow): string {
  return label === "" && partnerName !== undefined
    ? partnerName
    : exchangeName(label);
}

/** {@link rowName} as a control's name states it: a partner's name is told from
 * a label, since the note beside the heading is not part of the control. */
function rowControlName(row: SavedExchangeRow): string {
  return row.label === "" && row.partnerName !== undefined
    ? `${exchangeName("")} ${withUnverifiedPartnerName(row.partnerName)}`
    : rowName(row);
}

/** Whether the row's exchange runs in this browser, which decides whether its
 * Open exchange button is the filled one: a configuration-only record runs on
 * the command line. */
function runnableRow(row: SavedExchangeRow): boolean {
  return !row.configurationOnly;
}

/** The per-row schedule lines, for a row whose record holds an agreed
 * schedule: where the recurrence stands, quietly, and -- once the record's
 * consecutive-miss count reaches the escalation threshold -- the coordination
 * line, the one state here an operator acts on, with a link to the exchange's
 * run schedule where the steps are. A row with no schedule renders nothing.
 *
 * The coordination line takes the warn treatment, matching the warn Alert
 * the exchange's own surface uses for the same state, rather than the error
 * red (docs/notes/managed-exchange-design.md, "Repeated misses surface, they
 * do not auto-pause"). */
function ScheduleLines({ row }: { row: SavedExchangeRow }) {
  if (row.schedule === undefined) return null;
  return (
    <>
      <p className={`${styles.small} ${styles.sub}`}>{row.schedule.dueLine}</p>
      {row.schedule.miss !== undefined && (
        <p className={`${styles.small} ${styles.savedRowMiss}`}>
          <strong>{row.schedule.miss.lead}</strong> {row.schedule.miss.detail}{" "}
          <Anchor
            inherit
            aria-label={`${row.schedule.miss.link}: ${rowControlName(row)}`}
            renderRoot={(props) => (
              <Link
                {...props}
                to="/saved/$id"
                params={{ id: row.id }}
                hash={MANAGED_SCHEDULE_SECTION_ID}
              />
            )}
          >
            {row.schedule.miss.link}
          </Anchor>
        </p>
      )}
    </>
  );
}

/** The label of the link to an unnamed exchange's Label field. */
const NAME_EXCHANGE_LABEL = "Name this exchange";

/** For a row with no label, the link to the field that names the exchange. A
 * partner's name heading the row is not a label, so the link shows beside it
 * too. */
function NameExchangeLink({ row }: { row: SavedExchangeRow }) {
  if (row.label !== "") return null;
  return (
    <p className={styles.small}>
      <Anchor
        inherit
        aria-label={`${NAME_EXCHANGE_LABEL}: ${rowControlName(row)}`}
        renderRoot={(props) => (
          <Link
            {...props}
            to="/saved/$id"
            params={{ id: row.id }}
            hash={MANAGED_LABEL_FIELD_ID}
          />
        )}
      >
        {NAME_EXCHANGE_LABEL}
      </Anchor>
    </p>
  );
}

/** The label of the link to an exchange's backup panel. */
const NOT_BACKED_UP_LABEL = "Not backed up - back up now";

/** The per-row backup line: a quiet "backed up as of <date>" when a current export
 * exists, or, when none does, a link to the exchange's backup panel. A
 * configuration-only row shows no backup line at all: it holds no secret for a
 * backup to be of. */
function BackupLine({ row }: { row: SavedExchangeRow }) {
  if (row.backup.kind === "not-applicable") return null;
  if (row.backup.kind === "backed-up")
    return (
      <p className={`${styles.small} ${styles.statusLineOk}`}>
        Backed up as of {row.backup.asOf}
      </p>
    );
  return (
    <p className={styles.small}>
      <Anchor
        inherit
        aria-label={`${NOT_BACKED_UP_LABEL}: ${rowControlName(row)}`}
        renderRoot={(props) => (
          <Link
            {...props}
            to="/saved/$id"
            params={{ id: row.id }}
            hash={MANAGED_BACKUP_SECTION_ID}
          />
        )}
      >
        {NOT_BACKED_UP_LABEL}
      </Anchor>
    </p>
  );
}

/** The always-available per-row delete: a primary action with one simple confirm.
 * The confirm names the exchange, names what the delete takes with it that the
 * operator may still want -- the accounting of disclosures, and any results a
 * scheduled run left for them -- and states a custody note for the backup file
 * the delete leaves behind (the row's backed-up state), naming the folder and
 * file of one a scheduled run wrote ({@link removedBackupNote}). Deletion
 * removes everything the
 * browser holds for the exchange in one step ({@link deleteManagedExchange}),
 * local and unilateral, so the confirm says the partner is not notified. While a
 * run is under way it also says what that run may still do ({@link RunUnderWayNote}).
 * Exported so the per-exchange detail surface reuses this one confirm component. */
export function DeleteExchangeButton({
  id,
  label,
  name = exchangeName(label),
  backedUp,
  folderBackup,
  configurationOnly = false,
  unopenable = false,
  onDeleted,
}: {
  id: string;
  label: string;
  /** What the page calls the exchange, for the control's accessible name. The
   * confirmation names it by its label alone, never by the partner's word. */
  name?: string;
  /** Whether part of the exchange's saved state cannot be read, so its page
   * cannot load: the confirm then says its accounting goes with it unread,
   * rather than to export it first. */
  unopenable?: boolean;
  /** Whether a backup was exported for this exchange (the custody note shows only
   * then; a never-exported exchange has nothing under the operator's custody). */
  backedUp: boolean;
  /** The backup a scheduled run wrote into the working folder, where the
   * backup marker records one: the note names its folder and file instead. */
  folderBackup?: ManagedFolderBackupLocation;
  /** Whether this exchange is configuration only -- imported from a command-line
   * configuration, holding no secret and no history of runs here. What the delete
   * takes is then the settings alone, and what it leaves is the exchange itself,
   * running from the machine that holds its key file. */
  configurationOnly?: boolean;
  onDeleted: () => void | Promise<void>;
}) {
  const named = label === "" ? "this exchange" : `"${label}"`;
  const backupNote = removedBackupNote(backedUp, folderBackup);
  const saidItStops = useRef(false);

  return (
    <AsyncConfirmButton
      triggerLabel="Remove"
      triggerAriaLabel={`Remove: ${name}`}
      title="Remove from this browser"
      confirmLabel="Remove"
      failureTitle="That exchange could not be removed"
      failureText="Removing it from this browser failed. Nothing was removed; try again."
      onConfirm={async () => {
        // A rejected delete (transaction abort, quota, a blocked open) leaves
        // the row standing, so the confirm stays open with the failure.
        const said = saidItStops.current;
        await deleteManagedExchange(id);
        dropRunsOfRemovedExchange(id, said);
        await onDeleted();
      }}
    >
      {configurationOnly ? (
        <>
          <p>
            Remove the settings for {named} from this browser? This cannot be
            undone here.
          </p>
          <p className={`${styles.small} ${styles.sub}`}>
            The alcove.yaml and key file it runs from are not changed, and your
            partner is not notified.
          </p>
        </>
      ) : (
        <>
          {unopenable ? (
            <p>
              Remove {named}? Everything this browser holds for it is deleted,
              and this cannot be undone here. Its accounting of disclosures
              cannot be read, so it cannot be exported first.
            </p>
          ) : (
            <p>
              Remove {named}? This deletes its terms, shared secret, run
              history, accounting of disclosures, and the results, signed
              receipts, and record files kept in this browser, and cannot be
              undone here. Download those files and export the accounting first
              if you need them.
            </p>
          )}
          <RunUnderWayNote id={id} saidItStops={saidItStops} />
          <p className={`${styles.small} ${styles.sub}`}>
            This only removes your copy: your partner is not notified, and their
            own copy stands until they remove it or you re-invite.
          </p>
        </>
      )}
      {backupNote !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{backupNote}</p>
      )}
    </AsyncConfirmButton>
  );
}

/** What the removal of the exchange `id` does to a run of it under way, in this
 * window or another. One of this window that still waits for the partner is
 * stopped. Any other may be exchanging data already, which goes on, and it stores
 * nothing once the exchange is gone. `saidItStops` holds whether it last said
 * the removal stops a run. It mounts only with
 * the open confirm, so nothing reads the run lock before the question is asked;
 * the region is there first, so a run found by a later reading is announced. */
function RunUnderWayNote({
  id,
  saidItStops,
}: {
  id: string;
  saidItStops: RefObject<boolean>;
}) {
  const { inFlight, holder } = useManagedRunInFlight(id, false);
  const stops = holder === "here-waiting";
  // A layout effect, so a press that follows the sentence on screen finds it
  // noted.
  useLayoutEffect(() => {
    saidItStops.current = stops;
  }, [saidItStops, stops]);
  return (
    <div role="status">
      {stops && (
        <p>
          A run of this exchange is waiting for your partner. Removing the
          exchange stops it.
        </p>
      )}
      {inFlight && !stops && (
        <p>
          A run of this exchange is under way. It may still send data to your
          partner after you remove the exchange, and this browser will hold no
          record of that run.
        </p>
      )}
    </div>
  );
}

/** The first-run empty state: a designed surface, not a blank list. It explains what a
 * managed exchange is, offers creating one in the invite flow and accepting a recurring
 * invitation, and includes the standing import affordance for post-eviction recovery. A
 * wholesale eviction cannot be told from a first visit, so the import is offered here
 * standing rather than behind a detected loss. */
function SavedExchangesEmpty() {
  return (
    <>
      <p className={styles.sub}>
        A recurring exchange is saved in this browser so you can run it again
        with the same partner, without a new invitation. You have none yet.
      </p>
      <p>
        <Button
          renderRoot={(props) => (
            <Link {...props} to="/exchange" search={RECURRING_SETUP_SEARCH} />
          )}
        >
          Set up a recurring exchange
        </Button>
      </p>
      <p className={`${styles.sub} ${styles.small}`}>
        Were you sent a recurring invitation?{" "}
        <Anchor inherit component={Link} to="/accept">
          Accept it
        </Anchor>{" "}
        and choose &quot;Save as a recurring exchange&quot; to save it here.
      </p>
      <ImportExchangeFile />
    </>
  );
}

/** The read-failed surface: the list opened but its records could not be read,
 * so the normal list ({@link listManagedExchanges}) rejects wholesale on the one
 * offending record. This surface adds a recovery listing built from a separate
 * diagnostic read ({@link listManagedExchangesDiagnostic}) that never rejects
 * wholesale: each stored entry appears with its label and side/date when
 * parseable, noted where part of its saved state is not, or "Unreadable
 * record" when the record itself is not, each with the same one-step
 * delete-by-key. A fresh import lands from this state, the store's reconciliation
 * skipping the entry it cannot parse, but it does not mend the list while that
 * record stands: the restore-from-backup affordance is a way straight to a run
 * surface, not the repair. The causes it states are read off the listing's
 * rows ({@link savedExchangesFailedCauses}), so a record a newer version saved
 * is named as that, never as damaged. */
function SavedExchangesFailed({ reload }: { reload: () => Promise<void> }) {
  const [rows, setRows] = useState<Array<RecoveryRow>>();
  return (
    <>
      <p className={styles.sub}>{SAVED_EXCHANGES_FAILED_LEAD}</p>
      {savedExchangesFailedCauses(rows).map((cause) => (
        <p key={cause} className={styles.sub}>
          {cause}
        </p>
      ))}
      <RecoveryListing rows={rows} setRows={setRows} reload={reload} />
      <ImportExchangeFile />
    </>
  );
}

/** The recovery listing on the read-failed surface: the diagnostic read's
 * per-entry result, each row with the one-step delete-by-key but a record a
 * newer version saved, which states the reload instead. A row whose record
 * and sibling entry parse also opens its exchange, as the normal list's does:
 * the exchange's page reads its own record, so one unreadable record does not
 * keep the rest from opening. It loads on mount
 * from the diagnostic read (which never rejects wholesale), so an unreadable
 * record is identifiable and discardable even when the normal list cannot load.
 * A delete calls `reload`, which re-runs the whole load. If the diagnostic read
 * itself fails (the store's own failure, not a single bad record), the listing
 * is simply omitted and the restore affordance below still stands. */
function RecoveryListing({
  rows,
  setRows,
  reload,
}: {
  rows: Array<RecoveryRow> | undefined;
  setRows: Dispatch<SetStateAction<Array<RecoveryRow> | undefined>>;
  reload: () => Promise<void>;
}) {
  const navigate = useNavigate();
  useEffect(() => {
    let live = true;
    void listManagedExchangesDiagnostic()
      .then((entries) => {
        if (live) setRows(recoveryRows(entries));
      })
      .catch(() => {
        if (live) setRows([]);
      });
    return () => {
      live = false;
    };
  }, [setRows]);

  if (rows === undefined) return <Loader />;
  if (rows.length === 0) return null;

  return (
    <ul className={styles.savedList}>
      {rows.map((row) => (
        <li key={row.id} className={styles.savedRow}>
          <div className={styles.savedRowMain}>
            <h2 className={styles.savedRowLabel}>{row.label}</h2>
            {!row.unreadable && (
              <p className={`${styles.small} ${styles.sub}`}>
                {row.sideLabel}
                {row.lastRunAt !== undefined
                  ? ` - last run ${row.lastRunAt}`
                  : ""}
              </p>
            )}
            {row.migrationFailure !== undefined && (
              <p className={`${styles.small} ${styles.sub}`}>
                {row.migrationFailure}
              </p>
            )}
            {row.stateUnreadable && (
              <p className={`${styles.small} ${styles.sub}`}>
                {STATE_UNREADABLE_NOTE}
              </p>
            )}
            {row.laterVersion && (
              <p className={`${styles.small} ${styles.sub}`}>
                {LATER_VERSION_RECORD_NOTE}
              </p>
            )}
          </div>
          <div className={styles.savedRowActions}>
            {recoveryRowOpens(row) && (
              <Button
                variant="subtle"
                aria-label={`Open: ${row.label}`}
                onClick={() =>
                  void navigate({
                    to: "/saved/$id",
                    params: { id: row.id },
                  })
                }
              >
                Open
              </Button>
            )}
            {!row.laterVersion && (
              <DeleteExchangeButton
                id={row.id}
                label={row.deleteLabel}
                backedUp={row.backedUp}
                folderBackup={row.folderBackup}
                unopenable={!recoveryRowOpens(row)}
                onDeleted={async () => {
                  await reload();
                  // A list that still cannot be read keeps this listing shown.
                  setRows((current) =>
                    current?.filter(({ id }) => id !== row.id),
                  );
                }}
              />
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The file type the import control offers in the file chooser beside its
 * own: the key file a configuration is imported with. */
const KEY_FILE_ACCEPT = ".key";

/** The files the import takes, and which of them runs the exchange here. */
const IMPORT_FILE_CHOICES =
  "Choose a backup file (.json) or an alcove.yaml. Add its key file, " +
  ".alcove.key or alcove.key, to run the exchange here.";

/** The note the import gives on choosing the key file: in the same selection
 * as its `alcove.yaml`, which is the only way the import pairs them, and
 * that a file chooser may hide it under the command line's name, which
 * starts with a dot. */
const KEY_FILE_CHOOSER_NOTE =
  "Choose both files at once. Your file chooser may hide a key file whose " +
  "name starts with a dot.";

/** The standing import affordance, shared by every list state -- empty,
 * populated, and read-failed -- so all render one markup. It takes either file
 * the operator may hold:
 * the backup this app exports, and the `alcove.yaml` the command line runs,
 * which lands as a configuration-only exchange -- or, chosen with the
 * key file beside it, as one that runs here. The file decides which, not
 * the control ({@link importManagedExchangeFile}). A successful import puts the
 * operator on the imported exchange's own surface, so it is a way forward even
 * when the list read itself cannot be mended. A backup is reconciled against
 * the one exchange it holds, not against the list: one already here refuses,
 * and those that may be it -- the same agreed terms and side -- are named
 * together, and the operator replaces one of them with the backup, keeps
 * them, or adds the backup beside them all ({@link liveCopyImportReason}). A
 * pair whose secret no stored exchange holds is asked about the same way: the
 * operator completes a configuration-only exchange with the files, replaces
 * one that runs here, adds them as a new exchange, or cancels
 * ({@link storedCopyImportReason}).
 *
 * A file the import will not take is refused with the reason its failure has
 * ({@link importFailureAlert}): a configuration this app cannot hold says what
 * it holds and what to remove, a document the artifact schema rejects can be a
 * newer build's export, which the operator cannot see from the file, while bytes
 * that do not parse at all leave only the file itself to check.
 *
 * An import that could not bring the source's working folder stops here
 * with that notice and a button onward, rather than taking the operator
 * straight to the exchange ({@link managedBackupImportedNotices}): the folder is
 * what they have to choose again, and the notice is only read where it is
 * shown. A backup whose accounting of disclosures was not restored stops the
 * same way. A pair import stops the same way to say the exchange now runs
 * here and to name the settings it keeps without a control
 * ({@link pairImportedNotice}), and an `alcove.yaml` imported alone to name the
 * settings it left out ({@link configurationImportedNotice}). An import with
 * nothing to say goes
 * straight through. */
function ImportExchangeFile() {
  const {
    onFiles,
    outcome,
    importing,
    answerLiveCopy,
    answerStoredCopy,
    answerSigningIdentity,
    answerSftpRelay,
    dismiss,
  } = useImportFile();
  const spoken = useSpokenAfterOthers(
    importOutcomeSpoken(outcome),
    AFTER_FILE_DIALOG_MS,
  );

  return (
    <div className={styles.importSection}>
      <VisuallyHidden role="status">{spoken}</VisuallyHidden>
      <p className={styles.calloutLead}>Import an exchange.</p>
      <p className={styles.small}>{IMPORT_FILE_CHOICES}</p>
      <p className={`${styles.small} ${styles.sub}`}>{KEY_FILE_CHOOSER_NOTE}</p>
      {outcome.kind === "signing-identity" && (
        <ImportSigningIdentityQuestion
          partyName={outcome.partyName}
          identityFile={outcome.identityFile}
          onChoose={answerSigningIdentity}
          onCancel={dismiss}
        />
      )}
      {outcome.kind === "sftp-relay" && (
        <ImportSftpRelayQuestion
          configurationRelay={outcome.configurationRelay}
          onAnswer={answerSftpRelay}
          onCancel={dismiss}
        />
      )}
      <ImportOutcomeAlerts
        outcome={outcome}
        onAnswerLiveCopy={answerLiveCopy}
        onAnswerStoredCopy={answerStoredCopy}
        onDismiss={dismiss}
      />
      <FileButton
        accept={`application/json,.json,application/yaml,.yaml,.yml,${KEY_FILE_ACCEPT}`}
        multiple
        onChange={onFiles}
        disabled={importing}
      >
        {(props) => (
          <BusyButton mt="sm" variant="default" busy={importing} {...props}>
            Import a file
          </BusyButton>
        )}
      </FileButton>
    </div>
  );
}

/** What an import control shows once a file has been tried: nothing, a notice
 * with the way onward, the refusal, or a question for the operator. */
type ImportOutcome =
  | { kind: "none" }
  | {
      kind: "grant-notice";
      id: string;
      label: string;
      /** At least one, in the order they are shown. */
      notices: Array<ManagedImportGrantNotice>;
    }
  | { kind: "failure"; failure: ImportFailureAlert }
  /** The listed exchanges a backup may be a copy of, and the file to replace
   * one of them with, or import beside them all, on the operator's word. */
  | {
      kind: "live-copy";
      copies: ReadonlyArray<ManagedStoredCopy>;
      file: File;
    }
  /** The stored exchanges a pair may belong to, and the two files to take
   * into one of them, or install beside them all, on the operator's word,
   * with the answers already given for them. */
  | {
      kind: "stored-copy";
      copies: ReadonlyArray<ManagedStoredCopy>;
      configurationFile: File;
      keyFile: File;
      answers: ManagedPairImportAnswers;
    }
  /** A pair that signs with a certificate, held until the operator chooses
   * the browser identity that signs it. */
  | {
      kind: "signing-identity";
      partyName: string;
      identityFile: string | undefined;
      configurationFile: File;
      keyFile: File;
    }
  /** A pair that runs over SFTP, held until the operator gives the relay and
   * side it runs with here, with the signing identity already chosen. */
  | {
      kind: "sftp-relay";
      configurationRelay: string | undefined;
      configurationFile: File;
      keyFile: File;
      signingIdentity: string | undefined;
    };

const NO_IMPORT_OUTCOME: ImportOutcome = { kind: "none" };

/** A refusal under the heading every file refusal takes. */
function fileRefusal(reason: string): ImportOutcome {
  return {
    kind: "failure",
    failure: { color: "error", title: IMPORT_FAILURE_TITLE, reason },
  };
}

/** Read the chosen files and go to the imported exchange, or hold the notice or
 * refusal the control shows instead. A backup that may be a copy of listed
 * exchanges is held with their names until the operator answers: replacing
 * one or adding it beside all of them imports the file again with that
 * answer, and keeping them imports nothing. A pair that may belong to a stored
 * exchange is held the same way until the operator takes it into one, adds it
 * beside them all, or dismisses it. A pair that signs with a certificate is
 * held until the operator chooses the identity that signs it
 * ({@link ImportSigningIdentityQuestion}), and one that runs over SFTP until
 * the operator gives its relay and side ({@link ImportSftpRelayQuestion});
 * each answer goes with any later one. One file goes through
 * {@link importManagedExchangeFile}; a configuration with its key file through
 * {@link importManagedCommandLinePair}. A file over its cap -- the import cap
 * for the one file or the configuration, the key file's own for the key -- is
 * refused with its reason before any file is read. While one import is in
 * flight the control is withheld and a further pick is ignored, so one pick of
 * a pair cannot race a second into installing the same secret twice. */
function useImportFile(): {
  onFiles: (files: Array<File>) => void;
  outcome: ImportOutcome;
  importing: boolean;
  answerLiveCopy: (answer: ManagedBackupImportOptions) => void;
  answerStoredCopy: (answer: ManagedPairImportOptions) => void;
  answerSigningIdentity: (fingerprint: string) => void;
  answerSftpRelay: (answer: ManagedPairSftpAnswer) => void;
  dismiss: () => void;
} {
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<ImportOutcome>(NO_IMPORT_OUTCOME);
  const [importing, setImporting] = useState(false);
  useAppShellUpdateHold(
    outcome.kind === "live-copy" ||
      outcome.kind === "stored-copy" ||
      outcome.kind === "signing-identity" ||
      outcome.kind === "sftp-relay",
    "file",
  );
  // The state renders the withheld control; the ref refuses a pick that lands
  // before that render does.
  const inFlight = useRef(false);

  function onFiles(files: Array<File>) {
    if (inFlight.current) return;
    const choice = managedImportFileChoice(files);
    if (choice === undefined) return;
    setOutcome(NO_IMPORT_OUTCOME);
    if (choice.kind === "refused") {
      setOutcome(fileRefusal(choice.reason));
      return;
    }
    const primaryFile =
      choice.kind === "one" ? choice.file : choice.configurationFile;
    const keyFile = choice.kind === "pair" ? choice.keyFile : undefined;
    // Cap each file before reading it, so an over-cap one is refused rather than
    // read into memory ahead of the bounded parse. Only a file chosen alone can
    // be a backup, which has the larger cap.
    const primaryCap =
      keyFile === undefined
        ? MAX_IMPORT_FILE_BYTES
        : MAX_CONFIGURATION_IMPORT_BYTES;
    if (primaryFile.size > primaryCap) {
      setOutcome(fileRefusal(UNREADABLE_IMPORT_REASON));
      return;
    }
    if (keyFile !== undefined && keyFile.size > MAX_KEY_FILE_IMPORT_BYTES) {
      setOutcome(fileRefusal(OVERSIZE_KEY_FILE_REASON));
      return;
    }
    runImport(primaryFile, keyFile);
  }

  function runImport(
    primaryFile: File,
    keyFile: File | undefined,
    backupAnswer: ManagedBackupImportOptions = {},
    pairAnswer: ManagedPairImportAnswers = {},
  ) {
    const refused =
      keyFile === undefined ? importFailureAlert : pairImportFailureAlert;
    inFlight.current = true;
    setImporting(true);
    void (async () => {
      try {
        const source = await primaryFile.text();
        const keySource =
          keyFile === undefined ? undefined : await keyFile.text();
        // Best-effort persistence on the imported record's origin, the same request
        // a create makes; a denied grant does not fail the import.
        void requestPersistentStorage();
        const {
          record,
          missingGrants,
          accountingNotRestored,
          unreadKeyFileFields,
          unusedTurnProvider,
          settingsLeftOut,
          kept,
        } =
          keySource === undefined
            ? await importManagedExchangeFile(source, undefined, backupAnswer)
            : await importManagedCommandLinePair(
                source,
                keySource,
                undefined,
                pairAnswer,
              );
        const leftOutNotice =
          keySource === undefined
            ? configurationImportedNotice(settingsLeftOut)
            : pairImportedNotice(
                record,
                {
                  keyFileFields: unreadKeyFileFields,
                  turnProvider: unusedTurnProvider,
                  settings: settingsLeftOut,
                },
                kept,
              );
        const notices = [
          ...managedBackupImportedNotices(missingGrants, accountingNotRestored),
          ...(leftOutNotice !== undefined ? [leftOutNotice] : []),
        ];
        if (notices.length > 0) {
          setOutcome({
            kind: "grant-notice",
            id: record.id,
            label: record.label,
            notices,
          });
          return;
        }
        noteImported(record.id);
        await navigate({ to: "/saved/$id", params: { id: record.id } });
      } catch (error) {
        if (error instanceof ManagedImportLiveCopyError)
          setOutcome({
            kind: "live-copy",
            copies: error.copies,
            file: primaryFile,
          });
        else if (
          error instanceof ManagedImportStoredCopyError &&
          keyFile !== undefined
        )
          setOutcome({
            kind: "stored-copy",
            copies: error.copies,
            configurationFile: primaryFile,
            keyFile,
            answers: {
              signingIdentity: pairAnswer.signingIdentity,
              sftp: pairAnswer.sftp,
            },
          });
        else if (
          error instanceof ManagedImportSftpRelayNeededError &&
          keyFile !== undefined
        )
          setOutcome({
            kind: "sftp-relay",
            configurationRelay: error.configurationRelay,
            configurationFile: primaryFile,
            keyFile,
            signingIdentity: pairAnswer.signingIdentity,
          });
        else if (
          error instanceof ManagedImportSigningIdentityNeededError &&
          keyFile !== undefined
        )
          setOutcome({
            kind: "signing-identity",
            partyName: error.partyName,
            identityFile: error.identityFile,
            configurationFile: primaryFile,
            keyFile,
          });
        else setOutcome({ kind: "failure", failure: refused(error) });
      } finally {
        inFlight.current = false;
        setImporting(false);
      }
    })();
  }

  function answerLiveCopy(answer: ManagedBackupImportOptions) {
    if (outcome.kind !== "live-copy" || inFlight.current) return;
    setOutcome(NO_IMPORT_OUTCOME);
    runImport(outcome.file, undefined, answer);
  }

  function answerStoredCopy(answer: ManagedPairImportOptions) {
    if (outcome.kind !== "stored-copy" || inFlight.current) return;
    setOutcome(NO_IMPORT_OUTCOME);
    runImport(
      outcome.configurationFile,
      outcome.keyFile,
      {},
      { ...answer, ...outcome.answers },
    );
  }

  function answerSftpRelay(sftp: ManagedPairSftpAnswer) {
    if (outcome.kind !== "sftp-relay" || inFlight.current) return;
    setOutcome(NO_IMPORT_OUTCOME);
    runImport(
      outcome.configurationFile,
      outcome.keyFile,
      {},
      { signingIdentity: outcome.signingIdentity, sftp },
    );
  }

  function answerSigningIdentity(fingerprint: string) {
    if (outcome.kind !== "signing-identity" || inFlight.current) return;
    setOutcome(NO_IMPORT_OUTCOME);
    runImport(
      outcome.configurationFile,
      outcome.keyFile,
      {},
      { signingIdentity: fingerprint },
    );
  }

  return {
    onFiles,
    outcome,
    importing,
    answerLiveCopy,
    answerStoredCopy,
    answerSigningIdentity,
    answerSftpRelay,
    dismiss: () => setOutcome(NO_IMPORT_OUTCOME),
  };
}

/** What the import control's status region says of an outcome whose alert has no
 * voice of its own: that the exchange was imported, or what the control asks or
 * would not do. */
function importOutcomeSpoken(outcome: ImportOutcome): string {
  switch (outcome.kind) {
    case "none":
      return "";
    case "grant-notice":
      return [
        importedSentence(outcome.label),
        ...outcome.notices.map(({ title }) => `${title}.`),
      ].join(" ");
    case "live-copy":
      return `${LIVE_COPY_IMPORT_TITLE}.`;
    case "stored-copy":
      return `${STORED_COPY_IMPORT_TITLE}.`;
    case "signing-identity":
      return `${SIGNING_IDENTITY_IMPORT_TITLE}.`;
    case "sftp-relay":
      return `${SFTP_RELAY_IMPORT_TITLE}.`;
    case "failure":
      return outcome.failure.color === "error"
        ? ""
        : `${outcome.failure.title}. ${outcome.failure.reason}`;
  }
}

/** Why nothing was imported. An error speaks for itself, and the control's
 * status region speaks any other ({@link importOutcomeSpoken}). */
function ImportFailure({ failure }: { failure: ImportFailureAlert }) {
  const shown = { title: failure.title, children: failure.reason, mb: "sm" };
  switch (failure.color) {
    case "error":
      return <SpokenAlert {...shown} color="error" />;
    case "warn":
      return <Alert {...shown} color="warn" role="presentation" />;
    case "info":
      return <Alert {...shown} color="info" role="presentation" />;
  }
}

/** The alerts an import control shows under its lead: the notices, the first with
 * the button onward, the question a possible copy of a listed exchange asks, and the
 * refusal. */
function ImportOutcomeAlerts({
  outcome,
  onAnswerLiveCopy,
  onAnswerStoredCopy,
  onDismiss,
}: {
  outcome: ImportOutcome;
  onAnswerLiveCopy: (answer: ManagedBackupImportOptions) => void;
  onAnswerStoredCopy: (answer: ManagedPairImportOptions) => void;
  onDismiss: () => void;
}) {
  const navigate = useNavigate();
  const storedCopy = outcome.kind === "stored-copy" ? outcome : undefined;
  const liveCopy = outcome.kind === "live-copy" ? outcome : undefined;
  const grantNotice = outcome.kind === "grant-notice" ? outcome : undefined;
  const failure = outcome.kind === "failure" ? outcome.failure : undefined;
  const liveCopyLabels = liveCopy?.copies.map(({ label }) => label) ?? [];
  return (
    <>
      {storedCopy !== undefined && (
        <Alert
          color="info"
          role="presentation"
          title={STORED_COPY_IMPORT_TITLE}
          mb="sm"
        >
          <p className={styles.small}>
            {storedCopyImportReason(storedCopy.copies)}
          </p>
          <div className={styles.savedRowActions}>
            {storedCopy.copies.map((copy, index) => (
              <BusyButton
                key={copy.id}
                variant="default"
                onClick={() => onAnswerStoredCopy({ into: copy })}
              >
                {storedCopyTakeLabel(storedCopy.copies, index)}
              </BusyButton>
            ))}
            <BusyButton
              variant="default"
              onClick={() =>
                onAnswerStoredCopy({
                  besideIds: storedCopy.copies.map(({ id }) => id),
                })
              }
            >
              {STORED_COPY_IMPORT_CONFIRM}
            </BusyButton>
            <BusyButton variant="subtle" onClick={onDismiss}>
              Cancel
            </BusyButton>
          </div>
        </Alert>
      )}
      {liveCopy !== undefined && (
        <Alert
          color="info"
          role="presentation"
          title={LIVE_COPY_IMPORT_TITLE}
          mb="sm"
        >
          <p className={styles.small}>
            {liveCopyImportReason(liveCopy.copies)}
          </p>
          <div className={styles.savedRowActions}>
            {liveCopy.copies.map((copy, index) => (
              <BusyButton
                key={copy.id}
                variant="default"
                onClick={() => onAnswerLiveCopy({ into: copy })}
              >
                {liveCopyReplaceLabel(liveCopyLabels, index)}
              </BusyButton>
            ))}
            <BusyButton variant="default" onClick={onDismiss}>
              {liveCopyKeepLabel(liveCopy.copies.length)}
            </BusyButton>
            <BusyButton
              variant="subtle"
              onClick={() =>
                onAnswerLiveCopy({
                  besideIds: liveCopy.copies.map(({ id }) => id),
                })
              }
            >
              {LIVE_COPY_IMPORT_CONFIRM}
            </BusyButton>
          </div>
        </Alert>
      )}
      {grantNotice?.notices.map((notice, index) => (
        <Alert
          key={notice.title}
          color="warn"
          role="presentation"
          title={notice.title}
          mb="sm"
          classNames={{ body: styles.wrapLongText }}
        >
          <p className={styles.small}>{notice.lead}</p>
          {notice.consequences.length > 0 && (
            <ul className={styles.small}>
              {notice.consequences.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          {index === 0 && (
            <Button
              mt="sm"
              onClick={() =>
                void navigate({
                  to: "/saved/$id",
                  params: { id: grantNotice.id },
                })
              }
            >
              Open this exchange
            </Button>
          )}
        </Alert>
      ))}
      {failure !== undefined && <ImportFailure failure={failure} />}
    </>
  );
}
