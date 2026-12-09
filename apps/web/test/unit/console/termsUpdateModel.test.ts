import { describe, expect, test } from "vitest";

import {
  TERMS_APPLY_APPLIED_TEXT,
  TERMS_APPLY_NOT_APPLIED_TEXT,
  TERMS_PREVIEW_NOT_LISTED_TEXT,
  TERMS_UPDATE_FILE_TERMS_NOTE,
  TERMS_UPDATE_NOT_MADE_TEXT,
  shownTermsPreview,
  termsApplyOffered,
  termsApplyStatusLine,
  termsPreviewStatusLine,
  termsUpdateFileTermsNote,
  termsUpdateOffered,
  termsUpdateStatusLine,
  termsUpdateWarningNotice,
} from "@console/termsUpdateModel";

import {
  runWithheldReason,
  withNewInvitation,
} from "@console/mountedConfiguration";
import type { HeldTermsPreview } from "@console/termsUpdateModel";

import type { MountedConfigurationState } from "@console/mountedConfiguration";

// Where the review step offers to make a terms update, and what each answer
// says. The offer is shown only for an opened configuration whose terms the
// steps hold unchanged and whose key file is usable.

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
    for (const keyFileFault of ["absent", "invalid", "newer"] as const)
      expect(
        termsUpdateOffered({ ...OPENED, keyFileFault }, { termsEdited: false }),
      ).toBe(false);
  });

  test("is withheld for a new invitation from the file's settings", () => {
    expect(
      termsUpdateOffered(withNewInvitation(OPENED), { termsEdited: false }),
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
        for (const keyFileFault of [
          undefined,
          "absent",
          "invalid",
          "newer",
        ] as const)
          states.push({
            ...OPENED,
            channel,
            ...(runsInPlace ? { runsInPlace: true } : {}),
            ...(keyFileFault !== undefined ? { keyFileFault } : {}),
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
      termsUpdateStatusLine({ kind: "made", update: "a.b" }),
    ).toBeUndefined();
    expect(
      termsUpdateWarningNotice({ kind: "made", update: "a.b" }),
    ).toBeUndefined();
  });

  test("a made update the CLI warned about shows its warning, escaped, beside the update", () => {
    const outcome = {
      kind: "made",
      update: "a.b",
      cliWarning: "alcove update: payload.send is rewritten to match\u0007",
    } as const;
    expect(termsUpdateStatusLine(outcome)).toBeUndefined();
    expect(termsUpdateWarningNotice(outcome)).toBe(
      "The command line warned while making the update. Alcove update: " +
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
        cliMessage: "alcove update: the shared secret has expired\u0007",
      }),
    ).toBe(
      "The command line did not make the terms update. Alcove update: the " +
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
      "exchange-running",
      "busy",
      "error",
    ] as const)
      expect(termsUpdateStatusLine({ kind })).toBe(
        TERMS_UPDATE_NOT_MADE_TEXT[kind],
      );
    expect(TERMS_UPDATE_NOT_MADE_TEXT["configuration-changed"]).toMatch(
      /Open it again/,
    );
  });
});

describe("what applying a pasted update says", () => {
  test("an applied update says the terms were written and to review them", () => {
    expect(termsApplyStatusLine({ kind: "applied" })).toBe(
      TERMS_APPLY_APPLIED_TEXT,
    );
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
});

describe("the preview a pasted update shows", () => {
  const LISTED: HeldTermsPreview = {
    pasted: "PASTED",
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
    },
  };

  test("is the answer for the pasted text and the open configuration, and offers Apply", () => {
    const shown = shownTermsPreview(LISTED, "PASTED", 2);
    expect(shown).toEqual({ status: "done", outcome: LISTED.outcome });
    expect(termsApplyOffered(shown)).toBe(true);
  });

  test.each([
    ["the text was edited", "PASTED-EDITED", 2],
    ["the configuration was closed or opened again", "PASTED", 3],
  ])(
    "drops the list and withholds Apply once %s",
    (_name, text, generation) => {
      const shown = shownTermsPreview(LISTED, text, generation);
      expect(shown).toEqual({ status: "checking" });
      expect(termsApplyOffered(shown)).toBe(false);
    },
  );

  test("shows nothing and withholds Apply for an empty field", () => {
    const shown = shownTermsPreview(LISTED, "  \n", 2);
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
      "PASTED",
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
});
