import { expect, test } from "vitest";

import {
  MAX_PEER_ID_BYTES,
  StunUrlSchema,
  TurnUrlSchema,
  safeParseConnectionConfig,
} from "@alcove/connection-settings/connection";
import {
  decodeInvitation,
  encodeInvitation,
} from "../../src/config/invitation.ts";

import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import { provisionModeOf } from "../../src/config/serverProvision.ts";
import { peerIdLengthRefusal } from "../../src/connection/fileSyncRendezvous.ts";
import { encodeRawInvitation } from "../utils/rawInvitation.ts";

// The safe parse's config, or its error thrown.
function parsedConnectionConfig(raw: unknown): ConnectionConfig {
  const result = safeParseConnectionConfig(raw);
  if (!result.success) throw result.error;
  return result.data;
}

// Minimal valid configs used as bases for individual tests.
const webrtcBase = {
  channel: "webrtc",
  server: { host: "api.peerjs.com" },
};

test("a provision block stating no mode is start mode", () => {
  const result = safeParseConnectionConfig({
    ...webrtcBase,
    server: { ...webrtcBase.server, provision: { host: "api.example.org" } },
  });
  expect(result.success).toBe(true);
  if (!result.success || result.data.channel !== "webrtc") return;
  const provision = result.data.server.provision;
  expect(provision).toBeDefined();
  if (provision === undefined) return;
  expect(provision.mode).toBeUndefined();
  expect(provisionModeOf(provision)).toBe("start");
});

// --- relay url query parameters ----------------------------------------------

function grammarMessages(
  schema: typeof TurnUrlSchema,
  url: string,
): Array<string> {
  const result = schema.safeParse(url);
  return result.success ? [] : result.error.issues.map((i) => i.message);
}

// --- no layer repeats any of a refused relay url -----------------------------

const MARKERS = /SECRET|ssw0rd|u5er|pw9|frag7/;

const relayTerms = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi" as const,
  linkageStrategy: "cascade" as const,
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" as const }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

async function refusalOf(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected a refusal");
}

// Each url paired with the host its refusals must not name, where the host is
// distinctive enough to search for.
test.each([
  ["TURN:u5er:pw9@relayhost#frag7", "relayhost"],
  ["turn:u5er@relayhost?credential=SECRET", "relayhost"],
  ["stun:relayhost/SECRETPATH", "relayhost"],
  ["turn:u5er:pw9@relayhost" + "h".repeat(2000) + "#frag7", "relayhost"],
  ["turn:alice:pa?ssw0rdSECRET=x@relay.example.org", "relay.example.org"],
  ["stun:u?SECRET=1@h", undefined],
  ["turn:h?SECRET", undefined],
  ["turn:h?a=1&SECRET=2", undefined],
])("%#: no refusal of a relay url repeats it", async (url, host) => {
  const kind = /^turns?:/i.test(url) ? "turn" : "stun";
  const schema = kind === "turn" ? TurnUrlSchema : StunUrlSchema;
  const entry = kind === "turn" ? { url, username: "u", credential: "c" } : url;
  const token = {
    version: "1",
    linkageTerms: relayTerms,
    sharedSecret: "A".repeat(43),
    connectionEndpoint: {
      channel: "webrtc",
      host: "signal.example",
      relay: { [kind]: [url] },
    },
  };
  const refusals = [
    grammarMessages(schema, url).join("\n"),
    await refusalOf(() =>
      parsedConnectionConfig({ ...webrtcBase, [kind]: [entry] }),
    ),
    await refusalOf(() =>
      parsedConnectionConfig({
        ...webrtcBase,
        invitation_relay: { [kind]: [url] },
      }),
    ),
    await refusalOf(() =>
      encodeInvitation(token as Parameters<typeof encodeInvitation>[0]),
    ),
    await refusalOf(async () =>
      decodeInvitation(await encodeRawInvitation(token)),
    ),
  ];
  for (const refusal of refusals) {
    expect(refusal).not.toBe("");
    expect(refusal).not.toMatch(MARKERS);
    if (host !== undefined) expect(refusal).not.toContain(host);
  }
});

test("MAX_PEER_ID_BYTES is the longest id whose derived names fit beside a one-byte partner id", () => {
  const partner = "x";
  expect(
    peerIdLengthRefusal("p".repeat(MAX_PEER_ID_BYTES), partner),
  ).toBeUndefined();
  expect(
    peerIdLengthRefusal("p".repeat(MAX_PEER_ID_BYTES + 1), partner),
  ).toBeDefined();
});
