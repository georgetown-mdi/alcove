/**
 * What the console's pages show of an `alcove.yaml` kept in the working
 * folder, from the CLI's own listing of it, `alcove config show --json`
 * (docs/spec/CLI_EVENTS.md, The configuration settings line): one line
 * saying the file decides, and its connection and other settings read-only
 * in place of the controls the file overrides. Nothing here works out a
 * setting the CLI did not list.
 */

import { CONFIG_SETTING_PROBLEM_TEXT } from "@alcove/cli-contract";
import { sanitizeForDisplay } from "@alcove/core";

import { cliMessageSentence } from "@console/consoleInvitationModel";

import type {
  ConfigSettingValue,
  ConfigShowSetting,
} from "@alcove/cli-contract";
import type { Transport } from "@psi/transportChooser";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/** The one line over a kept `alcove.yaml`'s settings, before the mint and
 * after it. */
export const KEPT_CONFIGURATION_SETTINGS_LINE =
  "This invitation uses the terms, connection, and settings in the " +
  "alcove.yaml in your working folder, not the ones on these steps.";

/**
 * What the page knows of a kept `alcove.yaml`: its settings as the CLI
 * listed them, the CLI's refusal to read it, or, after a mint that reported
 * the file, nothing more.
 */
export type KeptConfigurationView =
  | { kind: "shown"; settings: ReadonlyArray<ConfigShowSetting> }
  | { kind: "refused"; error: string; cliMessage: string | null }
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
      cliMessage: answer.cliMessage,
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
 * page's own mint. Before the page mints, the CLI's listing of the folder's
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
 * file's `connection.channel`, as `alcove config show` lists it. Undefined
 * where the page holds no listing of the file, as where the CLI refused it.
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

/** What the page says where a create found the working folder's
 * `alcove.yaml` other than the page showed it. */
export const KEPT_CONFIGURATION_CHANGED_NOTICE = {
  title: "The working folder's alcove.yaml changed",
  message: "Check the settings on this step, then create again.",
};

/** What the page says where a create could not read the working folder's
 * `alcove.yaml`. */
export const KEPT_CONFIGURATION_UNREAD_NOTICE = {
  title: "The console could not read the working folder's alcove.yaml",
  message: "Try again.",
};

/** The kept `alcove.yaml` on the same terms for a create: both absent, or
 * both listed alike, with the same channel. */
function sameKeptConfiguration(
  shown: KeptConfigurationView | undefined,
  fresh: KeptConfigurationView | undefined,
): boolean {
  if (shown === undefined || fresh === undefined) return shown === fresh;
  return (
    shown.kind === fresh.kind &&
    keptConfigurationTransport(shown) === keptConfigurationTransport(fresh)
  );
}

/** What a create does after reading the folder at the click. */
export type KeptConfigurationAtCreate =
  /** The folder is as the page showed it: create on it. */
  | {
      kind: "proceed";
      answer: WorkingFolderSettingsAnswer;
      kept: KeptConfigurationView | undefined;
    }
  /** The folder differs from what the page showed: show the fresh answer and
   * create nothing. */
  | {
      kind: "changed";
      answer: WorkingFolderSettingsAnswer;
      notice: { title: string; message: string };
    }
  /** The read gave no answer: keep what the page shows and create nothing. */
  | { kind: "unanswered"; notice: { title: string; message: string } };

/**
 * Whether a create may go ahead, from the folder as `read` finds it at the
 * click against the answer the page is showing (`shownAnswer`). A create acts
 * only on what the page shows: where the fresh read differs (a kept file
 * appeared, the shown one is gone, its channel changed) or gives no answer, it
 * makes nothing, and the operator clicks again on what the page then shows.
 */
export async function keptConfigurationAtCreate(
  read: () => Promise<WorkingFolderSettingsAnswer>,
  shownAnswer: WorkingFolderSettingsAnswer | undefined,
  pageMint: PageMint | undefined,
): Promise<KeptConfigurationAtCreate> {
  const answer = await read();
  const answerDecides =
    pageMint === undefined || pageMint.mintedOverKeptConfiguration;
  if (answerDecides && answer.kind === "unavailable")
    return { kind: "unanswered", notice: KEPT_CONFIGURATION_UNREAD_NOTICE };
  const kept = keptConfiguration(answer, pageMint);
  if (!sameKeptConfiguration(keptConfiguration(shownAnswer, pageMint), kept))
    return {
      kind: "changed",
      answer,
      notice: KEPT_CONFIGURATION_CHANGED_NOTICE,
    };
  return { kind: "proceed", answer, kept };
}

/** One setting as the page lists it, with what the CLI says is wrong with
 * it, in the CLI's own words. */
export interface KeptSettingRow {
  key: string;
  value: string;
  problems: ReadonlyArray<string>;
}

/** The settings the page lists: the connection's, and the rest. The terms
 * are not listed, save one with a problem: the line names them, and the
 * share step states the invitation's. */
export interface KeptSettingGroups {
  connection: ReadonlyArray<KeptSettingRow>;
  settings: ReadonlyArray<KeptSettingRow>;
}

/** The terms' blocks, and the file's format version, which the page does
 * not list. */
const UNLISTED_BLOCKS = [
  "linkage_terms",
  "metadata",
  "standardization",
  "format_version",
];

function blockOf(key: string): string {
  return key.split(/[.[]/, 1)[0] ?? key;
}

function valueText(value: ConfigSettingValue): string {
  return sanitizeForDisplay(
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

/** A setting's value as the page shows it, annotated as the CLI's own
 * listing annotates it. */
export function keptSettingValue(setting: ConfigShowSetting): string {
  if (setting.secret === "present") return "present (value not shown)";
  if (setting.secret === "absent") return "absent";
  if (setting.value === undefined) return "not set";
  const value = valueText(setting.value);
  if (setting.source === "default") return `${value} (default)`;
  if (setting.source === "invitation")
    return `${value} (recorded from your partner's invitation)`;
  return value;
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

/** `settings` as the page lists them, in the CLI's order. A setting with a
 * problem is listed whatever its block. */
export function keptSettingGroups(
  settings: ReadonlyArray<ConfigShowSetting>,
): KeptSettingGroups {
  const connection: Array<KeptSettingRow> = [];
  const rest: Array<KeptSettingRow> = [];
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
    const row = {
      key: sanitizeForDisplay(setting.key),
      value: keptSettingValue(setting),
      problems,
    };
    (block === "connection" ? connection : rest).push(row);
  }
  return { connection, settings: rest };
}

/** What the page says where the CLI could not read the kept file. */
export function keptConfigurationRefusal(
  view: Extract<KeptConfigurationView, { kind: "refused" }>,
): string {
  return (
    `${sanitizeForDisplay(view.error)} ${cliMessageSentence(view.cliMessage)} ` +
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
 * disabled (`transportUnavailable`).
 */
export function reviewCreateKeptControls({
  keptConfiguration: kept,
  makesInvitation,
  connectionIncomplete,
  coordinationServerHeld,
  transportUnavailable,
}: {
  keptConfiguration: KeptConfigurationView | undefined;
  makesInvitation: boolean;
  connectionIncomplete: boolean;
  coordinationServerHeld: string | undefined;
  transportUnavailable: string | undefined;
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
    transportUnavailable: undefined,
  };
}
