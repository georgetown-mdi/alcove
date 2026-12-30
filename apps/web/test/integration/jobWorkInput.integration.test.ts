import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { serializeExchangeDocument } from "@alcove/exchange-file/exchangeDocument";

import {
  consoleRoot,
  getFreePort,
  hasConsoleBuild,
  spawnConsoleServer,
  stopProdServer,
  waitForRoot,
} from "./prodServer.js";

import type { ChildProcess } from "node:child_process";

// The mounted-input drive path, against the real built server: a job can be
// driven from an operator-mounted directory with no UI -- a single POST runs
// the configuration in the working folder over a mounted file it names, and the
// CLI reads that file in place, so no input.csv is copied into the workdir. The
// job API runs only in a console build, so the server sets
// VITE_DEPLOYMENT_PROFILE=console and stubs the CLI.
const stubCli = resolve(consoleRoot, "test/utils/stubCli.mjs");

const READY_TIMEOUT_MS = 30_000;

const VALID_SHARED_SECRET = "A".repeat(43);
const SOURCE_CSV =
  "ssn,last_name,date_of_birth\n111223334,smith,1990-01-01\n" +
  "222334445,jones,1985-11-30\n";

describe.skipIf(!hasConsoleBuild)(
  "a job is driven from a mounted work input with no UI",
  () => {
    let child: ChildProcess | undefined;
    let dataRoot: string | undefined;
    let inputDir: string | undefined;
    let rendezvousDir: string | undefined;
    let scratchDir: string | undefined;
    let port = 0;

    beforeAll(async () => {
      dataRoot = mkdtempSync(join(tmpdir(), "alcove-wp2-data-"));
      inputDir = mkdtempSync(join(tmpdir(), "alcove-wp2-input-"));
      rendezvousDir = mkdtempSync(join(tmpdir(), "alcove-wp2-rdv-"));
      // The built server runs as an ordinary user here, so relocate the
      // pasted-credential scratch dir off the root-owned default it uses in-image.
      scratchDir = mkdtempSync(join(tmpdir(), "alcove-wp2-cred-"));
      writeFileSync(join(inputDir, "mounted.csv"), SOURCE_CSV);

      port = await getFreePort();
      const { child: proc, getLaunchError } = await spawnConsoleServer(port, {
        VITE_DEPLOYMENT_PROFILE: "console",
        JOB_DATA_ROOT: dataRoot,
        JOB_INPUT_DIR: inputDir,
        JOB_RENDEZVOUS_DIR: rendezvousDir,
        JOB_SFTP_CREDENTIAL_DIR: scratchDir,
        JOB_CLI_BINARY: stubCli,
      });
      child = proc;
      await waitForRoot(`http://127.0.0.1:${port}/`, proc, getLaunchError);
    }, READY_TIMEOUT_MS + 10_000);

    afterAll(async () => {
      await stopProdServer(child);
      if (dataRoot) rmSync(dataRoot, { recursive: true, force: true });
      if (inputDir) rmSync(inputDir, { recursive: true, force: true });
      if (rendezvousDir)
        rmSync(rendezvousDir, { recursive: true, force: true });
      if (scratchDir) rmSync(scratchDir, { recursive: true, force: true });
    });

    test("POST /api/jobs with an inputFile reference reads the mount in place", async () => {
      if (dataRoot === undefined || rendezvousDir === undefined)
        throw new Error("fixtures not initialized");
      const linkageTerms = {
        ...getDefaultLinkageTerms("wp2-smoke"),
        date: "2026-07-18",
      };
      writeFileSync(
        join(dataRoot, "alcove.yaml"),
        serializeExchangeDocument({
          connection: { channel: "filedrop", path: rendezvousDir },
          linkageTerms,
        }),
      );
      writeFileSync(
        join(dataRoot, ".alcove.key"),
        JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
        { mode: 0o600 },
      );
      const intent = {
        channel: "filedrop",
        side: "inviter",
        linkageTerms,
        mountedConfigurationOpened: true,
        inputFile: { name: "mounted.csv" },
      };

      const response = await fetch(`http://127.0.0.1:${port}/api/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(intent),
      });
      expect(response.status).toBe(201);
      const { id } = (await response.json()) as { id: string };
      expect(typeof id).toBe("string");

      // The CLI reads the mounted file in place, so nothing is copied into the
      // workdir: no input.csv appears alongside the job's other artifacts.
      expect(existsSync(join(dataRoot, id, "input.csv"))).toBe(false);

      await fetch(`http://127.0.0.1:${port}/api/jobs/${id}`, {
        method: "DELETE",
      });
    });
  },
);
