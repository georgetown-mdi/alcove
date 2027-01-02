import { dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  CSP_REPORT_PATH,
  DEFAULT_CACHE_CONTROL,
  NOT_FOUND_CACHE_CONTROL,
  REQUEST_HEADERS_LIMIT,
  resolveStaticFile,
  startStaticHost,
} from "../staticHost/server";
import { headersForPath, parseHeadersFile } from "../staticHost/headersFile";
import { HASHED_ASSET_CACHE_CONTROL } from "../../hosted/headersFile";

import type { StaticHost } from "../staticHost/server";

let root = "";
let host: StaticHost | undefined;

function write(path: string, content: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "alcove-static-host-"));
});

afterEach(async () => {
  await host?.close();
  host = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function get(
  path: string,
  status = 200,
): Promise<{ body: string; headers: Headers }> {
  if (host === undefined) throw new Error("static host not started");
  const response = await fetch(`${host.origin}${path}`);
  expect(response.status, `status of ${path}`).toBe(status);
  return { body: await response.text(), headers: response.headers };
}

describe("the static host's file resolution", () => {
  beforeEach(async () => {
    write("index.html", "root");
    write("accept.html", "accept");
    write("saved.html", "saved");
    write("saved/_.html", "saved-item");
    write("assets/app-AAAA1111.js", "code");
    write("assets/404.html", "no such file");
    write(
      "_headers",
      `/*\n  X-Test: on\n/assets/*\n  Cache-Control: ${HASHED_ASSET_CACHE_CONTROL}\n`,
    );
    host = await startStaticHost(root);
  });

  test.each([
    ["/", "root"],
    ["/accept", "accept"],
    ["/saved", "saved"],
    ["/saved/_", "saved-item"],
    ["/assets/app-AAAA1111.js", "code"],
    ["/saved/an-id", "root"],
    ["/assets", "root"],
    ["/assetsx", "root"],
    ["/assets/../deeper", "root"],
    ["/not-a-route/deeper", "root"],
    ["/_headers", "root"],
    ["//_headers", "root"],
    ["/./_headers", "root"],
  ])("answers %s with %s", async (path, expected) => {
    expect((await get(path)).body).toBe(expected);
  });

  test.each([
    "/assets/missing-BBBB2222.js",
    "/assets/deeper/missing-BBBB2222.js",
    "/assets/missing",
    "/assets/",
  ])(
    "answers %s with the 404.html above it, which no cache keeps",
    async (path) => {
      const { body, headers } = await get(path, 404);
      expect(body).toBe("no such file");
      expect(headers.get("cache-control")).toBe(NOT_FOUND_CACHE_CONTROL);
      expect(headers.get("x-test")).toBe("on");
    },
  );

  test("never resolves a path outside the output", () => {
    for (const path of ["/../outside", "/%2e%2e%2foutside", "/%E0%A4%A"])
      expect(resolveStaticFile(root, path)).toEqual({
        file: join(root, "index.html"),
        status: 200,
      });
  });

  test("states the served file's type, not the requested path's", async () => {
    const asset = await get("/assets/app-AAAA1111.js");
    expect(asset.headers.get("content-type")).toBe("application/javascript");
    const fallback = await get("/assets/missing-BBBB2222.js", 404);
    expect(fallback.headers.get("content-type")).toMatch(/^text\/html/);
  });

  test("sends a missing asset the root document with the immutable cache when no 404.html is above it", async () => {
    rmSync(join(root, "assets/404.html"));
    const { body, headers } = await get("/assets/missing-BBBB2222.js");
    expect(body).toBe("root");
    expect(headers.get("content-type")).toMatch(/^text\/html/);
    expect(headers.get("cache-control")).toBe(HASHED_ASSET_CACHE_CONTROL);
  });

  test("answers 304 to a request naming a file's current ETag", async () => {
    const path = "/assets/app-AAAA1111.js";
    const etag = (await get(path)).headers.get("etag")!;
    const asked = () =>
      fetch(`${host!.origin}${path}`, { headers: { "If-None-Match": etag } });

    const unchanged = await asked();
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");

    write("assets/app-AAAA1111.js", "other code");
    const changed = await asked();
    expect(changed.status).toBe(200);
    expect(await changed.text()).toBe("other code");
  });

  test("sends no ETag on a document", async () => {
    expect((await get("/")).headers.get("etag")).toBeNull();
    const missing = await get("/assets/missing-BBBB2222.js", 404);
    expect(missing.headers.get("etag")).toBeNull();
  });

  test("applies _headers by request path over the default cache", async () => {
    const { headers } = await get("/saved/an-id");
    expect(headers.get("x-test")).toBe("on");
    expect(headers.get("cache-control")).toBe(DEFAULT_CACHE_CONTROL);
  });
});

describe("the static host's policy violation reports", () => {
  const policy = "script-src 'self'";

  beforeEach(() => {
    write("index.html", "root");
    write("_headers", `/*\n  Content-Security-Policy: ${policy}\n`);
  });

  test("adds the report endpoint to the policy and keeps what is posted", async () => {
    host = await startStaticHost(root, { collectCspReports: true });
    expect((await get("/")).headers.get("content-security-policy")).toBe(
      `${policy}; report-uri ${CSP_REPORT_PATH}`,
    );
    const posted = await fetch(`${host.origin}${CSP_REPORT_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/csp-report" },
      body: '{"csp-report":{}}',
    });
    expect(posted.status).toBe(204);
    expect(host.cspReports).toEqual(['{"csp-report":{}}']);
  });

  test("sends the policy unchanged and takes no report without the option", async () => {
    host = await startStaticHost(root);
    expect((await get("/")).headers.get("content-security-policy")).toBe(
      policy,
    );
    const posted = await fetch(`${host.origin}${CSP_REPORT_PATH}`, {
      method: "POST",
      body: "{}",
    });
    expect(posted.status).toBe(405);
    expect(host.cspReports).toEqual([]);
  });
});

test("answers a path whose replacement is null as one with no file", async () => {
  write("index.html", "root");
  write("assets/app-AAAA1111.js", "code");
  write("assets/404.html", "no such file");
  const path = "/assets/app-AAAA1111.js";
  const files = new Map<string, null>([[path, null]]);
  host = await startStaticHost(root, { files });
  expect((await get(path, 404)).body).toBe("no such file");
  files.clear();
  expect((await get(path)).body).toBe("code");
});

test("serves the _headers file headersFile returns at each request", async () => {
  write("index.html", "root");
  write("_headers", "/*\n  X-Test: built\n");
  let headers = "/*\n  X-Test: first\n";
  host = await startStaticHost(root, { headersFile: () => headers });
  expect((await get("/")).headers.get("x-test")).toBe("first");
  headers = "/*\n  X-Test: second\n";
  expect((await get("/")).headers.get("x-test")).toBe("second");
});

test("serves the output directory returns at each request", async () => {
  write("index.html", "root");
  write("next/index.html", "next root");
  let directory = root;
  host = await startStaticHost(root, { directory: () => directory });
  expect((await get("/")).body).toBe("root");
  directory = join(root, "next");
  expect((await get("/")).body).toBe("next root");
});

test("refuses a request with headers over the limit, as it is told to", async () => {
  write("index.html", "root");
  const refused: Array<string> = [];
  let refusal: "close" | "431" = "close";
  host = await startStaticHost(root, {
    oversizedRequests: {
      refusal: () => refusal,
      onRefused: (pathname) => refused.push(pathname),
    },
  });
  const send = (path: string, bytes: number) =>
    fetch(`${host!.origin}${path}`, { headers: { Cookie: "x".repeat(bytes) } });

  expect((await send("/within", REQUEST_HEADERS_LIMIT - 1024)).status).toBe(
    200,
  );
  await expect(send("/closed", REQUEST_HEADERS_LIMIT)).rejects.toThrow();
  refusal = "431";
  expect((await send("/answered", REQUEST_HEADERS_LIMIT)).status).toBe(431);
  expect(new Set(refused)).toEqual(new Set(["/closed", "/answered"]));
});

describe("the static host's refusals", () => {
  test.each(["_redirects", "404.html"])(
    "refuses an output holding %s",
    async (name) => {
      write("index.html", "root");
      write(name, "");
      await expect(startStaticHost(root)).rejects.toThrow(name);
    },
  );

  test("refuses an output with no index.html", async () => {
    write("accept.html", "accept");
    await expect(startStaticHost(root)).rejects.toThrow(/no index\.html/);
  });
});

describe("parseHeadersFile", () => {
  test("reads rules, comments and blank lines", () => {
    const rules = parseHeadersFile(
      "# security\n/*\n  A: one\n\n/assets/*\n  B: two: three\n",
    );
    expect(rules).toEqual([
      { pattern: "/*", headers: [["A", "one"]] },
      { pattern: "/assets/*", headers: [["B", "two: three"]] },
    ]);
    expect(Object.fromEntries(headersForPath(rules, "/assets/x.js"))).toEqual({
      A: "one",
      B: "two: three",
    });
    expect(Object.fromEntries(headersForPath(rules, "/assetsx"))).toEqual({
      A: "one",
    });
  });

  test.each([
    ["a placeholder", "/saved/:id\n  A: one\n"],
    ["an absolute URL", "https://example.org/*\n  A: one\n"],
    ["a header removal", "/*\n  ! A\n"],
    ["a header before any pattern", "  A: one\n"],
    ["a pattern with no header", "/*\n"],
    ["a line with no name", "/*\n  : one\n"],
  ])("refuses %s", (_name, source) => {
    expect(() => parseHeadersFile(source)).toThrow();
  });

  test("refuses one header set by two matching rules", () => {
    const rules = parseHeadersFile("/*\n  A: one\n/assets/*\n  a: two\n");
    expect(() => headersForPath(rules, "/assets/x.js")).toThrow(/both set/);
    expect(Object.fromEntries(headersForPath(rules, "/"))).toEqual({
      A: "one",
    });
  });
});
