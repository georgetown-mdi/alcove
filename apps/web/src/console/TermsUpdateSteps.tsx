import {
  termsApplyOffered,
  termsUpdateFileTermsNote,
} from "./termsUpdateModel";
import { TermsUpdateApply } from "./TermsUpdateApply";
import { TermsUpdateOffer } from "./TermsUpdateOffer";

import type { MountedConfigurationState } from "./mountedConfiguration";
import type { TermsUpdate } from "./useTermsUpdate";

/** The review step's two terms updates: the one made from the opened
 * configuration, and the partner's applied to it. */
export function TermsUpdateSteps({
  update,
  configuration,
  writeHeldReason,
  readHeldReason,
  startHeldReason,
  applyHeldReason,
  changeConfiguration,
  onReopen,
}: {
  update: TermsUpdate;
  configuration: MountedConfigurationState;
  /** Why no write may be made until the configuration is opened again. */
  writeHeldReason: string | undefined;
  /** Why none may be made while the file is read for a stopped run. */
  readHeldReason: string | undefined;
  /** Why none may be made while a start is under way. */
  startHeldReason: string | undefined;
  /** Why the partner's update is not applied over the steps as they are, shown
   * once its changes are listed. */
  applyHeldReason: string | undefined;
  /** Runs a change of the configuration, refused during a start. */
  changeConfiguration: (action: () => Promise<void>) => Promise<void>;
  onReopen: () => void;
}) {
  const starting = startHeldReason !== undefined;
  return (
    <>
      <TermsUpdateOffer
        state={update.made}
        held={writeHeldReason !== undefined || readHeldReason !== undefined}
        starting={starting}
        fileTermsNote={termsUpdateFileTermsNote(configuration)}
        onMake={() => void changeConfiguration(update.make)}
        onReopen={onReopen}
      />
      <TermsUpdateApply
        state={update.applied}
        heldReason={
          writeHeldReason ??
          readHeldReason ??
          startHeldReason ??
          (termsApplyOffered(update.preview) ? applyHeldReason : undefined)
        }
        starting={starting}
        writeUnconfirmed={writeHeldReason !== undefined}
        preview={update.preview}
        chosenFile={update.chosenFile}
        onChooseFile={update.chooseFile}
        onRefreshFiles={update.refreshFiles}
        filesListedAgain={update.filesListed}
        pasted={update.pasted}
        onPastedChange={update.changePasted}
        onApply={() => void changeConfiguration(update.apply)}
        onReopen={onReopen}
        onPreviewAgain={update.previewAgain}
      />
    </>
  );
}
