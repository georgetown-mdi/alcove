import { beforeEach, describe, expect, test, vi } from "vitest";

import { TermsChangeRefusedError } from "@alcove/exchange/protocolSetup";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { getDefaultStandardization } from "@alcove/standardization/builtInStandardization";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { validateCompatibility } from "@alcove/exchange/linkageTermsNegotiation";

import {
  MANAGED_LOCAL_STATE_VERSION,
  ManagedTermsProposalNotStoredError,
  parseManagedLocalState,
  storableManagedLocalState,
} from "@psi/managed/managedLocalStateShape";
import {
  ManagedExchangeSecretChangedError,
  getManagedExchange,
  persistManagedExchangeTermsChange,
  persistManagedRunTermsChange,
} from "@psi/managed/managedExchangeStore";
import {
  ManagedTermsChangeTakenOnError,
  TERMS_CHANGE_DECLINED_REASON,
  TERMS_CHANGE_NOT_KEPT_REASON,
  TERMS_CHANGE_NOT_SAVED_REASON,
  TERMS_CHANGE_NOT_SUPPLIED_REASON,
  TERMS_CHANGE_UNATTENDED_REASON,
  applyManagedTermsProposal,
  declineManagedTermsProposal,
  managedTermsChangeHandler,
  managedTermsChangeWrite,
  managedTermsProposalDelta,
  managedTermsProposalFor,
} from "@psi/managed/managedTermsProposal";
import {
  applyManagedExchangeTermsChange,
  matchingKeyTurnedOffByWrite,
} from "@psi/managed/managedRecordTerms";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  clearManagedExchangeTermsProposal,
  getManagedLocalState,
  recordManagedExchangeTermsProposal,
} from "@psi/managed/managedLocalState";
import { decideManagedTermsChange } from "@psi/managed/managedTermsDecision";
import { managedInputHeaderOf } from "@psi/managed/managedTermsColumns";
import { matchingKeyTurnedOffNotice } from "@psi/matchingKeyModel";
import { rerunFailureLastRun } from "@psi/managed/managedRun";
import { termsLead } from "@recurring/managedTermsChangeModel";

import type * as ManagedExchangeStore from "@psi/managed/managedExchangeStore";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

vi.mock("@psi/managed/managedExchangeStore", async (importOriginal) => ({
  ...(await importOriginal<typeof ManagedExchangeStore>()),
  persistManagedExchangeTermsChange: vi.fn(() => Promise.resolve()),
  getManagedExchange: vi.fn(() =>
    Promise.resolve({ sharedSecret: "secret-read" }),
  ),
  persistManagedRunTermsChange: vi.fn(
    (_expected: unknown, write: { scope: string; adoptedTerms?: unknown }) =>
      Promise.resolve({
        exchangeFile: { linkageTerms: write.adoptedTerms ?? {} },
      }),
  ),
}));
vi.mock("@psi/managed/managedLocalState", () => ({
  recordManagedExchangeTermsProposal: vi.fn(() => Promise.resolve()),
  clearManagedExchangeTermsProposal: vi.fn(() => Promise.resolve()),
  getManagedLocalState: vi.fn(() => Promise.resolve(undefined)),
}));

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const OWN_METADATA: Metadata = [
  ...inferMetadata(LINKAGE_COLUMNS, []),
  { name: "zip", type: "other", role: "payload", isPayload: true },
];

// Agency A invited Agency B, which receives `notes`; A's metadata has since
// added `county`.
const aTerms: LinkageTerms = {
  ...getDefaultLinkageTerms("Agency A", inferMetadata(LINKAGE_COLUMNS, [])),
  payload: { send: [{ name: "notes" }] },
};
const partnerTerms: LinkageTerms = {
  ...aTerms,
  deduplicate: true,
  payload: { send: [{ name: "notes" }, { name: "county" }] },
};

function acceptorRecord(): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "webrtc",
        host: "signaling.example.org",
        port: 3000,
        path: "/api/",
      },
      linkageTerms: deriveAcceptedLinkageTerms(aTerms, "Agency B"),
      metadata: OWN_METADATA,
      expectedPartnerDeduplicate: false,
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
  });
}

function changeFor(record: ManagedExchangeRecord, continuable = true) {
  const local = record.exchangeFile.linkageTerms;
  return {
    delta: validateCompatibility(local, partnerTerms).delta,
    partnerTerms,
    adoptedTerms: deriveAcceptedLinkageTerms(partnerTerms, "Agency B"),
    continuable,
  } satisfies TermsChange;
}

const received = (record: ManagedExchangeRecord) =>
  record.exchangeFile.linkageTerms.payload?.receive?.map(({ name }) => name);

describe("recording a partner's changed terms in the stored exchange", () => {
  test("an attended run takes the terms on and leaves this party's own records", () => {
    const record = acceptorRecord();
    const change = changeFor(record);
    const written = applyManagedExchangeTermsChange(record, {
      scope: "run",
      adoptedTerms: change.adoptedTerms,
      partnerTerms,
    });
    expect(written.exchangeFile.linkageTerms).toEqual(change.adoptedTerms);
    expect(received(written)).toEqual(["notes", "county"]);
    expect(written.exchangeFile.expectedPartnerDeduplicate).toBe(false);
    expect(written.sharedSecret).toBe(record.sharedSecret);
    expect(written.exchangeFile.connection).toEqual(
      record.exchangeFile.connection,
    );
  });

  test("an apply takes the terms on as alcove terms apply does, and answers a refused run", () => {
    const record: ManagedExchangeRecord = {
      ...acceptorRecord(),
      lastRun: {
        at: "2026-09-28T09:00:00.000Z",
        outcome: "failed",
        failureKind: "terms-change",
      },
    };
    const written = applyManagedExchangeTermsChange(record, {
      scope: "apply",
      partnerTerms,
    });
    expect(received(written)).toEqual(["notes", "county"]);
    expect(written.exchangeFile.linkageTerms.identity).toBe("Agency B");
    expect(written.exchangeFile.linkageTerms.deduplicate).toBe(
      record.exchangeFile.linkageTerms.deduplicate,
    );
    expect(written.exchangeFile.expectedPartnerDeduplicate).toBe(true);
    expect(written.lastRun).toBeUndefined();
    expect(written.recentRuns).toEqual([record.lastRun]);
  });

  test("an apply writes no send-side record", () => {
    const written = applyManagedExchangeTermsChange(acceptorRecord(), {
      scope: "apply",
      partnerTerms: {
        ...partnerTerms,
        output: { ...partnerTerms.output, shareWithPartner: true },
      },
    });
    expect(written.exchangeFile).not.toHaveProperty("outboundPayloadConsent");
    expect(written.exchangeFile).not.toHaveProperty("disclosedPayloadColumns");
  });

  test("an apply keeps a run outcome that was not a refused terms change", () => {
    const lastRun = {
      at: "2026-09-28T09:00:00.000Z",
      outcome: "succeeded",
    } as const;
    const written = applyManagedExchangeTermsChange(
      { ...acceptorRecord(), lastRun },
      { scope: "apply", partnerTerms },
    );
    expect(written.lastRun).toEqual(lastRun);
  });

  test("the input record is not changed", () => {
    const record = acceptorRecord();
    const before = structuredClone(record);
    applyManagedExchangeTermsChange(record, { scope: "apply", partnerTerms });
    expect(record).toEqual(before);
  });
});

describe("the kept proposal", () => {
  test("round-trips the local sibling store's validation and gives back the library's delta", () => {
    const change = changeFor(acceptorRecord());
    expect(change.delta.partnerDeduplicateOn).toBe(true);
    const proposal = managedTermsProposalFor(
      change,
      new Date("2026-09-29T12:00:00.000Z"),
    );
    const stored = storableManagedLocalState({ termsProposal: proposal });
    expect(stored.version).toBe(MANAGED_LOCAL_STATE_VERSION);
    const parsed = parseManagedLocalState(stored);
    expect(parsed?.termsProposal?.proposedAt).toBe("2026-09-29T12:00:00.000Z");
    expect(managedTermsProposalDelta(parsed!.termsProposal!)).toEqual(
      change.delta,
    );
  });

  test("one stored without partnerDeduplicateOn still reads, and states nothing of it", () => {
    const proposal = managedTermsProposalFor(
      changeFor(acceptorRecord()),
      new Date("2026-09-29T12:00:00.000Z"),
    );
    const { partnerDeduplicateOn: _absent, ...delta } = proposal.delta;
    const parsed = parseManagedLocalState({
      version: 1,
      termsProposal: { ...proposal, delta },
    });
    expect(parsed?.termsProposal?.delta).toEqual(delta);
    expect(
      managedTermsProposalDelta(parsed!.termsProposal!),
    ).not.toHaveProperty("partnerDeduplicateOn");
  });

  test("one that does not validate is dropped and the markers beside it load", () => {
    const proposal = managedTermsProposalFor(
      changeFor(acceptorRecord()),
      new Date(),
    );
    const markers = {
      backup: { backedUpAt: "2026-09-01T00:00:00.000Z" },
      imported: { importedAt: "2026-08-31T00:00:00.000Z" },
    };
    for (const termsProposal of [
      { ...proposal, smuggled: true },
      { ...proposal, delta: { ...proposal.delta, smuggled: true } },
      {
        ...proposal,
        delta: { ...proposal.delta, partnerDeduplicateOn: false },
      },
      { ...proposal, partnerTerms: { linkageKeys: "not terms" } },
      "not a proposal",
    ])
      expect(parseManagedLocalState({ ...markers, termsProposal })).toEqual(
        markers,
      );
  });

  test("an unknown member beside it still refuses the entry", () => {
    expect(() =>
      parseManagedLocalState({
        backup: { backedUpAt: "2026-09-01T00:00:00.000Z" },
        smuggled: true,
      }),
    ).toThrow();
  });

  test("a handed-off state an earlier version wrote is an unknown member too", () => {
    expect(() =>
      parseManagedLocalState({
        backup: { backedUpAt: "2026-09-01T00:00:00.000Z" },
        spent: { spentAt: "2026-09-02T00:00:00.000Z", handoff: "command-line" },
      }),
    ).toThrow();
  });
});

describe("applying the stored proposal", () => {
  const persist = vi.mocked(persistManagedExchangeTermsChange);
  const clear = vi.mocked(clearManagedExchangeTermsProposal);
  const read = vi.mocked(getManagedLocalState);
  const stored = managedTermsProposalFor(
    changeFor(acceptorRecord()),
    new Date("2026-09-29T02:00:00.000Z"),
  );
  const decision = decideManagedTermsChange(acceptorRecord(), {
    scope: "apply",
    partnerTerms: stored.partnerTerms,
  });
  beforeEach(() => {
    persist.mockClear();
    clear.mockClear();
    read.mockReset();
  });

  test("applies the partner terms the store holds, compared against the secret it read", async () => {
    read.mockResolvedValue({ termsProposal: stored });
    await applyManagedTermsProposal("id", stored.proposedAt, decision);
    expect(persist).toHaveBeenCalledWith(
      "id",
      { scope: "apply", partnerTerms: stored.partnerTerms },
      "secret-read",
      decision.exchangeFile,
      stored.proposedAt,
    );
    expect(clear).not.toHaveBeenCalled();
  });

  test("refuses and keeps the proposal when the secret changed before the write", async () => {
    read.mockResolvedValue({ termsProposal: stored });
    const changed = new ManagedExchangeSecretChangedError("id");
    persist.mockRejectedValueOnce(changed);
    await expect(
      applyManagedTermsProposal("id", stored.proposedAt, decision),
    ).rejects.toBe(changed);
    expect(clear).not.toHaveBeenCalled();
  });

  test("refuses, and keeps the proposal, where a key has no column", async () => {
    read.mockResolvedValue({ termsProposal: stored });
    await expect(
      applyManagedTermsProposal("id", stored.proposedAt, {
        ...decision,
        acceptable: false,
      }),
    ).rejects.toMatchObject({ refusal: "columns" });
    expect(persist).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  test("refuses and writes nothing when the exchange is gone", async () => {
    vi.mocked(getManagedExchange).mockResolvedValueOnce(undefined);
    read.mockResolvedValue({ termsProposal: stored });
    await expect(
      applyManagedTermsProposal("id", stored.proposedAt, decision),
    ).rejects.toBeInstanceOf(ManagedTermsProposalNotStoredError);
    expect(persist).not.toHaveBeenCalled();
  });

  test("declining drops the proposal and writes nothing to the stored exchange", async () => {
    await declineManagedTermsProposal("id", stored.proposedAt);
    expect(clear).toHaveBeenCalledWith("id", stored.proposedAt);
    expect(persist).not.toHaveBeenCalled();
  });

  test("refuses and writes nothing when no proposal is stored", async () => {
    read.mockResolvedValue({});
    await expect(
      applyManagedTermsProposal("id", stored.proposedAt, decision),
    ).rejects.toBeInstanceOf(ManagedTermsProposalNotStoredError);
    expect(persist).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  test("refuses and writes nothing when another proposal replaced the one shown", async () => {
    read.mockResolvedValue({
      termsProposal: { ...stored, proposedAt: "2026-09-30T02:00:00.000Z" },
    });
    await expect(
      applyManagedTermsProposal("id", stored.proposedAt, decision),
    ).rejects.toBeInstanceOf(ManagedTermsProposalNotStoredError);
    expect(persist).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });
});

describe("the matched-key column a partner's terms change turns off", () => {
  const namingTheKey = (): ManagedExchangeRecord => {
    const record = acceptorRecord();
    return {
      ...record,
      exchangeFile: { ...record.exchangeFile, includeMatchingKey: true },
    };
  };
  const singlePassTerms: LinkageTerms = {
    ...partnerTerms,
    linkageStrategy: "single-pass",
  };
  const singlePassChange = {
    delta: validateCompatibility(aTerms, singlePassTerms).delta,
    partnerTerms: singlePassTerms,
    adoptedTerms: deriveAcceptedLinkageTerms(singlePassTerms, "Agency B"),
    continuable: false,
  } satisfies TermsChange;
  const TURNED_OFF_NOTICE =
    "This change also turns off the setting to show which matching key " +
    "made each match, because the new terms try all keys at " +
    "once, where the party that sends its records first is not told " +
    "which key matched.";

  test("the kept proposal's panel says applying it turns the key off, and why", () => {
    const reason = matchingKeyTurnedOffByWrite(namingTheKey(), {
      scope: "apply",
      partnerTerms: singlePassTerms,
    });
    expect(reason).toBe("single-pass");
    expect(termsLead("kept", true, reason)).toBe(
      `${termsLead("kept", true)} ${TURNED_OFF_NOTICE}`,
    );
    expect(termsLead("kept", false, reason)).toBe(termsLead("kept", false));
    expect(TURNED_OFF_NOTICE).toBe(
      matchingKeyTurnedOffNotice("single-pass", "will"),
    );
  });

  test("an attended run's question says accepting turns the key off, and why", () => {
    const reason = matchingKeyTurnedOffByWrite(
      namingTheKey(),
      managedTermsChangeWrite(singlePassChange),
    );
    expect(reason).toBe("single-pass");
    expect(termsLead("run-stops", true, reason)).toBe(
      `${termsLead("run-stops", true)} ${TURNED_OFF_NOTICE}`,
    );
  });

  test("names nothing where the exchange does not name the key or the terms keep it", () => {
    expect(
      matchingKeyTurnedOffByWrite(acceptorRecord(), {
        scope: "apply",
        partnerTerms: singlePassTerms,
      }),
    ).toBeUndefined();
    expect(
      matchingKeyTurnedOffByWrite(
        namingTheKey(),
        managedTermsChangeWrite(changeFor(acceptorRecord())),
      ),
    ).toBeUndefined();
    expect(
      matchingKeyTurnedOffByWrite(namingTheKey(), {
        scope: "apply",
        partnerTerms,
      }),
    ).toBeUndefined();
  });

  test("names nothing for a change the write refuses, which reports its own refusal", () => {
    const record = namingTheKey();
    const { identity: _identity, ...linkageTerms } =
      record.exchangeFile.linkageTerms;
    const unnamed: ManagedExchangeRecord = {
      ...record,
      exchangeFile: { ...record.exchangeFile, linkageTerms },
    };
    const write = { scope: "apply", partnerTerms: singlePassTerms } as const;
    expect(() => applyManagedExchangeTermsChange(unnamed, write)).toThrow();
    expect(matchingKeyTurnedOffByWrite(unnamed, write)).toBeUndefined();
  });
});

describe("the run's answer to a partner terms change", () => {
  const persist = vi.mocked(persistManagedRunTermsChange);
  const keep = vi.mocked(recordManagedExchangeTermsProposal);
  const clear = vi.mocked(clearManagedExchangeTermsProposal);
  beforeEach(() => {
    persist.mockClear();
    keep.mockClear();
    clear.mockClear();
  });

  const headerOver = (
    { exchangeFile }: ManagedExchangeRecord,
    columns: ReadonlyArray<string>,
  ) => managedInputHeaderOf(exchangeFile, columns, () => []);

  /** What the run compares the stored terms with: the terms it read when it
   * took the lock. */
  function expectation() {
    return {
      id: "id",
      linkageTerms: acceptorRecord().exchangeFile.linkageTerms,
    };
  }

  test("attended, accepting writes the terms the run continues under", async () => {
    const change = changeFor(acceptorRecord());
    const takenOn = vi.fn();
    const expected = expectation();
    await managedTermsChangeHandler(
      expected,
      () => Promise.resolve(true),
      takenOn,
    )(change);
    expect(persist).toHaveBeenCalledWith(
      expected,
      { scope: "run", adoptedTerms: change.adoptedTerms, partnerTerms },
      undefined,
    );
    expect(takenOn).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledWith("id", undefined);
    expect(keep).not.toHaveBeenCalled();
    // The run's later terms writes compare against what this one stored.
    expect(expected.linkageTerms).toEqual(change.adoptedTerms);
  });

  test("attended, accepting a change the run cannot continue under applies it as it was shown", async () => {
    const record = acceptorRecord();
    const change = changeFor(record, false);
    const expected = expectation();
    const header = headerOver(record, LINKAGE_COLUMNS);
    await managedTermsChangeHandler(
      expected,
      () => Promise.resolve(true),
      undefined,
      undefined,
      () => ({ record, header }),
    )(change);
    const write = {
      scope: "apply",
      partnerTerms,
      header,
      atRun: true,
    } as const;
    expect(persist).toHaveBeenCalledWith(
      expected,
      write,
      applyManagedExchangeTermsChange(record, write).exchangeFile,
    );
    expect(keep).not.toHaveBeenCalled();
  });

  test.each([
    ["kept", undefined, TERMS_CHANGE_NOT_SAVED_REASON],
    [
      "refused naming the store failure where it cannot be kept",
      new Error("the quota is exhausted"),
      `${TERMS_CHANGE_NOT_SAVED_REASON}; ${TERMS_CHANGE_NOT_KEPT_REASON}: ` +
        "the quota is exhausted",
    ],
  ])(
    "attended, an accepted change the run stops for that is not written is %s, never declined",
    async (_, keepFailure, reason) => {
      persist.mockResolvedValueOnce(undefined);
      if (keepFailure !== undefined) keep.mockRejectedValueOnce(keepFailure);
      const record = acceptorRecord();
      const change = changeFor(record, false);
      const at = new Date("2026-09-29T02:00:00.000Z");
      const takenOn = vi.fn();
      const refused = await managedTermsChangeHandler(
        expectation(),
        () => Promise.resolve(true),
        takenOn,
        () => at,
        () => ({ record, header: headerOver(record, LINKAGE_COLUMNS) }),
      )(change).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(TermsChangeRefusedError);
      expect((refused as Error).message).toBe(reason);
      expect(keep).toHaveBeenCalledExactlyOnceWith(
        "id",
        managedTermsProposalFor(change, at),
      );
      expect(takenOn).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
    },
  );

  test("attended, a change the run stops for is kept and refused where its input is not at hand", async () => {
    const ask = vi.fn(() => Promise.resolve(true));
    await expect(
      managedTermsChangeHandler(
        expectation(),
        ask,
      )(changeFor(acceptorRecord(), false)),
    ).rejects.toThrow(TERMS_CHANGE_NOT_SUPPLIED_REASON);
    expect(ask).toHaveBeenCalledWith(
      expect.anything(),
      { error: expect.any(Error) },
      true,
      undefined,
    );
    expect(keep).toHaveBeenCalledOnce();
    expect(persist).not.toHaveBeenCalled();
  });

  test("attended, accepting over terms the operator wrote during the run writes nothing and lets the run go on", async () => {
    persist.mockResolvedValueOnce(undefined);
    const takenOn = vi.fn();
    const expected = expectation();
    const before = expected.linkageTerms;

    await expect(
      managedTermsChangeHandler(
        expected,
        () => Promise.resolve(true),
        takenOn,
      )(changeFor(acceptorRecord())),
    ).resolves.toBeUndefined();

    expect(takenOn).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(expected.linkageTerms).toBe(before);
  });

  test.each([
    { name: "a no", continuable: true, answer: false },
    {
      name: "an answer to a change that cannot be accepted",
      continuable: false,
      answer: false,
    },
    {
      name: "a yes the store does not take on",
      continuable: false,
      answer: true,
      covered: true,
    },
  ])(
    "attended, records $name as a terms change where a stop follows, and as cancelled where a stop answers",
    async ({ continuable, answer, covered }) => {
      const record = acceptorRecord();
      const inputOf = covered
        ? () => ({ record, header: headerOver(record, LINKAGE_COLUMNS) })
        : undefined;
      for (const [stopAnswers, failureKind] of [
        [false, "terms-change"],
        [true, "cancelled"],
      ] as const) {
        const stop = new AbortController();
        if (covered && !stopAnswers)
          persist.mockImplementationOnce(() => {
            stop.abort();
            return Promise.resolve(undefined);
          });
        const refused = await managedTermsChangeHandler(
          expectation(),
          () => {
            if (!stopAnswers) return Promise.resolve(answer);
            stop.abort();
            return Promise.resolve(false);
          },
          undefined,
          undefined,
          inputOf,
          stop.signal,
        )(changeFor(record, continuable)).catch((error: unknown) => error);
        stop.abort();

        expect(refused).toBeInstanceOf(TermsChangeRefusedError);
        expect(
          rerunFailureLastRun(refused, 0, stop.signal.aborted, true),
        ).toMatchObject({ failureKind });
      }
    },
  );

  test("unattended, a run stopped as it keeps the change is recorded as cancelled", async () => {
    const stop = new AbortController();
    keep.mockImplementationOnce(() => {
      stop.abort();
      return Promise.resolve();
    });
    const refused = await managedTermsChangeHandler(
      expectation(),
      undefined,
      undefined,
      undefined,
      undefined,
      stop.signal,
    )(changeFor(acceptorRecord())).catch((error: unknown) => error);

    expect(
      rerunFailureLastRun(refused, 0, stop.signal.aborted, true),
    ).toMatchObject({ failureKind: "cancelled" });
  });

  test("attended, declining refuses and writes nothing", async () => {
    const change = changeFor(acceptorRecord());
    const refusal = managedTermsChangeHandler(expectation(), () =>
      Promise.resolve(false),
    )(change);
    await expect(refusal).rejects.toBeInstanceOf(TermsChangeRefusedError);
    await expect(refusal).rejects.toThrow(TERMS_CHANGE_DECLINED_REASON);
    expect(persist).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
  });

  /** A change adding a phone number to what is matched on, over a stored
   * exchange that states its cleaning. */
  function phoneChange() {
    const record = acceptorRecord();
    record.exchangeFile.standardization = getDefaultStandardization(
      OWN_METADATA,
      record.exchangeFile.linkageTerms,
    );
    const withPhone: LinkageTerms = {
      ...partnerTerms,
      linkageFields: [
        ...partnerTerms.linkageFields,
        { name: "phone", type: "phone_number" },
      ],
      linkageKeys: [
        ...partnerTerms.linkageKeys,
        { name: "phone", elements: [{ field: "phone" }] },
      ],
    };
    const change: TermsChange = {
      ...changeFor(record, false),
      partnerTerms: withPhone,
    };
    return { record, change };
  }

  test("attended, a change the input file has no column for is kept, then told, and refused whatever the answer", async () => {
    const { record, change } = phoneChange();
    const at = new Date("2026-09-29T02:00:00.000Z");
    const header = headerOver(record, LINKAGE_COLUMNS);
    for (const answer of [true, false]) {
      keep.mockClear();
      const ask = vi.fn(() => {
        expect(keep).toHaveBeenCalledOnce();
        return Promise.resolve(answer);
      });
      const refusal = managedTermsChangeHandler(
        expectation(),
        ask,
        undefined,
        () => at,
        () => ({ record, header }),
      )(change);
      await expect(refusal).rejects.toBeInstanceOf(TermsChangeRefusedError);
      await expect(refusal).rejects.toThrow(TERMS_CHANGE_NOT_SUPPLIED_REASON);
      expect(ask).toHaveBeenCalledWith(
        change,
        {
          decision: expect.objectContaining({
            acceptable: false,
            missing: [{ field: { name: "phone", type: "phone_number" } }],
          }),
        },
        true,
        { record, header },
      );
      expect(keep).toHaveBeenCalledWith(
        "id",
        managedTermsProposalFor(change, at),
      );
    }
    expect(persist).not.toHaveBeenCalled();
  });

  test("attended, a change that cannot be accepted or kept is asked about as not kept, and refused naming the store failure", async () => {
    keep.mockRejectedValueOnce(new Error("the quota is exhausted"));
    const { record, change } = phoneChange();
    const header = headerOver(record, LINKAGE_COLUMNS);
    const ask = vi.fn(() => Promise.resolve(false));
    await expect(
      managedTermsChangeHandler(
        expectation(),
        ask,
        undefined,
        undefined,
        () => ({ record, header }),
      )(change),
    ).rejects.toThrow(
      `${TERMS_CHANGE_NOT_SUPPLIED_REASON}; ${TERMS_CHANGE_NOT_KEPT_REASON}: ` +
        "the quota is exhausted",
    );
    expect(ask).toHaveBeenCalledExactlyOnceWith(
      change,
      expect.anything(),
      false,
      { record, header },
    );
  });

  test("attended, accepting a change the input file covers writes the new field's cleaning with it", async () => {
    const { record, change } = phoneChange();
    record.exchangeFile.metadata = [
      ...OWN_METADATA,
      ...inferMetadata(["phone"], []),
    ];
    const header = headerOver(record, [...LINKAGE_COLUMNS, "zip", "phone"]);
    const ask = vi.fn(() => Promise.resolve(true));
    await managedTermsChangeHandler(
      expectation(),
      ask,
      undefined,
      undefined,
      () => ({ record, header }),
    )(change);
    expect(ask).toHaveBeenCalledWith(
      change,
      { decision: expect.objectContaining({ acceptable: true, missing: [] }) },
      false,
      { record, header },
    );
    const [, write] = persist.mock.calls[0];
    expect(
      applyManagedExchangeTermsChange(
        record,
        write,
      ).exchangeFile.standardization?.map(({ output }) => output),
    ).toContain("phone");
  });

  test("unattended, the change is kept for the next visit and the run refused", async () => {
    const change = changeFor(acceptorRecord());
    const at = new Date("2026-09-29T02:00:00.000Z");
    const expected = expectation();
    await expect(
      managedTermsChangeHandler(
        expected,
        undefined,
        undefined,
        () => at,
      )(change),
    ).rejects.toBeInstanceOf(TermsChangeRefusedError);
    expect(keep).toHaveBeenCalledWith(
      "id",
      managedTermsProposalFor(change, at),
    );
    expect(persist).not.toHaveBeenCalled();
  });

  test("unattended, a change the store does not keep still refuses as a terms change, naming the store failure", async () => {
    keep.mockRejectedValueOnce(new Error("the quota is exhausted"));
    const refusal = managedTermsChangeHandler(
      expectation(),
      undefined,
    )(changeFor(acceptorRecord()));
    await expect(refusal).rejects.toBeInstanceOf(TermsChangeRefusedError);
    await expect(refusal).rejects.toThrow(TERMS_CHANGE_UNATTENDED_REASON);
    await expect(refusal).rejects.toThrow(
      `${TERMS_CHANGE_NOT_KEPT_REASON}: the quota is exhausted`,
    );
  });
});

describe("the run's bookkeeping", () => {
  const at = Date.parse("2026-09-29T02:00:00.000Z");

  test.each([
    ["as its own kind", false, "terms-change"],
    ["as cancelled where the run was stopped", true, "cancelled"],
  ])("records a refused terms change %s", (_name, aborted, failureKind) => {
    const refusal = new TermsChangeRefusedError("x", {
      received: { added: ["county"], removed: [] },
      sent: undefined,
      partnerDeduplicate: undefined,
      otherTerms: [],
    });
    expect(rerunFailureLastRun(refusal, at, aborted, true)).toEqual({
      at: new Date(at).toISOString(),
      outcome: "failed",
      failureKind,
      ...(aborted && { stoppedAtTerms: true }),
    });
  });

  test("records nothing for a change the operator took on", () => {
    expect(
      rerunFailureLastRun(
        new ManagedTermsChangeTakenOnError({ cause: undefined }),
        at,
        false,
        true,
      ),
    ).toBeUndefined();
  });
});
