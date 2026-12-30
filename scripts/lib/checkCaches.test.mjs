import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { wholeTreeRuns } from "../cached-checks.mjs";
import { importClosure } from "../check-changed.mjs";
import {
  pluginsByPrefix,
  typeAwareRuleNames,
} from "../eslint-strip-type-aware-layer.mjs";
import {
  CACHE_DIR,
  LINT_CONFIG_INPUTS,
  SHARED_DIR,
  TYPE_AWARE_DIRS,
  TYPECHECK_PROJECTS,
  TYPECHECK_TSC,
  cachePaths,
  cachedStep,
  eslintCommand,
  filesUnder,
  lintParts,
  prettierCommand,
  publishCache,
  runStep,
  seedCaches,
  typecheckCommand,
  webTypeFiles,
} from "./checkCaches.mjs";
import { WEB_RULE_PACKAGES } from "./libraryPackages.mjs";

// The caches hide nothing: each case drives the real eslint, prettier and tsc,
// through the commands `npm run lint` and `check:changed` run, on a small
// repository that borrows this one's node_modules.

const REPO = realpathSync(fileURLToPath(new URL("../..", import.meta.url)));
const BINS = {
  eslint: "eslint/bin/eslint.js",
  prettier: "prettier/bin/prettier.cjs",
  tsc: "typescript/bin/tsc",
};

const scratch = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const write = (root, files) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
};

const git = (root, args) =>
  execFileSync(
    "git",
    ["-c", "user.email=t@example.invalid", "-c", "user.name=T", ...args],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" },
  );

function repository(files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "check-caches-")));
  scratch.push(root);
  write(root, {
    ".gitignore": "node_modules\n",
    "package-lock.json": "{}\n",
    ...files,
  });
  symlinkSync(
    join(REPO, "node_modules"),
    join(root, "node_modules-real"),
    "junction",
  );
  mkdirSync(join(root, "node_modules"));
  for (const name of [
    "eslint",
    "prettier",
    "typescript",
    "typescript-7",
    "typescript-eslint",
  ])
    symlinkSync(
      join(REPO, "node_modules", name),
      join(root, "node_modules", name),
      "junction",
    );
  return root;
}

function run(root, [command, tool, ...args]) {
  const script =
    command === "npx" ? join(REPO, "node_modules", BINS[tool]) : tool;
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

const lintPart = (part) => lintParts(null).find((entry) => entry.part === part);

const lint = (root, part, cache = cachePaths(root).eslint(part)) =>
  run(root, eslintCommand(cache, lintPart(part)));

const shared = (root, path) =>
  join(root, SHARED_DIR, relative(CACHE_DIR, path));

// A plugin outside the config inputs stands in for an installed one: only the
// lockfile says it changed.
const PLUGIN = (banned) => `export default {
  rules: {
    "banned-name": {
      create: (context) => ({
        Identifier(node) {
          if (node.name === "${banned}") context.report({ node, message: "banned-name" });
        },
      }),
    },
  },
};
`;

const LINT_FIXTURE = {
  "plugin.mjs": PLUGIN("never"),
  "eslint.config.mjs": `import tseslint from "typescript-eslint";
import local from "./plugin.mjs";
export default [
  { ignores: ["plugin.mjs", "eslint.config.mjs", "node_modules-real/**"] },
  {
    files: ["**/*.{js,ts}"],
    plugins: { local },
    languageOptions: { parser: tseslint.parser },
    rules: { "local/banned-name": "error", "no-debugger": "error" },
  },
];
`,
  "apps/web/eslint.config.js": `import tseslint from "typescript-eslint";
export default [
  { ignores: ["eslint.config.js"] },
  {
    files: ["**/*.ts"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { project: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: { "@typescript-eslint/no-unnecessary-condition": "error" },
  },
];
`,
  "apps/web/tsconfig.json": `{ "compilerOptions": { "strict": true, "noEmit": true }, "include": ["src/**/*.ts"] }\n`,
  "apps/web/src/page.ts": `import { title } from "../../../packages/dep/src/title";
export const length = () => title?.length;
`,
  "packages/dep/src/title.ts": `export const title = "" as string | undefined;\n`,
  // The type-aware part names every directory it lints, and eslint refuses one
  // that is absent.
  ...Object.fromEntries(
    ["apps/console", ...WEB_RULE_PACKAGES].map((dir) => [
      `${dir}/src/module.ts`,
      "export const one = 1;\n",
    ]),
  ),
  "scripts/tool.js": "export const helper = 1;\n",
};

describe("a cached lint", () => {
  let root;
  beforeAll(() => {
    root = repository(LINT_FIXTURE);
    git(root, ["init", "-q"]);
  });

  it("reports an error it cached, again", () => {
    write(root, { "scripts/broken.js": "debugger;\n" });
    for (const attempt of [1, 2]) {
      const { status, output } = lint(root, "rest");
      expect(status, `run ${attempt}`).toBe(1);
      expect(output).toContain("no-debugger");
    }
    rmSync(join(root, "scripts/broken.js"));
  }, 60_000);

  it("reports what a changed config bans", () => {
    expect(lint(root, "rest").status).toBe(0);
    const config = readFileSync(join(root, "eslint.config.mjs"), "utf8");
    write(root, {
      "eslint.config.mjs": config.replace(
        '"no-debugger": "error"',
        '"no-debugger": "error", "no-restricted-syntax": ["error", "Literal"]',
      ),
    });
    expect(lint(root, "rest").output).toContain("no-restricted-syntax");
    write(root, { "eslint.config.mjs": config });
  }, 60_000);

  it("reports what a changed tool version bans, by way of the lockfile", () => {
    expect(lint(root, "rest").status).toBe(0);
    write(root, { "plugin.mjs": PLUGIN("helper") });
    // The control: eslint's own key does not see the plugin's code.
    expect(lint(root, "rest").status).toBe(0);

    write(root, { "package-lock.json": '{ "version": 2 }\n' });

    expect(lint(root, "rest").output).toContain("banned-name");
    write(root, { "plugin.mjs": PLUGIN("never") });
  }, 60_000);

  it("reports what a changed dependency type makes of an unchanged file", () => {
    expect(lint(root, "web")).toMatchObject({ status: 0 });
    const kept = cachePaths(root).eslint("web");
    write(root, {
      "packages/dep/src/title.ts": `export const title = "" as string;\n`,
    });

    // The control: under the earlier cache name the stale result still passes.
    expect(lint(root, "web", kept).status).toBe(0);
    const { status, output } = lint(root, "web");

    expect(status).toBe(1);
    expect(output).toContain("no-unnecessary-condition");
  }, 120_000);

  it("neither shares nor reuses what it cached while a source changed", async () => {
    const source = (type) => ({
      "packages/dep/src/title.ts": `export const title = "" as ${type};\n`,
    });
    const step = () =>
      cachedStep(
        "lint web",
        () => cachePaths(root).eslint("web"),
        (cache) => eslintCommand(cache, lintPart("web")),
        true,
      );
    // The source `page.ts` passes against replaces, mid-run, the one it
    // fails against.
    const changingMidRun = (started) => {
      const { command } = started;
      write(root, source("string | undefined"));
      return run(root, command);
    };

    write(root, source("string"));
    // No result cached by an earlier test under the failing source's name.
    rmSync(join(root, CACHE_DIR, "eslint"), { recursive: true });
    const unguarded = step();
    changingMidRun(unguarded);
    write(root, source("string"));
    // The control: a cache left under the first name passes the failing file.
    expect(lint(root, "web").status).toBe(0);
    rmSync(join(root, unguarded.path));

    const guarded = step();
    expect(await runStep(root, guarded, changingMidRun)).toMatchObject({
      status: 0,
    });
    expect(existsSync(join(root, guarded.path))).toBe(false);
    expect(existsSync(shared(root, guarded.path))).toBe(false);
    write(root, source("string"));
    expect(lint(root, "web").output).toContain("no-unnecessary-condition");

    write(root, source("string | undefined"));
    const still = step();
    await runStep(root, still, (started) => run(root, started.command));
    expect(existsSync(join(root, still.path))).toBe(true);
    expect(existsSync(shared(root, still.path))).toBe(true);
  }, 120_000);
});

describe("a cached format check", () => {
  let root;
  const check = () =>
    run(
      root,
      prettierCommand(
        cachePaths(root).prettier(),
        ["src"],
        ["--list-different"],
      ),
    );
  beforeAll(() => {
    root = repository({
      "src/clean.js": "export const a = 1;\n",
      "src/untidy.js": "export const b   = 2\n",
    });
  });

  it("reports an unformatted file again, and what a changed config makes of a formatted one", () => {
    for (const attempt of [1, 2]) {
      const { status, output } = check();
      expect(status, `run ${attempt}`).toBe(1);
      expect(output).toContain("untidy.js");
      expect(output).not.toContain("clean.js");
    }
    write(root, { ".prettierrc": '{ "semi": false }\n' });
    expect(check().output).toContain("clean.js");
  }, 60_000);

  it("starts afresh when the lockfile changes", () => {
    const before = cachePaths(root).prettier();
    write(root, { "package-lock.json": '{ "version": 2 }\n' });
    expect(cachePaths(root).prettier()).not.toBe(before);
  });
});

const TSC_FIXTURE = {
  "tsconfig.json": `{ "compilerOptions": { "strict": true, "noEmit": true, "module": "nodenext" }, "include": ["src/**/*.ts"] }\n`,
  "package.json": '{ "type": "module" }\n',
  "src/use.ts": `import { title } from "dep";
export const length: number = title.length;
`,
};
const DEP = (type) => ({
  "node_modules/dep/package.json":
    '{ "name": "dep", "types": "./index.d.ts" }\n',
  "node_modules/dep/index.d.ts": `export declare const title: ${type};\n`,
});
const typecheck = (root) =>
  run(
    root,
    typecheckCommand(cachePaths(root).tsc("tsconfig.json"), {
      command: ["node", TYPECHECK_TSC, "-p", "tsconfig.json"],
    }),
  );

it("typechecks with the pinned TypeScript 7, and leaves `npx tsc` the TypeScript the tools import", () => {
  const manifest = (path) => JSON.parse(readFileSync(join(REPO, path), "utf8"));
  const checker = run(REPO, ["node", TYPECHECK_TSC, "--version"]);
  const command = spawnSync("npx", ["tsc", "--version"], {
    cwd: REPO,
    encoding: "utf8",
    shell: process.platform === "win32",
  });

  const [, pinned] = checker.output.trim().split(" ");
  expect(pinned).toMatch(/^7\./);
  expect(manifest("package.json").devDependencies["typescript-7"]).toBe(
    `npm:typescript@${pinned}`,
  );
  expect(command.stdout.trim()).toBe(
    `Version ${manifest("node_modules/typescript/package.json").version}`,
  );
}, 60_000);

describe("an incremental typecheck", () => {
  let root;
  beforeAll(() => {
    root = repository({ ...TSC_FIXTURE });
    write(root, DEP("string"));
  });

  it("reports a changed dependency type, again once cached, and a changed config", () => {
    expect(typecheck(root)).toMatchObject({ status: 0 });
    write(root, DEP("number"));
    for (const attempt of [1, 2]) {
      const { status, output } = typecheck(root);
      expect(status, `run ${attempt}`).not.toBe(0);
      expect(output).toContain("TS2339");
    }
    write(root, DEP("string"));
    expect(typecheck(root)).toMatchObject({ status: 0 });
    write(root, {
      "tsconfig.json": TSC_FIXTURE["tsconfig.json"].replace(
        '"strict": true',
        '"strict": true, "noUnusedParameters": true',
      ),
      "src/unused.ts": "export const f = (unused: number) => 1;\n",
    });
    expect(typecheck(root).output).toContain("TS6133");
  }, 120_000);

  it("starts afresh when the lockfile changes", () => {
    const before = cachePaths(root).tsc("tsconfig.json");
    write(root, { "package-lock.json": '{ "version": 2 }\n' });
    expect(cachePaths(root).tsc("tsconfig.json")).not.toBe(before);
  });

  it("drops the build info written while the lockfile changed", async () => {
    const step = cachedStep(
      "typecheck",
      () => cachePaths(root).tsc("tsconfig.json"),
      (cache) =>
        typecheckCommand(cache, {
          command: ["node", TYPECHECK_TSC, "-p", "tsconfig.json"],
        }),
      true,
    );
    await runStep(root, step, (started) => {
      const result = run(root, started.command);
      write(root, { "package-lock.json": '{ "version": 3 }\n' });
      return result;
    });
    expect(existsSync(join(root, step.path))).toBe(false);
  }, 60_000);
});

describe("caches shared with a new worktree", () => {
  // A rule that records each file it is run on, so a cache hit shows.
  const COUNTING = `import { appendFileSync } from "node:fs";
export default [
  {
    files: ["**/*.js"],
    ignores: ["eslint.config.mjs"],
    plugins: {
      count: {
        rules: {
          runs: {
            create: (context) => {
              appendFileSync(context.cwd + "/linted.log", context.filename + "\\n");
              return {};
            },
          },
        },
      },
    },
    rules: { "count/runs": "error" },
  },
];
`;
  const project = TYPECHECK_PROJECTS.find(({ dirs }) =>
    dirs.includes("packages/exchange"),
  );
  let primary;
  let tree;
  beforeAll(() => {
    primary = repository({
      "eslint.config.mjs": COUNTING,
      "src/a.js": "export const a = 1;\n",
      [project.name]: `{ "compilerOptions": { "noEmit": true }, "include": ["packages/exchange/use.ts"] }\n`,
      "packages/exchange/use.ts": "export const b: number = 1;\n",
    });
    git(primary, ["init", "-q"]);
    git(primary, ["add", "-A", "--", ".gitignore", "eslint.config.mjs"]);
    git(primary, ["add", project.name, "src", "packages", "package-lock.json"]);
    git(primary, ["commit", "-qm", "seed"]);
    const trees = mkdtempSync(join(tmpdir(), "check-caches-trees-"));
    scratch.push(trees);
    tree = join(realpathSync(trees), "deeper", "tree");
    git(primary, ["worktree", "add", "-q", tree]);
    symlinkSync(
      join(primary, "node_modules"),
      join(tree, "node_modules-shared"),
      "junction",
    );
    mkdirSync(join(tree, "node_modules"));
    symlinkSync(
      join(REPO, "node_modules", "typescript-7"),
      join(tree, "node_modules", "typescript-7"),
      "junction",
    );
  });

  const lintRest = (root) =>
    run(root, eslintCommand(cachePaths(root).eslint("rest"), lintPart("rest")));
  const typecheckLibrary = (root) =>
    run(root, typecheckCommand(cachePaths(root).tsc(project.name), project));
  const linted = (root) =>
    readFileSync(join(root, "linted.log"), "utf8").trim().split("\n");

  it("are reused there rather than rebuilt", () => {
    expect(lintRest(primary)).toMatchObject({ status: 0 });
    expect(typecheckLibrary(primary)).toMatchObject({ status: 0 });
    publishCache(primary, cachePaths(primary).eslint("rest"));
    publishCache(primary, cachePaths(primary).tsc(project.name));

    const seeded = seedCaches(tree);

    expect(seeded).toContain(cachePaths(tree).eslint("rest"));
    expect(seeded).toContain(cachePaths(tree).tsc(project.name));
    const info = join(tree, cachePaths(tree).tsc(project.name));
    const copied = readFileSync(info, "utf8");
    write(tree, { "linted.log": "" });
    expect(lintRest(tree)).toMatchObject({ status: 0 });
    // tsc rewrites a build info only where what it read differs from it.
    expect(typecheckLibrary(tree)).toMatchObject({ status: 0 });
    expect(linted(tree)).toEqual([""]);
    expect(readFileSync(info, "utf8")).toBe(copied);
  }, 120_000);

  it("still lint a file that differs there", () => {
    write(tree, { "linted.log": "", "src/a.js": "export const a = 2;\n" });
    expect(lintRest(tree)).toMatchObject({ status: 0 });
    expect(linted(tree)).toEqual([join(tree, "src", "a.js")]);
  }, 60_000);

  it("seed nothing over a cache the tree already holds", () => {
    expect(seedCaches(tree)).toEqual([]);
  });
});

describe("the whole-tree runs", () => {
  const caches = {
    prettier: () => "c/prettier",
    eslint: (part) => `c/${part}.json`,
    tsc: (name) => `c/${name}`,
  };

  it("cache every tool, and share what a new worktree can use", () => {
    const [format] = wholeTreeRuns("formatcheck", caches).runs;
    expect(format.command).toContain("c/prettier");
    expect(format.share).toBe(false);
    expect(
      wholeTreeRuns("lint", caches, ["--fix"]).runs.map((step) => [
        step.path,
        step.share,
        step.command.includes("--fix"),
      ]),
    ).toEqual([
      ["c/rest.json", true, true],
      ["c/web.json", true, true],
    ]);
    const typecheck = wholeTreeRuns("typecheck", caches);
    expect(typecheck.stopOnFailure).toBe(true);
    expect(typecheck.runs.map((step) => [step.path, step.share])).toEqual(
      TYPECHECK_PROJECTS.map((project) => [`c/${project.name}`, true]),
    );
    expect(wholeTreeRuns("build", caches)).toBeNull();
  });

  it("say why a tool did not start", () => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^path$/i.test(name)),
    );
    const result = spawnSync(
      process.execPath,
      [join(REPO, "scripts/cached-checks.mjs"), "formatcheck"],
      { cwd: REPO, encoding: "utf8", env: { ...env, PATH: "" } },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("npx");
  }, 60_000);
});

describe("what the cache names cover in this repository", () => {
  const inWeb = (path) =>
    TYPE_AWARE_DIRS.some((dir) => path.startsWith(`${dir}/`));
  const tracked = (globs) =>
    execFileSync("git", ["ls-files", "-z", "--", ...globs], {
      cwd: REPO,
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);

  it("holds every file linted with rules that read other files under a type-aware directory", async () => {
    const eslint = new ESLint({ cwd: REPO });
    const outside = [];
    for (const path of tracked(["*.js", "*.mjs", "*.cjs", "*.ts", "*.tsx"])) {
      if (inWeb(path) || (await eslint.isPathIgnored(path))) continue;
      const config = await eslint.calculateConfigForFile(path);
      if (!config) continue;
      const options = config.languageOptions?.parserOptions ?? {};
      const rules = Object.fromEntries(
        Object.entries(config.rules ?? {}).filter(([, [level]]) => level !== 0),
      );
      const plugins = pluginsByPrefix([config]);
      const reading = [
        ...["project", "projectService"].filter((key) => options[key]),
        ...typeAwareRuleNames(rules, (prefix) => plugins.get(prefix)),
        ...Object.keys(rules).filter((name) => name.startsWith("import/")),
      ];
      if (reading.length > 0) outside.push(`${path}: ${reading.join(", ")}`);
    }
    expect(outside).toEqual([]);
  }, 120_000);

  it("names the lint caches by every module an eslint config imports", () => {
    const listed = new Set(
      LINT_CONFIG_INPUTS.flatMap((path) => filesUnder(REPO, path)),
    );
    const files = new Set(tracked(["*.js", "*.mjs"]));
    const configs = [...files].filter((path) =>
      /(^|\/)eslint\.config\.m?js$/.test(path),
    );
    const imported = configs.flatMap((path) =>
      importClosure(
        path,
        (file) => readFileSync(join(REPO, file), "utf8"),
        (file) => files.has(file),
      ),
    );
    expect(imported.filter((path) => !listed.has(path))).toEqual([]);
  });

  it.each(TYPE_AWARE_DIRS)(
    "names the type-aware cache by every source of %s's program",
    (dir) => {
      const listed = new Set(webTypeFiles(REPO));
      const program = execFileSync(
        process.execPath,
        [
          join(REPO, "node_modules", BINS.tsc),
          "-p",
          `${dir}/tsconfig.json`,
          "--listFilesOnly",
        ],
        { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      )
        .split("\n")
        .filter((file) => file && !file.includes("/node_modules/"))
        .map((file) => relative(REPO, file).split(sep).join("/"));
      expect(program.some((file) => file.startsWith(`${dir}/src/`))).toBe(true);
      expect(program.filter((file) => !listed.has(file))).toEqual([]);
    },
    120_000,
  );
});
