import { describe, expect, test } from "vitest";

import {
  MAX_ACCEPT_LINK_QUERY_LENGTH,
  MAX_RAW_INVITATION_LENGTH,
  readInvitationText,
} from "../../src/config/invitation";

const CODE = "eyJ2ZXJzaW9uIjoiMSJ9-abc_DEF0123456789";
const ORIGIN = "https://alcove.example.org";
const LINK = `${ORIGIN}/accept#${CODE}`;

const read = (invitation: string, linkOrigin?: string) => ({
  kind: "invitation",
  invitation,
  ...(linkOrigin !== undefined ? { linkOrigin } : {}),
});
const refused = (refusal: string) => ({ kind: "refused", refusal });

describe("readInvitationText: a bare invitation", () => {
  test("reads standing alone, whitespace forgiven", () => {
    expect(readInvitationText(CODE)).toEqual(read(CODE));
    expect(
      readInvitationText(
        `  ${CODE.slice(0, 10)}\n  ${CODE.slice(10, 20)} ${CODE.slice(20)}\n`,
      ),
    ).toEqual(read(CODE));
  });

  test("with other text around it is refused as holding no link", () => {
    expect(readInvitationText(`Here it is: ${CODE}`)).toEqual(
      refused("noLink"),
    );
    expect(readInvitationText(`${CODE}.`)).toEqual(refused("noLink"));
  });

  test("blank text is refused as empty", () => {
    expect(readInvitationText("")).toEqual(refused("empty"));
    expect(readInvitationText(" \n\t ")).toEqual(refused("empty"));
  });
});

describe("readInvitationText: an accept link", () => {
  test("reads alone, keeping the text before its /accept# as its origin", () => {
    expect(readInvitationText(LINK)).toEqual(read(CODE, ORIGIN));
    expect(readInvitationText(`  ${LINK}\n`)).toEqual(read(CODE, ORIGIN));
    expect(
      readInvitationText(`http://127.0.0.1:8080/app/accept#${CODE}`),
    ).toEqual(read(CODE, "http://127.0.0.1:8080/app"));
  });

  test("removes the whitespace a hard wrap leaves inside it", () => {
    const wrapped = `${ORIGIN}/accept#${CODE.slice(0, 7)}\n${CODE.slice(7, 20)}\r\n  ${CODE.slice(20)}`;
    expect(readInvitationText(wrapped)).toEqual(read(CODE, ORIGIN));
    for (const text of [
      `${ORIGIN}/accept#\n${CODE}`,
      `${ORIGIN}/acc\nept#${CODE}`,
      `${ORIGIN}/accept\r\n#${CODE}`,
    ])
      expect(readInvitationText(text), text).toEqual(read(CODE, ORIGIN));
  });

  test("reads with text above it, after a blank line below it, or around it on its line", () => {
    for (const text of [
      `Hello,\n\nOpen this link to accept:\n${LINK}`,
      `Re: ticket #4411\n${LINK}`,
      `${LINK}\n\nThanks,\nAnn`,
      `${LINK}\r\n \r\nThanks`,
      `${LINK}  Thanks`,
      `Open <${LINK}>, please.`,
      `(link:${LINK}).`,
      `> ${LINK}`,
    ])
      expect(readInvitationText(text), text).toEqual(read(CODE, ORIGIN));
  });

  test("ends at the first character an invitation cannot hold, not at a line of text after it", () => {
    expect(readInvitationText(`${LINK}\nThanks, Ann`)).toEqual(
      read(`${CODE}Thanks`, ORIGIN),
    );
  });

  test("has no origin where nothing precedes its /accept#", () => {
    expect(readInvitationText(`see /accept#${CODE}`)).toEqual(read(CODE, ""));
  });

  test("the same link repeated, as in a quoted reply, reads once", () => {
    expect(
      readInvitationText(
        `Got it, thanks.\n\n> Open:\n> ${LINK}\n>\n> Ann\n\n${LINK}`,
      ),
    ).toEqual(read(CODE, ORIGIN));
  });

  test("two different links are refused", () => {
    expect(
      readInvitationText(`${LINK}\n\n${ORIGIN}/accept#${CODE.slice(1)}`),
    ).toEqual(refused("differentLinks"));
    expect(
      readInvitationText(`${LINK}\n\nhttps://other.example.org/accept#${CODE}`),
    ).toEqual(refused("differentLinks"));
  });

  test("a link with nothing after its # is refused as cut off", () => {
    for (const text of [
      `${ORIGIN}/accept#`,
      `${ORIGIN}/accept#\n\n${CODE}`,
      `Open ${ORIGIN}/accept#. Thanks`,
    ])
      expect(readInvitationText(text), text).toEqual(refused("cutOffLink"));
  });

  test("a link without its /accept marker is not read", () => {
    for (const text of [
      `${ORIGIN}/other#${CODE}`,
      `${ORIGIN}/accepted#${CODE}`,
      `${ORIGIN}/accept/more#${CODE}`,
      `${ORIGIN}/accept${CODE}`,
    ])
      expect(readInvitationText(text), text).toEqual(refused("noLink"));
  });
});

describe("readInvitationText: an accept link with a query", () => {
  test("is read, ignoring the query, and the query stays out of the origin", () => {
    for (const query of [
      "?",
      "?utm_source=mail",
      "?a=1&a=2&b=%23%2Faccept",
      "?next=/accept",
      "?x=y?z",
    ]) {
      const link = `${ORIGIN}/accept${query}#${CODE}`;
      expect(readInvitationText(link), link).toEqual(read(CODE, ORIGIN));
      expect(readInvitationText(`Open <${link}> now`), link).toEqual(
        read(CODE, ORIGIN),
      );
    }
  });

  test("is read with the whitespace a hard wrap leaves around the marker", () => {
    for (const text of [
      `${ORIGIN}/acc\nept?q=1#${CODE}`,
      `${ORIGIN}/accept\n?q=1\n#${CODE}`,
      `${ORIGIN}/accept?q=1#\n${CODE.slice(0, 9)}\n${CODE.slice(9)}`,
    ])
      expect(readInvitationText(text), text).toEqual(read(CODE, ORIGIN));
  });

  test("the same link repeated with other queries reads once, and the same query repeated too", () => {
    expect(
      readInvitationText(
        `${ORIGIN}/accept?a=1#${CODE}\n\n> ${ORIGIN}/accept?a=2&a=3#${CODE}\n\n${ORIGIN}/accept#${CODE}\n\n${ORIGIN}/accept?a=1#${CODE}`,
      ),
    ).toEqual(read(CODE, ORIGIN));
  });

  test("two different links are refused whatever their queries", () => {
    expect(
      readInvitationText(
        `${ORIGIN}/accept?a=1#${CODE}\n\n${ORIGIN}/accept?a=1#${CODE.slice(1)}`,
      ),
    ).toEqual(refused("differentLinks"));
  });

  test("with nothing after its # is refused as cut off", () => {
    expect(readInvitationText(`${ORIGIN}/accept?a=1#`)).toEqual(
      refused("cutOffLink"),
    );
  });

  test("a query holding whitespace is not read", () => {
    expect(readInvitationText(`${ORIGIN}/accept?a=1 b=2#${CODE}`)).toEqual(
      refused("noLink"),
    );
    expect(readInvitationText(`${ORIGIN}/accept?a=1\nb=2#${CODE}`)).toEqual(
      refused("noLink"),
    );
  });

  test("a query of the longest length is read and one character longer is not", () => {
    const longest = `?${"q".repeat(MAX_ACCEPT_LINK_QUERY_LENGTH - 1)}`;
    expect(longest).toHaveLength(MAX_ACCEPT_LINK_QUERY_LENGTH);
    expect(readInvitationText(`${ORIGIN}/accept${longest}#${CODE}`)).toEqual(
      read(CODE, ORIGIN),
    );
    expect(readInvitationText(`${ORIGIN}/accept${longest}q#${CODE}`)).toEqual(
      refused("noLink"),
    );
  });

  test("ordinary prose that mentions /accept is not read as a link", () => {
    for (const text of [
      "Please /accept? the terms, then reply.",
      "Use /accept to agree, then send #42 to Ann.",
      "To agree, type /accept? yes or no. Issue #7 tracks it.",
      "Open the /accept page.\nThen tag the ticket #urgent.",
      "/accept?utm_source=mail&utm_medium=email",
      `See ${ORIGIN}/accept?a=1 and then ${CODE}`,
    ])
      expect(readInvitationText(text), text).toEqual(refused("noLink"));
  });
});

describe("readInvitationText: bounds", () => {
  test("text over MAX_RAW_INVITATION_LENGTH is refused unscanned", () => {
    expect(
      readInvitationText(LINK.padEnd(MAX_RAW_INVITATION_LENGTH + 1, " ")),
    ).toEqual(refused("tooLong"));
    expect(
      readInvitationText(LINK.padEnd(MAX_RAW_INVITATION_LENGTH, " ")),
    ).toEqual(read(CODE, ORIGIN));
  });

  test("text packed with markers is read in time linear in its length", () => {
    const packed = "/accept#".repeat(MAX_RAW_INVITATION_LENGTH / 8);
    const started = performance.now();
    expect(readInvitationText(packed)).toEqual(refused("cutOffLink"));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("a link with a query is read at the length limit", () => {
    const query = `?${"q".repeat(MAX_ACCEPT_LINK_QUERY_LENGTH - 1)}`;
    const link = `${ORIGIN}/accept${query}#${CODE}`;
    expect(
      readInvitationText(link.padEnd(MAX_RAW_INVITATION_LENGTH, " ")),
    ).toEqual(read(CODE, ORIGIN));
    expect(
      readInvitationText(link.padEnd(MAX_RAW_INVITATION_LENGTH + 1, " ")),
    ).toEqual(refused("tooLong"));
    expect(
      readInvitationText(link.padStart(MAX_RAW_INVITATION_LENGTH, " ")),
    ).toEqual(read(CODE, ORIGIN));
  });

  test.each([
    [
      "queries that never reach a #",
      "/accept?".repeat(MAX_RAW_INVITATION_LENGTH / 8),
    ],
    [
      "queries cut off just past the longest",
      `/accept?${"q".repeat(MAX_ACCEPT_LINK_QUERY_LENGTH)}`.repeat(
        Math.floor(
          MAX_RAW_INVITATION_LENGTH / (MAX_ACCEPT_LINK_QUERY_LENGTH + 8),
        ),
      ),
    ],
    [
      "markers broken by whitespace",
      "/ a c c e p t ".repeat(MAX_RAW_INVITATION_LENGTH / 14),
    ],
    [
      "a marker followed by whitespace only",
      `/accept${" ".repeat(MAX_RAW_INVITATION_LENGTH - 7)}`,
    ],
    [
      "queries with a # after each",
      "/accept?q#".repeat(MAX_RAW_INVITATION_LENGTH / 10),
    ],
  ])("text of %s is read in time linear in its length", (_name, text) => {
    expect(text.length).toBeLessThanOrEqual(MAX_RAW_INVITATION_LENGTH);
    const started = performance.now();
    const reading = readInvitationText(text);
    expect(reading.kind).toBe("refused");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
