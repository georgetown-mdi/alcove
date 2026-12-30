import { resolveWebAppSignalingServer as resolveInLibrary } from "@alcove/webrtc/webAppSignaling";
import type { ResolveWebAppSignalingServerOptions } from "@alcove/webrtc/webAppSignaling";

/** What a refusal tells the operator to give instead of the web app's address. */
const INSTEAD =
  "Give the coordination server itself as a wss://<server>/api/ URL, or " +
  "author `channel: webrtc` in alcove.yaml and run 'alcove exchange'.";

/**
 * `@alcove/webrtc`'s resolution of the coordination server a web app publishes,
 * its refusals ending on what to give `alcove invite` instead.
 *
 * @throws {UsageError} when the address is not a bare web app address, or the
 *   app answers with no usable document (exit 64).
 * @throws {ConnectionError} (`transport`) when the app cannot be reached or
 *   does not answer usably in time (exit 69).
 */
export function resolveWebAppSignalingServer(
  address: URL,
  options: Omit<ResolveWebAppSignalingServerOptions, "remedy"> = {},
): Promise<URL> {
  return resolveInLibrary(address, { ...options, remedy: INSTEAD });
}
