import {
  inviterServerJobConfig,
  inviterServerJobTransport,
} from "@exchange/inviterServerJob";
import { createServerJobExchangeDriver } from "@psi/jobClient/serverJobExchangeDriver";
import { mintedInvitation } from "@psi/invitation";
import { writeAttachment } from "@psi/jobClient/consoleJobAttachment";

import type {
  JobInputSource,
  ServerJobExchangeTransport,
} from "@psi/jobClient/serverJobExchangeDriver";
import type { ExchangeDriver } from "@psi/exchangeDriver";
import type { InviterRunBasis } from "@psi/invitation";
import type { RunOutputs } from "@psi/runOutputs";
import type { ServerJobRunChoices } from "@exchange/inviterServerJob";
import type { Transport } from "@psi/transportChooser";

/** What an invite run on the console takes beside its invitation. */
export interface ConsoleInviterRunSettings extends ServerJobRunChoices {
  channel: Transport;
  /** Where the console reads this party's input from
   * ({@link JobInputSource}): the console picker's mounted-file reference. A
   * run without one fails. */
  inputSource: JobInputSource | undefined;
  /** Whether the operator opened the working folder's `alcove.yaml` for this
   * exchange. Forwarded to the intent, where true has the run use that file,
   * and the key file beside it or the key store it names, in place. */
  mountedConfigurationOpened?: boolean;
}

/**
 * One attempt at an invite run on the console: the driver POSTs the sealed
 * terms, this party's authored metadata/standardization (when present, so the
 * CLI honors the operator's data-prep edits rather than inferring), the shared
 * secret, and the input source to the job API, then maps the server's event
 * stream onto the lifecycle events. The input source is a REFERENCE to the
 * operator-mounted file, so no content transits the browser.
 */
export function consoleInviterDriver({
  minted,
  channel,
  inputSource,
  csvDelimiter,
  options,
  runDiagnostics,
  receipts,
  mountedConfigurationOpened,
  onJobCreated,
}: ConsoleInviterRunSettings & {
  minted: InviterRunBasis;
  /** Takes the id of the job the console created for this run. */
  onJobCreated: (jobId: string) => void;
}): ExchangeDriver<RunOutputs> {
  if (inputSource === undefined)
    throw new Error("no input source for the server-job exchange");
  if (channel === "browser")
    throw new Error("a browser exchange reached the server-job driver");
  const transport: ServerJobExchangeTransport = inviterServerJobTransport(
    channel,
    mintedInvitation(minted) ?? {},
    mountedConfigurationOpened === true,
  );
  return createServerJobExchangeDriver({
    ...inviterServerJobConfig({
      minted,
      inputSource,
      transport,
      csvDelimiter,
      options,
      runDiagnostics,
      receipts,
      mountedConfigurationOpened,
    }),
    onJobCreated: (jobId) => {
      onJobCreated(jobId);
      // A reload or hard tab close re-attaches to the console's run by this.
      writeAttachment({ jobId, seat: "inviter", channel: transport.channel });
    },
  });
}
