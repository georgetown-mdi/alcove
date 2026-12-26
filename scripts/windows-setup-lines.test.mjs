import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { fencedBlocks } from "./lib/markdownFences.mjs";
import { workflowDocument } from "./lib/workflows.mjs";

// The Windows setup scripts and the by-hand page each print the command that
// starts the console, and image_smoke.yaml starts the console with the same
// hardening flags and credential directory. No job runs the printed command
// itself, so this holds the copies equal. The scripts' suites, which need
// Windows, check the whole lines.

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const GUIDE = "support/windows-network-filedrop";
const WORKFLOW = ".github/workflows/image_smoke.yaml";

const read = (path) => readFileSync(resolve(REPO_ROOT, path), "utf8");

/** The hardening flags and credential directory in `text`, in order. */
const settingsIn = (text) =>
  text.match(
    /--read-only|--(?:tmpfs|cap-drop|security-opt) [\w./=:-]+|--env JOB_SFTP_CREDENTIAL_DIR=[\w./-]+/g,
  ) ?? [];

/** The part of `text` from `start` up to `end`, both of which it must hold. */
function between(text, start, end) {
  const from = text.indexOf(start);
  expect(from, `no "${start}"`).toBeGreaterThan(-1);
  const to = text.indexOf(end, from);
  expect(to, `no "${end}" after "${start}"`).toBeGreaterThan(from);
  return text.slice(from, to);
}

function smokedSettings() {
  const document = workflowDocument(REPO_ROOT, WORKFLOW);
  const step = Object.values(document.jobs)
    .flatMap((job) => job.steps ?? [])
    .find(({ name }) => name === "Smoke the serve role");
  expect(step, `${WORKFLOW} has no serve step`).toBeDefined();
  expect(step.run).toContain('"${hardened[@]}"');
  return settingsIn(between(step.run, "hardened=(", "\n)"));
}

const byHandBlocks = fencedBlocks(read(`${GUIDE}/by-hand.md`))
  .map(({ code }) => code)
  .filter((code) => /^docker run [^]* serve\s*$/.test(code));

describe("the hardening flags of the printed console command", () => {
  it("are the four flags and the credential directory in the workflow", () => {
    expect(smokedSettings()).toEqual([
      "--read-only",
      "--tmpfs /tmp",
      "--cap-drop ALL",
      "--security-opt no-new-privileges",
      "--env JOB_SFTP_CREDENTIAL_DIR=/tmp/alcove-sftp-credentials",
    ]);
  });

  it("are the workflow's in the PowerShell script", () => {
    const printed = between(
      read(`${GUIDE}/Setup-AlcoveFileDrop.ps1`),
      '$parts = @("$Engine run --rm -p ',
      "$Image serve",
    );
    expect(settingsIn(printed)).toEqual(smokedSettings());
  });

  it("are the workflow's in the Command Prompt script", () => {
    const printed = between(
      read(`${GUIDE}/cmd_Setup-AlcoveFileDrop.cmd`),
      "echo(  !ENGINE! run --rm -p ",
      "!ALCOVE_IMAGE! serve",
    );
    expect(settingsIn(printed)).toEqual(smokedSettings());
  });

  it("are the workflow's in both forms on the by-hand page", () => {
    expect(byHandBlocks).toHaveLength(2);
    for (const block of byHandBlocks)
      expect(settingsIn(block)).toEqual(smokedSettings());
  });
});
