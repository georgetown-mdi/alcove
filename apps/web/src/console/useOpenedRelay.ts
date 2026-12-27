import { useState } from "react";

import {
  isUneditedRelay,
  openedRelayChange,
  openedRelayDraft,
  removedRelayAccount,
} from "./openedRelayModel";
import { EMPTY_OWN_RELAY_DRAFT } from "./signalingServerModel";

import type { OwnRelayDraft, OwnRelayProblems } from "./signalingServerModel";
import type { DisclosedOwnRelay } from "@alcove/console-job-api/disclosedConfiguration";
import type { JobOpenedRelayEdit } from "@alcove/console-job-api/signalingServer";
import type { OpenedRelayEdit } from "./openedRelayModel";

/** The relays the open webrtc configuration names of its own, and the
 * operator's edit of them. */
export interface OpenedRelay {
  /** The relays as the file has them. */
  file: DisclosedOwnRelay | undefined;
  /** The fields, any edit included. */
  draft: OwnRelayDraft;
  /** The place of each entry with an account to remove, among those. */
  removedAccounts: ReadonlyArray<number>;
  /** Nothing of it can be edited for now. */
  fixed: boolean;
  /** The edit is not what the last save wrote, or not yet saved. */
  edited: boolean;
  /** What a save sends, undefined where there is no edit it can send. */
  toSave: JobOpenedRelayEdit | undefined;
  /** Each field's problems, where the edit holds a value a save cannot
   * send. */
  problems: OwnRelayProblems | undefined;
  onDraft: (change: Partial<OwnRelayDraft>) => void;
  /** Clear the fields. The entries with an account stay. */
  onRemove: () => void;
  onRemoveAccount: (place: number, removed: boolean) => void;
  /** A save wrote `sent`. The edit stays shown until {@link reset}. */
  onSaved: (sent: JobOpenedRelayEdit) => void;
  /** Drop the edit, which the file as the console opened it again replaces. */
  reset: () => void;
}

/** The operator's edit of `file`, the open configuration's own relays, held
 * until the console opens the file again. While `fixed` it takes no edit. */
export function useOpenedRelay(
  file: DisclosedOwnRelay | undefined,
  fixed: boolean,
): OpenedRelay {
  const [edit, setEdit] = useState<OpenedRelayEdit | undefined>(undefined);
  const [written, setWritten] = useState<JobOpenedRelayEdit>({});
  const shown = edit ?? { draft: openedRelayDraft(file), removedAccounts: [] };
  const read = edit === undefined ? undefined : openedRelayChange(file, edit);
  const toWrite = read?.ok === true ? read.change : {};
  const edited =
    read?.ok === false || JSON.stringify(toWrite) !== JSON.stringify(written);

  function change(next: (held: OpenedRelayEdit) => OpenedRelayEdit): void {
    if (fixed) return;
    setEdit((held) => {
      const changed = next(
        held ?? { draft: openedRelayDraft(file), removedAccounts: [] },
      );
      return isUneditedRelay(file, changed) ? undefined : changed;
    });
  }
  function changeDraft(draft: Partial<OwnRelayDraft>): void {
    change((held) => ({ ...held, draft: { ...held.draft, ...draft } }));
  }

  return {
    file,
    draft: shown.draft,
    removedAccounts: shown.removedAccounts.map(({ place }) => place),
    fixed,
    edited,
    toSave: edited && read?.ok === true ? toWrite : undefined,
    problems: read?.ok === false ? read.problems : undefined,
    onDraft: changeDraft,
    onRemove: () => changeDraft(EMPTY_OWN_RELAY_DRAFT),
    onRemoveAccount: (place, removed) =>
      change(({ draft, removedAccounts }) => ({
        draft,
        removedAccounts: removed
          ? [...removedAccounts, removedRelayAccount(file, place)].sort(
              (a, b) => a.place - b.place,
            )
          : removedAccounts.filter((other) => other.place !== place),
      })),
    onSaved: setWritten,
    reset: () => {
      setEdit(undefined);
      setWritten({});
    },
  };
}
