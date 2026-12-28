import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  SETTINGS_SAVED,
  configurationSaveShown,
  configurationSaveState,
  configurationSavedLine,
} from "@console/mountedConfiguration";
import {
  changedOwnSettings,
  openedOwnSettings,
  ownChoiceFields,
  ownSettings,
  ownSettingsHeld,
  ownSettingsSave,
} from "@console/configurationHandBack";
import {
  jobConfigurationSettingsSaveSchema,
  jobConfigurationSettingsSchema,
} from "@alcove/console-job-api/intentSchemas";
import { authoringStateFromDocument } from "@console/loadedConfig";
import { matchingKeyField } from "@psi/matchingKeyModel";
import { ownColumnsField } from "@psi/ownColumnsModel";

import type { DisclosedExchangeDocument } from "@alcove/console-job-api/disclosedConfiguration";
import type { JobConfigurationSettings } from "@alcove/console-job-api/intentSchemas";
import type { LoadedAuthoringState } from "@console/loadedConfig";
import type { OwnSettingsDrafts } from "@console/configurationHandBack";

// The settings save of an opened sftp or filedrop configuration: what the
// steps send, and that a file holding what was sent opens to the steps as the
// operator left them.

const PIN = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

function filedropDocument(
  overrides: Partial<DisclosedExchangeDocument> = {},
): DisclosedExchangeDocument {
  return {
    channel: "filedrop",
    linkageTerms: getDefaultLinkageTerms("County Health"),
    ...overrides,
  };
}

/** The drafts the review step holds for an open of `loaded`, with the two
 * result column choices narrowed to its terms as the screen narrows them. */
function draftsOf(loaded: LoadedAuthoringState): OwnSettingsDrafts {
  if (loaded.channel !== "sftp" && loaded.channel !== "filedrop")
    throw new Error("the fixture is not an sftp or filedrop configuration");
  return {
    channel: loaded.channel,
    connectionTuning: loaded.connectionTuning,
    exchangeFiles: loaded.exchangeFiles,
    csvDelimiter:
      loaded.csvDelimiter.option === "other"
        ? loaded.csvDelimiter.other
        : loaded.csvDelimiter.option,
    includeOwnColumns: ownColumnsField(loaded.ownColumns, loaded.linkageTerms)
      .includeOwnColumns,
    includeMatchingKey: matchingKeyField(
      loaded.matchingKey ? true : undefined,
      loaded.linkageTerms,
    ).includeMatchingKey,
    receipts: loaded.receipts,
    allowedBlankColumns: loaded.allowedBlankColumns,
  };
}

const OPTION_NAMES = [
  "pollIntervalMs",
  "peerTimeoutMs",
  "inactivityTimeoutMs",
  "serverConnectTimeoutMs",
  "maxReconnectAttempts",
  "retainFiles",
  "timestampInFilename",
  "locklessRendezvous",
  "peerId",
  "writeWithoutRenaming",
  "connectionPerPoll",
  "ignoreFilesOlderThanMs",
] as const;

/** The document as the file reads once a save wrote `settings`
 * (docs/EXCHANGE_REFERENCE.md): a value set, null removed. */
function withSettings(
  document: DisclosedExchangeDocument,
  settings: JobConfigurationSettings,
): DisclosedExchangeDocument {
  const next: Record<string, unknown> = { ...document };
  const options: Record<string, unknown> = { ...document.options };
  const signing: Record<string, unknown> = { ...document.signing };
  for (const [name, value] of Object.entries(settings)) {
    const target = (OPTION_NAMES as ReadonlyArray<string>).includes(name)
      ? options
      : name === "signingMode"
        ? signing
        : next;
    const key = name === "signingMode" ? "mode" : name;
    if (value === null) delete target[key];
    else target[key] = value;
  }
  return {
    ...(next as unknown as DisclosedExchangeDocument),
    options,
    ...(Object.keys(signing).length > 0
      ? { signing: signing as unknown as DisclosedExchangeDocument["signing"] }
      : {}),
  };
}

/** Open `document`, apply `edit` to the steps, save, and open the result. */
function saveThenOpen(
  document: DisclosedExchangeDocument,
  edit: (drafts: OwnSettingsDrafts) => OwnSettingsDrafts,
) {
  const opened = authoringStateFromDocument(document);
  const edited = edit(draftsOf(opened));
  const sent = changedOwnSettings(
    openedOwnSettings(opened),
    ownSettings(edited),
  );
  expect(jobConfigurationSettingsSchema.safeParse(sent).success).toBe(true);
  expect(jobConfigurationSettingsSaveSchema.safeParse(sent).success).toBe(true);
  const saved = withSettings(document, sent);
  const reopened = authoringStateFromDocument(saved);
  return { sent, edited, reopened, saved };
}

describe("a saved setting opens as the operator left it", () => {
  test("the check interval and the timeouts", () => {
    const { sent, edited, reopened } = saveThenOpen(
      filedropDocument({ options: { peerTimeoutMs: 120_000 } }),
      (drafts) => ({
        ...drafts,
        connectionTuning: {
          ...drafts.connectionTuning,
          pollInterval: { magnitude: "2", unit: "s" },
          peerTimeout: { magnitude: "10", unit: "m" },
          inactivityTimeout: { magnitude: "90", unit: "s" },
        },
      }),
    );
    expect(sent).toEqual({
      pollIntervalMs: 2000,
      peerTimeoutMs: 600_000,
      inactivityTimeoutMs: 90_000,
    });
    expect(reopened.connectionTuning.pollInterval).toEqual(
      edited.connectionTuning.pollInterval,
    );
    expect(reopened.connectionTuning.peerTimeout).toEqual(
      edited.connectionTuning.peerTimeout,
    );
    expect(reopened.connectionTuning.inactivityTimeout).toEqual(
      edited.connectionTuning.inactivityTimeout,
    );
  });

  test("the retry count, the connect timeout and the session per check", () => {
    const { sent, edited, reopened } = saveThenOpen(
      filedropDocument({
        channel: "sftp",
        options: { maxReconnectAttempts: 3 },
      }),
      (drafts) => ({
        ...drafts,
        connectionTuning: {
          ...drafts.connectionTuning,
          maxReconnectAttempts: "",
          serverConnectTimeout: { magnitude: "30", unit: "s" },
          connectionPerPoll: true,
        },
      }),
    );
    expect(sent).toEqual({
      maxReconnectAttempts: null,
      serverConnectTimeoutMs: 30_000,
      connectionPerPoll: true,
    });
    expect(reopened.connectionTuning).toEqual(edited.connectionTuning);
  });

  test("the file handling and the age past which files are ignored", () => {
    const { sent, edited, reopened } = saveThenOpen(
      filedropDocument(),
      (drafts) => ({
        ...drafts,
        exchangeFiles: {
          ...drafts.exchangeFiles,
          retainFiles: true,
          timestampInFilename: "on",
          locklessRendezvous: "off",
          peerId: "site-a",
          writeWithoutRenaming: true,
        },
        connectionTuning: {
          ...drafts.connectionTuning,
          ignoreFilesOlderThanInfinite: true,
        },
      }),
    );
    expect(sent).toEqual({
      retainFiles: true,
      timestampInFilename: true,
      locklessRendezvous: false,
      peerId: "site-a",
      writeWithoutRenaming: true,
      ignoreFilesOlderThanMs: "infinite",
    });
    expect(reopened.exchangeFiles).toEqual(edited.exchangeFiles);
    expect(reopened.connectionTuning.ignoreFilesOlderThanInfinite).toBe(true);
  });

  test("the receipts, the retention note and the token age limit, keeping the file's pin", () => {
    const { sent, reopened, saved } = saveThenOpen(
      filedropDocument({
        retentionDisposition: "kept a year",
        signing: { mode: "none", partnerFingerprint: PIN },
      }),
      (drafts) => ({
        ...drafts,
        receipts: {
          ...drafts.receipts,
          mode: "certificate",
          retentionDisposition: "  ",
          maxAgeEnabled: true,
          maxAgeDays: 30,
        },
      }),
    );
    // No partner pin is sent: the file keeps the one it states.
    expect(sent).toEqual({
      signingMode: "certificate",
      retentionDisposition: null,
      tokenMaxAgeDays: 30,
    });
    expect(saved.signing?.partnerFingerprint).toBe(PIN);
    expect(reopened.receipts).toEqual({
      mode: "certificate",
      retentionDisposition: "",
      maxAgeEnabled: true,
      maxAgeDays: 30,
    });
  });

  test("the settings schema refuses a partner pin, set or removed", () => {
    for (const partnerFingerprint of [PIN, null]) {
      expect(
        jobConfigurationSettingsSchema.safeParse({ partnerFingerprint })
          .success,
      ).toBe(false);
      expect(
        jobConfigurationSettingsSaveSchema.safeParse({ partnerFingerprint })
          .success,
      ).toBe(false);
    }
  });

  test("the delimiter and the result columns", () => {
    const { sent, reopened } = saveThenOpen(filedropDocument(), (drafts) => ({
      ...drafts,
      csvDelimiter: "|",
      includeOwnColumns: "all",
      includeMatchingKey: true,
    }));
    expect(sent).toEqual({
      csvDelimiter: "|",
      includeOwnColumns: "all",
      includeMatchingKey: true,
    });
    expect(reopened.csvDelimiter.option).toBe("|");
    expect(reopened.ownColumns).toBe("all");
    expect(reopened.matchingKey).toBe(true);
  });
});

describe("the columns that may be blank", () => {
  const marked = filedropDocument({ allowedBlankColumns: ["ssn", "dob"] });

  test("a mark opens ticked, and one added or taken away is what a save sends", () => {
    const { sent, reopened } = saveThenOpen(marked, (drafts) => ({
      ...drafts,
      allowedBlankColumns: ["ssn", "phone, home"],
    }));
    expect(sent).toEqual({ allowedBlankColumns: ["ssn", "phone, home"] });
    expect(reopened.allowedBlankColumns).toEqual(["ssn", "phone, home"]);
  });

  test("the last mark taken away takes the key out of the file", () => {
    const { sent, saved } = saveThenOpen(marked, (drafts) => ({
      ...drafts,
      allowedBlankColumns: undefined,
    }));
    expect(sent).toEqual({ allowedBlankColumns: null });
    expect(saved).not.toHaveProperty("allowedBlankColumns");
  });

  test("the same marks in another order are no change", () => {
    const { sent } = saveThenOpen(marked, (drafts) => ({
      ...drafts,
      allowedBlankColumns: ["dob", "ssn"],
    }));
    expect(sent).toEqual({});
  });
});

describe("the settings a save sends", () => {
  const opened = authoringStateFromDocument(
    filedropDocument({
      options: { peerTimeoutMs: 120_000 },
      includeOwnColumns: "all",
    }),
  );
  const baseline = openedOwnSettings(opened);

  test("an open the operator left alone sends nothing", () => {
    expect(changedOwnSettings(baseline, ownSettings(draftsOf(opened)))).toEqual(
      {},
    );
  });

  test("a changed result column choice is sent, a removal as null", () => {
    const current = ownSettings({
      ...draftsOf(opened),
      includeOwnColumns: undefined,
    });
    expect(changedOwnSettings(baseline, current)).toEqual({
      includeOwnColumns: null,
    });
  });

  test("a certificate receipt sends where its identity is kept, and no other mode does", () => {
    const identityLocation = {
      mount: "secrets" as const,
      subPath: ["signing", "identity.json"],
    };
    const signed = ownSettingsSave(baseline, baseline, undefined, {
      mode: "certificate",
      identityLocation,
    });
    expect(signed).toEqual({ identityLocation });
    expect(jobConfigurationSettingsSaveSchema.safeParse(signed).success).toBe(
      true,
    );
    expect(
      ownSettingsSave(baseline, baseline, undefined, {
        mode: "none",
        identityLocation,
      }),
    ).toEqual({});
    expect(
      ownSettingsSave(baseline, baseline, undefined, {
        mode: "certificate",
        identityLocation: undefined,
      }),
    ).toEqual({});
  });

  test("a webrtc file's settings hold no connection tuning or file handling of the steps", () => {
    const file = filedropDocument({ options: {} });
    const filled = openedOwnSettings(
      authoringStateFromDocument({ ...file, channel: "webrtc" }),
    );
    const drafts = {
      ...draftsOf(authoringStateFromDocument(file)),
      channel: "webrtc" as const,
    };
    expect(ownSettings(drafts)).toEqual(filled);
    expect(
      ownSettings({
        ...drafts,
        exchangeFiles: { ...drafts.exchangeFiles, retainFiles: true },
        connectionTuning: {
          ...drafts.connectionTuning,
          maxReconnectAttempts: "7",
        },
      }),
    ).toEqual(filled);
  });
});

describe("choices the file states under terms that narrow them away", () => {
  const document = filedropDocument({
    linkageTerms: {
      ...getDefaultLinkageTerms("County Health"),
      output: { expectsOutput: false, shareWithPartner: true },
    },
    includeOwnColumns: "all",
    includeMatchingKey: true,
  });

  test("saving another setting sends neither, and leaves both keys in the file", () => {
    const { sent } = saveThenOpen(document, (drafts) => ({
      ...drafts,
      csvDelimiter: "|",
    }));
    expect(sent).toEqual({ csvDelimiter: "|" });
    const written = withSettings(document, sent);
    expect(written.includeOwnColumns).toBe("all");
    expect(written.includeMatchingKey).toBe(true);
  });
});

describe("a save narrows the choices to the terms the file holds after it", () => {
  const actionable = getDefaultLinkageTerms("County Health");
  const countOnly = { ...actionable, algorithm: "psi-c" as const };

  /** What a save sends for the choices the steps hold over `stepsTerms`,
   * against the file `document` opened. */
  function sentBy(
    document: DisclosedExchangeDocument,
    stepsTerms: typeof actionable,
    sendsTerms: boolean,
    choices: { includeOwnColumns: "all"; includeMatchingKey: true },
  ): JobConfigurationSettings {
    const opened = authoringStateFromDocument(document);
    const fields = ownChoiceFields({
      draft: choices,
      sendsTerms,
      stepsTerms,
      fileTerms: opened.linkageTerms,
    });
    return changedOwnSettings(
      openedOwnSettings(opened),
      ownSettings({
        ...draftsOf(opened),
        includeOwnColumns: fields?.includeOwnColumns,
        includeMatchingKey: fields?.includeMatchingKey,
      }),
    );
  }

  const held = filedropDocument({
    includeOwnColumns: "all",
    includeMatchingKey: true,
  });
  const choices = {
    includeOwnColumns: "all",
    includeMatchingKey: true,
  } as const;

  test("a plain save after the steps remove what the file's terms hold keeps both choices", () => {
    expect(sentBy(held, countOnly, false, choices)).toEqual({});
  });

  test("a save that sends the terms drops them with the steps' terms", () => {
    expect(sentBy(held, countOnly, true, choices)).toEqual({
      includeOwnColumns: null,
      includeMatchingKey: null,
    });
  });

  test("a plain save after the steps add what the file's terms do not hold sends no choice", () => {
    const narrowed = filedropDocument({ linkageTerms: countOnly });
    expect(sentBy(narrowed, actionable, false, choices)).toEqual({});
  });

  test("a save that sends the terms sends the choice the steps' terms admit", () => {
    const narrowed = filedropDocument({ linkageTerms: countOnly });
    expect(sentBy(narrowed, actionable, true, choices)).toEqual({
      includeOwnColumns: "all",
      includeMatchingKey: true,
    });
  });
});

describe("what the review step says of a written save", () => {
  const opened = authoringStateFromDocument(
    filedropDocument({ includeOwnColumns: "all" }),
  );
  const baseline = openedOwnSettings(opened);
  const current = ownSettings({
    ...draftsOf(opened),
    csvDelimiter: "|",
    includeOwnColumns: "disclosed",
  });

  const save = configurationSaveState({ kind: "written" }, current);

  test("a save sends the column choices with the rest and claims them saved", () => {
    expect(changedOwnSettings(baseline, current)).toEqual({
      csvDelimiter: "|",
      includeOwnColumns: "disclosed",
    });
    const shown = configurationSaveShown(save, current);
    if (shown.status !== "saved") throw new Error("the save is not shown");
    expect(configurationSavedLine(shown, true)).toBe(SETTINGS_SAVED);
  });

  test("a save is not shown saved once the steps state anything else", () => {
    expect(
      configurationSaveShown(save, { ...current, includeOwnColumns: "all" }),
    ).toEqual({ status: "idle" });
  });
});

test("a saved file that does not open again gives the whole reason", () => {
  const reopenRefusal = `Set metadata[0].type to ${"first_name or ".repeat(30)}ssn.`;
  for (const savesOwnSettings of [true, false])
    expect(
      configurationSavedLine(
        { status: "saved", handBack: "{}", reopenRefusal },
        savesOwnSettings,
      ),
    ).toContain(reopenRefusal);
});

describe("a save waits for a field the steps report as a problem", () => {
  const drafts = draftsOf(authoringStateFromDocument(filedropDocument()));

  test("nothing held for the settings as opened", () => {
    expect(ownSettingsHeld(drafts)).toBe(false);
  });

  test.each([
    [
      "a timeout that is not a number",
      {
        connectionTuning: {
          ...drafts.connectionTuning,
          peerTimeout: { magnitude: "soon", unit: "s" as const },
        },
      },
    ],
    [
      "a retention note with a control character",
      { receipts: { ...drafts.receipts, retentionDisposition: "a\u0007b" } },
    ],
    [
      "a token age limit out of range",
      { receipts: { ...drafts.receipts, maxAgeEnabled: true, maxAgeDays: 0 } },
    ],
  ])("%s", (_name, change) => {
    expect(ownSettingsHeld({ ...drafts, ...change })).toBe(true);
  });
});
