import { securityResponseHeaders } from "@alcove/page-serving/securityHeaders";

import type { Plugin } from "vite";

/** The `Cache-Control` the host sends for a file under `/assets/`, whose name
 * holds a content hash, so a file at one URL never changes. A missing one gets
 * the host's 404 instead, which no cache keeps (routeDocuments.ts). */
export const HASHED_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** The `Clear-Site-Data` the host sends while the emergency worker is deployed.
 * `"storage"`, or `"*"` which includes it, would delete saved exchanges. */
const EMERGENCY_CLEAR_SITE_DATA = '"cache", "cookies"';

/** The rules of the static host's `_headers` file: the security headers on
 * every path, and a long-lived cache on the hashed assets. With any
 * `emergencyWorkerFiles` (deployedServiceWorker.ts), every path also asks the
 * browser to clear its HTTP cache and its cookies. */
function hostedHeaderRules(
  emergencyWorkerFiles: ReadonlyArray<string>,
): ReadonlyArray<{
  readonly pattern: string;
  readonly headers: Readonly<Record<string, string>>;
}> {
  const clearSiteData: Record<string, string> =
    emergencyWorkerFiles.length === 0
      ? {}
      : { "Clear-Site-Data": EMERGENCY_CLEAR_SITE_DATA };
  return [
    {
      pattern: "/*",
      headers: { ...securityResponseHeaders, ...clearSiteData },
    },
    {
      pattern: "/assets/*",
      headers: { "Cache-Control": HASHED_ASSET_CACHE_CONTROL },
    },
  ];
}

/** {@link hostedHeaderRules} in the `_headers` format Cloudflare Pages reads: a
 * path pattern, then its headers indented one per line. */
export function hostedHeadersFileSource(
  emergencyWorkerFiles: ReadonlyArray<string>,
): string {
  return hostedHeaderRules(emergencyWorkerFiles)
    .map(({ pattern, headers }) =>
      [
        pattern,
        ...Object.entries(headers).map(
          ([name, value]) => `  ${name}: ${value}`,
        ),
      ].join("\n"),
    )
    .join("\n\n")
    .concat("\n");
}

/**
 * Writes `_headers` into the hosted build's output. It is emitted by the build,
 * not kept in `public/`, so no other server built from this app (the console)
 * serves it as a file.
 */
export function hostedHeadersFile(
  emergencyWorkerFiles: ReadonlyArray<string>,
): Plugin {
  return {
    name: "alcove-hosted-headers-file",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: hostedHeadersFileSource(emergencyWorkerFiles),
      });
    },
  };
}
