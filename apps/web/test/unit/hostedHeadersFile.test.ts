import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "vitest";

import { securityResponseHeaders } from "@alcove/page-serving/securityHeaders";

import {
  HASHED_ASSET_CACHE_CONTROL,
  hostedHeadersFileSource,
} from "../../hosted/headersFile";
import { headersForPath, parseHeadersFile } from "../staticHost/headersFile";
import { EMERGENCY_WORKER_FILES } from "../../hosted/deployedServiceWorker";

import { hostedBuildAvailable } from "./hostedBuildGate";

const appRoot = fileURLToPath(new URL("../..", import.meta.url));
const builtHeadersFile = `${appRoot}dist/hosted/_headers`;

// The static host sends the security headers from `_headers`, so the file must
// state exactly what securityResponseHeaders does.
describe("the hosted _headers file", () => {
  const rules = parseHeadersFile(hostedHeadersFileSource([]));

  test.each(["/", "/accept", "/saved/an-id", "/serviceWorker.js"])(
    "sets exactly the security headers on %s",
    (path) => {
      expect(Object.fromEntries(headersForPath(rules, path))).toEqual(
        securityResponseHeaders,
      );
    },
  );

  test("adds an immutable cache to the hashed assets", () => {
    expect(
      Object.fromEntries(headersForPath(rules, "/assets/index-AAAA1111.js")),
    ).toEqual({
      ...securityResponseHeaders,
      "Cache-Control": HASHED_ASSET_CACHE_CONTROL,
    });
  });

  test.each([{ deployed: ["serviceWorker.js"] }, { deployed: ["saved/w.js"] }])(
    "asks every path to clear the HTTP cache and cookies alone while $deployed is the emergency worker",
    ({ deployed }) => {
      const emergency = parseHeadersFile(hostedHeadersFileSource(deployed));
      for (const path of [
        "/",
        "/saved/an-id",
        "/serviceWorker.js",
        "/assets/index-AAAA1111.js",
      ])
        expect(Object.fromEntries(headersForPath(emergency, path))).toEqual({
          ...Object.fromEntries(headersForPath(rules, path)),
          // "storage", which "*" includes, would delete saved exchanges.
          "Clear-Site-Data": '"cache", "cookies"',
        });
    },
  );

  test("is not a public/ file, which the console would serve", () => {
    expect(existsSync(`${appRoot}public/_headers`)).toBe(false);
  });

  test.skipIf(!hostedBuildAvailable())("is what the hosted build wrote", () => {
    expect(readFileSync(builtHeadersFile, "utf8")).toBe(
      hostedHeadersFileSource(EMERGENCY_WORKER_FILES),
    );
  });
});
