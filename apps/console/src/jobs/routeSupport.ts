import { MAX_RAW_INVITATION_LENGTH } from "@alcove/exchange-file/invitation";
import { getLogger } from "@alcove/untrusted-text/logger";
import { readBoundedJsonBody } from "@alcove/untrusted-text/boundedJsonBody";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  MAX_TERMS_UPDATE_TEXT_LENGTH,
  TERMS_PREVIEW_DIGEST_LENGTH,
} from "@alcove/console-job-api/termsUpdate";
import { MAX_INPUT_CSV_LENGTH } from "@alcove/console-job-api/intentSchemas";
import { MAX_WORKING_FOLDER_LENGTH } from "@alcove/console-job-api/workingFolder";

import {
  JOB_ALLOWED_HOSTS_ENV,
  isJobApiEnabled,
  jobEmptyResponse,
  readJobApiConfig,
} from "./gate";
import { isValidJobId } from "./workdir";
import { useJobManager } from "./index";

import type { BoundedJsonBodyResult } from "@alcove/untrusted-text/boundedJsonBody";
import type { JobApiConfig } from "./gate";
import type { JobManager } from "./jobManager";

const log = getLogger("job-api");

/**
 * The outcome of gating a job route: either a short-circuit {@link Response} the
 * handler returns as-is, or the resolved {@link JobManager} to proceed with. A
 * disabled API yields 404, the same response the `/api` namespace's refusal
 * returns ahead of the router (see server/apiNamespace.ts).
 */
type GateOutcome =
  | { kind: "response"; response: Response }
  | { kind: "manager"; manager: JobManager };

/**
 * The `Sec-Fetch-Site` values that mark a request as NOT initiated by another
 * origin's page: `same-origin` is the console's own UI, `none` a user-initiated
 * navigation (address bar, bookmark). Any other value (`cross-site`,
 * `same-site`) is a different site's page.
 */
const NON_CROSS_ORIGIN_FETCH_SITES: ReadonlySet<string> = new Set([
  "same-origin",
  "none",
]);

/** The port each web scheme implies when a URL names none. */
const DEFAULT_PORT_BY_SCHEME: ReadonlyMap<string, string> = new Map([
  ["http:", "80"],
  ["https:", "443"],
]);

/** A request authority: the hostname, and the port when one was named. */
interface Authority {
  hostname: string;
  port: string | null;
}

/** Parse an `Origin` value to its hostname, its port (the scheme's default when
 * it names none) and its scheme's default port, or null when it is not an http
 * or https origin -- an opaque `"null"` origin among them, so an opaque-origin
 * request is treated as a mismatch. */
function originAuthorityOf(
  value: string,
): { hostname: string; port: string; schemeDefaultPort: string } | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const schemeDefaultPort = DEFAULT_PORT_BY_SCHEME.get(url.protocol);
  if (schemeDefaultPort === undefined) return null;
  return {
    hostname: url.hostname,
    port: url.port === "" ? schemeDefaultPort : url.port,
    schemeDefaultPort,
  };
}

/** Parse a `Host` header to its hostname and the port it names, or null when it
 * is unparseable. Each scheme's parse drops its own default port, so a port
 * either parse keeps is one the header named. */
function authorityOfHostHeader(host: string): Authority | null {
  try {
    const asHttp = new URL(`http://${host}`);
    const asHttps = new URL(`https://${host}`);
    const port = asHttp.port !== "" ? asHttp.port : asHttps.port;
    return { hostname: asHttp.hostname, port: port === "" ? null : port };
  } catch {
    return null;
  }
}

/**
 * Whether `Origin` names the host the request was sent to. The scheme is not
 * compared: the server cannot tell an http request from one a TLS front
 * terminated, and one host and port serve one scheme. A `Host` naming no port
 * stands for the default port of the origin's scheme.
 */
function originMatchesHost(origin: string, host: string | null): boolean {
  const originAuthority = originAuthorityOf(origin);
  const hostAuthority = host === null ? null : authorityOfHostHeader(host);
  if (originAuthority === null || hostAuthority === null) return false;
  return (
    originAuthority.hostname === hostAuthority.hostname &&
    originAuthority.port ===
      (hostAuthority.port ?? originAuthority.schemeDefaultPort)
  );
}

/**
 * Reject a cross-origin browser request to the job API: the CSRF defense on
 * the unauthenticated loopback API. `Origin` and `Sec-Fetch-Site` are browser
 * headers page JavaScript cannot forge, so a visited page cannot drive the
 * API cross-origin (e.g. make the console connect out to an attacker-chosen
 * host); the console's same-origin UI and a header-less loopback client both
 * pass unchanged. The `Origin` is compared with the `Host` header
 * ({@link originMatchesHost}). Returns a `403` {@link Response} to
 * short-circuit, or null to proceed.
 */
function rejectCrossOriginBrowserRequest(request: Request): Response | null {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && !NON_CROSS_ORIGIN_FETCH_SITES.has(fetchSite))
    return jobEmptyResponse(403);
  const origin = request.headers.get("origin");
  if (origin === null) return null;
  if (!originMatchesHost(origin, request.headers.get("host")))
    return jobEmptyResponse(403);
  return null;
}

/** The hostnames the console is reached by from the operator's own machine over
 * host loopback -- the only ones the request `Host` may name by default, whatever
 * the port. */
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "localhost",
  "::1",
]);

/** Derive the hostname of a `Host` header the way {@link authorityOfHostHeader}
 * does -- parse it as the authority of an http URL, take the port-stripped
 * `hostname`, strip the brackets Node leaves on an IPv6 literal (`[::1]`), and
 * lowercase. Null when the header is absent or unparseable, so the caller fails
 * closed. */
function hostnameOfHostHeader(host: string | null): string | null {
  if (host === null) return null;
  let hostname: string;
  try {
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return null;
  }
  if (hostname.startsWith("[") && hostname.endsWith("]"))
    hostname = hostname.slice(1, -1);
  return hostname.toLowerCase();
}

/**
 * Reject a request whose `Host` is not the console's own loopback name: the
 * DNS-rebinding defense complementing
 * {@link rejectCrossOriginBrowserRequest}. `Host` must be a loopback hostname
 * or a configured {@link JobApiConfig.allowedHosts} entry, matched on
 * hostname only (a remapped port still passes); an absent, unparseable, or
 * disallowed `Host` is refused and logged, `what` naming the request refused.
 * Returns a `403` {@link Response} to short-circuit, or null to proceed.
 */
function rejectDisallowedHost(
  request: Request,
  config: JobApiConfig,
  what: string,
): Response | null {
  const host = request.headers.get("host");
  const hostname = hostnameOfHostHeader(host);
  if (
    hostname !== null &&
    (LOOPBACK_HOSTNAMES.has(hostname) || config.allowedHosts.has(hostname))
  )
    return null;
  // The Host header is the request's to choose and is composed ahead of the
  // remedy that follows it, so it crosses the display boundary here rather than
  // reaching the console's log as raw bytes.
  log.warn(
    `Refused ${what} with Host ` +
      `"${redactAndSanitizeForDisplay(host ?? "(absent)")}": not a ` +
      "loopback address. If you deliberately front the console behind a proxy " +
      `or a LAN name, add that hostname to ${JOB_ALLOWED_HOSTS_ENV}.`,
  );
  return jobEmptyResponse(403);
}

/**
 * Gate a job route: read config, enforce the feature gate, resolve the
 * manager, and reject a browser-reachable request. Every job route calls this
 * first, before any filesystem use or spawn; `scripts/job-route-gate.test.mjs`
 * enforces the call order across the handlers under
 * `apps/console/src/server/routes`. The API is unauthenticated loopback-local,
 * so the feature gate is the only per-request auth; {@link rejectDisallowedHost}
 * and {@link rejectCrossOriginBrowserRequest} run after it, so a disabled API
 * stays a uniform 404.
 */
export function gateJobRoute(request: Request): GateOutcome {
  const config = readJobApiConfig();
  if (!isJobApiEnabled(config))
    return { kind: "response", response: jobEmptyResponse(404) };
  const manager = useJobManager(config);
  if (manager === null)
    return { kind: "response", response: jobEmptyResponse(404) };
  const rejection =
    rejectDisallowedHost(request, config, "a job-API request") ??
    rejectCrossOriginBrowserRequest(request);
  if (rejection !== null) return { kind: "response", response: rejection };
  return { kind: "manager", manager };
}

/**
 * The byte cap on a `POST /api/jobs` body: a memory bound on the streamed
 * read. Sits above the JSON-encoded size of a schema-valid intent (a
 * max-length `inputCsv`, {@link MAX_INPUT_CSV_LENGTH}, plus the other capped
 * fields), so a valid body reaches a clean schema error rather than a `413`;
 * it is not sized to admit a pathological control-character payload, which is
 * not valid CSV. The uncapped standardization `params` is bounded only by
 * this cap. Derived from the input length -- twice it, plus 24 MiB -- so a
 * raise of the intake cap moves it in the same edit.
 */
export const MAX_JOB_BODY_BYTES = 2 * MAX_INPUT_CSV_LENGTH + 24 * 1024 ** 2;

/**
 * The slowest upload rate, in bytes per second, a job request body is given
 * time to arrive at: a create at {@link MAX_JOB_BODY_BYTES} arrives within
 * {@link JOB_API_REQUEST_TIMEOUT_MS} at this rate or faster.
 */
export const MIN_JOB_UPLOAD_BYTES_PER_SECOND = 1024 ** 2;

/**
 * The whole-request bound a server with the job API enabled applies in place
 * of the signaling default, sized to the largest body a job route reads: at
 * {@link MIN_JOB_UPLOAD_BYTES_PER_SECOND} that body takes this long to arrive.
 * A console is reached only from the operator's own machine, so the longer bound
 * a slow body gets there is not the exposure it would be on the hosted server.
 */
export const JOB_API_REQUEST_TIMEOUT_MS =
  Math.ceil(MAX_JOB_BODY_BYTES / MIN_JOB_UPLOAD_BYTES_PER_SECOND) * 1000;

/**
 * The whole-request bound the server should apply: {@link
 * JOB_API_REQUEST_TIMEOUT_MS} when the job API is enabled, else undefined, which
 * leaves the signaling default in place.
 */
export function jobApiRequestTimeoutMs(
  config: JobApiConfig = readJobApiConfig(),
): number | undefined {
  return isJobApiEnabled(config) ? JOB_API_REQUEST_TIMEOUT_MS : undefined;
}

/**
 * The byte cap on a `PUT /api/jobs/sftp` authoring body: a small memory bound on
 * the streamed read. The body is a handful of connection fields plus a credential
 * and a key passphrase -- each an `@path` reference, a mount locator, or a pasted
 * value (a password, an SSH private key, or its passphrase, all well under this
 * cap) -- so this stays tight; an oversized body is a `413` before any parse.
 */
export const MAX_SFTP_AUTHOR_BODY_BYTES = 64 * 1024;

/**
 * The byte cap on a `POST /api/jobs/sftp/probe` body: a host and an optional port,
 * nothing else. Far tighter than the authoring cap -- no credential is
 * representable -- so an oversized body is a `413` before any parse.
 */
export const MAX_SFTP_PROBE_BODY_BYTES = 4 * 1024;

/**
 * The byte cap on a `PUT /api/jobs/webrtc` body: one address of at most @alcove/webrtc's
 * `MAX_SIGNALING_SERVER_URL_LENGTH` (2048) characters, so an oversized body is
 * a `413` before any parse.
 */
export const MAX_SIGNALING_AUTHOR_BODY_BYTES = 16 * 1024;

/**
 * The byte cap on a `POST /api/jobs/signing/fingerprint` body, and on the
 * smaller `POST /api/jobs/signing/shared` one: an identity label, an export
 * toggle, a location's segments, and a word for the shared folders. Sized like
 * the probe cap -- no credential is representable -- so an oversized body is a
 * `413` before any parse.
 */
export const MAX_SIGNING_FINGERPRINT_BODY_BYTES = 4 * 1024;

/**
 * The byte cap on a `POST /api/jobs/relay-check` body: the digest of the
 * configuration the operator was shown, nothing else.
 */
export const MAX_RELAY_CHECK_BODY_BYTES = 1024;

/**
 * The byte cap on a `POST /api/jobs/invitation/file` body, one file name,
 * and a `POST /api/jobs/invitation/held` body, one reference.
 * An arbitrary working value.
 */
export const MAX_INVITATION_FILE_BODY_BYTES = 4 * 1024;

/**
 * The byte cap on a `POST /api/jobs/invitation/paste` body: a paste of
 * `MAX_RAW_INVITATION_LENGTH` code units, the longest text the library reads an
 * invitation from, at six JSON bytes a code unit, and 1 KiB for the object
 * around it.
 */
export const MAX_INVITATION_PASTE_BODY_BYTES =
  6 * MAX_RAW_INVITATION_LENGTH + 1024;

/**
 * The byte cap on a `POST /api/jobs/verify` body: a few file paths, two
 * fingerprints and a delimiter. An arbitrary working value.
 */
export const MAX_VERIFY_BODY_BYTES = 64 * 1024;

/**
 * The byte cap on a `PUT` or `POST /api/jobs/config` save body: the linkage
 * terms, the column metadata, and the cleaning pipeline, each bounded by the
 * schema, plus a few short settings. No input file is representable, so it
 * sits far below the create cap; an oversized body is a `413` before any
 * parse.
 */
export const MAX_CONFIG_HAND_BACK_BODY_BYTES = 32 * 1024 ** 2;

/**
 * The byte cap on a `POST /api/jobs/config/apply-terms` or
 * `preview-terms` body: an update of {@link MAX_TERMS_UPDATE_TEXT_LENGTH},
 * whose every UTF-16 code unit JSON writes in at most six bytes, and an
 * apply's preview digest; 1 KiB is for the object around them.
 */
export const MAX_TERMS_APPLY_BODY_BYTES =
  6 * MAX_TERMS_UPDATE_TEXT_LENGTH + TERMS_PREVIEW_DIGEST_LENGTH + 1024;

/**
 * The byte cap on a `PUT /api/jobs/working-folder` body: a path of
 * {@link MAX_WORKING_FOLDER_LENGTH} code units, at six JSON bytes a code unit,
 * and 1 KiB for the object around it.
 */
export const MAX_WORKING_FOLDER_BODY_BYTES =
  6 * MAX_WORKING_FOLDER_LENGTH + 1024;

/**
 * The outcome of reading a job request body under a byte cap:
 * - `too-large`: the body exceeded the cap (mapped to 413).
 * - `invalid`: the body was absent, failed part-way through the stream, was not
 *   valid UTF-8, was not valid JSON, or exceeded the structural bound
 *   parseBoundedJson enforces (mapped to 400).
 * - `parsed`: the decoded JSON value.
 */
type JobRequestBodyResult = BoundedJsonBodyResult;

/**
 * Read a request body as JSON under a hard byte cap, through the library's
 * byte-capped body read ({@link readBoundedJsonBody}): streamed rather than
 * buffered, `Content-Length` never trusted, and parsed through
 * `parseBoundedJson`. Pure over its arguments, so a test can drive it with any
 * `Request`.
 */
export function readJobRequestBody(
  request: Request,
  maxBytes: number,
): Promise<JobRequestBodyResult> {
  return readBoundedJsonBody(request, maxBytes);
}

/**
 * Validate a route's job-id parameter. Returns null when the id is malformed, so
 * the caller answers 404 without touching the filesystem. Validating the id
 * shape on every route before any filesystem use is the traversal guard.
 */
export function validateJobIdParam(jobId: unknown): string | null {
  if (typeof jobId !== "string" || !isValidJobId(jobId)) return null;
  return jobId;
}

/**
 * The loopback Host-allowlist the job routes apply ({@link gateJobRoute}),
 * applied to a request for the console's own client files, so a page reached
 * by a rebound name is not served the console at all. Read whether or not the
 * job API is enabled. Returns a `403` {@link Response} to short-circuit, or
 * null to proceed.
 */
export function rejectDisallowedClientHost(request: Request): Response | null {
  return rejectDisallowedHost(
    request,
    readJobApiConfig(),
    "a console page request",
  );
}
