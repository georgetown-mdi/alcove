import { receiptsAdvisories } from "@psi/receiptsModel";

import {
  START_OPENED_EXCHANGE_LABEL,
  openedSharedFolderHoldsKeyFolder,
  openedSharedFolderHoldsWorkingFolder,
} from "./mountedConfiguration";
import { OPENED_SHARED_FOLDER_EXPOSURE_NOTICE } from "./filedropRendezvousChoice";
import { SHARED_SIGNING_KEY_TITLE } from "./sharedSigningKeyModel";

import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { MountedConfigurationState } from "./mountedConfiguration";
import type { OtherSettingValues } from "@alcove/console-job-api/otherSettings";
import type { ReceiptsDraft } from "@psi/receiptsModel";
import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";

/** The settings that name an opened filedrop configuration's shared folders. */
const SHARED_FOLDER_SETTINGS = [
  "connection.path",
  "connection.inbound_path",
  "connection.outbound_path",
];

/** Whether `values` changes a shared folder of the opened configuration. */
export function changesSharedFolder(
  values: OtherSettingValues | undefined,
): boolean {
  return (
    values !== undefined &&
    SHARED_FOLDER_SETTINGS.some((name) => Object.hasOwn(values, name))
  );
}

/** One warning, and whether the receipts card, which can be closed, holds it.
 * Two with the same `warning` are the same warning. */
export interface SharedFolderWarning {
  warning: string;
  inReceiptsCard: boolean;
}

/** What the review step warns of about the shared folders an opened filedrop
 * configuration names, `sharedKeys` being the signing keys in them. */
export function openedSharedFolderWarnings(
  configuration: MountedConfigurationState,
  receipts: ReceiptsDraft,
  rendezvous: JobRendezvousConfig | undefined,
  sharedKeys: ReadonlyArray<SharedSigningKey>,
): Array<SharedFolderWarning> {
  return [
    ...(openedSharedFolderHoldsWorkingFolder(configuration)
      ? [
          {
            warning: OPENED_SHARED_FOLDER_EXPOSURE_NOTICE,
            inReceiptsCard: false,
          },
        ]
      : []),
    ...receiptsAdvisories(
      receipts,
      rendezvous,
      openedSharedFolderHoldsKeyFolder(configuration),
    )
      .filter(({ severity }) => severity === "warning")
      .map(({ message }) => ({ warning: message, inReceiptsCard: true })),
    ...sharedKeys.map(({ place }) => ({
      warning: `${SHARED_SIGNING_KEY_TITLE}: ${place}`,
      inReceiptsCard: false,
    })),
  ];
}

/** What a start says where the save it made first changed a shared folder and
 * so brought up a warning the operator has not seen. */
export const NEW_SHARED_FOLDER_WARNING =
  "Nothing has started, because the shared folder you changed brought up a " +
  "new warning on this step: read it, then choose " +
  `${START_OPENED_EXCHANGE_LABEL} again to go ahead.`;
