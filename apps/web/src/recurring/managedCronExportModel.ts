/**
 * The pure model behind the managed exchange's command-line export panel: whether
 * a stored record can be exported at all, and the command and schedule lines
 * that run the composed invocation unattended. No React, no store, no download
 * -- the panel stays thin over this.
 *
 * The exportability decision is NOT re-derived here. The composer
 * ({@link composeManagedCronExport}) is the one place that decides which stored
 * documents may become an `alcove.yaml`, and it refuses by throwing; this model
 * calls it and presents the refusal, so a second copy of the rule cannot drift
 * from the one the export actually enforces.
 *
 * The schedule lines are composed from the record's agreed schedule, which does
 * not travel in the files: a cron entry or a Task Scheduler trigger is how a
 * command-line run repeats. A record with no schedule gets a daily example the
 * operator edits. The lines run Alcove's published image over the folder by
 * default, with an installed `alcove` as the alternative, as the console's
 * hand-off does (`@psi/scheduledRunCommand`).
 */

import {
  runEnrollsAtInvitationRegistrar,
  selectRunRelay,
} from "@alcove/relay/relayCredential";
import { providerTurnEntryToMint } from "@alcove/relay/turnProvider";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { turnUrlStunUrl } from "@alcove/connection-settings/connection";

import {
  ManagedRelayUrlHeldError,
  managedSftpRunTarget,
  sftpDocumentNamesCredential,
} from "@psi/managed/managedExchangeRecord";
import {
  SFTP_PRIVATE_KEY_PLACEHOLDER,
  composeManagedCronExport,
  composeManagedCronExportConfig,
  turnProviderTokenFileName,
} from "@psi/managed/managedCronExport";
import { alcoveVersion } from "@utils/clientConfig";
import { buildImageReference } from "@alcove/printed-run-commands/dockerRunCommand";

import { bindPathsCaveat, runLines } from "@psi/scheduledRunCommand";
import {
  runScheduleFor,
  scheduleDescription,
  scheduleNote,
} from "@psi/scheduleTemplates";
import { runHoldMessage } from "./managedRunHoldModel";

import type {
  ManagedCommandLineConfig,
  ManagedCronExport,
  ManagedExportedIdentityFile,
} from "@psi/managed/managedCronExport";
import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type {
  RunLines,
  ShownRunLines,
  WithheldRunLines,
} from "@psi/scheduledRunCommand";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { RunSchedule } from "@psi/scheduleTemplates";

/**
 * The STUN server the exported invocation falls back to where the exported
 * connection names none, disclosed on the panel: every
 * scheduled run tells this server the scheduling host's public address. It is
 * werift's built-in default (`WERIFT_BUILT_IN_STUN_URI` in
 * apps/cli/src/connection/webrtc/weriftPeer.ts);
 * `npm run check:stun-default-claims` holds this copy to that one, since an app
 * may not import from another app. Not the web app's own ICE list
 * (`@psi/transport/rendezvous`), which is a different list for exchanges this browser runs
 * itself.
 */
export const CLI_BUILT_IN_STUN_URI = "stun:stun.l.google.com:19302";

/**
 * Which server a command-line run of `connection`, the connection the export
 * writes, asks for its public address, and what that server learns, in the
 * order the run chooses: the first STUN url of the relay selection, else the
 * `stun:` url the first selected TURN url derives, else the built-in default
 * (a minted TURN url is `turns:` and derives none). Urls the partner chose are
 * escaped.
 */
export function stunExportLine(
  connection: ConnectionConfig,
  configFileName: string,
): string {
  if (connection.channel === "webrtc") {
    const selection = selectRunRelay(connection);
    const stun = selection.stun?.[0];
    if (stun !== undefined) {
      const url = sanitizeForDisplay(stun);
      const invitationsOwn =
        (connection.invitationRelay?.stun ?? []).includes(stun) &&
        !(connection.stun ?? []).includes(stun);
      return invitationsOwn
        ? `A command-line run uses the invitation's STUN server (${url}), ` +
            "which learns this machine's public address and that a session " +
            "is happening."
        : `A command-line run uses the STUN server ${configFileName} names ` +
            `(${url}), which learns this machine's public address and that ` +
            "a session is happening.";
    }
    const first = selection.turn?.[0];
    const derived =
      providerTurnEntryToMint(connection) === undefined && first !== undefined
        ? turnUrlStunUrl(first.url)
        : undefined;
    if (first !== undefined && derived !== undefined) {
      const fromInvitation = first.source === "invitation";
      const who = fromInvitation ? "the invitation's relay" : "your relay";
      const advice = fromInvitation
        ? ` Add a stun entry in ${configFileName} to use your own.`
        : "";
      return (
        `A command-line run asks ${who} (${sanitizeForDisplay(derived)}) for ` +
        "this machine's public address, so that relay learns the address and " +
        `that a session is happening.${advice}`
      );
    }
  }
  return (
    "A command-line run uses the built-in STUN default " +
    `(${CLI_BUILT_IN_STUN_URI}), which learns this machine's public address ` +
    `and that a session is happening. Add a stun entry in ${configFileName} ` +
    "to use your own."
  );
}

/**
 * The line an export shows where `connection`, the connection the export
 * writes, has an `invitation_relay` naming a registrar: whether a
 * command-line run of it enrolls there, as the CLI decides it
 * ({@link runEnrollsAtInvitationRegistrar}); `undefined` where it names none.
 * The registrar is the partner's choice, so it is escaped.
 */
export function invitationRegistrarExportLine(
  connection: ConnectionConfig,
): string | undefined {
  if (connection.channel !== "webrtc") return undefined;
  const registrar = connection.invitationRelay?.registrar;
  if (registrar === undefined) return undefined;
  if (runEnrollsAtInvitationRegistrar(connection))
    return (
      "A command-line run of this exchange registers at " +
      `${sanitizeForDisplay(registrar)} before it connects, and whoever ` +
      "runs that registrar then learns the network address of the machine " +
      "it runs on."
    );
  return (
    "A command-line run of this exchange does not contact the registrar at " +
    `${sanitizeForDisplay(registrar)}: it uses your own relay, which comes ` +
    "first in the file."
  );
}

/**
 * What the export panel says where this exchange's runs here use this site's
 * default relay and a command-line run of `composed` does not
 * ({@link ManagedCommandLineConfig.leavesOutDefaultRelay}), or undefined
 * where the two use the same relays.
 */
export function defaultRelayLeftOutNote(
  composed: Pick<
    ManagedCommandLineConfig,
    "connection" | "leavesOutDefaultRelay"
  >,
): string | undefined {
  const { connection, leavesOutDefaultRelay } = composed;
  if (!leavesOutDefaultRelay || connection.channel !== "webrtc")
    return undefined;
  const { turn = [], websocket = [] } = selectRunRelay(connection);
  const relays =
    turn.length + websocket.length > 0 ||
    providerTurnEntryToMint(connection) !== undefined;
  return (
    "In this browser, this exchange also uses this site's relay server, " +
    "which alcove.yaml leaves out, so a command-line run " +
    (relays
      ? "uses only the relays alcove.yaml names."
      : "has no relay unless you set one under Connection settings on this " +
        "page and download the files again.")
  );
}

/**
 * What the export panel says of the signing identity file an exported
 * `alcove.yaml` names: where a file name the export chose comes from, since
 * this browser cannot write a file holding the identity's key, or the path an
 * imported configuration named, to check on the scheduling machine. Both name
 * the fingerprint the file must hold, the one the partner pinned.
 */
export function identityFileExportNote(
  file: ManagedExportedIdentityFile,
): string {
  const path = sanitizeForDisplay(file.path);
  const holds =
    "the key whose fingerprint is " +
    `${sanitizeForDisplay(file.fingerprint)}, the one this browser signs with`;
  if (file.from === "configuration")
    return (
      `alcove.yaml signs receipts with the signing key file at ${path}, as the ` +
      "configuration you imported named it. On the machine that runs the " +
      `schedule, check that the file is there and holds ${holds}: your ` +
      "partner refuses a run signed with any other."
    );
  return (
    `alcove.yaml signs receipts with the signing key file ${path}, which this ` +
    "browser cannot write. Save it into the same folder under that name, " +
    `where only you can read it. It must hold ${holds}: it is the file this ` +
    "browser offered when it made the key, or the file you loaded the " +
    "key from. If you have neither, this exchange cannot sign on the " +
    "command line, so keep running it here."
  );
}

/** What the export panel says of the SFTP sign-in an exported `alcove.yaml`
 * holds where it is a placeholder, or undefined where the record does not run
 * over SFTP here or its configuration names a credential of its own. */
export function sftpPlaceholderExportNote(
  record: ManagedExchangeRecord,
): string | undefined {
  if (
    managedSftpRunTarget(record) === undefined ||
    sftpDocumentNamesCredential(record.exchangeFile)
  )
    return undefined;
  return (
    "This exchange signs in to the SFTP server with a key that cannot leave " +
    `this browser, so alcove.yaml holds ${SFTP_PRIVATE_KEY_PLACEHOLDER} as ` +
    "its private_key. Before you run it, replace that with @ and the path of " +
    "a private key file the SFTP account accepts. Alcove refuses to run it " +
    "until then."
  );
}

/** What the export panel says of the API token file an exported
 * `alcove.yaml` names for the record's Cloudflare TURN key, or undefined
 * where its own relay names none. */
export function turnProviderTokenExportNote(
  record: Pick<ManagedExchangeRecord, "ownRelay">,
): string | undefined {
  const provider = record.ownRelay?.provider;
  if (provider === undefined) return undefined;
  return (
    "The API token of this exchange's Cloudflare TURN key stays in this " +
    "browser, so alcove.yaml reads it from the file " +
    `${turnProviderTokenFileName(provider)} in the same folder. Save the ` +
    "token there before you run it."
  );
}

/** The command and schedule lines running a composed export, or why none is
 * shown ({@link RunLines}). */
export type ScheduledRunLines = WithheldRunLines | ShownScheduledRunLines;

/** The lines of a composed export where they are shown, and their schedule. */
export interface ShownScheduledRunLines extends ShownRunLines {
  /** When the lines run, as a phrase ("daily at 2am"). */
  schedule: string;
  /** What to check about the schedule's times, where the record has one. */
  scheduleNote: string | undefined;
  /** The paths the image lines mount besides the folder, where there are
   * any and the image lines are shown. */
  bindPathsCaveat: string | undefined;
}

/**
 * What a panel renders for a record: the composed export and the lines that
 * run it, or the composer's own reason for refusing it. `composed` holds the
 * two files on the hand-off panel and the configuration file alone for a
 * record that holds no secret, which is what each panel's own composer
 * decides.
 */
type ManagedCronExportPanelState<TComposed extends ManagedCommandLineConfig> =
  | {
      kind: "exportable";
      /** What the composer produced. */
      composed: TComposed;
      /** Whether the lines run on the record's agreed schedule, rather than a
       * daily example. */
      fromAgreedSchedule: boolean;
      lines: ScheduledRunLines;
    }
  | {
      kind: "refused";
      /** The composer's reason, escaped for display: it names the stored fields
       * that put the record outside what the app composes, and a stored document
       * can hold names this app did not author (an imported artifact's). A
       * relay url hold's message is shown as the hold notice shows it: it
       * names a setting and a position, never a stored url. */
      reason: string;
    };

/**
 * The notice in the backup panel, for both exports there and in the
 * command-line panel beside it: running the exchange elsewhere rotates its
 * secret, so this browser's copy runs again only once the newer files are
 * imported. Where this copy has a
 * schedule on, its runs would rotate the secret too, so the notice also says
 * to turn the schedule off here.
 */
export function runElsewhereNotice(scheduleOn: boolean): string {
  return scheduleOn
    ? "If you run this exchange elsewhere, turn off its schedule here; to " +
        "use it here later, import it again."
    : "If you run this exchange elsewhere, import it again to use it here " +
        "later.";
}

/** The note beside both downloads while a run of this exchange is in flight:
 * the run replaces the secret a download then holds. Names every context a run
 * can be in, since the operator reading it may not have started it. */
export const RUN_IN_FLIGHT_EXPORT_NOTE =
  "This exchange is running now (here, in another tab, or on its schedule). " +
  "Download again once it ends: the run replaces the shared secret a " +
  "download now holds.";

/** What the command-line export does not take with it, shown in the backup panel
 * beside the command-line panel: the backup holds the accounting of disclosures,
 * and the command line's two files have no place for it. */
export const COMMAND_LINE_LEAVES_ACCOUNTING_NOTE =
  "The command-line files do not include the accounting of disclosures. To " +
  "keep a copy with them, export the accounting as CSV.";

/** The lines running `composed` on `schedule`, from `image`. */
function scheduledRunLines(
  composed: ManagedCommandLineConfig,
  schedule: RunSchedule | undefined,
  image: string,
): ScheduledRunLines {
  const lines = runLines(
    { argv: composed.argv, bindPaths: composed.bindPaths, image },
    schedule,
  );
  if (lines.kind === "withheld") return lines;
  return {
    ...lines,
    schedule: scheduleDescription(schedule),
    scheduleNote: scheduleNote(schedule),
    bindPathsCaveat:
      lines.dockerLinesNotice === undefined && composed.bindPaths.length > 0
        ? bindPathsCaveat(composed.bindPaths)
        : undefined,
  };
}

/** Compose through `compose`, presenting its refusal rather than re-deriving the
 * rule, and add the lines the composed command runs under. A record a relay
 * url holds is refused with the message the hold notice shows
 * ({@link runHoldMessage}), since a page may show no notice. */
function exportPanelState<TComposed extends ManagedCommandLineConfig>(
  record: ManagedExchangeRecord,
  compose: () => TComposed,
  image: string,
): ManagedCronExportPanelState<TComposed> {
  let composed: TComposed;
  try {
    composed = compose();
  } catch (error) {
    return {
      kind: "refused",
      reason:
        error instanceof ManagedRelayUrlHeldError
          ? runHoldMessage(error.hold, record)
          : sanitizeErrorForDisplay(error),
    };
  }
  const schedule =
    record.schedule === undefined ? undefined : runScheduleFor(record.schedule);
  return {
    kind: "exportable",
    composed,
    fromAgreedSchedule: schedule !== undefined,
    lines: scheduledRunLines(composed, schedule, image),
  };
}

/**
 * Derive the hand-off panel's state for `record`. A record the composer
 * refuses -- a stored connection on another channel, or a document holding
 * anything the app could not have composed -- yields the refusal and its
 * reason; anything else yields the composed export and the lines that run
 * it, naming `image`.
 */
export function managedCronExportPanelState(
  record: RunnableManagedExchangeRecord,
  image: string = buildImageReference(alcoveVersion()),
): ManagedCronExportPanelState<ManagedCronExport> {
  return exportPanelState(
    record,
    () => composeManagedCronExport(record),
    image,
  );
}

/**
 * The same for a configuration-only record: the `alcove.yaml` half alone, the
 * key file it runs under having stayed on the machine that holds it.
 */
export function managedConfigurationExportState(
  record: ManagedExchangeRecord,
  image: string = buildImageReference(alcoveVersion()),
): ManagedCronExportPanelState<ManagedCommandLineConfig> {
  return exportPanelState(
    record,
    () => composeManagedCronExportConfig(record),
    image,
  );
}
