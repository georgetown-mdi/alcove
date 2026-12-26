import type { ConfigShowSetting } from "@alcove/cli-contract";

/** The body of `GET /api/jobs/config/values`: the settings of the working
 * folder's `alcove.yaml`, as `alcove config show` lists them, or that none is
 * there. */
export type WorkingFolderSettingsResponse =
  { present: false } | { present: true; settings: Array<ConfigShowSetting> };
