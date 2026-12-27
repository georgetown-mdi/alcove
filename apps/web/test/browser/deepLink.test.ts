/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real
// geometry: without it the Stepper's completed-step icon has no size
// bound and blankets the top bar, intercepting unrelated clicks.
import "@mantine/core/styles.css";

import {
  encodeInvitation,
  readInvitationText,
} from "@alcove/core/config/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { WebAcceptorScreen as AcceptorScreen } from "@exchange/WebAcceptorScreen";
import { deepLinkFor } from "@psi/invitation";
import { dialAsAcceptor } from "@psi/transport/rendezvous";

import { createAppMount } from "./renderApp";
import { lifecycleCalls } from "./moduleMocks";

import type { InvitationToken } from "@alcove/core/config/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// WebAcceptorScreen reads the token from window.location.hash and links home, so
// a plain-anchor Link is all this test exercises of the router boundary.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

// WebAcceptorScreen transitively imports the rendezvous and lifecycle modules,
// and this test never launches an exchange (it stops at the decoded review
// screen), so both are stubbed.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

const terms: LinkageTerms = {
  version: "1.0.0",
  identity: "County Health Department",
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "lastName", type: "last_name" }],
  linkageKeys: [{ name: "last", elements: [{ field: "lastName" }] }],
};

async function mintInvitation(): Promise<string> {
  const token: InvitationToken = {
    version: "1",
    linkageTerms: terms,
    sharedSecret: generateSharedSecret(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  };
  return encodeInvitation(token);
}

const app = createAppMount();

const pageAddress = window.location.href;

afterEach(() => {
  app.unmount();
  window.history.replaceState(null, "", pageAddress);
  window.location.hash = "";
  lifecycleCalls.length = 0;
  vi.mocked(dialAsAcceptor).mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The acceptor lives on the primary /accept route,
// the path the inviter's deep link points at (ACCEPT_ROUTE_PATH). This pins the
// end-to-end landing: a real minted deep link's fragment, extracted the way a
// pasted link is (readInvitationText), decodes on the WebAcceptorScreen the
// /accept route mounts. The fragment is the only carrier of the token, so this
// also proves the fragment survives from the minted link to the acceptor's decode.
describe("deep-link landing on the acceptor screen", () => {
  test("a minted deep link's fragment decodes on the acceptor screen", async () => {
    const encoded = await mintInvitation();
    // Build the deep link the inviter shares, then take its fragment exactly as
    // the acceptor peels a pasted link -- the path+fragment contract the /accept
    // route and the redirect both preserve.
    const deepLink = deepLinkFor("https://example.test", encoded);
    expect(deepLink).toBe(`https://example.test/accept#${encoded}`);
    expect(readInvitationText(deepLink)).toEqual({
      kind: "invitation",
      invitation: encoded,
      linkOrigin: "https://example.test",
    });

    // The /accept route runs client-side and mounts WebAcceptorScreen, which reads
    // the token from the fragment. Set the fragment and mount the same component.
    window.location.hash = encoded;
    app.render(createElement(AcceptorScreen));

    // The decoded terms render: the inviter identity heading proves the token rode
    // the fragment through to a successful decode, not a "cannot accept" error.
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
  });

  test("the fragment is never placed in a query string by the deep link", async () => {
    // The confidential token must ride the fragment, never a query parameter (a
    // query reaches the server and access logs). Guard the mint side of that
    // invariant directly.
    const encoded = await mintInvitation();
    const deepLink = deepLinkFor("https://example.test", encoded);
    const url = new URL(deepLink);
    expect(url.hash).toBe(`#${encoded}`);
    expect(url.search).toBe("");
    expect(url.pathname).toBe("/accept");
  });
});

// The contact points a page can use to reach another machine, and the
// crypto.subtle calls that take a key made from a shared secret. digest is
// not watched: the invitation's checksum is a digest of its body, secret
// included, and is checked before the terms are shown.
const SECRET_USING_SUBTLE_CALLS = [
  "importKey",
  "deriveKey",
  "deriveBits",
  "generateKey",
  "sign",
  "verify",
  "encrypt",
  "decrypt",
] as const;

function watchContactAndSecretUse(): Array<string> {
  const seen: Array<string> = [];
  const record = (name: string) => seen.push(name);
  const realFetch = window.fetch.bind(window);
  vi.spyOn(window, "fetch").mockImplementation((...args) => {
    record("fetch");
    return realFetch(...args);
  });
  const realOpen = XMLHttpRequest.prototype.open;
  vi.spyOn(XMLHttpRequest.prototype, "open").mockImplementation(function (
    this: XMLHttpRequest,
    ...args: Array<unknown>
  ) {
    record("XMLHttpRequest");
    return (realOpen as (...a: Array<unknown>) => void).apply(this, args);
  });
  vi.spyOn(navigator, "sendBeacon").mockImplementation(() => {
    record("sendBeacon");
    return false;
  });
  for (const name of ["WebSocket", "RTCPeerConnection", "EventSource"]) {
    const Real = (
      window as unknown as Record<string, new (...a: Array<unknown>) => object>
    )[name];
    vi.stubGlobal(
      name,
      class extends Real {
        constructor(...args: Array<unknown>) {
          record(name);
          super(...args);
        }
      },
    );
  }
  for (const call of SECRET_USING_SUBTLE_CALLS) {
    const real = (
      crypto.subtle as unknown as Record<
        string,
        (...a: Array<unknown>) => unknown
      >
    )[call];
    vi.spyOn(crypto.subtle, call).mockImplementation(((
      ...args: Array<unknown>
    ) => {
      record(`subtle.${call}`);
      return real.apply(crypto.subtle, args);
    }) as never);
  }
  return seen;
}

describe("opening an accept link", () => {
  test("the watcher sees each kind of contact and secret use it guards", async () => {
    const seen = watchContactAndSecretUse();
    await window.fetch("data:,");
    const request = new XMLHttpRequest();
    request.open("GET", "data:,");
    navigator.sendBeacon("data:,");
    new RTCPeerConnection().close();
    const socket = new WebSocket("ws://127.0.0.1:1");
    socket.close();
    await crypto.subtle.importKey("raw", new Uint8Array(32), "HKDF", false, [
      "deriveBits",
    ]);
    expect(seen).toEqual([
      "fetch",
      "XMLHttpRequest",
      "sendBeacon",
      "RTCPeerConnection",
      "WebSocket",
      "subtle.importKey",
    ]);
  });

  test("with a query before its fragment contacts nothing and uses no secret until a person acts", async () => {
    const encoded = await mintInvitation();
    const link = `https://mail-scanner.example/accept?utm_source=mail&utm_campaign=invite#${encoded}`;
    const read = readInvitationText(link);
    expect(read).toEqual({
      kind: "invitation",
      invitation: encoded,
      linkOrigin: "https://mail-scanner.example",
    });

    // The page's own address as a browser holds it after following the link:
    // the query, then the fragment.
    const address = new URL(pageAddress);
    address.searchParams.set("utm_source", "mail");
    address.hash = encoded;
    window.history.replaceState(null, "", address);

    const seen = watchContactAndSecretUse();
    app.render(createElement(AcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: /Continue/ }))
      .toBeInTheDocument();

    expect(seen).toEqual([]);
    expect(vi.mocked(dialAsAcceptor)).not.toHaveBeenCalled();
    expect(lifecycleCalls).toHaveLength(0);
  });
});
