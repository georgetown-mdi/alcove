/**
 * Whether a pasted invitation is a link made on the demo site, read by the
 * start page and by the console's server; it imports nothing, so the server
 * bundle takes it without the browser's invitation module.
 */

/** The origin of the project's demo site (docs/DEPLOYMENT.md, The demo site),
 * whose invitation links a build offering its default relay switched off
 * refuses on its start page. */
export const DEMO_SITE_ORIGIN = "https://demo.data-bridge.org";

const DEMO_SITE_URL = new URL(DEMO_SITE_ORIGIN);

/**
 * Whether `linkOrigin`, the text before an invitation link's `/accept#` as
 * core's `readInvitationText` reads it, is a url with the host of
 * {@link DEMO_SITE_ORIGIN} under any scheme (`https:`, `http:`, or a non-web
 * one such as `alcove:`) and any port, the host compared case-insensitively
 * with one trailing dot removed. Undefined, for a bare code, is not.
 */
export function isDemoSiteLinkOrigin(linkOrigin: string | undefined): boolean {
  if (linkOrigin === undefined) return false;
  let url: URL;
  try {
    url = new URL(linkOrigin);
  } catch {
    return false;
  }
  // URL lowercases only a web scheme's host, so a non-web one is lowercased
  // here.
  return (
    url.hostname.toLowerCase().replace(/\.$/, "") === DEMO_SITE_URL.hostname
  );
}
