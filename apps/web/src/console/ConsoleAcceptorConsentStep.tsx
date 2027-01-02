import { useState } from "react";

import { Text } from "@mantine/core";

import {
  KEPT_CONFIGURATION_CONSENT,
  KEPT_CONFIGURATION_NAME_NOTE,
  KEPT_CONFIGURATION_NAME_STATED,
  acceptorOfferedControls,
  keptConfigurationOf,
  keptIdentityLine,
} from "@exchange/keptConfigurationReviewModel";
import { APPLIANCE_FILE_ASSURANCE } from "@exchange/fileAssurance";
import { AcceptorConsentStep } from "@exchange/AcceptorConsentStep";
import { ChosenFileDelimiterField } from "@components/CsvDelimiterField";
import { ReviewLine } from "@exchange/KeptConfigurationReview";

import { ServerFilePicker } from "./ServerFilePicker";
import { SharedFolderConfirmation } from "./SharedFolderConfirmation";

import type {
  CsvDelimiterChoice,
  CsvDelimiterResolution,
} from "@components/csvDelimiterChoice";
import type {
  JobRendezvousConfig,
  ProfiledJobInput,
} from "@psi/jobClient/workInputClient";
import type { AcceptorConsentStepProps } from "@exchange/AcceptorConsentStep";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/**
 * The console's consent step: {@link AcceptorConsentStep} with a file picked
 * from the working folder, the shared folder to confirm, and the name a kept
 * `alcove.yaml` states in place of the name field.
 */
export function ConsoleAcceptorConsentStep({
  committedFile,
  onUseFile,
  onFileVoided,
  delimiter,
  onDelimiterChoice,
  keptFileSettings,
  confirmSharedFolder,
  rendezvous,
  foldersMismatch,
  ...step
}: AcceptorConsentStepProps & {
  /** The working-folder file the picker committed. */
  committedFile: ProfiledJobInput | undefined;
  onUseFile: (profile: ProfiledJobInput) => void;
  /** The delimiter moved under the committed file, or the file selected after
   * it cannot be read (`failed`). */
  onFileVoided: (failed: boolean) => void;
  /** Whether the file chosen last could not be used. */
  fileUnread: boolean;
  delimiter: CsvDelimiterResolution;
  onDelimiterChoice: (choice: CsvDelimiterChoice) => void;
  /** The kept file's settings, as `alcove config show` lists them. */
  keptFileSettings: WorkingFolderSettingsAnswer | undefined;
  /** Whether the run is over the shared folder mounted here. */
  confirmSharedFolder: boolean;
  rendezvous: JobRendezvousConfig | undefined;
  foldersMismatch: { title: string; message: string } | undefined;
}) {
  const { invitation } = step;
  const [reading, setReading] = useState(false);
  const identityLine = keptIdentityLine(keptFileSettings);
  return (
    <AcceptorConsentStep
      {...step}
      parsing={reading}
      runNote="This console runs the exchange from your working folder."
      {...(keptConfigurationOf(invitation) !== undefined
        ? { consentLabel: KEPT_CONFIGURATION_CONSENT }
        : {})}
      statedName={
        acceptorOfferedControls(invitation).name ? undefined : (
          <Text size="sm" mt="md">
            {identityLine === undefined ? (
              KEPT_CONFIGURATION_NAME_NOTE
            ) : (
              <>
                {KEPT_CONFIGURATION_NAME_STATED}{" "}
                <ReviewLine line={identityLine} />
              </>
            )}
          </Text>
        )
      }
      fileAssurance={APPLIANCE_FILE_ASSURANCE}
      fileMissingText="A file is needed before the exchange can be set up. Choose one from your folder above."
      intake={
        <ServerFilePicker
          committed={committedFile}
          delimiter={delimiter}
          delimiterControl={(fileChosen) => (
            <ChosenFileDelimiterField
              choice={step.delimiterChoice}
              onChange={onDelimiterChoice}
              fileChosen={fileChosen}
            />
          )}
          onUse={onUseFile}
          onInvalidate={onFileVoided}
          onReading={setReading}
        />
      }
      sharedFolder={
        confirmSharedFolder && (
          <SharedFolderConfirmation
            rendezvous={rendezvous}
            foldersMismatch={foldersMismatch}
          />
        )
      }
    />
  );
}
