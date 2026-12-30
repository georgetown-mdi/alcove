import type { ConfigShowSetting } from "@alcove/cli-contract";

import type { WorkingFolderExchangeFileName } from "./consoleInvitation.ts";

/** The body of `GET /api/jobs/config/values`: the settings of the working
 * folder's `alcove.yaml`, as `alcove config show` lists them, or that none is
 * there, and which of the two exchange files are in the folder. */
export type WorkingFolderSettingsResponse = {
  filesKept: Array<WorkingFolderExchangeFileName>;
} & (
  { present: false } | { present: true; settings: Array<ConfigShowSetting> }
);
