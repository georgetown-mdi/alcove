import { describe, expect, test } from "vitest";
import Peer from "peerjs";

import {
  UnusableInvitationError,
  refuseUnusableInvitation,
} from "@alcove/exchange-file/unusableInvitation";
import { bareSignalingAuthority } from "@alcove/connection-settings/signalingServerAddress";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

/**
 * Whether an invitation that opens can name a coordination server PeerJS then
 * fails to dial, or dials elsewhere. PeerJS joins the host, the port and the
 * path into one address, so a character the URL parser drops from the end of a
 * host alone is not at the end of what is dialed.
 */

const PORT = 8443;
const HOST = "peer.example.org";
const LINKAGE_TERMS = {
  ...getDefaultLinkageTerms("Agency A"),
  linkageKeys: [],
};

function peerJsAddress(host: string, path: string): string {
  const mount = path.endsWith("/") ? path : `${path}/`;
  return `wss://${host}:${PORT}${mount}peerjs?key=peerjs`;
}

function opens(host: string, path: string): boolean {
  try {
    refuseUnusableInvitation({
      connectionEndpoint: { channel: "webrtc", host, port: PORT, path },
      linkageTerms: LINKAGE_TERMS,
    });
    return true;
  } catch (error) {
    if (error instanceof UnusableInvitationError) return false;
    throw error;
  }
}

/** Whether the address PeerJS builds is one on the host and port named. */
function dialsAsNamed(host: string, path: string): boolean {
  let dialed: URL;
  try {
    dialed = new URL(peerJsAddress(host, path));
  } catch {
    return false;
  }
  return (
    dialed.hostname === bareSignalingAuthority(host, true)?.hostname &&
    dialed.port === String(PORT) &&
    dialed.username === "" &&
    dialed.password === "" &&
    dialed.pathname.endsWith("/peerjs") &&
    dialed.search === "?key=peerjs" &&
    dialed.hash === ""
  );
}

test.each([
  [HOST, "/api/"],
  [HOST, "/api"],
  [HOST, "/"],
  ["[2001:db8::1]", "/"],
  [`${HOST}\u0001`, "/p\u0001"],
])("PeerJS builds the address for %j and %j as swept here", (host, path) => {
  const peer = new Peer("a1b2c3d4", { host, port: PORT, path, secure: true });
  peer.on("error", () => {});
  const { _baseUrl: built } = (
    peer as unknown as { _socket: { _baseUrl: string } }
  )._socket;
  peer.destroy();
  expect(built).toBe(peerJsAddress(host, path));
});

describe("every character in a coordination server an invitation opens with", () => {
  test.each<[string, (character: string) => [host: string, path: string]]>([
    ["alone as the host", (c) => [c, "/"]],
    ["starting the host", (c) => [`${c}${HOST}`, "/"]],
    ["inside the host", (c) => [`peer${c}example.org`, "/"]],
    ["ending the host", (c) => [`${HOST}${c}`, "/"]],
    ["alone as the path", (c) => [HOST, c]],
    ["starting the path", (c) => [HOST, `${c}/p`]],
    ["inside the path", (c) => [HOST, `/p${c}q`]],
    ["ending the path", (c) => [HOST, `/p${c}`]],
  ])(
    "%s, is dialed as named",
    (_place, locate) => {
      let opened = 0;
      const misdialed: Array<string> = [];
      for (let unit = 0; unit <= 0xffff; unit++) {
        const [host, path] = locate(String.fromCharCode(unit));
        if (!opens(host, path)) continue;
        opened++;
        if (!dialsAsNamed(host, path))
          misdialed.push(`U+${unit.toString(16).padStart(4, "0")}`);
      }
      expect(opened).toBeGreaterThan(0);
      expect(misdialed).toEqual([]);
    },
    60_000,
  );
});
