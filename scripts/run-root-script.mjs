#!/usr/bin/env node
// The root `npm test` and `npm run coverage`, built here rather than written
// out in package.json so that each takes the library packages from
// lib/libraryPackages.mjs. Arguments after the script name go to npm, as they
// would when appended to a script line.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { libraryPackageDirs } from "./lib/libraryPackages.mjs";

const npmRun = (script, dirs) => [
  "npm",
  "run",
  script,
  ...dirs.flatMap((dir) => ["-w", dir]),
];

/** The command each root script runs in the repository at `root`, as argv. */
export function rootCommands(root) {
  const libraries = libraryPackageDirs(root);
  return {
    test: npmRun("test", [
      ...libraries,
      "packages/cli-contract",
      "packages/peerjs-broker",
      "packages/websocket-relay",
      "packages/sftp-relay",
      "apps/cli",
      "apps/web",
    ]),
    coverage: npmRun("coverage", [...libraries, "apps/cli", "apps/web"]),
  };
}

// On Windows npm is a .cmd file, which only a shell starts.
function run(command) {
  const options = { stdio: "inherit" };
  const [file, ...args] = command;
  const result =
    process.platform === "win32"
      ? spawnSync(command.join(" "), { ...options, shell: true })
      : spawnSync(file, args, options);
  if (result.error) console.error(result.error.message);
  return result.status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [name, ...extra] = process.argv.slice(2);
  const commands = rootCommands();
  if (!Object.hasOwn(commands, name ?? "")) {
    console.error(
      `usage: node scripts/run-root-script.mjs ${Object.keys(commands).join("|")} [args]`,
    );
    process.exit(2);
  }
  process.exit(run([...commands[name], ...extra]));
}
