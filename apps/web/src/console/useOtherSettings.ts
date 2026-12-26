import { useEffect, useMemo, useRef, useState } from "react";

import { fetchOtherSettings } from "@psi/jobClient/otherSettingsClient";

import {
  otherSettingGroups,
  otherSettingsToSave,
  withOtherSettingText,
} from "./otherSettingsModel";

import type {
  OtherSettingEdit,
  OtherSettingEdits,
  OtherSettingGroup,
  OtherSettingRow,
} from "./otherSettingsModel";
import type { OpenedChannel } from "@alcove/console-job-api/disclosedConfiguration";
import type { OtherSettingValues } from "@alcove/console-job-api/otherSettings";
import type { OtherSettingsAnswer } from "@psi/jobClient/otherSettingsClient";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/** What the card draws: the groups, or why there are none yet. */
export type OtherSettingsView =
  | { status: "reading" }
  | { status: "unavailable" }
  | { status: "refused"; error: string; detail: string | null }
  | { status: "read"; groups: ReadonlyArray<OtherSettingGroup> };

/** The edits a save sends, and the values it writes for them. */
export interface OtherSettingsSend {
  edits: OtherSettingEdits;
  values: OtherSettingValues;
}

export interface OtherSettings {
  view: OtherSettingsView;
  /** The operator's edits, not yet saved. */
  edits: OtherSettingEdits;
  /** The edits the last save wrote, until the settings are read again. */
  savedEdits: OtherSettingEdits;
  /** What a save sends, undefined where there is no edit to save. */
  toSave: OtherSettingsSend | undefined;
  /** What is wrong with the edits a save cannot send, by setting name. */
  problems: Readonly<Record<string, string>>;
  onText: (row: OtherSettingRow, text: string) => void;
  onEdit: (name: string, edit: OtherSettingEdit | undefined) => void;
  /** A save wrote `sent`. An edit made while it ran is still to be saved. */
  onSaved: (sent: OtherSettingsSend) => void;
  /** Drop every edit. */
  reset: () => void;
}

const NO_EDITS: OtherSettingEdits = {};

function viewOf(
  list: OtherSettingsAnswer | undefined,
  shown: WorkingFolderSettingsAnswer | undefined,
  channel: OpenedChannel | undefined,
): OtherSettingsView {
  if (list?.kind === "unavailable") return { status: "unavailable" };
  if (list === undefined || shown === undefined || channel === undefined)
    return { status: "reading" };
  if (shown.kind === "refused")
    return {
      status: "refused",
      error: shown.error,
      detail: shown.detail,
    };
  if (shown.kind !== "shown") return { status: "unavailable" };
  return {
    status: "read",
    groups: otherSettingGroups(list.settings, shown.settings, channel),
  };
}

/**
 * The settings no card edits of the open configuration on `channel`, and the
 * operator's edits of them. The list of them is read when `active` becomes
 * true and is held; `shown` is the console's last answer of the file's
 * settings.
 */
export function useOtherSettings(
  active: boolean,
  channel: OpenedChannel | undefined,
  shown: WorkingFolderSettingsAnswer | undefined,
): OtherSettings {
  const [list, setList] = useState<OtherSettingsAnswer | undefined>(undefined);
  const listed = list?.kind === "listed";
  useEffect(() => {
    if (!active || listed) return;
    let cancelled = false;
    void fetchOtherSettings().then((answer) => {
      if (!cancelled) setList(answer);
    });
    return () => {
      cancelled = true;
    };
  }, [active, listed]);

  const [edits, setEdits] = useState<OtherSettingEdits>(NO_EDITS);
  const [saved, setSaved] = useState<
    | {
        edits: OtherSettingEdits;
        over: WorkingFolderSettingsAnswer | undefined;
      }
    | undefined
  >(undefined);
  const shownNow = useRef(shown);
  useEffect(() => {
    shownNow.current = shown;
  }, [shown]);

  const view = useMemo(
    () => viewOf(list, shown, channel),
    [list, shown, channel],
  );
  // A refused or failed read of the file drops no edit, so what the last
  // readable one held decides how each is sent.
  const [groups, setGroups] = useState<ReadonlyArray<OtherSettingGroup>>([]);
  if (view.status === "read" && view.groups !== groups) setGroups(view.groups);
  const { values, problems } = useMemo(
    () => otherSettingsToSave(groups, edits),
    [groups, edits],
  );

  return {
    view,
    edits,
    savedEdits:
      saved !== undefined && saved.over === shown ? saved.edits : NO_EDITS,
    toSave: Object.keys(edits).length === 0 ? undefined : { edits, values },
    problems,
    onText: (row, text) =>
      setEdits((held) => withOtherSettingText(held, row, text)),
    onEdit: (name, edit) =>
      setEdits(({ [name]: _held, ...others }) =>
        edit === undefined ? others : { ...others, [name]: edit },
      ),
    onSaved: (sent) => {
      setSaved({ edits: sent.edits, over: shownNow.current });
      setEdits((held) =>
        Object.fromEntries(
          Object.entries(held).filter(
            ([name, edit]) => sent.edits[name] !== edit,
          ),
        ),
      );
    },
    reset: () => {
      setEdits(NO_EDITS);
      setSaved(undefined);
    },
  };
}
