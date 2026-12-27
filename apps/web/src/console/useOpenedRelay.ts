import { useState } from "react";

import {
  isUneditedRelay,
  openedRelayChange,
  openedRelayDraft,
  relayEditAfterSave,
} from "./openedRelayModel";
import { EMPTY_OWN_RELAY_DRAFT } from "./signalingServerModel";

import type { OwnRelayDraft, OwnRelayProblems } from "./signalingServerModel";
import type { DisclosedOwnRelay } from "@alcove/console-job-api/disclosedConfiguration";
import type { JobOpenedRelayEdit } from "@alcove/console-job-api/signalingServer";
import type { OpenedRelayEdit } from "./openedRelayModel";

/** The edit a save sends, and the change it writes for it. */
export interface OpenedRelaySend {
  edit: OpenedRelayEdit;
  change: JobOpenedRelayEdit;
}

/** The relays the open webrtc configuration names of its own, and the
 * operator's edit of them. */
export interface OpenedRelay {
  /** The relays as the file has them. */
  file: DisclosedOwnRelay | undefined;
  /** The fields, any edit included. */
  draft: OwnRelayDraft;
  removedAccounts: ReadonlyArray<number>;
  /** Nothing of it can be edited for now. */
  fixed: boolean;
  edited: boolean;
  /** What a save sends, undefined where there is no edit it can send. */
  toSave: OpenedRelaySend | undefined;
  /** Each field's problems, where the edit holds a value a save cannot
   * send. */
  problems: OwnRelayProblems | undefined;
  onDraft: (change: Partial<OwnRelayDraft>) => void;
  /** Clear the fields. The entries with an account stay. */
  onRemove: () => void;
  onRemoveAccount: (place: number, removed: boolean) => void;
  /** A save wrote `sent`. An edit made while it ran is still to be saved. */
  onSaved: (sent: OpenedRelaySend) => void;
  /** Drop the edit. */
  reset: () => void;
}

/** The operator's edit of `file`, the open configuration's own relays, held
 * until a save writes it or the file is read again. While `fixed` it takes no
 * edit. */
export function useOpenedRelay(
  file: DisclosedOwnRelay | undefined,
  fixed: boolean,
): OpenedRelay {
  const [edit, setEdit] = useState<OpenedRelayEdit | undefined>(undefined);
  const shown = edit ?? { draft: openedRelayDraft(file), removedAccounts: [] };
  const read = edit === undefined ? undefined : openedRelayChange(file, edit);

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
    removedAccounts: shown.removedAccounts,
    fixed,
    edited: edit !== undefined,
    toSave:
      edit !== undefined && read?.ok === true
        ? { edit, change: read.change }
        : undefined,
    problems: read?.ok === false ? read.problems : undefined,
    onDraft: changeDraft,
    onRemove: () => changeDraft(EMPTY_OWN_RELAY_DRAFT),
    onRemoveAccount: (place, removed) =>
      change(({ draft, removedAccounts }) => ({
        draft,
        removedAccounts: removed
          ? [...removedAccounts, place].sort((a, b) => a - b)
          : removedAccounts.filter((other) => other !== place),
      })),
    onSaved: (sent) =>
      setEdit((held) =>
        held === undefined || held === sent.edit
          ? undefined
          : relayEditAfterSave(held, sent.edit),
      ),
    reset: () => setEdit(undefined),
  };
}
