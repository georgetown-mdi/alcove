import { describe, expect, test } from "vitest";

import {
  TERMS_APPLY_APPLIED_NOT_SHOWN_TEXT,
  TERMS_APPLY_APPLIED_TEXT,
  TERMS_APPLY_NOT_APPLIED_TEXT,
  TERMS_PREVIEW_CHECKING_TEXT,
  TERMS_PREVIEW_LEAD,
  TERMS_PREVIEW_NOT_LISTED_TEXT,
  TERMS_SAVE_AND_MAKE_IDLE,
  TERMS_UPDATE_FILE_TERMS_NOTE,
  TERMS_UPDATE_NOT_MADE_TEXT,
  shownTermsPreview,
  termsApplyOffered,
  termsApplyStatusLine,
  termsApplyUpdate,
  termsApplyWarningNotice,
  termsApplyWithheldReason,
  termsPreviewAnnouncement,
  termsPreviewSourceOf,
  termsPreviewStatusLine,
  termsSaveAndMakeAfterSave,
  termsSaveNotSavedLine,
  termsSaveReopens,
  termsUpdateFileLine,
  termsUpdateFileListingAnnouncement,
  termsUpdateFileTermsNote,
  termsUpdateNextStep,
  termsUpdateOffered,
  termsUpdateSourceShown,
  termsUpdateStatusLine,
  termsUpdateWarningNotice,
} from "@console/termsUpdateModel";

import { runWithheldReason } from "@console/mountedConfiguration";

import { keyFileFaultCheck } from "../../utils/configurationCheckFixtures";

import type {
  HeldTermsPreview,
  TermsUpdateIntake,
} from "@console/termsUpdateModel";

import type { MountedConfigurationState } from "@console/mountedConfiguration";

/** A preview's digest, as the console answers it. */
const DIGEST = "c".repeat(64);

// Where the review step offers to make a terms update, and what each answer
// says. The offer is shown only for an opened configuration whose terms the
// steps hold unchanged and whose key file is usable.

/** The file a made update was written to. */
const WRITTEN = {
  name: "terms-update-20261209T183307Z.txt",
  written: true,
} as const;

const OPENED: MountedConfigurationState = {
  status: "opened",
  channel: "sftp",
  carriedThrough: [],
  warnings: [],
};

describe("the offer", () => {
  test("is shown for an opened configuration with unchanged terms", () => {
    expect(termsUpdateOffered(OPENED, { termsEdited: false })).toBe(true);
    expect(
      termsUpdateOffered(
        { ...OPENED, channel: "webrtc", runsInPlace: true },
        { termsEdited: false },
      ),
    ).toBe(true);
  });

  test("is withheld once the steps' terms differ from the file's", () => {
    expect(termsUpdateOffered(OPENED, { termsEdited: true })).toBe(false);
  });

  test("is withheld for a key file the command cannot use", () => {
    for (const fault of ["absent", "invalid", "newer"] as const)
      expect(
        termsUpdateOffered(
          { ...OPENED, check: keyFileFaultCheck(fault) },
          { termsEdited: false },
        ),
      ).toBe(false);
  });

  test("is withheld where no configuration is open", () => {
    for (const state of [
      { status: "unread" },
      { status: "absent" },
      { status: "refused", error: "no" },
    ] as Array<MountedConfigurationState>)
      expect(termsUpdateOffered(state, { termsEdited: false })).toBe(false);
  });

  test("is never shown where the console offers to save the configuration back", () => {
    const states: Array<MountedConfigurationState> = [];
    for (const channel of ["sftp", "filedrop", "webrtc"] as const)
      for (const runsInPlace of [false, true])
        for (const fault of [undefined, "absent", "invalid", "newer"] as const)
          states.push({
            ...OPENED,
            channel,
            ...(runsInPlace ? { runsInPlace: true } : {}),
            ...(fault !== undefined ? { check: keyFileFaultCheck(fault) } : {}),
          });
    const savedBack = states.filter(
      (state) => runWithheldReason(state) !== undefined,
    );
    expect(savedBack.length).toBeGreaterThan(0);
    for (const state of savedBack)
      expect(termsUpdateOffered(state, { termsEdited: false })).toBe(false);
  });
});

describe("the line on whose terms the update states", () => {
  test("is shown where the open could not place all of the file's terms", () => {
    expect(
      termsUpdateFileTermsNote({ ...OPENED, notApplied: ["linkage_keys"] }),
    ).toBe(TERMS_UPDATE_FILE_TERMS_NOTE);
    expect(TERMS_UPDATE_FILE_TERMS_NOTE).toBe(
      "The update uses the terms in alcove.yaml, not those on these steps.",
    );
  });

  test("is not shown where the open placed them all", () => {
    expect(termsUpdateFileTermsNote(OPENED)).toBeUndefined();
    expect(termsUpdateFileTermsNote({ status: "absent" })).toBeUndefined();
  });
});

describe("what each answer says", () => {
  test("a made update shows no line, only the update", () => {
    expect(
      termsUpdateStatusLine({ kind: "made", update: "a.b", file: WRITTEN }),
    ).toBeUndefined();
    expect(
      termsUpdateWarningNotice({ kind: "made", update: "a.b", file: WRITTEN }),
    ).toBeUndefined();
  });

  test("a made update the CLI warned about shows its warning, escaped, beside the update", () => {
    const outcome = {
      kind: "made",
      update: "a.b",
      file: WRITTEN,
      cliWarning:
        "alcove terms update: payload.send is rewritten to match\u0007",
    } as const;
    expect(termsUpdateStatusLine(outcome)).toBeUndefined();
    expect(termsUpdateWarningNotice(outcome)).toBe(
      "The command line warned while making the update. Alcove terms update: " +
        "payload.send is rewritten to match\\x07.",
    );
  });

  test("only a made update shows a warning notice", () => {
    expect(
      termsUpdateWarningNotice({ kind: "refused", cliMessage: "expired" }),
    ).toBeUndefined();
    expect(termsUpdateWarningNotice({ kind: "error" })).toBeUndefined();
  });

  test("a refusal leads with the console's words, shows the CLI's escaped, then the next step", () => {
    expect(
      termsUpdateStatusLine({
        kind: "refused",
        cliMessage: "alcove terms update: the shared secret has expired\u0007",
      }),
    ).toBe(
      "The command line did not make the terms update. Alcove terms update: the " +
        "shared secret has expired\\x07. Fix what it names in alcove.yaml " +
        "or .alcove.key, open alcove.yaml again, then make the update again.",
    );
    expect(termsUpdateStatusLine({ kind: "refused", cliMessage: null })).toBe(
      "The command line did not make the terms update. It gave no reason. " +
        "Fix what it names in alcove.yaml or .alcove.key, open alcove.yaml " +
        "again, then make the update again.",
    );
  });

  test("each request that ran nothing says why", () => {
    for (const kind of [
      "configuration-changed",
      "may-hold-another-file",
      "exchange-running",
      "busy",
      "error",
    ] as const)
      expect(termsUpdateStatusLine({ kind })).toBe(
        TERMS_UPDATE_NOT_MADE_TEXT[kind],
      );
    expect(TERMS_UPDATE_NOT_MADE_TEXT["configuration-changed"]).toMatch(
      /Choose "Go back to editing"/,
    );
    expect(TERMS_UPDATE_NOT_MADE_TEXT["may-hold-another-file"]).toBe(
      "These steps may not show what alcove.yaml holds, so no update was " +
        'made. Choose "Go back to editing" to read it again.',
    );
  });
});

describe("what applying a pasted update says", () => {
  test("an applied update says the terms were written and to review them", () => {
    expect(termsApplyStatusLine({ kind: "applied" })).toBe(
      TERMS_APPLY_APPLIED_TEXT,
    );
  });

  test("an applied update the steps did not take says to open the file again", () => {
    expect(
      termsApplyStatusLine({ kind: "applied", stepsBehindFile: true }),
    ).toBe(TERMS_APPLY_APPLIED_NOT_SHOWN_TEXT);
  });

  test("an apply the CLI warned about shows its warning, escaped, beside the line", () => {
    const outcome = {
      kind: "applied",
      cliWarning: "every run will be refused\u0007",
    } as const;
    expect(termsApplyStatusLine(outcome)).toBe(TERMS_APPLY_APPLIED_TEXT);
    expect(termsApplyWarningNotice(outcome)).toBe(
      "The command line warned while applying the update. Every run will be " +
        "refused\\x07.",
    );
  });

  test("only an apply the CLI warned about shows a warning notice", () => {
    expect(termsApplyWarningNotice({ kind: "applied" })).toBeUndefined();
    expect(
      termsApplyWarningNotice({ kind: "refused", cliMessage: "expired" }),
    ).toBeUndefined();
  });

  test("a refusal shows the CLI's own reason, escaped, after the console's words", () => {
    expect(
      termsApplyStatusLine({
        kind: "refused",
        cliMessage:
          "the terms update was refused by the MAC check. Ask your " +
          "partner to send it again.\u0007",
      }),
    ).toBe(
      "The command line did not apply the terms update. The terms update " +
        "was refused by the MAC check. Ask your partner to send it again.\\x07.",
    );
    expect(termsApplyStatusLine({ kind: "refused", cliMessage: null })).toBe(
      "The command line did not apply the terms update. It gave no reason.",
    );
  });

  test("each request that ran nothing says why", () => {
    for (const kind of [
      "configuration-changed",
      "exchange-running",
      "busy",
      "error",
    ] as const)
      expect(termsApplyStatusLine({ kind })).toBe(
        TERMS_APPLY_NOT_APPLIED_TEXT[kind],
      );
    expect(TERMS_APPLY_NOT_APPLIED_TEXT["exchange-running"]).toMatch(
      /after it ends/,
    );
  });

  test("a list that changed by the apply says the update was checked again and to review the changes", () => {
    const line = termsApplyStatusLine({
      kind: "preview-changed",
      preview: {
        delta: {
          received: undefined,
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        stated: [],
      },
      update: "a.b",
      previewDigest: DIGEST,
    });
    expect(line).toBe(TERMS_APPLY_NOT_APPLIED_TEXT["preview-changed"]);
    expect(line).toMatch(/checked again and not applied/);
    expect(line).toMatch(/Review the changes/);
  });
});

describe("the preview a pasted update shows", () => {
  const PASTED = { kind: "pasted", update: "PASTED" } as const;

  const LISTED: HeldTermsPreview = {
    source: PASTED,
    generation: 2,
    outcome: {
      kind: "preview",
      preview: {
        delta: {
          received: undefined,
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        stated: ["linkage terms: no change"],
      },
      update: "PASTED",
      previewDigest: DIGEST,
    },
  };

  test("is the answer for the pasted text and the open configuration, and offers Apply on the text it checked", () => {
    const shown = shownTermsPreview(LISTED, PASTED, 2);
    expect(shown).toEqual({ status: "done", outcome: LISTED.outcome });
    expect(termsApplyOffered(shown)).toBe(true);
    expect(termsApplyUpdate(shown)).toStrictEqual({
      update: "PASTED",
      previewDigest: DIGEST,
    });
  });

  test.each<[string, TermsUpdateIntake, number]>([
    ["the text was edited", { kind: "pasted", update: "PASTED-EDITED" }, 2],
    ["the configuration was closed or opened again", PASTED, 3],
    [
      "a file was chosen instead",
      { kind: "file", name: "PASTED", choice: 1 },
      2,
    ],
  ])(
    "drops the list and withholds Apply once %s",
    (_name, source, generation) => {
      const shown = shownTermsPreview(LISTED, source, generation);
      expect(shown).toEqual({ status: "checking" });
      expect(termsApplyOffered(shown)).toBe(false);
      expect(termsApplyUpdate(shown)).toBeUndefined();
    },
  );

  test("shows nothing and withholds Apply for an empty field and no file", () => {
    const shown = shownTermsPreview(
      LISTED,
      termsUpdateSourceShown(undefined, "  \n"),
      2,
    );
    expect(shown).toEqual({ status: "empty" });
    expect(termsApplyOffered(shown)).toBe(false);
  });

  test("a refused preview shows the CLI's reason, escaped, and withholds Apply", () => {
    const shown = shownTermsPreview(
      {
        ...LISTED,
        outcome: {
          kind: "refused",
          cliMessage: "refused by the MAC check\u0007",
        },
      },
      PASTED,
      2,
    );
    expect(termsApplyOffered(shown)).toBe(false);
    expect(
      shown.status === "done" ? termsPreviewStatusLine(shown.outcome) : "",
    ).toBe(
      "The command line refused the terms update, so it cannot be applied " +
        "until you fix what it names and check again. " +
        "Refused by the MAC check\\x07.",
    );
  });

  test("each preview that listed nothing says why", () => {
    for (const kind of [
      "configuration-changed",
      "exchange-running",
      "busy",
      "error",
    ] as const)
      expect(termsPreviewStatusLine({ kind })).toBe(
        TERMS_PREVIEW_NOT_LISTED_TEXT[kind],
      );
  });

  test("a file that could not be read says what happened and what to do", () => {
    expect(termsPreviewStatusLine({ kind: "file-unavailable" })).toBe(
      "That file is no longer in the folder that holds alcove.yaml. " +
        "Refresh the list and choose it again.",
    );
    expect(termsPreviewStatusLine({ kind: "file-unreadable" })).toBe(
      "The console cannot read that file. Check its permissions, or paste " +
        "the update instead.",
    );
    expect(termsPreviewStatusLine({ kind: "file-too-large" })).toBe(
      "That file is larger than a terms update can be, so it was not read. " +
        "Choose the file your partner sent, or paste the update instead.",
    );
  });
});

describe("the preview a chosen file shows", () => {
  const FILE_READ = "eyJraW5kIjoidGVybXMtdXBkYXRlIn0.bWFjLXRhZw\n";
  const CHOSEN = { kind: "file", name: "from-partner.txt", choice: 4 } as const;
  const LISTED: HeldTermsPreview = {
    source: CHOSEN,
    generation: 2,
    outcome: {
      kind: "preview",
      preview: {
        delta: {
          received: undefined,
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        stated: ["linkage terms: no change"],
      },
      update: FILE_READ,
      previewDigest: DIGEST,
    },
  };

  test("offers Apply on the text the preview read, not on the file's name", () => {
    const shown = shownTermsPreview(LISTED, CHOSEN, 2);
    expect(termsApplyUpdate(shown)).toStrictEqual({
      update: FILE_READ,
      previewDigest: DIGEST,
    });
  });

  test.each<[string, TermsUpdateIntake | undefined, number]>([
    ["the same name was chosen again", { ...CHOSEN, choice: 5 }, 2],
    ["the list was refreshed", { ...CHOSEN, choice: 6 }, 2],
    ["another file was chosen", { ...CHOSEN, name: "other.txt" }, 2],
    ["the configuration was closed or opened again", CHOSEN, 3],
    ["the text was pasted instead", { kind: "pasted", update: FILE_READ }, 2],
    ["no update is given", undefined, 2],
  ])(
    "withholds Apply once %s, until a new preview is held",
    (_name, source, generation) => {
      const shown = shownTermsPreview(LISTED, source, generation);
      expect(shown.status).not.toBe("done");
      expect(termsApplyOffered(shown)).toBe(false);
      expect(termsApplyUpdate(shown)).toBeUndefined();
    },
  );

  test("asks the console by the file's name alone", () => {
    expect(termsPreviewSourceOf(CHOSEN)).toStrictEqual({
      kind: "file",
      name: "from-partner.txt",
    });
    expect(termsPreviewSourceOf({ kind: "pasted", update: "a.b" })).toEqual({
      kind: "pasted",
      update: "a.b",
    });
  });
});

describe("the update the intake checks", () => {
  test("is the chosen file, else the pasted text where it is not blank", () => {
    expect(
      termsUpdateSourceShown({ name: "update.txt", choice: 1 }, ""),
    ).toEqual({
      kind: "file",
      name: "update.txt",
      choice: 1,
    });
    expect(termsUpdateSourceShown(undefined, " a.b\n")).toEqual({
      kind: "pasted",
      update: " a.b\n",
    });
    expect(termsUpdateSourceShown(undefined, " \n")).toBeUndefined();
  });

  test("the status region says it is checking, then leads the list once it arrives", () => {
    expect(termsPreviewAnnouncement({ status: "empty" })).toBe("");
    expect(termsPreviewAnnouncement({ status: "checking" })).toBe(
      TERMS_PREVIEW_CHECKING_TEXT,
    );
    expect(
      termsPreviewAnnouncement({
        status: "done",
        outcome: {
          kind: "preview",
          preview: {
            delta: {
              received: undefined,
              sent: undefined,
              partnerDeduplicate: undefined,
              otherTerms: [],
            },
            stated: [],
          },
          update: "a.b",
          previewDigest: DIGEST,
        },
      }),
    ).toBe(TERMS_PREVIEW_LEAD);
    expect(
      termsPreviewAnnouncement({
        status: "done",
        outcome: { kind: "refused", cliMessage: null },
      }),
    ).toBe("");
  });

  test("a withheld Apply says why, and an offered one says nothing", () => {
    expect(termsApplyWithheldReason({ status: "empty" })).toMatch(
      /^Choose a file or paste an update first\./,
    );
    expect(termsApplyWithheldReason({ status: "checking" })).toBe(
      "Apply is available once the changes are listed.",
    );
    expect(
      termsApplyWithheldReason({
        status: "done",
        outcome: { kind: "file-too-large" },
      }),
    ).toMatch(/lists its changes/);
    expect(
      termsApplyWithheldReason({
        status: "done",
        outcome: {
          kind: "preview",
          preview: {
            delta: {
              received: undefined,
              sent: undefined,
              partnerDeduplicate: undefined,
              otherTerms: [],
            },
            stated: [],
          },
          update: "a.b",
          previewDigest: DIGEST,
        },
      }),
    ).toBeUndefined();
  });
});

describe("the file chooser's announcements", () => {
  test.each<
    [string, Parameters<typeof termsUpdateFileListingAnnouncement>[0], string]
  >([
    ["loading", "loading", ""],
    [
      "a folder that could not be read",
      { kind: "entries", configured: true, readable: false, entries: [] },
      "Could not read the folder that holds alcove.yaml",
    ],
    [
      "no file in the folder",
      { kind: "entries", configured: true, readable: true, entries: [] },
      "No files in the folder that holds alcove.yaml",
    ],
    [
      "a listing that did not come back",
      { kind: "error" },
      "Could not list the folder that holds alcove.yaml",
    ],
    [
      "one file",
      {
        kind: "entries",
        configured: true,
        readable: true,
        entries: [{ name: "update.txt", kind: "file" }],
      },
      "Listed 1 file in the folder that holds alcove.yaml.",
    ],
  ])("%s", (_name, listing, announced) => {
    expect(termsUpdateFileListingAnnouncement(listing)).toBe(announced);
  });
});

describe("what a made update says about its file", () => {
  test("a written file is named, and the next step names it for alcove terms apply", () => {
    const outcome = { kind: "made", update: "a.b", file: WRITTEN } as const;
    expect(termsUpdateFileLine(outcome)).toEqual({
      message:
        "The update was saved as terms-update-20261209T183307Z.txt in the " +
        "folder that holds alcove.yaml.",
      written: true,
    });
    expect(termsUpdateNextStep(WRITTEN)).toBe(
      "Send terms-update-20261209T183307Z.txt, or all of this text, to " +
        "your partner unchanged. In the console they choose the file in the " +
        "folder that holds alcove.yaml. In the web app they paste the text " +
        "on their exchange's page. Or they apply it on the command line. " +
        "They run the command for their version of Alcove: 'alcove terms " +
        "apply \"@terms-update-20261209T183307Z.txt\"', or 'alcove apply " +
        '"@terms-update-20261209T183307Z.txt"\' on Alcove 0.9.0-beta.1.',
    );
  });

  test("a file not saved keeps the text to copy, points at the command's warning, and names alcove terms apply @<file>", () => {
    const file = { written: false } as const;
    expect(termsUpdateFileLine({ kind: "made", update: "a.b", file })).toEqual({
      message:
        "The update could not be saved to a file. Copy the text below " +
        "instead; the warning under it says why.",
      written: false,
    });
    expect(termsUpdateNextStep(file)).toBe(
      "Send all of this text to your partner, unchanged. In the console " +
        "they paste it on the review step. In the web app they paste it on " +
        "their exchange's page. Or they save it to a file and apply it on " +
        "the command line. They run the command for their version of " +
        "Alcove: 'alcove terms apply \"@<file>\"', or 'alcove apply " +
        '"@<file>"\' on ' +
        "Alcove 0.9.0-beta.1.",
    );
  });

  test("the command's warning about the payload.send it filled is shown beside the update", () => {
    const notice = termsUpdateWarningNotice({
      kind: "made",
      update: "a.b",
      file: WRITTEN,
      cliWarning:
        "alcove terms update: linkage_terms.payload.send in alcove.yaml was not " +
        "set, so it was written with the columns your metadata discloses.",
    });
    expect(notice).toMatch(/^The command line warned while making the update/);
    expect(notice).toContain(
      "linkage_terms.payload.send in alcove.yaml was not set, so it was " +
        "written with the columns your metadata discloses.",
    );
  });

  test("no other answer has a file line", () => {
    expect(termsUpdateFileLine({ kind: "error" })).toBeUndefined();
  });
});

describe("the edited-terms warning's save and make action", () => {
  test("a save written and opened again leads on to the update", () => {
    expect(
      termsSaveAndMakeAfterSave({ status: "saved", handBack: "h" }),
    ).toBeUndefined();
  });

  test("a refused save makes no update and shows the save's reason", () => {
    const save = {
      status: "failed",
      message: "The save was refused.",
      detail: "linkage_terms: unknown field",
    } as const;
    expect(termsSaveAndMakeAfterSave(save)).toEqual({
      status: "not-saved",
      save,
    });
    expect(termsSaveNotSavedLine(save, true)).toBe(
      "The save was refused. Linkage_terms: unknown field.",
    );
    expect(termsSaveReopens(save)).toBe(false);
    expect(termsSaveReopens({ ...save, reopens: true })).toBe(true);
  });

  test("a save written but not opened again makes no update and offers to open it", () => {
    const save = {
      status: "saved",
      handBack: "h",
      reopenRefusal: "alcove.yaml is not a configuration.",
    } as const;
    expect(termsSaveAndMakeAfterSave(save)).toEqual({
      status: "not-saved",
      save,
    });
    for (const savesOwnSettings of [true, false])
      expect(termsSaveNotSavedLine(save, savesOwnSettings)).toBe(
        "Saved your changes to alcove.yaml in your working folder, but the " +
          "console could not open it again. alcove.yaml is not a " +
          "configuration.",
      );
    expect(termsSaveReopens(save)).toBe(true);
  });

  test("a save still running or not begun leaves the action idle", () => {
    for (const save of [{ status: "idle" }, { status: "saving" }] as const)
      expect(termsSaveAndMakeAfterSave(save)).toEqual(TERMS_SAVE_AND_MAKE_IDLE);
  });
});
