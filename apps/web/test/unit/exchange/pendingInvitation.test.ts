import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  CSV_LINE_BYTE_CEILING,
  CsvLineByteCeilingError,
  CsvRowParseError,
} from "@alcove/csv/file";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/signing/signingIdentity";
import { MAX_ENCODED_INVITATION_LENGTH } from "@alcove/exchange-file/invitation";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  clearPendingInvitation,
  keptSftpRunRecord,
  offerPendingInvitation,
  onInvitationExpiry,
  prunePendingInvitation,
  readPendingInvitation,
  resumeFromChosenFile,
  writePendingInvitation,
} from "../../../src/exchange/pendingInvitation.js";
import {
  deepLinkFor,
  generateInvitation,
} from "../../../src/psi/invitation.js";

import type { CommittedHostedSftp } from "../../../src/exchange/hostedSftpRun.js";
import type { InvitationLocation } from "../../../src/psi/invitation.js";

const location: InvitationLocation = {
  origin: "https://example.org",
  signaling: { host: "example.org", port: 443, path: "/api/", secure: true },
};

const CSV = "first_name,last_name,dob\nAlice,Smith,1990-01-02\n";

const STORAGE_KEY = "alcove-pending-invitation";

/** A sessionStorage stand-in for the node environment. */
function memoryStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(key) ?? null,
    key: (index) => Array.from(entries.keys())[index] ?? null,
    removeItem: (key) => {
      entries.delete(key);
    },
    setItem: (key, value) => {
      entries.set(key, value);
    },
  };
}

let storage: Storage;
beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("location", { origin: location.origin });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function mint() {
  return generateInvitation({
    allowedRelays: undefined,
    inviterName: "County Health Dept",
    file: Readable.from(CSV),
    location,
  });
}

const context = { inviterName: "County Health Dept", fileName: "c.csv" };

describe("the invitation kept for a resume", () => {
  test("reads back as the minted invitation, less the rows", async () => {
    const minted = await mint();
    writePendingInvitation(minted, context);

    const stored = storage.getItem(STORAGE_KEY) ?? "";
    expect(stored).not.toContain("Alice");

    const pending = await readPendingInvitation(new Date());
    expect(pending).toBeDefined();
    const { rawRows, ...rest } = minted;
    expect(rawRows.length).toBe(1);
    expect(pending?.invitation).toEqual(rest);
    expect(pending?.inviterName).toBe(context.inviterName);
    expect(pending?.fileName).toBe(context.fileName);
  });

  test("keeps the signing identity's fingerprint and no key material", async () => {
    const identity = await generateSigningIdentity("County Health Dept");
    const signingFingerprint = await computeCertificateFingerprint(
      identity.certificate,
    );
    writePendingInvitation(await mint(), { ...context, signingFingerprint });

    const stored = JSON.parse(storage.getItem(STORAGE_KEY) ?? "") as Record<
      string,
      unknown
    >;
    expect(stored.signingFingerprint).toBe(signingFingerprint);
    const text = storage.getItem(STORAGE_KEY) ?? "";
    expect(text).not.toContain(identity.privateKey.d);
    expect(text).not.toContain(identity.certificate.publicKey.x);
    expect(text).not.toContain(identity.certificate.signature);

    const pending = await readPendingInvitation(new Date());
    expect(pending?.signingFingerprint).toBe(signingFingerprint);
  });

  test("an invitation written without signing reads back with no fingerprint", async () => {
    writePendingInvitation(await mint(), context);
    expect(storage.getItem(STORAGE_KEY)).not.toContain("signingFingerprint");
    const pending = await readPendingInvitation(new Date());
    expect(pending).toBeDefined();
    expect(pending).not.toHaveProperty("signingFingerprint");
  });

  test("keeps the matched-key choice the mint decided", async () => {
    const minted = await generateInvitation({
      allowedRelays: undefined,
      inviterName: "County Health Dept",
      file: Readable.from(CSV),
      location,
      includeMatchingKey: true,
    });
    expect(minted.includeMatchingKey).toBe(true);
    writePendingInvitation(minted, context);
    const pending = await readPendingInvitation(new Date());
    expect(pending?.invitation.includeMatchingKey).toBe(true);
  });

  test("keeps the columns allowed to be blank, and a resume runs under them", async () => {
    const minted = await generateInvitation({
      allowedRelays: undefined,
      inviterName: "County Health Dept",
      file: Readable.from(CSV),
      location,
      allowedBlankColumns: ["dob", "not in the file"],
    });
    expect(minted.allowedBlankColumns).toEqual(["dob"]);
    writePendingInvitation(minted, context);

    const pending = await readPendingInvitation(new Date());
    if (pending === undefined) throw new Error("no pending invitation");
    const outcome = await resumeFromChosenFile(pending, Readable.from(CSV));
    if (outcome.kind !== "resumed") throw new Error(outcome.kind);
    expect(outcome.invitation).toEqual(minted);
  });

  test.each([
    ["no list", "dob"],
    ["a column the file lacks", ["ssn"]],
  ])("does not offer an entry allowing %s to be blank", async (_, allowed) => {
    writePendingInvitation(await mint(), context);
    const entry = JSON.parse(storage.getItem(STORAGE_KEY) ?? "") as object;
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...entry, allowedBlankColumns: allowed }),
    );
    expect(await readPendingInvitation(new Date())).toBeUndefined();
  });

  test("keeps the allowed relays the mint took, and a resume runs under them", async () => {
    const minted = await generateInvitation({
      allowedRelays: ["relay.example.org", "backup.example.org:443"],
      inviterName: "County Health Dept",
      file: Readable.from(CSV),
      location,
    });
    writePendingInvitation(minted, context);
    expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? "")).toMatchObject({
      v: 2,
      allowedRelays: ["relay.example.org", "backup.example.org:443"],
    });

    const pending = await readPendingInvitation(new Date());
    if (pending === undefined) throw new Error("no pending invitation");
    expect(pending.invitation.allowedRelays).toEqual([
      "relay.example.org",
      "backup.example.org:443",
    ]);
    const outcome = await resumeFromChosenFile(pending, Readable.from(CSV));
    if (outcome.kind !== "resumed") throw new Error(outcome.kind);
    expect(outcome.invitation.allowedRelays).toEqual([
      "relay.example.org",
      "backup.example.org:443",
    ]);
  });

  test("keeps the relay and the switch the mint took, and a resume runs under them", async () => {
    const ownRelay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      stun: [],
    };
    const minted = await generateInvitation({
      allowedRelays: undefined,
      inviterName: "County Health Dept",
      file: Readable.from(CSV),
      location,
      ownRelay,
      defaultRelayOn: true,
    });
    writePendingInvitation(minted, context);
    expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? "")).toMatchObject({
      ownRelay,
      defaultRelayOn: true,
    });

    const pending = await readPendingInvitation(new Date());
    if (pending === undefined) throw new Error("no pending invitation");
    const outcome = await resumeFromChosenFile(pending, Readable.from(CSV));
    if (outcome.kind !== "resumed") throw new Error(outcome.kind);
    expect(outcome.invitation.ownRelay).toEqual(ownRelay);
    expect(outcome.invitation.defaultRelayOn).toBe(true);
  });

  /** Store an invitation whose token, and own relay unless `tokenOnly`, name
   * `commaStun` as their one stun entry, as a build before the split wrote
   * it. */
  async function storeWithStunEntry(
    commaStun: string,
    tokenOnly = false,
  ): Promise<void> {
    const ownRelay = {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      stun: ["stun:a.org:3478"],
    };
    const minted = await generateInvitation({
      allowedRelays: undefined,
      inviterName: "County Health Dept",
      file: Readable.from(CSV),
      location,
      ownRelay,
      defaultRelayOn: true,
    });
    writePendingInvitation(minted, context);
    const entry = JSON.parse(storage.getItem(STORAGE_KEY) ?? "") as {
      encoded: string;
      deepLink: string;
      ownRelay: { stun: Array<string> };
    };
    const body = Buffer.from(entry.encoded.slice(0, -6), "base64url")
      .toString("utf8")
      .replace("stun:a.org:3478", commaStun);
    const bytes = Buffer.from(body, "utf8");
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const encoded =
      bytes.toString("base64url") +
      Buffer.from(hash).subarray(0, 4).toString("base64url");
    entry.deepLink = entry.deepLink.replace(entry.encoded, encoded);
    entry.encoded = encoded;
    if (!tokenOnly) entry.ownRelay.stun = [commaStun];
    storage.setItem(STORAGE_KEY, JSON.stringify(entry));
  }

  test("an invitation stored with a stun entry joining urls with commas resumes with those urls", async () => {
    await storeWithStunEntry("stun:a.org:3478,b.org");
    const split = ["stun:a.org:3478", "stun:b.org"];

    const pending = await readPendingInvitation(new Date());
    expect(pending?.invitation.ownRelay?.stun).toEqual(split);
    expect(pending?.invitation.connectionEndpoint).toMatchObject({
      relay: { stun: split },
    });
  });

  test.each([
    ["a url that is not valid", "stun:a.org:3478,b.org,https://c.org", false],
    ["an empty part", "stun:a.org:3478,", false],
    ["an empty part in its token alone", "stun:a.org:3478,", true],
  ])(
    "an invitation stored with a stun entry joining %s is not offered, is removed, and is reported once",
    async (_, commaStun, tokenOnly) => {
      await storeWithStunEntry(commaStun, tokenOnly);

      expect(await readPendingInvitation(new Date())).toBeUndefined();
      expect(storage.getItem(STORAGE_KEY)).toBeNull();
      expect(await offerPendingInvitation(new Date())).toEqual({
        kind: "dropped-relay-url",
      });
      expect(await offerPendingInvitation(new Date())).toBeUndefined();
    },
  );

  test("an entry removed for another reason is not reported", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify({ encoded: "x" }));

    expect(await offerPendingInvitation(new Date())).toBeUndefined();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
    expect(storage.length).toBe(0);
  });

  test("an invitation minted with no relay keeps none, and the switch off", async () => {
    writePendingInvitation(await mint(), context);
    const entry: unknown = JSON.parse(storage.getItem(STORAGE_KEY) ?? "");
    expect(entry).not.toHaveProperty("ownRelay");
    expect(entry).not.toHaveProperty("defaultRelayOn");
    const pending = await readPendingInvitation(new Date());
    expect(pending?.invitation).not.toHaveProperty("ownRelay");
    expect(pending?.invitation).not.toHaveProperty("defaultRelayOn");
  });

  test("an invitation minted with no allowed relays keeps none", async () => {
    writePendingInvitation(await mint(), context);
    expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? "")).not.toHaveProperty(
      "allowedRelays",
    );
    const pending = await readPendingInvitation(new Date());
    expect(pending?.invitation).not.toHaveProperty("allowedRelays");
  });

  async function pendingFor(minted: Awaited<ReturnType<typeof mint>>) {
    writePendingInvitation(minted, context);
    const pending = await readPendingInvitation(new Date());
    if (pending === undefined) throw new Error("no pending invitation");
    return pending;
  }

  test("the same file resumes on its rows", async () => {
    const minted = await mint();
    const pending = await pendingFor(minted);
    expect(pending.rowCount).toBe(1);

    expect(await resumeFromChosenFile(pending, Readable.from(CSV))).toEqual({
      kind: "resumed",
      invitation: minted,
    });
  });

  test.each([
    [
      "columns in another order",
      "dob,last_name,first_name\n1990-01-02,Smith,Alice\n",
    ],
    ["other columns", "first_name,last_name\nAlice,Smith\n"],
    [
      "the same columns and another number of rows",
      `${CSV}Bob,Jones,1985-03-04\n`,
    ],
  ])("a file with %s does not resume", async (_, csv) => {
    const pending = await pendingFor(await mint());
    expect(await resumeFromChosenFile(pending, Readable.from(csv))).toEqual({
      kind: "mismatch",
    });
  });

  test("a file whose parse reports a fault does not resume", async () => {
    const pending = await pendingFor(await mint());
    expect(
      await resumeFromChosenFile(
        pending,
        Readable.from('first_name,last_name,dob\n"Alice,Smith,1990-01-02\n'),
      ),
    ).toEqual({ kind: "unreadable" });
  });

  const failingWith = (error: Error) =>
    new Readable({
      read() {
        this.destroy(error);
      },
    });

  test.each([
    new CsvLineByteCeilingError("a line is too long"),
    new CsvRowParseError("a quote is not closed"),
  ])("a read refused with $name says the file is not a CSV", async (error) => {
    const pending = await pendingFor(await mint());
    expect(await resumeFromChosenFile(pending, failingWith(error))).toEqual({
      kind: "unreadable",
    });
  });

  test("a file that could not be loaded is said to be gone, not a bad CSV", async () => {
    const pending = await pendingFor(await mint());
    const gone = failingWith(new TypeError("network error"));
    expect(await resumeFromChosenFile(pending, gone)).toEqual({
      kind: "not-loaded",
      message:
        "The file may have been moved or deleted since you chose it. Choose " +
        "it again, or discard the invitation and create a new one.",
    });
  });

  test("a single-column file, whose parse reports no delimiter, resumes", async () => {
    const pending = await pendingFor(await mint());
    const singleColumn = {
      ...pending,
      invitation: { ...pending.invitation, columns: ["ssn"] },
      rowCount: 2,
    };
    expect(
      await resumeFromChosenFile(
        singleColumn,
        Readable.from("ssn\n123-45-6789\n987-65-4321\n"),
      ),
    ).toMatchObject({ kind: "resumed" });
  });

  test("an invitation that expired after it was offered does not resume and is removed", async () => {
    const pending = await pendingFor(await mint());
    const lapsed = {
      ...pending,
      invitation: {
        ...pending.invitation,
        expires: new Date(Date.now() - 1000).toISOString(),
      },
    };
    expect(await resumeFromChosenFile(lapsed, Readable.from(CSV))).toEqual({
      kind: "expired",
    });
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  test("an expired invitation is not offered and is removed", async () => {
    const minted = await mint();
    writePendingInvitation(minted, context);
    const later = new Date(Date.parse(minted.expires) + 1000);
    expect(await readPendingInvitation(later)).toBeUndefined();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  test.each([
    ["not JSON", "{"],
    ["a JSON array", "[]"],
    ["a version-1 entry", JSON.stringify({ v: 1 })],
  ])("an entry that is %s is not offered and is removed", async (_, raw) => {
    storage.setItem(STORAGE_KEY, raw);
    expect(await readPendingInvitation(new Date())).toBeUndefined();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  /** The entry the writer stores for a fresh invitation, as plain fields. */
  async function writtenEntry(): Promise<Record<string, unknown>> {
    writePendingInvitation(await mint(), { ...context, csvDelimiter: ";" });
    return JSON.parse(storage.getItem(STORAGE_KEY) ?? "") as Record<
      string,
      unknown
    >;
  }

  test("the entry as written reads back", async () => {
    storage.setItem(STORAGE_KEY, JSON.stringify(await writtenEntry()));
    expect(await readPendingInvitation(new Date())).toBeDefined();
  });

  const oversized = (length: number) => "x".repeat(length + 1);

  test.each<[string, (entry: Record<string, unknown>) => void]>([
    ["is missing a member", (entry) => delete entry.fileName],
    ["holds an extra member", (entry) => (entry.rows = [])],
    [
      "holds an oversized inviter name",
      (entry) => (entry.inviterName = oversized(MAX_TEXT_LENGTH)),
    ],
    [
      "holds an oversized file name",
      (entry) => (entry.fileName = oversized(255)),
    ],
    [
      "holds an oversized column name",
      (entry) => (entry.columns = [oversized(CSV_LINE_BYTE_CEILING)]),
    ],
    [
      "holds more columns than a header line can name",
      (entry) =>
        (entry.columns = Array.from(
          { length: CSV_LINE_BYTE_CEILING / 2 + 1 },
          () => "c",
        )),
    ],
    ["holds no columns", (entry) => (entry.columns = [])],
    [
      "holds an oversized invitation",
      (entry) => {
        entry.encoded = oversized(MAX_ENCODED_INVITATION_LENGTH);
        entry.deepLink = deepLinkFor(location.origin, entry.encoded as string);
      },
    ],
    [
      "holds a deep link for another origin",
      (entry) =>
        (entry.deepLink = deepLinkFor(
          "https://elsewhere.example",
          entry.encoded as string,
        )),
    ],
    [
      "holds an invitation whose decode fails",
      (entry) => {
        entry.encoded = "AAAA";
        entry.deepLink = deepLinkFor(location.origin, "AAAA");
      },
    ],
    ["holds a fractional row count", (entry) => (entry.rowCount = 1.5)],
    ["holds a negative row count", (entry) => (entry.rowCount = -1)],
    [
      "holds a delimiter the app does not offer",
      (entry) => (entry.csvDelimiter = ";;"),
    ],
    [
      "holds a matched-key choice the app does not write",
      (entry) => (entry.includeMatchingKey = false),
    ],
    [
      "holds allowed relays that are not a list",
      (entry) => (entry.allowedRelays = "relay.example.org"),
    ],
    [
      "holds an allowed relay not in its normalized form",
      (entry) => (entry.allowedRelays = ["Relay.Example.org"]),
    ],
    [
      "holds an allowed relay naming a scheme",
      (entry) => (entry.allowedRelays = ["turns:relay.example.org:443"]),
    ],
    [
      "holds a relay holding a credential",
      (entry) =>
        (entry.ownRelay = {
          turn: ["turn:relay.example.org"],
          stun: [],
          credential: "not-a-real-credential",
        }),
    ],
    ["holds a switch written off", (entry) => (entry.defaultRelayOn = false)],
    [
      "holds a signing fingerprint not in the fingerprint form",
      (entry) => (entry.signingFingerprint = "not-a-fingerprint"),
    ],
    [
      "holds a signing fingerprint that is not a string",
      (entry) => (entry.signingFingerprint = 7),
    ],
    [
      "holds an allowed relay twice",
      (entry) =>
        (entry.allowedRelays = ["relay.example.org", "relay.example.org"]),
    ],
  ])("an entry that %s is not offered and is removed", async (_, damage) => {
    const entry = await writtenEntry();
    damage(entry);
    storage.setItem(STORAGE_KEY, JSON.stringify(entry));
    expect(await readPendingInvitation(new Date())).toBeUndefined();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  test.each([
    ["200 CJK characters, 592 UTF-8 bytes", "\u6587".repeat(196) + ".csv"],
    ["255 characters past the BMP", "\u{1f600}".repeat(251) + ".csv"],
  ])(
    "a file name of %s, which a file system holds, reads back",
    async (_, fileName) => {
      writePendingInvitation(await mint(), { ...context, fileName });
      expect((await readPendingInvitation(new Date()))?.fileName).toBe(
        fileName,
      );
    },
  );

  test("a resume on a 200-character CJK file name, 592 UTF-8 bytes, keeps the name", async () => {
    const fileName = "\u6587".repeat(196) + ".csv";
    writePendingInvitation(await mint(), { ...context, fileName });
    const pending = await readPendingInvitation(new Date());
    if (pending === undefined) throw new Error("no pending invitation");
    const outcome = await resumeFromChosenFile(pending, Readable.from(CSV));
    if (outcome.kind !== "resumed") throw new Error(outcome.kind);

    writePendingInvitation(outcome.invitation, { ...context, fileName });
    expect((await readPendingInvitation(new Date()))?.fileName).toBe(fileName);
  });

  test("a file name past 255 characters is not offered and is removed", async () => {
    const entry = await writtenEntry();
    entry.fileName = "\u6587".repeat(256);
    storage.setItem(STORAGE_KEY, JSON.stringify(entry));
    expect(await readPendingInvitation(new Date())).toBeUndefined();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  test("pruning removes an expired entry and keeps a live one", async () => {
    const minted = await mint();
    writePendingInvitation(minted, context);
    await prunePendingInvitation(new Date());
    expect(storage.getItem(STORAGE_KEY)).not.toBeNull();

    await prunePendingInvitation(new Date(Date.parse(minted.expires) + 1000));
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  test("a deep link that does not hold the invitation is refused", async () => {
    const minted = await mint();
    writePendingInvitation(
      { ...minted, deepLink: "https://example.org/accept#other" },
      context,
    );
    expect(await readPendingInvitation(new Date())).toBeUndefined();
  });

  test("clearing removes the entry", async () => {
    writePendingInvitation(await mint(), context);
    clearPendingInvitation();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe("an SFTP invitation kept for a resume", () => {
  const RELAY_URL = "wss://relay.example.org/sftp";
  const FINGERPRINT = "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";
  const RUN_ID = "3f0c2f0e-6c0b-4f43-9f0e-2d8c3c1f7a10";
  const RETAIN = {
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
  };
  const oneFolder = {
    host: "sftp.example.org",
    port: 2222,
    path: "/county/ dropbox",
  };
  const twoFolders = {
    host: "sftp.example.org",
    inboundPath: "/county/in",
    outboundPath: "/county/out",
  };

  function hostedSftp(
    folders: typeof oneFolder | typeof twoFolders = oneFolder,
    {
      retain = "inboundPath" in folders,
      pinned = false,
    }: { retain?: boolean; pinned?: boolean } = {},
  ): CommittedHostedSftp {
    return {
      connection: {
        channel: "sftp",
        server: {
          ...folders,
          username: "ana",
          ...(pinned && { hostKeyFingerprint: [FINGERPRINT] }),
        },
        ...(retain && { options: RETAIN }),
      },
      relayUrl: RELAY_URL,
    };
  }

  async function mintOver({ connection, relayUrl }: CommittedHostedSftp) {
    const {
      username: _u,
      hostKeyFingerprint: _k,
      ...folders
    } = connection.server;
    return generateInvitation({
      allowedRelays: undefined,
      inviterName: "County Health Dept",
      file: Readable.from(CSV),
      location,
      connectionEndpoint: { channel: "sftp", ...folders, relayUrl },
      retainsFiles: connection.options?.retainFiles === true,
    });
  }

  async function keep(run: CommittedHostedSftp) {
    const minted = await mintOver(run);
    writePendingInvitation(minted, { ...context, hostedSftp: run });
    return minted;
  }

  const entry = () =>
    JSON.parse(storage.getItem(STORAGE_KEY) ?? "null") as Record<
      string,
      unknown
    > & { sftp: Record<string, unknown> };

  test.each([
    ["one folder, its files removed", hostedSftp()],
    ["one folder, its files kept", hostedSftp(oneFolder, { retain: true })],
    ["separate folders", hostedSftp(twoFolders)],
    ["a typed server fingerprint", hostedSftp(oneFolder, { pinned: true })],
  ])("reads back as the connection it was created on: %s", async (_, run) => {
    const minted = await keep(run);
    const pending = await readPendingInvitation(new Date());
    expect(pending?.hostedSftp).toEqual(run);
    expect(pending?.invitation.encoded).toBe(minted.encoded);
  });

  test("holds no password, nor anything that differs with it", async () => {
    const written: Array<string> = [];
    const watched = (): Storage => {
      const store = memoryStorage();
      const { setItem } = store;
      store.setItem = (key, value) => {
        written.push(key, value);
        setItem(key, value);
      };
      return store;
    };
    const minted = await mintOver(hostedSftp());
    const writesFor = async (password: string) => {
      keptSftpRunRecord(minted.encoded).nothingLeft(RUN_ID);
      storage = watched();
      vi.stubGlobal("sessionStorage", storage);
      vi.stubGlobal("localStorage", watched());
      written.length = 0;
      const run = hostedSftp();
      const typed = {
        ...run,
        password,
        connection: {
          ...run.connection,
          server: { ...run.connection.server, password },
        },
      };
      writePendingInvitation(minted, { ...context, hostedSftp: typed });
      const record = keptSftpRunRecord(minted.encoded);
      record.began(RUN_ID);
      record.partnerMet(RUN_ID, "partner");
      writePendingInvitation(minted, { ...context, hostedSftp: typed });
      await readPendingInvitation(new Date());
      return [...written];
    };
    const first = await writesFor("first-example-password");
    expect(first).toHaveLength(8);
    expect(first.join()).not.toContain("first-example-password");
    expect(await writesFor("another-example-password")).toEqual(first);
    expect(Object.keys(entry().sftp).sort()).toEqual(["run", "username"]);
  });

  test("keeps the last run through a rewrite, for the run after a reload to clear", async () => {
    const run = hostedSftp();
    const minted = await keep(run);
    const record = keptSftpRunRecord(minted.encoded);
    expect(record.interrupted()).toBeUndefined();
    record.began(RUN_ID);
    expect(record.interrupted()).toEqual({ id: RUN_ID });
    record.partnerMet(RUN_ID, "partner");
    writePendingInvitation(minted, { ...context, hostedSftp: run });
    expect(record.interrupted()).toEqual({ id: RUN_ID, partnerId: "partner" });
    expect(entry().sftp.run).toEqual({ id: RUN_ID, partnerId: "partner" });
    expect((await readPendingInvitation(new Date()))?.hostedSftp).toEqual(run);
  });

  test("drops a run only on word of that run", async () => {
    const minted = await keep(hostedSftp());
    const record = keptSftpRunRecord(minted.encoded);
    record.began(RUN_ID);
    record.nothingLeft("8e0c0b1e-6c0a-4f5e-9d43-0a5a3f0f8f10");
    expect(record.interrupted()).toEqual({ id: RUN_ID });
    record.nothingLeft(RUN_ID);
    expect(record.interrupted()).toBeUndefined();
    expect(entry().sftp).not.toHaveProperty("run");
  });

  test("holds the last run for a retry on the page where storage refuses the entry", async () => {
    vi.stubGlobal("sessionStorage", {
      ...memoryStorage(),
      setItem: () => {
        throw new Error("storage refused");
      },
    });
    const { encoded } = await mintOver(hostedSftp());
    keptSftpRunRecord(encoded).began(RUN_ID);
    expect(keptSftpRunRecord(encoded).interrupted()).toEqual({ id: RUN_ID });
  });

  test("another invitation's run is neither read nor written over it", async () => {
    await keep(hostedSftp());
    const before = storage.getItem(STORAGE_KEY);
    keptSftpRunRecord((await mint()).encoded).began(RUN_ID);
    expect(storage.getItem(STORAGE_KEY)).toBe(before);
  });

  test.each<[string, (sftp: Record<string, unknown>) => unknown]>([
    ["has no SFTP fields", () => undefined],
    ["holds SFTP fields that are not an object", () => "ana"],
    ["has no username", ({ username: _username, ...rest }) => rest],
    ["holds an empty username", (sftp) => ({ ...sftp, username: "" })],
    [
      "holds a username over the bound",
      (sftp) => ({ ...sftp, username: "u".repeat(4097) }),
    ],
    [
      "holds a username the form refuses",
      (sftp) => ({ ...sftp, username: " " }),
    ],
    [
      "holds a malformed server fingerprint",
      (sftp) => ({ ...sftp, hostKeyFingerprint: "SHA256:short" }),
    ],
    ["holds a password", (sftp) => ({ ...sftp, password: "typed" })],
    ["holds a server", (sftp) => ({ ...sftp, host: "elsewhere.example" })],
    [
      "holds a run id this app does not write",
      (sftp) => ({ ...sftp, run: { id: "../partner" } }),
    ],
    [
      "holds a run with an extra member",
      (sftp) => ({ ...sftp, run: { id: RUN_ID, path: "/elsewhere" } }),
    ],
  ])("an entry that %s is not offered and is removed", async (_, damage) => {
    await keep(hostedSftp());
    const kept = entry();
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...kept, sftp: damage(kept.sftp) }),
    );
    expect(await readPendingInvitation(new Date())).toBeUndefined();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  test("SFTP fields beside an invitation over WebRTC are refused", async () => {
    writePendingInvitation(await mint(), context);
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...entry(), sftp: { username: "ana" } }),
    );
    expect(await readPendingInvitation(new Date())).toBeUndefined();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe("the claim on a kept invitation", () => {
  /** Keep an invitation as a tab that could take no lock does, then give
   * this tab a lock manager that finds the lock held for its first
   * `refusals` requests; the manager's request function. */
  async function keepThenLockRefusing(refusals: number) {
    vi.stubGlobal("navigator", {});
    writePendingInvitation(await mint(), context);
    const request = vi.fn(
      (
        name: string,
        _options: LockOptions,
        callback: (lock: Lock | null) => Promise<unknown>,
      ) =>
        callback(
          request.mock.calls.length <= refusals
            ? null
            : { name, mode: "exclusive" },
        ),
    );
    vi.stubGlobal("navigator", { locks: { request } });
    return request;
  }

  afterEach(() => {
    clearPendingInvitation();
  });

  test("is asked for again after it is found held, and the invitation is offered when the second ask is granted", async () => {
    const request = await keepThenLockRefusing(1);
    expect((await offerPendingInvitation(new Date()))?.kind).toBe("offer");
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("found held on both asks, says the invitation is open elsewhere", async () => {
    const request = await keepThenLockRefusing(2);
    expect((await offerPendingInvitation(new Date()))?.kind).toBe(
      "open-elsewhere",
    );
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("is not asked for again once granted", async () => {
    const request = await keepThenLockRefusing(0);
    expect((await offerPendingInvitation(new Date()))?.kind).toBe("offer");
    expect((await offerPendingInvitation(new Date()))?.kind).toBe("offer");
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("the expiry wait", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  afterEach(() => {
    vi.useRealTimers();
  });

  test("fires at an expiry past the longest timer, and not before", () => {
    vi.useFakeTimers();
    const expires = new Date(Date.now() + 30 * DAY_MS).toISOString();
    const onExpired = vi.fn();
    onInvitationExpiry(expires, onExpired);

    vi.advanceTimersByTime(30 * DAY_MS - 1000);
    expect(onExpired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onExpired).toHaveBeenCalledOnce();
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(expires));
  });

  test("fires when the page is shown after its expiry passed while hidden", () => {
    vi.useFakeTimers();
    const pageDocument = new EventTarget();
    vi.stubGlobal("document", pageDocument);
    const expires = new Date(Date.now() + 30 * DAY_MS).toISOString();
    const onExpired = vi.fn();
    onInvitationExpiry(expires, onExpired);

    // The clock moves past the expiry with no timer firing, as it does for a
    // suspended page.
    vi.setSystemTime(Date.parse(expires) + 1000);
    expect(onExpired).not.toHaveBeenCalled();
    pageDocument.dispatchEvent(new Event("visibilitychange"));
    expect(onExpired).toHaveBeenCalledOnce();
  });

  test("does not fire once stopped", () => {
    vi.useFakeTimers();
    const onExpired = vi.fn();
    const stop = onInvitationExpiry(
      new Date(Date.now() + 1000).toISOString(),
      onExpired,
    );
    stop();
    vi.advanceTimersByTime(2000);
    expect(onExpired).not.toHaveBeenCalled();
  });
});
