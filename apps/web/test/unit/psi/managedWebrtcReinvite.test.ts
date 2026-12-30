import { describe, expect, test, vi } from "vitest";

import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { DEMO_SITE_ORIGIN } from "@alcove/exchange-file/demoSiteLink";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { termsResolvingPayloadReceive } from "@alcove/linkage-terms/recurringTerms";
import { termsStatingDeclaredPayloadSend } from "@alcove/linkage-terms/metadata";

import {
  applyManagedExchangeAcceptedReinvite,
  takesPartnerInvitationInPlace,
  takesPartnerReinvite,
} from "@psi/managed/managedRecordReinvite";
import {
  partnerReinviteMatchesRecord,
  readPartnerReinvite,
} from "@psi/managed/managedReinviteAccept";
import {
  pastedInvitationSigning,
  savedExchangesForInvitation,
  takePartnerReinvite,
} from "@psi/managed/managedReinviteAcceptDriver";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { composeManagedReinvite } from "@psi/managed/managedReinvite";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { managedRecordFixture } from "../../utils/managedRecordFixture";
import { partnerReinviteTakenMessage } from "../../../src/recurring/partnerReinviteModel";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { RelayLocator } from "@alcove/connection-settings/connection";
import type { RelayUrls } from "@psi/transport/ownRelaySetting";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

/**
 * A webrtc acceptor's saved exchange taking its partner's fresh invitation
 * in place, as the accept page offers it: the same reading, refusals and
 * write as the SFTP take, with the invitation's coordination server and
 * relay stored as an accept of it stores them, and the scan that finds the
 * saved exchanges an opened invitation is offered to.
 */

const NOW = Date.now() + 60_000;
const RETIRED = { verifier: "A".repeat(43), at: 0 };
const INVITER_TERMS: LinkageTerms =
  getDefaultLinkageTerms("County Health Dept");
const ACCEPTED_TERMS = deriveAcceptedLinkageTerms(
  INVITER_TERMS,
  "Riverbend Clinic",
);
const PARTNER_PIN = `${"P".repeat(42)}A`;
const NEW_PIN = `${"Q".repeat(42)}A`;
const SAVED_SERVER = { host: "signaling.example.org", port: 443 };
const SAVED_RELAY: RelayLocator = { turn: ["turn:turn.example.org:3478"] };
const SCHEDULE = {
  anchor: "2026-01-05T14:00:00.000Z",
  intervalDays: 7,
  windowSeconds: 3600,
  nextWindow: "2026-01-12T14:00:00.000Z",
  consecutiveMisses: 0,
};
const OWN_RELAY = { turn: ["turn:own.example.net:3478"], stun: [] };
const LEFT_OUT_SENTENCE =
  "The invitation names a relay this exchange's allowed relays leave out, so " +
  "its runs do not use it until you add it to Allowed relays under Local " +
  "settings on the exchange's page.";

function webrtcRecord(
  side: "inviter" | "acceptor",
  overrides: Partial<ManagedExchangeRecord> = {},
  {
    signing,
    server = SAVED_SERVER,
    relay = side === "acceptor" ? SAVED_RELAY : undefined,
    linkageTerms = side === "inviter" ? INVITER_TERMS : ACCEPTED_TERMS,
  }: {
    signing?: { mode: "certificate"; partnerFingerprint?: string };
    server?: { host: string; port?: number; path?: string };
    relay?: RelayLocator;
    linkageTerms?: LinkageTerms;
  } = {},
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    managedRecordFixture({
      id: `${side}-record`,
      side,
      exchangeFile: composeManagedExchangeFile({
        connection: {
          channel: "webrtc",
          ...server,
          ...(relay !== undefined ? { relay } : {}),
        },
        allowedRelays: ["turn.example.org", "own.example.net"],
        linkageTerms,
        ...(signing !== undefined ? { signing } : {}),
      }),
      schedule: SCHEDULE,
      tokenMaxAgeDays: 30,
      ownRelay: OWN_RELAY,
      ...(signing !== undefined
        ? {
            signingIdentity: {
              kind: "browser" as const,
              fingerprint: `${"O".repeat(42)}A`,
            },
          }
        : {}),
      ...overrides,
    }),
  );
}

/** The fresh invitation the inviter's saved exchange mints, decoded. */
async function inviterReinvite({
  record = webrtcRecord("inviter"),
  secret = generateSharedSecret(),
  ownRelay = { turn: ["turn:turn.example.org:3478"] },
}: {
  record?: RunnableManagedExchangeRecord;
  secret?: string;
  ownRelay?: RelayUrls;
} = {}): Promise<{ token: InvitationToken; encoded: string }> {
  const reinvite = await composeManagedReinvite(
    record,
    { origin: "https://app.example.org", signaling: "saved" },
    {
      generateSecret: () => secret,
      encode: encodeInvitation,
      now: () => NOW,
      ownRelay,
      defaultRelay: undefined,
    },
  );
  return {
    token: await decodeInvitation(reinvite.encoded),
    encoded: reinvite.encoded,
  };
}

describe("a webrtc acceptor's saved exchange taking the fresh invitation", () => {
  test("is the acceptor side's, offered on the accept page rather than pasted on its own page", () => {
    expect(takesPartnerInvitationInPlace(webrtcRecord("acceptor"))).toBe(true);
    expect(takesPartnerInvitationInPlace(webrtcRecord("inviter"))).toBe(false);
    expect(takesPartnerReinvite(webrtcRecord("acceptor"))).toBe(false);
  });

  test("terms that match take the secret, and keep the label, schedule, age policy and own relays", async () => {
    const record = webrtcRecord("acceptor", {
      label: "Riverbend quarterly",
      lastRun: { at: "2026-07-01T09:00:00.000Z", outcome: "failed" },
    });
    const secret = generateSharedSecret();
    const { token } = await inviterReinvite({ secret });

    expect(partnerReinviteMatchesRecord(record, token)).toBe(true);
    const reading = readPartnerReinvite(record, token, NOW);
    expect(reading).toMatchObject({
      kind: "takes",
      rotation: { sharedSecret: secret, expires: token.expires },
      keptSettings: [],
      takenSettings: [],
    });
    if (reading.kind !== "takes") throw new Error("not taken");
    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );

    expect(taken.sharedSecret).toBe(secret);
    expect(taken.expires).toBe(token.expires);
    expect(taken.lastRun).toBeUndefined();
    expect(taken.rotationHistory).toEqual([{ verifier: RETIRED.verifier }]);
    expect(taken.label).toBe("Riverbend quarterly");
    expect(taken.schedule).toEqual(SCHEDULE);
    expect(taken.tokenMaxAgeDays).toBe(30);
    expect(taken.ownRelay).toEqual(OWN_RELAY);
    expect(taken.exchangeFile).toEqual(record.exchangeFile);
  });

  describe("after a completed run filled the inviter's unset payload.receive", () => {
    const sending = (isPayload: boolean): Metadata => [
      { name: "program", type: "other", role: "payload", isPayload },
    ];
    const inviterTerms: LinkageTerms = {
      ...INVITER_TERMS,
      payload: { send: [] },
    };
    const acceptorTerms = deriveAcceptedLinkageTerms(
      inviterTerms,
      "Riverbend Clinic",
    );

    const savedAs = (
      side: "inviter" | "acceptor",
      linkageTerms: LinkageTerms,
      metadata?: Metadata,
    ) =>
      webrtcRecord(side, {
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", ...SAVED_SERVER },
          linkageTerms,
          ...(metadata !== undefined ? { metadata } : {}),
        }),
      });

    /** The acceptor's saved exchange, stating no send unless `stated` names it, whose runs send as
     * `now` declares, reading the re-invite made after a run that sent as
     * `atRun` declares. */
    async function reading(atRun: Metadata, now: Metadata, stated?: string) {
      expect(acceptorTerms.payload?.send).toBeUndefined();
      const { token } = await inviterReinvite({
        record: savedAs(
          "inviter",
          termsResolvingPayloadReceive(
            inviterTerms,
            termsStatingDeclaredPayloadSend(acceptorTerms, atRun),
          ),
        ),
      });
      return readPartnerReinvite(
        savedAs(
          "acceptor",
          stated === undefined
            ? acceptorTerms
            : {
                ...acceptorTerms,
                payload: {
                  ...acceptorTerms.payload,
                  send: [{ name: stated }],
                },
              },
          now,
        ),
        token,
        NOW,
      );
    }

    test.each([true, false])(
      "takes the re-invite for the columns its runs send (one sent: %s)",
      async (sends) => {
        expect(await reading(sending(sends), sending(sends))).toMatchObject({
          kind: "takes",
        });
      },
    );

    test("reads a stated send its metadata does not match as its runs state it", async () => {
      const kind = async (atRun: Metadata, now: Metadata, stated: string) =>
        (await reading(atRun, now, stated)).kind;
      expect(await kind(sending(true), sending(true), "county")).toBe("takes");
      expect(await kind(sending(true), sending(false), "program")).toBe(
        "new-exchange",
      );
    });

    test.each([true, false])(
      "sends a re-invite for other columns to the new-exchange path (one sent at the run: %s)",
      async (sends) => {
        expect(await reading(sending(sends), sending(!sends))).toEqual({
          kind: "new-exchange",
          reason: "terms",
        });
      },
    );
  });

  test("an invitation naming another coordination server and relay replaces them, as an accept of it stores them", async () => {
    const record = webrtcRecord("acceptor");
    const { token } = await inviterReinvite({
      record: webrtcRecord(
        "inviter",
        {},
        { server: { host: "moved.example.net", path: "/peer/" } },
      ),
      ownRelay: { websocket: "wss://ws.example.net/relay" },
    });

    const reading = readPartnerReinvite(record, token, NOW);
    expect(reading).toMatchObject({
      kind: "takes",
      takenSettings: ["server", "relay"],
    });
    if (reading.kind !== "takes") throw new Error("not taken");
    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );

    expect(taken.exchangeFile.connection).toEqual({
      channel: "webrtc",
      server: { host: "moved.example.net", path: "/peer/" },
      invitationRelay: { websocket: "wss://ws.example.net/relay" },
      allowedRelays: ["turn.example.org", "own.example.net"],
    });
    const { connection: _taken, ...takenRest } = taken.exchangeFile;
    const { connection: _before, ...beforeRest } = record.exchangeFile;
    expect(takenRest).toEqual(beforeRest);
    expect(
      partnerReinviteTakenMessage({
        record: taken,
        keptSettings: reading.keptSettings,
        takenSettings: reading.takenSettings,
      }),
    ).toContain(
      "The invitation names a different coordination server; this exchange now uses it. " +
        LEFT_OUT_SENTENCE,
    );
  });

  describe("states the relay it took by whether the allowed relays keep it", () => {
    const WEBSOCKET = "wss://ws.example.net/relay";

    async function takenMessage(
      allowedRelays: ReadonlyArray<string> | undefined,
      relay: RelayUrls,
      server = { host: "signaling.example.org", port: 443 },
    ): Promise<string> {
      const record = webrtcRecord("acceptor");
      const { token } = await inviterReinvite({
        record: webrtcRecord("inviter", {}, { server }),
        ownRelay: relay,
      });
      const reading = readPartnerReinvite(record, token, NOW);
      if (reading.kind !== "takes") throw new Error("not taken");
      const taken = applyManagedExchangeAcceptedReinvite(
        record,
        reading.rotation,
        RETIRED,
      );
      const { connection } = taken.exchangeFile;
      if (connection.channel !== "webrtc") throw new Error("not webrtc");
      const { allowedRelays: _stored, ...withoutAllowed } = connection;
      return partnerReinviteTakenMessage({
        record: {
          ...taken,
          exchangeFile: {
            ...taken.exchangeFile,
            connection: {
              ...withoutAllowed,
              ...(allowedRelays !== undefined
                ? { allowedRelays: [...allowedRelays] }
                : {}),
            },
          },
        },
        keptSettings: reading.keptSettings,
        takenSettings: reading.takenSettings,
      });
    }

    test("a relay the allowed relays leave out is not said to be in use, and the control to add it is named", async () => {
      const message = await takenMessage(["turn.example.org"], {
        websocket: WEBSOCKET,
      });
      expect(message).toContain(LEFT_OUT_SENTENCE);
      expect(message).not.toContain("different relay");
      expect(message).not.toContain("now uses it");
    });

    test("a relay the allowed relays keep, or no allowed relays, is said to be in use", async () => {
      for (const allowedRelays of [["ws.example.net"], undefined]) {
        const message = await takenMessage(allowedRelays, {
          websocket: WEBSOCKET,
        });
        expect(message).toContain(
          "The invitation names a different relay; this exchange now uses it.",
        );
        expect(message).not.toContain(LEFT_OUT_SENTENCE);
      }
    });

    test("a server taken beside a relay left out is still said to be in use", async () => {
      const message = await takenMessage(
        ["turn.example.org"],
        { websocket: WEBSOCKET },
        { host: "moved.example.net", port: 443 },
      );
      expect(message).toContain(
        "The invitation names a different coordination server; this exchange now uses it. " +
          LEFT_OUT_SENTENCE,
      );
    });
  });

  test("an invitation naming no relay drops the one the record held", async () => {
    const record = webrtcRecord("acceptor");
    const { token } = await inviterReinvite({ ownRelay: {} });
    const reading = readPartnerReinvite(record, token, NOW);
    if (reading.kind !== "takes") throw new Error("not taken");

    expect(reading.takenSettings).toEqual(["relay"]);
    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );
    expect(taken.exchangeFile.connection).not.toHaveProperty("invitationRelay");
  });

  test("terms that differ go to the new-exchange path and are not matched", async () => {
    const record = webrtcRecord("acceptor");
    const { token } = await inviterReinvite({
      record: webrtcRecord(
        "inviter",
        {},
        { linkageTerms: { ...INVITER_TERMS, algorithm: "psi-c" } },
      ),
    });

    expect(partnerReinviteMatchesRecord(record, token)).toBe(false);
    expect(readPartnerReinvite(record, token, NOW)).toEqual({
      kind: "new-exchange",
      reason: "terms",
    });
  });

  test("an sftp invitation with the same terms is not matched to a webrtc exchange", async () => {
    const { token } = await inviterReinvite();
    const sftp: InvitationToken = {
      ...token,
      connectionEndpoint: { channel: "sftp", host: "sftp.example.org" },
    };

    expect(partnerReinviteMatchesRecord(webrtcRecord("acceptor"), sftp)).toBe(
      false,
    );
    expect(readPartnerReinvite(webrtcRecord("acceptor"), sftp, NOW)).toEqual({
      kind: "new-exchange",
      reason: "channel",
    });
  });

  test("another signing fingerprint than the pin asks for the one confirmation, and the confirmed take replaces it with the secret", async () => {
    const record = webrtcRecord(
      "acceptor",
      {},
      { signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN } },
    );
    const { token } = await inviterReinvite();
    const signed = { ...token, inviterSigningFingerprint: NEW_PIN };

    expect(readPartnerReinvite(record, signed, NOW)).toEqual({
      kind: "signing-change",
      held: PARTNER_PIN,
      stated: NEW_PIN,
    });
    expect(
      readPartnerReinvite(record, signed, NOW, {
        held: PARTNER_PIN,
        stated: `${"R".repeat(42)}A`,
      }).kind,
    ).toBe("signing-change");

    const reading = readPartnerReinvite(record, signed, NOW, {
      held: PARTNER_PIN,
      stated: NEW_PIN,
    });
    if (reading.kind !== "takes") throw new Error("not taken");
    expect(reading.partnerPin).toBe("replaced");
    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );
    expect(taken.exchangeFile.signing?.partnerFingerprint).toBe(NEW_PIN);
    expect(taken.sharedSecret).toBe(token.sharedSecret);
  });

  test("an invitation stating no fingerprint keeps the pin on file, and with no pin held changes nothing", async () => {
    const { token } = await inviterReinvite();
    expect(token.inviterSigningFingerprint).toBeUndefined();
    const pinned = webrtcRecord(
      "acceptor",
      {},
      { signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN } },
    );
    const reading = readPartnerReinvite(pinned, token, NOW);
    if (reading.kind !== "takes") throw new Error("not taken");
    expect(reading.partnerPin).toBe("kept");
    expect(reading.rotation).not.toHaveProperty("partnerSigningFingerprint");
    expect(reading.rotation).not.toHaveProperty(
      "replacesPartnerSigningFingerprint",
    );
    const taken = applyManagedExchangeAcceptedReinvite(
      pinned,
      reading.rotation,
      RETIRED,
    );
    expect(taken.exchangeFile.signing).toEqual(pinned.exchangeFile.signing);
    expect(taken.sharedSecret).toBe(token.sharedSecret);

    const unpinned = webrtcRecord(
      "acceptor",
      {},
      { signing: { mode: "certificate" } },
    );
    const unpinnedReading = readPartnerReinvite(unpinned, token, NOW);
    if (unpinnedReading.kind !== "takes") throw new Error("not taken");
    expect(unpinnedReading.partnerPin).toBeUndefined();
    expect(
      applyManagedExchangeAcceptedReinvite(
        unpinned,
        unpinnedReading.rotation,
        RETIRED,
      ).exchangeFile.signing,
    ).toEqual({ mode: "certificate" });
  });

  test("the write requires the invitation's webrtc endpoint on webrtc and refuses an inviter-side record", async () => {
    const { token } = await inviterReinvite();
    const rotation = { sharedSecret: generateSharedSecret(), expires: null };

    expect(() =>
      applyManagedExchangeAcceptedReinvite(
        webrtcRecord("acceptor"),
        rotation,
        RETIRED,
      ),
    ).toThrow(/names its webrtc endpoint on a webrtc exchange/);
    expect(() =>
      applyManagedExchangeAcceptedReinvite(
        webrtcRecord("inviter"),
        {
          ...rotation,
          ...(token.connectionEndpoint?.channel === "webrtc"
            ? { webrtcEndpoint: token.connectionEndpoint }
            : {}),
        },
        RETIRED,
      ),
    ).toThrow(/only an acceptor-side exchange/);
  });
});

describe("the driver taking an opened webrtc invitation", () => {
  function deps(stored: RunnableManagedExchangeRecord) {
    return {
      withLock: <T>(_id: string, step: () => Promise<T>) => step(),
      readRecord: () => Promise.resolve(stored),
      decode: decodeInvitation,
      persist: vi.fn(() => Promise.resolve(stored)),
      registerRelayKey: vi.fn(
        (
          _replaced: RunnableManagedExchangeRecord,
          written: RunnableManagedExchangeRecord,
        ) => Promise.resolve(written),
      ),
      now: () => NOW,
      refuseDemoSiteLinks: () => false,
    };
  }

  test("writes the secret and endpoint over the secret the locked read holds", async () => {
    const stored = webrtcRecord("acceptor");
    const { encoded, token } = await inviterReinvite();
    const driver = deps(stored);

    const result = await takePartnerReinvite(
      stored.id,
      encoded,
      undefined,
      driver,
    );

    expect(result.kind).toBe("taken");
    expect(driver.persist).toHaveBeenCalledWith(
      stored.id,
      stored.sharedSecret,
      { linkageTerms: stored.exchangeFile.linkageTerms },
      expect.objectContaining({
        sharedSecret: token.sharedSecret,
        webrtcEndpoint: token.connectionEndpoint,
      }),
    );
    expect(driver.registerRelayKey).not.toHaveBeenCalled();
  });

  test("registers the fresh secret's relay key where the record is enrolled at a registrar", async () => {
    const stored = webrtcRecord("acceptor", {
      relayRegistrar: {
        url: "https://registrar.example.net",
        exchangeId: "riverbend",
      },
    });
    const { encoded } = await inviterReinvite();
    const driver = deps(stored);
    const registered = { ...stored, label: "registered" };
    driver.registerRelayKey.mockResolvedValueOnce(registered);

    const result = await takePartnerReinvite(
      stored.id,
      encoded,
      undefined,
      driver,
    );

    expect(driver.registerRelayKey).toHaveBeenCalledWith(stored, stored);
    expect(result).toMatchObject({ kind: "taken", record: registered });
  });

  test("a replayed invitation, current or retired, writes nothing", async () => {
    const { encoded, token } = await inviterReinvite();
    const holding = webrtcRecord("acceptor", {
      sharedSecret: token.sharedSecret,
    });
    const retired = webrtcRecord("acceptor", {
      rotationHistory: [
        { verifier: await deriveHistoryVerifier(token.sharedSecret) },
      ],
    });

    for (const [stored, kind] of [
      [holding, "in-use"],
      [retired, "used-before"],
    ] as const) {
      const driver = deps(stored);
      expect(
        await takePartnerReinvite(stored.id, encoded, undefined, driver),
      ).toEqual({ kind });
      expect(driver.persist).not.toHaveBeenCalled();
      expect(driver.registerRelayKey).not.toHaveBeenCalled();
    }
  });

  test("a signing change writes nothing until that change is confirmed", async () => {
    const stored = webrtcRecord(
      "acceptor",
      {},
      { signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN } },
    );
    const { encoded } = await inviterReinvite({
      record: webrtcRecord(
        "inviter",
        { signingIdentity: { kind: "browser", fingerprint: NEW_PIN } },
        { signing: { mode: "certificate" } },
      ),
    });
    const driver = deps(stored);

    expect(
      await takePartnerReinvite(stored.id, encoded, undefined, driver),
    ).toMatchObject({ kind: "signing-change", held: PARTNER_PIN });
    expect(driver.persist).not.toHaveBeenCalled();

    expect(
      await takePartnerReinvite(
        stored.id,
        encoded,
        { confirmedSigningChange: { held: PARTNER_PIN, stated: NEW_PIN } },
        driver,
      ),
    ).toMatchObject({ kind: "taken", partnerPin: "replaced" });
    expect(driver.persist).toHaveBeenCalledTimes(1);
  });

  test("an invitation stating no fingerprint is taken with the pin kept and reported kept", async () => {
    const stored = webrtcRecord(
      "acceptor",
      {},
      { signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN } },
    );
    const { encoded } = await inviterReinvite();
    const driver = deps(stored);

    expect(
      await takePartnerReinvite(stored.id, encoded, undefined, driver),
    ).toMatchObject({ kind: "taken", partnerPin: "kept" });
    const rotation = (
      driver.persist.mock.calls as Array<Array<unknown>>
    )[0]?.[3];
    expect(rotation).not.toHaveProperty("partnerSigningFingerprint");
    expect(rotation).not.toHaveProperty("replacesPartnerSigningFingerprint");
  });

  test("the signing fingerprint a pasted invitation names is read before any take, and an unreadable one has none", async () => {
    const record = webrtcRecord("acceptor");
    const { encoded } = await inviterReinvite();
    expect(await pastedInvitationSigning(encoded, record)).toEqual({
      stated: undefined,
      takeable: true,
    });
    const signed = await inviterReinvite({
      record: webrtcRecord(
        "inviter",
        { signingIdentity: { kind: "browser", fingerprint: NEW_PIN } },
        { signing: { mode: "certificate" } },
      ),
    });
    expect(await pastedInvitationSigning(signed.encoded, record)).toEqual({
      stated: NEW_PIN,
      takeable: true,
    });
    for (const unread of ["not an invitation", ""])
      expect(await pastedInvitationSigning(unread, record)).toBeUndefined();
  });

  test("a pasted invitation the take would not use is read as one", async () => {
    const { encoded, token } = await inviterReinvite();
    const record = webrtcRecord("acceptor");
    const takeable = async (
      over: RunnableManagedExchangeRecord,
      input = encoded,
      now = NOW,
    ) =>
      (
        await pastedInvitationSigning(input, over, {
          decode: decodeInvitation,
          now: () => now,
          refuseDemoSiteLinks: () => true,
        })
      )?.takeable;

    expect(await takeable(record)).toBe(true);
    expect(
      await takeable(
        webrtcRecord(
          "acceptor",
          {},
          { signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN } },
        ),
        (
          await inviterReinvite({
            record: webrtcRecord(
              "inviter",
              { signingIdentity: { kind: "browser", fingerprint: NEW_PIN } },
              { signing: { mode: "certificate" } },
            ),
          })
        ).encoded,
      ),
    ).toBe(true);
    expect(
      await takeable(record, encoded, Date.parse(token.expires ?? "") + 1),
    ).toBe(false);
    expect(
      await takeable(
        webrtcRecord("acceptor", { sharedSecret: token.sharedSecret }),
      ),
    ).toBe(false);
    expect(
      await takeable(
        webrtcRecord(
          "acceptor",
          {},
          { linkageTerms: { ...ACCEPTED_TERMS, algorithm: "psi-c" } },
        ),
      ),
    ).toBe(false);
    expect(
      await takeable(record, `${DEMO_SITE_ORIGIN}/accept#${encoded}`),
    ).toBe(false);
  });
});

describe("the saved exchanges an opened invitation is offered to", () => {
  test("are the acceptor-side exchanges on its channel whose terms match, each named by label and last run", async () => {
    const { token } = await inviterReinvite();
    const first = webrtcRecord("acceptor", { id: "first", label: "First" });
    const reinvited = webrtcRecord("acceptor", {
      id: "reinvited",
      label: "Reinvited",
      recentRuns: [{ at: "2026-07-01T09:00:00.000Z", outcome: "succeeded" }],
    });
    const second = webrtcRecord("acceptor", {
      id: "second",
      label: "",
      lastRun: { at: "2026-07-01T09:00:00.000Z", outcome: "succeeded" },
    });
    const otherTerms = webrtcRecord(
      "acceptor",
      { id: "other-terms" },
      { linkageTerms: { ...ACCEPTED_TERMS, algorithm: "psi-c" } },
    );
    const inviter = webrtcRecord("inviter", { id: "inviter" });
    const { sharedSecret: _secret, ...configurationOnly } = webrtcRecord(
      "acceptor",
      { id: "configuration" },
    );

    expect(
      await savedExchangesForInvitation(token, {
        list: () =>
          Promise.resolve([
            first,
            otherTerms,
            inviter,
            configurationOnly,
            second,
            reinvited,
          ]),
      }),
    ).toEqual([
      {
        id: "first",
        label: "First",
        noRunText: "No run since you saved it",
        holdsPartnerPin: false,
        signs: false,
        partyName: ACCEPTED_TERMS.identity,
      },
      {
        id: "second",
        label: "",
        noRunText: "No run since the new invitation",
        holdsPartnerPin: false,
        signs: false,
        partyName: ACCEPTED_TERMS.identity,
        lastRunAt: "2026-07-01T09:00:00.000Z",
      },
      {
        id: "reinvited",
        label: "Reinvited",
        noRunText: "No run since the new invitation",
        holdsPartnerPin: false,
        signs: false,
        partyName: ACCEPTED_TERMS.identity,
      },
    ]);
  });

  test("say whether each holds a partner signing pin", async () => {
    const { token } = await inviterReinvite();
    const pinned = webrtcRecord(
      "acceptor",
      { id: "pinned" },
      { signing: { mode: "certificate", partnerFingerprint: PARTNER_PIN } },
    );
    const unpinned = webrtcRecord(
      "acceptor",
      { id: "unpinned" },
      { signing: { mode: "certificate" } },
    );

    expect(
      (
        await savedExchangesForInvitation(token, {
          list: () => Promise.resolve([pinned, unpinned]),
        })
      ).map(({ id, holdsPartnerPin }) => [id, holdsPartnerPin]),
    ).toEqual([
      ["pinned", true],
      ["unpinned", false],
    ]);
  });

  test("leave out an exchange that holds or retired the invitation's secret", async () => {
    const { token } = await inviterReinvite();
    const holding = webrtcRecord("acceptor", {
      id: "holding",
      sharedSecret: token.sharedSecret,
    });
    const retired = webrtcRecord("acceptor", {
      id: "retired",
      rotationHistory: [
        { verifier: await deriveHistoryVerifier(token.sharedSecret) },
      ],
    });

    expect(
      await savedExchangesForInvitation(token, {
        list: () => Promise.resolve([holding, retired]),
      }),
    ).toEqual([]);
  });

  test("are none for an invitation whose inviter keeps the exchange files", async () => {
    const { token } = await inviterReinvite();
    expect(
      await savedExchangesForInvitation(
        { ...token, inviterRetainsFiles: true },
        { list: () => Promise.resolve([webrtcRecord("acceptor")]) },
      ),
    ).toEqual([]);
  });

  test("are none where the store cannot be read", async () => {
    const { token } = await inviterReinvite();
    expect(
      await savedExchangesForInvitation(token, {
        list: () => Promise.reject(new Error("blocked")),
      }),
    ).toEqual([]);
  });
});
