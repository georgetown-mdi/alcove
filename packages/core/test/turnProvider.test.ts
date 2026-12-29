import { describe, expect, test } from "vitest";

import { endpointFromConnection } from "../src/config/endpointProducer.ts";
import { safeParseConnectionConfig } from "@alcove/connection-settings/connection";

describe("the provider form of a turn entry", () => {
  const base = {
    channel: "webrtc",
    server: { host: "peers.example.org" },
    role: "inviter",
  };
  const provider = {
    provider: "cloudflare",
    keyId: "0123456789abcdef0123456789abcdef",
    apiToken: "@/run/secrets/turn-api-token",
  };

  test("is left out of the invitation, as a static entry is", () => {
    const result = safeParseConnectionConfig({
      ...base,
      turn: [provider, { url: "turns:relay.example.org:443" }],
    });
    if (!result.success || result.data.channel !== "webrtc")
      throw new Error("the connection did not parse");
    const endpoint = endpointFromConnection(result.data);
    expect(endpoint.channel === "webrtc" && endpoint.relay?.turn).toEqual([
      "turns:relay.example.org:443",
    ]);
    expect(JSON.stringify(endpoint)).not.toContain("cloudflare");
    expect(JSON.stringify(endpoint)).not.toContain("turn-api-token");
  });
});
