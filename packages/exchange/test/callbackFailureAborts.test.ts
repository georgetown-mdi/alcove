import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { prepareForExchange, runExchange } from "../src/exchange.ts";
import {
  PAYLOAD_RECEIVE_UNCONFIRMED_ABORT_REASON,
  PAYLOAD_RECEIVE_UNRECORDED_ABORT_REASON,
  TERMS_EXCHANGED_STEP_FAILED_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import { PeerAbortError } from "@alcove/errors/errors";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { RunExchangeOptions } from "../src/exchange.ts";

// A callback of the caller's that fails past the terms exchange: the partner
// reads an abort naming which one, and the run ends on the caller's own error.

const psiLibrary = await PSI();

const terms: LinkageTerms = {
  version: "1.0.0",
  identity: "",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "firstName", type: "first_name" }],
  linkageKeys: [{ name: "firstName", elements: [{ field: "firstName" }] }],
};

const metadata = (noteIsPayload: boolean): Metadata => [
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  { name: "note", type: "string", role: "payload", isPayload: noteIsPayload },
];

const rows = [
  { first_name: "Alice", note: "a" },
  { first_name: "Carol", note: "c" },
];

const prepared = (identity: string, sendsNote: boolean) =>
  prepareForExchange(
    {
      metadata: metadata(sendsNote),
      linkageTerms: { ...terms, identity },
    },
    identity,
    rows,
    ["first_name", "note"],
  );

const failure = new Error("the caller's step failed");
const fail = () => Promise.reject(failure);

const FAILING_CALLBACKS: Array<
  [string, Partial<RunExchangeOptions>, abortReason: string]
> = [
  [
    "onPayloadReceiveFill",
    { onPayloadReceiveFill: fail },
    PAYLOAD_RECEIVE_UNCONFIRMED_ABORT_REASON,
  ],
  [
    "onTermsExchanged",
    { onTermsExchanged: fail },
    TERMS_EXCHANGED_STEP_FAILED_ABORT_REASON,
  ],
  [
    "onPayloadReceiveFilled",
    { onPayloadReceiveFilled: fail },
    PAYLOAD_RECEIVE_UNRECORDED_ABORT_REASON,
  ],
];

test.each(FAILING_CALLBACKS)(
  "a failed %s sends its own abort, then ends the run on the caller's error",
  async (_name, options, abortReason) => {
    const [local, partner] = createMessagePipe();
    const sent: Array<unknown> = [];
    const recording: MessageConnection = {
      send: (frame) => {
        sent.push(frame);
        return local.send(frame);
      },
      receive: (timeoutMs) => local.receive(timeoutMs),
      close: () => local.close(),
    };
    const [localOutcome, partnerOutcome] = await Promise.allSettled([
      runExchange(recording, "responder", prepared("Local Co", false), {
        psiLibrary,
        ...options,
      }),
      runExchange(partner, "initiator", prepared("Partner Co", true), {
        psiLibrary,
      }),
    ]);
    expect((localOutcome as PromiseRejectedResult).reason).toBe(failure);
    expect(sent.at(-1)).toEqual({
      decision: "abort",
      abortReasons: [abortReason],
    });
    expect((partnerOutcome as PromiseRejectedResult).reason).toBeInstanceOf(
      PeerAbortError,
    );
  },
);
