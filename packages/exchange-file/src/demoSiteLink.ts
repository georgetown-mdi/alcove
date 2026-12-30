/**
 * Whether an invitation was read from a link made on the demo site: the web
 * app's start page checks a paste, and `alcove accept --review-only` states
 * it for a supervisor such as the console.
 */

/** The origin of the project's demo site (infra/hosted/README.md, The demo site),
 * whose invitation links a build offering its default relay switched off
 * refuses on its start page. */
export const DEMO_SITE_ORIGIN = "https://demo.alcoveproject.org";

/** The demo site's data-bridge.org origin, which redirects to
 * {@link DEMO_SITE_ORIGIN}. Invitation links made on it still name it. */
export const REDIRECTED_DEMO_SITE_ORIGIN = "https://demo.data-bridge.org";

const DEMO_SITE_HOSTNAMES = [DEMO_SITE_ORIGIN, REDIRECTED_DEMO_SITE_ORIGIN].map(
  (origin) => new URL(origin).hostname,
);

/**
 * Whether `linkOrigin`, the text before an invitation link's `/accept#` as
 * `readInvitationText` reads it, is a url with the host of
 * {@link DEMO_SITE_ORIGIN} or {@link REDIRECTED_DEMO_SITE_ORIGIN} under any
 * scheme (`https:`, `http:`, or a non-web one) and any port, the host compared
 * case-insensitively with one trailing dot removed. Undefined, for a bare
 * code, is not.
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
  return DEMO_SITE_HOSTNAMES.includes(
    url.hostname.toLowerCase().replace(/\.$/, ""),
  );
}
