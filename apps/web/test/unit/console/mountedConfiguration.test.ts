import { describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  CONFIGURATION_ALREADY_SAVED,
  CONFIGURATION_LOAD_SEALED,
  CONFIGURATION_READ_UNAVAILABLE,
  CONFIGURATION_SAVED,
  CONFIGURATION_SAVE_BUSY,
  IN_PLACE_IDENTITY_WRITTEN_NOTICE,
  MOUNTED_CONFIGURATION_UNREAD,
  NO_CONFIGURATION_IN_FOLDER,
  OPENED_EXCHANGE_CONTINUES,
  OPENED_EXCHANGE_RUNS_IN_PLACE,
  OPENED_SIGNALING_SERVER_NOTE,
  RELAY_ENROLLMENT_NOTICE,
  RELAY_OWNER_ENROLLMENT_NOTICE,
  REOPEN_CONFIGURATION_HINT,
  SAVE_OVER_OTHER_FILE_MESSAGE,
  SETTINGS_SAVED_REOPEN_REFUSED,
  USE_FILE_IDENTITY_LABEL,
  carriedThroughNotice,
  columnsNotCoveredNotice,
  configurationNotSavedLine,
  configurationRewritten,
  configurationSaveShown,
  configurationSaveState,
  configurationSaveWarnings,
  configurationSavedLine,
  connectionSettingsHeldNotice,
  consoleOwnedCredentialNotice,
  credentialWarningNotice,
  credentialsToSupply,
  editedTermsWarning,
  fileNotOpenedLine,
  inPlaceSigningIdentityShown,
  inPlaceSigningIdentityWithheldReason,
  inlineCredentialNotice,
  keyFileNotice,
  keysNotSuppliedNotice,
  mountedConfigurationNotices,
  mountedConfigurationOfferable,
  mountedConfigurationRead,
  openedChannel,
  openedRelayTurnUrls,
  openedSftpServer,
  openedSharedFolderHoldsKeyFolder,
  openedSharedFolderHoldsWorkingFolder,
  openedSignalingServer,
  openedWebrtcEndpoint,
  opensInPlace,
  receiptsNamingOpenedIdentity,
  receiptsWithoutOpenedIdentity,
  runWithheldReason,
  runsOpenedConfiguration,
  termsNotAppliedNotice,
  unsuppliedCredentialWithheldReason,
  withConfigurationCheck,
  withPendingCredentials,
  withTermsNotApplied,
} from "@console/mountedConfiguration";
import { SAVE_AND_MAKE_TERMS_UPDATE_LABEL } from "@psi/termsUpdateLabels";
import { editorFromCsv } from "@psi/inviterEditor";
import { editorWithLoadedTerms } from "@console/loadedConfig";

import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";
import { keyFileFaultCheck } from "../../utils/configurationCheckFixtures";

import type {
  DisclosedExchangeDocument,
  InPlaceSigningIdentity,
} from "@alcove/console-job-api/disclosedConfiguration";
import type { JobConfigurationHandBack } from "@alcove/console-job-api/intentSchemas";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { MountedConfigurationState } from "@console/mountedConfiguration";

// The load offer as a value: which of the three states each answer lands in, and
// the copy beside it. Every notice names SETTINGS ONLY, as the file spells them
// -- a setting's value can be a credential, which is why the console's own route
// names rather than sends both lists -- so the sweep below drives a document whose
// every value is distinctive and refuses to find one in any notice.

/** A hand-back a save sends, for the save states below. */
const HAND_BACK: JobConfigurationHandBack = {
  linkageTerms: getDefaultLinkageTerms("County Health"),
  csvDelimiter: "|",
  signing: { mode: "none" },
};

const FINGERPRINT = "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA";

/** What a state with nothing to say beside the control yields. */
const NO_NOTICES = { warnings: [], information: [] };

/** A setting the load names as having no control. */
const NAMED_SETTING = "expected_partner_deduplicate";

function document(
  overrides: Partial<DisclosedExchangeDocument> = {},
): DisclosedExchangeDocument {
  return {
    channel: "sftp",
    server: { host: "sftp.partner.example", hostKeyFingerprint: FINGERPRINT },
    linkageTerms: getDefaultLinkageTerms("County Health"),
    ...overrides,
  };
}

function opened(
  overrides: Partial<DisclosedExchangeDocument> = {},
  carriedThrough: Array<string> = [],
  warnings: Array<string> = [],
): MountedConfigurationAnswer {
  return {
    kind: "opened",
    document: document(overrides),
    carriedThrough,
    warnings,
  };
}

/** An opened sftp configuration run in place whose private key and passphrase
 * files the run cannot read. */
function pendingCredentialsState(): MountedConfigurationState {
  return {
    status: "opened",
    channel: "sftp",
    runsInPlace: true,
    carriedThrough: [],
    warnings: [],
    unreadableCredentials: [
      "connection.server.private_key",
      "connection.server.private_key_passphrase",
    ],
  };
}

describe("each answer lands the control in one state", () => {
  test("a mount holding no configuration is not a fault", () => {
    const read = mountedConfigurationRead({ kind: "absent" });
    expect(read.state).toEqual({ status: "absent" });
    expect(read.loaded).toBeUndefined();
    expect(NO_CONFIGURATION_IN_FOLDER).toMatch(/authored here/);
  });

  test("a read that did not answer leaves the offer standing", () => {
    const read = mountedConfigurationRead({ kind: "unavailable" });
    expect(read.state).toEqual({ status: "unavailable" });
    expect(read.loaded).toBeUndefined();
    expect(CONFIGURATION_READ_UNAVAILABLE).toMatch(/Nothing below has changed/);
  });

  test("a refusal shows the console's own text and fills nothing", () => {
    // A refusal the route raises reaches the operator whole, and no step is
    // filled from a document the console would not open.
    const error =
      "The alcove.yaml in your working folder is not a valid Alcove " +
      "configuration. Fix this setting in the file, then open it again: " +
      "connection.server.port.";
    const read = mountedConfigurationRead({ kind: "refused", error });
    expect(read.state).toEqual({ status: "refused", error });
    expect(read.loaded).toBeUndefined();
  });

  test("an opened configuration reports both lists and the authoring state", () => {
    const read = mountedConfigurationRead(
      opened({}, [NAMED_SETTING], ["connection.server.password"]),
    );
    expect(read.state).toEqual({
      status: "opened",
      channel: "sftp",
      carriedThrough: [NAMED_SETTING],
      warnings: ["connection.server.password"],
      runsInPlace: true,
      sftpServer: {
        host: "sftp.partner.example",
        hostKeyFingerprint: FINGERPRINT,
      },
    });
    expect(openedChannel(read.state)).toBe("sftp");
    expect(openedChannel({ status: "absent" })).toBeUndefined();
    expect(read.loaded?.channel).toBe("sftp");
    expect(read.loaded?.sftpForm?.host).toBe("sftp.partner.example");
  });
});

/** The TURN url a relayed configuration's run relays through. */
const RELAY_TURN_URL = "turns:relay.example.org:443?transport=tcp";

/** A webrtc configuration as the load answers it, naming the TURN urls its
 * run relays through, or none. */
function openedWebrtcFile(
  relayTurnUrls: Array<string>,
  overrides: Partial<DisclosedExchangeDocument> = {},
  carriedThrough: Array<string> = ["connection.server.key"],
): MountedConfigurationAnswer {
  return {
    kind: "opened",
    document: {
      channel: "webrtc",
      signalingServer: "wss://signal.example.org/api/",
      linkageTerms: getDefaultLinkageTerms("County Health"),
      ...(relayTurnUrls.length > 0 ? { relayTurnUrls } : {}),
      ...overrides,
    },
    carriedThrough,
    warnings: [],
  };
}

describe("a webrtc configuration stating a relay", () => {
  function openedWebrtc(
    overrides: Partial<DisclosedExchangeDocument> = {},
  ): MountedConfigurationAnswer {
    return openedWebrtcFile([RELAY_TURN_URL], overrides);
  }

  test("opens to run in place, its relay shown beside its server, and every step seeded", () => {
    const read = mountedConfigurationRead(
      openedWebrtc({ csvDelimiter: "|", retentionDisposition: "Filed." }),
    );
    expect(read.state).toEqual({
      status: "opened",
      channel: "webrtc",
      carriedThrough: ["connection.server.key"],
      warnings: [],
      runsInPlace: true,
      signalingServer: "wss://signal.example.org/api/",
      relayTurnUrls: [RELAY_TURN_URL],
    });
    expect(openedRelayTurnUrls(read.state)).toEqual([RELAY_TURN_URL]);
    expect(read.loaded?.channel).toBe("webrtc");
    expect(read.loaded?.sftpForm).toBeUndefined();
    expect(read.loaded?.csvDelimiter.option).toBe("|");
    expect(read.loaded?.receipts.retentionDisposition).toBe("Filed.");
  });

  test("withholds no run for its relay", () => {
    const { state } = mountedConfigurationRead(openedWebrtc());
    expect(runWithheldReason(state)).toBeUndefined();
    expect(runsOpenedConfiguration(state)).toBe(true);
  });

  test("a channel the console conducts withholds nothing", () => {
    expect(runWithheldReason(mountedConfigurationRead(opened()).state)).toBe(
      undefined,
    );
    expect(
      runWithheldReason(
        mountedConfigurationRead(opened({ channel: "filedrop" })).state,
      ),
    ).toBeUndefined();
    expect(runWithheldReason({ status: "unread" })).toBeUndefined();
    expect(
      runWithheldReason({ status: "refused", error: "no" }),
    ).toBeUndefined();
  });

  test("its notices are those of any run here", () => {
    const { state } = mountedConfigurationRead(openedWebrtc());
    expect(mountedConfigurationNotices(state, {})).toEqual({
      warnings: [],
      information: [carriedThroughNotice(["connection.server.key"])],
    });
  });

  test("one naming a relay registrar adds the enrollment step before its run", () => {
    const answer = openedWebrtc();
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    const { state } = mountedConfigurationRead({
      ...answer,
      relayRegistrarNamed: true,
    });
    expect(state).toMatchObject({ relayEnrollment: true, runsInPlace: true });
    expect(mountedConfigurationNotices(state, {})).toEqual({
      warnings: [RELAY_ENROLLMENT_NOTICE],
      information: [carriedThroughNotice(["connection.server.key"])],
    });
    expect(RELAY_ENROLLMENT_NOTICE).toMatch(/^If this exchange is not yet/);
    expect(RELAY_ENROLLMENT_NOTICE).toContain("alcove invite or alcove accept");
    expect(RELAY_ENROLLMENT_NOTICE).toContain("alcove relay enroll");
    expect(RELAY_ENROLLMENT_NOTICE).toMatch(
      /standard input when there is no terminal/,
    );
  });

  test("one with own relay entries and no registrar says the relay's owner registers the key", () => {
    const { state } = mountedConfigurationRead(
      openedWebrtc({ relayCredentialMinted: true }),
    );
    expect(state).toMatchObject({ relayCredentialMinted: true });
    const notices = mountedConfigurationNotices(state, {}).warnings;
    expect(notices).toContain(RELAY_OWNER_ENROLLMENT_NOTICE);
    expect(notices).not.toContain(RELAY_ENROLLMENT_NOTICE);
    expect(RELAY_OWNER_ENROLLMENT_NOTICE).toContain("relay's owner");
  });

  test("one with both a registrar and own relay entries says to enroll with the registrar", () => {
    const answer = openedWebrtc({ relayCredentialMinted: true });
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    const { state } = mountedConfigurationRead({
      ...answer,
      relayRegistrarNamed: true,
    });
    const notices = mountedConfigurationNotices(state, {}).warnings;
    expect(notices).toContain(RELAY_ENROLLMENT_NOTICE);
    expect(notices).not.toContain(RELAY_OWNER_ENROLLMENT_NOTICE);
  });

  test("one naming no relay registrar adds nothing about it", () => {
    const { state } = mountedConfigurationRead(openedWebrtc());
    expect(state).not.toHaveProperty("relayEnrollment");
    expect(mountedConfigurationNotices(state, {}).warnings).toEqual([]);
  });

  test("only a save that wrote and changed the file rewrote it", () => {
    expect(configurationRewritten({ kind: "written" })).toBe(true);
    expect(
      configurationRewritten({
        kind: "written",
        reopenRefusal: "Not valid.",
      }),
    ).toBe(true);
    expect(configurationRewritten({ kind: "written", unchanged: true })).toBe(
      false,
    );
    expect(
      configurationRewritten({ kind: "refused", error: "Change them." }),
    ).toBe(false);
    expect(
      configurationRewritten({
        kind: "refused",
        error: "Open it again.",
        changedSinceOpened: true,
      }),
    ).toBe(false);
    expect(configurationRewritten({ kind: "busy" })).toBe(false);
    expect(configurationRewritten({ kind: "unavailable" })).toBe(false);
  });

  test("a save leaves the state its answer names", () => {
    expect(configurationSaveState({ kind: "written" }, HAND_BACK)).toEqual({
      status: "saved",
      handBack: JSON.stringify(HAND_BACK),
    });
    expect(
      configurationSaveState(
        { kind: "refused", error: "Change them." },
        HAND_BACK,
      ),
    ).toEqual({ status: "failed", message: "Change them." });
    expect(
      configurationSaveState({ kind: "written", unchanged: true }, HAND_BACK),
    ).toEqual({
      status: "saved",
      handBack: JSON.stringify(HAND_BACK),
      unchanged: true,
    });
    expect(
      configurationSaveState(
        { kind: "refused", error: "Open it again.", changedSinceOpened: true },
        HAND_BACK,
      ),
    ).toEqual({ status: "failed", message: "Open it again.", reopens: true });
    expect(configurationSaveState({ kind: "busy" }, HAND_BACK)).toEqual({
      status: "failed",
      message: CONFIGURATION_SAVE_BUSY,
    });
    expect(
      configurationSaveState(
        {
          kind: "refused",
          error: "Your changes were not saved to alcove.yaml.",
          detail: "peer_id takes no slash",
        },
        HAND_BACK,
      ),
    ).toEqual({
      status: "failed",
      message: "Your changes were not saved to alcove.yaml.",
      detail: "peer_id takes no slash",
    });
  });

  test("a written save keeps its warnings, each shown as one escaped sentence", () => {
    const warnings = ["the identity file is\u001b[31m outside this folder"];
    expect(
      configurationSaveState({ kind: "written", warnings }, HAND_BACK),
    ).toMatchObject({ status: "saved", warnings });
    const [shown] = configurationSaveWarnings(warnings);
    expect(shown).toMatch(/^The identity file is.* outside this folder\.$/);
    expect(shown).not.toContain("\u001b");
    expect(configurationSaveWarnings(undefined)).toEqual([]);
  });

  test("a save that was not made is one line, the reason after the message", () => {
    expect(
      configurationNotSavedLine({
        message: "Your changes were not saved to alcove.yaml.",
        detail: "connection.options.peer_id takes no slash",
      }),
    ).toBe(
      "Your changes were not saved to alcove.yaml. " +
        "Connection.options.peer_id takes no slash.",
    );
  });

  test("a written save is shown while the steps hold what it sent", () => {
    const saved = configurationSaveState({ kind: "written" }, HAND_BACK);
    expect(configurationSaveShown(saved, { ...HAND_BACK })).toEqual(saved);
  });

  test("a written save is not shown once the steps hold anything else", () => {
    const saved = configurationSaveState({ kind: "written" }, HAND_BACK);
    expect(
      configurationSaveShown(saved, { ...HAND_BACK, csvDelimiter: ";" }),
    ).toEqual({ status: "idle" });
    expect(configurationSaveShown(saved, undefined)).toEqual({
      status: "idle",
    });
    const failed = configurationSaveState({ kind: "busy" }, HAND_BACK);
    expect(
      configurationSaveShown(failed, { ...HAND_BACK, csvDelimiter: ";" }),
    ).toEqual(failed);
  });

  test("a settings save written but not opened again is saved, with the refusal's own reason", () => {
    const reason =
      "The alcove.yaml in your working folder is not an Alcove exchange " +
      "configuration. Check the file, then open it again.";
    const saved = configurationSaveState(
      { kind: "written", reopenRefusal: reason },
      HAND_BACK,
    );
    expect(saved).toEqual({
      status: "saved",
      handBack: JSON.stringify(HAND_BACK),
      reopenRefusal: reason,
    });
    if (saved.status !== "saved") throw new Error("the save is not saved");
    expect(configurationSavedLine(saved, true)).toBe(
      `${SETTINGS_SAVED_REOPEN_REFUSED} ${reason}`,
    );
    expect(configurationSavedLine(saved, true)).not.toContain("did not save");
  });

  test("a webrtc save written but not opened again is saved, with the refusal's own reason", () => {
    const reason = "The alcove.yaml in your working folder is not readable.";
    const saved = configurationSaveState(
      { kind: "written", reopenRefusal: reason },
      HAND_BACK,
    );
    if (saved.status !== "saved") throw new Error("the save is not saved");
    expect(configurationSavedLine(saved, false)).toBe(
      `${SETTINGS_SAVED_REOPEN_REFUSED} ${reason}`,
    );
  });

  test("a start's refused read after its save shows the refusal escaped", () => {
    expect(fileNotOpenedLine({ kind: "refused", error: "a\u202eb" })).toBe(
      "The console could not open alcove.yaml again. a\\u202eb",
    );
  });

  test("a file that did not open names the control on the screen that shows it", () => {
    const label = "Review updated terms";
    expect(fileNotOpenedLine({ kind: "absent" }, label)).toBe(
      "The console could not open alcove.yaml again. There is no alcove.yaml " +
        'in your working folder. Put it back, then choose "Review updated ' +
        'terms" again.',
    );
    expect(fileNotOpenedLine({ kind: "unavailable" }, label)).toBe(
      "The console could not open alcove.yaml again, because it could not " +
        'read your working folder. Choose "Review updated terms" to try again.',
    );
  });

  test("the saved message names no copy of the file", () => {
    expect(CONFIGURATION_SAVED).not.toContain(".previous");
    expect(CONFIGURATION_SAVED).toContain("Run it with Alcove");
    expect(CONFIGURATION_ALREADY_SAVED).toContain("nothing was written");
  });

  test("its connection settings are not on the cards, with a sentence naming where they are", () => {
    const notice = connectionSettingsHeldNotice(
      mountedConfigurationRead(openedWebrtc()).state,
    );
    expect(notice).toContain("WebRTC connection");
    expect(notice).toMatch(/as your file states it/);
    expect(notice).toMatch(/open Other settings in alcove\.yaml below/);
  });

  test("a channel the console conducts holds no connection setting", () => {
    expect(
      connectionSettingsHeldNotice(mountedConfigurationRead(opened()).state),
    ).toBeUndefined();
    expect(
      connectionSettingsHeldNotice(
        mountedConfigurationRead(opened({ channel: "filedrop" })).state,
      ),
    ).toBeUndefined();
    expect(connectionSettingsHeldNotice({ status: "unread" })).toBeUndefined();
  });

  test("what the input file cannot supply is still named after it", () => {
    const { state } = mountedConfigurationRead(openedWebrtc());
    const { warnings, information } = mountedConfigurationNotices(
      withTermsNotApplied(state, ["metadata"], ["metadata"]),
    );
    expect(warnings).toEqual([]);
    expect(information).toHaveLength(3);
    expect(information[0]).toContain("connection.server.key");
    expect(information[1]).toContain("metadata");
  });
});

describe("the notices name the settings and say what happens to them", () => {
  test("the settings with no control are all named, and nothing said of the run", () => {
    expect(carriedThroughNotice([NAMED_SETTING])).toBe(
      "Kept unchanged, with no control here: expected_partner_deduplicate.",
    );
    expect(carriedThroughNotice(["connection.server.key", NAMED_SETTING])).toBe(
      "Kept unchanged, with no control here: connection.server.key, " +
        "expected_partner_deduplicate.",
    );
  });

  test("the terms settings no step edits are named beside the load's own", () => {
    const terms = getDefaultLinkageTerms("County Health");
    const { state } = mountedConfigurationRead(
      opened(
        {
          linkageTerms: {
            ...terms,
            payload: { receive: [{ name: "program_code" }] },
          },
        },
        [NAMED_SETTING],
      ),
    );
    expect(mountedConfigurationNotices(state).information[0]).toBe(
      "Kept unchanged, with no control here: expected_partner_deduplicate, " +
        "linkage_terms.payload.receive.",
    );
  });

  test("no held setting draws no notice", () => {
    expect(carriedThroughNotice([])).toBeUndefined();
  });

  test("one credential file in the working folder is named, with where to keep it instead", () => {
    const notice = credentialWarningNotice(["connection.server.password"]);
    expect(notice).toContain("connection.server.password is in your working");
    expect(notice).toMatch(/The run still uses it\./);
    expect(notice).toMatch(/read-only as the console's secrets folder/);
  });

  test("several credential files are all named", () => {
    const notice = credentialWarningNotice([
      "connection.server.private_key",
      "connection.server.private_key_passphrase",
    ]);
    expect(notice).toContain("connection.server.private_key,");
    expect(notice).toContain(
      "connection.server.private_key_passphrase are in your working folder",
    );
    expect(notice).toMatch(/The run still uses them\./);
  });

  test("no credential field draws no notice", () => {
    expect(credentialWarningNotice([])).toBeUndefined();
    expect(inlineCredentialNotice([])).toBeUndefined();
    expect(consoleOwnedCredentialNotice([])).toBeUndefined();
  });

  test("a credential written in alcove.yaml is named, with where to keep it instead", () => {
    const notice = inlineCredentialNotice(["connection.server.password"]);
    expect(notice).toContain("in connection.server.password");
    expect(notice).toContain("alcove.yaml is in your working folder");
    expect(notice).toMatch(/The run still uses it\./);
    expect(notice).toMatch(/read-only as the console's secrets folder/);
  });

  test("on Windows, a credential kept in the working folder names the setting for a folder of its own", () => {
    const { warnings } = mountedConfigurationNotices(
      {
        status: "opened",
        channel: "sftp",
        carriedThrough: [],
        warnings: ["connection.server.password"],
        inlineCredentials: ["connection.server.private_key"],
      },
      undefined,
      true,
    );
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).toContain(
        "a folder of its own, start the console again with JOB_SECRETS_DIR " +
          "set to that folder, and choose the file there with Edit " +
          "connection on the review step.",
      );
      expect(warning).not.toMatch(/mount|docker|container/i);
    }
  });

  test("a credential naming one of the console's own files warns what the run sends, and how to fix the line", () => {
    const notice = consoleOwnedCredentialNotice(["connection.server.password"]);
    expect(notice).toBe(
      "In connection.server.password, this configuration names a file the " +
        "console wrote, such as your signing key or the exchange's key " +
        "file. The run sends that file's contents to the SFTP server as your " +
        "credential. Choose Edit connection on the review step, or edit that " +
        "line in alcove.yaml, to name the file holding your own SFTP " +
        "credential.",
    );
  });

  test.each([
    credentialWarningNotice(["connection.server.password"]),
    inlineCredentialNotice(["connection.server.password"]),
    consoleOwnedCredentialNotice(["connection.server.password"]),
  ])("sends the operator to Edit connection: %s", (notice) => {
    expect(notice).toContain("Edit connection on the review step");
  });

  test("a pending passphrase leaves only the primary credential to ask for", () => {
    const state = pendingCredentialsState();
    const edited = withPendingCredentials(state, {
      source: undefined,
      passphrase: { kind: "path", ref: "@/secrets/phrase.txt" },
    });
    expect(credentialsToSupply(edited)).toEqual([
      "connection.server.private_key",
    ]);
  });

  test.each([
    ["no pending edit", undefined],
    [
      "an edit naming no credential",
      { source: undefined, passphrase: { kind: "raw", value: "" } as const },
    ],
  ])("%s leaves every unreadable credential to ask for", (_label, edit) => {
    expect(
      credentialsToSupply(
        withPendingCredentials(pendingCredentialsState(), edit),
      ),
    ).toEqual([
      "connection.server.private_key",
      "connection.server.private_key_passphrase",
    ]);
  });

  test("a pending primary credential leaves nothing to ask for", () => {
    const edited = withPendingCredentials(pendingCredentialsState(), {
      source: { kind: "path", ref: "@/secrets/id_key" },
      passphrase: undefined,
    });
    expect(edited).not.toHaveProperty("unreadableCredentials");
    expect(unsuppliedCredentialWithheldReason(edited)).toBeUndefined();
  });

  test("the credential notices are warnings, the console-owned one first", () => {
    const { warnings } = mountedConfigurationNotices({
      status: "opened",
      channel: "sftp",
      carriedThrough: [],
      warnings: ["connection.server.private_key_passphrase"],
      inlineCredentials: ["connection.server.private_key"],
      consoleOwnedCredentials: ["connection.server.password"],
    });
    expect(warnings).toEqual([
      consoleOwnedCredentialNotice(["connection.server.password"]),
      credentialWarningNotice(["connection.server.private_key_passphrase"]),
      inlineCredentialNotice(["connection.server.private_key"]),
    ]);
  });

  test("the credential to supply is a warning, the held settings information", () => {
    const read = mountedConfigurationRead(
      opened({}, [NAMED_SETTING], ["connection.server.password"]),
    );
    const { warnings, information } = mountedConfigurationNotices(read.state);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("connection.server.password");
    expect(information).toHaveLength(1);
    expect(information[0]).toContain(NAMED_SETTING);
  });

  test("a shared-folder file opens to run in place with no notice of its own", () => {
    const read = mountedConfigurationRead(opened({ channel: "filedrop" }));
    expect(read.state).toMatchObject({
      status: "opened",
      channel: "filedrop",
      runsInPlace: true,
    });
    expect(mountedConfigurationNotices(read.state)).toEqual({
      warnings: [],
      information: [],
    });
  });

  test("a setting the input file cannot supply is named, not dropped", () => {
    expect(termsNotAppliedNotice(["metadata", "standardization"])).toBe(
      "Your input file cannot supply what this configuration states under " +
        "metadata, standardization. The run uses alcove.yaml as it is " +
        "unless you change a setting on the steps below.",
    );
    expect(termsNotAppliedNotice([])).toBeUndefined();
  });

  test("the matching keys the input cannot supply are named, with what a run does", () => {
    expect(keysNotSuppliedNotice(["SSN"])).toBe(
      "This matching key in alcove.yaml needs columns your input file does " +
        "not supply: SSN. Running alcove.yaml as it is stops before it " +
        "connects to your partner. Choose an input file whose columns supply " +
        "every key, or agree on new terms with your partner.",
    );
    expect(keysNotSuppliedNotice(["SSN", "Name\u202e"])).toContain(
      "These matching keys in alcove.yaml need columns your input file does " +
        "not supply: SSN, Name\\u202e.",
    );
    expect(keysNotSuppliedNotice([])).toBeUndefined();

    const read = mountedConfigurationRead(opened());
    const named = withTermsNotApplied(read.state, [], [], ["SSN"]);
    expect(mountedConfigurationNotices(named)).toEqual({
      warnings: [keysNotSuppliedNotice(["SSN"])],
      information: [],
    });
    expect(mountedConfigurationNotices(withTermsNotApplied(named, []))).toEqual(
      NO_NOTICES,
    );
  });

  test.each([
    { columns: ["ssn", "email"], missing: [] },
    { columns: ["ssn", "notes"], missing: ["EMAIL"] },
  ])(
    "a key over a field the metadata lists no column for is judged on $columns",
    ({ columns, missing }) => {
      const csv = {
        fileName: "clients.csv",
        sizeBytes: 64,
        rawRows: [Object.fromEntries(columns.map((name) => [name, "x"]))],
        columns,
        rowCount: 1,
      };
      const linkageTerms = {
        ...getDefaultLinkageTerms("County Health"),
        linkageFields: [
          { name: "ssn", type: "ssn" as const },
          { name: "email", type: "email_address" as const },
        ],
        linkageKeys: [
          { name: "SSN", elements: [{ field: "ssn" }] },
          { name: "EMAIL", elements: [{ field: "email" }] },
        ],
      };

      const { keysNotSupplied } = editorWithLoadedTerms(
        editorFromCsv("County Health", csv),
        csv,
        {
          linkageTerms,
          metadata: [
            { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
          ],
        },
      );

      expect(keysNotSupplied).toEqual(missing);
    },
  );

  test("each group keeps its own order", () => {
    const answer = opened(
      { channel: "sftp" },
      [NAMED_SETTING],
      ["connection.server.password"],
    );
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    const read = mountedConfigurationRead({
      ...answer,
      consoleOwnedCredentials: ["connection.server.private_key"],
    });
    const { warnings, information } = mountedConfigurationNotices(
      withTermsNotApplied(read.state, ["metadata"]),
    );
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("connection.server.private_key");
    expect(warnings[1]).toContain("connection.server.password");
    expect(information).toHaveLength(2);
    expect(information[0]).toContain(NAMED_SETTING);
    expect(information[1]).toContain("metadata");
  });

  test("a load that opened nothing takes no added notice", () => {
    expect(withTermsNotApplied({ status: "absent" }, ["metadata"])).toEqual({
      status: "absent",
    });
  });

  test("a file that supplies everything clears what an earlier one could not", () => {
    // The notice is about the file the terms reached last, so the next file
    // supplying the whole document leaves nothing named.
    const read = mountedConfigurationRead(opened());
    const named = withTermsNotApplied(read.state, ["metadata"]);
    const cleared = withTermsNotApplied(named, []);
    expect(mountedConfigurationNotices(named).information).toHaveLength(1);
    expect(mountedConfigurationNotices(cleared)).toEqual(NO_NOTICES);
  });

  test("a state that opened nothing renders no notice", () => {
    expect(mountedConfigurationNotices({ status: "absent" })).toEqual(
      NO_NOTICES,
    );
    expect(mountedConfigurationNotices({ status: "unread" })).toEqual(
      NO_NOTICES,
    );
    expect(
      mountedConfigurationNotices({ status: "refused", error: "no" }),
    ).toEqual(NO_NOTICES);
  });
});

describe("no value of the document reaches a notice", () => {
  test("names only, over a document whose every value is distinctive", () => {
    const secret = "correct-horse-battery-staple";
    const read = mountedConfigurationRead(
      opened(
        {
          server: {
            host: `host-${secret}`,
            username: `user-${secret}`,
            hostKeyFingerprint: FINGERPRINT,
          },
          csvDelimiter: "|",
          retentionDisposition: `note-${secret}`,
          signing: { mode: "certificate", partnerFingerprint: FINGERPRINT },
        },
        [NAMED_SETTING],
        ["connection.server.password"],
      ),
    );
    const named = withTermsNotApplied(read.state, ["metadata"], ["metadata"]);
    const { warnings, information } = mountedConfigurationNotices(named);
    for (const notice of [...warnings, ...information]) {
      expect(notice).not.toContain(secret);
      expect(notice).not.toContain(FINGERPRINT);
    }
  });
});

describe("the offer stands only while the steps it fills are editable", () => {
  test("an unread offer is made, and withheld once an invitation is minted", () => {
    expect(
      mountedConfigurationOfferable(MOUNTED_CONFIGURATION_UNREAD, false),
    ).toBe(true);
    expect(
      mountedConfigurationOfferable(MOUNTED_CONFIGURATION_UNREAD, true),
    ).toBe(false);
    expect(CONFIGURATION_LOAD_SEALED).toContain("Start a new exchange");
  });

  test("a read that did not answer can be retried, an open one cannot be reopened", () => {
    expect(
      mountedConfigurationOfferable({ status: "unavailable" }, false),
    ).toBe(true);
    expect(
      mountedConfigurationOfferable(
        { status: "refused", error: "not a configuration" },
        false,
      ),
    ).toBe(true);
    expect(
      mountedConfigurationOfferable(
        mountedConfigurationRead(opened()).state,
        false,
      ),
    ).toBe(false);
  });
});

// A document stating `metadata` states the whole column set, so a column this
// party's file has and that set does not name is held back. The notice says the
// file holds more than the configuration states -- the opposite direction from
// the one beside it -- and names the setting only.
describe("columns the configuration does not state", () => {
  test("the notice names the setting and what happens to the columns", () => {
    const notice = columnsNotCoveredNotice(["metadata"]);
    expect(notice).toContain("metadata");
    expect(notice).toMatch(/keep those columns back/);
    expect(columnsNotCoveredNotice([])).toBeUndefined();
  });

  test("it stands beside what the file could not supply, after it", () => {
    const read = mountedConfigurationRead(opened());
    const notices = mountedConfigurationNotices(
      withTermsNotApplied(read.state, ["standardization"], ["metadata"]),
    ).information;
    expect(notices).toHaveLength(2);
    expect(notices[0]).toContain("standardization");
    expect(notices[1]).toContain("does not state under metadata");
  });
});

describe("a webrtc configuration stating no relay settings", () => {
  const { state, loaded } = mountedConfigurationRead(openedWebrtcFile([]));

  test("opens to run in place", () => {
    expect(state).toEqual({
      status: "opened",
      channel: "webrtc",
      carriedThrough: ["connection.server.key"],
      warnings: [],
      runsInPlace: true,
      signalingServer: "wss://signal.example.org/api/",
    });
    expect(loaded?.channel).toBe("webrtc");
    expect(opensInPlace(state)).toBe(true);
    expect(openedSignalingServer(state)).toBe("wss://signal.example.org/api/");
    expect(runsOpenedConfiguration(state)).toBe(true);
    expect(runWithheldReason(state)).toBeUndefined();
    expect(openedRelayTurnUrls(state)).toEqual([]);
  });

  test("an sftp configuration runs in place over the server it names, with its own connection cards", () => {
    const sftp = mountedConfigurationRead(opened()).state;
    expect(opensInPlace(sftp)).toBe(true);
    expect(openedSignalingServer(sftp)).toBeUndefined();
    expect(openedSftpServer(sftp)).toEqual({
      host: "sftp.partner.example",
      hostKeyFingerprint: FINGERPRINT,
    });
    expect(openedSftpServer(state)).toBeUndefined();
    expect(connectionSettingsHeldNotice(sftp)).toBeUndefined();
  });

  test("a filedrop configuration runs in place", () => {
    const filedrop = mountedConfigurationRead(
      opened({ channel: "filedrop", server: undefined }),
    ).state;
    expect(opensInPlace(filedrop)).toBe(true);
    expect(openedSftpServer(filedrop)).toBeUndefined();
    expect(openedSharedFolderHoldsWorkingFolder(filedrop)).toBe(false);
    expect(openedSharedFolderHoldsKeyFolder(filedrop)).toBe(false);
  });

  test("a filedrop configuration whose shared folder holds the working folder says so to the review step", () => {
    const answer = opened({ channel: "filedrop", server: undefined });
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    const filedrop = mountedConfigurationRead({
      ...answer,
      sharedFolderHoldsWorkingFolder: true,
    }).state;
    expect(openedSharedFolderHoldsWorkingFolder(filedrop)).toBe(true);
    expect(openedSharedFolderHoldsWorkingFolder(state)).toBe(false);
  });

  test("a filedrop configuration whose shared folder holds the signing key's folder says so to the receipts card", () => {
    const answer = opened({ channel: "filedrop", server: undefined });
    if (answer.kind !== "opened") throw new Error("expected an opened answer");
    const filedrop = mountedConfigurationRead({
      ...answer,
      sharedFolderHoldsKeyFolder: true,
    }).state;
    expect(openedSharedFolderHoldsKeyFolder(filedrop)).toBe(true);
    expect(openedSharedFolderHoldsWorkingFolder(filedrop)).toBe(false);
  });

  test("one stating a relay shows its coordination server and its relay", () => {
    const relayed = mountedConfigurationRead(
      openedWebrtcFile([RELAY_TURN_URL]),
    ).state;
    expect(openedSignalingServer(relayed)).toBe(
      "wss://signal.example.org/api/",
    );
    expect(openedRelayTurnUrls(relayed)).toEqual([RELAY_TURN_URL]);
  });

  test("its connection settings are held from the file, as the run uses them", () => {
    const notice = connectionSettingsHeldNotice(state);
    expect(notice).toContain("WebRTC connection");
    expect(notice).toMatch(/The run uses .* as your file states it/);
  });

  test("the invitation of its run names the server the file names", () => {
    expect(openedWebrtcEndpoint("wss://signal.example.org/api/")).toEqual({
      channel: "webrtc",
      host: "signal.example.org",
      path: "/api/",
    });
    expect(openedWebrtcEndpoint("ws://[::1]:9000/")).toEqual({
      channel: "webrtc",
      host: "::1",
      port: 9000,
      path: "/",
    });
    expect(openedWebrtcEndpoint("wss://Peer.Example.org/")?.host).toBe(
      "peer.example.org",
    );
    expect(openedWebrtcEndpoint("wss://bad host/")).toBeUndefined();
    expect(openedWebrtcEndpoint("https://signal.example.org/")).toBeUndefined();
    expect(openedWebrtcEndpoint(undefined)).toBeUndefined();
  });

  test("names no channel notice", () => {
    expect(mountedConfigurationNotices(state, {})).toEqual({
      warnings: [],
      information: [carriedThroughNotice(["connection.server.key"])],
    });
  });

  test("the review step says the run saves any change first, then runs it", () => {
    expect(OPENED_EXCHANGE_RUNS_IN_PLACE).toMatch(/saves any change/);
    expect(OPENED_EXCHANGE_RUNS_IN_PLACE).toMatch(
      /keeping the file's comments/,
    );
    expect(OPENED_EXCHANGE_RUNS_IN_PLACE).toMatch(/as alcove exchange does/);
    for (const text of [
      OPENED_EXCHANGE_RUNS_IN_PLACE,
      OPENED_EXCHANGE_CONTINUES,
    ])
      expect(text).toMatch(
        /No new invitation is made: your partner runs their side of this exchange too\.$/,
      );
    expect(OPENED_SIGNALING_SERVER_NOTE).toMatch(/^From your alcove\.yaml/);
    expect(OPENED_SIGNALING_SERVER_NOTE).toContain(
      "edit connection.invitation_relay in alcove.yaml",
    );
    expect(OPENED_SIGNALING_SERVER_NOTE).not.toContain("connection.turn");
  });

  test("an edit of its terms says starting saves them, and how to keep or change them", () => {
    const warning = editedTermsWarning(state, {
      termsEdited: true,
      continuesOpenedExchange: true,
    });
    expect(warning?.message).toContain(
      "Starting the exchange saves these terms",
    );
    expect(warning?.message).toContain("undo the change before you start");
    expect(warning?.message).toContain(
      `To change them, choose ${SAVE_AND_MAKE_TERMS_UPDATE_LABEL}, then send the update to your partner.`,
    );
    expect(warning?.savesAndMakesUpdate).toBe(true);
    expect(warning?.message).not.toMatch(/close the configuration/);
    expect(warning?.message).not.toMatch(/alcove terms update/);
  });

  test("an edit over a file the steps hold in part says to open it again, not to undo the change", () => {
    const warning = editedTermsWarning(
      withTermsNotApplied(state, ["metadata"]),
      { termsEdited: true, continuesOpenedExchange: true },
    );
    expect(warning?.message).toContain(
      "To keep the terms your partner holds, close the configuration and open it again before you start.",
    );
    expect(warning?.message).toMatch(
      /^This page would save terms that differ from the ones your partner holds\. /,
    );
    expect(warning?.message).not.toMatch(/undo the change|You changed/);
  });
});

describe("the identity a signed run in place signs with", () => {
  const picked = { mount: "secrets" as const, subPath: ["keys", "id.json"] };

  function inPlaceWith(
    inPlaceSigningIdentity?: InPlaceSigningIdentity,
    relayTurnUrls: Array<string> = [],
  ) {
    return mountedConfigurationRead({
      ...openedWebrtcFile(relayTurnUrls),
      ...(inPlaceSigningIdentity !== undefined
        ? { inPlaceSigningIdentity }
        : {}),
    }).state;
  }

  const signed = { mode: "certificate" as const, identityLocation: undefined };

  /** The identity of a file naming `identityFile`, outside the secrets mount and
   * not the default. */
  const naming = (identityFile: string): InPlaceSigningIdentity => ({
    identityFile,
    consoleLocation: { mount: "configuration", identityFile },
  });

  test("a file naming none has the console's written into it, and runs", () => {
    const state = inPlaceWith();
    expect(inPlaceSigningIdentityShown(state, signed)).toEqual({
      kind: "written",
    });
    expect(inPlaceSigningIdentityWithheldReason(state, signed)).toBeUndefined();
    expect(IN_PLACE_IDENTITY_WRITTEN_NOTICE).toContain(
      "writes the key in use here into it as signing.identity_file",
    );
  });

  test("a file naming the identity the card holds runs as it is", () => {
    const folder = inPlaceWith({
      identityFile: "/data/.alcove-signing-identity.json",
      consoleLocation: { mount: "folder" },
    });
    expect(inPlaceSigningIdentityShown(folder, signed)).toEqual({
      kind: "console",
    });
    expect(
      inPlaceSigningIdentityWithheldReason(folder, signed),
    ).toBeUndefined();
    const secrets = inPlaceWith({
      identityFile: "/secrets/keys/id.json",
      consoleLocation: picked,
    });
    expect(
      inPlaceSigningIdentityShown(secrets, {
        mode: "certificate",
        identityLocation: { mount: "secrets", subPath: ["keys", "id.json"] },
      }),
    ).toEqual({ kind: "console" });
  });

  test("a file naming another identity shows its path and withholds the run", () => {
    const other = inPlaceWith(naming("keys/id.json"));
    expect(inPlaceSigningIdentityShown(other, signed)).toEqual({
      kind: "file",
      ...naming("keys/id.json"),
    });
    const reason = inPlaceSigningIdentityWithheldReason(other, signed);
    expect(reason).toContain("other than the one in use here");
    expect(reason).toContain(`Choose ${USE_FILE_IDENTITY_LABEL}`);
    expect(reason).toContain("turn the signed receipt off");
    expect(reason).toContain("saves that change to alcove.yaml");
    expect(reason).toContain("command line");
    expect(
      inPlaceSigningIdentityWithheldReason(other, {
        mode: "certificate",
        identityLocation: {
          mount: "configuration",
          identityFile: "keys/earlier.json",
        },
      }),
    ).toBe(reason);
  });

  test("a file stating a relay runs in place, its identity judged as any other", () => {
    const relay = inPlaceWith(naming("/home/operator/id.json"), [
      RELAY_TURN_URL,
    ]);
    expect(inPlaceSigningIdentityShown(relay, signed)).toEqual({
      kind: "file",
      ...naming("/home/operator/id.json"),
    });
  });

  test("a file naming a console identity the card does not hold says where to choose it", () => {
    const folder = inPlaceWith({
      identityFile: "/data/.alcove-signing-identity.json",
      consoleLocation: { mount: "folder" },
    });
    const elsewhere = {
      mode: "certificate" as const,
      identityLocation: picked,
    };
    expect(inPlaceSigningIdentityShown(folder, elsewhere)).toMatchObject({
      kind: "file",
      consoleLocation: { mount: "folder" },
    });
    expect(inPlaceSigningIdentityWithheldReason(folder, elsewhere)).toContain(
      `Choose ${USE_FILE_IDENTITY_LABEL}`,
    );
    const secrets = inPlaceWith({
      identityFile: "/secrets/keys/id.json",
      consoleLocation: picked,
    });
    expect(inPlaceSigningIdentityShown(secrets, signed)?.kind).toBe("file");
  });

  test.each([
    ["the default", { mount: "folder" as const }, undefined],
    [
      "a key anywhere else",
      { mount: "configuration" as const, identityFile: "/named.json" },
      { mount: "configuration" as const, identityFile: "/named.json" },
    ],
    ["a key in the secrets folder", picked, picked],
  ])(
    "opening a file that names %s starts it signed with that key, until it is closed",
    (_name, consoleLocation, held) => {
      const state = inPlaceWith({
        identityFile: "/named.json",
        consoleLocation,
      });
      const receipts = receiptsNamingOpenedIdentity(
        {
          ...RECEIPTS_DEFAULT,
          mode: "certificate",
          ownFingerprint: "F".repeat(43),
          boundIdentity: "Harbor Clinic",
          identityLocation: { mount: "secrets", subPath: ["earlier.json"] },
        },
        state,
      );
      expect(receipts.identityLocation).toEqual(held);
      expect(receipts.ownFingerprint).toBeUndefined();
      expect(inPlaceSigningIdentityShown(state, receipts)).toEqual({
        kind: "console",
      });
      expect(
        inPlaceSigningIdentityWithheldReason(state, receipts),
      ).toBeUndefined();
      expect(
        receiptsWithoutOpenedIdentity(receipts, state).identityLocation,
      ).toBeUndefined();
    },
  );

  test("opening a file that names no key leaves a picked key", () => {
    const receipts = {
      ...RECEIPTS_DEFAULT,
      mode: "certificate" as const,
      identityLocation: picked,
    };
    const state = inPlaceWith();
    expect(receiptsNamingOpenedIdentity(receipts, state)).toBe(receipts);
    expect(receiptsWithoutOpenedIdentity(receipts, state)).toBe(receipts);
  });

  test("opening the file again once it names no key drops the one it named", () => {
    const named = receiptsNamingOpenedIdentity(
      { ...RECEIPTS_DEFAULT, mode: "certificate" },
      inPlaceWith(naming("keys/id.json")),
    );
    expect(named.identityLocation).toBeDefined();
    expect(
      receiptsNamingOpenedIdentity(named, inPlaceWith()).identityLocation,
    ).toBeUndefined();
  });

  test("an unsigned run, or a file not run in place, is not withheld", () => {
    const other = naming("/home/operator/id.json");
    expect(
      inPlaceSigningIdentityShown(inPlaceWith(other), {
        mode: "none",
        identityLocation: undefined,
      }),
    ).toBeUndefined();
    expect(
      inPlaceSigningIdentityWithheldReason(
        mountedConfigurationRead(opened()).state,
        signed,
      ),
    ).toBeUndefined();
  });
});

describe("the terms of an opened configuration changed here", () => {
  const conducted = mountedConfigurationRead(
    opened({ channel: "filedrop", server: undefined }),
  ).state;

  test("a run of the opened configuration names the edit, that the start saves it, and the review step's update", () => {
    const warning = editedTermsWarning(conducted, {
      termsEdited: true,
      continuesOpenedExchange: true,
    });
    expect(warning?.message).toMatch(/differ from the ones your partner holds/);
    expect(warning?.message).toMatch(
      /Starting the exchange saves these terms to alcove\.yaml/,
    );
    expect(warning?.message).not.toMatch(/This run is refused/);
    expect(warning?.message).toContain(
      `To change them, choose ${SAVE_AND_MAKE_TERMS_UPDATE_LABEL}, then send the update to your partner.`,
    );
    expect(warning?.savesAndMakesUpdate).toBe(true);
    expect(warning?.message).not.toMatch(/alcove terms update/);
  });

  test("a run of an opened sftp configuration says the start saves the edited terms", () => {
    const warning = editedTermsWarning(
      mountedConfigurationRead(opened()).state,
      { termsEdited: true, continuesOpenedExchange: true },
    );
    expect(warning?.message).toMatch(
      /Starting the exchange saves these terms to alcove\.yaml/,
    );
    expect(warning?.message).not.toMatch(/This run is refused/);
  });

  test("a key file the update cannot use offers no save and update", () => {
    const warning = editedTermsWarning(
      withConfigurationCheck(conducted, keyFileFaultCheck("absent")),
      { termsEdited: true, continuesOpenedExchange: true },
    );
    expect(warning?.savesAndMakesUpdate).toBe(false);
    expect(warning?.message).toMatch(/Starting the exchange saves these terms/);
    expect(warning?.message).not.toContain(SAVE_AND_MAKE_TERMS_UPDATE_LABEL);
  });

  test("unchanged terms raise nothing", () => {
    expect(
      editedTermsWarning(conducted, {
        termsEdited: false,
        continuesOpenedExchange: true,
      }),
    ).toBeUndefined();
  });

  test("a run that does not continue the opened exchange raises nothing", () => {
    expect(
      editedTermsWarning(conducted, {
        termsEdited: true,
        continuesOpenedExchange: false,
      }),
    ).toBeUndefined();
  });

  test("nothing open raises nothing", () => {
    expect(
      editedTermsWarning(MOUNTED_CONFIGURATION_UNREAD, {
        termsEdited: true,
        continuesOpenedExchange: true,
      }),
    ).toBeUndefined();
  });
});

describe("an opened configuration whose key file would refuse its run", () => {
  function openedWithoutKeyFile(
    fault: "absent" | "invalid" | "newer" = "absent",
    channel: DisclosedExchangeDocument["channel"] = "filedrop",
  ) {
    return withConfigurationCheck(
      mountedConfigurationRead(opened({ channel })).state,
      keyFileFaultCheck(fault),
    );
  }

  test.each(["filedrop", "webrtc", "sftp"] as const)(
    "a %s one withholds the run and says how to go on",
    (channel) => {
      for (const fault of ["absent", "invalid"] as const) {
        const state = openedWithoutKeyFile(fault, channel);
        const notice = keyFileNotice(state);
        expect(notice?.message).toContain("open the configuration again");
        expect(notice?.message).toContain(
          "if the key file is somewhere else, run the configuration with " +
            "Alcove on the command line there",
        );
        expect(notice?.message).toMatch(
          /make a new invitation for your partner to accept: choose "Close this configuration", then "Create invitation" on the Review & create step\. It uses the settings in your alcove\.yaml\.$/,
        );
        expect(notice?.message).not.toContain("alcove invite");
        expect(notice?.message).toContain(
          fault === "absent"
            ? "Put that key file, not an older copy, back beside alcove.yaml"
            : "repair it if its contents are damaged. Do not put an older " +
                "copy in its place.",
        );
        if (fault === "invalid")
          expect(notice?.message).toContain(
            "If you cannot repair it, move .alcove.key out of your folder",
          );
        expect(runWithheldReason(state)).toBe(
          "The console cannot run this configuration without a usable " +
            ".alcove.key beside it. " +
            (fault === "absent"
              ? "Put that key file, not an older copy, back beside " +
                "alcove.yaml and open the configuration again"
              : "Check that it is a regular file with read permission, and " +
                "repair it if its contents are damaged. Do not put an older " +
                "copy in its place. Then open the configuration again") +
            ", or save your changes to alcove.yaml.",
        );
      }
    },
  );

  test("one a newer Alcove wrote is told only to update Alcove", () => {
    for (const channel of ["filedrop", "webrtc"] as const) {
      const state = openedWithoutKeyFile("newer", channel);
      expect(keyFileNotice(state)).toEqual({
        title:
          "The .alcove.key in your folder was written by a newer version of " +
          "Alcove",
        message: "Update Alcove, then open the configuration again.",
      });
    }
    expect(runWithheldReason(openedWithoutKeyFile("newer", "webrtc"))).toBe(
      "The .alcove.key in your folder was written by a newer version of " +
        "Alcove. Update Alcove, then open the configuration again.",
    );
  });

  test("a usable key file names nothing", () => {
    const state = mountedConfigurationRead(opened()).state;
    expect(keyFileNotice(state)).toBeUndefined();
    expect(runsOpenedConfiguration(state)).toBe(true);
    expect(runsOpenedConfiguration(MOUNTED_CONFIGURATION_UNREAD)).toBe(false);
  });
});

test.each([
  ["the line beside Go back to editing", REOPEN_CONFIGURATION_HINT],
  ["a save the page refuses", SAVE_OVER_OTHER_FILE_MESSAGE],
])("%s says that unsaved changes on the steps are lost", (_where, text) => {
  expect(text).toContain("Changes on the steps that are not saved are lost.");
});
