import { describe, expect, test } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  findRecordsByTermsAndSide,
  sameAgreedTermsAndSide,
} from "@psi/managed/managedLiveCopyMatch";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

// The terms-and-side rule on its own: which stored record an import is named
// against when no secret matches. The store's use of it, against real
// IndexedDB, is the browser suite's.

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

function record(
  overrides: { side?: "inviter" | "acceptor"; terms?: LinkageTerms } = {},
): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: overrides.terms ?? linkageTerms,
    }),
    side: overrides.side ?? "inviter",
    sharedSecret: generateSharedSecret(),
  });
}

describe("sameAgreedTermsAndSide", () => {
  test("two records on the same terms and side match, whatever their secrets", () => {
    expect(sameAgreedTermsAndSide(record(), record())).toBe(true);
  });

  test("the other side of the same terms does not match", () => {
    expect(sameAgreedTermsAndSide(record(), record({ side: "acceptor" }))).toBe(
      false,
    );
  });

  test("a change to a term the partner checks does not match", () => {
    const changed: LinkageTerms = {
      ...linkageTerms,
      linkageFields: linkageTerms.linkageFields.slice(1),
    };
    const stored = record();
    const imported: ManagedExchangeRecord = {
      ...stored,
      exchangeFile: { ...stored.exchangeFile, linkageTerms: changed },
    };

    expect(sameAgreedTermsAndSide(stored, imported)).toBe(false);
  });

  test("this party's own name and the terms' date are not agreed terms", () => {
    const stored = record();
    const imported: ManagedExchangeRecord = {
      ...stored,
      exchangeFile: {
        ...stored.exchangeFile,
        linkageTerms: {
          ...linkageTerms,
          identity: "Renamed Dept",
          date: "2020-01-01",
        },
      },
    };

    expect(sameAgreedTermsAndSide(stored, imported)).toBe(true);
  });

  test("a stored record with no side matches nothing", () => {
    const stored = record();
    const { side: _side, ...sideless } = stored;

    expect(sameAgreedTermsAndSide(sideless, record())).toBe(false);
  });
});

describe("the columns this party receives", () => {
  const sent = [{ name: "program" }];
  const withPayload = (payload: LinkageTerms["payload"]) =>
    record({ terms: { ...linkageTerms, payload } });

  test.each<[string, LinkageTerms["payload"], LinkageTerms["payload"]]>([
    ["no payload block, then an empty list", undefined, { receive: [] }],
    ["no list, then an empty one", { send: sent }, { send: sent, receive: [] }],
    [
      "no list, then the partner's columns",
      { send: sent },
      { send: sent, receive: [{ name: "enrolled_on" }] },
    ],
  ])("match where one record states none: %s", (_case, before, after) => {
    const unset = withPayload(before);
    const filled = withPayload(after);

    expect(sameAgreedTermsAndSide(unset, filled)).toBe(true);
    expect(sameAgreedTermsAndSide(filled, unset)).toBe(true);
  });

  test("do not match where both records state them and they differ", () => {
    expect(
      sameAgreedTermsAndSide(
        withPayload({ receive: [] }),
        withPayload({ receive: [{ name: "enrolled_on" }] }),
      ),
    ).toBe(false);
  });

  test("leave the columns this party sends compared", () => {
    expect(
      sameAgreedTermsAndSide(
        withPayload({ send: sent }),
        withPayload({ send: [{ name: "enrolled_on" }], receive: [] }),
      ),
    ).toBe(false);
  });
});

describe("findRecordsByTermsAndSide", () => {
  test("names every live record the rule matches, in store order", () => {
    const first = record();
    const other = record({ side: "acceptor" });
    const second = record();

    expect(findRecordsByTermsAndSide([first, other, second], record())).toEqual(
      [first, second],
    );
  });

  test("names nothing where the rule matches nothing", () => {
    expect(
      findRecordsByTermsAndSide([record({ side: "acceptor" })], record()),
    ).toEqual([]);
  });

  test("passes over every record the operator confirmed going beside", () => {
    const first = record();
    const second = record();

    expect(
      findRecordsByTermsAndSide([first, second], record(), [
        first.id,
        second.id,
      ]),
    ).toEqual([]);
  });

  test("names a match the confirm did not acknowledge", () => {
    const confirmed = record();
    const second = record();

    expect(
      findRecordsByTermsAndSide([confirmed, second], record(), [confirmed.id]),
    ).toEqual([second]);
  });
});
