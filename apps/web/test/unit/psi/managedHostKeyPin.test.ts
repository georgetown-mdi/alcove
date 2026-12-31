import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  assembleExchangeSpec,
  connectionFromLocator,
} from "@alcove/exchange-file/exchangeFile";
import { UsageError } from "@alcove/errors/errors";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  createManagedExchange,
  getManagedExchange,
  persistManagedExchangeHostKeyPin,
} from "@psi/managed/managedExchangeStore";
import { applyManagedExchangeHostKeyPin } from "@psi/managed/managedRecordConnection";
import { buildManagedExchangeRecord } from "@psi/managed/managedRecordBuild";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

const CURRENT = `SHA256:${"C".repeat(42)}A`;
const ROTATED = `SHA256:${"R".repeat(42)}E`;

/** The server {@link sftpRecord} names. */
const SERVER = { host: "sftp.example.org" };

const linkageTerms = getDefaultLinkageTerms("County Health Dept");

function sftpRecord(): ManagedExchangeRecord {
  return buildManagedExchangeRecord({
    label: "",
    exchangeFile: assembleExchangeSpec({
      connection: connectionFromLocator({
        channel: "sftp",
        host: "sftp.example.org",
        path: "/exchange",
      }),
      linkageTerms,
    }),
  });
}

function pinsOf(record: ManagedExchangeRecord | undefined): unknown {
  const connection: ConnectionConfig | undefined =
    record?.exchangeFile.connection;
  return connection?.channel === "sftp"
    ? connection.server.hostKeyFingerprint
    : undefined;
}

/** `record` with `fingerprint`, read from its own server, pinned. */
function pinned(
  record: ManagedExchangeRecord,
  fingerprint: string,
): ManagedExchangeRecord {
  const result = applyManagedExchangeHostKeyPin(record, fingerprint, SERVER);
  if (result === undefined) throw new Error("the key was not pinned");
  return result;
}

describe("applyManagedExchangeHostKeyPin", () => {
  test("pins a first key, adds a rotated one beside it, and repeats nothing", () => {
    const record = sftpRecord();
    const first = pinned(record, CURRENT);
    expect(pinsOf(first)).toBe(CURRENT);
    expect(pinsOf(record)).toBeUndefined();

    const rotated = pinned(first, ROTATED);
    expect(pinsOf(rotated)).toEqual([CURRENT, ROTATED]);
    expect(pinned(rotated, CURRENT)).toBe(rotated);
  });

  test.each([
    ["another host", { host: "sftp.example.net" }],
    ["another port", { host: "sftp.example.org", port: 2222 }],
  ])("pins nothing read from %s", (_, readFrom) => {
    expect(
      applyManagedExchangeHostKeyPin(sftpRecord(), CURRENT, readFrom),
    ).toBeUndefined();
  });

  test("takes a blank port for 22", () => {
    expect(
      pinsOf(
        applyManagedExchangeHostKeyPin(sftpRecord(), CURRENT, {
          ...SERVER,
          port: 22,
        }),
      ),
    ).toBe(CURRENT);
  });

  test("refuses a text that is not a host-key fingerprint", () => {
    expect(() =>
      applyManagedExchangeHostKeyPin(
        sftpRecord(),
        "C".repeat(42) + "A",
        SERVER,
      ),
    ).toThrow(UsageError);
  });

  test("refuses an exchange that does not connect to an SFTP server", () => {
    const webrtc = buildManagedExchangeRecord({
      label: "",
      exchangeFile: assembleExchangeSpec({
        connection: connectionFromLocator({
          channel: "webrtc",
          host: "signaling.example.org",
        }),
        linkageTerms,
      }),
      side: "inviter",
    });
    expect(() =>
      applyManagedExchangeHostKeyPin(webrtc, CURRENT, SERVER),
    ).toThrow(/does not connect to an SFTP server/);
  });
});

describe("persistManagedExchangeHostKeyPin", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("stores the pin with the exchange, where a later read finds it", async () => {
    const { label, exchangeFile } = sftpRecord();
    const created = await createManagedExchange({ label, exchangeFile });
    await persistManagedExchangeHostKeyPin(created.id, CURRENT, SERVER);
    expect(pinsOf(await getManagedExchange(created.id))).toBe(CURRENT);
    await persistManagedExchangeHostKeyPin(created.id, ROTATED, SERVER);
    expect(pinsOf(await getManagedExchange(created.id))).toEqual([
      CURRENT,
      ROTATED,
    ]);
  });
});
