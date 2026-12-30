import { afterEach, describe, expect, test, vi } from "vitest";

import {
  fetchJobInputFirstRows,
  fetchJobInputProfile,
  fetchJobInputs,
  fetchJobRendezvous,
  postJobInputCoverage,
  readJobRendezvous,
} from "@psi/jobClient/workInputClient";
import { consoleCoverageProvider } from "@components/useNonEmptyRates";

import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const LISTING = {
  configured: true,
  readable: true,
  files: [
    { name: "clients.csv", sizeBytes: 4096, modifiedAt: 1_700_000_000_000 },
  ],
};

// The wire profile: columnSamples ride as an ordered array of {column, values}
// pairs, which the client validates into a Map.
const PROFILE_WIRE = {
  name: "clients.csv",
  sizeBytes: 4096,
  modifiedAt: 1_700_000_000_000,
  rowCount: 2,
  columns: ["first_name", "dob"],
  sanitizedColumnPositions: [],
  dateInputFormats: [{ column: "dob", format: "MM/DD/YYYY" }],
  columnSamples: [
    { column: "first_name", values: ["Ann"] },
    { column: "dob", values: ["01/02/1990"] },
  ],
};

const READ = {
  reference: { name: "clients.csv" },
};

const STANDARDIZATION: Standardization = [];

describe("fetchJobInputs", () => {
  test("returns the validated listing on a 200", async () => {
    const result = await fetchJobInputs(() =>
      Promise.resolve(jsonResponse(LISTING)),
    );
    expect(result).toEqual({ kind: "listing", listing: LISTING });
  });

  test("keeps whether the input folder is separate, and refuses a non-boolean", async () => {
    const separate = { ...LISTING, separateFromWorkingFolder: true };
    expect(
      await fetchJobInputs(() => Promise.resolve(jsonResponse(separate))),
    ).toEqual({ kind: "listing", listing: separate });
    expect(
      await fetchJobInputs(() =>
        Promise.resolve(
          jsonResponse({ ...LISTING, separateFromWorkingFolder: "yes" }),
        ),
      ),
    ).toEqual({ kind: "error" });
  });

  test("maps a 404 to the API-disabled state (JOB_DATA_ROOT unset)", async () => {
    // The gate 404s when the API is off; the picker renders only on a console
    // build, so a 404 here is by design, not a transient fault.
    expect(
      await fetchJobInputs(() =>
        Promise.resolve(new Response(null, { status: 404 })),
      ),
    ).toEqual({ kind: "disabled" });
  });

  test("maps any other non-2xx to the transient error state", async () => {
    for (const status of [500, 502, 503])
      expect(
        await fetchJobInputs(() =>
          Promise.resolve(new Response(null, { status })),
        ),
      ).toEqual({ kind: "error" });
  });

  test("preserves the unreadable-mount state", async () => {
    const result = await fetchJobInputs(() =>
      Promise.resolve(
        jsonResponse({ configured: true, readable: false, files: [] }),
      ),
    );
    expect(result).toEqual({
      kind: "listing",
      listing: { configured: true, readable: false, files: [] },
    });
  });

  test("defaults an absent readable to true (non-alarming direction)", async () => {
    const result = await fetchJobInputs(() =>
      Promise.resolve(jsonResponse({ configured: true, files: [] })),
    );
    expect(result).toEqual({
      kind: "listing",
      listing: { configured: true, readable: true, files: [] },
    });
  });

  test("rejects a non-boolean readable as a malformed body", async () => {
    expect(
      await fetchJobInputs(() =>
        Promise.resolve(
          jsonResponse({ configured: true, readable: "no", files: [] }),
        ),
      ),
    ).toEqual({ kind: "error" });
  });

  test("maps a malformed body and a network error to error", async () => {
    expect(
      await fetchJobInputs(() =>
        Promise.resolve(jsonResponse({ configured: "yes" })),
      ),
    ).toEqual({ kind: "error" });
    expect(
      await fetchJobInputs(() => Promise.reject(new Error("down"))),
    ).toEqual({ kind: "error" });
  });
});

describe("fetchJobInputFirstRows", () => {
  const FIRST_ROWS = { columns: ["a", "b"], rows: [["1", "2"]] };

  test("asks for the named file by the delimiter chosen", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(jsonResponse(FIRST_ROWS)));
    expect(await fetchJobInputFirstRows("a b.csv", "\t", fetchImpl)).toEqual(
      FIRST_ROWS,
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/jobs/inputs/first-rows?name=a%20b.csv&delimiter=%09",
      { method: "GET" },
    );
  });

  test("rejects a refusal and any body that is not five aligned rows at most", async () => {
    const answers = [
      jsonResponse({ error: "parse_failed" }, 400),
      jsonResponse(null),
      jsonResponse({ columns: ["a"], rows: "1" }),
      jsonResponse({ columns: ["a"], rows: [[1]] }),
      jsonResponse({ columns: ["a", "b"], rows: [["1"]] }),
      jsonResponse({ columns: ["a"], rows: Array(6).fill(["1"]) }),
    ];
    for (const answer of answers)
      await expect(
        fetchJobInputFirstRows("a.csv", undefined, () =>
          Promise.resolve(answer),
        ),
      ).rejects.toThrow("the first rows could not be read");
  });
});

describe("fetchJobInputProfile", () => {
  test("returns the validated profile on a 200 and encodes the name", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(jsonResponse(PROFILE_WIRE)));
    const result = await fetchJobInputProfile("a b.csv", undefined, fetchImpl);
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") throw new Error("expected a profile");
    const { profile } = result;
    expect(profile.name).toBe("clients.csv");
    expect(profile.columns).toEqual(["first_name", "dob"]);
    expect(profile.sanitizedColumnPositions).toEqual([]);
    expect(profile.dateInputFormats).toEqual(new Map([["dob", "MM/DD/YYYY"]]));
    expect(profile.columnSamples).toBeInstanceOf(Map);
    expect(profile.columnSamples.get("first_name")).toEqual(["Ann"]);
    expect(profile.columnSamples.get("dob")).toEqual(["01/02/1990"]);
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/jobs/inputs/profile?name=a%20b.csv",
      { method: "GET" },
    );
  });

  test("states the party's own delimiter as the delimiter parameter", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(jsonResponse(PROFILE_WIRE)));
    await fetchJobInputProfile("clients.csv", "\t", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/jobs/inputs/profile?name=clients.csv&delimiter=%09",
      { method: "GET" },
    );
  });

  test("states no delimiter parameter when the party named none", async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(jsonResponse(PROFILE_WIRE)));
    await fetchJobInputProfile("clients.csv", undefined, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/jobs/inputs/profile?name=clients.csv",
      { method: "GET" },
    );
  });

  test("validates prototype-member column names into ordinary map data", async () => {
    // A column named __proto__/constructor/prototype arrives as an array element, so
    // the validator keys it into a Map with no prototype-setter write and no inherited
    // member resolved on read.
    const wire = {
      ...PROFILE_WIRE,
      columns: ["__proto__", "constructor", "prototype"],
      columnSamples: [
        { column: "__proto__", values: ["a", "b"] },
        { column: "constructor", values: ["c"] },
        { column: "prototype", values: ["d"] },
      ],
    };
    const result = await fetchJobInputProfile("x", undefined, () =>
      Promise.resolve(jsonResponse(wire)),
    );
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") throw new Error("expected a profile");
    const { columnSamples } = result.profile;
    expect(columnSamples.get("__proto__")).toEqual(["a", "b"]);
    expect(columnSamples.get("constructor")).toEqual(["c"]);
    expect(columnSamples.get("prototype")).toEqual(["d"]);
    // No prototype pollution: Object.prototype gained no enumerable key.
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  test("rejects a columnSamples that is not an array of pairs", async () => {
    for (const bad of [
      { ...PROFILE_WIRE, columnSamples: { first_name: ["Ann"] } },
      { ...PROFILE_WIRE, columnSamples: [{ column: "a", values: "Ann" }] },
      { ...PROFILE_WIRE, columnSamples: [{ column: 1, values: ["Ann"] }] },
      { ...PROFILE_WIRE, columnSamples: [{ values: ["Ann"] }] },
    ]) {
      expect(
        await fetchJobInputProfile("x", undefined, () =>
          Promise.resolve(jsonResponse(bad)),
        ),
      ).toEqual({ kind: "unavailable", reason: "unknown" });
    }
  });

  test("rejects a dateInputFormats that is not an array of pairs", async () => {
    const { dateInputFormats: _formats, ...withoutFormats } = PROFILE_WIRE;
    for (const bad of [
      withoutFormats,
      { ...PROFILE_WIRE, dateInputFormats: { dob: "MM/DD/YYYY" } },
      { ...PROFILE_WIRE, dateInputFormats: [{ column: "dob", format: 1 }] },
      { ...PROFILE_WIRE, dateInputFormats: [{ format: "MM/DD/YYYY" }] },
    ]) {
      expect(
        await fetchJobInputProfile("x", undefined, () =>
          Promise.resolve(jsonResponse(bad)),
        ),
      ).toEqual({ kind: "unavailable", reason: "unknown" });
    }
  });

  test("rejects a sanitizedColumnPositions that is not a 1-based position list", async () => {
    // The positions go straight into the operator's notice, so a body that is not
    // a list of positive integers within the header it reports degrades to
    // unavailable rather than composing a sentence naming column 0, column -1,
    // a column past the last one, or more positions than the file has columns.
    for (const bad of [
      { ...PROFILE_WIRE, sanitizedColumnPositions: undefined },
      { ...PROFILE_WIRE, sanitizedColumnPositions: 2 },
      { ...PROFILE_WIRE, sanitizedColumnPositions: ["2"] },
      { ...PROFILE_WIRE, sanitizedColumnPositions: [0] },
      { ...PROFILE_WIRE, sanitizedColumnPositions: [-1] },
      { ...PROFILE_WIRE, sanitizedColumnPositions: [1.5] },
      { ...PROFILE_WIRE, sanitizedColumnPositions: [3] },
      { ...PROFILE_WIRE, sanitizedColumnPositions: [1, 2, 2] },
    ]) {
      expect(
        await fetchJobInputProfile("x", undefined, () =>
          Promise.resolve(jsonResponse(bad)),
        ),
      ).toEqual({ kind: "unavailable", reason: "unknown" });
    }
  });

  test("rejects a position named twice, on a header long enough to hold it", async () => {
    // The two-column body above refuses [1, 2, 2] on its length bound alone, so
    // uniqueness needs a header with room for the repeat: the list identifies
    // columns, and a repeat renders the same number twice in the notice.
    const wide = {
      ...PROFILE_WIRE,
      columns: ["first_name", "dob", "city"],
      columnSamples: [
        ...PROFILE_WIRE.columnSamples,
        { column: "city", values: ["Springfield"] },
      ],
    };
    expect(
      await fetchJobInputProfile("x", undefined, () =>
        Promise.resolve(
          jsonResponse({ ...wide, sanitizedColumnPositions: [1, 2, 2] }),
        ),
      ),
    ).toEqual({ kind: "unavailable", reason: "unknown" });
    // The same list without the repeat is admitted, so the rejection above is
    // the uniqueness rule rather than the wider header failing some other check.
    expect(
      await fetchJobInputProfile("x", undefined, () =>
        Promise.resolve(
          jsonResponse({ ...wide, sanitizedColumnPositions: [1, 2, 3] }),
        ),
      ),
    ).toMatchObject({ kind: "profile" });
  });

  test("passes the reported positions through to the seat", async () => {
    const result = await fetchJobInputProfile("x", undefined, () =>
      Promise.resolve(
        jsonResponse({ ...PROFILE_WIRE, sanitizedColumnPositions: [1, 2] }),
      ),
    );
    expect(result).toMatchObject({ kind: "profile" });
    if (result.kind !== "profile") throw new Error("expected a profile");
    expect(result.profile.sanitizedColumnPositions).toEqual([1, 2]);
  });

  test("maps a 404 to the not_found reason", async () => {
    expect(
      await fetchJobInputProfile("x", undefined, () =>
        Promise.resolve(new Response(null, { status: 404 })),
      ),
    ).toEqual({ kind: "unavailable", reason: "not_found" });
  });

  test("reads each closed profile-fault code off a 400 body", async () => {
    for (const reason of [
      "too_large",
      "spreadsheet",
      "spreadsheet_or_zip",
      "not_a_csv",
      "parse_failed",
    ] as const) {
      expect(
        await fetchJobInputProfile("x", undefined, () =>
          Promise.resolve(jsonResponse({ error: reason }, 400)),
        ),
      ).toEqual({ kind: "unavailable", reason });
    }
  });

  test("degrades an unrecognized or bodiless 400 to unknown", async () => {
    for (const response of [
      jsonResponse({ error: "surprise" }, 400),
      jsonResponse({}, 400),
      new Response(null, { status: 400 }),
    ]) {
      expect(
        await fetchJobInputProfile("x", undefined, () =>
          Promise.resolve(response),
        ),
      ).toEqual({ kind: "unavailable", reason: "unknown" });
    }
  });

  test("maps another non-2xx to unknown", async () => {
    expect(
      await fetchJobInputProfile("x", undefined, () =>
        Promise.resolve(new Response(null, { status: 500 })),
      ),
    ).toEqual({ kind: "unavailable", reason: "unknown" });
  });
});

describe("postJobInputCoverage", () => {
  test("posts the name and standardization, returning the rates on a 200", async () => {
    const rates = [
      {
        output: "name",
        input: "first_name",
        produced: 2,
        total: 2,
        rate: 1,
        unavailable: false,
      },
    ];
    const fetchImpl = vi.fn(() => Promise.resolve(jsonResponse({ rates })));
    const controller = new AbortController();
    const result = await postJobInputCoverage(
      READ,
      STANDARDIZATION,
      controller.signal,
      fetchImpl,
    );
    expect(result).toEqual({ kind: "rates", rates });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(init.body as string)).toEqual({
      name: READ.reference.name,
      standardization: STANDARDIZATION,
    });
  });

  test("passes through that every value of a field was empty, or a column's last four digits", async () => {
    const rates = [
      {
        output: "name",
        input: "first_name",
        produced: 2,
        total: 2,
        rate: 1,
        unavailable: false,
        onlyEmptyValues: true,
      },
      {
        output: "ssn",
        input: "ssn",
        produced: 0,
        total: 2,
        rate: 0,
        unavailable: false,
        lastFourOnly: true,
      },
    ];
    expect(
      await postJobInputCoverage(
        READ,
        STANDARDIZATION,
        new AbortController().signal,
        () => Promise.resolve(jsonResponse({ rates })),
      ),
    ).toEqual({ kind: "rates", rates });
  });

  test("states the party's own delimiter in the sweep body", async () => {
    // The sweep reads the same mounted file the run does, so a coverage rate
    // computed on another reading would report on columns the run never sees.
    const fetchImpl = vi.fn(() => Promise.resolve(jsonResponse({ rates: [] })));
    await postJobInputCoverage(
      { reference: { name: "clients.csv" }, csvDelimiter: ";" },
      STANDARDIZATION,
      new AbortController().signal,
      fetchImpl,
    );
    const [, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(init.body as string)).toEqual({
      name: "clients.csv",
      standardization: STANDARDIZATION,
      csvDelimiter: ";",
    });
  });

  test("classifies a deterministic non-2xx as unavailable", async () => {
    for (const status of [400, 404, 413]) {
      const result = await postJobInputCoverage(
        READ,
        STANDARDIZATION,
        new AbortController().signal,
        () => Promise.resolve(new Response(null, { status })),
      );
      expect(result).toEqual({ kind: "unavailable" });
    }
  });

  test("classifies a 429 or 5xx as transient", async () => {
    for (const status of [429, 500, 503]) {
      const result = await postJobInputCoverage(
        READ,
        STANDARDIZATION,
        new AbortController().signal,
        () => Promise.resolve(new Response(null, { status })),
      );
      expect(result).toEqual({ kind: "transient" });
    }
  });

  test("classifies a network reject as transient, an aborted one as aborted", async () => {
    expect(
      await postJobInputCoverage(
        READ,
        STANDARDIZATION,
        new AbortController().signal,
        () => Promise.reject(new Error("network down")),
      ),
    ).toEqual({ kind: "transient" });

    const aborted = new AbortController();
    aborted.abort();
    expect(
      await postJobInputCoverage(READ, STANDARDIZATION, aborted.signal, () =>
        Promise.reject(new DOMException("aborted", "AbortError")),
      ),
    ).toEqual({ kind: "aborted" });
  });

  test("rejects a body whose entry has a malformed numeric field", async () => {
    // A NaN/undefined numeric that reached the silent-empty gate would fail it OPEN
    // for that field, so a malformed entry degrades the whole body to the unavailable
    // state rather than reporting a false coverage.
    for (const bad of [
      { output: "name", input: "first_name", produced: 2, total: 2 },
      { output: "name", input: "first_name", produced: "2", total: 2, rate: 1 },
      {
        output: "name",
        input: "first_name",
        produced: 2,
        total: 2,
        rate: null,
      },
      {
        output: "name",
        input: "first_name",
        produced: 2,
        total: 2,
        rate: 1,
        unavailable: "no",
      },
      { output: "", input: "first_name", produced: 2, total: 2, rate: 1 },
      {
        output: "name",
        input: "first_name",
        produced: 2,
        total: 2,
        rate: 1,
        onlyEmptyValues: false,
      },
      {
        output: "name",
        input: "first_name",
        produced: 0,
        total: 2,
        rate: 0,
        lastFourOnly: "yes",
      },
    ]) {
      const result = await postJobInputCoverage(
        READ,
        STANDARDIZATION,
        new AbortController().signal,
        () => Promise.resolve(jsonResponse({ rates: [bad] })),
      );
      expect(result).toEqual({ kind: "unavailable" });
    }
  });

  test("accepts an entry that omits the unavailable flag, defaulting it false", async () => {
    const result = await postJobInputCoverage(
      READ,
      STANDARDIZATION,
      new AbortController().signal,
      () =>
        Promise.resolve(
          jsonResponse({
            rates: [
              {
                output: "name",
                input: "first_name",
                produced: 2,
                total: 2,
                rate: 1,
              },
            ],
          }),
        ),
    );
    expect(result).toEqual({
      kind: "rates",
      rates: [
        {
          output: "name",
          input: "first_name",
          produced: 2,
          total: 2,
          rate: 1,
          unavailable: false,
        },
      ],
    });
  });
});

describe("fetchJobRendezvous", () => {
  const noDelay = () => Promise.resolve();

  test("returns a configured mount from a clean 200 without retrying", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        jsonResponse({
          configured: true,
          sharesDataRoot: false,
          locator: "study-a",
          folderName: "study-a",
        }),
      ),
    );
    expect(await fetchJobRendezvous(fetchImpl, 3, noDelay)).toEqual({
      configured: true,
      sharesDataRoot: false,
      locator: "study-a",
      folderName: "study-a",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("classifies a locator with no folder name as unnamed, not as unconfigured", async () => {
    // The mount is usable and the invitation can hold the locator; only the
    // shared folder's own name is missing, which the accept kit degrades on.
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        jsonResponse({
          configured: true,
          sharesDataRoot: false,
          locator: "rendezvous",
        }),
      ),
    );
    expect(await fetchJobRendezvous(fetchImpl, 3, noDelay)).toEqual({
      configured: true,
      sharesDataRoot: false,
      locator: "rendezvous",
    });
  });

  test("drops a malformed folder name rather than printing it as one", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        jsonResponse({
          configured: true,
          sharesDataRoot: false,
          locator: "study-a",
          folderName: 7,
        }),
      ),
    );
    expect(await fetchJobRendezvous(fetchImpl, 3, noDelay)).toEqual({
      configured: true,
      sharesDataRoot: false,
      locator: "study-a",
    });
  });

  test("reads an absent or malformed sharesDataRoot as the shared layout", async () => {
    // The field decides whether the console warns that the partner syncs the
    // folder holding this party's signing key, so a body that does not answer
    // leaves that warning raised rather than silently withheld -- and
    // uncertain, since nothing was established either.
    for (const body of [
      { configured: true, locator: "study-a" },
      { configured: true, locator: "study-a", sharesDataRoot: "no" },
      { configured: true, locator: "study-a", sharesDataRoot: null },
    ]) {
      const fetchImpl = vi.fn(() => Promise.resolve(jsonResponse(body)));
      expect(await fetchJobRendezvous(fetchImpl, 3, noDelay)).toEqual({
        configured: true,
        sharesDataRoot: true,
        sharesDataRootUncertain: true,
        locator: "study-a",
      });
    }
  });

  test("reads an established sharesDataRoot as fact only when the body confirms it", async () => {
    const established = vi.fn(() =>
      Promise.resolve(
        jsonResponse({
          configured: true,
          locator: "study-a",
          sharesDataRoot: true,
          sharesDataRootUncertain: false,
        }),
      ),
    );
    expect(await fetchJobRendezvous(established, 3, noDelay)).toEqual({
      configured: true,
      sharesDataRoot: true,
      sharesDataRootUncertain: false,
      locator: "study-a",
    });

    // A body that says the layout is shared but not that it was established
    // hedges, on the same fail-safe direction.
    const unconfirmed = vi.fn(() =>
      Promise.resolve(
        jsonResponse({
          configured: true,
          locator: "study-a",
          sharesDataRoot: true,
        }),
      ),
    );
    expect(await fetchJobRendezvous(unconfirmed, 3, noDelay)).toEqual({
      configured: true,
      sharesDataRoot: true,
      sharesDataRootUncertain: true,
      locator: "study-a",
    });
  });

  test("reads whether the console has a shared folder of its own, and leaves out a malformed answer", async () => {
    const read = (hasOwnSharedFolder: unknown) =>
      fetchJobRendezvous(
        vi.fn(() =>
          Promise.resolve(
            jsonResponse({
              configured: true,
              locator: "study-a",
              sharesDataRoot: false,
              hasOwnSharedFolder,
            }),
          ),
        ),
        3,
        noDelay,
      );
    for (const answered of [true, false])
      expect((await read(answered)).hasOwnSharedFolder).toBe(answered);
    for (const malformed of [undefined, null, "true", 1])
      expect(await read(malformed)).toEqual({
        configured: true,
        locator: "study-a",
        sharesDataRoot: false,
      });
  });

  describe("where the default signing key is outside the working folder", () => {
    const KEY = {
      folder: "C:\\Users\\dana\\AppData\\Local\\alcove",
      fileName: "alcove-signing-identity.json",
      inSharedFolder: false,
      inSharedFolderUncertain: false,
      alsoInWorkingFolder: false,
    };
    const read = (body: Record<string, unknown>) =>
      fetchJobRendezvous(() => Promise.resolve(jsonResponse(body)), 1, noDelay);

    test.each([
      ["a configured body", { configured: true, locator: "study-a" }],
      ["a body with no shared folder", { configured: false }],
      ["a body stating a problem", { configured: false, problem: "Set it." }],
      ["a configured body naming no locator", { configured: true }],
      [
        "a split body naming no outbound locator",
        { configured: true, locator: "study-a", split: true },
      ],
    ])("keeps it on %s", async (_name, body) => {
      const answer = await read({
        ...body,
        onWindows: true,
        signingFolderIdentity: KEY,
      });
      expect(answer.signingFolderIdentity).toEqual(KEY);
      expect(answer.onWindows).toBe(true);
      const {
        signingFolderIdentity: _key,
        onWindows: _windows,
        ...rest
      } = answer;
      expect(await read(body)).toEqual(rest);
      expect(await read({ ...body, onWindows: true })).toEqual({
        ...rest,
        onWindows: true,
      });
    });

    test("reads a second key and Windows only from a body that says so", async () => {
      for (const [stated, alsoInWorkingFolder] of [
        [true, true],
        [false, false],
        [undefined, false],
        ["yes", false],
      ] as const)
        expect(
          await read({
            configured: false,
            onWindows: stated,
            signingFolderIdentity: { ...KEY, alsoInWorkingFolder: stated },
          }),
        ).toEqual({
          configured: false,
          ...(stated === true && { onWindows: true }),
          signingFolderIdentity: { ...KEY, alsoInWorkingFolder },
        });
    });

    test("reads a sharing answer it cannot confirm as shared and uncertain", async () => {
      for (const [stated, inSharedFolder, inSharedFolderUncertain] of [
        [{ inSharedFolder: true, inSharedFolderUncertain: false }, true, false],
        [{ inSharedFolder: true, inSharedFolderUncertain: true }, true, true],
        [{ inSharedFolder: true }, true, true],
        [{ inSharedFolder: "no", inSharedFolderUncertain: false }, true, true],
        [{}, true, true],
        [{ inSharedFolder: false }, false, false],
      ] as const)
        expect(
          (
            await read({
              configured: false,
              signingFolderIdentity: {
                folder: KEY.folder,
                fileName: KEY.fileName,
                ...stated,
              },
            })
          ).signingFolderIdentity,
        ).toEqual({ ...KEY, inSharedFolder, inSharedFolderUncertain });
    });

    test("drops one that names no folder or no file", async () => {
      for (const malformed of [
        null,
        KEY.folder,
        { ...KEY, folder: "" },
        { ...KEY, folder: 7 },
        { ...KEY, fileName: undefined },
        { ...KEY, fileName: "alcove\\key.json" },
      ])
        expect(
          await read({ configured: false, signingFolderIdentity: malformed }),
        ).toEqual({ configured: false });
    });
  });

  test("tells no answer apart from one with no shared folder, where the caller asks", async () => {
    const answer = (status: number) =>
      readJobRendezvous(
        () => Promise.resolve(jsonResponse({ configured: false }, status)),
        2,
        noDelay,
      );
    expect(await answer(500)).toBeUndefined();
    expect(await answer(200)).toEqual({ configured: false });
  });

  test("treats a configured body naming no locator as unavailable", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(jsonResponse({ configured: true })),
    );
    expect(await fetchJobRendezvous(fetchImpl, 3, noDelay)).toEqual({
      configured: false,
    });
  });

  test("treats a clean 200 unconfigured as definitive (no retry)", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(jsonResponse({ configured: false })),
    );
    expect(await fetchJobRendezvous(fetchImpl, 3, noDelay)).toEqual({
      configured: false,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("retries a failed probe in-page, then fails safe to unconfigured", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 503 })),
    );
    expect(await fetchJobRendezvous(fetchImpl, 3, noDelay)).toEqual({
      configured: false,
      noAnswer: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  test("recovers when a later attempt succeeds", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        jsonResponse({
          configured: true,
          sharesDataRoot: false,
          locator: "study-a",
        }),
      );
    expect(await fetchJobRendezvous(fetchImpl, 3, noDelay)).toEqual({
      configured: true,
      sharesDataRoot: false,
      locator: "study-a",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test("retries a rejected fetch as well", async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new Error("offline")));
    expect(await fetchJobRendezvous(fetchImpl, 2, noDelay)).toEqual({
      configured: false,
      noAnswer: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe("consoleCoverageProvider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function race(promise: Promise<unknown>, ms: number): Promise<string> {
    return Promise.race([
      promise.then(() => "settled"),
      new Promise<string>((resolve) =>
        setTimeout(() => resolve("pending"), ms),
      ),
    ]);
  }

  test("resolves the rates on a clean sweep", async () => {
    const rates = [
      {
        output: "name",
        input: "first_name",
        produced: 2,
        total: 2,
        rate: 1,
        unavailable: false,
      },
    ];
    vi.stubGlobal("fetch", () => Promise.resolve(jsonResponse({ rates })));
    const provider = consoleCoverageProvider(READ);
    await expect(provider.compute(STANDARDIZATION)).resolves.toEqual(rates);
    provider.dispose();
  });

  test("treats a transient 429 like a superseded response: the compute never settles", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(null, { status: 429 })),
    );
    const provider = consoleCoverageProvider(READ);
    expect(await race(provider.compute(STANDARDIZATION), 50)).toBe("pending");
    provider.dispose();
  });

  test("settles a deterministic failure by rejecting rather than hanging", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(null, { status: 400 })),
    );
    const provider = consoleCoverageProvider(READ);
    await expect(provider.compute(STANDARDIZATION)).rejects.toThrow();
    provider.dispose();
  });

  test("aborts the previous in-flight sweep when a new compute starts", () => {
    // Each fetch resolves only after its own signal aborts (so a live sweep never
    // settles on its own), letting the test observe that starting a second compute
    // aborts the first's signal.
    const signals: Array<AbortSignal> = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const signal = init.signal as AbortSignal;
      signals.push(signal);
      return new Promise<Response>(() => {
        /* never settles on its own */
      });
    });
    const provider = consoleCoverageProvider(READ);
    void provider.compute(STANDARDIZATION);
    void provider.compute(STANDARDIZATION);
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    provider.dispose();
    expect(signals[1].aborted).toBe(true);
  });
});
