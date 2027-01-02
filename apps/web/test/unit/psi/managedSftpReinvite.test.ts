import { describe, expect, test, vi } from "vitest";

import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { DEMO_SITE_ORIGIN } from "@alcove/exchange-file/demoSiteLink";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { encodeRawInvitation } from "@alcove/exchange-file/testing/rawInvitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { termsResolvingPayloadReceive } from "@alcove/linkage-terms/recurringTerms";
import { termsStatingDeclaredPayloadSend } from "@alcove/linkage-terms/metadata";

import {
  PARTNER_REINVITE_DEMO_SITE_LINK,
  savedExchangesForInvitation,
  takePartnerReinvite,
} from "@psi/managed/managedReinviteAcceptDriver";
import {
  applyManagedExchangeAcceptedReinvite,
  applyManagedExchangeReinviteRotation,
  takesPartnerReinvite,
} from "@psi/managed/managedRecordReinvite";
import {
  canReinviteFromRecord,
  composeManagedReinvite,
} from "@psi/managed/managedReinvite";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { readPartnerReinvite } from "@psi/managed/managedReinviteAccept";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { INVITATION_TEXT_REFUSAL_TEXT } from "@psi/invitationToken";

import {
  PARTNER_REINVITE_SIGNING_CHANGE_TEXT,
  PARTNER_REINVITE_TITLE,
  PARTNER_REINVITE_UNREADABLE,
  partnerReinviteNewExchangeMessage,
  partnerReinviteSigningChangeRows,
  partnerReinviteTakenMessage,
  partnerReinviteUnreadableParagraphs,
} from "../../../src/recurring/partnerReinviteModel";
import { managedRecordFixture } from "../../utils/managedRecordFixture";
import { managedReinviteRecoveryCopy } from "../../../src/recurring/managedRunLaunchModel";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => false },
  ),
);

/**
 * Re-invite on an exchange that runs over SFTP in this browser: the inviter's
 * saved exchange mints an SFTP invitation naming its own server, folder and
 * relay and takes the fresh secret; the acceptor's saved exchange takes a
 * fresh invitation whose terms match its own, replacing only the secret, and
 * sends any other invitation to the new-exchange path.
 */

const NOW = Date.now() + 60_000;
const RETIRED = { verifier: "A".repeat(43), at: 0 };
const INVITER_TERMS: LinkageTerms =
  getDefaultLinkageTerms("County Health Dept");
const RELAY = "wss://relay.example.org/sftp";
const HOST_KEY = `SHA256:${"k".repeat(43)}`;
const PARTNER_PIN = `${"P".repeat(42)}A`;
const NEW_PIN = `${"Q".repeat(42)}A`;
const SERVER: SFTPConnectionConfig["server"] = {
  host: "sftp.example.org",
  port: 2222,
  path: "/exchange",
  username: "riverbend",
  hostKeyFingerprint: HOST_KEY,
};
const SCHEDULE = {
  anchor: "2026-01-05T14:00:00.000Z",
  intervalDays: 7,
  windowSeconds: 3600,
  nextWindow: "2026-01-12T14:00:00.000Z",
  consecutiveMisses: 0,
};

function sftpRecord(
  side: "inviter" | "acceptor",
  overrides: Partial<ManagedExchangeRecord> = {},
  signing?: { mode: "certificate"; partnerFingerprint?: string },
): RunnableManagedExchangeRecord {
  return runnableManagedExchangeOrRefuse(
    managedRecordFixture({
      side,
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "sftp", server: SERVER },
        linkageTerms:
          side === "inviter"
            ? INVITER_TERMS
            : deriveAcceptedLinkageTerms(INVITER_TERMS, "Riverbend Clinic"),
        ...(signing !== undefined ? { signing } : {}),
      }),
      sftpRelayUrl: RELAY,
      schedule: SCHEDULE,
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

/** An inviter-side record whose document names a directory pair, so its
 * invitation states that the inviter keeps the exchange files. */
function directoryPairInviterRecord(): RunnableManagedExchangeRecord {
  const record = sftpRecord("inviter");
  const { path: _path, ...withoutPath } = SERVER;
  return runnableManagedExchangeOrRefuse({
    ...record,
    exchangeFile: {
      ...record.exchangeFile,
      connection: {
        channel: "sftp",
        server: { ...withoutPath, inboundPath: "/in", outboundPath: "/out" },
      },
    },
  });
}

/** The acceptor's record of the same exchange: the pair swapped, and the
 * files kept. */
function directoryPairAcceptorRecord(): RunnableManagedExchangeRecord {
  const { path: _path, ...withoutPath } = SERVER;
  return sftpRecord("acceptor", {
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "sftp",
        server: { ...withoutPath, inboundPath: "/out", outboundPath: "/in" },
        options: {
          retainFiles: true,
          locklessRendezvous: true,
          timestampInFilename: true,
        },
      },
      linkageTerms: deriveAcceptedLinkageTerms(
        INVITER_TERMS,
        "Riverbend Clinic",
      ),
    }),
  });
}

const seams = (secret: string) => ({
  generateSecret: () => secret,
  encode: encodeInvitation,
  now: () => NOW,
  ownRelay: undefined,
  defaultRelay: undefined,
});

/** The fresh invitation the inviter's saved exchange mints, decoded. */
async function inviterReinvite(
  record = sftpRecord("inviter"),
  secret = generateSharedSecret(),
): Promise<{ token: InvitationToken; encoded: string }> {
  const reinvite = await composeManagedReinvite(
    record,
    { origin: "https://app.example.org", signaling: undefined },
    seams(secret),
  );
  return {
    token: await decodeInvitation(reinvite.encoded),
    encoded: reinvite.encoded,
  };
}

describe("the inviter's re-invite of an exchange that runs over SFTP", () => {
  test("is offered to the inviter side only, with copy naming the SFTP server and relay", () => {
    expect(canReinviteFromRecord(sftpRecord("inviter"))).toBe(true);
    expect(canReinviteFromRecord(sftpRecord("acceptor"))).toBe(false);
    expect(managedReinviteRecoveryCopy(sftpRecord("inviter"))).toEqual({
      lead: "Re-invite your partner.",
      body: [expect.stringContaining("SFTP server and relay")],
    });
    expect(
      managedReinviteRecoveryCopy(sftpRecord("inviter"), "if-runs-keep-failing")
        .lead,
    ).toBe("If runs keep failing, re-invite your partner.");
  });

  test("names the record's server, port, folder and relay, and nothing of its own side", async () => {
    const secret = generateSharedSecret();
    const { token } = await inviterReinvite(sftpRecord("inviter"), secret);

    expect(token.connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.example.org",
      port: 2222,
      path: "/exchange",
      relayUrl: RELAY,
    });
    expect(token.sharedSecret).toBe(secret);
    expect(token.linkageTerms).toEqual(INVITER_TERMS);
    expect(token.inviterRetainsFiles).toBeUndefined();
    expect(JSON.stringify(token)).not.toContain("riverbend");
    expect(JSON.stringify(token)).not.toContain(HOST_KEY);
  });

  test("names a directory pair the record holds", async () => {
    const { token } = await inviterReinvite(directoryPairInviterRecord());

    expect(token.connectionEndpoint).toMatchObject({
      inboundPath: "/in",
      outboundPath: "/out",
    });
    expect(token.inviterRetainsFiles).toBe(true);
  });

  test("keeps the record's connection, schedule and relay, and takes the fresh secret", async () => {
    const record = sftpRecord("inviter");
    const secret = generateSharedSecret();
    const reinvite = await composeManagedReinvite(
      record,
      { origin: "https://app.example.org", signaling: undefined },
      seams(secret),
    );

    expect(reinvite.rotation.signalingServer).toBeUndefined();
    const rotated = applyManagedExchangeReinviteRotation(
      record,
      reinvite.rotation,
      RETIRED,
    );
    expect(rotated.sharedSecret).toBe(secret);
    expect(rotated.expires).toBe(reinvite.tokenExpires);
    expect(rotated.exchangeFile.connection).toEqual(
      record.exchangeFile.connection,
    );
    expect(rotated.schedule).toEqual(SCHEDULE);
    expect(rotated.sftpRelayUrl).toBe(RELAY);
  });

  test("a rotation naming a coordination server is refused on sftp, and one naming none on webrtc", () => {
    const rotation = { sharedSecret: generateSharedSecret(), expires: null };
    expect(() =>
      applyManagedExchangeReinviteRotation(
        sftpRecord("inviter"),
        { ...rotation, signalingServer: { host: "signaling.example.org" } },
        RETIRED,
      ),
    ).toThrow(/none on an sftp one/);
    expect(() =>
      applyManagedExchangeReinviteRotation(
        runnableManagedExchangeOrRefuse(managedRecordFixture()),
        rotation,
        RETIRED,
      ),
    ).toThrow(/coordination server on a webrtc exchange/);
  });
});

describe("the partner's saved exchange taking the fresh invitation", () => {
  test("is the acceptor side's, with copy naming this page's section", () => {
    expect(takesPartnerReinvite(sftpRecord("acceptor"))).toBe(true);
    expect(takesPartnerReinvite(sftpRecord("inviter"))).toBe(false);
    expect(
      takesPartnerReinvite(
        runnableManagedExchangeOrRefuse(
          managedRecordFixture({ side: "acceptor" }),
        ),
      ),
    ).toBe(false);
    expect(managedReinviteRecoveryCopy(sftpRecord("acceptor"))).toEqual({
      lead: "Ask your partner to re-invite.",
      body: [
        expect.stringContaining(
          `open the file they sent, under ${PARTNER_REINVITE_TITLE}`,
        ),
      ],
    });
  });

  test("terms that match take only the secret and its bound", async () => {
    const record = sftpRecord("acceptor", {
      lastRun: { at: "2026-07-01T09:00:00.000Z", outcome: "failed" },
    });
    const secret = generateSharedSecret();
    const { token } = await inviterReinvite(sftpRecord("inviter"), secret);

    const reading = readPartnerReinvite(record, token, NOW);
    expect(reading).toMatchObject({
      kind: "takes",
      rotation: { sharedSecret: secret, expires: token.expires },
      keptSettings: [],
    });
    if (reading.kind !== "takes") throw new Error("not taken");
    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );

    const { sharedSecret, expires, lastRun, rotationHistory, ...rest } = taken;
    expect(sharedSecret).toBe(secret);
    expect(expires).toBe(token.expires);
    expect(lastRun).toBeUndefined();
    expect(rotationHistory).toEqual([{ verifier: RETIRED.verifier }]);
    const {
      sharedSecret: _s,
      expires: _e,
      lastRun: _l,
      rotationHistory: _h,
      ...before
    } = record;
    expect(rest).toEqual({ ...before, recentRuns: [record.lastRun] });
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
      sftpRecord(side, {
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "sftp", server: SERVER },
          linkageTerms,
          ...(metadata !== undefined ? { metadata } : {}),
        }),
      });

    /** The acceptor's saved exchange, stating no send unless `stated` names it, whose runs send as
     * `now` declares, reading the re-invite made after a run that sent as
     * `atRun` declares. */
    async function reading(atRun: Metadata, now: Metadata, stated?: string) {
      expect(acceptorTerms.payload?.send).toBeUndefined();
      const { token } = await inviterReinvite(
        savedAs(
          "inviter",
          termsResolvingPayloadReceive(
            inviterTerms,
            termsStatingDeclaredPayloadSend(acceptorTerms, atRun),
          ),
        ),
      );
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

  test("an invitation naming another server, port, folder and relay leaves the record's own settings unchanged", async () => {
    const record = sftpRecord("acceptor");
    const elsewhere = runnableManagedExchangeOrRefuse({
      ...sftpRecord("inviter"),
      exchangeFile: composeManagedExchangeFile({
        connection: {
          channel: "sftp",
          server: {
            host: "other.example.net",
            port: 22,
            path: "/elsewhere",
            username: "someone",
            hostKeyFingerprint: `SHA256:${"z".repeat(42)}A`,
          },
        },
        linkageTerms: INVITER_TERMS,
      }),
      sftpRelayUrl: "wss://relay.example.net/other",
    });
    const { token } = await inviterReinvite(elsewhere);

    const reading = readPartnerReinvite(record, token, NOW);
    expect(reading).toMatchObject({
      kind: "takes",
      keptSettings: ["server", "folder", "relay"],
    });
    if (reading.kind !== "takes") throw new Error("not taken");
    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );
    expect(taken.exchangeFile).toEqual(record.exchangeFile);
    expect(taken.exchangeFile.connection).toEqual({
      channel: "sftp",
      server: SERVER,
    });
    expect(taken.sftpRelayUrl).toBe(RELAY);
    expect(taken.schedule).toEqual(SCHEDULE);
    expect(
      partnerReinviteTakenMessage({
        record: taken,
        keptSettings: reading.keptSettings,
      }),
    ).toContain(
      "The invitation names a different SFTP server, folder, and SFTP relay; this exchange keeps its own.",
    );
  });

  test("terms that differ go to the new-exchange path, writing nothing", async () => {
    const record = sftpRecord("acceptor");
    const { token } = await inviterReinvite(
      sftpRecord("inviter", {
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "sftp", server: SERVER },
          linkageTerms: { ...INVITER_TERMS, algorithm: "psi-c" },
        }),
      }),
    );

    expect(readPartnerReinvite(record, token, NOW)).toEqual({
      kind: "new-exchange",
      reason: "terms",
    });
    expect(partnerReinviteNewExchangeMessage("terms")).toMatch(
      /^This invitation's terms differ from this exchange's, so it is a new exchange\./,
    );
  });

  test("a webrtc invitation with the same terms goes to the new-exchange path", async () => {
    const { token } = await inviterReinvite();
    const webrtc: InvitationToken = {
      ...token,
      connectionEndpoint: { channel: "webrtc", host: "signaling.example.org" },
    };

    expect(readPartnerReinvite(sftpRecord("acceptor"), webrtc, NOW)).toEqual({
      kind: "new-exchange",
      reason: "channel",
    });
  });

  test("a signing fingerprint other than the one the record pins asks for the change to be confirmed, writing nothing", async () => {
    const { token } = await inviterReinvite();
    const record = sftpRecord(
      "acceptor",
      {},
      { mode: "certificate", partnerFingerprint: PARTNER_PIN },
    );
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
    expect(
      readPartnerReinvite(record, signed, NOW, {
        held: `${"R".repeat(42)}A`,
        stated: NEW_PIN,
      }).kind,
    ).toBe("signing-change");
    expect(
      readPartnerReinvite(
        record,
        { ...token, inviterSigningFingerprint: PARTNER_PIN },
        NOW,
      ).kind,
    ).toBe("takes");
  });

  test("the confirmed change replaces the pin in the write that takes the secret", async () => {
    const secret = generateSharedSecret();
    const { token } = await inviterReinvite(sftpRecord("inviter"), secret);
    const record = sftpRecord(
      "acceptor",
      {},
      { mode: "certificate", partnerFingerprint: PARTNER_PIN },
    );
    const reading = readPartnerReinvite(
      record,
      { ...token, inviterSigningFingerprint: NEW_PIN },
      NOW,
      { held: PARTNER_PIN, stated: NEW_PIN },
    );
    if (reading.kind !== "takes") throw new Error("not taken");
    expect(reading.partnerPin).toBe("replaced");
    expect(reading.rotation).toMatchObject({
      sharedSecret: secret,
      partnerSigningFingerprint: NEW_PIN,
      replacesPartnerSigningFingerprint: PARTNER_PIN,
    });

    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );
    expect(taken.sharedSecret).toBe(secret);
    expect(taken.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: NEW_PIN,
    });
    expect(
      partnerReinviteTakenMessage({
        record: taken,
        keptSettings: [],
        partnerPin: "replaced",
      }),
    ).toMatch(
      / This exchange now accepts only your partner's new signing fingerprint\.$/,
    );
  });

  test("a take naming a signing identity turns signing on only where the exchange does not sign", async () => {
    const { token } = await inviterReinvite(
      sftpRecord("inviter"),
      generateSharedSecret(),
    );
    const taken = (record: RunnableManagedExchangeRecord) => {
      const reading = readPartnerReinvite(
        record,
        { ...token, inviterSigningFingerprint: PARTNER_PIN },
        NOW,
      );
      if (reading.kind !== "takes") throw new Error("not taken");
      const { exchangeFile, signingIdentity } =
        applyManagedExchangeAcceptedReinvite(
          record,
          { ...reading.rotation, signingIdentity: `${"N".repeat(42)}A` },
          RETIRED,
        );
      return { signing: exchangeFile.signing, signingIdentity };
    };
    const signing = {
      mode: "certificate",
      partnerFingerprint: PARTNER_PIN,
    } as const;
    expect(taken(sftpRecord("acceptor"))).toEqual({
      signing,
      signingIdentity: {
        kind: "browser",
        fingerprint: `${"N".repeat(42)}A`,
      },
    });
    const signs = sftpRecord("acceptor", {}, signing);
    expect(taken(signs)).toEqual({
      signing,
      signingIdentity: signs.signingIdentity,
    });
  });

  test("the confirmation names both fingerprints and asks the user to check the change with their partner", () => {
    expect(PARTNER_REINVITE_SIGNING_CHANGE_TEXT).toContain(
      "Check with your partner that they changed how they sign",
    );
    expect(
      partnerReinviteSigningChangeRows({ held: PARTNER_PIN, stated: NEW_PIN }),
    ).toEqual([
      { label: "On file for your partner", value: PARTNER_PIN },
      { label: "In the invitation", value: NEW_PIN },
    ]);
  });

  test("an invitation stating no fingerprint keeps the pin on file and writes no fingerprint field", async () => {
    const { token } = await inviterReinvite();
    expect(token.inviterSigningFingerprint).toBeUndefined();
    const record = sftpRecord(
      "acceptor",
      {},
      { mode: "certificate", partnerFingerprint: PARTNER_PIN },
    );
    const reading = readPartnerReinvite(record, token, NOW);
    if (reading.kind !== "takes") throw new Error("not taken");
    expect(reading.partnerPin).toBe("kept");
    expect(reading.rotation).not.toHaveProperty("partnerSigningFingerprint");
    expect(reading.rotation).not.toHaveProperty(
      "replacesPartnerSigningFingerprint",
    );

    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );
    expect(taken.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_PIN,
    });
    expect(
      partnerReinviteTakenMessage({
        record: taken,
        keptSettings: [],
        partnerPin: "kept",
      }),
    ).toMatch(
      / The invitation names no signing fingerprint for your partner, so this exchange keeps the one it has on file\.$/,
    );
  });

  test("an invitation stating no fingerprint into a record holding no pin changes nothing and reports no outcome", async () => {
    const { token } = await inviterReinvite();
    const record = sftpRecord("acceptor", {}, { mode: "certificate" });
    const reading = readPartnerReinvite(record, token, NOW);
    if (reading.kind !== "takes") throw new Error("not taken");
    expect(reading.partnerPin).toBeUndefined();

    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );
    expect(taken.exchangeFile.signing).toEqual({ mode: "certificate" });
  });

  test("a stated fingerprint with no pin on file is taken and pinned", async () => {
    const { token } = await inviterReinvite();
    const stated = { ...token, inviterSigningFingerprint: PARTNER_PIN };
    const record = sftpRecord("acceptor", {}, { mode: "certificate" });
    const reading = readPartnerReinvite(record, stated, NOW);
    if (reading.kind !== "takes") throw new Error("not taken");
    expect(reading.rotation.partnerSigningFingerprint).toBe(PARTNER_PIN);

    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );
    expect(taken.exchangeFile.signing).toEqual({
      mode: "certificate",
      partnerFingerprint: PARTNER_PIN,
    });
  });

  test("an unsigned record stores no pin", async () => {
    const { token } = await inviterReinvite();
    const stated = { ...token, inviterSigningFingerprint: PARTNER_PIN };
    const unsigned = sftpRecord("acceptor");
    const noneMode: RunnableManagedExchangeRecord = {
      ...unsigned,
      exchangeFile: { ...unsigned.exchangeFile, signing: { mode: "none" } },
    };
    for (const record of [unsigned, noneMode]) {
      const reading = readPartnerReinvite(record, stated, NOW);
      if (reading.kind !== "takes") throw new Error("not taken");
      expect(
        applyManagedExchangeAcceptedReinvite(record, reading.rotation, RETIRED)
          .exchangeFile.signing,
      ).toEqual(record.exchangeFile.signing);
    }
  });

  test("a stated fingerprint matching the pin on file leaves the document unchanged", async () => {
    const { token } = await inviterReinvite();
    const record = sftpRecord(
      "acceptor",
      {},
      { mode: "certificate", partnerFingerprint: PARTNER_PIN },
    );
    const reading = readPartnerReinvite(
      record,
      { ...token, inviterSigningFingerprint: PARTNER_PIN },
      NOW,
    );
    if (reading.kind !== "takes") throw new Error("not taken");
    expect(reading.rotation.partnerSigningFingerprint).toBeUndefined();

    const taken = applyManagedExchangeAcceptedReinvite(
      record,
      reading.rotation,
      RETIRED,
    );
    expect(taken.exchangeFile).toEqual(record.exchangeFile);
  });

  test("a confirmed change on a document that signs nothing and keeps a pin replaces that pin", async () => {
    const { token } = await inviterReinvite();
    const signed = { ...token, inviterSigningFingerprint: NEW_PIN };
    const unsigned = sftpRecord("acceptor");
    const record: RunnableManagedExchangeRecord = {
      ...unsigned,
      exchangeFile: {
        ...unsigned.exchangeFile,
        signing: { mode: "none", partnerFingerprint: PARTNER_PIN },
      },
    };
    expect(readPartnerReinvite(record, signed, NOW)).toEqual({
      kind: "signing-change",
      held: PARTNER_PIN,
      stated: NEW_PIN,
    });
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
    expect(taken.exchangeFile.signing).toEqual({
      mode: "none",
      partnerFingerprint: NEW_PIN,
    });
  });

  test("the write replaces a pin only as a confirmed change from the fingerprint the record holds", () => {
    const record = sftpRecord(
      "acceptor",
      {},
      { mode: "certificate", partnerFingerprint: PARTNER_PIN },
    );
    const rotation = { sharedSecret: generateSharedSecret(), expires: null };
    expect(() =>
      applyManagedExchangeAcceptedReinvite(
        record,
        { ...rotation, partnerSigningFingerprint: NEW_PIN },
        RETIRED,
      ),
    ).toThrow(/replaces only once the change is confirmed/);
    const confirmed = {
      ...rotation,
      partnerSigningFingerprint: NEW_PIN,
      replacesPartnerSigningFingerprint: PARTNER_PIN,
    };
    expect(() =>
      applyManagedExchangeAcceptedReinvite(
        sftpRecord(
          "acceptor",
          {},
          { mode: "certificate", partnerFingerprint: `${"R".repeat(42)}A` },
        ),
        confirmed,
        RETIRED,
      ),
    ).toThrow(/no longer holds the partner signing fingerprint/);
    expect(() =>
      applyManagedExchangeAcceptedReinvite(
        sftpRecord("acceptor", {}, { mode: "certificate" }),
        confirmed,
        RETIRED,
      ),
    ).toThrow(/no longer holds the partner signing fingerprint/);
  });

  test("the write refuses a rotation that replaces the held pin and states none, and leaves the record as it was", () => {
    const record = sftpRecord(
      "acceptor",
      {},
      { mode: "certificate", partnerFingerprint: PARTNER_PIN },
    );
    const before = structuredClone(record);
    expect(() =>
      applyManagedExchangeAcceptedReinvite(
        record,
        {
          sharedSecret: generateSharedSecret(),
          expires: null,
          replacesPartnerSigningFingerprint: PARTNER_PIN,
        },
        RETIRED,
      ),
    ).toThrow(/naming no partner signing fingerprint cannot replace/);
    expect(record).toEqual(before);
  });

  test("an invitation that keeps the exchange files is a new exchange where the record's runs delete them, and the reverse", async () => {
    const { token } = await inviterReinvite(directoryPairInviterRecord());
    expect(token.inviterRetainsFiles).toBe(true);
    const differs = { kind: "new-exchange", reason: "file-handling" };

    expect(readPartnerReinvite(sftpRecord("acceptor"), token, NOW)).toEqual(
      differs,
    );
    expect(
      readPartnerReinvite(
        sftpRecord("acceptor"),
        {
          ...token,
          linkageTerms: { ...INVITER_TERMS, algorithm: "psi-c" },
        },
        NOW,
      ),
    ).toEqual(differs);
    const { token: deleting } = await inviterReinvite();
    expect(
      readPartnerReinvite(directoryPairAcceptorRecord(), deleting, NOW),
    ).toEqual(differs);
  });

  test("an invitation that keeps the exchange files is taken where the record's runs keep them", async () => {
    const { token } = await inviterReinvite(directoryPairInviterRecord());
    expect(
      readPartnerReinvite(directoryPairAcceptorRecord(), token, NOW),
    ).toMatchObject({
      kind: "takes",
      rotation: { sharedSecret: token.sharedSecret },
      keptSettings: [],
    });
    expect(
      readPartnerReinvite(
        directoryPairAcceptorRecord(),
        {
          ...token,
          connectionEndpoint: {
            channel: "sftp",
            host: SERVER.host,
            port: SERVER.port,
            inboundPath: "/elsewhere",
            outboundPath: "/out",
          },
        },
        NOW,
      ),
    ).toMatchObject({ kind: "takes", keptSettings: ["folder"] });
  });

  test("an expired or webrtc invitation is read as such before its file handling", async () => {
    const { token } = await inviterReinvite(directoryPairInviterRecord());
    expect(
      readPartnerReinvite(
        sftpRecord("acceptor"),
        token,
        Date.parse(token.expires ?? "") + 1,
      ),
    ).toEqual({ kind: "expired" });
    expect(
      readPartnerReinvite(
        sftpRecord("acceptor"),
        {
          ...token,
          connectionEndpoint: {
            channel: "webrtc",
            host: "signaling.example.org",
          },
        },
        NOW,
      ),
    ).toEqual({ kind: "new-exchange", reason: "channel" });
  });

  test("the page states why it is a new exchange", () => {
    expect(partnerReinviteNewExchangeMessage("file-handling")).toMatch(
      /^This invitation and this exchange differ on whether the exchange files are kept, so it is a new exchange\. Check with your partner/,
    );
  });

  test("an expired invitation is refused before its terms are read", async () => {
    const { token } = await inviterReinvite();
    expect(
      readPartnerReinvite(
        sftpRecord("acceptor"),
        token,
        Date.parse(token.expires ?? "") + 1,
      ),
    ).toEqual({ kind: "expired" });
  });

  test("the record's max-age policy bounds the taken secret below the invitation's expiry", async () => {
    const { token } = await inviterReinvite();
    const reading = readPartnerReinvite(
      sftpRecord("acceptor", { tokenMaxAgeDays: 1 }),
      { ...token, expires: new Date(NOW + 30 * 86_400_000).toISOString() },
      NOW,
    );
    expect(reading).toMatchObject({
      kind: "takes",
      rotation: { expires: new Date(NOW + 86_400_000).toISOString() },
    });
  });

  test("the write refuses an inviter-side record", () => {
    expect(() =>
      applyManagedExchangeAcceptedReinvite(
        sftpRecord("inviter"),
        { sharedSecret: generateSharedSecret(), expires: null },
        RETIRED,
      ),
    ).toThrow(/only an acceptor-side exchange/);
  });
});

describe("the driver taking a pasted invitation", () => {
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

  test("decodes a pasted link, reads the record under the lock, and writes over the secret that read holds", async () => {
    const stored = sftpRecord("acceptor");
    const { encoded, token } = await inviterReinvite();
    const steps: Array<string> = [];
    const driver = deps(stored);

    const result = await takePartnerReinvite(
      stored.id,
      `  https://app.example.org/accept#${encoded}\n`,
      undefined,
      {
        ...driver,
        withLock: async (_id, step, options) => {
          steps.push(`lock ${JSON.stringify(options)}`);
          const value = await step();
          steps.push("release");
          return value;
        },
      },
    );

    expect(steps).toEqual(['lock {"ifAvailable":true}', "release"]);
    expect(driver.persist).toHaveBeenCalledWith(
      stored.id,
      stored.sharedSecret,
      { linkageTerms: stored.exchangeFile.linkageTerms },
      expect.objectContaining({ sharedSecret: token.sharedSecret }),
    );
    expect(result.kind).toBe("taken");
  });

  test("a demo-site link is refused before the lock where the build refuses them, and read where it does not", async () => {
    const stored = sftpRecord("acceptor");
    const { encoded } = await inviterReinvite();

    for (const origin of [
      DEMO_SITE_ORIGIN,
      "http://demo.alcoveproject.org",
      "alcove://DEMO.alcoveproject.org.",
    ]) {
      const refusing = {
        ...deps(stored),
        withLock: vi.fn(),
        refuseDemoSiteLinks: () => true,
      };
      const refused = await takePartnerReinvite(
        stored.id,
        `${origin}/accept#${encoded}`,
        undefined,
        refusing,
      );
      if (refused.kind !== "unreadable") throw new Error(refused.kind);
      expect(refused.readerRefusal).toBe(true);
      expect(partnerReinviteUnreadableParagraphs(refused)).toEqual([
        PARTNER_REINVITE_DEMO_SITE_LINK,
      ]);
      expect(refusing.withLock).not.toHaveBeenCalled();
      expect(refusing.persist).not.toHaveBeenCalled();

      const reading = deps(stored);
      const read = await takePartnerReinvite(
        stored.id,
        `${origin}/accept#${encoded}`,
        undefined,
        reading,
      );
      expect(read.kind).toBe("taken");
      expect(reading.persist).toHaveBeenCalledTimes(1);
    }

    const other = { ...deps(stored), refuseDemoSiteLinks: () => true };
    expect(
      (
        await takePartnerReinvite(
          stored.id,
          `https://app.example.org/accept#${encoded}`,
          undefined,
          other,
        )
      ).kind,
    ).toBe("taken");
    expect(
      (await takePartnerReinvite(stored.id, encoded, undefined, other)).kind,
    ).toBe("taken");
  });

  test.each([
    "wss://Relay.example.org/sftp",
    "wss://relay.example.org:443/sftp",
  ])(
    "an invitation naming a relay outside the accepted form is refused, and writes nothing: %s",
    async (relayUrl) => {
      const stored = sftpRecord("acceptor");
      const { token } = await inviterReinvite();
      const driver = deps(stored);
      const encoded = await encodeRawInvitation({
        ...token,
        connectionEndpoint: { ...token.connectionEndpoint, relayUrl },
      });

      const result = await takePartnerReinvite(
        stored.id,
        encoded,
        undefined,
        driver,
      );
      if (result.kind !== "unreadable") throw new Error(result.kind);
      expect(result.detail).toContain("relayUrl");
      expect(driver.persist).not.toHaveBeenCalled();
    },
  );

  test("an invitation that is a new exchange returns it for the accept page and writes nothing", async () => {
    const stored = sftpRecord("acceptor");
    const { encoded } = await inviterReinvite(
      sftpRecord("inviter", {
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "sftp", server: SERVER },
          linkageTerms: { ...INVITER_TERMS, algorithm: "psi-c" },
        }),
      }),
    );
    const driver = deps(stored);

    expect(
      await takePartnerReinvite(stored.id, encoded, undefined, driver),
    ).toEqual({ kind: "new-exchange", reason: "terms", encoded });
    expect(driver.persist).not.toHaveBeenCalled();
  });

  test("an invitation naming another signing fingerprint writes nothing until that change is confirmed, then writes it with the secret", async () => {
    const stored = sftpRecord(
      "acceptor",
      {},
      { mode: "certificate", partnerFingerprint: PARTNER_PIN },
    );
    const { encoded, token } = await inviterReinvite(
      sftpRecord(
        "inviter",
        { signingIdentity: { kind: "browser", fingerprint: NEW_PIN } },
        { mode: "certificate" },
      ),
    );
    expect(token.inviterSigningFingerprint).toBe(NEW_PIN);
    const driver = deps(stored);

    expect(
      await takePartnerReinvite(stored.id, encoded, undefined, driver),
    ).toEqual({
      kind: "signing-change",
      held: PARTNER_PIN,
      stated: NEW_PIN,
      encoded,
    });
    expect(driver.persist).not.toHaveBeenCalled();

    const result = await takePartnerReinvite(
      stored.id,
      encoded,
      { confirmedSigningChange: { held: PARTNER_PIN, stated: NEW_PIN } },
      driver,
    );
    expect(result).toMatchObject({ kind: "taken", partnerPin: "replaced" });
    expect(driver.persist).toHaveBeenCalledTimes(1);
    expect(driver.persist).toHaveBeenCalledWith(
      stored.id,
      stored.sharedSecret,
      { linkageTerms: stored.exchangeFile.linkageTerms },
      expect.objectContaining({
        sharedSecret: token.sharedSecret,
        partnerSigningFingerprint: NEW_PIN,
        replacesPartnerSigningFingerprint: PARTNER_PIN,
      }),
    );
  });

  test("an invitation that keeps the exchange files goes to the new-exchange path where the record's runs delete them, writing nothing", async () => {
    const stored = sftpRecord("acceptor");
    const { encoded } = await inviterReinvite(directoryPairInviterRecord());
    const driver = deps(stored);

    expect(
      await takePartnerReinvite(stored.id, encoded, undefined, driver),
    ).toEqual({ kind: "new-exchange", reason: "file-handling", encoded });
    expect(driver.persist).not.toHaveBeenCalled();
  });

  test("an invitation whose secret the record holds is in use, writing nothing", async () => {
    const { encoded, token } = await inviterReinvite();
    const stored = sftpRecord("acceptor", { sharedSecret: token.sharedSecret });
    const driver = deps(stored);

    expect(
      await takePartnerReinvite(stored.id, encoded, undefined, driver),
    ).toEqual({ kind: "in-use" });
    expect(driver.persist).not.toHaveBeenCalled();
  });

  test("an invitation whose secret the record retired was used before, writing nothing", async () => {
    const { encoded, token } = await inviterReinvite();
    const stored = sftpRecord("acceptor", {
      rotationHistory: [
        { verifier: await deriveHistoryVerifier(generateSharedSecret()) },
        { verifier: await deriveHistoryVerifier(token.sharedSecret) },
      ],
    });
    const driver = deps(stored);

    expect(
      await takePartnerReinvite(stored.id, encoded, undefined, driver),
    ).toEqual({ kind: "used-before" });
    expect(driver.persist).not.toHaveBeenCalled();
  });

  test("text that is not an invitation is reported unread, before the lock", async () => {
    const stored = sftpRecord("acceptor");
    const driver = { ...deps(stored), withLock: vi.fn() };

    const result = await takePartnerReinvite(
      stored.id,
      "not an invitation",
      undefined,
      driver,
    );
    expect(result.kind).toBe("unreadable");
    expect(driver.withLock).not.toHaveBeenCalled();
  });

  test("the alert for a reader's refusal states that refusal's instruction only, and for a decode failure the general one", async () => {
    const stored = sftpRecord("acceptor");
    const driver = deps(stored);
    for (const [input, refusal] of [
      ["Here it is: not an invitation", "noLink"],
      [
        "https://x.example/accept#abc\n\nhttps://x.example/accept#abd",
        "differentLinks",
      ],
    ] as const) {
      const result = await takePartnerReinvite(
        stored.id,
        input,
        undefined,
        driver,
      );
      if (result.kind !== "unreadable") throw new Error(result.kind);
      expect(result.readerRefusal).toBe(true);
      expect(partnerReinviteUnreadableParagraphs(result)).toEqual([
        INVITATION_TEXT_REFUSAL_TEXT[refusal],
      ]);
    }

    const decodeFailure = await takePartnerReinvite(
      stored.id,
      "https://x.example/accept#abc",
      undefined,
      { ...driver, decode: vi.fn().mockRejectedValue(new Error("not json")) },
    );
    if (decodeFailure.kind !== "unreadable") throw new Error("not unreadable");
    expect(decodeFailure.readerRefusal).toBe(false);
    expect(partnerReinviteUnreadableParagraphs(decodeFailure)[0]).toBe(
      PARTNER_REINVITE_UNREADABLE,
    );
  });

  test("an inviter-side record is refused, writing nothing", async () => {
    const stored = sftpRecord("inviter");
    const { encoded } = await inviterReinvite();
    const driver = deps(stored);

    await expect(
      takePartnerReinvite(stored.id, encoded, undefined, driver),
    ).rejects.toThrow(/only an acceptor-side exchange/);
    expect(driver.persist).not.toHaveBeenCalled();
  });
});

describe("the saved exchanges an opened SFTP invitation is offered to", () => {
  test("are the acceptor-side exchanges that run over SFTP here whose terms match", async () => {
    const { token } = await inviterReinvite();
    const acceptor = sftpRecord("acceptor", { id: "acceptor" });
    const inviter = sftpRecord("inviter", { id: "inviter" });
    const webrtc = runnableManagedExchangeOrRefuse(
      managedRecordFixture({
        id: "webrtc",
        side: "acceptor",
        exchangeFile: composeManagedExchangeFile({
          connection: { channel: "webrtc", host: "signaling.example.org" },
          linkageTerms: acceptor.exchangeFile.linkageTerms,
        }),
      }),
    );

    expect(
      await savedExchangesForInvitation(token, {
        list: () => Promise.resolve([acceptor, inviter, webrtc]),
      }),
    ).toEqual([
      {
        id: "acceptor",
        label: acceptor.label,
        noRunText: "No run since you saved it",
        holdsPartnerPin: false,
        signs: false,
        partyName: acceptor.exchangeFile.linkageTerms.identity,
      },
    ]);
  });

  test("are only those that keep the exchange files where the invitation does", async () => {
    const { token } = await inviterReinvite(directoryPairInviterRecord());
    expect(token.inviterRetainsFiles).toBe(true);
    const offered = await savedExchangesForInvitation(token, {
      list: () =>
        Promise.resolve([
          sftpRecord("acceptor", { id: "deletes" }),
          { ...directoryPairAcceptorRecord(), id: "keeps" },
        ]),
    });
    expect(offered.map(({ id }) => id)).toEqual(["keeps"]);
  });
});
