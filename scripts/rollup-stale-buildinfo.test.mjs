import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";

// The core and CLI builds compile their sources through
// @rollup/plugin-typescript, and the CLI build compiles rollup.config.ts
// through it too (--configPlugin). Both workspaces' tsconfigs set `composite`,
// and an incremental compile under it emits nothing for a file a leftover
// dist/tsconfig.tsbuildinfo records as built; when the plugin's own
// .rollup.cache/ copy is missing (a restored dist, a moved checkout -- its
// paths are absolute), rollup parses the raw TypeScript. This drives the real
// build over a copy of each workspace that holds such a build-info file and no
// cache. The CLI build takes core and cli-contract from stand-ins with an empty
// dist, so this needs neither package built.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const WORKSPACES = ["packages/core", "apps/cli"];
const STOOD_IN = ["core", "cli-contract"];
const COPIED = [
  "package.json",
  "tsconfig.json",
  "tsconfig.rollup.json",
  "rollup.config.ts",
  "src",
];
const STEP_TIMEOUT_MS = 180_000;

// An incremental compile of rollup.config.ts through the plugin, the way a
// build before non-incremental compiles left one; `noCheck` skips type errors,
// which the case does not read.
const SEED_BUILD_INFO = `
import { isAbsolute } from "node:path";
import { rollup } from "rollup";
import typescript from "@rollup/plugin-typescript";
const bundle = await rollup({
  input: "rollup.config.ts",
  external: (id) => !id.startsWith(".") && !isAbsolute(id),
  plugins: [typescript({ outputToFilesystem: true, noCheck: true })],
  onwarn: () => {},
});
await bundle.generate({ format: "es" });
await bundle.close();
`;

const scratch = mkdtempSync(join(tmpdir(), "rollup-stale-buildinfo-"));

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function linkNodeModules(fromDir, toDir) {
  const source = join(fromDir, "node_modules");
  if (existsSync(source)) symlinkSync(source, join(toDir, "node_modules"));
}

// The root node_modules with each STOOD_IN package replaced by a CommonJS
// stand-in of the same subpaths, which the build takes any named import from.
// The stand-ins sit outside node_modules, where the workspaces they replace
// resolve to.
function linkRootModules() {
  const modules = join(repoRoot, "node_modules");
  mkdirSync(join(scratch, "node_modules/@alcove"), { recursive: true });
  for (const name of readdirSync(modules)) {
    if (name === "@alcove") continue;
    symlinkSync(join(modules, name), join(scratch, "node_modules", name));
  }
  for (const name of STOOD_IN) {
    const manifest = JSON.parse(
      readFileSync(join(repoRoot, "packages", name, "package.json"), "utf8"),
    );
    const standIn = join(scratch, "stand-ins", name);
    mkdirSync(join(standIn, "dist"), { recursive: true });
    writeFileSync(join(standIn, "dist/standIn.js"), "module.exports = {};\n");
    writeFileSync(
      join(standIn, "package.json"),
      JSON.stringify({
        name: manifest.name,
        exports: Object.fromEntries(
          Object.keys(manifest.exports).map((subpath) => [
            subpath,
            "./dist/standIn.js",
          ]),
        ),
      }),
    );
    symlinkSync(standIn, join(scratch, "node_modules/@alcove", name));
  }
}

function copyWorkspaces() {
  for (const file of [
    "tsconfig.base.json",
    "scripts/lib/bundleNotices.mjs",
    "scripts/lib/cliBundle.mjs",
    "packages/cli-contract/package.json",
  ]) {
    cpSync(join(repoRoot, file), join(scratch, file), { recursive: true });
  }
  linkRootModules();
  for (const workspace of WORKSPACES) {
    const target = join(scratch, workspace);
    mkdirSync(target, { recursive: true });
    for (const entry of COPIED) {
      cpSync(join(repoRoot, workspace, entry), join(target, entry), {
        recursive: true,
      });
    }
    linkNodeModules(join(repoRoot, workspace), target);
  }
}

function run(command, args, cwd) {
  const child = spawn(command, args, { cwd, timeout: STEP_TIMEOUT_MS });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      output += chunk;
    });
  }
  return new Promise((done) => {
    child.on("error", (error) => done({ status: null, output: `${error}` }));
    child.on("close", (status) => done({ status, output }));
  });
}

copyWorkspaces();

// The workspaces' copies are separate trees, so they build at the same time.
describe.concurrent(
  "the rollup build with a stale tsconfig.tsbuildinfo",
  () => {
    for (const workspace of WORKSPACES) {
      it(
        `builds ${workspace}`,
        async () => {
          const dir = join(scratch, workspace);
          const seed = await run(
            process.execPath,
            ["--input-type=module", "-e", SEED_BUILD_INFO],
            dir,
          );
          expect(seed.status, seed.output).toBe(0);
          expect(existsSync(join(dir, "dist/tsconfig.tsbuildinfo"))).toBe(true);
          rmSync(join(dir, ".rollup.cache"), { recursive: true, force: true });

          const build = await run("npm", ["run", "build"], dir);
          expect(build.status, build.output).toBe(0);

          const manifest = JSON.parse(
            readFileSync(join(dir, "package.json"), "utf8"),
          );
          const entry = manifest.main ?? Object.values(manifest.bin)[0];
          expect(existsSync(resolve(dir, entry))).toBe(true);
        },
        2 * STEP_TIMEOUT_MS,
      );
    }
  },
);
