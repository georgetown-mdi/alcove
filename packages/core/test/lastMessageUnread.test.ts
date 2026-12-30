import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";
import { ConnectionError } from "@alcove/errors/errors";
import { QueuedMessageConnection } from "@alcove/connection/messageConnection";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { TransportControls } from "@alcove/connection/messageConnection";

import { runExchange } from "../src/exchange.ts";

import { prepared } from "./utils/preparedExchange.ts";

import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { RunExchangeOptions } from "../src/exchange.ts";

// Which party ends a completed exchange with a message its partner is not
// known to have read. A transport reports that party's close as unconfirmed
// where the connection ended first, so a wrong answer here is a missing
// warning or a false one.

const psiLibrary = await PSI();
const initiatorIdentity = await generateSigningIdentity("Initiator Co");
const responderIdentity = await generateSigningIdentity("Responder Co");

const signing: Record<HandshakeRole, Partial<RunExchangeOptions>> = {
  initiator: {
    signer: await signingKeyHandleFromIdentity(initiatorIdentity),
    partnerFingerprint: await computeCertificateFingerprint(
      responderIdentity.certificate,
    ),
    sessionKey: new Uint8Array(32).fill(11) as Uint8Array<ArrayBuffer>,
  },
  responder: {
    signer: await signingKeyHandleFromIdentity(responderIdentity),
    partnerFingerprint: await computeCertificateFingerprint(
      initiatorIdentity.certificate,
    ),
    sessionKey: new Uint8Array(32).fill(11) as Uint8Array<ArrayBuffer>,
  },
};

const SCENARIOS: ReadonlyArray<{
  name: string;
  terms?: Partial<LinkageTerms>;
  /** The party that takes no results. */
  noResultsFor?: HandshakeRole;
  signed?: boolean;
}> = [
  { name: "a cascade run" },
  { name: "a single-pass run", terms: { linkageStrategy: "single-pass" } },
  { name: "a count-only run", terms: { algorithm: "psi-c" } },
  { name: "a run with signed receipts", signed: true },
  {
    name: "a signed count-only run",
    terms: { algorithm: "psi-c" },
    signed: true,
  },
  ...(["initiator", "responder"] as const).flatMap((noResultsFor) => [
    { name: `a run whose ${noResultsFor} takes no results`, noResultsFor },
    {
      name: `a count-only run whose ${noResultsFor} takes no results`,
      terms: { algorithm: "psi-c" as const },
      noResultsFor,
    },
    {
      name: `a signed run whose ${noResultsFor} takes no results`,
      noResultsFor,
      signed: true,
    },
  ]),
];

/** The terms' output for `role`, where `noResultsFor` takes no results. */
const outputOf = (role: HandshakeRole, noResultsFor?: HandshakeRole) => ({
  expectsOutput: role !== noResultsFor,
  shareWithPartner: noResultsFor === undefined || role === noResultsFor,
});

/** A connected pair whose closes after the connection ended record, by role,
 * whether the last message may be unread. */
function recordingPair() {
  const controls = {} as Record<HandshakeRole, TransportControls>;
  const reported: Array<{ role: HandshakeRole; unread: boolean }> = [];
  const party = (role: HandshakeRole, partner: HandshakeRole) =>
    new QueuedMessageConnection((own) => {
      controls[role] = own;
      return {
        send: (data) => {
          queueMicrotask(() => controls[partner].deliver(data, 0));
        },
        close: () => {},
        closeAfterEnd: () => {
          reported.push({ role, unread: own.sentMayBeUnread() });
        },
        exchangesStillWorkingFrames: () => true,
      };
    });
  return {
    initiator: party("initiator", "responder"),
    responder: party("responder", "initiator"),
    reported,
    drop: () => {
      for (const role of ["initiator", "responder"] as const)
        controls[role].fail(new ConnectionError("link lost", "transport"));
    },
  };
}

const rows = [{ first_name: "Alice" }, { first_name: "Carol" }];

for (const { name, terms, noResultsFor, signed } of SCENARIOS)
  test.each([
    { first: "initiator", second: "responder" },
    { first: "responder", second: "initiator" },
  ] as const)(
    `${name}: only the responder ends with its last message unread, the $first closing first`,
    async ({ first, second }) => {
      const pair = recordingPair();
      const run = (role: HandshakeRole, identity: string) =>
        runExchange(
          pair[role],
          role,
          prepared(identity, rows, {
            terms: { output: outputOf(role, noResultsFor), ...terms },
          }),
          { psiLibrary, ...(signed === true ? signing[role] : {}) },
        );
      const [initiator, responder] = await Promise.all([
        run("initiator", "Initiator Co"),
        run("responder", "Responder Co"),
      ]);
      expect(initiator.signedReceipt !== undefined).toBe(signed === true);
      expect(responder.signedReceipt !== undefined).toBe(signed === true);

      pair.drop();
      await pair[first].close();
      await pair[second].close();
      expect(pair.reported).toEqual([
        { role: first, unread: first === "responder" },
        { role: second, unread: second === "responder" },
      ]);
    },
  );
