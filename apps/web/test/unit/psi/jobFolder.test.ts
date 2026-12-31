import { describe, expect, test } from "vitest";

import { discardFolderItems } from "@exchange/discardFolder";
import { fetchJobFolder } from "@psi/jobClient/jobFolder";

const FULL = {
  live: false,
  results: true,
  record: true,
  terms: true,
  sharedSecret: true,
  receipt: true,
  log: true,
  input: true,
};

function answering(response: Response | Error): typeof fetch {
  return () =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response);
}

function ask(fetchImpl: typeof fetch) {
  return fetchJobFolder("job", new AbortController().signal, fetchImpl);
}

describe("fetchJobFolder", () => {
  test("a full body is present", async () => {
    expect(await ask(answering(Response.json(FULL)))).toEqual({
      kind: "present",
      ...FULL,
    });
  });

  test("only a 404 is absent", async () => {
    expect(await ask(answering(new Response(null, { status: 404 })))).toEqual({
      kind: "absent",
    });
  });

  test("a fault, a lost connection, or a body missing a field is unanswered", async () => {
    expect(await ask(answering(new Response(null, { status: 500 })))).toEqual({
      kind: "unanswered",
    });
    expect(await ask(answering(new Error("offline")))).toEqual({
      kind: "unanswered",
    });
    const { sharedSecret: _omitted, ...partial } = FULL;
    expect(await ask(answering(Response.json(partial)))).toEqual({
      kind: "unanswered",
    });
    expect(
      await ask(answering(Response.json({ ...FULL, sharedSecret: "yes" }))),
    ).toEqual({ kind: "unanswered" });
  });
});

describe("discardFolderItems", () => {
  test("names each file present by its name on disk, a run's time as <time>", () => {
    expect(discardFolderItems(FULL).map((item) => item.files)).toEqual([
      "alcove-results-<time>.csv",
      "alcove-record-<time>.json and alcove-record-<time>.keys.json",
      "alcove-record-<time>.terms.json",
      ".alcove.key",
      "alcove-receipt-<time>.json",
      "run.log",
      "input.csv",
    ]);
  });

  const RECORD_PAIR = {
    files: "alcove-record-<time>.json and alcove-record-<time>.keys.json",
    what: "the exchange record and its verification keys",
  };
  const onlyRecordFiles = (terms: boolean) => ({
    ...FULL,
    results: false,
    terms,
    sharedSecret: false,
    receipt: false,
    log: false,
    input: false,
  });

  test("a run with no terms file lists the record and its keys alone", () => {
    expect(discardFolderItems(onlyRecordFiles(false))).toEqual([RECORD_PAIR]);
  });

  test("a run with a terms file lists it apart from the record", () => {
    expect(discardFolderItems(onlyRecordFiles(true))).toEqual([
      RECORD_PAIR,
      {
        files: "alcove-record-<time>.terms.json",
        what: "the agreed terms, which this run's record does not hold",
      },
    ]);
  });

  test("lists nothing for an empty folder", () => {
    expect(
      discardFolderItems({
        results: false,
        record: false,
        terms: false,
        sharedSecret: false,
        receipt: false,
        log: false,
        input: false,
      }),
    ).toEqual([]);
  });
});
