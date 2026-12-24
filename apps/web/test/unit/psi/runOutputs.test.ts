import { describe, expect, test } from "vitest";

import {
  AGREED_TERMS_VERSION,
  parseAgreedTerms,
} from "@alcove/core/records/agreedTerms";
import {
  buildRunOutputs,
  failedRunRecordOffer,
  recordDownloadUrls,
} from "@psi/runOutputs";
import {
  minimalExchangeResult,
  minimalPreparedExchange,
} from "@alcove/core/testing/minimalExchange";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { serializeDualSignedRecord } from "@alcove/core/records/signedReceipt";

import type { ExchangeResult, PreparedExchange } from "@alcove/core/exchange";
import type { AgreedTerms } from "@alcove/core/records/agreedTerms";
import type { DualSignedRecord } from "@alcove/core/records/signedReceipt";
import type { ObjectUrls } from "@psi/runOutputs";

// A recording ObjectUrls fake: each create hands out a distinct url (or throws
// on the configured call), and both sides log what they were given, so the
// tests can assert the create/revoke pairing without a DOM.
function recordingUrls(options?: { failOnCall?: number }) {
  const created: Array<string> = [];
  const revoked: Array<string> = [];
  const blobs: Array<Blob> = [];
  const urls: ObjectUrls = {
    create: (blob) => {
      if (created.length + 1 === options?.failOnCall)
        throw new Error("createObjectURL refused");
      const url = `blob:test-${created.length + 1}-${blob.type}`;
      created.push(url);
      blobs.push(blob);
      return url;
    },
    revoke: (url) => {
      revoked.push(url);
    },
  };
  return { urls, created, revoked, blobs };
}

// The smallest inputs buildOutputTable accepts: one matched pair (our row 0 to
// the partner's row 5) with one payload column, and an identifier column so
// the CSV's first header is real. `case_worker` is declared but not sent, so
// the two own-column selections resolve to different sets.
const prepared = minimalPreparedExchange({
  metadata: [
    {
      name: "client_id",
      type: "identifier",
      role: "identifier",
      isPayload: false,
    },
    { name: "case_worker", type: "other", role: "linkage", isPayload: false },
    { name: "program_code", type: "other", role: "payload", isPayload: true },
  ],
  linkageTerms: getDefaultLinkageTerms("Run-outputs fixture"),
  rawRows: [{ client_id: "17", case_worker: "Ng", program_code: "A" }],
  rowCount: 1,
});

const PARTNER_TERMS = getDefaultLinkageTerms("Run-outputs partner fixture");

/** The same prepared exchange with the local own-column selection set, the one
 * field the results CSV composition reads beyond the pairing itself. */
function preparedKeeping(
  includeOwnColumns: "disclosed" | "all",
): PreparedExchange {
  return { ...prepared, includeOwnColumns };
}

const agreedTerms: AgreedTerms = {
  version: AGREED_TERMS_VERSION,
  localTerms: prepared.linkageTerms,
  partnerTerms: PARTNER_TERMS,
};

const audit = {
  record: { createdAt: "2026-07-08T14:32:00.000Z" },
  keys: { salts: {} },
  agreedTerms,
} as unknown as NonNullable<ExchangeResult["audit"]>;

function receivedResult(withAudit: boolean): ExchangeResult {
  return minimalExchangeResult({
    associationTable: [[0], [5]],
    partnerTerms: PARTNER_TERMS,
    partnerPayload: { columns: ["program"], rowIndices: [5], rows: [["B"]] },
    audit: withAudit ? audit : undefined,
  });
}

function withheldResult(): ExchangeResult {
  return minimalExchangeResult({
    partnerTerms: PARTNER_TERMS,
    resolvedRole: "sender",
    audit,
  });
}

// A count-only (psi-c) run: no matched pairing for anyone, and the intersection size
// as the party's whole result. The PSI seat decides whether the count was computed
// here (the receiver) or arrived as the partner's report (the sender).
function countOnlyResult(resolvedRole: "receiver" | "sender"): ExchangeResult {
  return minimalExchangeResult({
    intersectionCount: 4,
    partnerTerms: PARTNER_TERMS,
    resolvedRole,
    audit,
  });
}

describe("buildRunOutputs", () => {
  test("a received result yields the results url, count, and timestamped record pair", () => {
    const { urls, created, revoked } = recordingUrls();
    const outputs = buildRunOutputs(receivedResult(true), prepared, urls);

    expect(outputs.kind).toBe("matched");
    expect(outputs.kind === "matched" && outputs.resultsUrl).toBe(created[0]);
    expect(outputs.matchedRecordCount).toBe(1);
    expect(outputs.record).toEqual({
      recordUrl: created[1],
      recordFileName: "alcove-record-2026-07-08T14-32-00-000Z.json",
      keysUrl: created[2],
      keysFileName: "alcove-record-2026-07-08T14-32-00-000Z.keys.json",
      terms: {
        url: created[3],
        fileName: "alcove-record-2026-07-08T14-32-00-000Z.terms.json",
      },
    });
    expect(created).toHaveLength(4);
    expect(revoked).toEqual([]);
  });

  test("the agreed-terms download is the file the CLI writes beside its record", async () => {
    const { urls, blobs } = recordingUrls();
    const outputs = buildRunOutputs(withheldResult(), prepared, urls);

    // Named for the record as receipt verify derives the name, and holding
    // both parties' terms in the shape it parses.
    const record = outputs.record;
    expect(record?.terms?.fileName).toBe(
      record?.recordFileName.replace(/\.json$/, ".terms.json"),
    );
    const text = await blobs[2].text();
    expect(text.endsWith("}\n")).toBe(true);
    expect(parseAgreedTerms(JSON.parse(text))).toEqual(agreedTerms);
    expect(record === undefined ? [] : recordDownloadUrls(record)).toEqual([
      record?.recordUrl,
      record?.keysUrl,
      record?.terms?.url,
    ]);
  });

  test("a withheld result offers the record but no results url", () => {
    const { urls, created } = recordingUrls();
    const outputs = buildRunOutputs(withheldResult(), prepared, urls);

    expect(outputs.kind).toBe("withheld");
    expect(outputs.matchedRecordCount).toBeUndefined();
    expect(outputs.record?.recordUrl).toBe(created[0]);
    expect(created).toHaveLength(3);
  });

  test("a count-only result yields the counted shape with no results blob", () => {
    const { urls, created } = recordingUrls();
    const outputs = buildRunOutputs(
      countOnlyResult("receiver"),
      prepared,
      urls,
    );

    // The count-only receiver got exactly what its terms promised, so nothing was
    // withheld from it -- reporting it as withheld would state the opposite.
    expect(outputs.kind).toBe("counted");
    expect(outputs.kind === "counted" && outputs.intersectionCount).toBe(4);
    // The completion headline states the count off the counted shape's own field,
    // so restating it as a matched-row figure would print the same number twice.
    expect(outputs.matchedRecordCount).toBeUndefined();
    // No pairing exists to write, so no results blob is created at all: the
    // urls handed out are the record pair and its agreed terms.
    expect(created).toHaveLength(3);
    expect(outputs.record?.recordUrl).toBe(created[0]);
  });

  test("the counted shape marks a count that arrived as the partner's report", () => {
    // The seat that computed the count and the seat that was handed one must not
    // render alike: only the latter's number is the partner's word.
    const { urls } = recordingUrls();
    expect(
      buildRunOutputs(countOnlyResult("receiver"), prepared, urls),
    ).toMatchObject({ kind: "counted", countReportedByPartner: false });
    expect(
      buildRunOutputs(countOnlyResult("sender"), prepared, urls),
    ).toMatchObject({ kind: "counted", countReportedByPartner: true });
  });

  test("a matched result includes the run's own entity-cluster summary", () => {
    // The completion panel states how the closure grouped the pairs, so the
    // summary is written on the matched outputs rather than recomputed there. A
    // run that reported none leaves the field absent, which is every
    // cardinality but the both-sided one.
    const entityClusters = {
      clusterCount: 1,
      localRows: 2,
      partnerRows: 2,
      shapes: [
        { localRows: 2, partnerRows: 2, distinctValues: 2, clusters: 1 },
      ],
    };
    expect(
      buildRunOutputs(
        { ...receivedResult(true), entityClusters },
        prepared,
        recordingUrls().urls,
      ),
    ).toMatchObject({ kind: "matched", entityClusters });
    expect(
      buildRunOutputs(receivedResult(true), prepared, recordingUrls().urls),
    ).toMatchObject({ kind: "matched", entityClusters: undefined });
  });

  test("a throw after the results url was created revokes it before propagating", () => {
    const { urls, created, revoked } = recordingUrls({ failOnCall: 2 });

    expect(() => buildRunOutputs(receivedResult(true), prepared, urls)).toThrow(
      "createObjectURL refused",
    );
    expect(created).toHaveLength(1);
    expect(revoked).toEqual([created[0]]);
  });

  test("no own-column selection writes the partner's values alone", async () => {
    const { urls, blobs } = recordingUrls();
    buildRunOutputs(receivedResult(false), prepared, urls);

    expect(await blobs[0].text()).toBe(
      "client_id,partner_row,program\n17,5,B\n",
    );
  });

  test("a selection adds this party's own columns after the partner's", async () => {
    const { urls, blobs } = recordingUrls();
    buildRunOutputs(receivedResult(false), preparedKeeping("all"), urls);

    // The identifier heads the row already, so `all` adds the two columns after
    // it, and they land after the partner's payload column.
    expect(await blobs[0].text()).toBe(
      "client_id,partner_row,program,case_worker,program_code\n17,5,B,Ng,A\n",
    );
  });

  test("the disclosed selection adds only the columns this party sends", async () => {
    const { urls, blobs } = recordingUrls();
    buildRunOutputs(receivedResult(false), preparedKeeping("disclosed"), urls);

    // case_worker is declared but not sent, so it is outside this selection.
    expect(await blobs[0].text()).toBe(
      "client_id,partner_row,program,program_code\n17,5,B,A\n",
    );
  });

  test("a run that reported each pair's key writes matched_on_key last", async () => {
    const { urls, blobs } = recordingUrls();
    buildRunOutputs(
      { ...receivedResult(false), matchedKeyOfPair: ["SSN + LN + DOB"] },
      preparedKeeping("all"),
      urls,
    );

    expect(await blobs[0].text()).toBe(
      "client_id,partner_row,program,case_worker,program_code,matched_on_key\n" +
        "17,5,B,Ng,A,SSN + LN + DOB\n",
    );
  });

  test("a result longer than one encoded piece is written whole", async () => {
    // 3,000 rows of 500 two-byte characters: the CSV is built and encoded in
    // pieces, and the file must be the rows in order, whatever the cuts. Only
    // row 0 is one of this party's rows, so the others are named by index.
    const count = 3_000;
    const value = (row: number) => `${row}:${"é".repeat(500)}`;
    const indices = Array.from({ length: count }, (_unused, row) => row);
    const { urls, blobs } = recordingUrls();
    buildRunOutputs(
      minimalExchangeResult({
        associationTable: [indices, indices],
        partnerTerms: PARTNER_TERMS,
        partnerPayload: {
          columns: ["program"],
          rowIndices: indices,
          rows: indices.map((row) => [value(row)]),
        },
      }),
      prepared,
      urls,
    );

    expect(await blobs[0].text()).toBe(
      "client_id,partner_row,program\n" +
        indices
          .map((row) => `${row === 0 ? 17 : row},${row},${value(row)}\n`)
          .join(""),
    );
  });

  test("the result is written with the delimiter the input was read by", async () => {
    const { urls, blobs } = recordingUrls();
    buildRunOutputs(receivedResult(false), prepared, urls, "|");

    expect(await blobs[0].text()).toBe(
      "client_id|partner_row|program\n17|5|B\n",
    );
  });

  test("a value holding the chosen delimiter is quoted against it, not the comma", async () => {
    const { urls, blobs } = recordingUrls();
    const result = receivedResult(false);
    buildRunOutputs(
      {
        ...result,
        partnerPayload: {
          columns: ["program"],
          rowIndices: [5],
          rows: [["B|C"]],
        },
      },
      prepared,
      urls,
      "|",
    );

    // Quoted because it holds the delimiter this file is joined with; a comma
    // in the same cell would not be, since a comma ends no field here.
    expect(await blobs[0].text()).toBe(
      'client_id|partner_row|program\n17|5|"B|C"\n',
    );
  });

  test("a result without an audit pair omits the record downloads", () => {
    const { urls, created, revoked } = recordingUrls();
    const outputs = buildRunOutputs(receivedResult(false), prepared, urls);

    expect(outputs.record).toBeUndefined();
    expect(outputs.kind === "matched" && outputs.resultsUrl).toBe(created[0]);
    expect(created).toHaveLength(1);
    expect(revoked).toEqual([]);
  });

  test("a signed run offers its receipt under the record's stamp, with both fingerprints", async () => {
    const { urls, created, blobs } = recordingUrls();
    const record = { version: "alcove-signed-receipt/v1" } as DualSignedRecord;
    const outputs = buildRunOutputs(
      receivedResult(true),
      prepared,
      urls,
      undefined,
      { record, ownFingerprint: "own-fp", partnerFingerprint: "partner-fp" },
    );

    expect(outputs.receipt).toEqual({
      receiptUrl: created[4],
      receiptFileName: "alcove-receipt-2026-07-08T14-32-00-000Z.json",
      ownFingerprint: "own-fp",
      partnerFingerprint: "partner-fp",
    });
    expect(await blobs[4]?.text()).toBe(serializeDualSignedRecord(record));
  });

  test("an unsigned run offers no receipt", () => {
    const { urls } = recordingUrls();
    const outputs = buildRunOutputs(receivedResult(true), prepared, urls);

    expect(outputs.receipt).toBeUndefined();
  });
});

describe("failedRunRecordOffer", () => {
  const terminatedAudit = {
    record: {
      createdAt: "2026-07-08T14:32:00.000Z",
      outcome: "receipt-swap-terminated",
      certificateMismatchObserved: true,
    },
    keys: { salts: {} },
    agreedTerms,
  } as unknown as NonNullable<ExchangeResult["audit"]>;

  test("offers the record pair with the outcome and marker the record states", async () => {
    const { urls, created, revoked, blobs } = recordingUrls();

    const offer = failedRunRecordOffer(terminatedAudit, urls);

    expect(offer).toEqual({
      kind: "available",
      outcome: "receipt-swap-terminated",
      recordCertificateMismatchObserved: true,
      downloads: {
        recordUrl: created[0],
        recordFileName: "alcove-record-2026-07-08T14-32-00-000Z.json",
        keysUrl: created[1],
        keysFileName: "alcove-record-2026-07-08T14-32-00-000Z.keys.json",
        terms: {
          url: created[2],
          fileName: "alcove-record-2026-07-08T14-32-00-000Z.terms.json",
        },
      },
    });
    expect(await blobs[0].text()).toContain("receipt-swap-terminated");
    expect(revoked).toEqual([]);
  });

  test("a throw after the record url was created revokes it before propagating", () => {
    const { urls, created, revoked } = recordingUrls({ failOnCall: 2 });

    expect(() => failedRunRecordOffer(terminatedAudit, urls)).toThrow(
      "createObjectURL refused",
    );
    expect(created).toHaveLength(1);
    expect(revoked).toEqual(created);
  });
});
