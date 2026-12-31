import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  ManagedReinviteSourceChangedError,
  getManagedExchange,
  persistManagedExchangeReinvite,
  putManagedExchange,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  managedReinviteDefaultRelay,
  managedReinviteOwnRelay,
  reinviteManagedExchange,
} from "@psi/managed/managedReinviteDriver";

import { SFTP_RECORD_FIELDS } from "../../utils/sftpNoShow";
import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";
import { managedRecordFixture } from "../../utils/managedRecordFixture";

import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/**
 * An edit of a saved exchange's connection, made in another tab, that lands
 * after a new invitation was composed and before it is stored: an edit takes no
 * lock, so nothing keeps the two apart. Through the store's own functions.
 */

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

beforeEach(() => {
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Re-invite `record`, saving `edits` in turn, one as each invitation is
 * encoded, and return the invitation handed over, decoded, beside the record
 * then stored. */
async function reinviteOver(
  record: ManagedExchangeRecord,
  edits: ReadonlyArray<ManagedExchangeLocalEdits>,
) {
  await putManagedExchange(record);
  const pending = [...edits];
  const registered: Array<string> = [];
  const { reinvite, record: returned } = await reinviteManagedExchange(
    record.id,
    undefined,
    {
      withLock: (_id, step) => step(),
      readRecord: getManagedExchange,
      location: () => ({ origin: "https://example.org", signaling: "saved" }),
      generateSecret: generateSharedSecret,
      encode: async (token) => {
        const encoded = await encodeInvitation(token);
        const edit = pending.shift();
        if (edit !== undefined)
          await updateManagedExchangeLocalFields(record.id, edit);
        return encoded;
      },
      persistRotation: persistManagedExchangeReinvite,
      registerRelayKey: (_replaced, written) => {
        registered.push(written.sharedSecret);
        return Promise.resolve(written);
      },
      now: () => Date.now(),
      ownRelay: managedReinviteOwnRelay,
      defaultRelay: (read) => managedReinviteDefaultRelay(read),
    },
  );
  const stored = await getManagedExchange(record.id);
  expect(returned).toEqual(stored);
  return {
    token: await decodeInvitation(reinvite.encoded),
    stored: stored!,
    registered,
  };
}

describe("a connection edited while a new invitation is made", () => {
  test("is the one a webrtc invitation and the stored exchange both name", async () => {
    const { token, stored } = await reinviteOver(managedRecordFixture(), [
      { signalingServer: { host: "moved.example.org", path: "/peer/" } },
    ]);
    expect(token.connectionEndpoint).toMatchObject({
      channel: "webrtc",
      host: "moved.example.org",
      path: "/peer/",
    });
    expect(stored.exchangeFile.connection).toMatchObject({
      server: { host: "moved.example.org", path: "/peer/" },
    });
    expect(stored.sharedSecret).toBe(token.sharedSecret);
  });

  test("is the one an SFTP invitation and the stored exchange both name", async () => {
    const { token, stored } = await reinviteOver(
      managedRecordFixture(SFTP_RECORD_FIELDS),
      [
        {
          sftpSettings: {
            host: "moved.example.org",
            relayUrl: "wss://relay.example.net/sftp",
          },
        },
      ],
    );
    expect(token.connectionEndpoint).toMatchObject({
      channel: "sftp",
      host: "moved.example.org",
      relayUrl: "wss://relay.example.net/sftp",
    });
    expect(stored.exchangeFile.connection).toMatchObject({
      server: { host: "moved.example.org" },
    });
    expect(stored.sharedSecret).toBe(token.sharedSecret);
  });

  test("leaves no composed-over key registered, and stops where every invitation meets another edit", async () => {
    const record = managedRecordFixture({
      relayRegistrar: {
        url: "https://registrar.example.org",
        exchangeId: "riverbend",
      },
    });
    const moves = (count: number) =>
      Array.from({ length: count }, (_, at) => ({
        signalingServer: { host: `moved-${at}.example.org` },
      }));

    const { token, registered } = await reinviteOver(record, moves(2));
    expect(token.connectionEndpoint).toMatchObject({
      host: "moved-1.example.org",
    });
    expect(registered).toEqual([token.sharedSecret]);

    await expect(reinviteOver(record, moves(9))).rejects.toBeInstanceOf(
      ManagedReinviteSourceChangedError,
    );
    const stored = await getManagedExchange(record.id);
    expect(stored?.sharedSecret).toBe(record.sharedSecret);
  });

  test("is not one where only what no invitation states was edited", async () => {
    const { token, stored } = await reinviteOver(managedRecordFixture(), [
      { label: "Riverbend, renamed" },
    ]);
    expect(stored.label).toBe("Riverbend, renamed");
    expect(stored.sharedSecret).toBe(token.sharedSecret);
  });
});
