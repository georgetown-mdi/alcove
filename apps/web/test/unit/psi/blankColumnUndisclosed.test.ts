import { Readable } from "node:stream";

import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { prepareForExchange, runExchange } from "@alcove/exchange/exchange";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchPayload,
} from "@exchange/acceptorColumnsModel";
import { acceptorExchangeDataSpec } from "@psi/acceptInvitation";
import { generateInvitation } from "@psi/invitation";
import { inviterExchangeDataSpec } from "@psi/authoring/advancedInvite";

import type { CSVRow } from "@alcove/csv/file";
import type { GeneratedInvitation } from "@psi/invitation";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { Metadata } from "@alcove/linkage-terms/metadata";

// The setting that allows a column to be blank stays with the party that made
// it: it is in no invitation and in no message of a run, from either seat.

const psiLibrary = await PSI();

// Names found nowhere else in an exchange, so any copy of the setting shows.
const INVITER_PHONE = "Client phone 4711";
const ACCEPTOR_PHONE = "Contact phone 8042";
const SETTING = /4711|8042|blank/i;

/** The metadata of a file whose phone column is `phone`. */
const phoneMetadata = (phone: string): Metadata =>
  inferMetadata([phone, "first_name", "last_name", "dob"], []).map((column) =>
    column.name === phone
      ? { ...column, type: "phone_number", role: "linkage" }
      : column,
  );

function invite(
  phones: [string, string],
  allowedBlankColumns?: Array<string>,
): Promise<GeneratedInvitation> {
  const csv =
    `${INVITER_PHONE},first_name,last_name,dob\n` +
    `${phones[0]},Ada,Rivera,12/10/1985\n${phones[1]},Bo,Okafor,03/04/1971\n`;
  const metadata = phoneMetadata(INVITER_PHONE);
  return generateInvitation({
    allowedRelays: undefined,
    inviterName: "Agency A",
    file: Readable.from(csv),
    linkageTerms: getDefaultLinkageTerms("Agency A", metadata),
    metadata,
    ...(allowedBlankColumns !== undefined && { allowedBlankColumns }),
    location: {
      origin: "https://example.org",
      signaling: {
        host: "example.org",
        port: 443,
        path: "/api/",
        secure: true,
      },
    },
  });
}

function recordingSends(
  connection: MessageConnection,
  sent: Array<unknown>,
): MessageConnection {
  return {
    send: (data) => {
      sent.push(structuredClone(data));
      return connection.send(data);
    },
    receive: (timeoutMs?: number) => connection.receive(timeoutMs),
    close: () => connection.close(),
  };
}

const asText = (value: unknown): string =>
  JSON.stringify(value, (_key, held: unknown) =>
    ArrayBuffer.isView(held)
      ? Buffer.from(held.buffer, held.byteOffset, held.byteLength).toString(
          "latin1",
        )
      : held,
  );

test("an invitation is the same with the setting and without it", async () => {
  const plain = await decodeInvitation((await invite(["", ""])).encoded);
  const allowing = await invite(["", ""], [INVITER_PHONE]);
  expect(allowing.allowedBlankColumns).toEqual([INVITER_PHONE]);

  const token = await decodeInvitation(allowing.encoded);
  expect(asText(token)).not.toMatch(SETTING);
  expect({
    ...token,
    sharedSecret: plain.sharedSecret,
    expires: plain.expires,
  }).toEqual(plain);
});

/** What each seat sent, in a run both parties allow their blank phone column
 * in where `blank`, and one with every phone filled otherwise. */
async function framesSent(blank: boolean) {
  const phones = (mine: string): [string, string] =>
    blank ? ["", ""] : [`415-555-26${mine}1`, `415-555-26${mine}2`];
  const minted = await invite(phones("7"), blank ? [INVITER_PHONE] : undefined);
  const inviter = prepareForExchange(
    inviterExchangeDataSpec(minted.linkageTerms, minted),
    "Agency A",
    minted.rawRows,
    minted.columns,
  );

  const columns = [ACCEPTOR_PHONE, "first_name", "last_name", "dob"];
  const [first, second] = phones("8");
  const rows: Array<CSVRow> = [
    {
      [ACCEPTOR_PHONE]: first,
      first_name: "Ada",
      last_name: "Rivera",
      dob: "12/10/1985",
    },
    {
      [ACCEPTOR_PHONE]: second,
      first_name: "Cy",
      last_name: "Haddad",
      dob: "07/08/1962",
    },
  ];
  const { linkageTerms } = await decodeInvitation(minted.encoded);
  const { edits } = acceptorLaunchPayload(
    acceptorColumnsEditorState(
      {
        ...acceptorInitialColumnsState(columns),
        metadata: phoneMetadata(ACCEPTOR_PHONE),
      },
      linkageTerms,
      rows,
    ),
    blank ? [ACCEPTOR_PHONE] : undefined,
  );
  const acceptor = prepareForExchange(
    acceptorExchangeDataSpec(linkageTerms, "Agency B", edits),
    "Agency B",
    rows,
    columns,
  );

  const [ours, theirs] = createMessagePipe();
  const sent = {
    inviter: [] as Array<unknown>,
    acceptor: [] as Array<unknown>,
  };
  await Promise.all([
    runExchange(recordingSends(ours, sent.inviter), "responder", inviter, {
      psiLibrary,
    }),
    runExchange(recordingSends(theirs, sent.acceptor), "initiator", acceptor, {
      psiLibrary,
    }),
  ]);
  return sent;
}

test("no message of a run, from either seat, holds the setting", async () => {
  const blank = await framesSent(true);
  const filled = await framesSent(false);
  for (const [seat, name] of [
    ["inviter", "Agency A"],
    ["acceptor", "Agency B"],
  ] as const) {
    // The search finds what a message does hold.
    expect(asText(blank[seat])).toContain(name);
    expect(asText(blank[seat])).not.toMatch(SETTING);
    expect(blank[seat]).toHaveLength(filled[seat].length);
  }
});
