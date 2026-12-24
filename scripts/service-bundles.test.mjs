import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { rollup } from "rollup";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  BROKER_LIBRARY_MODULES,
  RELAY_LIBRARY_MODULES,
} from "../eslint.boundaries.mjs";
import { PACKAGE_LIST_PREFIX } from "./lib/bundleNotices.mjs";
import { serviceBundle } from "./lib/serviceBundle.mjs";
import { SERVICES } from "./lib/relayHostTree.mjs";
import { buildService } from "./pack-relay-host.mjs";

// What each service that ships as one file holds and loads. Each listens on the
// internet, so the packages in its file are the packages an advisory can force
// a redeploy of it over. The files are built here from their own configs, so
// this reads what ships; the eslint bans (eslint.config.mjs) are what a
// contributor meets first.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const BROKER = "packages/peerjs-broker";
const WEBSOCKET_RELAY = "packages/websocket-relay";
const SFTP_RELAY = "packages/sftp-relay";

const coreModule = (name) => `@alcove/core/${name}`;
/** A module both lists leave out, since zod is behind it. */
const REACHES_ZOD = coreModule("config/exchangeSpec");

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

  // websocket-service runs in the relays too, under the broker's list.
  const RELAY_REACH = [...RELAY_LIBRARY_MODULES, ...BROKER_LIBRARY_MODULES];
  it.each([
    [BROKER, BROKER_LIBRARY_MODULES],
    [WEBSOCKET_RELAY, RELAY_REACH],
    [SFTP_RELAY, RELAY_REACH],
  ])(
    "in %s may use every library module its lint rule admits without holding a package",
    async (workspace, modules) => {
      const code = await buildAsService(
        workspace,
        modules
          .map((name, i) => `export * as m${i} from "${name}";`)
          .join("\n"),
      );
      expect(
        specifiers(code).filter((name) => !NODE_MODULES.has(name)),
      ).toEqual([]);
      expect(code).toContain("parseBoundedJson");
      expect(code).not.toContain(PACKAGE_LIST_PREFIX.trim());
    },
  );

  it("is refused when it reaches a core module that holds a package", async () => {
    await expect(
      buildAsService(BROKER, `export * from "${REACHES_ZOD}";`),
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

describe(
  "the eslint ban on the libraries' other modules",
  { timeout: 60_000 },
  () => {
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
      [BROKER, "@alcove/core", "BROKER_LIBRARY_MODULES"],
      [BROKER, "@alcove/errors/errors", "BROKER_LIBRARY_MODULES"],
      [BROKER, REACHES_ZOD, "BROKER_LIBRARY_MODULES"],
      [
        BROKER,
        "@alcove/untrusted-text/boundedJsonBody",
        "BROKER_LIBRARY_MODULES",
      ],
      [
        BROKER,
        "@alcove/relay-protocol/websocketRelayProof",
        "BROKER_LIBRARY_MODULES",
      ],
      [WEBSOCKET_RELAY, "@alcove/core", "RELAY_LIBRARY_MODULES"],
      [WEBSOCKET_RELAY, REACHES_ZOD, "RELAY_LIBRARY_MODULES"],
      [
        WEBSOCKET_RELAY,
        "@alcove/untrusted-text/sanitizeForDisplay",
        "RELAY_LIBRARY_MODULES",
      ],
      [SFTP_RELAY, REACHES_ZOD, "RELAY_LIBRARY_MODULES"],
    ])(
      "refuses in %s an import of %s, naming %s",
      async (workspace, ...ids) => {
        const [entry, list] = ids;
        const messages = await restrictedImports(workspace, entry);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain(list);
      },
    );

    it.each([
      [BROKER, BROKER_LIBRARY_MODULES],
      ["packages/websocket-service", BROKER_LIBRARY_MODULES],
      [WEBSOCKET_RELAY, RELAY_LIBRARY_MODULES],
      [SFTP_RELAY, RELAY_LIBRARY_MODULES],
    ])("admits in %s an import of each of %s", async (workspace, modules) => {
      for (const name of modules)
        expect(await restrictedImports(workspace, name)).toEqual([]);
    });
  },
);
