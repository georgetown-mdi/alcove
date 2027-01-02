import { dirname, extname, join, resolve, sep } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";

import { headersForPath, parseHeadersFile } from "./headersFile";

import type { AddressInfo } from "node:net";
import type { HeaderRule } from "./headersFile";

// A static file server emulating the part of Cloudflare Pages the hosted build
// relies on. What it emulates, and which of that was measured on Pages:
// docs/notes/hosted-static-build.md, Static-host harness.

/** Files whose presence at the root of the output makes Pages rewrite or
 * replace every unmatched path. */
export const CATCH_ALL_FILES = ["_redirects", "404.html"];

/** The document Pages answers a missing path with, status 404, when one is in
 * the nearest directory above that path. */
const NOT_FOUND_DOCUMENT = "404.html";

/** Host configuration files in the output, which Pages reads and never serves
 * as a file. */
const CONFIGURATION_FILES = ["_headers"];

function isConfigurationFile(root: string, target: string): boolean {
  return CONFIGURATION_FILES.some((name) => target === join(root, name));
}

/** The Cache-Control the Pages emulator sends on a file no `_headers` rule
 * gives one. The deployed site sends another on some files:
 * docs/notes/hosted-static-build.md, The host configuration file. */
export const DEFAULT_CACHE_CONTROL = "public, max-age=0, must-revalidate";

/** The Cache-Control Pages sends with a 404, in place of any `_headers` rule
 * for the path. */
export const NOT_FOUND_CACHE_CONTROL = "no-store";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".xml": "application/xml",
};

/** Where a host started with `collectCspReports` takes the browser's
 * Content-Security-Policy violation reports. */
export const CSP_REPORT_PATH = "/__csp-report";

/** How {@link startStaticHost} serves beyond what Pages does. */
export interface StaticHostOptions {
  /** Add `report-uri` {@link CSP_REPORT_PATH} to every
   * `Content-Security-Policy` the host sends, and keep each report posted
   * there in {@link StaticHost.cspReports}. The policy's other directives are
   * sent unchanged. */
  readonly collectCspReports?: boolean;
  /** What is served at a path in place of the output's file there, read on each
   * request, so a test can redeploy by changing the map. `null` answers as if
   * the output had no file there. */
  readonly files?: ReadonlyMap<string, string | ServedFile | null>;
  /** The `_headers` file in force in place of the output's, read on each
   * request, so a test can redeploy by returning another. */
  readonly headersFile?: () => string;
  /** The output served in place of the one the host was started with, read on
   * each request, so a test can redeploy by returning another. Its `_headers`
   * is not read: pass `headersFile` beside it. */
  readonly directory?: () => string;
  /** Called with the path of each request the host answers with a file. */
  readonly onRequest?: (pathname: string) => void;
  /** Refuse a request whose headers are larger than the edge takes. */
  readonly oversizedRequests?: OversizedRequests;
}

/** The largest request headers, in bytes, a host with `oversizedRequests`
 * answers: Cloudflare's documented limit. */
export const REQUEST_HEADERS_LIMIT = 128 * 1024;

/** What a host does with a request over {@link REQUEST_HEADERS_LIMIT}. */
export interface OversizedRequests {
  /** `close` ends the connection with no answer, as the deployed edge does;
   * `431` answers with that status. Read on each request. */
  readonly refusal: () => "close" | "431";
  /** Called with the path of each request refused. */
  readonly onRefused: (pathname: string) => void;
}

/** A served text with headers of its own, over those the host would send. */
export interface ServedFile {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** A running static host. */
export interface StaticHost {
  /** `http://127.0.0.1:<port>`, with no trailing slash. */
  readonly origin: string;
  /** The violation reports posted to {@link CSP_REPORT_PATH}, each as the
   * text the browser sent; always empty without `collectCspReports`. */
  readonly cspReports: ReadonlyArray<string>;
  readonly close: () => Promise<void>;
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/** The output file a request is answered with, and the status sent. */
export interface StaticAnswer {
  readonly file: string;
  readonly status: 200 | 404;
}

/** `pathname` decoded and the path under `root` it names, or `undefined` when
 * it does not decode or names a path outside `root`. */
function targetIn(
  root: string,
  pathname: string,
): { decoded: string; target: string } | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  const target = resolve(root, `.${decoded}`);
  return target === root || target.startsWith(`${root}${sep}`)
    ? { decoded, target }
    : undefined;
}

/** What answers `pathname` when no file does: the {@link NOT_FOUND_DOCUMENT} of
 * the nearest directory above it that has one, else the root document. */
function resolveMissingFile(root: string, pathname: string): StaticAnswer {
  const named = targetIn(root, pathname);
  if (named !== undefined) {
    let directory = named.decoded.endsWith("/")
      ? named.target
      : dirname(named.target);
    for (
      ;
      directory.startsWith(`${root}${sep}`);
      directory = dirname(directory)
    ) {
      const file = join(directory, NOT_FOUND_DOCUMENT);
      if (isFile(file)) return { file, status: 404 };
    }
  }
  return { file: join(root, "index.html"), status: 200 };
}

/** The answer to `pathname`: the file it names, else the `.html` file an
 * extensionless path names, else {@link resolveMissingFile}'s. Never a path
 * outside `root`. */
export function resolveStaticFile(
  root: string,
  pathname: string,
): StaticAnswer {
  const named = targetIn(root, pathname);
  if (named === undefined) return resolveMissingFile(root, pathname);
  const { decoded, target } = named;
  if (decoded.endsWith("/")) {
    const index = join(target, "index.html");
    if (isFile(index)) return { file: index, status: 200 };
  } else {
    if (isFile(target) && !isConfigurationFile(root, target))
      return { file: target, status: 200 };
    if (extname(decoded) === "" && isFile(`${target}.html`))
      return { file: `${target}.html`, status: 200 };
  }
  return resolveMissingFile(root, pathname);
}

/**
 * Serves `outputDirectory` on a free loopback port. Rejects when the directory
 * has no `index.html`, holds a file in {@link CATCH_ALL_FILES} at its root, or
 * has a `_headers` outside the subset `headersFile.ts` reads.
 */
export async function startStaticHost(
  outputDirectory: string,
  options: StaticHostOptions = {},
): Promise<StaticHost> {
  const startedWith = resolve(outputDirectory);
  if (!isFile(join(startedWith, "index.html")))
    throw new Error(`${startedWith} has no index.html to serve`);
  const catchAll = CATCH_ALL_FILES.filter((name) =>
    existsSync(join(startedWith, name)),
  );
  if (catchAll.length > 0)
    throw new Error(
      `${startedWith} holds ${catchAll.join(" and ")}, which make Cloudflare Pages ` +
        "rewrite unmatched paths instead of serving index.html",
    );
  const headersPath = join(startedWith, "_headers");
  const rules: Array<HeaderRule> = existsSync(headersPath)
    ? parseHeadersFile(readFileSync(headersPath, "utf8"))
    : [];

  const cspReports: Array<string> = [];
  const collectCspReports = options.collectCspReports === true;

  const { oversizedRequests } = options;
  // Node's own limit, 16 KiB, would otherwise answer first.
  const serverOptions =
    oversizedRequests === undefined ? {} : { maxHeaderSize: 4 * 1024 * 1024 };
  const server = createServer(serverOptions, (request, response) => {
    const root =
      options.directory === undefined
        ? startedWith
        : resolve(options.directory());
    const pathname = new URL(request.url ?? "/", "http://static.invalid")
      .pathname;
    if (
      oversizedRequests !== undefined &&
      request.rawHeaders.join("").length > REQUEST_HEADERS_LIMIT
    ) {
      oversizedRequests.onRefused(pathname);
      if (oversizedRequests.refusal() === "close") request.socket.destroy();
      else response.writeHead(431, { Connection: "close" }).end();
      return;
    }
    if (
      collectCspReports &&
      request.method === "POST" &&
      pathname === CSP_REPORT_PATH
    ) {
      const chunks: Array<Buffer> = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        cspReports.push(Buffer.concat(chunks).toString("utf8"));
        response.writeHead(204).end();
      });
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    let headers: Map<string, string>;
    try {
      headers = headersForPath(
        options.headersFile === undefined
          ? rules
          : parseHeadersFile(options.headersFile()),
        pathname,
      );
    } catch (error) {
      response
        .writeHead(500, { "Content-Type": "text/plain; charset=utf-8" })
        .end(error instanceof Error ? error.message : String(error));
      return;
    }
    options.onRequest?.(pathname);
    const served = options.files?.get(pathname);
    const replacement =
      typeof served === "object" && served !== null ? served.body : served;
    const { file, status }: StaticAnswer =
      typeof replacement === "string"
        ? { file: pathname, status: 200 }
        : replacement === null
          ? resolveMissingFile(root, pathname)
          : resolveStaticFile(root, pathname);
    const body =
      typeof replacement === "string"
        ? Buffer.from(replacement, "utf8")
        : readFileSync(file);
    response.setHeader(
      "Content-Type",
      CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
    );
    response.setHeader("Content-Length", body.length);
    response.setHeader("Cache-Control", DEFAULT_CACHE_CONTROL);
    for (const [name, value] of headers)
      response.setHeader(
        name,
        collectCspReports && name.toLowerCase() === "content-security-policy"
          ? `${value}; report-uri ${CSP_REPORT_PATH}`
          : value,
      );
    if (status === 404)
      response.setHeader("Cache-Control", NOT_FOUND_CACHE_CONTROL);
    if (typeof served === "object" && served !== null)
      for (const [name, value] of Object.entries(served.headers))
        response.setHeader(name, value);
    // As Pages does, no ETag on a document, the fallback one included.
    if (!String(response.getHeader("Content-Type")).startsWith("text/html")) {
      const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
      response.setHeader("ETag", etag);
      if (request.headers["if-none-match"] === etag) {
        response.removeHeader("Content-Length");
        response.writeHead(304).end();
        return;
      }
    }
    response.writeHead(status);
    response.end(request.method === "HEAD" ? undefined : body);
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    cspReports,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections();
        server.close(() => resolveClose());
      }),
  };
}
