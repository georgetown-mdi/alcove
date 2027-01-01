import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { spawn } from "node:child_process";

import { parseSensitiveJson } from "@alcove/document-schema/sensitiveFile";

import { spawnRunnerBound } from "./runnerBoundProcess.ts";
import { withoutProxyVariables } from "./connectProxy.ts";

/**
 * The built `alcove` entry an app's suites drive. The CLI is a separate
 * workspace no other app may import, so its party is the real command-line
 * program, spawned exactly as the console's job driver spawns it
 * (apps/console/src/jobs/cliDriver.ts).
 */
export const cliEntry = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../apps/cli/dist/index.js",
);

/** Whether the CLI has been built; `npm run build -w apps/cli` produces it. */
export const cliIsBuilt = existsSync(cliEntry);

/** How one `alcove` invocation ended. */
export interface CliRun {
  /** 128 plus the number of the signal that ended the run, where one did,
   * except on Windows. */
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  /** stdout and stderr interleaved in arrival order, which is what an operator
   * reads and what the invitation is looked for in. */
  output: string;
  /** The run outlived its deadline and was killed. */
  timedOut: boolean;
}

/** Starts `command`, which ends with this process however that ends, and
 * returns it with what ends it sooner. On Windows a child does so by itself:
 * only Node's `detached` option lets one outlive its parent there. */
function spawnCli(
  command: string,
  args: Array<string>,
  options: { cwd: string; env: NodeJS.ProcessEnv },
) {
  if (process.platform !== "win32")
    return spawnRunnerBound(command, args, { ...options, stopTimeoutMs: 0 });
  const child = spawn(command, args, {
    ...options,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { child, stop: () => child.kill("SIGKILL") };
}

/** Spawn one `alcove` invocation, with `env` added to this process's
 * environment less its proxy variables, and collect everything it wrote. The
 * run ends with this process. */
export function startCli(params: {
  args: Array<string>;
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  /** The program that starts `alcove` and its leading arguments, where it is
   * not the built entry. */
  command?: ReadonlyArray<string>;
}): Promise<CliRun> {
  const { args, cwd, timeoutMs, env } = params;
  const [program, ...leading] = params.command ?? [process.execPath, cliEntry];
  return new Promise<CliRun>((resolve, reject) => {
    const { child, stop } = spawnCli(program, [...leading, ...args], {
      cwd,
      env: { ...withoutProxyVariables(process.env), ...env },
    });
    let output = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (output += chunk));
    child.stderr.on("data", (chunk: string) => (output += chunk));
    const deadline = setTimeout(() => {
      timedOut = true;
      void stop();
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    child.once("close", (exitCode, signal) => {
      clearTimeout(deadline);
      resolve({ exitCode, signal, output, timedOut });
    });
  });
}

/** Fail with everything the run wrote, so a broken invocation reports its own
 * cause rather than an assertion on a downstream artifact. */
export function expectCliSucceeded(run: CliRun, what: string): void {
  if (run.exitCode === 0) return;
  throw new Error(
    `alcove ${what} exited ${String(run.exitCode)}` +
      (run.timedOut ? " (killed on its deadline)" : "") +
      `\n${run.output}`,
  );
}

/**
 * The invitation an offline `alcove invite` printed.
 *
 * Matched by shape rather than by the sentence above it: the invitation is the
 * one base64url run long enough to be a token, so the extraction survives a
 * rewording of the operator copy around it. More than one is an ambiguity
 * and is refused rather than guessed at.
 */
export function invitationFrom(run: CliRun): string {
  const candidates = run.output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[A-Za-z0-9_-]{200,}$/.test(line));
  if (candidates.length !== 1)
    throw new Error(
      `expected exactly one invitation in the invite output, found ` +
        `${candidates.length}\n${run.output}`,
    );
  return candidates[0];
}

/** The file-drop connection block a party's configuration names. */
function fileDropConnectionBlock(params: {
  dropDir: string;
  pollIntervalMs: number;
  peerTimeoutMs: number;
}): string {
  return [
    "connection:",
    "  channel: filedrop",
    `  path: ${params.dropDir}`,
    "  options:",
    `    poll_interval_ms: ${params.pollIntervalMs}`,
    `    peer_timeout_ms: ${params.peerTimeoutMs}`,
    `    inactivity_timeout_ms: ${params.peerTimeoutMs}`,
    "",
  ].join("\n");
}

/** Whether a configuration already names this file-drop directory, so the
 * caller can tell an endpoint the partner's invitation held from one the
 * operator had to supply. */
export function namesFileDrop(configPath: string, dropDir: string): boolean {
  const config = readFileSync(configPath, "utf8");
  return (
    config.includes("channel: filedrop") && config.includes(`path: ${dropDir}`)
  );
}

/**
 * Fill in the configuration's connection block, the step `alcove invite` and
 * `alcove accept` tell the operator to take when the invitation named no
 * endpoint of its own ("fill in the connection block in ./alcove.yaml before
 * running 'alcove exchange'").
 *
 * A line-scoped rewrite rather than a YAML round-trip: the file is one Alcove
 * just wrote, `connection` is its first top-level block, and re-emitting the
 * document through a parser would rewrite every other block as a side effect of
 * replacing one.
 */
export function fillInFileDropConnection(params: {
  configPath: string;
  dropDir: string;
  pollIntervalMs: number;
  peerTimeoutMs: number;
}): void {
  fillInConnection(params.configPath, fileDropConnectionBlock(params));
}

/** Replace the configuration's connection block with `block`, as
 * {@link fillInFileDropConnection} does. */
export function fillInConnection(configPath: string, block: string): void {
  const lines = readFileSync(configPath, "utf8").split("\n");
  const start = lines.findIndex((line) => line === "connection:");
  if (start === -1)
    throw new Error(`${configPath} carries no connection block to fill in`);
  let end = start + 1;
  // A blank line can sit inside the block, under a commented-out option.
  while (end < lines.length && /^(\s|$)/.test(lines[end])) end += 1;
  writeFileSync(
    configPath,
    [...lines.slice(0, start), block.trimEnd(), ...lines.slice(end)].join("\n"),
  );
}

/** The one result file a CLI run wrote in its output folder. */
export function resultFileIn(folder: string): string {
  const results = readdirSync(folder).filter(
    (name) => name.startsWith("alcove-results-") && name.endsWith(".csv"),
  );
  if (results.length !== 1)
    throw new Error(
      `expected one result file in ${folder}, found ${results.length}`,
    );
  return path.join(folder, results[0]);
}

/** The shared secret the `.alcove.key` in `folder` holds. */
export function sharedSecretIn(folder: string): string {
  const parsed = parseSensitiveJson(
    readFileSync(path.join(folder, ".alcove.key"), "utf8"),
    "key file",
  ) as { sharedSecret?: unknown };
  if (typeof parsed.sharedSecret !== "string")
    throw new Error(`${folder} holds no shared secret`);
  return parsed.sharedSecret;
}

/** The matched (own row, partner row) pairs a party's result CSV holds. */
export function pairsFromResultCsv(
  resultPath: string,
): Array<[number, number]> {
  return pairsFromResultText(readFileSync(resultPath, "utf8"));
}

/** The matched (own row, partner row) pairs a result CSV's text holds. */
export function pairsFromResultText(text: string): Array<[number, number]> {
  const [header, ...rows] = text.trim().split("\n");
  if (header !== "your_row,partner_row")
    throw new Error(`unexpected result header: ${String(header)}`);
  return rows
    .map((row): [number, number] => {
      const [own, partner] = row.split(",");
      return [Number(own), Number(partner)];
    })
    .sort((a, b) => a[0] - b[0]);
}
