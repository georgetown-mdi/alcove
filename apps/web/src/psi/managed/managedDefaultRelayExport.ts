/**
 * Which of this build's default relay urls a command-line export leaves out
 * (docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "What the
 * exports write").
 */

import { defaultRelayOffered } from "../transport/defaultRelay";

import type { DefaultRelayBuild } from "@utils/clientConfig";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { WebRTCConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * The urls of this build's default relay that a command-line run of `record`
 * could not enroll for, whatever a run here uses; the export writes none of
 * them, and the relay refuses a run that has not enrolled. A command-line run
 * enrolls only where the invitation names the url and a registrar, or the
 * record is registered at the default relay's registrar and its own relay
 * names the url.
 */
export function defaultRelayUrlsLeftOut(
  {
    ownRelay,
    relayRegistrar,
  }: Pick<ManagedExchangeRecord, "ownRelay" | "relayRegistrar">,
  { invitationRelay }: Pick<WebRTCConnectionConfig, "invitationRelay">,
  build: () => DefaultRelayBuild,
): { turn?: string; websocket?: string } {
  const offered = defaultRelayOffered(build);
  if (offered === undefined) return {};
  const { turnUrl, websocketUrl, registrarUrl } = offered;
  const invited =
    invitationRelay?.registrar !== undefined ? invitationRelay : undefined;
  const registered =
    relayRegistrar?.url === registrarUrl ? ownRelay : undefined;
  const turnEnrolled = [invited, registered].some((relay) =>
    (relay?.turn ?? []).includes(turnUrl),
  );
  const websocketEnrolled = [invited, registered].some(
    (relay) => relay?.websocket === websocketUrl,
  );
  return {
    ...(!turnEnrolled && { turn: turnUrl }),
    ...(websocketUrl !== undefined &&
      !websocketEnrolled && { websocket: websocketUrl }),
  };
}
