import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rollup } from "rollup";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BUNDLES,
  bundleNoticesInputs,
  cliRuntimePackageDirs,
  coreUpstream,
  missingNotices,
  unattributedPackages,
} from "./check-bundle-notices.mjs";
import {
  NOTICES_FILE,
  bundleNotices,
  bundleNoticesFile,
  noticeComment,
  packageDirOf,
} from "./lib/bundleNotices.mjs";

const MIT_TEXT = "Copyright (c) Fixture Author\n\n    Permission is granted.";
const ISC_TEXT = "ISC licence of the scoped fixture";
const WORKER_TEXT = "Licence of a package only a worker inlines";

const repoRoot = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

let root;

const put = (path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

const pkg = (dir, name, files) => {
  put(
    `${dir}/package.json`,
    JSON.stringify({ name, version: "1.0.0", license: "MIT" }),
  );
  // A function, which Rolldown cannot fold into its caller and drop the
  // module from the chunk's record.
  put(
    `${dir}/index.js`,
    `export function ${name.replace(/\W/g, "_")}() { return "${name}"; }\n`,
  );
  for (const [file, text] of Object.entries(files)) put(`${dir}/${file}`, text);
};

const chunkOf = async (entry, plugins) => {
  const bundle = await rollup({ input: join(root, entry), plugins });
  const { output } = await bundle.generate({ format: "es" });
  await bundle.close();
  return { path: join(root, "out.js"), ...output[0] };
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bundle-notices-")));
  pkg("node_modules/licensed", "licensed", { LICENSE: MIT_TEXT });
  pkg("node_modules/@scope/pkg", "@scope/pkg", { "LICENSE-ISC": ISC_TEXT });
  pkg("node_modules/bare", "bare", {});
  put(
    "two.js",
    [
      'import { licensed } from "./node_modules/licensed/index.js";',
      'import { _scope_pkg } from "./node_modules/@scope/pkg/index.js";',
      "console.log(licensed, _scope_pkg);",
    ].join("\n"),
  );
  put(
    "bare.js",
    'import { bare } from "./node_modules/bare/index.js"; console.log(bare);',
  );
  // A built file whose own build inlined `licensed` and wrote its comment,
  // with a stand-in text so only a read of the installed package yields the
  // real one.
  put(
    "dist/lib.js",
    `${noticeComment([{ name: "licensed", version: "1.0.0", license: "MIT", texts: ["stand-in"] }])}\nexport function lib() { return 2; }\n`,
  );
  put("viaDist.js", 'import { lib } from "./dist/lib.js"; console.log(lib);');
  pkg("node_modules/workeronly", "workeronly", { LICENSE: WORKER_TEXT });
  pkg("node_modules/react-remove-scroll-bar", "react-remove-scroll-bar", {});
  put(
    "web/index.html",
    '<!doctype html><script type="module" src="./main.js"></script>',
  );
  put(
    "web/main.js",
    [
      'import { lib } from "../dist/lib.js";',
      'import { react_remove_scroll_bar } from "../node_modules/react-remove-scroll-bar/index.js";',
      "console.log(lib, react_remove_scroll_bar);",
      'new Worker(new URL("./worker.js", import.meta.url), { type: "module" });',
    ].join("\n"),
  );
  put(
    "web/worker.js",
    'import { workeronly } from "../node_modules/workeronly/index.js"; console.log(workeronly);',
  );
});

/** The client build of the web/ fixture with the file plugins; its notices
 * file's text. */
async function clientNotices() {
  const notices = bundleNoticesFile();
  const result = await build({
    configFile: false,
    root: join(root, "web"),
    logLevel: "silent",
    plugins: [notices.client],
    worker: { plugins: () => [notices.worker] },
    build: { write: false },
  });
  const file = [result]
    .flat()
    .flatMap(({ output }) => output)
    .find((f) => f.fileName === NOTICES_FILE);
  return Buffer.from(file.source).toString("utf8");
}

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("packageDirOf", () => {
  it("names the innermost package, scoped or not, under a virtual prefix and query", () => {
    expect(packageDirOf("/r/node_modules/a/node_modules/b/lib/x.js")).toBe(
      "/r/node_modules/a/node_modules/b",
    );
    expect(packageDirOf("\0/r/node_modules/@s/p/x.js?commonjs-proxy")).toBe(
      "/r/node_modules/@s/p",
    );
    expect(packageDirOf("/r/src/x.js")).toBeNull();
  });
});

describe("bundleNotices", () => {
  it("heads a chunk with the license text of each package it inlines", async () => {
    const chunk = await chunkOf("two.js", [bundleNotices()]);
    expect(chunk.code).toContain(MIT_TEXT);
    expect(chunk.code).toContain(ISC_TEXT);
    expect(chunk.code).toContain('Bundled packages: ["@scope/pkg","licensed"]');
    expect(missingNotices([chunk])).toEqual([]);
  });

  it("carries what a built file it inlines lists in its own comment", async () => {
    const chunk = await chunkOf("viaDist.js", [bundleNotices()]);
    expect(chunk.code).toContain(MIT_TEXT);
  });

  it("fails the build for an inlined package that ships no license file", async () => {
    await expect(chunkOf("bare.js", [bundleNotices()])).rejects.toThrow(
      /bare@1\.0\.0 .* ships no license file/,
    );
  });

  it("writes nothing for a chunk that inlines no package", () => {
    expect(noticeComment([])).toBe("");
  });
});

describe("missingNotices", () => {
  it("names each package a chunk inlines without its license text", async () => {
    const chunk = await chunkOf("two.js", []);
    const gaps = missingNotices([chunk]);
    expect(gaps).toHaveLength(2);
    expect(gaps.join("\n")).toMatch(
      /inlines licensed 1\.0\.0 .* without its license text/,
    );
    expect(gaps.join("\n")).toMatch(/inlines @scope\/pkg 1\.0\.0/);
  });

  it("names a package an upstream build inlined into a module of the chunk", async () => {
    const chunk = await chunkOf("viaDist.js", []);
    const upstream = new Map([
      [join(root, "dist/lib.js"), [join(root, "node_modules/licensed")]],
    ]);
    const stripped = { ...chunk, code: "export const lib = 2;" };
    expect(missingNotices([stripped], upstream)).toEqual([
      expect.stringMatching(/inlines licensed 1\.0\.0/),
    ]);
  });

  it("names a package a client chunk inlines once per notices file that lacks it", async () => {
    const chunk = await chunkOf("two.js", []);
    const noticesPath = join(root, NOTICES_FILE);
    const entry = (path) => ({ ...chunk, path, code: ISC_TEXT, noticesPath });
    const gaps = missingNotices([entry(chunk.path), entry(join(root, "b.js"))]);
    expect(gaps).toEqual([
      expect.stringMatching(
        new RegExp(
          `${NOTICES_FILE}: lacks the license text of licensed 1\\.0\\.0 .*, which .*out\\.js inlines`,
        ),
      ),
    ]);
  });
});

describe("bundleNoticesFile", () => {
  it("writes one file with the notices of the page, its workers, and what a built file it inlines lists", async () => {
    const text = await clientNotices();
    expect(text).toContain(MIT_TEXT);
    expect(text).toContain(WORKER_TEXT);
    expect(text).toContain(
      "react-remove-scroll-bar ships no license file. Its package.json declares the MIT license.",
    );
    expect(text).toContain(
      'Bundled packages: ["licensed","react-remove-scroll-bar","workeronly"]',
    );
  });
});

describe("coreUpstream", () => {
  it("names a file missing from core's dist instead of throwing", () => {
    const missing = join(root, "dist/absent.esm.js");
    expect(coreUpstream([{ path: missing, moduleIds: [] }])).toEqual({
      missing,
    });
  });

  it("maps each present file's real path to what its build inlined", () => {
    const path = join(root, "dist/lib.js");
    const id = join(root, "node_modules/licensed/index.js");
    expect(coreUpstream([{ path, moduleIds: [id] }]).upstream).toEqual(
      new Map([[path, [join(root, "node_modules/licensed")]]]),
    );
  });
});

describe("cliRuntimePackageDirs", () => {
  it("lists the production packages of an install mirrored by symlink from another checkout", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "mirrored-install-")));
    try {
      const write = (path, value) => {
        mkdirSync(dirname(join(base, path)), { recursive: true });
        writeFileSync(join(base, path), JSON.stringify(value));
      };
      const lockEntry = (version, extra = {}) => ({ version, ...extra });
      write("primary/node_modules/prod-dep/package.json", {
        name: "prod-dep",
        version: "1.0.0",
        dependencies: { "prod-sub": "1.0.0" },
      });
      write("primary/node_modules/prod-sub/package.json", {
        name: "prod-sub",
        version: "1.0.0",
      });
      write("primary/node_modules/dev-dep/package.json", {
        name: "dev-dep",
        version: "1.0.0",
      });
      write("tree/package.json", {
        name: "mirrored",
        private: true,
        workspaces: ["packages/core", "apps/cli"],
      });
      write("tree/packages/core/package.json", {
        name: "@alcove/core",
        version: "1.0.0",
      });
      write("tree/apps/cli/package.json", {
        name: "alcove",
        version: "1.0.0",
        dependencies: { "prod-dep": "1.0.0" },
        devDependencies: { "dev-dep": "1.0.0" },
      });
      write("tree/package-lock.json", {
        name: "mirrored",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": { name: "mirrored", workspaces: ["packages/core", "apps/cli"] },
          "apps/cli": {
            name: "alcove",
            version: "1.0.0",
            dependencies: { "prod-dep": "1.0.0" },
            devDependencies: { "dev-dep": "1.0.0" },
          },
          "packages/core": { name: "@alcove/core", version: "1.0.0" },
          "node_modules/@alcove/core": {
            resolved: "packages/core",
            link: true,
          },
          "node_modules/alcove": { resolved: "apps/cli", link: true },
          "node_modules/prod-dep": lockEntry("1.0.0", {
            dependencies: { "prod-sub": "1.0.0" },
          }),
          "node_modules/prod-sub": lockEntry("1.0.0"),
          "node_modules/dev-dep": lockEntry("1.0.0", { dev: true }),
        },
      });
      mkdirSync(join(base, "tree/node_modules/@alcove"), { recursive: true });
      symlinkSync(
        "../../packages/core",
        join(base, "tree/node_modules/@alcove/core"),
      );
      symlinkSync("../apps/cli", join(base, "tree/node_modules/alcove"));
      for (const name of ["prod-dep", "prod-sub", "dev-dep"]) {
        symlinkSync(
          join(base, "primary/node_modules", name),
          join(base, "tree/node_modules", name),
        );
      }
      expect(cliRuntimePackageDirs(join(base, "tree"))).toEqual([
        join(base, "tree/node_modules/prod-dep"),
        join(base, "tree/node_modules/prod-sub"),
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("unattributedPackages", () => {
  const dirs = () =>
    ["licensed", "bare", "react-remove-scroll-bar"].map((name) =>
      join(root, "node_modules", name),
    );
  const declared =
    "react-remove-scroll-bar ships no license file. Its package.json declares the MIT license.";

  it("names a package with no license file outside NO_LICENSE_FILE, and one whose notice NOTICE lacks", () => {
    expect(unattributedPackages(dirs(), "")).toEqual([
      expect.stringMatching(/^bare 1\.0\.0 .* ships no license file/),
      expect.stringMatching(
        /^NOTICE lacks the notice of react-remove-scroll-bar 1\.0\.0 \(.*\): react-remove-scroll-bar ships no license file\. Its package\.json declares the MIT license\.$/,
      ),
    ]);
  });

  it("passes a listed package whose declared notice NOTICE carries, rewrapped", () => {
    const notice = declared.replace(" Its ", "\nIts ");
    expect(unattributedPackages(dirs().slice(2), notice)).toEqual([]);
  });

  it("holds the CLI's runtime packages against the committed NOTICE", () => {
    const runtime = cliRuntimePackageDirs();
    expect(runtime).toContain(join(repoRoot, "node_modules/werift"));
    expect(runtime).not.toContain(join(repoRoot, "node_modules/@alcove/core"));
    expect(
      unattributedPackages(
        runtime,
        readFileSync(join(repoRoot, "NOTICE"), "utf8"),
      ),
    ).toEqual([]);
  });
});

describe("bundleNoticesInputs", () => {
  it("names each bundle's config, the lockfile, the root and workspace manifests and tsconfigs, and NOTICE", () => {
    const { inputs, newPackageImports } = bundleNoticesInputs(repoRoot);
    expect(inputs).toEqual([
      ...Object.values(BUNDLES).map(
        ({ workspace, config }) => `${workspace}/${config}`,
      ),
      "package-lock.json",
      "package.json",
      "packages/core/package.json",
      "packages/*/package.json",
      "apps/*/package.json",
      "tsconfig*.json",
      "packages/core/tsconfig*.json",
      "packages/*/tsconfig*.json",
      "apps/*/tsconfig*.json",
      "NOTICE",
    ]);
    expect(newPackageImports).toBe(true);
  });
});
