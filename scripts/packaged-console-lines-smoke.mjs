#!/usr/bin/env node
// Runs the two PowerShell lines a native Windows install's console shows for
// making a signing key and for applying a partner's changed terms, and checks
// what each did. native_package.yaml runs it on Windows, with the installed
// alcove on PATH, since the lines name it so:
//
//   node scripts/packaged-console-lines-smoke.mjs
//
// Each line comes from the page's own code. In the signing key's, the secrets
// folder, the file and the name are filled in as the page says to, each with a
// space in it. The terms' line has nothing to fill in, and runs in a working
// folder with a space in its path.
//
// Each line runs in Windows PowerShell and in PowerShell 7, which quote a
// program's arguments differently, in a console window of its own
// (native/windows/launcher/run-in-window.ps1): terms apply asks its question
// only at a terminal, and the helper types the answer.
//
// The proposal the terms' line applies is one an exchange wrote: a partner drops
// a linkage key, and the run that meets the change is refused.
//
// Exit 0 when every line did what the console says it does, 1 when one did not.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  importCliParty,
  sharedFolderConnection,
  terminalParty,
  withoutInvitations,
} from "./packaged-exchange-smoke.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = join(REPO_ROOT, "apps", "web");
const SHELLS = { "Windows PowerShell": "powershell", "PowerShell 7": "pwsh" };
const ALCOVE = ["alcove"];
/** Longer than run-in-window.ps1's own limit, which ends the line. */
const HELPER_TIMEOUT_MS = 60_000;
const READ_KEY_TIMEOUT_MS = 30_000;
/** The linkage key `alcove invite` lists last. */
const DROPPED_KEY = "LN + FN + YOB + MOB + ZIP5";
const SIGNER = "Smoke Agency B";

/** The two lines, as the console's page builds them for a Windows install. */
export async function consoleLines() {
  // Vite, which builds the page, resolves its import aliases and environment.
  const vite = createRequire(join(WEB, "package.json")).resolve("vite");
  const { runnerImport } = await import(pathToFileURL(vite).href);
  const load = async (path) => {
    // Vite takes a module's path with forward slashes on Windows too.
    const id = join(WEB, "src", path).replaceAll("\\", "/");
    const { module } = await runnerImport(id, {
      root: WEB,
      configFile: false,
      envDir: false,
      logLevel: "warn",
      resolve: { tsconfigPaths: true },
    });
    return module;
  };
  const { pickedIdentityCreateCommand } = await load("psi/receiptsModel.ts");
  const { termsApplyOutcomeMessage } = await load(
    "console/termsChangeRecoveryModel.ts",
  );
  return {
    signingKey: pickedIdentityCreateCommand(true).installedCommand,
    applyTerms: termsApplyOutcomeMessage("error", true).command
      .installedCommand,
  };
}

/** The signing key's `line` with each thing the page says to replace replaced. */
export function filledIn(line, { secretsFolder, file, name }) {
  return [
    ["NAME", name],
    ["FILE", file],
    ["C:\\path\\to\\your\\secrets-folder", secretsFolder],
  ].reduce((filled, [placeholder, value]) => {
    if (filled.split(placeholder).length !== 2)
      throw new Error(`expected ${placeholder} once in the line: ${line}`);
    return filled.replace(placeholder, () => value);
  }, line);
}

// The line is in a file of its own, unchanged. .NET writes the output, since
// Windows PowerShell started from PowerShell 7 can fail to load its modules.
// Each output line is written as it comes, so one that never ends leaves them.
const RUN_LINE = `$output = "$PSScriptRoot\\line-output.txt"
& "$PSScriptRoot\\line.ps1" *>&1 | ForEach-Object { [IO.File]::AppendAllLines($output, [string[]] "$_") }
[IO.File]::AppendAllLines($output, [string[]] "exit code $LASTEXITCODE")
`;

/** Runs `line` in `shell` from `folder`, with `action` for run-in-window.ps1,
 * and returns what it printed, which ends with its exit code. */
function runInWindow(shell, line, folder, action) {
  const output = join(folder, "line-output.txt");
  rmSync(output, { force: true });
  writeFileSync(join(folder, "line.ps1"), `${line}\r\n`);
  writeFileSync(join(folder, "run-line.ps1"), RUN_LINE);
  const helper = spawnSync(
    "pwsh",
    [
      ...["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"],
      "-File",
      join(REPO_ROOT, "native/windows/launcher/run-in-window.ps1"),
      shell,
      ".\\run-line.ps1",
    ],
    {
      cwd: folder,
      input: `${action}\n`,
      encoding: "utf8",
      timeout: HELPER_TIMEOUT_MS,
      env: { ...process.env, PSExecutionPolicyPreference: "Bypass" },
    },
  );
  const saw = `the window's helper exited ${helper.status ?? helper.error}\n${helper.stdout}${helper.stderr}`;
  const printed = existsSync(output)
    ? readFileSync(output, "utf8").trimEnd()
    : "";
  if (!/(^|\n)exit code -?\d+$/.test(printed))
    throw new Error(
      `${shell} did not finish the line: ${saw}\nThe line had printed:\n${printed || "(nothing)"}`,
    );
  if (action === "yes") console.log(saw.trimEnd().replaceAll(/^/gm, "  "));
  return printed;
}

function expectThat(holds, what, printed) {
  if (!holds) throw new Error(`${what}. The line printed:\n${printed}`);
}

/** Runs the signing key's `line` with `run`, and checks the key it made. */
async function checkSigningKeyLine({ line, run, root, cliParty }) {
  const folder = mkdtempSync(join(root, "Working folder "));
  const secretsFolder = mkdtempSync(join(root, "Secrets folder "));
  const file = "signing key.json";
  const key = join(secretsFolder, file);
  const shown = filledIn(line, { secretsFolder, file, name: SIGNER });
  console.log(`  ${shown}`);
  const printed = await run(shown, folder, "wait");
  expectThat(printed.endsWith("\nexit code 0"), "The line failed", printed);
  expectThat(existsSync(key), `There is no key at ${key}`, printed);
  const read = await cliParty.startCli({
    command: ALCOVE,
    args: ["signing", "fingerprint", "--identity-file", key],
    cwd: folder,
    timeoutMs: READ_KEY_TIMEOUT_MS,
  });
  const fingerprint = /^[A-Za-z0-9_-]{43}\r?$/m.exec(read.output)?.[0].trim();
  expectThat(
    read.exitCode === 0 && fingerprint !== undefined,
    `alcove did not read the key back: ${read.output}`,
    printed,
  );
  expectThat(
    printed.includes(fingerprint),
    `The line did not print the key's fingerprint, ${fingerprint}`,
    printed,
  );
  expectThat(
    read.output.includes(`Your signing key for ${SIGNER} is at `),
    `The key is not for ${SIGNER}: ${read.output}`,
    printed,
  );
  console.log(`  made the key ${fingerprint} for ${SIGNER} at ${key}`);
}

/** Sets up two parties in `root`, has the inviter drop a linkage key, and runs
 * the exchange the change stops. Returns the acceptor's folder, which holds
 * the proposal. */
async function refusedOnChangedTerms({ root, cliParty }) {
  const shared = join(root, "Shared folder");
  mkdirSync(shared);
  const folders = [join(root, "Agency A"), join(root, "Agency B")];
  const context = { alcove: ALCOVE, cliParty };
  const inviter = terminalParty(context, "inviter", folders[0]);
  const acceptor = terminalParty(context, "acceptor", folders[1]);
  await acceptor.accept(await inviter.invite());
  const configuration = join(folders[0], "alcove.yaml");
  const agreed = readFileSync(configuration, "utf8");
  const start = agreed.indexOf(`    - name: ${DROPPED_KEY}\n`);
  const end = agreed.indexOf("  payload:\n", start);
  if (start === -1 || end === -1)
    throw new Error(`the inviter's alcove.yaml does not list ${DROPPED_KEY}`);
  writeFileSync(configuration, agreed.slice(0, start) + agreed.slice(end));
  await inviter.connect(sharedFolderConnection(shared));
  await acceptor.connect(sharedFolderConnection(shared));
  const [ofInviter, ofAcceptor] = await Promise.all([
    inviter.exchange(),
    acceptor.exchange(),
  ]);
  if (!existsSync(join(folders[1], "alcove.proposed-terms")))
    throw new Error(
      `the exchange left no proposal\n${inviter.report(ofInviter)}\n${acceptor.report(ofAcceptor)}`,
    );
  return folders[1];
}

/** Runs the terms' `line` with `run` in `folder`, and checks that it applied
 * the proposal there to alcove.yaml, which it then puts back. */
async function checkApplyTermsLine({ line, run, folder }) {
  const configuration = join(folder, "alcove.yaml");
  const before = readFileSync(configuration, "utf8");
  const listsKey = (text) => text.includes(`- name: ${DROPPED_KEY}\n`);
  if (!listsKey(before))
    throw new Error(`${configuration} does not list ${DROPPED_KEY}`);
  console.log(`  ${line}`);
  try {
    const printed = await run(line, folder, "yes");
    expectThat(printed.endsWith("\nexit code 0"), "The line failed", printed);
    const after = readFileSync(configuration, "utf8");
    expectThat(
      after.includes("linkage_keys:") && !listsKey(after),
      `The line did not take ${DROPPED_KEY} out of alcove.yaml`,
      printed,
    );
    console.log(`  took ${DROPPED_KEY} out of ${configuration}`);
  } finally {
    writeFileSync(configuration, before);
  }
}

async function main() {
  // The native call expands the 8.3 short name a Windows TEMP path can hold.
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "alcove console lines ")),
  );
  let failures = 0;
  const check = async (title, run) => {
    try {
      await run();
      console.log(`ok: ${title}`);
    } catch (error) {
      failures += 1;
      console.log(`FAILED: ${title}: ${withoutInvitations(error.message)}`);
    }
  };
  try {
    const cliParty = await importCliParty();
    const { signingKey, applyTerms } = await consoleLines();
    const folder = await refusedOnChangedTerms({ root, cliParty });
    for (const [title, shell] of Object.entries(SHELLS)) {
      const run = (...args) => runInWindow(shell, ...args);
      await check(`${title} makes a signing key by the console's line`, () =>
        checkSigningKeyLine({ line: signingKey, run, root, cliParty }),
      );
      await check(
        `${title} applies a partner's terms by the console's line`,
        () => checkApplyTermsLine({ line: applyTerms, run, folder }),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  return failures === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = await main();
