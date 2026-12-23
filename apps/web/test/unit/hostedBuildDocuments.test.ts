import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  declaredRoutes,
  matchesRoutePattern,
} from "../../hosted/declaredRoutes";
import hostedConfig from "../../vite.hosted.config";

import {
  requireHostedSignalingServer,
  requireValidDefaultRelay,
} from "../../vite.config";
import { routeDocumentFileName } from "../../hosted/routeDocuments";
import { serviceWorkerStringArray } from "../../hosted/serviceWorkerSource";

import { hostedBuildAvailable } from "./hostedBuildGate";

interface ManifestChunk {
  file: string;
  src?: string;
  imports?: Array<string>;
}

const appRoot = fileURLToPath(new URL("../..", import.meta.url));
const outDirectory = `${appRoot}dist/hosted/`;
const manifestPath = `${outDirectory}.vite/manifest.json`;

describe.skipIf(!hostedBuildAvailable())("the built route documents", () => {
  const readManifest = () =>
    JSON.parse(readFileSync(manifestPath, "utf8")) as Record<
      string,
      ManifestChunk
    >;

  function staticClosureFiles(
    manifest: Record<string, ManifestChunk>,
    keys: Array<string>,
  ): Set<string> {
    const files = new Set<string>();
    const seen = new Set<string>();
    const pending = [...keys];
    for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
      const chunk = manifest[key] as ManifestChunk | undefined;
      if (seen.has(key) || chunk === undefined) continue;
      seen.add(key);
      files.add(chunk.file);
      pending.push(...(chunk.imports ?? []));
    }
    return files;
  }

  test.each(serviceWorkerStringArray("SHELL_ROUTES"))(
    "%s links every chunk its route file statically imports",
    (route) => {
      const manifest = readManifest();
      const routeFiles = declaredRoutes()
        .filter((declared) => matchesRoutePattern(declared.path, route))
        .map((declared) => relative(appRoot, declared.file));
      const holdingKeys = Object.keys(manifest).filter((key) =>
        routeFiles.includes(manifest[key].src?.replace(/\?.*$/, "") ?? ""),
      );
      const entryKeys = Object.keys(manifest).filter(
        (key) => manifest[key].src === "hosted/index.html",
      );
      const document = readFileSync(
        `${outDirectory}${routeDocumentFileName(route)}`,
        "utf8",
      );
      const linked = new Set(
        [...document.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map(
          (match) => match[1],
        ),
      );

      expect(holdingKeys.length + entryKeys.length).toBeGreaterThan(0);
      const missing = [
        ...staticClosureFiles(manifest, [...holdingKeys, ...entryKeys]),
      ].filter((file) => !linked.has(file));
      expect(missing).toEqual([]);
    },
  );
});

describe("the hosted build's signaling and default relay controls", () => {
  afterEach(() => vi.unstubAllEnvs());

  const resolve = () =>
    (
      hostedConfig as (env: {
        mode: string;
        command: "build";
      }) => Record<string, unknown>
    )({ mode: "production", command: "build" });

  test.each(["", "   "])("refuses a build with the variable %j", (value) => {
    vi.stubEnv("VITE_SIGNALING_SERVER_URL", value);
    expect(resolve).toThrow(/VITE_SIGNALING_SERVER_URL/);
  });

  test("builds when the variable holds a value", () => {
    vi.stubEnv("VITE_SIGNALING_SERVER_URL", "wss://signaling.example.org/api/");
    expect(resolve()).toHaveProperty("build.outDir", "dist/hosted");
  });

  test("refuses a build whose default relay the page would refuse", () => {
    vi.stubEnv("VITE_SIGNALING_SERVER_URL", "wss://signaling.example.org/api/");
    vi.stubEnv("VITE_DEFAULT_RELAY_TURN_URL", undefined);
    vi.stubEnv("VITE_DEFAULT_RELAY_REGISTRAR_URL", undefined);
    vi.stubEnv("VITE_DEFAULT_RELAY_MODE", "bogus");
    expect(resolve).toThrow(/VITE_DEFAULT_RELAY_MODE must be opt-in or on/);
    vi.stubEnv(
      "VITE_DEFAULT_RELAY_TURN_URL",
      "turns:turn.example.org:443?transport=tcp",
    );
    vi.stubEnv("VITE_DEFAULT_RELAY_MODE", undefined);
    expect(resolve).toThrow(/VITE_DEFAULT_RELAY_REGISTRAR_URL is not set/);
  });
});

describe("the build's default relay control", () => {
  afterEach(() => vi.unstubAllEnvs());

  const check = () =>
    requireValidDefaultRelay({ command: "build", mode: "production" });

  test("builds with both variables set, or neither", () => {
    vi.stubEnv("VITE_DEFAULT_RELAY_TURN_URL", undefined);
    vi.stubEnv("VITE_DEFAULT_RELAY_REGISTRAR_URL", undefined);
    expect(check).not.toThrow();
    vi.stubEnv(
      "VITE_DEFAULT_RELAY_TURN_URL",
      "turns:turn.example.org:443?transport=tcp",
    );
    vi.stubEnv(
      "VITE_DEFAULT_RELAY_REGISTRAR_URL",
      "https://registrar.example.org",
    );
    expect(check).not.toThrow();
  });

  test("refuses a mode that is neither opt-in nor on", () => {
    vi.stubEnv("VITE_DEFAULT_RELAY_TURN_URL", undefined);
    vi.stubEnv("VITE_DEFAULT_RELAY_REGISTRAR_URL", undefined);
    vi.stubEnv("VITE_DEFAULT_RELAY_MODE", "off");
    expect(check).toThrow(/VITE_DEFAULT_RELAY_MODE must be opt-in or on/);
    vi.stubEnv("VITE_DEFAULT_RELAY_MODE", "on");
    expect(check).not.toThrow();
  });

  test("refuses a build with one set alone, naming the other", () => {
    vi.stubEnv(
      "VITE_DEFAULT_RELAY_TURN_URL",
      "turns:turn.example.org:443?transport=tcp",
    );
    vi.stubEnv("VITE_DEFAULT_RELAY_REGISTRAR_URL", undefined);
    expect(check).toThrow(/VITE_DEFAULT_RELAY_REGISTRAR_URL is not set/);
  });

  test("builds with a WebSocket relay beside the default relay, and refuses one alone or not a wss url", () => {
    vi.stubEnv(
      "VITE_DEFAULT_RELAY_WEBSOCKET_URL",
      "wss://wsrelay.example.org/relay",
    );
    vi.stubEnv("VITE_DEFAULT_RELAY_TURN_URL", undefined);
    vi.stubEnv("VITE_DEFAULT_RELAY_REGISTRAR_URL", undefined);
    expect(check).toThrow(
      /VITE_DEFAULT_RELAY_WEBSOCKET_URL is set without the default relay/,
    );
    vi.stubEnv(
      "VITE_DEFAULT_RELAY_TURN_URL",
      "turns:turn.example.org:443?transport=tcp",
    );
    vi.stubEnv(
      "VITE_DEFAULT_RELAY_REGISTRAR_URL",
      "https://registrar.example.org",
    );
    expect(check).not.toThrow();
    vi.stubEnv(
      "VITE_DEFAULT_RELAY_WEBSOCKET_URL",
      "ws://wsrelay.example.org/relay",
    );
    expect(check).toThrow(
      /VITE_DEFAULT_RELAY_WEBSOCKET_URL must be one wss:\/\/ url/,
    );
  });
});

describe("the Start build's signaling control", () => {
  afterEach(() => vi.unstubAllEnvs());

  const check = (command: "build" | "serve") => () =>
    requireHostedSignalingServer({ command, mode: "production" });

  test.each([undefined, "hosted"])(
    "refuses a build for the profile %j without the variable",
    (profile) => {
      vi.stubEnv("VITE_DEPLOYMENT_PROFILE", profile);
      vi.stubEnv("VITE_SIGNALING_SERVER_URL", undefined);
      expect(check("build")).toThrow(/VITE_SIGNALING_SERVER_URL/);
    },
  );

  test("leaves the console build to its own origin", () => {
    vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
    vi.stubEnv("VITE_SIGNALING_SERVER_URL", undefined);
    expect(check("build")).not.toThrow();
  });

  test("leaves the dev server to its own origin", () => {
    vi.stubEnv("VITE_DEPLOYMENT_PROFILE", undefined);
    vi.stubEnv("VITE_SIGNALING_SERVER_URL", undefined);
    expect(check("serve")).not.toThrow();
  });
});
