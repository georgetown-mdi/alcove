import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { directImports, importClosure } from "../check-changed.mjs";
import { GATE_WORKFLOW, requiredPlan } from "../required-suites.mjs";
import { CHECKS, rootScripts } from "../run-checks.mjs";
import {
  PARTS,
  outsideTestCommands,
  partCommands,
} from "../test-libraries.mjs";
import {
  LIBRARY_WORKFLOW,
  hasOutsideTests,
  pathsRunningEverything,
  selectLibraries,
} from "./affectedLibraries.mjs";
import { changedPaths } from "./changedPaths.mjs";
import { OUTSIDE_TEST_SUFFIX, libraryPackageDirs } from "./libraryPackages.mjs";
import { compilerOptions, moduleResolver } from "./moduleResolution.mjs";
import { consumersOf, workspacePackages } from "./packageGraph.mjs";
import { pathScope, workflowDocument } from "./workflows.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const trackedUnder = (...paths) =>
  execFileSync("git", ["ls-files", "-z", "--", ...paths], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);

// `bottom` is shipped in `middle`, and that in `top`. `aside` uses `middle` in
// its tests alone, and `above` ships `aside`. `testkit` is no library.
const MANIFESTS = {
  bottom: {},
  middle: { dependencies: ["bottom"] },
  top: { dependencies: ["middle"] },
  aside: { devDependencies: ["middle"] },
  above: { dependencies: ["aside"] },
  testkit: {},
};
const LIBRARIES = ["above", "aside", "bottom", "middle", "top"].map(
  (name) => `packages/${name}`,
);

let repository;

const git = (...args) =>
  execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();

function write(path, text) {
  mkdirSync(dirname(join(repository, path)), { recursive: true });
  writeFileSync(join(repository, path), text);
}

/** Commit `edit` on top of the first commit, and return the range it makes. */
function change(edit) {
  git("checkout", "--quiet", "--detach", "first");
  edit();
  git("add", "--all");
  git("commit", "--quiet", "--message", "change");
  return `first...${git("rev-parse", "HEAD")}`;
}

const chosen = (edit) => {
  const range = change(edit);
  const { dirs, everything } = selectLibraries(repository, () =>
    changedPaths(repository, range),
  );
  if (everything) expect(dirs).toEqual(LIBRARIES);
  return (
    everything ?? dirs.map((dir) => dir.replace("packages/", "")).join(" ")
  );
};

beforeAll(() => {
  repository = mkdtempSync(join(tmpdir(), "affected-libraries-"));
  git("init", "--quiet");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  const versions = (names = []) =>
    Object.fromEntries(names.map((name) => [name, "*"]));
  write(
    "package.json",
    JSON.stringify({ workspaces: ["packages/*", "apps/*"] }),
  );
  for (const [name, manifest] of Object.entries(MANIFESTS)) {
    write(
      `packages/${name}/package.json`,
      JSON.stringify({
        name,
        dependencies: versions(manifest.dependencies),
        devDependencies: versions(manifest.devDependencies),
      }),
    );
    write(`packages/${name}/src/${name}.ts`, `export const ${name} = 1;\n`);
  }
  write(
    LIBRARY_WORKFLOW,
    JSON.stringify({
      jobs: {
        scope: {
          steps: [
            {
              uses: "./.github/actions/path-scope",
              with: { paths: "lib/**\npackages/**\napps/web/**\n!lib/**/*.md" },
            },
          ],
        },
      },
    }),
  );
  write(
    "apps/web/package.json",
    JSON.stringify({ name: "web", dependencies: { top: "*" } }),
  );
  for (const path of [
    "package-lock.json",
    "eslint.config.mjs",
    "README.md",
    "lib/engine.tgz",
    "lib/README.md",
    "scripts/check.mjs",
    "scripts/README.md",
    "docs/GUIDE.md",
    "infra/stack.tf",
  ])
    write(path, "first\n");
  git("add", "--all");
  git("commit", "--quiet", "--message", "first");
  git("tag", "first");
});

afterAll(() => {
  if (repository) rmSync(repository, { recursive: true, force: true });
});

describe("the library packages a change runs the tests of", () => {
  it("are the package at the bottom and what consumes it", () => {
    expect(
      chosen(() => write("packages/bottom/src/bottom.ts", "changed\n")),
    ).toBe("aside bottom middle top");
  });

  it("are the package alone at the top", () => {
    expect(chosen(() => write("packages/top/src/top.ts", "changed\n"))).toBe(
      "top",
    );
  });

  it("follow a development dependency one step", () => {
    expect(
      chosen(() => write("packages/middle/src/middle.ts", "changed\n")),
    ).toBe("aside middle top");
  });

  it("are those of a deleted file's package", () => {
    expect(
      chosen(() => rmSync(join(repository, "packages/top/src/top.ts"))),
    ).toBe("top");
  });

  it("are those of a renamed file's old and new packages", () => {
    expect(
      chosen(() =>
        git("mv", "packages/top/src/top.ts", "packages/above/src/top.ts"),
      ),
    ).toBe("above top");
  });

  it("are read from the manifests as the change leaves them", () => {
    expect(
      chosen(() =>
        write(
          "packages/top/package.json",
          JSON.stringify({ name: "top", dependencies: { above: "*" } }),
        ),
      ),
    ).toBe("top");
    expect(
      chosen(() => {
        write(
          "packages/bottom/package.json",
          JSON.stringify({ name: "bottom", dependencies: { above: "*" } }),
        );
        write("packages/above/src/above.ts", "changed\n");
      }),
    ).toBe("above aside bottom middle top");
  });

  it("are none for a document, an application or a file no library test reads", () => {
    for (const path of [
      "apps/web/src/page.ts",
      "README.md",
      "docs/GUIDE.md",
      "scripts/README.md",
      "lib/README.md",
      "infra/stack.tf",
    ])
      expect(
        chosen(() => write(path, "changed\n")),
        path,
      ).toBe("");
  });

  it.each([
    "package-lock.json",
    "package.json",
    "eslint.config.mjs",
    "new.config.mjs",
    "scripts/check.mjs",
    "lib/engine.tgz",
    "packages/testkit/material.json",
  ])("are every one when %s changes", (path) => {
    expect(
      chosen(() =>
        write(
          path,
          path === "package.json"
            ? JSON.stringify({
                workspaces: ["packages/*", "apps/*"],
                private: true,
              })
            : "changed\n",
        ),
      ),
    ).toMatch(path);
  });

  it("are every one for a file beside the packages, or in one with no manifest", () => {
    for (const path of ["packages/notes.md", "apps/new/page.ts"])
      expect(chosen(() => write(path, "changed\n"))).toBe(
        `no package owns ${path}`,
      );
    expect(
      chosen(() => rmSync(join(repository, "packages/top/package.json"))),
    ).toBe("no package owns packages/top/package.json");
  });

  it("are every one when the change, a manifest or the workflow cannot be read", () => {
    git("checkout", "--quiet", "--detach", "first");
    expect(
      selectLibraries(repository, () =>
        changedPaths(repository, undefined, { base: "absent" }),
      ),
    ).toEqual({
      dirs: LIBRARIES,
      everything: expect.stringContaining("the change could not be read"),
    });
    expect(chosen(() => write("packages/top/package.json", "{"))).toMatch(
      "the change could not be read",
    );
    expect(chosen(() => write(LIBRARY_WORKFLOW, "{}"))).toMatch(
      "the change could not be read",
    );
  });
});

describe("the runs of a part", () => {
  const { packages, corpus } = PARTS;
  const outside = (dir) => hasOutsideTests(ROOT, dir);

  it("are the whole part when every package is chosen", () => {
    expect(partCommands("packages", libraryPackageDirs(), outside)).toEqual([
      ["run", "test:unit", ...packages.dirs.flatMap((dir) => ["-w", dir])],
    ]);
    expect(partCommands("corpus", libraryPackageDirs(), outside)).toEqual([
      ["run", "test:corpus", ...corpus.dirs.flatMap((dir) => ["-w", dir])],
    ]);
  });

  it("add the tests reading outside their package of the packages not chosen", () => {
    const reading = (dir) => ["packages/psi", "packages/webrtc"].includes(dir);
    expect(partCommands("packages", ["packages/psi"], reading)).toEqual([
      ["run", "test:unit", "-w", "packages/psi"],
      ["run", "test:unit", "-w", "packages/webrtc", "--", OUTSIDE_TEST_SUFFIX],
    ]);
  });

  it("are none where the change reaches nothing", () => {
    expect(partCommands("exchange", [], () => false)).toEqual([]);
    expect(partCommands("corpus", [], () => true)).toEqual([]);
  });
});

// A file outside its package that each test reading one opens.
const READ_OUTSIDE = {
  "packages/connection/test/inboundFrameMemory.repository.test.ts":
    "docs/spec/FILE_SYNC_MEMORY.md",
  "packages/exchange-file/test/connectionGuidance.repository.test.ts":
    "docs/EXCHANGE_REFERENCE.md",
  "packages/exchange-file/test/shippedStoredFormats.repository.test.ts":
    "CHANGELOG.md",
  "packages/exchange/test/protocolRefusalSites.repository.test.ts":
    "apps/cli/src/index.ts",
  "packages/psi/test/psiPrebuildManifest.repository.test.ts":
    "apps/cli/package.json",
  "packages/psi/test/sourceImportsNoPsiEngine.repository.test.ts":
    "packages/webrtc/src/rendezvous.ts",
  "packages/relay-protocol/test/relayRegistrarProof.repository.test.ts":
    "docs/spec/RELAY_CREDENTIALS.md",
  "packages/standardization/test/defaultStandardizationDoc.repository.test.ts":
    "docs/spec/DEFAULT_STANDARDIZATION.md",
  "packages/webrtc/test/labelSpace.repository.test.ts":
    "packages/session/src/kex.ts",
};

describe("the tests that read outside their package", () => {
  const tests = trackedUnder(`:(glob)**/*${OUTSIDE_TEST_SUFFIX}`);
  const [command, ...others] = outsideTestCommands(
    libraryPackageDirs(),
    (dir) => hasOutsideTests(ROOT, dir),
  );

  it.each(tests)("run whatever changes: %s", (test) => {
    const [, dir] = /^(packages\/[^/]+)\/test\/[^/]+$/.exec(test) ?? [];
    expect(others).toEqual([]);
    expect(command.slice(0, 2)).toEqual(["run", "test:unit"]);
    expect(command.slice(-2)).toEqual(["--", OUTSIDE_TEST_SUFFIX]);
    expect(command).toContain(dir);
  });

  it.each(Object.entries(READ_OUTSIDE))(
    "%s runs when %s changes",
    (test, path) => {
      expect(trackedUnder(test, path).sort()).toEqual([path, test].sort());
      expect(path.startsWith(`${test.split("/test/")[0]}/`)).toBe(false);
      expect(requiredPlan(ROOT, [path]).gates).toContain("npm run check:all");
      expect(CHECKS.map(({ script }) => script)).toContain("test:repository");
      expect(rootScripts(ROOT)["test:repository"]).toBe(
        "node scripts/test-libraries.mjs repository",
      );
    },
  );

  it("run in a job no path or condition keeps from a pull request", () => {
    const { on, jobs } = workflowDocument(ROOT, GATE_WORKFLOW);
    const job = Object.values(jobs).find(({ steps }) =>
      steps.some(({ run }) => run === "npm run check:all"),
    );
    expect(Object.keys(on.pull_request)).toEqual(["branches"]);
    expect(job.if).toBeUndefined();
  });

  it("run alone, with no suite, when only a document changes", () => {
    const paths = Object.values(READ_OUTSIDE).filter((path) =>
      path.endsWith(".md"),
    );
    expect(paths.length).toBeGreaterThan(0);
    expect(requiredPlan(ROOT, paths).workflows).toEqual([]);
  });
});

// The choice follows the manifests, and a test runs what it imports. These hold
// the two together on this repository: an import the manifests do not state would
// leave a pull request green with that test not run. They see a module imported
// by a literal specifier, not a file a test opens: eslint.outside-paths.mjs has
// that.
describe("this repository's library tests", () => {
  const packages = workspacePackages(ROOT);
  const libraries = libraryPackageDirs(ROOT);
  const consumers = consumersOf(packages);

  it("import nothing whose change would not run them", () => {
    const tracked = new Set(trackedUnder("."));
    const direct = new Map();
    const resolvers = new Map();
    const ownerOf = (path) =>
      packages.find(({ dir }) => path.startsWith(`${dir}/`))?.dir;
    const importsOf = (path) => {
      if (!direct.has(path)) {
        const owner = ownerOf(path) ?? ".";
        if (!resolvers.has(owner))
          resolvers.set(
            owner,
            moduleResolver(ROOT, compilerOptions(ROOT, owner)),
          );
        direct.set(
          path,
          /\.[cm]?[jt]sx?$/.test(path)
            ? directImports(path, readFileSync(resolve(ROOT, path), "utf8"), {
                exists: (file) => tracked.has(file),
                resolveModule: resolvers.get(owner),
              })
            : [],
        );
      }
      return direct.get(path);
    };
    const missed = [];
    const unowned = new Set();
    let crossing = 0;
    for (const library of libraries) {
      const files = new Set(
        [...tracked].filter(
          (path) =>
            path === `${library}/vitest.config.ts` ||
            (path.startsWith(`${library}/test/`) &&
              !/\/test\/(?:stress|fuzz)\//.test(path)),
        ),
      );
      for (const path of files)
        for (const next of importsOf(path)) files.add(next);
      for (const path of files) {
        const owner = ownerOf(path);
        if (owner === undefined) unowned.add(path);
        else if (owner !== library) {
          crossing += 1;
          if (!consumers.get(owner).has(library))
            missed.push(`${library} reaches ${path}`);
        }
      }
    }
    expect(missed).toEqual([]);
    expect(crossing).toBeGreaterThan(100);
    expect(pathsRunningEverything(ROOT, [...unowned])).toEqual([...unowned]);
  }, 120_000);

  // The legs start only for a path in the workflow's scope, so a script missing
  // from it could break the choice in a pull request that runs none of them.
  it("start when the scripts that choose and run them change", () => {
    const run = importClosure(
      "scripts/test-libraries.mjs",
      (path) => readFileSync(resolve(ROOT, path), "utf8"),
      (path) => existsSync(resolve(ROOT, path)),
    );
    const scope = pathScope(
      workflowDocument(ROOT, LIBRARY_WORKFLOW),
      LIBRARY_WORKFLOW,
    );
    expect(scope).toContain("package.json");
    expect(scope.filter((glob) => glob.startsWith("scripts/")).sort()).toEqual(
      [...run].sort(),
    );
  });

  it("run every package after a change to the lockfile, the workflow or its actions", () => {
    const paths = [
      "package-lock.json",
      "package.json",
      "tsconfig.library.json",
      LIBRARY_WORKFLOW,
      ".github/actions/setup/action.yml",
      ".github/actions/test-durations/action.yml",
      "scripts/test-libraries.mjs",
    ];
    expect(pathsRunningEverything(ROOT, paths)).toEqual(paths);
  });
});
