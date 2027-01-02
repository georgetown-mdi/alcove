import { describe, expect, test } from "vitest";

import { setColumnDisclosure } from "@psi/metadataEditing";

import {
  CONSOLE_ACCEPTOR_SCREEN_INITIAL,
  consoleAcceptorScreenReducer,
} from "@console/consoleAcceptorScreenModel";
import {
  WEB_ACCEPTOR_SCREEN_INITIAL,
  acceptorSampleInUse,
  launchedDefaultRelayOn,
  webAcceptorScreenReducer,
} from "@web/webAcceptorScreenModel";
import {
  acceptorColumnsEditorState,
  acceptorDisclosedColumns,
  acceptorLaunchPayload,
} from "@exchange/acceptorColumnsModel";
import { acceptOffersAllowedRelays } from "@exchange/acceptorScreenModel";
import { acceptorServerJobConfig } from "@console/consoleAcceptorRun";
import { allowedRelaysCoveredKinds } from "@console/acceptRelayModel";
import { restorablePosition } from "@exchange/stepRestore";
import { samplePartnerFile } from "@exchange/sampleData";

import type {
  ConsoleAcceptorScreenAction,
  ConsoleAcceptorScreenState,
} from "@console/consoleAcceptorScreenModel";
import type {
  WebAcceptorScreenAction,
  WebAcceptorScreenState,
} from "@web/webAcceptorScreenModel";
import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AcceptorAcquiredCsv } from "@exchange/acceptorColumnsModel";
import type { AlertContent } from "@components/csvIntake";
import type { ConnectionSettingsText } from "@recurring/managedConnectionSettingsModel";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { RelayLocator } from "@alcove/connection-settings/connection";
import type { RelayUrls } from "@psi/transport/ownRelaySetting";
import type { SigningKeyHandle } from "@alcove/signing/signingIdentity";

// Headers chosen from inferMetadata's exact-match alias table, as the acceptor
// columns model's own fixture is: three linkage types and one unrecognized
// column, which the seed lists as not sent.
const csv: AcceptorAcquiredCsv = {
  fileName: "members.csv",
  sizeBytes: 2048,
  columns: ["first_name", "last_name", "dob", "program_code"],
  rawRows: [
    {
      first_name: "Ann",
      last_name: "Lee",
      dob: "01/02/1990",
      program_code: "A",
    },
  ],
  rowCount: 1,
};

const PROFILE: ProfiledJobInput = {
  name: csv.fileName,
  sizeBytes: csv.sizeBytes,
  modifiedAt: 1_700_000_000_000,
  rowCount: csv.rowCount,
  columns: csv.columns,
  sanitizedColumnPositions: [],
  columnSamples: new Map(),
  dateInputFormats: new Map(),
};

/** The partner's terms, asking for the two name keys the fixture's file
 * supports. Only the columns model reads them, to derive the standardization the
 * disclosure tests edit. */
const linkageTerms: LinkageTerms = {
  version: "1.0.0",
  identity: "Dana Okafor",
  date: "2026-01-15",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "first_name", type: "first_name" },
    { name: "last_name", type: "last_name" },
  ],
  linkageKeys: [
    {
      name: "first name + last name",
      elements: [{ field: "first_name" }, { field: "last_name" }],
    },
  ],
  payload: { send: [{ name: "program_code" }], receive: [] },
};

/** An invitation over those terms. The reducer holds it without reading
 * into it. */
const invitation: AcceptableInvitation = {
  source: "reviewed",
  terms: {
    linkageTerms,
    expires: "2026-07-08T19:32:00.000Z",
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  },
  endpoint: { channel: "webrtc", host: "127.0.0.1", port: 3000, path: "/api/" },
  invitationReference: "00000000-0000-4000-8000-000000000001",
};

const ALERT: AlertContent = { title: "Refused", message: "Pick another file." };

/** The state the consent gate has admitted a browser-parsed file into: the
 * committed name and cardinality, the acquired CSV, and the seeded columns --
 * the state every launch transition starts on. */
function accepted(
  ...actions: Array<WebAcceptorScreenAction>
): WebAcceptorScreenState {
  const start = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
    type: "file-accepted",
    name: "Sam Rivera",
    deduplicate: false,
    csvDelimiter: undefined,
    positions: [],
    file: new File(["first_name\nAnn\n"], csv.fileName, { type: "text/csv" }),
    acquired: csv,
  });
  return actions.reduce(webAcceptorScreenReducer, start);
}

/** What the acceptor's current column edits would send to the partner: the same
 * derivation the columns step's verdict and the launch payload both read. */
function disclosedBy(state: WebAcceptorScreenState): Array<string> {
  if (state.columnsState === undefined || state.acquired === undefined)
    throw new Error("the fixture acquired no file");
  return acceptorDisclosedColumns(
    acceptorColumnsEditorState(
      state.columnsState,
      linkageTerms,
      state.acquired.rawRows,
    ).metadata,
  );
}

describe("the step the work column shows", () => {
  test("a step move records the sub-section it lands on", () => {
    const state = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "step-shown",
      step: "columns",
      columnsSection: "cleaning",
    });
    expect(state.step).toBe("columns");
    expect(state.columnsSection).toBe("cleaning");
  });

  test("leaving the columns step returns the sub-section to the confirm surface", () => {
    const cleaning = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "step-shown",
      step: "columns",
      columnsSection: "cleaning",
    });
    const state = webAcceptorScreenReducer(cleaning, {
      type: "step-shown",
      step: "consent",
      columnsSection: "columns",
    });
    expect(state.step).toBe("consent");
    expect(state.columnsSection).toBe("columns");
  });
});

describe("the invitation the console reviews", () => {
  test("a refused decode names what the operator can do", () => {
    const state = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "decode-refused",
      refusal: { kind: "noToken" },
    });
    expect(state.decode).toEqual({
      status: "error",
      refusal: { kind: "noToken" },
    });
  });

  test("the rendezvous mount arrives with the terms it decides runnability for", () => {
    const state = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "invitation-decoded",
        invitation,
        rendezvous: { configured: true, folderName: "alcove" },
      },
    );
    expect(state.decode.status).toBe("ready");
    expect(state.rendezvous?.configured).toBe(true);
  });
});

/** `state` with `program_code` marked to send, through the columns step's own
 * disclosure edit. */
function withProgramCodeSent(
  state: WebAcceptorScreenState,
): WebAcceptorScreenState {
  if (state.columnsState === undefined)
    throw new Error("the fixture acquired no file");
  return webAcceptorScreenReducer(state, {
    type: "metadata-changed",
    metadata: setColumnDisclosure(
      state.columnsState.metadata,
      "program_code",
      "payload",
    ).metadata,
  });
}

describe("what the acceptor discloses", () => {
  test("a settled read seeds an unrecognized column as listed but not sent", () => {
    const state = accepted();
    expect(state.acquired).toBe(csv);
    expect(state.committedName).toBe("Sam Rivera");
    expect(
      state.columnsState?.metadata.find(
        (column) => column.name === "program_code",
      )?.role,
    ).toBe("ignored");
    expect(disclosedBy(state)).not.toContain("program_code");
  });

  test("the seed sends no column, the id column included, whatever the decoded invitation's algorithm", () => {
    const withId: AcceptorAcquiredCsv = {
      ...csv,
      columns: ["id", ...csv.columns],
      rawRows: csv.rawRows.map((row) => ({ id: "1", ...row })),
    };
    const seededUnder = (algorithm: LinkageTerms["algorithm"]) => {
      const decoded = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
        type: "invitation-decoded",
        invitation: {
          ...invitation,
          terms: {
            ...invitation.terms,
            linkageTerms: { ...linkageTerms, algorithm },
          },
        },
      });
      const read = webAcceptorScreenReducer(decoded, {
        type: "file-accepted",
        name: "Sam Rivera",
        deduplicate: false,
        csvDelimiter: undefined,
        positions: [],
        file: new File(["id\n1\n"], withId.fileName, { type: "text/csv" }),
        acquired: withId,
      });
      const reset = webAcceptorScreenReducer(read, { type: "columns-reset" });
      return [read, reset].map((state) =>
        acceptorDisclosedColumns(state.columnsState?.metadata ?? []),
      );
    };
    expect(seededUnder("psi")).toEqual([[], []]);
    expect(seededUnder("psi-c")).toEqual([[], []]);
  });

  test("a disclosure edit is written to the metadata the launch reads", () => {
    const state = withProgramCodeSent(accepted());
    expect(disclosedBy(state)).toContain("program_code");
  });

  test("a remap re-roles the column for matching rather than sending it", () => {
    const seeded = withProgramCodeSent(accepted());
    const state = webAcceptorScreenReducer(seeded, {
      type: "column-remapped",
      semanticType: "last_name",
      column: "program_code",
    });
    expect(disclosedBy(state)).not.toContain("program_code");
  });

  test("an input rebind moves the field's source column", () => {
    const state = accepted({
      type: "field-input-changed",
      output: "first_name",
      column: "last_name",
    });
    expect(state.columnsState?.inputOverrides.get("first_name")).toBe(
      "last_name",
    );
  });

  test("an authored cleaning edit records the column it was authored against", () => {
    const state = accepted({
      type: "field-steps-changed",
      output: "first_name",
      input: "first_name",
      steps: [],
    });
    expect(state.columnsState?.stepOverrides.get("first_name")).toEqual({
      input: "first_name",
      steps: [],
    });
  });

  test("a cleaning settings edit records the field's settings whole", () => {
    const settings = {
      maxPeoplePerValue: 2,
      nullIfLastName: { values: ["MARY"], lastNames: ["ROE"] },
    };
    const state = accepted({
      type: "field-cleaning-settings-changed",
      output: "first_name",
      settings,
    });
    expect(state.columnsState?.settingsOverrides.get("first_name")).toEqual(
      settings,
    );
    const cleared = webAcceptorScreenReducer(state, {
      type: "field-cleaning-settings-changed",
      output: "first_name",
      settings: {},
    });
    expect(cleared.columnsState?.settingsOverrides.get("first_name")).toEqual(
      {},
    );
  });

  test("a reset drops every override back to the seed", () => {
    const rebound = webAcceptorScreenReducer(withProgramCodeSent(accepted()), {
      type: "field-input-changed",
      output: "first_name",
      column: "dob",
    });
    const edited = webAcceptorScreenReducer(rebound, {
      type: "field-cleaning-settings-changed",
      output: "first_name",
      settings: { maxPeoplePerValue: 2 },
    });
    expect(disclosedBy(edited)).toContain("program_code");
    const state = webAcceptorScreenReducer(edited, { type: "columns-reset" });
    expect(state.columnsState?.inputOverrides.size).toBe(0);
    expect(state.columnsState?.settingsOverrides.size).toBe(0);
    expect(disclosedBy(state)).not.toContain("program_code");
  });

  test("an edit before any file moves nothing", () => {
    const state = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "column-remapped",
      semanticType: "last_name",
      column: "program_code",
    });
    expect(state).toBe(WEB_ACCEPTOR_SCREEN_INITIAL);
  });
});

describe("whether the launch may proceed", () => {
  test("a submit past the disabled gate names the fields it failed on", () => {
    const state = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "consent-refused",
      errors: { name: "Enter your name or agency.", file: true },
    });
    expect(state.fieldErrors).toEqual({
      name: "Enter your name or agency.",
      file: true,
    });
    expect(state.acquired).toBeUndefined();
  });

  test("typing a name clears the refusal the last submit left on it", () => {
    const refused = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "consent-refused",
      errors: { name: "Enter your name or agency." },
    });
    const state = webAcceptorScreenReducer(refused, {
      type: "name-changed",
      name: "Sam Rivera",
    });
    expect(state.acceptorName).toBe("Sam Rivera");
    expect(state.fieldErrors.name).toBeUndefined();
  });

  test("a parse in flight clears the refusal the last read left", () => {
    const refused = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "parse-failed",
      alert: ALERT,
    });
    expect(refused.parseAlert).toBe(ALERT);
    const parsing = webAcceptorScreenReducer(refused, {
      type: "parse-started",
    });
    expect(parsing.parsing).toBe(true);
    expect(parsing.parseAlert).toBeUndefined();
    expect(
      webAcceptorScreenReducer(parsing, { type: "parse-finished" }).parsing,
    ).toBe(false);
  });

  test("a read leaving a column unnamed acquires nothing", () => {
    const state = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "unnameable-columns-refused",
      positions: [2],
      alert: ALERT,
    });
    expect(state.acquired).toBeUndefined();
    expect(state.columnsState).toBeUndefined();
    expect(state.parseAlert).toBe(ALERT);
    expect(state.sanitizedColumnPositions).toEqual([2]);
  });

  test("a failed parse keeps every input so the operator can retry", () => {
    const chosen = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-selected",
      file: new File(["x\n"], csv.fileName, { type: "text/csv" }),
    });
    const consented = webAcceptorScreenReducer(chosen, {
      type: "consent-chosen",
      consented: true,
    });
    const state = webAcceptorScreenReducer(consented, {
      type: "parse-failed",
      alert: ALERT,
    });
    expect(state.file).toBe(chosen.file);
    expect(state.consented).toBe(true);
  });

  test("a fresh file drops the prior read's refusal and stripped positions", () => {
    const refused = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "unnameable-columns-refused",
      positions: [2],
      alert: ALERT,
    });
    const state = webAcceptorScreenReducer(refused, {
      type: "file-selected",
      file: new File(["x\n"], "other.csv", { type: "text/csv" }),
    });
    expect(state.parseAlert).toBeUndefined();
    expect(state.sanitizedColumnPositions).toEqual([]);
    expect(state.fieldErrors.file).toBe(false);
  });

  test("the gate commits this party's cardinality beside the name", () => {
    const state = accepted();
    expect(state.committedDeduplicate).toBe(false);
    const moved = webAcceptorScreenReducer(state, {
      type: "deduplicate-chosen",
      deduplicate: true,
    });
    expect(moved.acceptorDeduplicate).toBe(true);
    expect(moved.committedDeduplicate).toBe(false);
  });

  test("the parse commits the cardinality the action states, not the live control", () => {
    const movedBeforeParse = webAcceptorScreenReducer(
      WEB_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "deduplicate-chosen",
        deduplicate: true,
      },
    );
    const settledFalse = webAcceptorScreenReducer(movedBeforeParse, {
      type: "file-accepted",
      name: "Sam Rivera",
      deduplicate: false,
      csvDelimiter: undefined,
      positions: [],
      file: new File(["first_name\nAnn\n"], csv.fileName, {
        type: "text/csv",
      }),
      acquired: csv,
    });
    expect(settledFalse.acceptorDeduplicate).toBe(true);
    expect(settledFalse.committedDeduplicate).toBe(false);

    const settledTrue = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-accepted",
      name: "Sam Rivera",
      deduplicate: true,
      csvDelimiter: undefined,
      positions: [],
      file: new File(["first_name\nAnn\n"], csv.fileName, {
        type: "text/csv",
      }),
      acquired: csv,
    });
    expect(settledTrue.acceptorDeduplicate).toBe(false);
    expect(settledTrue.committedDeduplicate).toBe(true);
  });

  test("the gate commits the delimiter the file was read by", () => {
    expect(WEB_ACCEPTOR_SCREEN_INITIAL.committedCsvDelimiter).toBeUndefined();
    const hostedCommit = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-accepted",
      name: "Sam Rivera",
      deduplicate: false,
      csvDelimiter: ";",
      positions: [],
      file: new File(["first_name\nAnn\n"], csv.fileName, {
        type: "text/csv",
      }),
      acquired: csv,
    });
    expect(hostedCommit.committedCsvDelimiter).toBe(";");

    const consoleCommit = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "console-accept-committed",
        name: "Sam Rivera",
        csvDelimiter: "\t",
        acquired: csv,
      },
    );
    expect(consoleCommit.committedCsvDelimiter).toBe("\t");
  });

  test("a launch presents the cardinality the gate committed, not the control", () => {
    const moved = accepted(
      { type: "deduplicate-chosen", deduplicate: true },
      { type: "manage-offer-failed", refusal: ALERT },
    );
    if (moved.columnsState === undefined || moved.acquired === undefined)
      throw new Error("the fixture acquired no file");
    const state = webAcceptorScreenReducer(moved, {
      type: "exchange-launched",
      ...acceptorLaunchPayload(
        acceptorColumnsEditorState(
          moved.columnsState,
          linkageTerms,
          moved.acquired.rawRows,
        ),
      ),
    });
    expect(state.launched?.deduplicate).toBe(false);
    expect(state.manageOffer.status).toBe("idle");
  });

  test("a gate re-passed under the moved control commits the new value", () => {
    const moved = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      { type: "deduplicate-chosen", deduplicate: true },
    );
    expect(moved.committedDeduplicate).toBe(false);
    const state = consoleAcceptorScreenReducer(moved, {
      type: "console-accept-committed",
      name: "Sam Rivera",
      csvDelimiter: undefined,
      acquired: csv,
    });
    expect(state.committedDeduplicate).toBe(true);
    expect(state.fieldErrors).toEqual({});
  });

  test("choosing a signing identity commits the name it signs as, and the launch signs with it", () => {
    const handle = {} as SigningKeyHandle;
    const identity = {
      fingerprint: "f".repeat(43),
      name: "County Health Dept",
      handle,
    };
    const state = accepted(
      { type: "browser-signing-chosen", choice: { kind: "on", identity } },
      {
        type: "exchange-launched",
        edits: { metadata: [], standardization: [] },
      },
    );
    expect(state.acceptorName).toBe("County Health Dept");
    expect(state.committedName).toBe("County Health Dept");
    expect(state.launched?.signer).toBe(handle);
  });

  test("a launch with the signed receipt on but no identity, or off, signs nothing", () => {
    const noIdentity = accepted(
      {
        type: "browser-signing-chosen",
        choice: { kind: "on", identity: undefined },
      },
      {
        type: "exchange-launched",
        edits: { metadata: [], standardization: [] },
      },
    );
    expect(noIdentity.committedName).toBe("Sam Rivera");
    expect(noIdentity.launched).not.toHaveProperty("signer");
    const off = accepted({
      type: "exchange-launched",
      edits: { metadata: [], standardization: [] },
    });
    expect(off.launched).not.toHaveProperty("signer");
  });

  test("turning the relay on for a second try changes no other choice, and lasts for that launch alone", () => {
    const launched = accepted(
      { type: "review-continued", turnProvider: undefined },
      {
        type: "exchange-launched",
        edits: { metadata: [], standardization: [] },
      },
    );
    const retried = webAcceptorScreenReducer(launched, {
      type: "default-relay-turned-on-for-retry",
    });
    expect(retried).toEqual({
      ...launched,
      relayTurnedOnForRetry: true,
      acceptorConnection: {
        ...launched.acceptorConnection,
        defaultRelayOn: true,
      },
      committedAllowedRelays: {
        ...launched.committedAllowedRelays,
        defaultRelayOn: true,
      },
    });
    expect(retried.launched).toBe(launched.launched);
    if (retried.launched === undefined) throw new Error("no launch");
    expect(launchedDefaultRelayOn(launched, retried.launched)).toBe(false);
    expect(launchedDefaultRelayOn(retried, retried.launched)).toBe(true);

    expect(
      webAcceptorScreenReducer(retried, { type: "launch-discarded" })
        .relayTurnedOnForRetry,
    ).toBe(false);
    const relaunched = webAcceptorScreenReducer(retried, {
      type: "exchange-launched",
      edits: { metadata: [], standardization: [] },
    });
    expect(relaunched.relayTurnedOnForRetry).toBe(false);
    expect(relaunched.launched?.defaultRelayOn).toBe(true);
  });

  test("turning the relay on with nothing launched changes nothing", () => {
    expect(
      webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
        type: "default-relay-turned-on-for-retry",
      }),
    ).toBe(WEB_ACCEPTOR_SCREEN_INITIAL);
  });

  test("discarding the launch clears the run and the offer", () => {
    const launched = accepted({
      type: "exchange-launched",
      edits: { metadata: [], standardization: [] },
    });
    const state = webAcceptorScreenReducer(launched, {
      type: "launch-discarded",
    });
    expect(state.launched).toBeUndefined();
    expect(state.manageOffer.status).toBe("idle");
    expect(state.acquired).toBe(csv);
  });

  test("an accepted SFTP endpoint starts unauthored", () => {
    const state = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "accept-sftp-endpoint-resolved",
      },
    );
    expect(state.sftpInfo).toEqual({ connection: null });
  });

  test("an authored connection re-asks the sweep confirmation", () => {
    const confirmed = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "run-diagnostics-chosen",
        draft: {
          ...CONSOLE_ACCEPTOR_SCREEN_INITIAL.runDiagnostics,
          sweepConfirmed: true,
        },
      },
    );
    const state = consoleAcceptorScreenReducer(confirmed, {
      type: "sftp-connection-authored",
      connection: { host: "sftp.example.test", path: "/exchange" },
    });
    expect(state.sftpInfo?.connection).toEqual({
      host: "sftp.example.test",
      path: "/exchange",
    });
    expect(state.runDiagnostics.sweepConfirmed).toBe(false);
  });

  test("clearing the connection re-blocks the launch", () => {
    const authored = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "sftp-connection-authored",
        connection: { host: "sftp.example.test", path: "/exchange" },
      },
    );
    const state = consoleAcceptorScreenReducer(authored, {
      type: "sftp-connection-cleared",
    });
    expect(state.sftpInfo).toEqual({ connection: null });
  });
});

describe("the console's mounted-file commit", () => {
  test("a re-profile of the same columns keeps the operator's edits", () => {
    const committed = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "console-file-committed",
        source: PROFILE,
      },
    );
    const edited = consoleAcceptorScreenReducer(committed, {
      type: "column-remapped",
      semanticType: "last_name",
      column: "program_code",
    });
    const state = consoleAcceptorScreenReducer(edited, {
      type: "console-file-committed",
      source: { ...PROFILE, modifiedAt: PROFILE.modifiedAt + 1000 },
    });
    expect(state.columnsState).toBe(edited.columnsState);
  });

  test("a re-profile with different columns reseeds them", () => {
    const committed = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "console-file-committed",
        source: PROFILE,
      },
    );
    const state = consoleAcceptorScreenReducer(committed, {
      type: "console-file-committed",
      source: { ...PROFILE, columns: ["first_name", "last_name"] },
    });
    expect(state.columnsState).not.toBe(committed.columnsState);
    expect(state.columnsState?.metadata.map((column) => column.name)).toEqual([
      "first_name",
      "last_name",
    ]);
  });

  test("a delimiter change voids the commit and the columns it seeded", () => {
    const committed = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "console-file-committed",
        source: PROFILE,
      },
    );
    const gatePassed = consoleAcceptorScreenReducer(committed, {
      type: "console-accept-committed",
      name: "Ida Mensah",
      csvDelimiter: undefined,
      acquired: csv,
    });
    const voided = consoleAcceptorScreenReducer(gatePassed, {
      type: "console-file-voided",
      failed: false,
    });
    // "Accept and continue" reads `consoleSource`, so it refuses again until the
    // operator confirms the file the new delimiter reads.
    expect(voided.consoleSource).toBeUndefined();
    expect(voided.columnsState).toBeUndefined();
    expect(voided.acquired).toBeUndefined();
    expect(voided.sanitizedColumnPositions).toEqual([]);
  });

  /** The columns as the operator left them over `PROFILE`. */
  const remapped = () =>
    (
      [
        { type: "console-file-committed", source: PROFILE },
        {
          type: "column-remapped",
          semanticType: "last_name",
          column: "program_code",
        },
      ] as Array<ConsoleAcceptorScreenAction>
    ).reduce(consoleAcceptorScreenReducer, CONSOLE_ACCEPTOR_SCREEN_INITIAL);

  test.each([true, false])(
    "the same file read after a void (failed: %s) goes on with the edits",
    (failed) => {
      const edited = remapped();
      const voided = consoleAcceptorScreenReducer(edited, {
        type: "console-file-voided",
        failed,
      });
      expect(voided.fileUnread).toBe(failed);
      const state = consoleAcceptorScreenReducer(voided, {
        type: "console-file-committed",
        source: PROFILE,
      });
      expect(state.columnsState).toBe(edited.columnsState);
      expect(state.fileUnread).toBe(false);
      expect(state.setAside).toBeUndefined();
    },
  );

  test("another file read after a void takes nothing of the edits, nor does the first again", () => {
    const voided = consoleAcceptorScreenReducer(remapped(), {
      type: "console-file-voided",
      failed: true,
    });
    const other = consoleAcceptorScreenReducer(voided, {
      type: "console-file-committed",
      source: { ...PROFILE, name: "roster.csv" },
    });
    const fresh = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      { type: "console-file-committed", source: PROFILE },
    );
    expect(other.columnsState).toEqual(fresh.columnsState);
    expect(other.setAside).toBeUndefined();
    const first = consoleAcceptorScreenReducer(other, {
      type: "console-file-committed",
      source: PROFILE,
    });
    expect(first.columnsState).toEqual(fresh.columnsState);
  });

  test("a commit clears the refusal the last one left", () => {
    const refused = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "unnameable-columns-refused",
        positions: [3],
        alert: ALERT,
      },
    );
    const state = consoleAcceptorScreenReducer(refused, {
      type: "console-file-committed",
      source: { ...PROFILE, sanitizedColumnPositions: [1] },
    });
    expect(state.parseAlert).toBeUndefined();
    expect(state.sanitizedColumnPositions).toEqual([1]);
    expect(state.fieldErrors.file).toBe(false);
  });
});

describe("the review step's allowed relays", () => {
  /** What the console's screen asks of the invitation's relay. */
  const consoleListsRelay = (relay: RelayUrls | undefined) =>
    allowedRelaysCoveredKinds(relay).length > 0;
  const typed = (value: string, state = WEB_ACCEPTOR_SCREEN_INITIAL) =>
    webAcceptorScreenReducer(state, { type: "allowed-relays-changed", value });
  const continued = (state: WebAcceptorScreenState) =>
    webAcceptorScreenReducer(state, { type: "review-continued" });
  const launch = (state: WebAcceptorScreenState) =>
    webAcceptorScreenReducer(state, {
      type: "exchange-launched",
      edits: { metadata: [], standardization: [] },
    });

  test("start empty and uncommitted for every invitation", () => {
    expect(WEB_ACCEPTOR_SCREEN_INITIAL.acceptorAllowedRelays).toBe("");
    expect(WEB_ACCEPTOR_SCREEN_INITIAL.committedAllowedRelays).toBeUndefined();
    expect(WEB_ACCEPTOR_SCREEN_INITIAL.allowedRelaysChangedAtStart).toBe(false);
  });

  test("are offered on the console where the invitation names a WebSocket relay, alone or beside a TURN server", () => {
    const websocket = "wss://ws.relay.example.org/relay";
    const relays: Array<RelayLocator> = [
      { websocket },
      { turn: ["turn:relay.example.org"], websocket },
      { stun: ["stun:stun.example.org"], websocket },
    ];
    for (const relay of relays)
      expect(
        acceptOffersAllowedRelays(
          { channel: "webrtc", host: "127.0.0.1", relay },
          false,
          consoleListsRelay,
        ),
      ).toBe(true);
  });

  test("are offered on a WebRTC accept where the run lists a relay: in the browser as the browser's run reads, on the console only where the invitation names a TURN server or WebSocket relay", () => {
    const relayed = {
      ...invitation.endpoint,
      relay: { turn: ["turn:relay.example.org"] },
    };
    const listsRelay = () => true;
    const listsNone = () => false;
    expect(
      acceptOffersAllowedRelays(invitation.endpoint, false, listsRelay),
    ).toBe(true);
    expect(
      acceptOffersAllowedRelays(invitation.endpoint, false, listsNone),
    ).toBe(false);
    expect(
      acceptOffersAllowedRelays(invitation.endpoint, false, consoleListsRelay),
    ).toBe(false);
    expect(acceptOffersAllowedRelays(relayed, false, consoleListsRelay)).toBe(
      true,
    );
    expect(
      acceptOffersAllowedRelays(
        {
          channel: "webrtc",
          host: "127.0.0.1",
          relay: { stun: ["stun:stun.example.org"] },
        },
        false,
        consoleListsRelay,
      ),
    ).toBe(false);
    expect(
      acceptOffersAllowedRelays(
        { channel: "filedrop", path: "/drop" },
        true,
        listsRelay,
      ),
    ).toBe(false);
  });

  test("the browser's run is asked about the invitation's relay", () => {
    const relay = { turn: ["turn:relay.example.org"] };
    const relayed = { ...invitation.endpoint, relay };
    const asked: Array<unknown> = [];
    acceptOffersAllowedRelays(relayed, false, (invitationRelay) => {
      asked.push(invitationRelay);
      return false;
    });
    expect(asked).toEqual([relay]);
  });

  test("count as edited from the first change, an emptying one included, and start unedited", () => {
    expect(WEB_ACCEPTOR_SCREEN_INITIAL.allowedRelaysEdited).toBe(false);
    const listed = typed("relay.example.org");
    expect(listed.allowedRelaysEdited).toBe(true);
    const emptied = typed("", listed);
    expect(emptied.acceptorAllowedRelays).toBe("");
    expect(emptied.allowedRelaysEdited).toBe(true);
  });

  test("are never hidden while they hold a list or once edited", () => {
    expect(
      acceptOffersAllowedRelays(invitation.endpoint, true, () => false),
    ).toBe(true);
  });

  test("typing commits nothing; Continue commits the entries, normalized", () => {
    const state = typed("Relay.Example.org.\n\nbackup.example.org:443\n");
    expect(state.committedAllowedRelays).toBeUndefined();
    expect(continued(state).committedAllowedRelays).toEqual({
      allowedRelays: ["relay.example.org", "backup.example.org:443"],
    });
  });

  test("Continue over an empty field commits no list", () => {
    expect(
      continued(WEB_ACCEPTOR_SCREEN_INITIAL).committedAllowedRelays,
    ).toEqual({});
  });

  test("Continue over a refused line changes nothing", () => {
    const state = typed("relay.example.org\nturn:relay.example.org");
    expect(continued(state)).toBe(state);
  });

  test("a Start held for an edit after Continue says so until the next commit", () => {
    const committed = continued(typed("relay.example.org"));
    const edited = typed("other.example.org", committed);
    const held = webAcceptorScreenReducer(edited, {
      type: "start-held-for-allowed-relays",
    });
    expect(held.allowedRelaysChangedAtStart).toBe(true);
    const refused = typed("turn:other.example.org", held);
    expect(continued(refused).allowedRelaysChangedAtStart).toBe(true);
    const recommitted = continued(typed("other.example.org", refused));
    expect(recommitted.allowedRelaysChangedAtStart).toBe(false);
    expect(recommitted.committedAllowedRelays).toEqual({
      allowedRelays: ["other.example.org"],
    });
  });

  test("an edit after Continue voids the commit until the next one", () => {
    const committed = continued(typed("relay.example.org"));
    const edited = typed("other.example.org", committed);
    expect(edited.committedAllowedRelays).toBeUndefined();
    expect(continued(edited).committedAllowedRelays).toEqual({
      allowedRelays: ["other.example.org"],
    });
  });

  test("a launch takes the committed list, and none where the field was empty", () => {
    const committedList = accepted(
      { type: "allowed-relays-changed", value: "relay.example.org" },
      { type: "review-continued" },
    );
    expect(launch(committedList).launched?.allowedRelays).toEqual([
      "relay.example.org",
    ]);
    const committedEmpty = accepted({ type: "review-continued" });
    expect(launch(committedEmpty).launched?.allowedRelays).toBeUndefined();
  });
});

describe("the console review step's allowed relays", () => {
  const typed = (value: string) =>
    consoleAcceptorScreenReducer(CONSOLE_ACCEPTOR_SCREEN_INITIAL, {
      type: "allowed-relays-changed",
      value,
    });
  const continued = (state: ConsoleAcceptorScreenState) =>
    consoleAcceptorScreenReducer(state, { type: "review-continued" });

  test("Continue commits the entries, normalized, and a launch takes them", () => {
    const held = consoleAcceptorScreenReducer(typed("Relay.Example.org."), {
      type: "start-held-for-allowed-relays",
    });
    const committed = continued(held);
    expect(committed.committedAllowedRelays).toEqual({
      allowedRelays: ["relay.example.org"],
    });
    expect(committed.allowedRelaysChangedAtStart).toBe(false);
    const launched = consoleAcceptorScreenReducer(committed, {
      type: "exchange-launched",
      edits: { metadata: [], standardization: [] },
    });
    expect(launched.launched).toEqual({
      edits: { metadata: [], standardization: [] },
      deduplicate: false,
      allowedRelays: ["relay.example.org"],
    });
    expect(
      consoleAcceptorScreenReducer(launched, { type: "launch-discarded" })
        .launched,
    ).toBeUndefined();
  });

  test("Continue over an empty field commits no list, and over a refused line changes nothing", () => {
    expect(
      continued(CONSOLE_ACCEPTOR_SCREEN_INITIAL).committedAllowedRelays,
    ).toEqual({});
    const refused = typed("turn:relay.example.org");
    expect(continued(refused)).toBe(refused);
  });
});

describe("the review step's Connection settings", () => {
  const TURN = "turns:relay.example.org:443?transport=tcp";
  const changed = (
    change: Partial<ConnectionSettingsText>,
    state = WEB_ACCEPTOR_SCREEN_INITIAL,
  ) =>
    webAcceptorScreenReducer(state, {
      type: "connection-settings-changed",
      change,
    });
  const continued = (state: WebAcceptorScreenState) =>
    webAcceptorScreenReducer(state, { type: "review-continued" });
  const launch = (state: WebAcceptorScreenState) =>
    webAcceptorScreenReducer(state, {
      type: "exchange-launched",
      edits: { metadata: [], standardization: [] },
    });

  test("start with no relay and the switch off", () => {
    expect(WEB_ACCEPTOR_SCREEN_INITIAL.acceptorConnection).toEqual({
      server: "",
      turn: "",
      stun: "",
      websocket: "",
      defaultRelayOn: false,
    });
    expect(
      continued(WEB_ACCEPTOR_SCREEN_INITIAL).committedAllowedRelays,
    ).toEqual({});
  });

  test("Continue commits the TURN key it is given beside the relay, and another key voids it", () => {
    const turnProvider = { provider: "cloudflare", keyId: "key-1" } as const;
    const committed = webAcceptorScreenReducer(changed({ turn: TURN }), {
      type: "review-continued",
      turnProvider,
    });
    const ownRelay = { turn: [TURN], stun: [], provider: turnProvider };
    expect(committed.committedAllowedRelays).toEqual({ ownRelay });
    expect(launch(committed).launched?.ownRelay).toEqual(ownRelay);
    expect(changed({}, committed).committedAllowedRelays).toBeUndefined();
  });

  test("Continue commits the relay and the switch, and a launch takes them", () => {
    const committed = continued(changed({ turn: TURN, defaultRelayOn: true }));
    expect(committed.committedAllowedRelays).toEqual({
      ownRelay: { turn: [TURN], stun: [] },
      defaultRelayOn: true,
    });
    expect(launch(committed).launched).toMatchObject({
      ownRelay: { turn: [TURN], stun: [] },
      defaultRelayOn: true,
    });
    expect(
      launch(continued(WEB_ACCEPTOR_SCREEN_INITIAL)).launched,
    ).toMatchObject({
      defaultRelayOn: false,
    });
    expect(
      launch(continued(WEB_ACCEPTOR_SCREEN_INITIAL)).launched,
    ).not.toHaveProperty("ownRelay");
  });

  test("an edit after Continue voids the commit until the next one", () => {
    const committed = continued(changed({ turn: TURN }));
    const edited = changed({ turn: "" }, committed);
    expect(edited.committedAllowedRelays).toBeUndefined();
    expect(continued(edited).committedAllowedRelays).toEqual({});
  });

  test("Continue over a refused url changes nothing", () => {
    const state = changed({ turn: "turn:" });
    expect(continued(state)).toBe(state);
  });
});

describe("the managed-exchange offer", () => {
  test("a deposit says from its start to its end what it saves, and a failed one no longer", () => {
    const saves = { turnToken: "stored", signInSaved: true } as const;
    const depositing = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "manage-offer-started",
      ...saves,
    });
    expect(depositing.manageOffer).toEqual({ status: "depositing", ...saves });
    const deposited = webAcceptorScreenReducer(depositing, {
      type: "manage-offer-deposited",
      ...saves,
    });
    expect(deposited.manageOffer).toEqual({ status: "deposited", ...saves });
    const failed = webAcceptorScreenReducer(depositing, {
      type: "manage-offer-failed",
    });
    expect(failed.manageOffer).toEqual({ status: "error" });
  });

  test("a failed deposit holds the refusal beside the error", () => {
    const depositing = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "manage-offer-started",
    });
    expect(depositing.manageOffer.status).toBe("depositing");
    const state = webAcceptorScreenReducer(depositing, {
      type: "manage-offer-failed",
      refusal: ALERT,
    });
    expect(state.manageOffer).toEqual({ status: "error", refusal: ALERT });
  });

  test("a failure no column explains leaves the generic copy standing", () => {
    const state = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "manage-offer-failed",
    });
    expect(state.manageOffer).toEqual({ status: "error" });
  });

  test("a deposit that arrives is reported", () => {
    const state = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "manage-offer-deposited",
    });
    expect(state.manageOffer).toEqual({ status: "deposited" });
  });
});

describe("the sample partner file", () => {
  const sampleFile = samplePartnerFile();
  const realFile = new File(["first_name\nAnn\n"], "mine.csv", {
    type: "text/csv",
  });

  function acceptedWith(
    state: WebAcceptorScreenState,
    file: File,
  ): WebAcceptorScreenState {
    return webAcceptorScreenReducer(state, {
      type: "file-accepted",
      name: "Sam Rivera",
      deduplicate: false,
      csvDelimiter: undefined,
      positions: [],
      file,
      acquired: csv,
    });
  }

  test("is offered only where the decode says this browser created the invitation from it", () => {
    const decoded = (sampleOffered?: boolean) =>
      webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
        type: "invitation-decoded",
        invitation,
        ...(sampleOffered !== undefined ? { sampleOffered } : {}),
      });
    expect(decoded(true).sampleOffered).toBe(true);
    expect(decoded(false).sampleOffered).toBe(false);
    expect(decoded().sampleOffered).toBe(false);
  });

  test("chosen, it is the chosen file the consent gate admits", () => {
    const refused = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "consent-refused",
      errors: { file: true },
    });
    const state = webAcceptorScreenReducer(refused, {
      type: "file-selected",
      file: sampleFile,
      sample: true,
    });
    expect(state.file).toBe(sampleFile);
    expect(state.chosenSample).toBe(true);
    expect(state.fieldErrors.file).toBe(false);
    expect(acceptorSampleInUse(state)).toBe(true);

    const admitted = acceptedWith(state, sampleFile);
    expect(admitted.acceptedFile).toBe(sampleFile);
    expect(admitted.acceptedSample).toBe(true);
    expect(admitted.columnsState).toBeDefined();
  });

  test("a real file chosen in its place clears the sample state", () => {
    const sample = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-selected",
      file: sampleFile,
      sample: true,
    });
    const state = webAcceptorScreenReducer(sample, {
      type: "file-selected",
      file: realFile,
    });
    expect(state.file).toBe(realFile);
    expect(state.chosenSample).toBe(false);
    expect(acceptorSampleInUse(state)).toBe(false);
    expect(acceptedWith(state, realFile).acceptedSample).toBe(false);
  });

  function backToConsent(
    state: WebAcceptorScreenState,
  ): WebAcceptorScreenState {
    return webAcceptorScreenReducer(state, {
      type: "step-shown",
      step: "consent",
      columnsSection: "columns",
    });
  }

  function columnsRestorable(state: WebAcceptorScreenState): boolean {
    return (
      restorablePosition("columns", {
        hasLaunch: state.launched !== undefined,
        reviewCommitted: true,
        hasAcquired: state.acquired !== undefined,
      }) === "columns"
    );
  }

  const realCsv: AcceptorAcquiredCsv = {
    fileName: "mine.csv",
    sizeBytes: 16,
    columns: ["first_name"],
    rawRows: [{ first_name: "Ann" }],
    rowCount: 1,
  };

  test("a real file dropped after going back from the admitted sample clears the sample rows", () => {
    const sample = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-selected",
      file: sampleFile,
      sample: true,
    });
    const back = backToConsent(acceptedWith(sample, sampleFile));
    expect(acceptorSampleInUse(back)).toBe(true);
    expect(columnsRestorable(back)).toBe(true);

    const swapped = webAcceptorScreenReducer(back, {
      type: "file-selected",
      file: realFile,
    });
    expect(swapped.acquired).toBeUndefined();
    expect(swapped.columnsState).toBeUndefined();
    expect(swapped.acceptedFile).toBeUndefined();
    expect(swapped.acceptedSample).toBe(false);
    expect(columnsRestorable(swapped)).toBe(false);
    expect(acceptorSampleInUse(swapped)).toBe(false);

    const realAdmitted = webAcceptorScreenReducer(swapped, {
      type: "file-accepted",
      name: "Sam Rivera",
      deduplicate: false,
      csvDelimiter: undefined,
      positions: [],
      file: realFile,
      acquired: realCsv,
    });
    expect(realAdmitted.acquired).toBe(realCsv);
    expect(realAdmitted.acceptedFile).toBe(realFile);
    expect(acceptorSampleInUse(realAdmitted)).toBe(false);
  });

  test("the sample chosen after going back from an admitted real file clears the real rows", () => {
    const real = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-selected",
      file: realFile,
    });
    const back = backToConsent(acceptedWith(real, realFile));
    expect(acceptorSampleInUse(back)).toBe(false);

    const swapped = webAcceptorScreenReducer(back, {
      type: "file-selected",
      file: sampleFile,
      sample: true,
    });
    expect(swapped.acquired).toBeUndefined();
    expect(swapped.columnsState).toBeUndefined();
    expect(columnsRestorable(swapped)).toBe(false);
    expect(acceptorSampleInUse(swapped)).toBe(true);

    const sampleAdmitted = acceptedWith(swapped, sampleFile);
    expect(sampleAdmitted.acceptedSample).toBe(true);
    expect(acceptorSampleInUse(sampleAdmitted)).toBe(true);
  });

  test("admitted rows, not the chosen file, decide whether the sample is in use", () => {
    const realAdmitted = acceptedWith(
      webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
        type: "file-selected",
        file: realFile,
      }),
      realFile,
    );
    expect(acceptorSampleInUse({ ...realAdmitted, chosenSample: true })).toBe(
      false,
    );
  });

  test("a launched run keeps its rows when another file is chosen", () => {
    const sample = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-selected",
      file: sampleFile,
      sample: true,
    });
    const launched = webAcceptorScreenReducer(
      acceptedWith(sample, sampleFile),
      {
        type: "exchange-launched",
        edits: { metadata: [], standardization: [] },
      },
    );
    const swapped = webAcceptorScreenReducer(backToConsent(launched), {
      type: "file-selected",
      file: realFile,
    });
    expect(swapped.acquired).toBe(launched.acquired);
    expect(acceptorSampleInUse(swapped)).toBe(true);
  });

  test("Clear returns the step to no file chosen", () => {
    const sample = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-selected",
      file: sampleFile,
      sample: true,
    });
    const state = webAcceptorScreenReducer(sample, { type: "sample-cleared" });
    expect(state.file).toBeUndefined();
    expect(state.chosenSample).toBe(false);
    expect(acceptorSampleInUse(state)).toBe(false);
  });

  test("a launched run is a sample run only where the sample rows were admitted", () => {
    const sample = webAcceptorScreenReducer(WEB_ACCEPTOR_SCREEN_INITIAL, {
      type: "file-selected",
      file: sampleFile,
      sample: true,
    });
    const launched = (state: WebAcceptorScreenState) =>
      webAcceptorScreenReducer(state, {
        type: "exchange-launched",
        edits: { metadata: [], standardization: [] },
      });
    expect(
      acceptorSampleInUse(launched(acceptedWith(sample, sampleFile))),
    ).toBe(true);
    expect(acceptorSampleInUse(launched(accepted()))).toBe(false);
  });
});

describe("what a voided commit can still compose", () => {
  // The mounted file is tab-separated: the comma read the operator started on
  // yields the whole header as one column, the tab read the columns the run sees.
  const COMMA_PROFILE: ProfiledJobInput = {
    ...PROFILE,
    columns: [csv.columns.join("\t")],
  };

  /** The server-job config the console composes from this state and the operator's
   * current delimiter: the mounted-file reference ConsoleAcceptorScreen derives
   * from `consoleSource`, over the columns the commit seeded. Undefined where the
   * screen derives no launch source, which is what "Accept and continue" refuses
   * on. */
  function serverJobConfigFor(
    state: ConsoleAcceptorScreenState,
    csvDelimiter: string,
  ) {
    if (state.consoleSource === undefined || state.columnsState === undefined)
      return undefined;
    return acceptorServerJobConfig({
      invitationReference: "00000000-0000-4000-8000-000000000001",
      acceptorName: "Sam Rivera",
      // No rows: they only infer the date input format, which this sequence does
      // not measure.
      ...acceptorLaunchPayload(
        acceptorColumnsEditorState(state.columnsState, linkageTerms, []),
      ),
      inputSource: { kind: "workFile", name: state.consoleSource.name },
      transport: { channel: "filedrop" },
      deduplicate: state.committedDeduplicate,
      csvDelimiter,
    });
  }

  test("nothing until a fresh commit, and then the columns it was read by", () => {
    const committed = consoleAcceptorScreenReducer(
      CONSOLE_ACCEPTOR_SCREEN_INITIAL,
      {
        type: "console-file-committed",
        source: COMMA_PROFILE,
      },
    );
    const gatePassed = consoleAcceptorScreenReducer(committed, {
      type: "console-accept-committed",
      name: "Sam Rivera",
      csvDelimiter: ",",
      acquired: csv,
    });
    const underComma = serverJobConfigFor(gatePassed, ",");
    expect(underComma?.csvDelimiter).toBe(",");
    expect(underComma?.metadata?.map((column) => column.name)).toEqual(
      COMMA_PROFILE.columns,
    );

    const voided = consoleAcceptorScreenReducer(gatePassed, {
      type: "console-file-voided",
      failed: false,
    });
    // Cancelling the read the delimiter change started leaves the void
    // standing, so the columns the comma read seeded reach no config at all.
    expect(serverJobConfigFor(voided, "\t")).toBeUndefined();

    const reconfirmed = consoleAcceptorScreenReducer(voided, {
      type: "console-file-committed",
      source: PROFILE,
    });
    const config = serverJobConfigFor(reconfirmed, "\t");
    expect(config?.csvDelimiter).toBe("\t");
    expect(config?.metadata?.map((column) => column.name)).toEqual(csv.columns);
    expect(config?.inputSource).toEqual({
      kind: "workFile",
      name: csv.fileName,
    });
  });
});
