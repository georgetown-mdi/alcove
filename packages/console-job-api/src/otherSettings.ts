import type { SettingForm } from "@alcove/exchange-file/settingKinds";

import type { OpenedChannel } from "./disclosedConfiguration.ts";

/**
 * One setting of `alcove.yaml` the console has no card for on `channels`, for
 * the page to draw a field from. It holds nothing of the operator's file.
 */
export interface OtherSetting {
  /** The dotted name, as the file spells it. */
  name: string;
  /** The channels of an opened configuration whose cards leave it out. */
  channels: Array<OpenedChannel>;
  /** What it takes. */
  forms: ReadonlyArray<SettingForm>;
  help: string;
  /** Present for a credential, taken only as the file that holds it,
   * `@path`. */
  credential?: true;
  /** Present for one the block it is in is refused without, so it has no
   * default. */
  required?: true;
  /** Why the page does not give it a value; absent where it can. */
  readOnly?: string;
  /** Present for one the page only removes, so its default applies. */
  removeOnly?: true;
}

/** The body of `GET /api/jobs/config/settings`. */
export interface OtherSettingsResponse {
  settings: Array<OtherSetting>;
}

/** The value a save writes for one of the {@link OtherSetting}s, or `null` to
 * remove it, so its default applies. */
export type OtherSettingValue =
  string | number | boolean | Array<string> | null;

/** The {@link OtherSetting}s a save changes, by name. */
export type OtherSettingValues = Record<string, OtherSettingValue>;
