import { describe, expect, test } from "vitest";
import PSI from "@openmined/psi.js";

import {
  inferMetadata,
  inferredRecordIdentifierStatement,
} from "@alcove/linkage-terms/metadata";
import type {
  Metadata,
  MetadataInferenceMode,
} from "@alcove/linkage-terms/metadata";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import {
  prepareForExchange,
  resolveExchangeInputs,
  runExchange,
} from "../src/exchange.ts";
import { buildOutputTable, preparePayload } from "../src/payloadExchange.ts";
import { withCommonIdAsRowLabel } from "@alcove/standardization/standardization";

const psiLibrary = await PSI();

const NAME_TERMS: LinkageTerms = {
  version: "1.0.0",
  identity: "Agency A",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "last_name", type: "last_name" },
    { name: "first_name", type: "first_name" },
  ],
  linkageKeys: [
    {
      name: "full name",
      elements: [{ field: "last_name" }, { field: "first_name" }],
    },
  ],
};

const COMMON_ID_TERMS: LinkageTerms = {
  ...NAME_TERMS,
  linkageFields: [
    ...NAME_TERMS.linkageFields,
    { name: "member_number", type: "common_id" },
  ],
  linkageKeys: [
    {
      name: "member number + last name",
      elements: [{ field: "member_number" }, { field: "last_name" }],
    },
  ],
};

const NAMES = ["first_name", "last_name"];

/** The column a run over `columns` labels its result rows by, if any. */
function labelOf(
  columns: Array<string>,
  terms: LinkageTerms,
  mode: MetadataInferenceMode = "declaredOnly",
): string | undefined {
  return resolveExchangeInputs(
    { linkageTerms: terms },
    undefined,
    columns,
    [],
    mode,
  ).metadata.find((column) => column.role === "identifier")?.name;
}

const MODES: ReadonlyArray<MetadataInferenceMode> = ["declaredOnly", "direct"];

describe("a run whose file's only ID is a common ID it does not match on", () => {
  const columns = [...NAMES, "Medicaid ID", "notes"];
  const rows = [
    {
      first_name: "Carol",
      last_name: "Brown",
      "Medicaid ID": "MCD-111-A",
      notes: "seen in May",
    },
    {
      first_name: "Frank",
      last_name: "Taylor",
      "Medicaid ID": "MCD-222-B",
      notes: "seen in June",
    },
  ];
  const partnerRows = [
    { first_name: "Frank", last_name: "Taylor" },
    { first_name: "Carol", last_name: "Brown" },
  ];

  test.each(MODES)(
    "its result is headed by that column, which the partner is neither sent nor told of (%s inference)",
    async (mode) => {
      const prepared = prepareForExchange(
        { linkageTerms: NAME_TERMS },
        "Agency A",
        rows,
        columns,
        [],
        mode,
      );
      const partner = prepareForExchange(
        { linkageTerms: { ...NAME_TERMS, identity: "Agency B" } },
        "Agency B",
        partnerRows,
        NAMES,
      );
      const [connection, partnerConnection] = createMessagePipe();
      const sent: Array<unknown> = [];
      const recording: MessageConnection = {
        send: async (data) => {
          sent.push(data);
          await connection.send(data);
        },
        receive: (timeoutMs) => connection.receive(timeoutMs),
        close: () => connection.close(),
      };
      const [own, theirs] = await Promise.all([
        runExchange(recording, "initiator", prepared, { psiLibrary }),
        runExchange(partnerConnection, "responder", partner, { psiLibrary }),
      ]);

      const { headers, rows: resultRows } = buildOutputTable(
        own.associationTable!,
        rows,
        prepared.metadata,
        own.partnerPayload!,
      );
      expect(headers).toEqual(["Medicaid ID", "partner_row"]);
      expect([...resultRows].sort()).toEqual([
        ["MCD-111-A", "1"],
        ["MCD-222-B", "0"],
      ]);

      const disclosed = mode === "direct" ? ["notes"] : [];
      expect(theirs.partnerPayload?.columns ?? []).toEqual(disclosed);
      expect(
        theirs.partnerTerms.payload?.send?.map(({ name }) => name),
      ).toEqual(disclosed);

      // The last assertion of the two is the control: the same search finds
      // what the direct run does send.
      const frames = sent
        .map((frame) =>
          ArrayBuffer.isView(frame)
            ? Buffer.from(
                frame.buffer,
                frame.byteOffset,
                frame.byteLength,
              ).toString("latin1")
            : JSON.stringify(frame),
        )
        .join("\n");
      for (const text of ["Medicaid", "MCD-111-A", "MCD-222-B", "MCD111A"])
        expect(frames).not.toContain(text);
      expect(frames.includes("seen in May")).toBe(mode === "direct");
    },
  );

  test.each(MODES)("its payload lacks the column (%s inference)", (mode) => {
    const { metadata } = resolveExchangeInputs(
      { linkageTerms: NAME_TERMS },
      undefined,
      columns,
      [],
      mode,
    );
    const inferred = inferMetadata(columns, [], { mode });
    const table: [Array<number>, Array<number>] = [
      [0, 1],
      [1, 0],
    ];
    const payload = preparePayload(rows, metadata, table);
    expect(payload).toEqual(preparePayload(rows, inferred, table));
    expect(JSON.stringify(payload)).not.toMatch(/Medicaid|MCD/);
  });

  test.each(MODES)("its display names the column (%s inference)", (mode) => {
    const { metadata } = resolveExchangeInputs(
      { linkageTerms: NAME_TERMS },
      undefined,
      columns,
      [],
      mode,
    );
    expect(inferredRecordIdentifierStatement(metadata)).toBe(
      "Medicaid ID, the first id column in your file",
    );
  });
});

describe("which column labels the rows", () => {
  test.each([["Medicaid ID"], ["CIN"], ["common_id"], ["Common ID"]])(
    "%j does as the file's only ID, and does not where the terms match on it",
    (name) => {
      for (const mode of MODES) {
        expect(labelOf([...NAMES, name], NAME_TERMS, mode)).toBe(name);
        expect(labelOf([...NAMES, name], COMMON_ID_TERMS, mode)).toBe(
          undefined,
        );
      }
    },
  );

  test("the default terms, which match on no common ID, leave it to label the rows", () => {
    const { metadata } = resolveExchangeInputs(
      {},
      "Agency A",
      [...NAMES, "dob", "CIN"],
      [],
      "direct",
    );
    expect(metadata.find(({ name }) => name === "CIN")?.role).toBe(
      "identifier",
    );
  });

  test.each([["client_id"], ["case_number"]])(
    "%j does where the file has it beside a common ID, in either order",
    (other) => {
      for (const mode of MODES)
        for (const ids of [
          ["Medicaid ID", other],
          [other, "Medicaid ID"],
        ])
          expect(labelOf([...NAMES, ...ids], NAME_TERMS, mode)).toBe(other);
    },
  );

  test("no column does where the file has two common IDs and no other ID", () => {
    for (const mode of MODES)
      expect(labelOf([...NAMES, "CIN", "Medicaid ID"], NAME_TERMS, mode)).toBe(
        undefined,
      );
  });
});

describe("withCommonIdAsRowLabel over a metadata block", () => {
  const names: Metadata = [
    { name: "first", type: "first_name", role: "linkage", isPayload: false },
    { name: "last", type: "last_name", role: "linkage", isPayload: false },
  ];
  const member: Metadata[number] = {
    name: "member",
    type: "common_id",
    role: "linkage",
    isPayload: false,
  };
  const label = (
    metadata: Metadata,
    undeclared: Array<string> = [],
    terms: LinkageTerms = NAME_TERMS,
    standardization?: Parameters<typeof withCommonIdAsRowLabel>[3],
  ) =>
    withCommonIdAsRowLabel(
      metadata,
      [...metadata.map(({ name }) => name), ...undeclared],
      terms,
      standardization,
    );

  test("changes the column's role alone, so a column that is sent still is", () => {
    for (const isPayload of [false, true])
      expect(label([...names, { ...member, isPayload }])).toEqual([
        ...names,
        { ...member, isPayload, role: "identifier" },
      ]);
  });

  test.each(["payload", "ignored"] as const)(
    "leaves a common ID declared role: %s",
    (role) => {
      const metadata: Metadata = [
        ...names,
        { ...member, role, isPayload: role === "payload" },
      ];
      expect(label(metadata)).toBe(metadata);
    },
  );

  test.each([["client_id"], ["case_number"], ["CIN"]])(
    "leaves it where the input holds an undeclared %j",
    (undeclared) => {
      const metadata = [...names, member];
      expect(label(metadata, [undeclared])).toBe(metadata);
      expect(label(metadata, ["notes"])).not.toBe(metadata);
    },
  );

  test("leaves a column the input lacks", () => {
    const metadata = [...names, member];
    expect(
      withCommonIdAsRowLabel(
        metadata,
        ["first", "last"],
        NAME_TERMS,
        undefined,
      ),
    ).toBe(metadata);
  });

  test("a cleaning step that reads the column for a key counts as matching on it", () => {
    const metadata = [...names, member];
    const reading = (input: string) => [
      { output: "last_name", input, steps: [] },
      { output: "first_name", input: "first", steps: [] },
    ];
    expect(label(metadata, [], NAME_TERMS, reading("member"))).toBe(metadata);
    expect(label(metadata, [], NAME_TERMS, reading("last"))).not.toBe(metadata);
  });

  test("a common ID field no key reads does not count, and the run still prepares", () => {
    const terms: LinkageTerms = {
      ...NAME_TERMS,
      linkageFields: COMMON_ID_TERMS.linkageFields,
    };
    const prepared = prepareForExchange(
      { linkageTerms: terms, metadata: [...names, member] },
      "Agency A",
      [{ first: "Carol", last: "Brown", member: "M1" }],
      ["first", "last", "member"],
    );
    expect(prepared.metadata.find(({ name }) => name === "member")?.role).toBe(
      "identifier",
    );
  });
});
