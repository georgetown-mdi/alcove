import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// cmd_alcove-credcheck.sh names a volume for the Command Prompt setup script,
// and Get-ShareVolumeName for the PowerShell one. A name that differed would
// give one share two volumes on one PC, so both are held to volume-names.txt:
// this file runs the helper over it, and Setup-AlcoveFileDrop.Tests.ps1 the
// function.

const support = resolve(dirname(fileURLToPath(import.meta.url)), "../support");
const helper = resolve(
  support,
  "windows-network-filedrop/cmd_alcove-credcheck.sh",
);
const rows = readFileSync(
  resolve(support, "maintainer-notes/volume-names.txt"),
  "utf8",
)
  .trimEnd()
  .split("\n")
  .map((row) => row.split("\t"));

function runHelper(env) {
  const result = spawnSync("sh", [helper], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return Object.fromEntries(
    result.stdout
      .trimEnd()
      .split("\n")
      .map((line) => line.split(/=(.*)/s).slice(0, 2)),
  );
}

describe("the volume names the Command Prompt setup script gets", () => {
  it.each(rows)("gives %s for %s", (name, first, second) => {
    const answer = runHelper({
      LOCATION1: first,
      ...(second === undefined ? {} : { LOCATION2: second }),
    });
    expect(answer.VOLUME_FROM_ALL).toBe(name);
    if (second === undefined) expect(answer.VOLUME_FROM1).toBe(name);
  });

  it("names each folder of a pair as it would alone", () => {
    const [first, , second] = rows;
    const answer = runHelper({ LOCATION1: first[1], LOCATION2: second[1] });
    expect(answer.VOLUME_FROM1).toBe(first[0]);
    expect(answer.VOLUME_FROM2).toBe(second[0]);
  });
});

describe("the password verdict", () => {
  it.each([
    ["", "EMPTY"],
    ["a,b", "COMMA"],
    ['a"b', "QUOTE"],
    ["Pa!ss&w%rd^1", "OK"],
  ])("answers for %j with %s", (password, verdict) => {
    expect(runHelper({ SMB_PASS: password }).VERDICT).toBe(verdict);
  });
});
