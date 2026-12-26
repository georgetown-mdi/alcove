import { runsInPlace } from "@alcove/console-job-api/intentSchemas";

import type { ConfigShowOutput } from "@alcove/cli-contract";
import type { JobCreateIntent } from "@alcove/console-job-api/intentSchemas";

/** What a mint over a kept `alcove.yaml` needs to know of that file. */
export interface KeptConfigurationFacts {
  channel: JobCreateIntent["channel"];
  locklessRendezvous: boolean;
  /** Whether the file names a `key_store`, which holds the secret in place of
   * a key file. */
  namesKeyStore: boolean;
}

/** The facts `output`, the line `alcove config show --json` printed, lists, or
 * undefined where it lists no channel this console runs. */
export function keptConfigurationFactsOf({
  settings,
}: ConfigShowOutput): KeptConfigurationFacts | undefined {
  const valueOf = (key: string) =>
    settings.find((setting) => setting.key === key)?.value;
  const channel = valueOf("connection.channel");
  if (typeof channel !== "string" || !runsInPlace(channel)) return undefined;
  return {
    channel,
    locklessRendezvous:
      valueOf("connection.options.lockless_rendezvous") === true,
    namesKeyStore: settings.some(
      ({ key, source }) => source === "file" && key.startsWith("key_store."),
    ),
  };
}
