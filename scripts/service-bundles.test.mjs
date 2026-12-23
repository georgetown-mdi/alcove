import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { rollup } from "rollup";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { PACKAGE_LIST_PREFIX } from "./lib/bundleNotices.mjs";
import { serviceBundle } from "./lib/serviceBundle.mjs";
import { SERVICES } from "./lib/relayHostTree.mjs";
import { buildService } from "./pack-relay-host.mjs";

// What each service that ships as one file holds and loads. Each listens on the
// internet, so the packages in its file are the packages an advisory can force
// a redeploy of it over. The files are built here from their own configs and
// packages/core/dist, so this reads what ships; the eslint bans (eslint.config.mjs) are what a
// contributor meets first.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const BROKER = "packages/peerjs-broker";
const WEBSOCKET_RELAY = "packages/websocket-relay";
const SFTP_RELAY = "packages/sftp-relay";
const BROKER_ENTRY = "@alcove/core/untrusted-text";
const RELAY_ENTRY = "@alcove/core/websocket-relay";

// ws asks for these two optional addons inside a try/catch and goes on without
// them. An ES module has no `require`, so neither is ever loaded.
const WS_OPTIONAL_ADDONS = ["bufferutil", "utf-8-validate"];

/** Every module a built JavaScript file names, `require` calls included. */
const specifiers = (code) => [
  ...new Set(
    ts
      .preProcessFile(code, true, true)
      .importedFiles.map(({ fileName }) => fileName),
  ),
];

const NODE_MODULES = new Set(
  process
    .getBuiltinModule("node:module")
    .builtinModules.flatMap((name) =>
      name.startsWith("node:") ? [name] : [name, `node:${name}`],
    ),
);

/**
 * Builds `source` with a service's config, as though it were the standalone
 * runner of `workspace`.
 */
async function buildAsService(workspace, source) {
  const probe = join(repoRoot, workspace, "src/reachProbe.ts");
  const config = serviceBundle("probe.mjs");
  const bundle = await rollup({
    ...config,
    input: probe,
    onwarn: () => {},
    plugins: [
      {
        name: "reach-probe",
        resolveId: (id) => (id === probe ? id : null),
        load: (id) => (id === probe ? source : null),
      },
      ...config.plugins,
    ],
  });
  try {
    const { output } = await bundle.generate(config.output);
    return output[0].code;
  } finally {
    await bundle.close();
  }
}

describe("a service's file", { timeout: 60_000 }, () => {
  it.each([...Object.keys(SERVICES), SFTP_RELAY])(
    "built from %s loads Node's own modules alone and holds no package but ws",
    async (workspace) => {
      const code = await buildService(workspace);
      const named = specifiers(code);
      expect(named.length).toBeGreaterThan(5);
      expect(
        named
          .filter((name) => !NODE_MODULES.has(name))
          .sort((a, b) => a.localeCompare(b)),
      ).toEqual(WS_OPTIONAL_ADDONS);
      // createRequire would give the two calls above a `require` that works.
      expect(named).not.toContain("module");
      expect(named).not.toContain("node:module");
      const list = code
        .split("\n")
        .find((line) => line.trim().startsWith(PACKAGE_LIST_PREFIX.trim()));
      expect(JSON.parse(list.slice(list.indexOf("[")))).toEqual(["ws"]);
    },
  );

  it.each([
    [BROKER, BROKER_ENTRY],
    [WEBSOCKET_RELAY, RELAY_ENTRY],
    [WEBSOCKET_RELAY, BROKER_ENTRY],
    [SFTP_RELAY, RELAY_ENTRY],
  ])(
    "in %s may use every name %s exports without holding a package",
    async (workspace, entry) => {
      const code = await buildAsService(workspace, `export * from "${entry}";`);
      expect(
        specifiers(code).filter((name) => !NODE_MODULES.has(name)),
      ).toEqual([]);
      expect(code).toContain("parseBoundedJson");
      expect(code).not.toContain(PACKAGE_LIST_PREFIX.trim());
    },
  );

  it("is refused when it reaches the package root of @alcove/core", async () => {
    await expect(
      buildAsService(BROKER, 'export * from "@alcove/core";'),
    ).rejects.toThrow(/^\[plugin refuse-other-packages\] .* holds .*\bzod\b/);
  });

  it("is refused when it imports what the build cannot resolve", async () => {
    await expect(
      buildAsService(BROKER, 'import "not-installed-here";'),
    ).rejects.toThrow(
      "imports not-installed-here, which is not one of Node's own modules",
    );
  });
});

describe("the eslint ban on core's package root", { timeout: 60_000 }, () => {
  const eslint = new ESLint({
    cwd: repoRoot,
    overrideConfigFile: join(repoRoot, "eslint.config.mjs"),
  });

  /** The messages of the import ban for a service source importing `entry`. */
  async function restrictedImports(workspace, entry) {
    const [result] = await eslint.lintText(
      `import { parseBoundedJson } from "${entry}";\nexport const parse = parseBoundedJson;\n`,
      { filePath: join(repoRoot, workspace, "src/reachFixture.ts") },
    );
    return result.messages
      .filter(({ ruleId }) => ruleId === "no-restricted-imports")
      .map(({ message }) => message);
  }

  it.each([
    [BROKER, "@alcove/core", BROKER_ENTRY],
    [WEBSOCKET_RELAY, "@alcove/core", RELAY_ENTRY],
    [WEBSOCKET_RELAY, BROKER_ENTRY, RELAY_ENTRY],
  ])("refuses in %s an import of %s, naming %s", async (workspace, ...ids) => {
    const [entry, allowed] = ids;
    const messages = await restrictedImports(workspace, entry);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(allowed);
  });

  it.each([
    [BROKER, BROKER_ENTRY],
    [WEBSOCKET_RELAY, RELAY_ENTRY],
  ])("admits in %s an import of %s", async (workspace, entry) => {
    expect(await restrictedImports(workspace, entry)).toEqual([]);
  });
});
