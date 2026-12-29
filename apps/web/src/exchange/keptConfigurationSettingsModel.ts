/**
 * What the console's pages show of an `alcove.yaml` kept in the working
 * folder, from the console's listing of its settings, which `alcove config
 * show` prints too (docs/spec/CLI_STDOUT_LINES.md, The configuration settings
 * line): one line saying the file decides, and its connection and other
 * settings read-only in place of the controls the file overrides. Nothing here
 * works out a setting that listing leaves out.
 */

import { CONFIG_SETTING_PROBLEM_TEXT } from "@alcove/cli-contract";
import { CONSOLE_MOUNT_POINTS } from "@alcove/printed-run-commands/containerMountPoints";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { fileRefusalSentence } from "@console/consoleInvitationModel";

import type {
  ConfigSettingValue,
  ConfigShowSetting,
} from "@alcove/cli-contract";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { Transport } from "@psi/transportChooser";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/** The one line over a kept `alcove.yaml`'s settings, before the mint and
 * after it. */
export const KEPT_CONFIGURATION_SETTINGS_LINE =
  "This invitation uses the terms, connection, and settings in the " +
  "alcove.yaml in your working folder, not the ones on these steps.";

/**
 * What the page knows of a kept `alcove.yaml`: its settings, why the console
 * could not read it, or, after a mint that reported the file, nothing more.
 */
export type KeptConfigurationView =
  | { kind: "shown"; settings: ReadonlyArray<ConfigShowSetting> }
  | { kind: "refused"; error: string; detail: string | null }
  | { kind: "unread" };

/** The view `answer` gives, or undefined where the working folder holds no
 * `alcove.yaml` or the read did not answer. */
export function keptConfigurationView(
  answer: WorkingFolderSettingsAnswer | undefined,
): KeptConfigurationView | undefined {
  if (answer?.kind === "shown")
    return { kind: "shown", settings: answer.settings };
  if (answer?.kind === "refused")
    return {
      kind: "refused",
      error: answer.error,
      detail: answer.detail,
    };
  return undefined;
}

/** The mint this page made, as its answer reported it: whether it ran over
 * an `alcove.yaml` already in the working folder. */
export interface PageMint {
  mintedOverKeptConfiguration: boolean;
}

/**
 * The kept `alcove.yaml`: one that was in the working folder before this
 * page's own mint. Before the page mints, the listing of the folder's
 * file (`answer`) says whether one is there. Once the page has minted
 * (`pageMint`), the file there is kept only where the mint's answer reported
 * it was already there, and is otherwise the one that mint wrote.
 */
export function keptConfiguration(
  answer: WorkingFolderSettingsAnswer | undefined,
  pageMint: PageMint | undefined,
): KeptConfigurationView | undefined {
  if (pageMint === undefined) return keptConfigurationView(answer);
  if (!pageMint.mintedOverKeptConfiguration) return undefined;
  return keptConfigurationView(answer) ?? { kind: "unread" };
}

/** The transports an `alcove.yaml`'s `connection.channel` names. */
const KEPT_TRANSPORTS: ReadonlyArray<Exclude<Transport, "browser">> = [
  "sftp",
  "filedrop",
  "webrtc",
];

/**
 * The transport an invitation made over a kept `alcove.yaml` runs on: the
 * file's `connection.channel`. Undefined where the page holds no listing of
 * the file, as where the console could not read it.
 */
export function keptConfigurationTransport(
  view: KeptConfigurationView | undefined,
): Exclude<Transport, "browser"> | undefined {
  if (view?.kind !== "shown") return undefined;
  const channel = view.settings.find(
    (setting) => setting.key === "connection.channel",
  )?.value;
  return KEPT_TRANSPORTS.find((transport) => transport === channel);
}

/**
 * The transport the page's invitation runs on, from the kept `alcove.yaml`
 * the page is showing (`kept`): the file's channel, else the one chosen on the
 * steps, else the default. The page's render and its create both read this.
 */
export function invitationTransport({
  kept,
  chosen,
  fallback,
}: {
  kept: KeptConfigurationView | undefined;
  chosen: Transport | undefined;
  fallback: Transport;
}): Transport {
  return keptConfigurationTransport(kept) ?? chosen ?? fallback;
}

/** One setting as the page lists it, with what is wrong with it, in the words
 * `alcove config show` gives. */
export interface KeptSettingRow {
  key: string;
  value: string;
  problems: ReadonlyArray<string>;
}

/** The settings the page lists: the connection's, the terms', and the
 * rest. */
export interface KeptSettingGroups {
  connection: ReadonlyArray<KeptSettingRow>;
  terms: ReadonlyArray<KeptSettingRow>;
  settings: ReadonlyArray<KeptSettingRow>;
}

/** The blocks that state the terms the invitation is made with. */
const TERMS_BLOCKS = ["linkage_terms", "metadata", "standardization"];

/** The file's format version, which the page does not list. */
const UNLISTED_BLOCKS = ["format_version"];

function blockOf(key: string): string {
  return key.split(/[.[]/, 1)[0] ?? key;
}

function valueText(value: ConfigSettingValue): string {
  return sanitizeForDisplay(
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

const RECORDED_FROM_INVITATION = " (recorded from your partner's invitation)";

/** A setting's value as the page shows it, annotated as the CLI's own
 * listing annotates it. */
export function keptSettingValue(setting: ConfigShowSetting): string {
  if (setting.secret === "present") return "present (value not shown)";
  if (setting.secret === "absent") return "absent";
  if (setting.value === undefined) return "not set";
  const value = valueText(setting.value);
  if (setting.source === "default") return `${value} (default)`;
  if (setting.source === "invitation")
    return `${value}${RECORDED_FROM_INVITATION}`;
  return value;
}

/** A setting inside a list of the terms: the list's key, the entry's number,
 * and the setting's name in the entry, empty where the entry is the value. */
function listEntryOf(
  key: string,
): { list: string; entry: string; name: string } | undefined {
  const match = /^([^[]+)\[(\d+)\]\.?(.*)$/.exec(key);
  return match === null
    ? undefined
    : { list: match[1], entry: match[2], name: match[3] };
}

/** The settings that name an entry of the terms' lists: a linkage field's, a
 * matching key's or a column's `name`, a cleaning rule's `output`, and the
 * value itself where the entry is one. */
const ENTRY_NAMES = ["", "name", "output"];

/**
 * One list of the terms as one row's value: each entry's name in double quotes,
 * a double quote inside it doubled, in the file's order. A column of the
 * operator's file that is sent to the partner says so.
 */
class ListRow {
  private readonly entries = new Map<
    string,
    { name?: string; sent: boolean; ignored?: boolean }
  >();
  private fromInvitation = false;

  add(entry: string, name: string, setting: ConfigShowSetting): void {
    const held = this.entries.get(entry) ?? { sent: false };
    if (ENTRY_NAMES.includes(name) && setting.value !== undefined) {
      held.name ??= `"${valueText(setting.value).replaceAll('"', '""')}"`;
      this.fromInvitation ||= setting.source === "invitation";
    }
    if (name === "is_payload") held.sent = setting.value === true;
    if (name === "role") held.ignored = setting.value === "ignored";
    this.entries.set(entry, held);
  }

  value(): string {
    const names = [...this.entries].map(
      ([entry, { name, sent, ignored }]) =>
        `${name ?? `entry ${Number(entry) + 1}`}${sent && !ignored ? " (sent to your partner)" : ""}`,
    );
    return (
      names.join(", ") + (this.fromInvitation ? RECORDED_FROM_INVITATION : "")
    );
  }
}

/** Whether the file states `setting` or the run gives it a value: a setting
 * the file leaves unset, with no default, is not listed. */
function hasValue(setting: ConfigShowSetting): boolean {
  return (
    setting.source !== "default" ||
    setting.value !== undefined ||
    setting.secret === "present"
  );
}

/** `settings` as the page lists them, in the listing's order. Each list of the
 * terms is one row naming its entries ({@link ListRow}); a setting with a
 * problem has a row of its own, whatever its block. */
export function keptSettingGroups(
  settings: ReadonlyArray<ConfigShowSetting>,
): KeptSettingGroups {
  const connection: Array<KeptSettingRow> = [];
  const terms: Array<KeptSettingRow> = [];
  const rest: Array<KeptSettingRow> = [];
  const lists = new Map<string, { row: KeptSettingRow; list: ListRow }>();
  for (const setting of settings) {
    const block = blockOf(setting.key);
    const problems = (setting.problems ?? []).map(
      (problem) => CONFIG_SETTING_PROBLEM_TEXT[problem],
    );
    if (
      problems.length === 0 &&
      (UNLISTED_BLOCKS.includes(block) || !hasValue(setting))
    )
      continue;
    const listed =
      problems.length === 0 && TERMS_BLOCKS.includes(block)
        ? listEntryOf(setting.key)
        : undefined;
    if (listed !== undefined) {
      let held = lists.get(listed.list);
      if (held === undefined) {
        held = {
          row: {
            key: sanitizeForDisplay(listed.list),
            value: "",
            problems: [],
          },
          list: new ListRow(),
        };
        lists.set(listed.list, held);
        terms.push(held.row);
      }
      held.list.add(listed.entry, listed.name, setting);
      continue;
    }
    const row = {
      key: sanitizeForDisplay(setting.key),
      value: keptSettingValue(setting),
      problems,
    };
    (block === "connection"
      ? connection
      : TERMS_BLOCKS.includes(block)
        ? terms
        : rest
    ).push(row);
  }
  for (const { row, list } of lists.values()) row.value = list.value();
  return { connection, terms, settings: rest };
}

/**
 * The kept `alcove.yaml` whose terms the inviter's steps show read-only, in
 * place of every control that would edit terms the invitation does not use,
 * before its mint and after it. Undefined where the steps' own terms apply, as
 * in a run that continues an opened configuration.
 */
export function keptTermsShown({
  kept,
  continuesOpenedExchange,
}: {
  kept: KeptConfigurationView | undefined;
  continuesOpenedExchange: boolean;
}): KeptConfigurationView | undefined {
  return continuesOpenedExchange ? undefined : kept;
}

/** Why Create invitation is withheld over a kept file on a shared folder,
 * where this console has none mounted. */
export const KEPT_SHARED_FOLDER_UNMOUNTED =
  "Your alcove.yaml runs over a shared folder, and none is mounted on this " +
  "console. Start the console again with the shared folder mounted at " +
  `${CONSOLE_MOUNT_POINTS.sharedFolder}, then create the invitation.`;

/** Why Create invitation is held over a kept file on a shared folder while
 * the console's report of its mount has not arrived. */
export const KEPT_SHARED_FOLDER_LOADING = "Checking the shared folder.";

/**
 * Why the console cannot run the kept file `kept`, or undefined where it
 * can: a file on a shared folder where `rendezvous`, the console's own report
 * of its mount, has none it runs over, or has not arrived (`undefined`). A
 * run there is refused by the console's job manager, and so is the
 * invitation. Retain mode is the file's own, so a split mount holds nothing
 * here.
 */
export function keptRunWithheld(
  kept: KeptConfigurationView | undefined,
  rendezvous: JobRendezvousConfig | undefined,
): string | undefined {
  if (keptConfigurationTransport(kept) !== "filedrop") return undefined;
  if (rendezvous === undefined) return KEPT_SHARED_FOLDER_LOADING;
  if (rendezvous.configured) return undefined;
  return rendezvous.problem ?? KEPT_SHARED_FOLDER_UNMOUNTED;
}

/** What the page says where the console could not read the kept file. */
export function keptConfigurationRefusal(
  view: Extract<KeptConfigurationView, { kind: "refused" }>,
): string {
  return (
    `${sanitizeForDisplay(view.error)} ${fileRefusalSentence(view.detail)} ` +
    "Fix alcove.yaml, then open this step again."
  );
}

/**
 * What the review-and-create step offers and holds the create on. Over a
 * kept `alcove.yaml` an invitation is made over (`kept`), the file sets the
 * transport, the connection, and the run settings, so the step offers none
 * of their controls (`controls` false), shows the file's values in their
 * place, and holds nothing back on them: neither an SFTP connection still to
 * be set up (`connectionIncomplete`), nor a coordination server not yet set
 * (`coordinationServerHeld`), nor a transport card it does not show that is
 * disabled (`transportUnavailable`). It holds the create only where the
 * console cannot run the file ({@link keptRunWithheld}).
 */
export function reviewCreateKeptControls({
  keptConfiguration: kept,
  makesInvitation,
  connectionIncomplete,
  coordinationServerHeld,
  transportUnavailable,
  rendezvous,
}: {
  keptConfiguration: KeptConfigurationView | undefined;
  makesInvitation: boolean;
  connectionIncomplete: boolean;
  coordinationServerHeld: string | undefined;
  transportUnavailable: string | undefined;
  rendezvous: JobRendezvousConfig | undefined;
}): {
  kept: KeptConfigurationView | undefined;
  controls: boolean;
  connectionIncomplete: boolean;
  coordinationServerHeld: string | undefined;
  transportUnavailable: string | undefined;
} {
  if (!makesInvitation || kept === undefined)
    return {
      kept: undefined,
      controls: true,
      connectionIncomplete,
      coordinationServerHeld,
      transportUnavailable,
    };
  return {
    kept,
    controls: false,
    connectionIncomplete: false,
    coordinationServerHeld: undefined,
    transportUnavailable: keptRunWithheld(kept, rendezvous),
  };
}
