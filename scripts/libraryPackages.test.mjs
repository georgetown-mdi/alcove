// Holds the library rules to a package nobody has listed: every guard that
// takes its folders from lib/libraryPackages.mjs reads a made-up library, the
// workflow path filters match one, and CI runs the tests of each real one.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resolveTsconfig } from "./check-config-integrity.mjs";
import { compileFilter } from "./check-deploy-trigger-graph.mjs";
import { ALL_LIBRARIES_TSCONFIG } from "./lib/checkCaches.mjs";
import {
  NON_LIBRARY_PACKAGES,
  libraryPackageDirs,
  packageManifest,
} from "./lib/libraryPackages.mjs";
import { WORKFLOW_DIR, pathScope, workflowDocument } from "./lib/workflows.mjs";
import { PARTS } from "./test-libraries.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MADE_UP = "packages/made-up-library";
const MADE_UP_NAME = "@alcove/made-up-library";

// Run inside the copied tree, so each module imported derives that tree as its
// root and reads the made-up package there.
const PROBE = `
import { ESLint } from "eslint";

import { GUARDED_TSCONFIGS, GUARDED_VITEST_CONFIGS } from "./scripts/check-config-integrity.mjs";
import { readFile, violationsOf } from "./scripts/check-crypto-claims.mjs";
import { LABEL_SOURCE_DIRS } from "./scripts/check-guide-labels.mjs";
import { GUARDED_TREES } from "./scripts/check-internal-fault-throws.mjs";
import { TYPECHECK_PROJECTS } from "./scripts/lib/checkCaches.mjs";
import { libraryPackageDirs } from "./scripts/lib/libraryPackages.mjs";
import { SCANNED_ROOTS } from "./scripts/lib/shippedSources.mjs";
import { AUDIT_ARGS } from "./scripts/npm-audit-retry.mjs";
import { PARTS } from "./scripts/test-libraries.mjs";

const eslint = new ESLint({ cwd: import.meta.dirname });
const rules = async (file) => (await eslint.calculateConfigForFile(file)).rules;
const loading = (specifier) =>
  violationsOf(
    new Map([
      ["${MADE_UP}/src/probe.ts", readFile("probe.ts", \`import "\${specifier}";\`)],
    ]),
    { libraryModules: [], nodeCryptoUses: [], encryptingModules: [] },
  );

console.log(
  JSON.stringify({
    libraries: libraryPackageDirs(),
    libraryRules: await rules("packages/exchange/src/probe.ts"),
    madeUpRules: await rules("${MADE_UP}/src/probe.ts"),
    internalFault: GUARDED_TREES,
    scanned: SCANNED_ROOTS,
    guideLabels: LABEL_SOURCE_DIRS,
    tsconfigs: GUARDED_TSCONFIGS,
    vitestConfigs: GUARDED_VITEST_CONFIGS,
    audit: AUDIT_ARGS,
    tested: PARTS.packages.dirs,
    typecheck: TYPECHECK_PROJECTS,
    cryptoLoad: loading("node:crypto"),
    libraryLoad: loading("@alcove/exchange"),
    serviceLoad: loading("@alcove/peerjs-broker"),
  }),
);
`;

let tree;
let probe;

function write(path, content) {
  mkdirSync(dirname(join(tree, path)), { recursive: true });
  writeFileSync(join(tree, path), content);
}

beforeAll(() => {
  tree = realpathSync(mkdtempSync(join(tmpdir(), "library-packages-")));
  for (const path of [
    "scripts",
    "eslint.config.mjs",
    "eslint.boundaries.mjs",
    "eslint.declared-imports.mjs",
    "eslint.outside-paths.mjs",
    "eslint.relative-imports.mjs",
    "apps/web/eslint.config.js",
    "apps/web/package.json",
    "apps/web/eslint-rules",
    "apps/console/package.json",
    "apps/web/src/styles",
    "package.json",
    "tsconfig.all-libraries.json",
    "tsconfig.library.json",
    "tsconfig.base.json",
    "packages/exchange/package.json",
  ]) {
    cpSync(join(ROOT, path), join(tree, path), { recursive: true });
  }
  for (const path of ["node_modules", "apps/web/node_modules"]) {
    symlinkSync(join(ROOT, path), join(tree, path), "junction");
  }
  write("packages/exchange/src/probe.ts", "export {};\n");
  write(`${MADE_UP}/package.json`, JSON.stringify({ name: MADE_UP_NAME }));
  write(`${MADE_UP}/src/probe.ts`, "export {};\n");
  for (const name of NON_LIBRARY_PACKAGES) {
    write(`packages/${name}/package.json`, "{}");
    write(`packages/${name}/src/probe.ts`, "export {};\n");
  }
  write("probe.mjs", PROBE);
  probe = JSON.parse(
    execFileSync(process.execPath, ["probe.mjs"], {
      cwd: tree,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
}, 120_000);

afterAll(() => {
  if (tree) rmSync(tree, { recursive: true, force: true });
});

describe("a package nobody has listed", () => {
  it("is a library", () => {
    expect(probe.libraries).toEqual(["packages/exchange", MADE_UP]);
  });

  it("gets the lint rules the library's sources get", () => {
    // The declared-imports rule names the package it reads the manifest of.
    const imports = "declared-imports/declared-import";
    const [level, options] = probe.libraryRules[imports];
    expect(probe.madeUpRules).toEqual({
      ...probe.libraryRules,
      [imports]: [level, { ...options, workspace: MADE_UP }],
    });
    expect(probe.madeUpRules).toHaveProperty("no-restricted-syntax");
  });

  it("is read by each source check", () => {
    for (const trees of [
      probe.internalFault,
      probe.scanned,
      probe.guideLabels,
    ]) {
      expect(trees).toContain(`${MADE_UP}/src`);
    }
  });

  it("is held to the cryptographic-load rule, and may load a library only", () => {
    expect(probe.cryptoLoad).toContainEqual(
      expect.stringContaining(`${MADE_UP}/src loads \`node:crypto\``),
    );
    expect(probe.libraryLoad).toEqual([]);
    expect(probe.serviceLoad).toHaveLength(1);
  });

  it("has its tsconfig and vitest projects guarded", () => {
    expect(probe.tsconfigs.map((guard) => guard.tsconfig)).toContain(
      `${MADE_UP}/tsconfig.json`,
    );
    expect(probe.vitestConfigs).toContainEqual({
      directory: MADE_UP,
      projects: ["unit"],
    });
    expect(
      probe.vitestConfigs.find((guard) => guard.directory === ".").projects,
    ).toContain(`${MADE_UP_NAME} (unit)`);
  });

  it("is audited, tested and typechecked", () => {
    expect(probe.audit).toContain(MADE_UP);
    expect(probe.tested).toContain(MADE_UP);
    expect(probe.typecheck.flatMap((project) => project.dirs)).toContain(
      MADE_UP,
    );
  });

  it("is in the libraries' one typecheck program, which holds no other package", () => {
    const { files } = resolveTsconfig(ALL_LIBRARIES_TSCONFIG, { cwd: tree });
    expect(files.map((file) => relative(tree, file)).sort()).toEqual([
      "packages/exchange/src/probe.ts",
      `${MADE_UP}/src/probe.ts`,
    ]);
  }, 60_000);
});

describe("the workflow path filters", () => {
  const source = `${MADE_UP}/src/deep/module.ts`;
  const scopeOf = (name) => {
    const path = `${WORKFLOW_DIR}/${name}`;
    return compileFilter(pathScope(workflowDocument(ROOT, path), path));
  };
  const pathsOf = (name, event) =>
    workflowDocument(ROOT, `${WORKFLOW_DIR}/${name}`).on[event].paths;

  it.each(["web_build_and_test.yaml", "cli_build_and_test.yaml"])(
    "%s runs its suites on a new library's sources and tests",
    (name) => {
      const scope = scopeOf(name);
      expect(scope.matches(source)).toBe(true);
      expect(scope.matches(`${MADE_UP}/test/module.test.ts`)).toBe(true);
    },
  );

  it("the deploy runs on what a new library's build reads, not on its tests", () => {
    const deploy = compileFilter(pathsOf("pages_deploy.yaml", "push"));
    for (const file of [
      source,
      `${MADE_UP}/package.json`,
      `${MADE_UP}/tsconfig.json`,
    ]) {
      expect(deploy.matches(file), file).toBe(true);
    }
    expect(deploy.matches(`${MADE_UP}/test/module.test.ts`)).toBe(false);
  });

  it("the packaging workflows run on a new library", () => {
    const native = compileFilter(
      pathsOf("native_package.yaml", "pull_request"),
    );
    expect(native.matches(`${MADE_UP}/package.json`)).toBe(true);
    const broker = compileFilter(
      pathsOf("broker_core_build.yaml", "pull_request"),
    );
    expect(broker.matches(source)).toBe(true);
  });

  it("the key store workflow follows the bounded body reader into a library", () => {
    const reader = `${MADE_UP}/src/utils/boundedJsonBody.ts`;
    expect(
      pathsOf("openbao_key_store.yaml", "pull_request").some((glob) =>
        posix.matchesGlob(reader, glob),
      ),
    ).toBe(true);
  });
});

// Each part of `npm run test:libraries` is a suite leg. A release calls both
// workflows whole (release-test-legs.test.mjs).
describe("CI's test runs", () => {
  const suiteCommands = [
    "web_build_and_test.yaml",
    "cli_build_and_test.yaml",
  ].flatMap((name) =>
    workflowDocument(
      ROOT,
      `${WORKFLOW_DIR}/${name}`,
    ).jobs.suite.strategy.matrix.include.map((leg) => leg.command),
  );
  const LEGS = {
    packages: "npm run test:libraries",
    exchange: "npm run test:libraries -- exchange",
    corpus: "npm run test:libraries -- corpus",
  };

  it("have a leg for each part of the library's tests", () => {
    expect(Object.keys(PARTS).sort()).toEqual(Object.keys(LEGS).sort());
    expect(suiteCommands).toEqual(expect.arrayContaining(Object.values(LEGS)));
  });

  it.each(libraryPackageDirs())("run the tests of %s", (dir) => {
    const scripts = Object.values(PARTS)
      .filter(({ dirs }) => dirs.includes(dir))
      .map(({ script }) => script);
    const corpus = packageManifest(dir).scripts?.["test:corpus"];
    expect(scripts).toEqual(
      corpus ? ["test:unit", "test:corpus"] : ["test:unit"],
    );
  });

  // The root `npm test` and `npm run coverage` pass --if-present, which skips
  // a workspace without the script and says nothing.
  it.each(libraryPackageDirs())(
    "%s declares what the root scripts run",
    (dir) => {
      expect(Object.keys(packageManifest(dir).scripts ?? {})).toEqual(
        expect.arrayContaining(["test", "test:unit", "coverage"]),
      );
    },
  );

  it("leaves out of the libraries only packages that exist", () => {
    for (const name of NON_LIBRARY_PACKAGES) {
      expect(
        existsSync(resolve(ROOT, "packages", name, "package.json")),
        name,
      ).toBe(true);
    }
  });
});
