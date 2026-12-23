import { ZodError } from "zod";
import { describe, expect, test } from "vitest";

import { generateSharedSecret } from "../src/config/connection.ts";
import { mintExchangeSpec } from "../src/config/exchangeFile.ts";
import {
  EXCHANGE_FILE_VERSION_POLICY,
  parseExchangeSpec,
} from "../src/config/exchangeSpec.ts";
import type { FormatVersionPolicy } from "../src/config/formatVersion.ts";
import {
  decodeInvitation,
  encodeInvitation,
  INVITATION_VERSION_POLICY,
} from "../src/config/invitation.ts";
import type { InvitationToken } from "../src/config/invitation.ts";
import { parseLinkageTerms } from "../src/config/linkageTermsSchema.ts";
import type { LinkageTerms } from "../src/config/linkageTermsSchema.ts";
import {
  inferMetadata,
  inferMetadataForEveryColumn,
  SEMANTIC_TYPES_NO_COLUMN_NAME_INFERS,
} from "../src/config/metadata.ts";
import type { Metadata } from "../src/config/metadata.ts";
import {
  decodeTermsUpdate,
  encodeTermsUpdate,
  TERMS_UPDATE_VERSION_POLICY,
} from "../src/config/termsUpdate.ts";
import { summarizeInvitation } from "../src/consent/invitationSummary.ts";
import { linkageKeyOneFieldMark } from "../src/consent/oneFieldKey.ts";
import {
  authoredLinkageFields,
  getDefaultLinkageTerms,
} from "../src/defaults/builtInLinkageTerms.ts";
import {
  defaultStepsForType,
  getDefaultStandardization,
} from "../src/defaults/builtInStandardization.ts";
import { deriveAcceptedLinkageTerms } from "../src/config/acceptedLinkageTerms.ts";
import { runPipeline } from "../src/standardization.ts";
import { snakeizeKeys } from "../src/utils/camelizeKeys.ts";

const SECRET = "A".repeat(43);

const NAME_AND_DOB_COLUMNS = ["first_name", "last_name", "dob"];

// A member number both parties hold, matched beside the last name. The field's
// name is the inviter's own; the acceptor's column is named differently.
const termsWithOtherId: LinkageTerms = {
  ...getDefaultLinkageTerms(
    "Agency A",
    inferMetadata(NAME_AND_DOB_COLUMNS, []),
  ),
  linkageFields: [
    { name: "last_name", type: "last_name" },
    { name: "member_number", type: "other_id" },
  ],
  linkageKeys: [
    {
      name: "member number + last name",
      elements: [{ field: "member_number" }, { field: "last_name" }],
    },
  ],
};

const termsWithoutOtherId: LinkageTerms = {
  ...termsWithOtherId,
  linkageFields: [{ name: "last_name", type: "last_name" }],
  linkageKeys: [{ name: "last name", elements: [{ field: "last_name" }] }],
};

// The reader of a build whose policy stops at the version before this type.
function readerBefore(
  policy: FormatVersionPolicy,
  current: number,
): FormatVersionPolicy {
  return {
    current,
    features: policy.features.filter((feature) => feature.version <= current),
  };
}

async function refusalMessage(run: () => Promise<unknown>): Promise<string> {
  const error = await run().then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(error).toBeDefined();
  return error instanceof ZodError
    ? (error.issues[0]?.message ?? "")
    : (error as Error).message;
}

describe("the other_id default cleaning", () => {
  const steps = defaultStepsForType("other_id")!;
  const clean = (value: string) => runPipeline(value, steps);

  test("values differing in case, spaces or punctuation clean to one value", () => {
    expect(clean("ab-12 34")).toBe("AB1234");
    expect(clean("  AB1234 ")).toBe("AB1234");
    expect(clean("Ab.12/34")).toBe("AB1234");
  });

  test("upper-casing comes before the removal, so a letter outside A-Z can become letters inside it", () => {
    expect(clean("Straße1")).toBe("STRASSE1");
  });

  test("a blank or all-punctuation value is dropped", () => {
    for (const value of ["", "   ", "---", "#/."])
      expect(clean(value), JSON.stringify(value)).toBeNull();
  });

  test("leading zeros are kept", () => {
    expect(clean("0099-x")).toBe("0099X");
    expect(clean("0099-x")).not.toBe(clean("99x"));
  });

  test("the inviter and the acceptor clean their own columns the same way", () => {
    const inviterMetadata: Metadata = [
      { name: "member", type: "other_id", role: "linkage", isPayload: false },
    ];
    const acceptorMetadata: Metadata = [
      {
        name: "program_number",
        type: "other_id",
        role: "linkage",
        isPayload: false,
      },
    ];
    const inviter = getDefaultStandardization(
      inviterMetadata,
      termsWithOtherId,
    ).find((t) => t.output === "member_number");
    const acceptor = getDefaultStandardization(
      acceptorMetadata,
      deriveAcceptedLinkageTerms(termsWithOtherId, "Agency B"),
    ).find((t) => t.output === "member_number");
    expect(inviter?.input).toBe("member");
    expect(acceptor?.input).toBe("program_number");
    expect(acceptor?.steps).toEqual(inviter?.steps);
    expect(runPipeline("ab-12 34", inviter!.steps!)).toBe(
      runPipeline("AB1234", acceptor!.steps!),
    );
  });
});

describe("no column is given the other_id type from its name", () => {
  test.each([["other_id"], ["Other ID"], ["program_id"], ["client_number"]])(
    "%s",
    (name) => {
      for (const mode of ["direct", "declaredOnly"] as const)
        expect(
          inferMetadataForEveryColumn([name], [], { mode })[0]?.type,
        ).not.toBe("other_id");
    },
  );

  test("it is the one type listed as inferred from no column name", () => {
    expect([...SEMANTIC_TYPES_NO_COLUMN_NAME_INFERS]).toEqual(["other_id"]);
  });

  test("an ID-named column still infers the record identifier", () => {
    expect(inferMetadataForEveryColumn(["program_id"], [])[0]?.type).toBe(
      "identifier",
    );
  });
});

describe("keys over an other_id field", () => {
  const metadata: Metadata = [
    ...inferMetadata(NAME_AND_DOB_COLUMNS, []),
    { name: "member", type: "other_id", role: "linkage", isPayload: false },
  ];

  test("no built-in key uses it when an Other ID column is present", () => {
    const terms = getDefaultLinkageTerms("Agency A", metadata);
    expect(terms.linkageKeys.length).toBeGreaterThan(0);
    expect(terms.linkageFields.map((field) => field.type)).not.toContain(
      "other_id",
    );
  });

  test("the column declares a field an operator can key on", () => {
    expect(authoredLinkageFields(metadata)).toContainEqual({
      name: "other_id",
      type: "other_id",
    });
  });

  test("a key over it alone takes the one-field mark, which warns", () => {
    const fields = termsWithOtherId.linkageFields;
    expect(
      linkageKeyOneFieldMark(
        { elements: [{ field: "member_number" }] },
        fields,
      ),
    ).toBe("uses");
    expect(
      linkageKeyOneFieldMark(termsWithOtherId.linkageKeys[0]!, fields),
    ).toBeUndefined();
    expect(() =>
      parseLinkageTerms({
        ...termsWithOtherId,
        linkageKeys: [
          { name: "member number", elements: [{ field: "member_number" }] },
        ],
      }),
    ).not.toThrow();
  });
});

describe("reading other_id in a partner's terms", () => {
  test("the invitation decodes it", async () => {
    const decoded = await decodeInvitation(
      await encodeInvitation({
        version: "1",
        linkageTerms: termsWithOtherId,
        sharedSecret: SECRET,
      }),
    );
    expect(decoded.linkageTerms.linkageFields).toContainEqual({
      name: "member_number",
      type: "other_id",
    });
  });

  test("the terms exchange parses it", () => {
    const wire = JSON.parse(JSON.stringify(termsWithOtherId)) as unknown;
    expect(parseLinkageTerms(wire).linkageFields).toContainEqual({
      name: "member_number",
      type: "other_id",
    });
  });

  test("the accepting party derives its own terms over it", () => {
    const accepted = deriveAcceptedLinkageTerms(termsWithOtherId, "Agency B");
    expect(accepted.linkageFields).toEqual(termsWithOtherId.linkageFields);
    expect(accepted.linkageKeys).toEqual(termsWithOtherId.linkageKeys);
  });

  test("the consent summary names it as an ID", () => {
    const summary = summarizeInvitation({ linkageTerms: termsWithOtherId });
    expect(summary.linkageFields.map((field) => field.label)).toContain(
      "Other ID",
    );
    expect(summary.linkageKeys[0]?.headerFields).toEqual([
      "other ID",
      "last name",
    ]);
  });
});

describe("files holding other_id take a version an older reader refuses", () => {
  const filedrop = { channel: "filedrop", path: "/drop" } as const;
  const otherIdColumn: Metadata = [
    { name: "member", type: "other_id", role: "linkage", isPayload: false },
  ];
  const lastNameColumn: Metadata = [
    { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  ];

  test("an exchange file is written at 4 for the terms or the metadata, and at 1 without", () => {
    const olderReader = readerBefore(EXCHANGE_FILE_VERSION_POLICY, 3);
    const minted = (linkageTerms: LinkageTerms, metadata: Metadata) =>
      mintExchangeSpec({ connection: filedrop, linkageTerms, metadata });
    expect(minted(termsWithoutOtherId, lastNameColumn).formatVersion).toBe(1);
    expect(
      minted(termsWithoutOtherId, [...lastNameColumn, ...otherIdColumn])
        .formatVersion,
    ).toBe(4);
    const holding = minted(termsWithOtherId, [
      ...lastNameColumn,
      ...otherIdColumn,
    ]);
    expect(holding.formatVersion).toBe(4);
    const raw = snakeizeKeys(holding);
    expect(parseExchangeSpec(raw).formatVersion).toBe(4);
    let message = "";
    try {
      parseExchangeSpec(raw, olderReader);
    } catch (err) {
      expect(err).toBeInstanceOf(ZodError);
      message = (err as ZodError).issues[0]?.message ?? "";
    }
    expect(message).toBe(
      "The exchange file is format version 4, made by a newer version of " +
        "Alcove than this one, which reads up to version 3. Use the version " +
        "of Alcove that made the file, or a newer one.",
    );
  });

  test("an exchange file declaring an earlier version is still read", () => {
    const raw = snakeizeKeys({
      ...mintExchangeSpec({
        connection: filedrop,
        linkageTerms: termsWithOtherId,
        metadata: [...lastNameColumn, ...otherIdColumn],
      }),
      formatVersion: 1,
    });
    expect(parseExchangeSpec(raw).formatVersion).toBe(1);
  });

  test("an invitation is written at 4, and a reader of 3 says to update", async () => {
    const without: InvitationToken = {
      version: "1",
      linkageTerms: termsWithoutOtherId,
      sharedSecret: SECRET,
    };
    expect(
      (await decodeInvitation(await encodeInvitation(without))).version,
    ).toBe("1");
    const encoded = await encodeInvitation({
      ...without,
      linkageTerms: termsWithOtherId,
    });
    expect((await decodeInvitation(encoded)).version).toBe("4");
    expect(
      await refusalMessage(() =>
        decodeInvitation(encoded, readerBefore(INVITATION_VERSION_POLICY, 3)),
      ),
    ).toBe(
      "The invitation is format version 4, made by a newer version of " +
        "Alcove than this one, which reads up to version 3. Update Alcove, " +
        "then open the invitation again.",
    );
  });

  test("a terms update is written at 2, and a reader of 1 says to update", async () => {
    const secret = generateSharedSecret();
    const versionOf = async (encoded: string) => {
      const update = await decodeTermsUpdate(encoded, secret);
      expect(update.linkageTerms.linkageFields.length).toBeGreaterThan(0);
      const [body] = encoded.split(".");
      return (
        JSON.parse(Buffer.from(body!, "base64url").toString("utf8")) as {
          version: string;
        }
      ).version;
    };
    expect(
      await versionOf(
        await encodeTermsUpdate({ linkageTerms: termsWithoutOtherId }, secret),
      ),
    ).toBe("1");
    const encoded = await encodeTermsUpdate(
      { linkageTerms: termsWithOtherId },
      secret,
    );
    expect(await versionOf(encoded)).toBe("2");
    expect(
      await refusalMessage(() =>
        decodeTermsUpdate(
          encoded,
          secret,
          readerBefore(TERMS_UPDATE_VERSION_POLICY, 1),
        ),
      ),
    ).toMatch(
      /^This terms update is format version 2, made by a newer version of Alcove than this one, which reads up to version 1\. Update Alcove, then try the terms update again\.$/,
    );
  });
});
