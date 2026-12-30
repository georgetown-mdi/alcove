import {
  settingForms,
  settingNames,
  settingRequired,
  type SettingForm,
} from "@alcove/exchange-file/settingKinds";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";

import { isCredentialSetting } from "./credentialSettings.ts";
import { settingToChange } from "./ownSettings.ts";
import { SETTING_HELP } from "./settingHelp.ts";

// The one list of the settings of alcove.yaml that can be changed on their
// own: `alcove config set` judges a name from it, and the console draws a
// field from it for each setting none of its own cards edits.

type Channel = ConnectionConfig["channel"];

const CHANNELS: readonly Channel[] = ["sftp", "filedrop", "webrtc"];

/**
 * Why a setting is not changed on its own: it is kept in the key file
 * (`keyFile`), agreed with the partner (`terms`), a credential that is only
 * edited by hand (`credential`), refused by the schema for now
 * (`unsupported`), or a block that may hold a secret (`byHand`).
 */
export type NotChangedReason =
  "keyFile" | "terms" | "credential" | "unsupported" | "byHand";

const NOT_CHANGED: Readonly<Record<string, NotChangedReason>> = {
  authentication: "byHand",
  "authentication.shared_secret": "keyFile",
  "authentication.expires": "keyFile",
  "connection.server.certificate": "unsupported",
  "connection.server.key": "credential",
  "connection.server.known_hosts": "unsupported",
  expected_partner_deduplicate: "terms",
  linkage_terms: "terms",
  metadata: "terms",
  standardization: "terms",
};

/** Why the setting `name`, or the block it is in, is not changed on its own;
 * `undefined` where no rule here keeps it from being changed. */
export function whyNotChanged(name: string): NotChangedReason | undefined {
  if (Object.hasOwn(NOT_CHANGED, name)) return NOT_CHANGED[name];
  const block = name.split(".")[0];
  return Object.hasOwn(NOT_CHANGED, block) && NOT_CHANGED[block] === "terms"
    ? "terms"
    : undefined;
}

/** One setting that can be changed on its own. */
export interface ChangeableSetting {
  /** The dotted name, as the file spells it. */
  name: string;
  /** The channels a file states it on. */
  channels: readonly Channel[];
  /** What it takes. */
  forms: readonly SettingForm[];
  /** Whether it is a credential, taken only as the file that holds it,
   * `@path`. */
  credential: boolean;
  /** Whether it can be given a value. A block, or a list of entries, can only
   * be removed whole. */
  editable: boolean;
  /** Whether the block it is in is refused without it, so it has no
   * default. */
  required: boolean;
  help: string;
}

/** What the setting `name` takes, without the provision mode that older files
 * state and nothing offers. */
function offeredForms(name: string): SettingForm[] {
  const forms = settingForms(name.split("."));
  return name !== "connection.server.provision.mode"
    ? forms
    : forms.map((form) => ({
        ...form,
        values: form.values?.filter((value) => value !== "create"),
      }));
}

function takesOnlyFileReference(name: string): boolean {
  return (
    name === "key_store.auth.service_account_token" ||
    (settingToChange(name).localPath === "reference" &&
      isCredentialSetting(name.split(".")))
  );
}

let settings: ReadonlyMap<string, ChangeableSetting> | undefined;

function settingsByName(): ReadonlyMap<string, ChangeableSetting> {
  if (settings !== undefined) return settings;
  const namesOn = new Map(
    CHANNELS.map((channel) => [channel, new Set(settingNames(channel))]),
  );
  settings = new Map(
    settingNames()
      .filter((name) => whyNotChanged(name) === undefined)
      .map((name) => {
        const forms = offeredForms(name);
        const taken = settingToChange(name).channels;
        return [
          name,
          {
            name,
            channels: CHANNELS.filter(
              (channel) =>
                taken.includes(channel) &&
                namesOn.get(channel)?.has(name) === true,
            ),
            forms,
            credential: takesOnlyFileReference(name),
            editable: forms.some(
              ({ kind }) => kind !== "block" && kind !== "entries",
            ),
            required: settingRequired(name.split(".")),
            help: SETTING_HELP[name],
          },
        ];
      }),
  );
  return settings;
}

/** Every setting that can be changed on its own, on any channel, in the order
 * of the configuration schema, each block before the settings in it. */
export function changeableSettings(): ChangeableSetting[] {
  return [...settingsByName().values()];
}

/** The {@link changeableSettings} entry at `name`. */
export function changeableSetting(name: string): ChangeableSetting | undefined {
  return settingsByName().get(name);
}
