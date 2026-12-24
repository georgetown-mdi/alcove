/**
 * What the inviter's share step states about the exchange it created. A mint
 * by the console's `alcove invite` over an `alcove.yaml` kept in the working
 * folder follows that file, not the page's steps, so the share step states
 * the terms and the transport the minted token states, and names the file as
 * what sets the values the token does not state
 * (docs/spec/SERVER_JOB_HANDOFF.md, The partner accept kit).
 */

import { directionForOutput } from "@psi/authoring/advancedInviteTypes";

import {
  keptConfigurationPeerWindowBody,
  serverJobPeerWindowBody,
} from "./RunSurface";
import { partnerResultOf } from "./trustFooter";

import type { Transport, TransportRunMode } from "@psi/transportChooser";
import type { GeneratedInvitation } from "@psi/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { PartnerResult } from "./trustFooter";
import type { SavedExchange } from "./SaveExchangeSection";

/** The share step's statements about the exchange. */
export interface ShareStepStatements {
  /** The terms the ledger states; undefined where the page's own draft is
   * what the invitation states. */
  ledgerTerms: LinkageTerms | undefined;
  /** The transport the ledger, the top bar and the partner's instructions
   * name. */
  transport: Transport;
  /** What the terms give the partner, for the ledger's footer; undefined
   * where the page's own draft decides it. */
  partnerResult: PartnerResult | undefined;
  /** The peer-coordination callout's body, or undefined where the run has
   * none. */
  peerWindowBody: string | undefined;
}

/**
 * The minted invitation the screen states, and whether its mint ran over a
 * kept `alcove.yaml`: the share flow's where it minted, otherwise the save
 * flow's, which is the hosted build's and never runs over one.
 */
export function committedMint({
  shareInvitation,
  shareMintedOverKeptConfiguration,
  saved,
}: {
  shareInvitation: GeneratedInvitation | undefined;
  shareMintedOverKeptConfiguration: boolean;
  saved: SavedExchange | undefined;
}): {
  invitation: GeneratedInvitation | undefined;
  mintedOverKeptConfiguration: boolean;
} {
  if (shareInvitation !== undefined)
    return {
      invitation: shareInvitation,
      mintedOverKeptConfiguration: shareMintedOverKeptConfiguration,
    };
  return {
    invitation: saved?.invitation,
    mintedOverKeptConfiguration: false,
  };
}

/**
 * The share step's statements for `invitation`: from the page's own
 * `pageTransport` and `pagePeerTimeoutMs`, unless the mint ran over a kept
 * `alcove.yaml` (`mintedOverKeptConfiguration`), where the terms and the
 * transport are the minted token's and the peer window names that file,
 * since no invitation states a peer timeout.
 */
export function shareStepStatements({
  invitation,
  mintedOverKeptConfiguration,
  pageTransport,
  runMode,
  pagePeerTimeoutMs,
}: {
  invitation: GeneratedInvitation | undefined;
  mintedOverKeptConfiguration: boolean;
  pageTransport: Transport;
  runMode: TransportRunMode;
  pagePeerTimeoutMs: number | undefined;
}): ShareStepStatements {
  const serverJob = runMode === "server-job";
  if (!mintedOverKeptConfiguration || invitation === undefined)
    return {
      ledgerTerms: undefined,
      transport: pageTransport,
      partnerResult: undefined,
      peerWindowBody:
        serverJob && pageTransport !== "browser"
          ? serverJobPeerWindowBody(pageTransport, pagePeerTimeoutMs)
          : undefined,
    };
  const terms = invitation.linkageTerms;
  const transport = invitation.connectionEndpoint?.channel ?? "webrtc";
  return {
    ledgerTerms: terms,
    transport,
    partnerResult: partnerResultOf({
      partnerReceives: directionForOutput(terms.output) !== "inviter",
      countOnly: terms.algorithm === "psi-c",
    }),
    peerWindowBody: serverJob
      ? keptConfigurationPeerWindowBody(transport)
      : undefined,
  };
}

/**
 * Whether the share step offers the invitation as a link: always for a
 * `transport` other than WebRTC, and for a WebRTC one only where its
 * `deepLink` opens in a web app other than this page, at `pageOrigin`. A
 * WebRTC invitation made over a kept `alcove.yaml`
 * (`mintedOverKeptConfiguration`) is offered alone, with no link: the file
 * names its coordination server by address, or names none, and neither
 * names a web app to open a link in, so `alcove invite` prints that
 * invitation alone too.
 */
export function sharesInvitationLink({
  transport,
  mintedOverKeptConfiguration,
  deepLink,
  pageOrigin,
}: {
  transport: Transport;
  mintedOverKeptConfiguration: boolean;
  deepLink: string | undefined;
  pageOrigin: string;
}): boolean {
  if (transport !== "webrtc") return true;
  if (mintedOverKeptConfiguration || deepLink === undefined) return false;
  return new URL(deepLink).origin !== pageOrigin;
}
