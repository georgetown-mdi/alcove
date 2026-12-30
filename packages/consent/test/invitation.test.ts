import { expect, test } from "vitest";

import { decodeInvitation } from "@alcove/exchange-file/invitation";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/exchange-file/invitation";

import { summarizeInvitation } from "../src/invitationSummary.ts";

import { encodeRawInvitation } from "@alcove/exchange-file/testing/rawInvitation";
import { minimalSsnTerms } from "@alcove/linkage-terms/testing/minimalTerms";

// A SHARED_SECRET_REGEX-valid placeholder (43 base64url chars = 32 zero bytes).
// InvitationTokenSchema enforces that shape, so test tokens hold a real one
// rather than a short literal.
const VALID_SECRET = "A".repeat(43);

const baseTerms = {
  ...minimalSsnTerms,
  linkageStrategy: "cascade" as const,
};

const baseToken: InvitationToken = {
  version: "1",
  linkageTerms: baseTerms,
  sharedSecret: VALID_SECRET,
};

// A single-pass `psi` invitation handing the result to the accepting party
// alone, where an empty `payload.send` is what selects the withheld-table fact
// (withholdsInviterAssociationTable).
const helperInviterTerms = {
  ...baseTerms,
  linkageStrategy: "single-pass" as const,
  output: { expectsOutput: false, shareWithPartner: true },
};

test("an empty payload.send decodes and selects the withheld table", async () => {
  const decoded = await decodeInvitation(
    await encodeRawInvitation({
      ...baseToken,
      linkageTerms: { ...helperInviterTerms, payload: { send: [] } },
    }),
  );
  expect(summarizeInvitation(decoded).inviterTableWithheld).toBe(true);
});

test("a payload.send naming a column decodes and does not select the withheld table", async () => {
  const decoded = await decodeInvitation(
    await encodeRawInvitation({
      ...baseToken,
      linkageTerms: {
        ...helperInviterTerms,
        payload: { send: [{ name: "risk_score" }] },
      },
    }),
  );
  expect(summarizeInvitation(decoded).inviterTableWithheld).toBe(false);
});

// A split inbound/outbound endpoint on each file-sync channel: a shape that puts
// every connection built from it in retain mode, so it is the endpoint an
// explicit `inviterRetainsFiles: false` contradicts.
const splitRetainEndpoints: { name: string; endpoint: ConnectionEndpoint }[] = [
  {
    name: "sftp",
    endpoint: {
      channel: "sftp",
      host: "sftp.example",
      inboundPath: "/exchange/in",
      outboundPath: "/exchange/out",
    },
  },
  {
    name: "filedrop",
    endpoint: {
      channel: "filedrop",
      inboundPath: "/mnt/share/from-partner",
      outboundPath: "/mnt/share/to-partner",
    },
  },
];

test.each(splitRetainEndpoints)(
  "the same undeclared split $name token still decodes and summarizes as retaining",
  async ({ endpoint }) => {
    // The decode half of the very shape the mint above refuses: a foreign or
    // older implementation may emit it, Alcove handles it correctly today, and
    // tightening the shared schema would reject it on a public protocol surface
    // for nothing. Absence stays "nothing declared" rather than a contradicted
    // negative, so neither the mint rule nor the false-declaration refusal may
    // swallow it -- and the summary states the retention on the endpoint's shape
    // regardless, so nothing an acceptor is shown depends on the mint-side rule.
    const token = { ...baseToken, connectionEndpoint: endpoint };
    const decoded = await decodeInvitation(await encodeRawInvitation(token));
    expect(decoded.inviterRetainsFiles).toBeUndefined();
    expect(decoded.connectionEndpoint).toEqual(endpoint);
    expect(summarizeInvitation(decoded).disclosesRetainedFiles).toBe(true);
  },
);
